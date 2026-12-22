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

package org.apache.texera.amber.core.storage.util

import org.apache.texera.common.config.StorageConfig

import java.io.{File, InputStream}
import java.nio.charset.StandardCharsets.UTF_8
import scala.util.control.NonFatal

/**
  * A failure reported by the versioned file storage.
  *
  * @param status the HTTP status that describes the failure: 404 when the repository, version,
  *               file or upload does not exist, 409 on a conflict, 5xx when the storage failed.
  *               Any value outside 400 to 499, such as 0 when the storage gave no answer, is a
  *               failure of the storage and not of the request.
  */
class VersionedFileStorageException(val status: Int, message: String, cause: Throwable = null)
    extends RuntimeException(message, cause)

/** A file in a repository, either committed in a version or staged. */
case class RepositoryFile(path: String, sizeBytes: Long)

/**
  * A staged (uncommitted) change in a repository.
  *
  * @param diffType  "added", "changed" or "removed"
  * @param sizeBytes size of the file after the change, 0 for a removal
  */
case class Diff(
    path: String,
    pathType: String,
    diffType: String,
    sizeBytes: Option[Long]
)

object Diff {
  val Added = "added"
  val Changed = "changed"
  val Removed = "removed"
}

/**
  * A multipart upload in progress.
  *
  * @param uploadId        names the upload
  * @param physicalAddress where the storage keeps the bytes until the upload completes. Callers
  *                        only store it and hand it back; its format belongs to the storage.
  */
case class MultipartUpload(uploadId: String, physicalAddress: String)

/**
  * Version control over files, as the backend needs it for datasets and models.
  *
  * Files live in repositories. A repository has a staging area, where files are uploaded,
  * changed and removed, and a linear history of versions. [[createCommit]] turns what is staged
  * into the next version and names it with a version hash; a version never changes afterwards.
  *
  * The version hash `main` names the newest version with the staged changes applied, wherever a
  * method reads a version.
  *
  * Every failure the storage reports is thrown as a [[VersionedFileStorageException]].
  *
  * The implementations are [[LakeFSStorageClient]], [[S3VersionedFileStorageClient]],
  * [[OxenStorageClient]] and [[DvcStorageClient]].
  * `storage.versioned-file.type` picks one, and callers reach it through
  * [[VersionedFileStorageClient.getInstance]], never by name.
  */
trait VersionedFileStorageClient {

  /** Returns once the storage is reachable; throws if it is not. */
  def healthCheck(): Unit

  // ---------------------------------------------------------------------------------------------
  // Repositories
  // ---------------------------------------------------------------------------------------------

  /**
    * Creates an empty repository. Throws with status 409 if the name is taken.
    *
    * @throws java.lang.IllegalArgumentException if the name breaks
    *   [[VersionedFileStorageClient.requireValidRepositoryName]]'s rule
    */
  def initRepo(repoName: String): Unit

  /** Deletes a repository and every file stored for it. */
  def deleteRepo(repoName: String): Unit

  /**
    * Runs `body`, the steps that follow creating `repoName`, and deletes the repository if they
    * fail, so a failed create leaves no repository behind. The original failure is rethrown.
    */
  def withRepoRollback[T](repoName: String)(body: => T): T =
    try body
    catch {
      case NonFatal(e) =>
        try deleteRepo(repoName)
        catch { case NonFatal(cleanup) => e.addSuppressed(cleanup) }
        throw e
    }

  /** Total size in bytes of the files in the newest version; 0 when there is no version yet. */
  def retrieveRepositorySize(repoName: String): Long

  // ---------------------------------------------------------------------------------------------
  // Staging area
  // ---------------------------------------------------------------------------------------------

  /**
    * The staged (uncommitted) changes of a repository, in path order. A file uploaded with the
    * bytes it has in the newest version is no change.
    */
  def retrieveUncommittedObjects(repoName: String): List[Diff]

  /**
    * Stages the removal of a file. A file that was only staged is dropped instead; a path with
    * no file is left as it is.
    */
  def deleteObject(repoName: String, filePath: String): Unit

  /** Discards the staged change of one file, restoring it to its last committed state. */
  def resetObjectUploadOrDeletion(repoName: String, filePath: String): Unit

  /**
    * When the file at `filePath` was last uploaded, as Unix epoch seconds, looking at the newest
    * version with the staged changes applied. Throws with status 404 if there is no file there.
    */
  def getStagedObjectMtime(repoName: String, filePath: String): Long

  // ---------------------------------------------------------------------------------------------
  // Multipart upload of one file into the staging area
  // ---------------------------------------------------------------------------------------------

