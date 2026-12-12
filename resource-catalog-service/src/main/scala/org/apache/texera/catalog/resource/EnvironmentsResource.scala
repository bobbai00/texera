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
import org.apache.texera.catalog.api.EnvironmentsApi
import org.apache.texera.catalog.model.{
  CreateEnvironment,
  CreateEnvironmentVersion,
  Environment,
  EnvironmentBase,
  EnvironmentBuild,
  EnvironmentBuildStatus,
  EnvironmentHardware,
  EnvironmentPage,
  EnvironmentVersion,
  EnvironmentVersionPage,
  EnvironmentVersionRef,
  MoveToProject,
  UpdateResource
}
import org.apache.texera.catalog.{Catalog, Conversations}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.{
  EnvironmentBuildRecord,
  EnvironmentVersionRecord,
  ResourceRecord
}
import org.apache.texera.resource.ResourceAccess.Standing
import org.apache.texera.resource.{AccessLevel, Environments, Refusal, Resources}
import org.jooq.DSLContext

import scala.jdk.CollectionConverters._

/**
  * The environments' routes: the ones every kind has, with an environment's own models, and its
  * versions. Making an environment or a version asks for its builds, which the Computing Unit
  * Managing Service's builder takes from the database. Its access list is the generic one.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class EnvironmentsResource(@Context request: SecurityContext) extends EnvironmentsApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  private val Kind = ResourceKindEnum.ENVIRONMENT

  /** Makes an environment that the caller owns, private to them, with its first version. */
  override def createEnvironment(
      asked: CreateEnvironment,
      texeraProject: Integer,
      texeraConversation: Integer
  ): Environment = {
    if (asked == null) throw new BadRequestException("Name the environment, and say what it adds.")
    val db = ctx
    val rid = Environments
      .create(
        db,
        user.getUid,
        asked.getName,
        description = Option(asked.getDescription).map(_.trim).filter(_.nonEmpty),
        base = Option(asked.getBase).map(EnvironmentsResource.baseOf),
        requirements = Option(asked.getRequirements).map(_.asScala.toSeq).getOrElse(Seq.empty),
        gpu = Option(asked.getGpu).exists(_.booleanValue),
        createdIn = Option(texeraConversation),
        project = Option(texeraProject)
      )
      .fold(refusal => throw refusal.exception, identity)
    EnvironmentViews.environment(db, Catalog.require(db, rid, user.getUid, AccessLevel.Read))
  }

  /**
    * The environments the caller may use, newest first: their own, the ones shared with them, the
    * public ones, among them those that come with Texera.
    */
  override def listEnvironments(
      q: String,
      shared: java.lang.Boolean,
      createdIn: Integer,
      project: Integer,
      limit: Integer,
      cursor: String,
      texeraConversation: Integer
  ): EnvironmentPage = {
    val db = ctx
    val size = Catalog.pageSize(Option(limit).map(_.intValue).getOrElse(0))
    val offset = Views.offsetOf(cursor)
    val rows = Catalog.search(
      db,
      user.getUid,
      Option(q),
      Some(Kind),
      Option(shared).exists(_.booleanValue),
      Option(createdIn),
      Option(project),
      size,
      offset,
      withPublic = true
    )
    new EnvironmentPage()
      .items(EnvironmentViews.environments(db, rows).asJava)
      .nextCursor(Views.nextCursor(offset, size, rows.size))
  }

  override def getEnvironment(rid: Integer, texeraConversation: Integer): Environment = {
    val db = ctx
    val found = ResourcesResource.require(db, Kind, rid, user, AccessLevel.Read)
    ResourcesResource.recordRead(db, user, texeraConversation, found._1)
    EnvironmentViews.environment(db, found)
  }

  /** Changes the shared fields that are given; a new name must be one its owner has for no other. */
  override def updateEnvironment(rid: Integer, changes: UpdateResource): Environment = {
    if (changes == null) throw new BadRequestException("Say what to change.")
    val db = ctx
    Option(changes.getName).foreach { name =>
      val (resource, _) = ResourcesResource.require(db, Kind, rid, user, AccessLevel.Write)
      if (Environments.nameTaken(db, resource.getOwnerUid, name, except = Some(rid)))
        throw Refusal
          .Conflict(s"""Its owner already has an environment called "${name.trim}".""")
          .exception
    }
    ResourcesResource.update(
      db,
      Kind,
      rid,
      user,
      Option(changes.getName),
      Option(changes.getDescription),
      Option(changes.getIsPublic)
    )
    EnvironmentViews.environment(db, Catalog.require(db, rid, user.getUid, AccessLevel.Read))
  }

  /** Deletes an environment, its versions and their builds; refused while others are based on it. */
  override def deleteEnvironment(rid: Integer): Unit = {
    val db = ctx
    ResourcesResource.require(db, Kind, rid, user, AccessLevel.Own)
    Environments.delete(db, rid).fold(refusal => throw refusal.exception, identity)
  }

  override def moveEnvironmentToProject(rid: Integer, asked: MoveToProject): Environment = {
    val project = Option(asked)
      .flatMap(a => Option(a.getProject))
      .getOrElse(throw new BadRequestException("Name the project to put it in."))
    move(rid, Some(project))
  }

  override def removeEnvironmentFromProject(rid: Integer): Environment = move(rid, None)

  private def move(rid: Integer, project: Option[Integer]): Environment = {
    val db = ctx
    val (resource, _) = ResourcesResource.require(db, Kind, rid, user, AccessLevel.Own)
    Resources.move(db, resource, project, user.getUid)
    EnvironmentViews.environment(db, Catalog.require(db, rid, user.getUid, AccessLevel.Read))
  }

  override def listEnvironmentVersions(
      rid: Integer,
      texeraConversation: Integer
  ): EnvironmentVersionPage = {
    val db = ctx
    ResourcesResource.require(db, Kind, rid, user, AccessLevel.Read)
    new EnvironmentVersionPage()
      .items(EnvironmentViews.versions(db, Environments.versions(db, rid)).asJava)
  }

  /** Adds a version, which the caller must be able to write in, and asks for its builds. */
  override def createEnvironmentVersion(
      rid: Integer,
      asked: CreateEnvironmentVersion
  ): EnvironmentVersion = {
    val db = ctx
    ResourcesResource.require(db, Kind, rid, user, AccessLevel.Write)
    val body = Option(asked)
    val version = Environments
      .addVersion(
        db,
        user.getUid,
        rid,
        base = body.flatMap(a => Option(a.getBase)).map(EnvironmentsResource.baseOf),
        requirements = body.flatMap(a => Option(a.getRequirements)).map(_.asScala.toSeq),
        gpu = body.flatMap(a => Option(a.getGpu)).map(_.booleanValue),
        python = body.flatMap(a => Option(a.getPython))
      )
      .fold(refusal => throw refusal.exception, identity)
    EnvironmentViews.versions(db, Seq(version)).head
  }

  override def getEnvironmentVersion(
      rid: Integer,
      vno: Integer,
      texeraConversation: Integer
  ): EnvironmentVersion = {
    val db = ctx
    val (resource, _) = ResourcesResource.require(db, Kind, rid, user, AccessLevel.Read)
    val version = Environments
      .find(db, rid, vno)
      .getOrElse(
        throw new NotFoundException(
          s"""The environment "${resource.getName}" has no version $vno."""
        )
      )
    // A request made for a conversation that opens one version read that version.
    Option(texeraConversation)
      .filter(cid =>
        Conversations.find(db, cid, user.getUid).exists(_.standing.level >= AccessLevel.Write)
      )
      .foreach(cid => Conversations.recordRead(db, cid, rid, Some(vno)))
    EnvironmentViews.versions(db, Seq(version)).head
  }
}

