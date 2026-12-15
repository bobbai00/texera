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

package org.apache.texera.service.util

import jakarta.ws.rs.BadRequestException
import org.apache.commons.io.FilenameUtils
import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.amber.core.storage.FileResolver
import org.apache.texera.filespace.VersionPlace
import org.apache.texera.service.resource.{ResourceNaming, ResourceStorage, ResourceUploadService}
import org.jooq.Record

import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.{Files, Path}

/**
  * Resource-agnostic halves of the cover-image endpoints, shared by datasets and models.
  * The extension allowlist is a security control: a cover is served to the browser from a
  * download link, so a duplicated allowlist that drifts is a real risk.
  */
object CoverImageUtils {

  /** Committed image, relative to the resource root, e.g. "v1 - init/cover.jpg". */
  case class CoverImageRequest(coverImage: String)

  /**
    * The image a cover path names: a file of a published version.
    *
    * @param path the file's path in the version
    * @param file the file itself, in the file space
    */
  final case class CoverImage(version: VersionPlace, path: String, file: Path)

  val SIZE_LIMIT_BYTES: Long = 10 * 1024 * 1024 // 10 MB

  /** varchar(255) on `model`; `dataset` passes its own narrower limit. */
  val MAX_PATH_LENGTH: Int = 255

  private val ALLOWED_EXTENSIONS: Set[String] = Set(".jpg", ".jpeg", ".png", ".gif", ".webp")

  /** Normalizes a cover path relative to the resource root and enforces the image allowlist. */
  def validatePathOrThrow(coverImage: String, maxPathLength: Int): String = {
    if (coverImage == null || coverImage.trim.isEmpty) {
      throw new BadRequestException("Cover image path is required")
    }

    val normalized = ResourceNaming.validateAndNormalizeFilePathOrThrow(coverImage)

    val extension = FilenameUtils.getExtension(normalized)
    if (extension == null || !ALLOWED_EXTENSIONS.contains(s".$extension".toLowerCase)) {
      throw new BadRequestException("Invalid file type")
    }

    // FileResolver needs <version>/<file>; a bare name builds a path it cannot parse.
    if (normalized.split("/").length < 2) {
      throw new BadRequestException(
        "Cover image path must be relative to the resource root, as '<version>/<file>'"
      )
    }

    // Guard the column width here so an over-long path is a 400, not a jOOQ-wrapped 500.
    if (normalized.length > maxPathLength) {
      throw new BadRequestException(s"Cover image path must be at most $maxPathLength characters")
    }
    normalized
  }

  /**
    * Finds the committed image at the cover path, or None if it no longer resolves: the
    * version is gone, or it holds no such file.
    * An Option because FileResolver's IOException has no mapper and would otherwise be
    * an opaque 500 on every card render; callers decide what an unresolvable cover means.
    */
  def openCover(
      storage: ResourceStorage[_ <: Record, _ <: Record, _ <: Record],
      ownerEmail: String,
      resourceName: String,
      normalized: String
  ): Option[CoverImage] =
    try {
      val named = FileResolver.resolveVersionedFile(
        s"${storage.resourceType}/$ownerEmail/$resourceName/$normalized",
        reader = None
      )
      val folders = storage.folders
      val file = folders.fileOf(named.id, named.version, named.path)
      Option.when(Files.isRegularFile(file, NOFOLLOW_LINKS))(
        CoverImage(VersionPlace(folders.kind, named.id, named.version), named.path, file)
      )
    } catch {
      // The second: a path that names no file in a folder.
      case _: FileNotFoundException | _: IllegalArgumentException => None
    }

  /** Write-path reading of an unresolvable cover: the client sent a bad path. */
  def openCoverOrBadRequest(
      storage: ResourceStorage[_ <: Record, _ <: Record, _ <: Record],
      ownerEmail: String,
      resourceName: String,
      normalized: String
  ): CoverImage =
    openCover(storage, ownerEmail, resourceName, normalized).getOrElse(
      throw new BadRequestException(s"No committed file at cover image path '$normalized'")
    )

  def requireWithinSizeLimit(fileSize: Long): Unit =
    if (fileSize > SIZE_LIMIT_BYTES) {
      throw new BadRequestException(
        s"Cover image must be less than ${SIZE_LIMIT_BYTES / (1024 * 1024)} MB"
      )
    }

  def fileSizeOf(cover: CoverImage): Long = Files.size(cover.file)

  /** A download link for an already-authorized cover image, as a file's own link is made. */
  def presignedUrl(
      storage: ResourceStorage[_ <: Record, _ <: Record, _ <: Record],
      cover: CoverImage
  ): String = ResourceUploadService.downloadLink(storage, cover.version, cover.path)
}
