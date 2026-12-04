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
import org.apache.texera.catalog.api.ExternalResourcesApi
import org.apache.texera.catalog.external.{GitHub, GitHubAddress}
import org.apache.texera.catalog.model.{
  AddExternalResource,
  ExternalFile,
  ExternalFileContent,
  ExternalFileList,
  ExternalProvider,
  ExternalResource,
  ExternalResourcePage,
  UpdateResource
}
import org.apache.texera.catalog.{Catalog, Conversations, ExternalResources}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.{ExternalProviderEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.resource.ResourceAccess.Standing
import org.apache.texera.resource.{AccessLevel, Resources}
import org.jooq.DSLContext

import java.util.Locale
import scala.jdk.CollectionConverters._

/**
  * The external resources: adding one by its address, pinned at the revision it is at, and
  * reading its files there. Listing, reading, changing and deleting one are what every kind has,
  * answered with the kind's own fields besides.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class ExternalResourcesResource(@Context request: SecurityContext) extends ExternalResourcesApi {
  import ExternalResourcesResource._

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  /**
    * Adds a repository the caller owns, pinned at the commit its branch is at now, or gives back
    * the one the caller already added of it, as it is.
    */
  override def addExternalResource(
      asked: AddExternalResource,
      conversation: Integer,
      project: Integer
  ): ExternalResource = {
    val address = GitHubAddress.parse(Option(asked).map(_.getUrl).orNull)
    val db = ctx
    // A conversation the request is made for, and a project it names, are checked before GitHub
    // is asked, and whether or not the repository was added before.
    Option(conversation).foreach(Conversations.require(db, _, user.getUid, AccessLevel.Write))
    Resources
      .projectFor(db, ResourceKindEnum.EXTERNAL_RESOURCE, user.getUid, Option(project))
      .left
      .foreach(refusal => throw refusal.exception)
    val (rid, added) = ExternalResources.owned(db, user.getUid, address.url) match {
      case Some(existing) => (existing, false)
      case None =>
        ExternalResources.add(
          db,
          user.getUid,
          ExternalProviderEnum.GITHUB,
          GitHub.current.resolve(address),
          Option(conversation),
          Option(project)
        )
    }
    val found = Catalog.require(db, rid, user.getUid, AccessLevel.Read)
    // One added before, made in another conversation or in none, is one this conversation read.
    if (!added && found._1.getCreatedIn != conversation)
      ResourcesResource.recordRead(db, user, conversation, found._1)
    view(db, found)
  }

  /** The external resources the caller reaches, newest first. */
  override def listExternalResources(
      q: String,
      shared: java.lang.Boolean,
      createdIn: Integer,
      project: Integer,
      limit: Integer,
      cursor: String,
      conversation: Integer
  ): ExternalResourcePage = {
    val db = ctx
    val size = Catalog.pageSize(Option(limit).map(_.intValue).getOrElse(0))
    val offset = Views.offsetOf(cursor)
    val rows = Catalog.search(
      db,
      user.getUid,
      Option(q),
      Some(ResourceKindEnum.EXTERNAL_RESOURCE),
      Option(shared).exists(_.booleanValue),
      Option(createdIn),
      Option(project),
      size,
      offset
    )
    new ExternalResourcePage()
      .items(views(db, rows).asJava)
      .nextCursor(Views.nextCursor(offset, size, rows.size))
  }

  override def getExternalResource(rid: Integer, conversation: Integer): ExternalResource = {
    val db = ctx
    val found = require(db, rid, AccessLevel.Read)
    ResourcesResource.recordRead(db, user, conversation, found._1)
    view(db, found)
  }

  /** Changes the shared fields that are given. Only its owner decides whether it is public. */
  override def updateExternalResource(rid: Integer, changes: UpdateResource): ExternalResource = {
    if (changes == null) throw new BadRequestException("Say what to change.")
    val db = ctx
    ResourcesResource.update(
      db,
      ResourceKindEnum.EXTERNAL_RESOURCE,
      rid,
      user,
      Option(changes.getName),
      Option(changes.getDescription),
      Option(changes.getIsPublic)
    )
    view(db, require(db, rid, AccessLevel.Read))
  }

  /** Deletes what Texera keeps of an external resource, which is its owner's to do. */
  override def deleteExternalResource(rid: Integer): Unit = {
    val db = ctx
    require(db, rid, AccessLevel.Own)
    Resources.delete(db, rid)
  }

  /** The files at the resource's revision in the order of their paths, or those in one folder. */
  override def listExternalResourceFiles(
      rid: Integer,
      prefix: String,
      conversation: Integer
  ): ExternalFileList = {
    val db = ctx
    val (resource, _) = require(db, rid, AccessLevel.Read)
    val pin = pinOf(db, rid)
    val files = ExternalResources.files(db, rid).filter(file => isIn(file.path, prefix))
    ResourcesResource.recordRead(db, user, conversation, resource)
    new ExternalFileList()
      .items(files.map(file => new ExternalFile().path(file.path).size(file.size)).asJava)
      .truncated(pin.truncated)
  }

  /**
    * One file at the resource's revision: its text, or why there is none. A file longer than
    * [[ExternalResources.MostText]] is not fetched.
    */
  override def readExternalResourceFile(
      rid: Integer,
      path: String,
      conversation: Integer
  ): ExternalFileContent = {
    val asked = Option(path)
      .map(_.dropWhile(_ == '/'))
      .filter(_.nonEmpty)
      .getOrElse(
        throw new BadRequestException("Name the file to read by its path, such as src/analysis.py.")
      )
    val db = ctx
    val (resource, _) = require(db, rid, AccessLevel.Read)
    val pin = pinOf(db, rid)
    val file = ExternalResources
      .file(db, rid, asked)
      .getOrElse(
        throw new NotFoundException(
          s"${resource.getName} has no file $asked at ${pin.revision}." +
            (if (pin.truncated) " Its list of files holds only part of them." else "")
        )
      )
    val content = new ExternalFileContent().path(file.path).revision(pin.revision).size(file.size)
    val text =
      if (file.size > ExternalResources.MostText) Left(ExternalResources.tooLong)
      else
        ExternalResources.text(
          GitHub.current.read(pin.url, pin.revision, file.path, ExternalResources.MostText)
        )
    ResourcesResource.recordRead(db, user, conversation, resource)
    text.fold(content.withheld, content.text)
  }

  /** The external resource `rid` when the caller has `level` on it. Another kind's is not there. */
  private def require(
      db: DSLContext,
      rid: Integer,
      level: AccessLevel
  ): (ResourceRecord, Standing) =
    ResourcesResource.require(db, ResourceKindEnum.EXTERNAL_RESOURCE, rid, user, level)

  private def pinOf(db: DSLContext, rid: Integer): ExternalResources.Pin =
    ExternalResources
      .pins(db, Seq(rid))
      .getOrElse(rid, throw new NotFoundException(s"No external resource $rid."))

  private def view(db: DSLContext, found: (ResourceRecord, Standing)): ExternalResource =
    views(db, Seq(found)).headOption
      .getOrElse(throw new NotFoundException(s"No external resource ${found._1.getRid}."))

  /** The external resources as the contract answers them: the shared fields and their own. */
  private def views(
      db: DSLContext,
      rows: Seq[(ResourceRecord, Standing)]
  ): Seq[ExternalResource] = {
    val (people, conversations) = Views.names(db, rows.map(_._1))
    val pins = ExternalResources.pins(db, rows.map(_._1.getRid))
    rows.flatMap {
      case (resource, standing) =>
        pins
          .get(resource.getRid)
          .map(pin =>
            Views
              .fill(new ExternalResource(), resource, standing, people, conversations)
              .provider(
                ExternalProvider.fromValue(pin.provider.getLiteral.toLowerCase(Locale.ROOT))
              )
              .url(pin.url)
              .revision(pin.revision)
              .ref(pin.ref.orNull)
              .fileCount(pin.fileCount)
          )
    }
  }
}

object ExternalResourcesResource {

  /**
    * Whether `path` is in the folder `prefix` names: `src` and `src/` both name the folder src;
    * a file's own path names the file. No prefix names the root.
    */
  def isIn(path: String, prefix: String): Boolean =
    Option(prefix).map(_.dropWhile(_ == '/')).filter(_.nonEmpty) match {
      case None                                 => true
      case Some(folder) if folder.endsWith("/") => path.startsWith(folder)
      case Some(named)                          => path == named || path.startsWith(named + "/")
    }
}
