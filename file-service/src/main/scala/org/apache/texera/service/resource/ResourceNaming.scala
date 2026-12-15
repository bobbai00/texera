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

import jakarta.ws.rs.BadRequestException
import org.apache.commons.io.FilenameUtils
import org.apache.texera.amber.core.storage.RepositoryKind
import org.apache.texera.dao.SqlStates
import org.apache.texera.filespace.VersionPlace
import org.jooq.{DSLContext, Record}
import org.jooq.exception.DataAccessException

import java.nio.charset.StandardCharsets.UTF_8

/**
  * Naming rules shared by every user-owned resource: what a name may contain, that a name is
  * unique among one owner's resources of that type, and what a file path inside one may look like.
  */
object ResourceNaming {

  private val NAME_MAX_LENGTH = 128
  private val NAME_PATTERN = "^[A-Za-z0-9_-]+$".r

  // What a filesystem takes for the name of one file or folder, and what this service takes
  // for a whole path, which was the longest key of an object before.
  private val FILE_NAME_MAX_BYTES = 255
  private val FILE_PATH_MAX_BYTES = 1024

  /**
    * Rules:
    * - Must be 1 to 128 characters long.
    * - Only letters, numbers, underscores, and hyphens are allowed.
    *
    * @throws jakarta.ws.rs.BadRequestException if the name is invalid.
    */
  def validateName(label: String, name: String): Unit = {
    if (name == null || !NAME_PATTERN.matches(name)) {
      throw new BadRequestException(
        s"Invalid $label name: only letters, numbers, underscores, and hyphens are allowed."
      )
    }
    if (name.length > NAME_MAX_LENGTH) {
      throw new BadRequestException(
        s"Invalid $label name: name must be at most $NAME_MAX_LENGTH characters long."
      )
    }
  }

  /**
    * Rejects a version description containing "/". The version name is a segment of the logical
    * path /<prefix>/ownerEmail/resourceName/versionName/file, which FileResolver splits on "/", so
    * none of such a version's files could be opened. A null or empty description is allowed: the
    * version is then named by its number alone.
    *
    * @throws jakarta.ws.rs.BadRequestException if the description contains a "/".
    */
  def validateVersionDescription(description: String): Unit =
    if (description != null && description.contains("/")) {
      throw new BadRequestException(
        "Invalid version description: '/' is not allowed because the version name is part of " +
          "the paths of its files."
      )
    }

  /**
    * Validates a file path supplied for a resource's contents.
    *
    * The counterpart to [[validateName]]: the same "reject bad user input with a 400" contract,
    * applied to a path rather than a name. Rejects empty paths, paths that traverse above the
    * root, and absolute paths, and returns the normalized form.
    *
    * A file of a version is a file in a folder of the file space (design/file-space.md), so
    * the normalized path is the names of the folders it is in, then its own: a path that ends
    * in "/", or holds a character no file name has, names no file. A name is at most
    * 255 bytes long, and a path 1024.
    *
    * @throws jakarta.ws.rs.BadRequestException if the path is invalid.
    */
  def validateAndNormalizeFilePathOrThrow(path: String): String = {
    if (path == null || path.trim.isEmpty) {
      throw new BadRequestException("Path cannot be empty")
    }

    val normalized =
      try FilenameUtils.normalize(path, true)
      // A NUL character in the path.
      catch { case _: IllegalArgumentException => null }
    if (normalized == null) {
      throw new BadRequestException("Invalid path")
    }

    if (FilenameUtils.getPrefixLength(normalized) > 0) {
      throw new BadRequestException("Absolute paths not allowed")
    }

    val names =
      try VersionPlace.names(normalized)
      catch { case _: IllegalArgumentException => throw new BadRequestException("Invalid path") }
    if (names.exists(_.getBytes(UTF_8).length > FILE_NAME_MAX_BYTES)) {
      throw new BadRequestException(
        s"Invalid path: the name of a file or of a folder is at most $FILE_NAME_MAX_BYTES bytes long"
      )
    }
    if (normalized.getBytes(UTF_8).length > FILE_PATH_MAX_BYTES) {
      throw new BadRequestException(
        s"Invalid path: a path is at most $FILE_PATH_MAX_BYTES bytes long"
      )
    }
    normalized
  }

  /**
    * Rejects a name the owner already uses for another resource of `kind`. The unique index on
    * the resource table says the same, for the request that loses a race
    * ([[failOnDuplicateName]]).
    *
    * @param excludingId the resource being renamed, so it does not conflict with itself
    */
  def requireNameAvailable(
      ctx: DSLContext,
      kind: RepositoryKind[_ <: Record],
      ownerUid: Integer,
      name: String,
      excludingId: Option[Integer] = None
  ): Unit =
    if (kind.nameTaken(ctx, ownerUid, name, excludingId)) {
      throw duplicateName(kind.label)
    }

  /**
    * Runs a write and translates an (owner_uid, name) unique-constraint violation into the same
    * BadRequestException the pre-check throws, so requests losing a concurrent race get a 400
    * instead of a 500.
    */
  def failOnDuplicateName[T](label: String)(op: => T): T = {
    try op
    catch {
      case e: DataAccessException =>
        if (e.sqlState() == SqlStates.UNIQUE_VIOLATION) {
          throw duplicateName(label)
        }
        throw e
    }
  }

  private def duplicateName(label: String): BadRequestException =
    new BadRequestException(s"${label.capitalize} with the same name already exists")
}
