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

package org.apache.texera.service.resource

import jakarta.ws.rs.core.Response
import jakarta.ws.rs.{BadRequestException, ForbiddenException}
import org.apache.texera.amber.core.storage.RepositoryKind
import org.apache.texera.auth.util.OwnerAccess
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.Resource.RESOURCE
import org.apache.texera.dao.jooq.generated.tables.User.USER
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.resource.{AccessLevel, ResourceAccess}
import org.jooq.{DSLContext, EnumType, Record}

import scala.jdk.CollectionConverters._

/**
  * What the endpoints of a dataset and of a model ask of the access rule, written once for both
  * kinds: who one is shared with, where the endpoints name people by email and refuse with their
  * own messages, and which ones of a kind a user reaches. The rule itself is [[ResourceAccess]];
  * a kind is told apart by its [[RepositoryKind]], so an id of another kind names nothing here.
  */
object ResourceSharing {

  /** One user a resource is shared with, as its access list is answered. */
  case class AccessEntry(email: String, name: String, privilege: EnumType)

  /**
    * One of a kind that a user reaches.
    *
    * @param row    its own row beside its resource row, for the kind to read its entry from
    * @param shared whether it is the user's or shared with them, and not only public
    */
  case class Reachable(row: Record, ownerEmail: String, level: AccessLevel, shared: Boolean)

  /** Refuses whoever may not read the one `id` names; an id of another kind is read by nobody. */
  private def requireReadAccess(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      uid: Integer
  ): Unit =
    if (kind.levelOf(ctx, id, uid) < AccessLevel.Read) {
      throw new ForbiddenException(s"You do not have access to ${kind.label} $id")
    }

  /** Refuses whoever may not change the one `id` names, its access list included. */
  private def requireWriteAccess(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      uid: Integer
  ): Unit =
    if (kind.levelOf(ctx, id, uid) < AccessLevel.Write) {
      throw new ForbiddenException(s"You do not have permission to modify ${kind.label} $id")
    }

  /** Refuses any change to what the owner of the one `id` names may do with it. */
  private def requireNotOwner(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      uid: Integer
  ): Unit =
    OwnerAccess.requireNotOwner(kind.levelOf(ctx, id, uid) == AccessLevel.Own)

  /**
    * The email of the owner, or null when the owner has none.
    *
    * @throws jakarta.ws.rs.ForbiddenException if the caller cannot read the resource.
    */
  def ownerEmail(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      requesterUid: Integer
  ): String = {
    requireReadAccess(ctx, kind, id, requesterUid)
    kind.ownerEmailOf(ctx, id)
  }

  /**
    * Who the resource is shared with. Its owner is not among them: owning it is the owner's
    * access, and no row of the list.
    *
    * @throws jakarta.ws.rs.ForbiddenException if the caller cannot read the resource.
    */
  def accessList(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      requesterUid: Integer
  ): java.util.List[AccessEntry] = {
    requireReadAccess(ctx, kind, id, requesterUid)
    ResourceAccess
      .entries(ctx, id)
      .map(entry => AccessEntry(entry.email, entry.name, entry.privilege))
      .asJava
  }

  /**
    * Shares the resource with the registered user of `email` at `privilege`, READ or WRITE, or
    * changes what they have.
    *
    * @throws jakarta.ws.rs.ForbiddenException  if the caller cannot change the resource, or the
    *                                           user is its owner.
    * @throws jakarta.ws.rs.BadRequestException if nobody is registered with the email, or the
    *                                           privilege is neither READ nor WRITE.
    */
  def grant(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      email: String,
      privilege: String,
      requesterUid: Integer
  ): Response = {
    requireWriteAccess(ctx, kind, id, requesterUid)
    val granteeUid = OwnerAccess
      .registeredUid(ctx, email)
      .getOrElse(throw new BadRequestException(s"No registered user with email $email"))
    requireNotOwner(ctx, kind, id, granteeUid)
    val granted = PrivilegeEnum.lookupLiteral(privilege)
    if (granted != PrivilegeEnum.READ && granted != PrivilegeEnum.WRITE) {
      throw new BadRequestException(
        s"Share with READ or WRITE, not $privilege; to take access back, revoke it."
      )
    }

    ResourceAccess.grant(ctx, id, granteeUid, granted)
    Response.ok().build()
  }

  /**
    * Takes back what the user of `email` was given; nothing happens when they were given
    * nothing.
    *
    * @throws jakarta.ws.rs.ForbiddenException  if the caller cannot change the resource, or the
    *                                           user is its owner.
    * @throws jakarta.ws.rs.BadRequestException if the email is nobody's.
    */
  def revoke(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      id: Integer,
      email: String,
      requesterUid: Integer
  ): Response = {
    requireWriteAccess(ctx, kind, id, requesterUid)
    val granteeUid = Option(
      ctx.select(USER.UID).from(USER).where(USER.EMAIL.eq(email)).fetchOne(USER.UID)
    ).getOrElse(throw new BadRequestException(s"No user with email $email"))
    requireNotOwner(ctx, kind, id, granteeUid)

    ResourceAccess.revoke(ctx, id, granteeUid)
    Response.ok().build()
  }

  /**
    * The ones of `kind` that `uid` reaches: theirs, shared with them, and made in a conversation
    * that is theirs or shared with them. What is theirs or shared with them comes first.
    *
    * @param withPublic whether every public one is among them too
    */
  def reached(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      uid: Integer,
      withPublic: Boolean
  ): List[Reachable] = {
    val reached = ResourceAccess.reached(ctx, uid, ResourceAccess.R.KIND.eq(kind.kind), withPublic)
    ctx
      .select(kind.joined.fields(): _*)
      .select(USER.EMAIL, Reached.LEVEL, Reached.SHARED)
      .from(kind.joined)
      .join(reached)
      .on(Reached.RID.eq(kind.id))
      .leftJoin(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .orderBy(Reached.SHARED.desc(), kind.id.asc())
      .fetch()
      .asScala
      .toList
      .map(row =>
        Reachable(
          row,
          row.get(USER.EMAIL),
          AccessLevel.ofRank(row.get(Reached.LEVEL).intValue),
          row.get(Reached.SHARED).booleanValue
        )
      )
  }

  /**
    * The emails of the owners of the ones of `kind` that are the user's or shared with them, for
    * the owner facet of a list page. A public one adds nobody.
    */
  def ownerEmails(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      uid: Integer
  ): java.util.List[String] = {
    val reached = ResourceAccess.reached(ctx, uid, ResourceAccess.R.KIND.eq(kind.kind))
    ctx
      .selectDistinct(USER.EMAIL)
      .from(RESOURCE)
      .join(reached)
      .on(Reached.RID.eq(RESOURCE.RID))
      .join(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .fetchInto(classOf[String])
  }
}
