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
import jakarta.ws.rs.core.{Context, Response, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.ResourcesApi
import org.apache.texera.catalog.model.{
  KindPlural,
  MoveToProject,
  Resource,
  ResourceKind,
  ResourcePage,
  UpdateResource,
  Version,
  VersionPage
}
import org.apache.texera.catalog.{Catalog, Conversations, Versions}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.resource.ResourceAccess.Standing
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.jooq.DSLContext

import scala.jdk.CollectionConverters._

/**
  * The shared part of every kind of resource: search and lists, reading one, changing its
  * shared fields, its versions, deleting it. What is specific to a kind is its own service's
  * to answer.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class ResourcesResource(@Context request: SecurityContext) extends ResourcesApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  /** The resources the caller reaches, across kinds. */
  override def searchResources(
      kind: ResourceKind,
      q: String,
      shared: java.lang.Boolean,
      createdIn: Integer,
      project: Integer,
      limit: Integer,
      cursor: String,
      conversation: Integer
  ): ResourcePage =
    page(
      Option(q),
      Option(kind).map(KindNames.stored),
      shared,
      Option(createdIn),
      Option(project),
      limit,
      cursor
    )

  /** The resources of one kind the caller reaches. */
  override def listResources(
      kind: KindPlural,
      q: String,
      shared: java.lang.Boolean,
      createdIn: Integer,
      project: Integer,
      limit: Integer,
      cursor: String,
      conversation: Integer
  ): ResourcePage =
    page(
      Option(q),
      Some(KindNames.ofPlural(kind)),
      shared,
      Option(createdIn),
      Option(project),
      limit,
      cursor
    )

  /** One resource, whatever its kind. */
  override def getResource(rid: Integer, conversation: Integer): Resource = {
    val db = ctx
    val found = Catalog.require(db, rid, user.getUid, AccessLevel.Read)
    ResourcesResource.recordRead(db, user, conversation, found._1)
    Views.resource(db, found)
  }

  override def getResourceOfKind(
      kind: KindPlural,
      rid: Integer,
      conversation: Integer
  ): Resource = {
    val db = ctx
    val found = ResourcesResource.require(db, KindNames.ofPlural(kind), rid, user, AccessLevel.Read)
    ResourcesResource.recordRead(db, user, conversation, found._1)
    Views.resource(db, found)
  }

  /** Changes the shared fields that are given. Only its owner decides whether it is public. */
  override def updateResource(kind: KindPlural, rid: Integer, changes: UpdateResource): Resource = {
    if (changes == null) throw new BadRequestException("Say what to change.")
    val db = ctx
    ResourcesResource.update(
      db,
      KindNames.ofPlural(kind),
      rid,
      user,
      Option(changes.getName),
      Option(changes.getDescription),
      Option(changes.getIsPublic)
    )
    Views.resource(db, Catalog.require(db, rid, user.getUid, AccessLevel.Read))
  }

  /**
    * Deletes a resource, which is its owner's to do. A kind that keeps something outside the
    * database (files, a pod, tables in the lake) is deleted through its own service, which
    * removes that too.
    */
  override def deleteResource(kind: KindPlural, rid: Integer): Unit = {
    val db = ctx
    val asked = KindNames.ofPlural(kind)
    ResourcesResource.require(db, asked, rid, user, AccessLevel.Own)
    if (!ResourcesResource.deletedHere.contains(asked))
      throw new ClientErrorException(
        s"A ${ResourceAccess.kindWord(asked)} is deleted through its own service, which removes what it keeps elsewhere.",
        Response.Status.METHOD_NOT_ALLOWED
      )
    Resources.delete(db, rid)
  }

  /**
    * Puts a resource into a project, out of the one it was in: its owner's to do, who must be
    * able to write in the project.
    */
  override def moveToProject(kind: KindPlural, rid: Integer, asked: MoveToProject): Resource = {
    val project = Option(asked)
      .flatMap(a => Option(a.getProject))
      .getOrElse(throw new BadRequestException("Name the project to put it in."))
    move(kind, rid, Some(project))
  }

  /** Takes a resource out of the project it is in: its owner's to do. */
  override def removeFromProject(kind: KindPlural, rid: Integer): Resource = move(kind, rid, None)

  private def move(kind: KindPlural, rid: Integer, project: Option[Integer]): Resource = {
    val db = ctx
    val (resource, _) =
      ResourcesResource.require(db, KindNames.ofPlural(kind), rid, user, AccessLevel.Own)
    Resources.move(db, resource, project, user.getUid)
    Views.resource(db, Catalog.require(db, rid, user.getUid, AccessLevel.Read))
  }

  /** The versions of a resource, newest first. A kind without versions has none. */
  override def listVersions(kind: KindPlural, rid: Integer, conversation: Integer): VersionPage = {
    val db = ctx
    val asked = KindNames.ofPlural(kind)
    ResourcesResource.require(db, asked, rid, user, AccessLevel.Read)
    new VersionPage().items(Versions.list(db, asked, rid).map(version(rid, _)).asJava)
  }

  override def getVersion(
      kind: KindPlural,
      rid: Integer,
      vno: Integer,
      conversation: Integer
  ): Version = {
    val db = ctx
    val asked = KindNames.ofPlural(kind)
    val (resource, _) = ResourcesResource.require(db, asked, rid, user, AccessLevel.Read)
    val found = Versions
      .find(db, asked, rid, vno)
      .getOrElse(
        throw new NotFoundException(
          s"The ${ResourceAccess.kindWord(asked)} ${resource.getName} has no version $vno."
        )
      )
    // A request made for a conversation that opens one version read that version.
    Option(conversation)
      .filter(cid =>
        Conversations.find(db, cid, user.getUid).exists(_.standing.level >= AccessLevel.Write)
      )
      .foreach(cid => Conversations.recordRead(db, cid, rid, Some(vno)))
    version(rid, found)
  }

  private def version(rid: Integer, stored: Versions.Version): Version =
    new Version()
      .rid(rid)
      .vno(stored.vno)
      .creationTime(Views.time(stored.creationTime))
      .name(stored.name.orNull)

  private def page(
      words: Option[String],
      kind: Option[ResourceKindEnum],
      shared: java.lang.Boolean,
      createdIn: Option[Integer],
      project: Option[Integer],
      limit: Integer,
      cursor: String
  ): ResourcePage =
    ResourcesResource.page(ctx, user, words, kind, shared, createdIn, project, limit, cursor)
}

