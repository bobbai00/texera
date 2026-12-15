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

import jakarta.ws.rs._
import jakarta.ws.rs.core.{HttpHeaders, MediaType, Response, StreamingOutput}
import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.amber.core.storage.{
  Datasets,
  FileResolver,
  Models,
  RepositoryKind,
  ResourceType
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.tables.DatasetUploadSession.DATASET_UPLOAD_SESSION
import org.apache.texera.dao.jooq.generated.tables.DatasetUploadSessionPart.DATASET_UPLOAD_SESSION_PART
import org.apache.texera.dao.jooq.generated.tables.DatasetVersion.DATASET_VERSION
import org.apache.texera.dao.jooq.generated.tables.ModelUploadSession.MODEL_UPLOAD_SESSION
import org.apache.texera.dao.jooq.generated.tables.ModelUploadSessionPart.MODEL_UPLOAD_SESSION_PART
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.dao.jooq.generated.tables.records.{
  DatasetRecord,
  DatasetUploadSessionPartRecord,
  DatasetUploadSessionRecord,
  ModelRecord,
  ModelUploadSessionPartRecord,
  ModelUploadSessionRecord
}
import org.apache.texera.filespace.{
  FileSpace,
  PathConflictException,
  UploadException,
  Uploads,
  VersionManifest,
  VersionPlace,
  VersionedFolders
}
import org.apache.texera.resource.{AccessLevel, Versions}
import org.apache.texera.service.`type`.FileNode
import org.apache.texera.service.util.S3StorageClient.{
  MAXIMUM_NUM_OF_MULTIPART_S3_PARTS,
  MINIMUM_NUM_OF_MULTIPART_S3_PART,
  PHYSICAL_ADDRESS_EXPIRATION_TIME_HRS
}
import org.apache.texera.service.util.{ByteRange, DownloadTokens, FileSpaceInstance}
import org.jooq.exception.DataAccessException
import org.jooq.impl.DSL
import org.jooq.impl.DSL.{inline => inl}
import org.jooq.{DSLContext, Record, Record2, Result, Table, TableField}

import java.io.{EOFException, InputStream, OutputStream}
import java.net.{URLDecoder, URLEncoder}
import java.nio.channels.{Channels, FileChannel}
import java.nio.charset.StandardCharsets
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardOpenOption.READ
import java.nio.file.{Files, NoSuchFileException, Path}
import java.sql.SQLException
import java.time.OffsetDateTime
import java.util.zip.{ZipEntry, ZipOutputStream}
import java.util.{Locale, Optional, UUID}
import scala.collection.mutable.ListBuffer
import scala.jdk.CollectionConverters._
import scala.util.{Try, Using}

/**
  * Describes where a resource's files live and how its in-progress uploads are tracked: its
  * [[RepositoryKind]] (the id column, and what a user may do with one), its folders in the
  * file space, the columns of its version table that say which version is the latest and how
  * much it holds, the [[UploadLimits]] this type is held to, and the `*_upload_session` and
  * `*_upload_session_part` tables that back resumable multipart uploads. Naming them keeps one
  * implementation of the upload engine serving every resource type, so adding the next one
  * costs a descriptor rather than another copy of the locking, part-size and resume rules.
  *
  * @param foldersIn the versions and the staging of this kind's resources, in a file space
  * @tparam R record type of the resource table
  * @tparam S record type of the upload-session table
  * @tparam P record type of the upload-session-part table
  */
case class ResourceStorage[R <: Record, S <: Record, P <: Record](
    kind: RepositoryKind[R],
    resourceType: ResourceType.Value,
    uploadLimits: UploadLimits,
    foldersIn: FileSpace => VersionedFolders,
    versionResourceId: TableField[_ <: Record, Integer],
    versionNumber: TableField[_ <: Record, Integer],
    versionSizeBytes: TableField[_ <: Record, java.lang.Long],
    sessionResourceId: TableField[S, Integer],
    sessionUid: TableField[S, Integer],
    sessionFilePath: TableField[S, String],
    sessionUploadId: TableField[S, String],
    sessionNumParts: TableField[S, Integer],
    sessionFileSize: TableField[S, java.lang.Long],
    sessionPartSize: TableField[S, java.lang.Long],
    sessionCreatedAt: TableField[S, OffsetDateTime],
    partUploadId: TableField[P, String],
    partNumber: TableField[P, Integer],
    partEtag: TableField[P, String]
) {
  def sessionTable: Table[S] = sessionResourceId.getTable
  def partTable: Table[P] = partUploadId.getTable
  def versionTable: Table[_ <: Record] = versionNumber.getTable

  /** The versions and the staging of this kind's resources, in the service's file space. */
  def folders: VersionedFolders = foldersIn(FileSpaceInstance.getInstance())

  /** The uploads of files into the staging of this kind's resources. */
  def uploads: Uploads = new Uploads(folders)

  /**
    * The number of the latest version of `id`, the one its versions were numbered up to: None
    * for a resource that has no version.
    */
  def latestVersion(ctx: DSLContext, id: Integer): Option[Int] =
    Option(
      ctx
        .select(DSL.max(versionNumber))
        .from(versionTable)
        .where(versionResourceId.eq(id))
        .fetchOne()
        .value1()
    ).map(_.intValue())

  /** Whether `id` has a version numbered `version`: a folder that no row names is no version. */
  def hasVersion(ctx: DSLContext, id: Integer, version: Integer): Boolean =
    ctx.fetchExists(versionTable, versionResourceId.eq(id).and(versionNumber.eq(version)))

  /**
    * How many bytes the latest version of each of `ids` holds, as its row says: a resource
    * that has no version is not in the answer.
    */
  def sizes(ctx: DSLContext, ids: Seq[Integer]): Map[Integer, Long] =
    ids
      // A statement takes a bounded number of values.
      .grouped(1000)
      .flatMap { some =>
        ctx
          .select(versionResourceId, versionSizeBytes)
          .distinctOn(versionResourceId)
          .from(versionTable)
          .where(versionResourceId.in(some.asJava))
          .orderBy(versionResourceId.asc(), versionNumber.desc())
          .fetch()
          .asScala
          .map(row => row.value1() -> row.value2().longValue())
      }
      .toMap

  /** How many bytes the latest version of `id` holds: 0 for a resource that has no version. */
  def sizeOf(ctx: DSLContext, id: Integer): Long = sizes(ctx, Seq(id)).getOrElse(id, 0L)
}

object ResourceStorage {

  val Dataset: ResourceStorage[
    DatasetRecord,
    DatasetUploadSessionRecord,
    DatasetUploadSessionPartRecord
  ] =
    ResourceStorage(
      kind = Datasets,
      resourceType = ResourceType.Dataset,
      uploadLimits = UploadLimits.Dataset,
      foldersIn = VersionedFolders.datasets,
      versionResourceId = DATASET_VERSION.DID,
      versionNumber = DATASET_VERSION.VNO,
      versionSizeBytes = DATASET_VERSION.SIZE_BYTES,
      sessionResourceId = DATASET_UPLOAD_SESSION.DID,
      sessionUid = DATASET_UPLOAD_SESSION.UID,
      sessionFilePath = DATASET_UPLOAD_SESSION.FILE_PATH,
      sessionUploadId = DATASET_UPLOAD_SESSION.UPLOAD_ID,
      sessionNumParts = DATASET_UPLOAD_SESSION.NUM_PARTS_REQUESTED,
      sessionFileSize = DATASET_UPLOAD_SESSION.FILE_SIZE_BYTES,
      sessionPartSize = DATASET_UPLOAD_SESSION.PART_SIZE_BYTES,
      sessionCreatedAt = DATASET_UPLOAD_SESSION.CREATED_AT,
      partUploadId = DATASET_UPLOAD_SESSION_PART.UPLOAD_ID,
      partNumber = DATASET_UPLOAD_SESSION_PART.PART_NUMBER,
      partEtag = DATASET_UPLOAD_SESSION_PART.ETAG
    )

  val Model: ResourceStorage[
    ModelRecord,
    ModelUploadSessionRecord,
    ModelUploadSessionPartRecord
  ] =
    ResourceStorage(
      kind = Models,
      resourceType = ResourceType.Model,
      uploadLimits = UploadLimits.Model,
      foldersIn = VersionedFolders.models,
      versionResourceId = MODEL_VERSION.MID,
      versionNumber = MODEL_VERSION.VNO,
      versionSizeBytes = MODEL_VERSION.SIZE_BYTES,
      sessionResourceId = MODEL_UPLOAD_SESSION.MID,
      sessionUid = MODEL_UPLOAD_SESSION.UID,
      sessionFilePath = MODEL_UPLOAD_SESSION.FILE_PATH,
      sessionUploadId = MODEL_UPLOAD_SESSION.UPLOAD_ID,
      sessionNumParts = MODEL_UPLOAD_SESSION.NUM_PARTS_REQUESTED,
      sessionFileSize = MODEL_UPLOAD_SESSION.FILE_SIZE_BYTES,
      sessionPartSize = MODEL_UPLOAD_SESSION.PART_SIZE_BYTES,
      sessionCreatedAt = MODEL_UPLOAD_SESSION.CREATED_AT,
      partUploadId = MODEL_UPLOAD_SESSION_PART.UPLOAD_ID,
      partNumber = MODEL_UPLOAD_SESSION_PART.PART_NUMBER,
      partEtag = MODEL_UPLOAD_SESSION_PART.ETAG
    )
}

/**
  * The upload and version-file machinery shared by every versioned file resource.
  *
  * The files are folders of the file space (design/file-space.md): a published version is
  * `<kind>/<id>/<version>`, and what waits to be the next version is staged beside them
  * ([[VersionedFolders]], [[Uploads]]). Whatever changes what is staged for a resource, and
  * whatever publishes it, holds the resource's row meanwhile ([[Versions.lock]]), so the two
  * never run at once for one resource; what only reads takes no lock.
  *
  * Every method here was previously duplicated per resource; the two copies differed only in
  * which jOOQ columns they named. Keeping one implementation means the locking protocol
  * (`FOR UPDATE NOWAIT`, SQLState 55P03 to 409), the part-size arithmetic and its overflow
  * guards, the idempotency of a part and the resume/restart rules are defined once.
  */
object ResourceUploadService {

  private val MultipartOperations = Seq("list", "init", "finish", "abort")

  /** The multipart `type` query param, lower-cased; a 400 when it is missing or unknown. */
  def multipartOperationOrThrow(operationType: String): String = {
    val operation = Option(operationType).map(_.trim.toLowerCase).getOrElse("")
    if (!MultipartOperations.contains(operation)) {
      throw new BadRequestException(
        s"Invalid type parameter. Use ${MultipartOperations.map(o => s"'$o'").mkString(", ")}."
      )
    }
    operation
  }

  private def context: DSLContext =
    SqlServer
      .getInstance()
      .createDSLContext()

  private def noAccessMessage[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P]
  ): String = s"User has no access to this ${s.kind.label}"

  /**
    * Holds the row of a resource for a change of what is staged for it, by a caller who may
    * write it ([[Versions.lock]]). The caller is asked about again once the row is held: a
    * resource deleted while this waited for its row is gone, and a row that is gone holds
    * nothing.
    */
  private def holdForChange[R <: Record, S <: Record, P <: Record](
      ctx: DSLContext,
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      uid: Integer
  ): Unit = {
    def requireWriteAccess(): Unit =
      if (s.kind.levelOf(ctx, resourceId, uid) < AccessLevel.Write)
        throw new ForbiddenException(noAccessMessage(s))
    requireWriteAccess()
    Versions.lock(ctx, resourceId)
    requireWriteAccess()
  }

  /** The path a request names: percent-decoded, as its clients encode it, and normalized. */
  private def filePathOf(encodedFilePath: String): String = {
    if (encodedFilePath == null || encodedFilePath.isEmpty)
      throw new BadRequestException("filePath is required")
    ResourceNaming.validateAndNormalizeFilePathOrThrow(
      URLDecoder.decode(encodedFilePath, StandardCharsets.UTF_8.name())
    )
  }

  /**
    * Runs a step on the file space, and says what it refuses of a request as the error the
    * request gets: a file where a folder is needed is a conflict with what is staged, which
    * the caller settles by taking one of the two back.
    */
  private def inFileSpace[T](step: => T): T =
    try step
    catch {
      case conflict: PathConflictException =>
        throw new WebApplicationException(conflict.getMessage, Response.Status.CONFLICT)
      case wrong: UploadException =>
        throw new BadRequestException(wrong.getMessage)
    }

  /** What a version holds, as its manifest says; a 404 for a version whose files are not there. */
  private def manifestOrThrow[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      version: Integer
  ): VersionManifest =
    s.folders
      .manifest(resourceId, version)
      .getOrElse(
        throw new NotFoundException(
          s"The files of version $version of ${s.kind.label} $resourceId were not found"
        )
      )

  /**
    * Builds the file nodes of one published version, plus the version's total size.
    *
    * The tree is rooted at the resource-type prefix, so the paths it yields resolve against
    * the right table when they are handed back to `FileResolver`.
    *
    * @param version the version's number among those of its resource
    */
  def versionRootFileNodes[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      version: Integer,
      ownerEmail: String,
      resourceName: String,
      versionName: String
  ): (List[FileNode], Long) = {
    val manifest = manifestOrThrow(s, resourceId, version)
    val rootNode = FileNode
      .ofVersions(
        s.resourceType,
        Map((ownerEmail, resourceName, versionName) -> manifest.files)
      )
      .head

    val ownerFileNode = rootNode.getChildren.headOption.getOrElse(
      throw new IllegalStateException(
        s"File tree for $resourceName is missing its owner node"
      )
    )

    val nodes = ownerFileNode.children.get
      .find(_.getName == resourceName)
      .head
      .children
      .get
      .find(_.getName == versionName)
      .head
      .children
      .get

    (nodes, manifest.size)
  }

  // ===========================================================================
  // Versions
  // ===========================================================================

  /**
    * Builds the folder of the next version of a resource from the version before it and from
    * what is staged, and answers with what the version holds. The caller has taken the
    * version's number in this transaction ([[Versions.next]]), which holds the resource's row,
    * and writes the version's row next: the row is what makes the version exist.
    *
    * Once the transaction is committed the caller clears what the version took from staging
    * ([[settleVersion]]).
    *
    * @param version the new version's number: the one after the latest
    * @throws jakarta.ws.rs.WebApplicationException 400 when nothing is staged, 409 when a file
    *                                               is staged where a folder is needed
    */
  def publishVersion[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      version: Int
  ): VersionManifest = {
    val previous = Option.when(version > 1)(version - 1)
    if (s.folders.staged(resourceId, previous).isEmpty) {
      throw new WebApplicationException(
        s"No changes detected in ${s.kind.label}. Version creation aborted.",
        Response.Status.BAD_REQUEST
      )
    }
    inFileSpace(s.folders.publish(resourceId, previous, version))
  }

  /**
    * Clears from staging what a version took, once the version's row is committed. A failure
    * here leaves the version as it is, and staging holding files that are the version's own:
    * those count as no change, and the next version takes them for what they are.
    */
  def settleVersion[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      version: Int
  ): Unit =
    withTransaction(context) { ctx =>
      Versions.lock(ctx, resourceId)
      s.folders.settle(resourceId, version)
    }

  // ===========================================================================
  // Downloads
  // ===========================================================================

  /**
    * The whole presign-download endpoint: resolve the file a logical path names
    * (`/<kind>/<owner email>/<name>/<version>/<file>`), check that the caller may read the
    * resource it is a file of, and hand back a link to it. Both resources' endpoints are this
    * call.
    *
    * The link leads to this service's own download route, with a token in place of the
    * caller's ([[DownloadTokens]]): it is relative to the service's origin, and whoever holds
    * it reads the file while it lasts.
    *
    * @param uid the caller, or null for one who is not signed in and reads what is public
    */
  def presignedUrlResponse[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      encodedUrl: String,
      uid: Integer
  ): Response = {
    if (encodedUrl == null || encodedUrl.isEmpty)
      throw new BadRequestException("filePath is required")
    val logicalPath = URLDecoder.decode(encodedUrl, StandardCharsets.UTF_8.name())
    def notFound = new NotFoundException(s"File '$logicalPath' not found")

    val file =
      try FileResolver.resolveVersionedFile(logicalPath, reader = None)
      catch { case _: FileNotFoundException => throw notFound }
    // Read access is checked on the resource the file is of, and a path of the other kind
    // names nothing this route may hand out.
    val readable = file.resourceType == s.resourceType &&
      withTransaction(context)(ctx => s.kind.levelOf(ctx, file.id, uid) >= AccessLevel.Read)
    if (!readable) throw new ForbiddenException(noAccessMessage(s))

    // A path that names no file in a folder (a name of "..") is no file of the version.
    val there = Try(s.folders.fileOf(file.id, file.version, file.path))
      .map(Files.isRegularFile(_, NOFOLLOW_LINKS))
      .getOrElse(false)
    if (!there) throw notFound

    val version = VersionPlace(s.folders.kind, file.id, file.version)
    Response.ok(Map("presignedUrl" -> downloadLink(s, version, file.path))).build()
  }

  /**
    * A link to a file of a version, for a reader who was checked: relative to this service's
    * origin, where the gateway routes it as it routes the resource's other paths.
    */
  def downloadLink[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      version: VersionPlace,
      path: String
  ): String = s"/api/${s.resourceType}/download?token=${DownloadTokens.tokenFor(version, path)}"

  // What a browser shows from a link, and runs nothing of: these go out as what they are, so
  // that a page shows a cover or plays a recording from its link. Everything else goes out as
  // bytes to save. A file is served from the origin of the app now, where a page a user
  // uploaded would otherwise run as the app's own.
  private val ShownAs: Map[String, String] = Map(
    "jpg" -> "image/jpeg",
    "jpeg" -> "image/jpeg",
    "png" -> "image/png",
    "gif" -> "image/gif",
    "webp" -> "image/webp",
    "bmp" -> "image/bmp",
    "avif" -> "image/avif",
    "mp4" -> "video/mp4",
    "webm" -> "video/webm",
    "mov" -> "video/quicktime",
    "mp3" -> "audio/mpeg",
    "wav" -> "audio/wav",
    "ogg" -> "audio/ogg",
    "m4a" -> "audio/mp4",
    "flac" -> "audio/flac"
  )

  private def mediaTypeOf(fileName: String): String = {
    val dot = fileName.lastIndexOf('.')
    val extension = if (dot < 0) "" else fileName.substring(dot + 1).toLowerCase(Locale.ROOT)
    ShownAs.getOrElse(extension, "application/octet-stream")
  }

  // `attachment` with the file's name: a plain one for a client that reads no other, and the
  // name itself as RFC 5987 writes one.
  private def attachment(fileName: String): String = {
    val plain = fileName.map(c => if (c >= ' ' && c < 127 && c != '"' && c != '\\') c else '_')
    val encoded = URLEncoder
      .encode(fileName, StandardCharsets.UTF_8)
      .replace("+", "%20")
      .replace("*", "%2A")
    s"""attachment; filename="$plain"; filename*=UTF-8''$encoded"""
  }

  // `length` bytes of a file from `first`, written as they are read.
  private def bytesOf(file: Path, first: Long, length: Long): StreamingOutput =
    new StreamingOutput {
      override def write(output: OutputStream): Unit =
        Using.resource(FileChannel.open(file, READ)) { channel =>
          val to = Channels.newChannel(output)
          var sent = 0L
          while (sent < length) {
            val moved = channel.transferTo(first + sent, length - sent, to)
            if (moved <= 0)
              throw new EOFException(s"$file ended before byte ${first + length} of it")
            sent += moved
          }
        }
    }

  /**
    * The whole download endpoint: the file a link's token names, or the part of it a `Range`
    * header asks for. The token is what lets the caller read (see [[presignedUrlResponse]]),
    * so the route asks for no other; the version it names must still be there.
    *
    * @param token the token of the link, as [[DownloadTokens.tokenFor]] made it
    * @param range the request's `Range` header, or null
    */
  def downloadResponse[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      token: String,
      range: String
  ): Response = {
    val download = DownloadTokens
      .read(token)
      .filter(_.version.kind == s.folders.kind)
      .getOrElse(throw new ForbiddenException("The download link is not valid, or has run out."))
    val id = Integer.valueOf(download.version.id)
    val version = Integer.valueOf(download.version.version)
    val file = s.folders.fileOf(id, version, download.path)
    // The row is what makes a version exist: the folder of a deleted resource may outlast it.
    if (!s.hasVersion(context, id, version) || !Files.isRegularFile(file, NOFOLLOW_LINKS))
      throw new NotFoundException("The file is no longer there.")

    val size = Files.size(file)
    val fileName = file.getFileName.toString
    def answer(status: Response.Status, first: Long, length: Long): Response.ResponseBuilder =
      Response
        .status(status)
        .entity(bytesOf(file, first, length))
        .`type`(mediaTypeOf(fileName))
        .header(HttpHeaders.CONTENT_LENGTH, length)
        .header("Accept-Ranges", "bytes")
        .header(HttpHeaders.CONTENT_DISPOSITION, attachment(fileName))
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "default-src 'none'; sandbox")

    ByteRange.of(range, size) match {
      case ByteRange.Whole => answer(Response.Status.OK, 0L, size).build()
      case part: ByteRange.Part =>
        answer(Response.Status.PARTIAL_CONTENT, part.first, part.length)
          .header("Content-Range", s"bytes ${part.first}-${part.last}/$size")
          .build()
      case ByteRange.NotSatisfiable =>
        // With words of its own: a refusal that has none is left to the server, which sends a
        // page of its own in its place, without these headers.
        Response
          .status(Response.Status.REQUESTED_RANGE_NOT_SATISFIABLE)
          .entity(s"The file has $size bytes, and none of those the request asked for.")
          .`type`(MediaType.TEXT_PLAIN)
          .header("Accept-Ranges", "bytes")
          .header("Content-Range", s"bytes */$size")
          .header("X-Content-Type-Options", "nosniff")
          .build()
    }
  }

  /**
    * Streams every file of one published version as a ZIP.
    *
    * Resolving which version, and whether the caller may download it, stays with the
    * resource: the download flag is not part of [[ResourceStorage]]. This is the part that
    * is identical either way -- listing the version's files and piping them into a zip.
    *
    * @param version the version's number among those of its resource
    */
  def versionZipResponse[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      version: Integer,
      displayName: String,
      versionName: String
  ): Response = {
    val folders = s.folders
    val files = manifestOrThrow(s, resourceId, version).files

    if (files.isEmpty) {
      Response
        .status(Response.Status.NOT_FOUND)
        .entity(s"No files found in version '$versionName' of '$displayName'")
        .build()
    } else {
      val streamingOutput = new StreamingOutput {
        override def write(outputStream: OutputStream): Unit = {
          val zipOut = new ZipOutputStream(outputStream)
          try {
            files.foreach { file =>
              zipOut.putNextEntry(new ZipEntry(file.path))
              Files.copy(folders.fileOf(resourceId, version, file.path), zipOut)
              zipOut.closeEntry()
            }
          } finally {
            zipOut.close()
          }
        }
      }

      Response
        .ok(streamingOutput, "application/zip")
        .header("Content-Disposition", s"""attachment; filename="$displayName-$versionName.zip"""")
        .build()
    }
  }

  // ===========================================================================
  // Staged changes
  // ===========================================================================

  /** What the next version of a resource would change of its latest one. Requires read access. */
  def stagedChanges[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      uid: Integer
  ): List[org.apache.texera.service.`type`.Diff] = {
    val latest = withTransaction(context) { ctx =>
      if (s.kind.levelOf(ctx, resourceId, uid) < AccessLevel.Read) {
        throw new ForbiddenException(noAccessMessage(s))
      }
      s.latestVersion(ctx, resourceId)
    }
    s.folders
      .staged(resourceId, latest)
      .map(change =>
        org.apache.texera.service.`type`.Diff(
          change.path,
          "object",
          change.change.name,
          change.size
        )
      )
      .toList
  }

  /** Discards one staged change, restoring the file to its last published state. */
  def resetStagedChange[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      encodedFilePath: String,
      uid: Integer
  ): Response =
    withTransaction(context) { ctx =>
      holdForChange(ctx, s, resourceId, uid)
      s.folders.unstage(resourceId, filePathOf(encodedFilePath))
      Response.ok().build()
    }

  /**
    * Reports which of the requested files the resource already holds at the same size,
    * so a client can skip re-uploading them. Published and staged files both count. A
    * staged deletion contributes no match of its own, but it does not withdraw the
    * published file either -- behaviour carried over verbatim from the dataset endpoint
    * this was extracted from.
    */
  def matchExistingUploads[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      uid: Integer,
      request: org.apache.texera.service.`type`.ExistingUploadFilesRequest
  ): Response = {
    val latest = withTransaction(context) { ctx =>
      if (s.kind.levelOf(ctx, resourceId, uid) < AccessLevel.Write) {
        throw new ForbiddenException(noAccessMessage(s))
      }
      s.latestVersion(ctx, resourceId)
    }

    val requested = Option(request)
      .flatMap(r => Option(r.files))
      .getOrElse(List.empty)
      .map { file =>
        val originalPath = file.path
        val path = ResourceNaming.validateAndNormalizeFilePathOrThrow(originalPath)
        if (file.sizeBytes < 0L) throw new BadRequestException("sizeBytes must be >= 0")
        (path, originalPath, file.sizeBytes)
      }

    val published = latest
      .map(version => manifestOrThrow(s, resourceId, version).files.map(f => f.path -> f.size))
      .getOrElse(Seq.empty)
    val staged = s.folders
      .staged(resourceId, latest)
      .filterNot(_.change.name.equalsIgnoreCase("removed"))
      .flatMap(change => change.size.map(change.path -> _))

    val existing = (published ++ staged).toMap
    val matches = requested
      .collect {
        case (path, originalPath, size) if existing.get(path).contains(size) => originalPath
      }
      .distinct
      .sorted

    Response.ok(Map("filePaths" -> matches.asJava)).build()
  }

  /**
    * Leaves one file out of a resource's next version: a staged file is taken out of
    * staging, and a file of the latest version is marked as removed.
    */
  def deleteStagedFile[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      encodedFilePath: String,
      uid: Integer
  ): Response = {
    withTransaction(context) { ctx =>
      holdForChange(ctx, s, resourceId, uid)
      val filePath = filePathOf(encodedFilePath)
      if (!s.folders.remove(resourceId, filePath, s.latestVersion(ctx, resourceId))) {
        throw new NotFoundException(s"File '$filePath' not found")
      }

      Response.ok().build()
    }
  }

  // ===========================================================================
  // Uploads
  // ===========================================================================

  /**
    * Uploads one file in one request: the stream is written into the file space as an upload
    * of one part, and staged at its path once it is whole. A stream that fails on the way
    * leaves nothing staged.
    */
  def uploadOneFile[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      resourceId: Integer,
      encodedFilePath: String,
      fileStream: InputStream,
      uid: Integer
  ): Response = {
    // Defined at the top so the catch block can take back what was written
    var upload: Option[String] = None

    def requireWriteAccess(ctx: DSLContext): Unit =
      if (s.kind.levelOf(ctx, resourceId, uid) < AccessLevel.Write)
        throw new ForbiddenException(noAccessMessage(s))

    try {
      withTransaction(context)(requireWriteAccess)
      val filePath = filePathOf(encodedFilePath)

      val name = UUID.randomUUID().toString
      s.uploads.init(resourceId, name)
      upload = Some(name)
      val written = s.uploads.writePart(resourceId, name, 0L, fileStream)
      fileStream.close()

      withTransaction(context) { ctx =>
        // The resource may be gone since the stream began, or no longer the caller's to write.
        holdForChange(ctx, s, resourceId, uid)
        inFileSpace(s.uploads.finish(resourceId, name, filePath, written.size))
      }

      Response.ok(Map("message" -> s"Uploaded $filePath")).build()
    } catch {
      case e: Exception =>
        // best-effort cleanup; never let an abort failure mask the original error
        upload.foreach(name => Try(s.uploads.abort(resourceId, name)))
        e match {
          case web: WebApplicationException => throw web
          case other =>
            throw new WebApplicationException(
              s"Failed to upload file to ${s.kind.label}: ${other.getMessage}",
              other
            )
        }
    }
  }

  def listUploads[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      did: Integer,
      requesterUid: Int
  ): Response = {
    withTransaction(context) { ctx =>
      if (s.kind.levelOf(ctx, did, requesterUid) < AccessLevel.Write) {
        throw new ForbiddenException(noAccessMessage(s))
      }

      val filePaths =
        ctx
          .selectDistinct(s.sessionFilePath)
          .from(s.sessionTable)
          .where(s.sessionResourceId.eq(did))
          .and(
            DSL.condition(
              "created_at > current_timestamp - (? * interval '1 hour')",
              PHYSICAL_ADDRESS_EXPIRATION_TIME_HRS
            )
          )
          .orderBy(s.sessionFilePath.asc())
          .fetch(s.sessionFilePath)
          .asScala
          .toList

      Response.ok(Map("filePaths" -> filePaths.asJava)).build()
    }
  }

  def initUpload[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      did: Integer,
      encodedFilePath: String,
      fileSizeBytes: Optional[java.lang.Long],
      partSizeBytes: Optional[java.lang.Long],
      restart: Optional[java.lang.Boolean],
      uid: Integer
  ): Response = {
    // The uploads this call gives up for a new one. The file of one is removed once the row
    // that names it is gone for good: an upload whose row outlives a failure of this call
    // keeps its file, and goes on.
    val givenUp = ListBuffer.empty[String]

    val response = withTransaction(context) { ctx =>
      if (s.kind.levelOf(ctx, did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(noAccessMessage(s))
      }

      val filePath = filePathOf(encodedFilePath)

      if (fileSizeBytes == null || !fileSizeBytes.isPresent)
        throw new BadRequestException("fileSizeBytes is required for initialization")
      if (partSizeBytes == null || !partSizeBytes.isPresent)
        throw new BadRequestException("partSizeBytes is required for initialization")

      val fileSizeBytesValue: Long = fileSizeBytes.get.longValue()
      val partSizeBytesValue: Long = partSizeBytes.get.longValue()

      if (fileSizeBytesValue <= 0L) throw new BadRequestException("fileSizeBytes must be > 0")
      if (partSizeBytesValue <= 0L) throw new BadRequestException("partSizeBytes must be > 0")

      val totalMaxBytes: Long = s.uploadLimits.singleFileUploadMaxBytes
      if (totalMaxBytes <= 0L) {
        throw new WebApplicationException(
          "singleFileUploadMaxBytes must be > 0",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }
      if (fileSizeBytesValue > totalMaxBytes) {
        throw new BadRequestException(
          s"fileSizeBytes=$fileSizeBytesValue exceeds singleFileUploadMaxBytes=$totalMaxBytes"
        )
      }

      val addend: Long = partSizeBytesValue - 1L
      if (addend < 0L || fileSizeBytesValue > Long.MaxValue - addend) {
        throw new WebApplicationException(
          "Overflow while computing numParts",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      val numPartsLong: Long = (fileSizeBytesValue + addend) / partSizeBytesValue
      if (numPartsLong < 1L || numPartsLong > MAXIMUM_NUM_OF_MULTIPART_S3_PARTS.toLong) {
        throw new BadRequestException(
          s"Computed numParts=$numPartsLong is out of range 1..$MAXIMUM_NUM_OF_MULTIPART_S3_PARTS"
        )
      }
      val computedNumParts: Int = numPartsLong.toInt

      if (computedNumParts > 1 && partSizeBytesValue < MINIMUM_NUM_OF_MULTIPART_S3_PART) {
        throw new BadRequestException(
          s"partSizeBytes=$partSizeBytesValue is too small. " +
            s"All non-final parts must be >= $MINIMUM_NUM_OF_MULTIPART_S3_PART bytes."
        )
      }
      var session: S = null.asInstanceOf[S]
      var rows: Result[Record2[Integer, String]] = null
      try {
        session = ctx
          .selectFrom(s.sessionTable)
          .where(
            s.sessionUid
              .eq(uid)
              .and(s.sessionResourceId.eq(did))
              .and(s.sessionFilePath.eq(filePath))
          )
          .forUpdate()
          .noWait()
          .fetchOne()
        if (session != null) {
          //Gain parts lock
          rows = ctx
            .select(s.partNumber, s.partEtag)
            .from(s.partTable)
            .where(s.partUploadId.eq(session.get(s.sessionUploadId)))
            .forUpdate()
            .noWait()
            .fetch()
          val dbFileSize = session.get(s.sessionFileSize)
          val dbPartSize = session.get(s.sessionPartSize)
          val dbNumParts = session.get(s.sessionNumParts)
          val createdAt: OffsetDateTime = session.get(s.sessionCreatedAt)

          val isExpired =
            createdAt
              .plusHours(PHYSICAL_ADDRESS_EXPIRATION_TIME_HRS.toLong)
              .isBefore(OffsetDateTime.now(createdAt.getOffset)) // or OffsetDateTime.now()

          val conflictConfig =
            dbFileSize != fileSizeBytesValue ||
              dbPartSize != partSizeBytesValue ||
              dbNumParts != computedNumParts ||
              isExpired ||
              Option(restart).exists(_.orElse(false))

          if (conflictConfig) {
            // Parts will be deleted automatically (ON DELETE CASCADE)
            ctx
              .deleteFrom(s.sessionTable)
              .where(s.sessionUploadId.eq(session.get(s.sessionUploadId)))
              .execute()

            givenUp += session.get(s.sessionUploadId)
            session = null.asInstanceOf[S]
            rows = null
          }
        }
      } catch {
        case e: DataAccessException
            if Option(e.getCause)
              .collect { case s: SQLException => s.getSQLState }
              .contains("55P03") =>
          throw new WebApplicationException(
            "Another client is uploading this file",
            Response.Status.CONFLICT
          )
      }

      if (session == null) {
        // The upload's name is this service's to make: the file its parts are written into.
        val uploadIdStr = UUID.randomUUID().toString
        s.uploads.init(did, uploadIdStr)

        try {
          val rowsInserted = ctx
            .insertInto(s.sessionTable)
            .set(s.sessionFilePath, filePath)
            .set(s.sessionResourceId, did)
            .set(s.sessionUid, uid)
            .set(s.sessionUploadId, uploadIdStr)
            .set(s.sessionNumParts, Integer.valueOf(computedNumParts))
            .set(s.sessionFileSize, java.lang.Long.valueOf(fileSizeBytesValue))
            .set(s.sessionPartSize, java.lang.Long.valueOf(partSizeBytesValue))
            .onDuplicateKeyIgnore()
            .execute()

          if (rowsInserted == 1) {
            val partNumberSeries =
              DSL.generateSeries(1, computedNumParts).asTable("gs", "partNumberField")
            val partNumberField = partNumberSeries.field("partNumberField", classOf[Integer])

            ctx
              .insertInto(
                s.partTable,
                s.partUploadId,
                s.partNumber,
                s.partEtag
              )
              .select(
                ctx
                  .select(
                    inl(uploadIdStr),
                    partNumberField,
                    inl("")
                  )
                  .from(partNumberSeries)
              )
              .execute()

            session = ctx
              .selectFrom(s.sessionTable)
              .where(
                s.sessionUid
                  .eq(uid)
                  .and(s.sessionResourceId.eq(did))
                  .and(s.sessionFilePath.eq(filePath))
              )
              .fetchOne()
          } else {
            // Another init made the session first: this one's file is not the upload's.
            Try(s.uploads.abort(did, uploadIdStr))

            session = ctx
              .selectFrom(s.sessionTable)
              .where(
                s.sessionUid
                  .eq(uid)
                  .and(s.sessionResourceId.eq(did))
                  .and(s.sessionFilePath.eq(filePath))
              )
              .fetchOne()
          }
        } catch {
          case e: Exception =>
            Try(s.uploads.abort(did, uploadIdStr))
            throw e
        }
      }

      if (session == null) {
        throw new WebApplicationException(
          "Failed to create or locate upload session",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      val dbNumParts = session.get(s.sessionNumParts)

      val uploadId = session.get(s.sessionUploadId)
      val nParts = dbNumParts

      // CHANGED: lock rows with NOWAIT; if any row is locked by another uploader -> 409
      if (rows == null) {
        rows =
          try {
            ctx
              .select(s.partNumber, s.partEtag)
              .from(s.partTable)
              .where(s.partUploadId.eq(uploadId))
              .forUpdate()
              .noWait()
              .fetch()
          } catch {
            case e: DataAccessException
                if Option(e.getCause)
                  .collect { case s: SQLException => s.getSQLState }
                  .contains("55P03") =>
              throw new WebApplicationException(
                "Another client is uploading parts for this file",
                Response.Status.CONFLICT
              )
          }
      }

      // CHANGED: compute missingParts + completedPartsCount from the SAME query result
      val missingParts = rows.asScala
        .filter(r => Option(r.get(s.partEtag)).map(_.trim).getOrElse("").isEmpty)
        .map(r => r.get(s.partNumber).intValue())
        .toList

      val completedPartsCount = nParts - missingParts.size

      Response
        .ok(
          Map(
            "missingParts" -> missingParts.asJava,
            "completedPartsCount" -> Integer.valueOf(completedPartsCount)
          )
        )
        .build()
    }
    // A file that stays here, when removing it fails or the service stops first, is one no
    // session names: the clean-up job removes those (StagedFileCleanupJob).
    givenUp.foreach(upload => Try(s.uploads.abort(did, upload)))
    response
  }

  def finishUpload[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      did: Integer,
      encodedFilePath: String,
      uid: Int
  ): Response = {

    val filePath = filePathOf(encodedFilePath)

    withTransaction(context) { ctx =>
      // Staging the file changes what is staged for the resource, which is done under the
      // resource's row. It is taken before the session's, the order whoever deletes the
      // resource takes the two in.
      holdForChange(ctx, s, did, uid)

      // Lock the session so abort/finish don't race each other
      val session =
        try {
          ctx
            .selectFrom(s.sessionTable)
            .where(
              s.sessionUid
                .eq(uid)
                .and(s.sessionResourceId.eq(did))
                .and(s.sessionFilePath.eq(filePath))
            )
            .forUpdate()
            .noWait()
            .fetchOne()
        } catch {
          case e: DataAccessException
              if Option(e.getCause)
                .collect { case s: SQLException => s.getSQLState }
                .contains("55P03") =>
            throw new WebApplicationException(
              "Upload is already being finalized/aborted",
              Response.Status.CONFLICT
            )
        }

      if (session == null) {
        throw new NotFoundException("Upload session not found or already finalized")
      }

      val uploadId = session.get(s.sessionUploadId)
      val expectedParts = session.get(s.sessionNumParts)

      val total = DSL.count()
      val done =
        DSL
          .count()
          .filterWhere(s.partEtag.ne(""))
          .as("done")

      val agg = ctx
        .select(total.as("total"), done)
        .from(s.partTable)
        .where(s.partUploadId.eq(uploadId))
        .fetchOne()

      val totalCnt = agg.get("total", classOf[java.lang.Integer]).intValue()
      val doneCnt = agg.get("done", classOf[java.lang.Integer]).intValue()

      if (totalCnt != expectedParts) {
        throw new WebApplicationException(
          s"Part table mismatch: expected $expectedParts rows but found $totalCnt. Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      if (doneCnt != expectedParts) {
        val missing = ctx
          .select(s.partNumber)
          .from(s.partTable)
          .where(
            s.partUploadId
              .eq(uploadId)
              .and(s.partEtag.eq(""))
          )
          .orderBy(s.partNumber.asc())
          .limit(50)
          .fetch(s.partNumber)
          .asScala
          .toList

        throw new WebApplicationException(
          s"Upload incomplete. Some missing ETags for parts are: ${missing.mkString(",")}",
          Response.Status.CONFLICT
        )
      }

      // FINAL SERVER-SIDE SIZE CHECK (do not rely on init): what the upload's file holds.
      val actualSizeBytes =
        try s.uploads.size(did, uploadId)
        catch {
          case _: NoSuchFileException =>
            throw new WebApplicationException(
              "Upload session has lost its file. Restart the upload.",
              Response.Status.INTERNAL_SERVER_ERROR
            )
        }

      // Nothing is staged of an upload that is too large: the session and its file are left
      // for the client to abort or restart, as whatever else fails here leaves them.
      val maxBytes = s.uploadLimits.singleFileUploadMaxBytes
      if (actualSizeBytes > maxBytes) {
        throw new WebApplicationException(
          s"Upload exceeded max size: actualSizeBytes=$actualSizeBytes maxBytes=$maxBytes",
          Response.Status.REQUEST_ENTITY_TOO_LARGE
        )
      }

      // The file holds what its session said it would, or it is no file to stage: a part
      // whose row says it was written is not in it.
      try s.uploads.finish(did, uploadId, filePath, session.get(s.sessionFileSize).longValue())
      catch {
        case conflict: PathConflictException =>
          throw new WebApplicationException(conflict.getMessage, Response.Status.CONFLICT)
        case wrong: UploadException =>
          throw new WebApplicationException(
            s"Upload session does not match its file: ${wrong.getMessage} Restart the upload.",
            Response.Status.INTERNAL_SERVER_ERROR
          )
      }

      // The upload is staged: its session is done
      ctx
        .deleteFrom(s.sessionTable)
        .where(
          s.sessionUid
            .eq(uid)
            .and(s.sessionResourceId.eq(did))
            .and(s.sessionFilePath.eq(filePath))
        )
        .execute()

      Response
        .ok(
          Map(
            "message" -> "Multipart upload completed successfully",
            "filePath" -> filePath
          )
        )
        .build()
    }
  }

  def abortUpload[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      did: Integer,
      encodedFilePath: String,
      uid: Int
  ): Response = {

    val filePath = filePathOf(encodedFilePath)

    val uploadId = withTransaction(context) { ctx =>
      if (s.kind.levelOf(ctx, did, uid) < AccessLevel.Write) {
        throw new ForbiddenException(noAccessMessage(s))
      }

      val session =
        try {
          ctx
            .selectFrom(s.sessionTable)
            .where(
              s.sessionUid
                .eq(uid)
                .and(s.sessionResourceId.eq(did))
                .and(s.sessionFilePath.eq(filePath))
            )
            .forUpdate()
            .noWait()
            .fetchOne()
        } catch {
          case e: DataAccessException
              if Option(e.getCause)
                .collect { case s: SQLException => s.getSQLState }
                .contains("55P03") =>
            throw new WebApplicationException(
              "Upload is already being finalized/aborted",
              Response.Status.CONFLICT
            )
        }

      if (session == null) {
        throw new NotFoundException("Upload session not found or already finalized")
      }

      // Delete session; parts removed via ON DELETE CASCADE
      ctx
        .deleteFrom(s.sessionTable)
        .where(
          s.sessionUid
            .eq(uid)
            .and(s.sessionResourceId.eq(did))
            .and(s.sessionFilePath.eq(filePath))
        )
        .execute()

      session.get(s.sessionUploadId)
    }

    // With its session gone the upload is no one's: its file goes, if it is still there.
    s.uploads.abort(did, uploadId)

    Response.ok(Map("message" -> "Multipart upload aborted successfully")).build()
  }

  def uploadPart[R <: Record, S <: Record, P <: Record](
      s: ResourceStorage[R, S, P],
      did: Integer,
      uid: Int,
      encodedFilePath: String,
      partNumber: Int,
      partStream: InputStream,
      headers: HttpHeaders
  ): Response = {
    if (encodedFilePath == null || encodedFilePath.isEmpty)
      throw new BadRequestException("filePath is required")
    if (partNumber < 1)
      throw new BadRequestException("partNumber must be >= 1")

    val filePath = filePathOf(encodedFilePath)

    val contentLength =
      Option(headers.getHeaderString(HttpHeaders.CONTENT_LENGTH))
        .map(_.trim)
        .flatMap(s => Try(s.toLong).toOption)
        .filter(_ > 0)
        .getOrElse {
          throw new BadRequestException("Invalid/Missing Content-Length")
        }

    withTransaction(context) { ctx =>
      if (s.kind.levelOf(ctx, did, uid) < AccessLevel.Write)
        throw new ForbiddenException(noAccessMessage(s))

      val session = ctx
        .selectFrom(s.sessionTable)
        .where(
          s.sessionUid
            .eq(uid)
            .and(s.sessionResourceId.eq(did))
            .and(s.sessionFilePath.eq(filePath))
        )
        .fetchOne()

      if (session == null)
        throw new NotFoundException("Upload session not found. Call type=init first.")

      val expectedParts: Int = session.get(s.sessionNumParts)
      val fileSizeBytesValue: Long = session.get(s.sessionFileSize)
      val partSizeBytesValue: Long = session.get(s.sessionPartSize)

      if (fileSizeBytesValue <= 0L) {
        throw new WebApplicationException(
          s"Upload session has an invalid file size of $fileSizeBytesValue. Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }
      if (partSizeBytesValue <= 0L) {
        throw new WebApplicationException(
          s"Upload session has an invalid part size of $partSizeBytesValue. Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      // lastPartSize = fileSize - partSize*(expectedParts-1)
      val nMinus1: Long = expectedParts.toLong - 1L
      if (nMinus1 < 0L) {
        throw new WebApplicationException(
          s"Upload session has an invalid number of requested parts of $expectedParts. Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }
      if (nMinus1 > 0L && partSizeBytesValue > Long.MaxValue / nMinus1) {
        throw new WebApplicationException(
          "Overflow while computing last part size",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }
      val prefixBytes: Long = partSizeBytesValue * nMinus1
      if (prefixBytes > fileSizeBytesValue) {
        throw new WebApplicationException(
          s"Upload session is invalid: computed bytes before last part ($prefixBytes) exceed declared file size ($fileSizeBytesValue). Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }
      val lastPartSize: Long = fileSizeBytesValue - prefixBytes
      if (lastPartSize <= 0L || lastPartSize > partSizeBytesValue) {
        throw new WebApplicationException(
          s"Upload session is invalid: computed last part size ($lastPartSize bytes) must be within 1..$partSizeBytesValue bytes. Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      val allowedSize: Long =
        if (partNumber < expectedParts) partSizeBytesValue else lastPartSize

      if (partNumber > expectedParts) {
        throw new BadRequestException(
          s"$partNumber exceeds the requested parts on init: $expectedParts"
        )
      }

      if (partNumber < expectedParts && contentLength < MINIMUM_NUM_OF_MULTIPART_S3_PART) {
        throw new BadRequestException(
          s"Part $partNumber is too small ($contentLength bytes). " +
            s"All non-final parts must be >= $MINIMUM_NUM_OF_MULTIPART_S3_PART bytes."
        )
      }

      if (contentLength != allowedSize) {
        throw new BadRequestException(
          s"Invalid part size for partNumber=$partNumber. " +
            s"Expected Content-Length=$allowedSize, got $contentLength."
        )
      }

      val uploadId = session.get(s.sessionUploadId)

      // Per-part lock: if another request is streaming the same part, fail fast.
      val partRow =
        try {
          ctx
            .selectFrom(s.partTable)
            .where(
              s.partUploadId
                .eq(uploadId)
                .and(s.partNumber.eq(partNumber))
            )
            .forUpdate()
            .noWait()
            .fetchOne()
        } catch {
          case e: DataAccessException
              if Option(e.getCause)
                .collect { case s: SQLException => s.getSQLState }
                .contains("55P03") =>
            throw new WebApplicationException(
              s"Part $partNumber is already being uploaded",
              Response.Status.CONFLICT
            )
        }

      if (partRow == null) {
        // Should not happen if init pre-created rows
        throw new WebApplicationException(
          s"Part row not initialized for part $partNumber. Restart the upload.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
      }

      // Idempotency: if the part's row says it was written, accept the retry quickly. The
      // column holds the SHA-256 of the part as it was written.
      val existing = Option(partRow.get(s.partEtag)).map(_.trim).getOrElse("")
      if (existing.isEmpty) {
        // Write into the upload's file, at the part's place in it, while holding the part
        // lock (prevents concurrent streams for same part). Every part before the last has
        // the session's part size, so a part's number says where it begins.
        val written =
          try s.uploads.writePart(
            did,
            uploadId,
            (partNumber - 1L) * partSizeBytesValue,
            partStream,
            Some(contentLength)
          )
          catch {
            case wrong: UploadException =>
              throw new BadRequestException(
                s"Part $partNumber was not received as it was announced: ${wrong.getMessage}"
              )
            case _: NoSuchFileException =>
              throw new NotFoundException("Upload session not found. Call type=init first.")
          }

        ctx
          .update(s.partTable)
          .set(s.partEtag, written.sha256)
          .where(
            s.partUploadId
              .eq(uploadId)
              .and(s.partNumber.eq(partNumber))
          )
          .execute()
      }
      Response.ok().build()
    }
  }

}