  /** Starts an upload that will arrive in `numberOfParts` parts. */
  def initiateMultipartUpload(
      repoName: String,
      filePath: String,
      numberOfParts: Int
  ): MultipartUpload

  /**
    * Uploads one part of the upload that `uploadId` and `physicalAddress` name, reading exactly
    * `contentLength` bytes from `inputStream`. The bytes go straight to the object store, and a
    * failure there, such as an upload that is gone, is thrown as the store's client raises it.
    *
    * @return the part's ETag without quotes, which [[completeMultipartUpload]] takes back;
    *         empty if the storage returned none
    * @throws java.lang.IllegalArgumentException if `physicalAddress` is not one this storage issued
    */
  def uploadPart(
      uploadId: String,
      physicalAddress: String,
      partNumber: Int,
      inputStream: InputStream,
      contentLength: Long
  ): String

  /**
    * Assembles the uploaded parts into the staged file, replacing any file staged at that path.
    * Throws with status 404 if the upload is gone.
    *
    * @param partsList (part number, ETag) pairs, in any order
    */
  def completeMultipartUpload(
      repoName: String,
      filePath: String,
      uploadId: String,
      partsList: List[(Int, String)],
      physicalAddress: String
  ): RepositoryFile

  /** Cancels an upload and drops its parts. Throws with status 404 if the upload is gone. */
  def abortMultipartUpload(
      repoName: String,
      filePath: String,
      uploadId: String,
      physicalAddress: String
  ): Unit

  // ---------------------------------------------------------------------------------------------
  // Versions
  // ---------------------------------------------------------------------------------------------

  /**
    * Commits the staged changes as a new version and returns its version hash. Throws with
    * status 400 if nothing is staged.
    */
  def createCommit(repoName: String, commitMessage: String): String

  /** Every file of a version, in path order. */
  def retrieveObjectsOfVersion(repoName: String, versionHash: String): List[RepositoryFile]

  /** Size in bytes of a file of a version. */
  def getFileSize(repoName: String, versionHash: String, filePath: String): Long

  /** Downloads a file of a version to a temporary file, which the caller deletes. */
  def getFileFromRepo(repoName: String, versionHash: String, filePath: String): File

  /**
    * A time-limited URL that serves a file of a version to a client holding no credentials, as an
    * attachment named after the file, so that a browser saves it under that name.
    */
  def getFilePresignedUrl(repoName: String, versionHash: String, filePath: String): String
}

object VersionedFileStorageClient {

  @volatile private var replacement: Option[VersionedFileStorageClient] = None

  private lazy val configured: VersionedFileStorageClient =
    StorageConfig.versionedFileStorageType match {
      case "lakefs" => LakeFSStorageClient
      case "s3"     => S3VersionedFileStorageClient
      case "oxen"   => OxenStorageClient
      case "dvc"    => DvcStorageClient
      case other =>
        throw new IllegalArgumentException(
          s"storage.versioned-file.type (STORAGE_VERSIONED_FILE_TYPE) is '$other'; " +
            "it must be 'lakefs', 's3', 'oxen' or 'dvc'"
        )
    }

  /** The versioned file storage of this deployment, as `storage.versioned-file.type` picks it. */
  def getInstance(): VersionedFileStorageClient = replacement.getOrElse(configured)

  /** Makes `client` the instance every caller gets, in place of the default. */
  def replaceInstance(client: VersionedFileStorageClient): Unit = replacement = Some(client)

  /**
    * Throws unless `repoName` is 3 to 63 lowercase letters, digits and hyphens, not starting with
    * a hyphen. This is LakeFS's rule (https://docs.lakefs.io/latest/understand/model/#repository);
    * every implementation applies it, so any of them takes the names another one took.
    */
  def requireValidRepositoryName(repoName: String): Unit =
    if (!RepositoryNamePattern.matches(repoName)) {
      throw new IllegalArgumentException(
        s"Invalid repository name: '$repoName'. " +
          "Repository names must be 3-63 characters long, " +
          "contain only lowercase letters, numbers, and hyphens, " +
          "and cannot start with a hyphen."
      )
    }

  /** The path order of listings: paths sort by their UTF-8 bytes, as object stores order keys. */
  private[util] val PathOrder: Ordering[String] =
    (a, b) => java.util.Arrays.compareUnsigned(a.getBytes(UTF_8), b.getBytes(UTF_8))

  private val RepositoryNamePattern = "^[a-z0-9][a-z0-9-]{2,62}$".r
}