object ResourcesResource {

  /** The kinds that are rows of the database and nothing else, which the catalog deletes itself. */
  val deletedHere: Set[ResourceKindEnum] =
    Set(ResourceKindEnum.CONVERSATION, ResourceKindEnum.PROJECT)

  /** One page of the resources `user` reaches that match, newest first. */
  def page(
      ctx: DSLContext,
      user: SessionUser,
      words: Option[String],
      kind: Option[ResourceKindEnum],
      shared: java.lang.Boolean,
      createdIn: Option[Integer],
      project: Option[Integer],
      limit: Integer,
      cursor: String
  ): ResourcePage = {
    val size = Catalog.pageSize(Option(limit).map(_.intValue).getOrElse(0))
    val offset = Views.offsetOf(cursor)
    val rows = Catalog.search(
      ctx,
      user.getUid,
      words,
      kind,
      Option(shared).exists(_.booleanValue),
      createdIn,
      project,
      size,
      offset
    )
    new ResourcePage()
      .items(Views.resources(ctx, rows).asJava)
      .nextCursor(Views.nextCursor(offset, size, rows.size))
  }

  /**
    * The resource `rid` when it is of `kind` and the caller has `level` on it.
    *
    * @throws jakarta.ws.rs.NotFoundException when it is of another kind, as when there is none
    */
  def require(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      rid: Integer,
      user: SessionUser,
      level: AccessLevel
  ): (ResourceRecord, Standing) = {
    val found = Catalog.require(ctx, rid, user.getUid, level)
    if (found._1.getKind != kind)
      throw new NotFoundException(s"No ${ResourceAccess.kindWord(kind)} $rid.")
    found
  }

  /** Changes the shared fields of `rid` that are given: a writer's to do, the public flag its owner's. */
  def update(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      rid: Integer,
      user: SessionUser,
      name: Option[String],
      description: Option[String],
      isPublic: Option[java.lang.Boolean]
  ): Unit = {
    require(ctx, kind, rid, user, if (isPublic.isDefined) AccessLevel.Own else AccessLevel.Write)
    Resources.update(
      ctx,
      rid,
      name = name,
      // An empty description is no description.
      description = description.map(text => Option(text).map(_.trim).filter(_.nonEmpty)),
      isPublic = isPublic.map(_.booleanValue)
    )
  }

  /**
    * Records that the conversation a request names read `resource`, when the caller may write
    * in that conversation. A request that names a conversation it may not write in reads all
    * the same, and records nothing.
    */
  def recordRead(
      ctx: DSLContext,
      user: SessionUser,
      conversation: Integer,
      resource: ResourceRecord
  ): Unit =
    Option(conversation)
      .filter(_ != resource.getRid)
      .filter(cid =>
        Conversations.find(ctx, cid, user.getUid).exists(_.standing.level >= AccessLevel.Write)
      )
      .foreach(cid => Conversations.recordRead(ctx, cid, resource.getRid, None))
}