object EnvironmentsResource {
  def baseOf(asked: EnvironmentBase): Environments.Base = {
    if (asked.getRid == null) throw new BadRequestException("Name the environment it is based on.")
    Environments.Base(asked.getRid, Option(asked.getVno))
  }
}

/** Turns what the environment tables hold into what the contract answers. */
object EnvironmentViews {

  def environment(ctx: DSLContext, row: (ResourceRecord, Standing)): Environment =
    environments(ctx, Seq(row)).head

  /** The environments, each with its newest version, with what goes with them read once. */
  def environments(ctx: DSLContext, rows: Seq[(ResourceRecord, Standing)]): Seq[Environment] = {
    val (people, related) = Views.names(ctx, rows.map(_._1))
    val envids = rows.map(_._1.getRid)
    val keys = Environments.builtinKeys(ctx, envids)
    val newest = Environments.newestOf(ctx, envids)
    val shown = versions(ctx, newest.values.toSeq).map(version => version.getRid -> version).toMap
    rows.map {
      case (resource, standing) =>
        Views
          .fill(new Environment(), resource, standing, people, related)
          .builtinKey(keys.get(resource.getRid).orNull)
          .latest(shown.get(resource.getRid).orNull)
    }
  }

  /** The versions, with their bases, their Python and their builds, read once for all of them. */
  def versions(ctx: DSLContext, records: Seq[EnvironmentVersionRecord]): Seq[EnvironmentVersion] = {
    val chains = Environments.chainsOf(ctx, records.map(_.getEvid))
    val bases = chains.values.flatten.map(version => version.getEvid -> version).toMap
    val baseEnvids = records.flatMap(r => Option(r.getBaseEvid)).flatMap(bases.get).map(_.getEnvid)
    val baseResources = Catalog.resources(ctx, baseEnvids)
    val baseKeys = Environments.builtinKeys(ctx, baseEnvids)
    val people = Catalog.people(ctx, records.flatMap(r => Option(r.getCreatorUid)))
    val builds = Environments.buildsOf(ctx, records.map(_.getEvid))
    records.map { record =>
      new EnvironmentVersion()
        .rid(record.getEnvid)
        .vno(record.getVno)
        .creationTime(Views.time(record.getCreationTime))
        .createdBy(Option(record.getCreatorUid).flatMap(people.get).map(Views.userRef).orNull)
        .base(
          Option(record.getBaseEvid)
            .flatMap(bases.get)
            .map(base =>
              new EnvironmentVersionRef()
                .rid(base.getEnvid)
                .name(baseResources.get(base.getEnvid).map(_.getName).getOrElse(""))
                .vno(base.getVno)
                .builtinKey(baseKeys.get(base.getEnvid).orNull)
            )
            .orNull
        )
        .python(Environments.pythonOf(chains.getOrElse(record.getEvid, Seq(record))))
        .requirements(record.getRequirements.toSeq.asJava)
        .gpu(record.getGpu)
        .builds(builds.getOrElse(record.getEvid, Seq.empty).map(build).asJava)
    }
  }

  def build(record: EnvironmentBuildRecord): EnvironmentBuild =
    new EnvironmentBuild()
      .bid(record.getBid)
      .status(EnvironmentBuildStatus.fromValue(record.getStatus.getLiteral))
      .hardware(EnvironmentHardware.fromValue(record.getHardware.getLiteral))
      .arch(record.getArch)
      .current(Environments.isCurrent(record))
      .error(record.getError)
      .pythonFull(record.getPythonFull)
      .packages(Option(record.getPackages).map(_.toSeq.asJava).orNull)
      .archiveBytes(record.getArchiveBytes)
      .createdAt(Views.time(record.getCreatedAt))
      .finishedAt(Option(record.getFinishedAt).map(Views.time).orNull)
}
