/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

package org.apache.texera.catalog.resource

import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{Context, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.Catalog
import org.apache.texera.catalog.api.AccessApi
import org.apache.texera.catalog.model.{
  AccessCheck,
  AccessDecision,
  AccessEntry,
  AccessList,
  GrantAccess,
  KindPlural,
  Privilege
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum}
import org.apache.texera.resource.{AccessLevel, ComputingUnits, ResourceAccess}
import org.jooq.DSLContext

import scala.jdk.CollectionConverters._

/**
  * Who a resource is shared with, for every kind, and the access check other services ask for.
  * Sharing is a writer's to do; a person takes back their own share whatever their level.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class AccessResource(@Context request: SecurityContext) extends AccessApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  override def listAccess(kind: KindPlural, rid: Integer): AccessList = {
    val db = ctx
    val (resource, _) =
      ResourcesResource.require(db, KindNames.ofPlural(kind), rid, user, AccessLevel.Read)
    val owner = Catalog.people(db, Seq(resource.getOwnerUid)).get(resource.getOwnerUid)
    new AccessList()
      .owner(owner.map(Views.userRef).getOrElse(Views.gone(resource.getOwnerUid)))
      .isPublic(resource.getIsPublic)
      .entries(
        ResourceAccess
          .entries(db, rid)
          .map(entry =>
            new AccessEntry()
              .user(Views.userRef(Catalog.Person(entry.uid, entry.name, entry.email)))
              .privilege(Privilege.fromValue(entry.privilege.getLiteral))
          )
          .asJava
      )
      // What a conversation made is shared with whoever the conversation is shared with.
      .follows(
        if (resource.getKind == ResourceKindEnum.CONVERSATION)
          ResourceAccess.madeIn(db, rid).map(Views.resourceRef).asJava
        else null
      )
      .through(
        Option(resource.getCreatedIn)
          .flatMap(cid => Catalog.resources(db, Seq(cid)).get(cid))
          .map(Views.resourceRef)
          .orNull
      )
      // What is in a project is shared with whoever the project is shared with.
      .project(
        Option(resource.getProject)
          .flatMap(pid => Catalog.resources(db, Seq(pid)).get(pid))
          .map(Views.resourceRef)
          .orNull
      )
  }

  /** Shares the resource with a user at READ or WRITE, or changes what they have. */
  override def grantAccess(
      kind: KindPlural,
      rid: Integer,
      uid: Integer,
      asked: GrantAccess
  ): AccessEntry = {
    val db = ctx
    ResourcesResource.require(db, KindNames.ofPlural(kind), rid, user, AccessLevel.Write)
    if (
      KindNames.ofPlural(kind) == ResourceKindEnum.COMPUTING_UNIT && !ComputingUnits.sharingEnabled
    )
      throw new ForbiddenException("Computing units are not shared on this deployment.")
    val privilege = Option(asked)
      .flatMap(a => Option(a.getPrivilege))
      .map(p => PrivilegeEnum.valueOf(p.toString))
      .getOrElse(throw new BadRequestException("Share with READ or WRITE."))
    val grantee =
      Catalog.people(db, Seq(uid)).getOrElse(uid, throw new NotFoundException(s"No user $uid."))
    ResourceAccess.grant(db, rid, uid, privilege)
    new AccessEntry()
      .user(Views.userRef(grantee))
      .privilege(Privilege.fromValue(privilege.getLiteral))
  }

  override def revokeAccess(kind: KindPlural, rid: Integer, uid: Integer): Unit = {
    val db = ctx
    val ownShare = uid == user.getUid
    ResourcesResource.require(
      db,
      KindNames.ofPlural(kind),
      rid,
      user,
      if (ownShare) AccessLevel.Read else AccessLevel.Write
    )
    ResourceAccess.revoke(db, rid, uid)
  }

  /** Whether the caller has a level on a resource: what a service asks before it acts for them. */
  override def evaluateAccess(check: AccessCheck): AccessDecision = {
    val asked = Option(check)
      .flatMap(c => Option(c.getLevel))
      .flatMap(level => AccessLevel.named(level.toString))
      .filter(_ != AccessLevel.None)
      .getOrElse(throw new BadRequestException("Ask for READ, WRITE or OWN."))
    if (check.getRid == null) throw new BadRequestException("Name the resource to check.")
    val level =
      Catalog.find(ctx, check.getRid, user.getUid).map(_._2.level).getOrElse(AccessLevel.None)
    new AccessDecision().decision(level >= asked).level(Views.level(level))
  }
}
