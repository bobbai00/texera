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

import com.fasterxml.jackson.databind.{DeserializationFeature, ObjectMapper}
import com.fasterxml.jackson.module.scala.DefaultScalaModule
import com.google.common.cache.{Cache, CacheBuilder, Weigher}
import org.apache.texera.amber.core.storage.util.VersionedFileStorageClient.PathOrder
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.common.util.RetryUtil
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.tables.VersionedFileRepository.VERSIONED_FILE_REPOSITORY
import org.apache.texera.dao.jooq.generated.tables.VersionedFileStagedChange.VERSIONED_FILE_STAGED_CHANGE
import org.apache.texera.dao.jooq.generated.tables.records.VersionedFileStagedChangeRecord
import org.apache.texera.service.util.S3StorageClient
import org.jooq.{DSLContext, InsertSetMoreStep}

import java.io.File
import java.security.MessageDigest
import java.time.{Instant, OffsetDateTime}
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters._
import scala.util.Using

/**
  * Versioned file storage on an S3 bucket, keeping the version history itself.
  *
  * The bucket `storage.s3.versioned-files-bucket` holds, under each repository's name:
  *
  *   - `<repository>/objects/<random id>`: the bytes of one uploaded file, never rewritten;
  *   - `<repository>/versions/<version hash>.json`: the manifest of one version, which names its
  *     parent, message and creation time, and lists every file with its object, size, ETag and
  *     upload time. The version hash is the SHA-256 of the manifest, so it is never rewritten
  *     either.
  *
  * The Texera database holds what changes: each repository's newest version
  * (`versioned_file_repository`) and the changes staged on top of it
  * (`versioned_file_staged_change`). Reading a version by its hash needs only the bucket.
  *
  * Every change to a repository's staging area or history locks its database row, so a commit
  * sees a fixed staging area and no upload lands between reading it and clearing it.
  *
  * It answers as [[LakeFSStorageClient]] does, case by case, including the status of each
  * failure; the file service's `VersionedFileStorageClientBehaviors` checks both.
  */
object S3VersionedFileStorageClient extends S3BucketStorage {

  /** One file of a version. `mtime` is when it was uploaded, in Unix epoch seconds. */
  private[util] case class ManifestFile(
      path: String,
      objectKey: String,
      sizeBytes: Long,
      etag: String,
      mtime: Long
  )

  /** One version as its manifest records it. Its files are in path order. */
  private[util] case class Manifest(
      parent: Option[String],
      message: String,
      createdAt: String,
      files: List[ManifestFile]
  )

  /** A version with its files looked up by path. */
  private case class Version(manifest: Manifest) {
    val files: Map[String, ManifestFile] = manifest.files.iterator.map(f => f.path -> f).toMap
  }

  /**
    * A staged change: an upload when `objectKey` is set, a removal when it is not. `stagedAt` is
    * in Unix epoch seconds.
    */
  private case class StagedChange(
      path: String,
      objectKey: Option[String],
      sizeBytes: Long,
      etag: String,
      stagedAt: Long
  ) {

    /** The file this change puts at its path; None for a removal. */
    def file: Option[ManifestFile] =
      objectKey.map(key => ManifestFile(path, key, sizeBytes, etag, stagedAt))
  }

  private sealed trait Lock
  private case object NoLock extends Lock
  private case object ForShare extends Lock
  private case object ForUpdate extends Lock

  /** The version hash that names the newest version with the staged changes applied. */
  private val StagingRef = "main"

  private val VersionHashPattern = "^[0-9a-f]{64}$".r

  /** Cached manifests together hold at most this many files. */
  private val ManifestCacheMaxFiles = 200000L

  private val HealthCheckMaxAttempts = 5
  private val HealthCheckInitialDelayMillis = 200L

  private val manifestMapper: ObjectMapper = new ObjectMapper()
    .registerModule(DefaultScalaModule)
    .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

  // A version never changes, so a cached one stays right until its repository is deleted.
  private val versions: Cache[(String, String), Version] = CacheBuilder
    .newBuilder()
    .maximumWeight(ManifestCacheMaxFiles)
    .weigher(new Weigher[(String, String), Version] {
      override def weigh(key: (String, String), version: Version): Int =
        version.manifest.files.size + 1
    })
    .build[(String, String), Version]()

  override protected def bucket: String = StorageConfig.s3VersionedFilesBucket

  // The file service calls this storage inside its own database transactions, as it calls LakeFS.
  // With connections from the same pool, enough such callers at once would hold every connection
  // while each waits here for one more.
  private def db: DSLContext = SqlServer.getInstance().createIndependentDSLContext()

  // ---------------------------------------------------------------------------------------------
  // Versions and staged changes
  // ---------------------------------------------------------------------------------------------

  private def repositoryNotFound(repoName: String): VersionedFileStorageException =
    notFound(s"Repository '$repoName'")

  private def objectPrefix(repoName: String): String = s"$repoName/objects/"

  private def manifestKey(repoName: String, versionHash: String): String =
    s"$repoName/versions/$versionHash.json"

  /** Reads a version from the bucket, or from the cache. */
  private def version(repoName: String, versionHash: String): Version = {
    def missing = notFound(s"Version '$versionHash' of repository '$repoName'")
    if (!VersionHashPattern.matches(versionHash)) throw missing
    Option(versions.getIfPresent((repoName, versionHash))).getOrElse {
      val loaded = Version(readManifest(repoName, versionHash).getOrElse(throw missing))
      versions.put((repoName, versionHash), loaded)
      loaded
    }
  }

  /** The manifest of a version as the bucket holds it, None if the bucket has none. */
  private def readManifest(repoName: String, versionHash: String): Option[Manifest] =
    try {
      val key = manifestKey(repoName, versionHash)
      val bytes = s3(Using.resource(S3StorageClient.downloadObject(bucket, key))(_.readAllBytes()))
      Some(manifestMapper.readValue(bytes, classOf[Manifest]))
    } catch {
      case e: VersionedFileStorageException if e.status == 404 => None
    }

  private def filesOf(repoName: String, head: Option[String]): Map[String, ManifestFile] =
    head.map(version(repoName, _).files).getOrElse(Map.empty)

  /**
    * The newest version's hash, None before the first commit. Throws with status 404 if there is
    * no such repository.
    *
    * @param lock [[ForUpdate]] for a call that changes the staging area or history, [[ForShare]]
    *             for one that reads both and needs them to agree
    */
  private def readHead(ctx: DSLContext, repoName: String, lock: Lock = NoLock): Option[String] = {
    val query = ctx
      .select(VERSIONED_FILE_REPOSITORY.HEAD_VERSION_HASH)
      .from(VERSIONED_FILE_REPOSITORY)
      .where(VERSIONED_FILE_REPOSITORY.NAME.eq(repoName))
    val row = lock match {
      case NoLock    => query.fetchOptional()
      case ForShare  => query.forShare().fetchOptional()
      case ForUpdate => query.forUpdate().fetchOptional()
    }
    row.toScala.map(r => Option(r.value1())).getOrElse(throw repositoryNotFound(repoName))
  }

  private def toStagedChange(record: VersionedFileStagedChangeRecord): StagedChange =
    StagedChange(
      path = record.getPath,
      objectKey = Option(record.getObjectKey),
      sizeBytes = Option(record.getSizeBytes).map(_.longValue()).getOrElse(0L),
      etag = Option(record.getEtag).getOrElse(""),
      stagedAt = record.getStagedAt.toEpochSecond
    )

  private def stagedChanges(ctx: DSLContext, repoName: String): List[StagedChange] =
    ctx
      .selectFrom(VERSIONED_FILE_STAGED_CHANGE)
      .where(VERSIONED_FILE_STAGED_CHANGE.REPOSITORY_NAME.eq(repoName))
      .fetch()
      .asScala
      .toList
      .map(toStagedChange)
      .sortBy(_.path)(PathOrder)

  private def stagedChange(ctx: DSLContext, repoName: String, path: String): Option[StagedChange] =
    ctx
      .selectFrom(VERSIONED_FILE_STAGED_CHANGE)
      .where(
        VERSIONED_FILE_STAGED_CHANGE.REPOSITORY_NAME
          .eq(repoName)
          .and(VERSIONED_FILE_STAGED_CHANGE.PATH.eq(path))
      )
      .fetchOptional()
      .toScala
      .map(toStagedChange)

  /**
    * An insert of the staged change at `path`, which is a removal unless the object is set too.
    * The caller has dropped what was staged there before.
    */
  private def insertStagedChange(
      ctx: DSLContext,
      repoName: String,
      path: String
  ): InsertSetMoreStep[VersionedFileStagedChangeRecord] =
    ctx
      .insertInto(VERSIONED_FILE_STAGED_CHANGE)
      .set(VERSIONED_FILE_STAGED_CHANGE.REPOSITORY_NAME, repoName)
      .set(VERSIONED_FILE_STAGED_CHANGE.PATH, path)
      .set(VERSIONED_FILE_STAGED_CHANGE.STAGED_AT, OffsetDateTime.now())

  /** Drops the staged change at `path` and returns the object it staged, if any. */
  private def dropStagedChange(ctx: DSLContext, repoName: String, path: String): Option[String] =
    ctx
      .deleteFrom(VERSIONED_FILE_STAGED_CHANGE)
      .where(
        VERSIONED_FILE_STAGED_CHANGE.REPOSITORY_NAME
          .eq(repoName)
          .and(VERSIONED_FILE_STAGED_CHANGE.PATH.eq(path))
      )
      .returning(VERSIONED_FILE_STAGED_CHANGE.OBJECT_KEY)
      .fetchOptional()
      .toScala
      .flatMap(record => Option(record.getObjectKey))

  /**
    * What a staged change does to the newest version, None when nothing: an upload of the bytes
    * the file already has changes nothing, as LakeFS judges by the ETag.
    */
  private def diffType(change: StagedChange, head: Map[String, ManifestFile]): Option[String] =
    (change.objectKey, head.get(change.path)) match {
      case (None, Some(_))    => Some(Diff.Removed)
      case (None, None)       => None
      case (Some(_), None)    => Some(Diff.Added)
      case (Some(_), Some(f)) => if (sameBytes(change, f)) None else Some(Diff.Changed)
    }

  private def sameBytes(change: StagedChange, file: ManifestFile): Boolean =
    change.etag.nonEmpty && change.etag == file.etag && change.sizeBytes == file.sizeBytes

  private def applied(
      head: Map[String, ManifestFile],
      changes: List[StagedChange]
  ): Map[String, ManifestFile] =
    changes.foldLeft(head) { (files, change) =>
      change.file match {
        case Some(file) => files + (file.path -> file)
        case None       => files - change.path
      }
    }

  /** The file at `path` in the newest version with the staged changes applied. */
  private def stagedFile(repoName: String, path: String): Option[ManifestFile] = {
    val (head, change) = SqlServer.withTransaction(db) { ctx =>
      (readHead(ctx, repoName, ForShare), stagedChange(ctx, repoName, path))
    }
    change match {
      case Some(c) => c.file
      case None    => filesOf(repoName, head).get(path)
    }
  }

  /** Every file of the newest version with the staged changes applied. */
  private def stagedFiles(repoName: String): Map[String, ManifestFile] = {
    val (head, changes) = SqlServer.withTransaction(db) { ctx =>
      (readHead(ctx, repoName, ForShare), stagedChanges(ctx, repoName))
    }
    applied(filesOf(repoName, head), changes)
  }

  /** The file at `path` of a version, or of the staged view when `versionHash` is `main`. */
  private def fileOf(repoName: String, versionHash: String, path: String): ManifestFile = {
    val file =
      if (versionHash == StagingRef) stagedFile(repoName, path)
      else version(repoName, versionHash).files.get(path)
    file.getOrElse(throw notFound(s"File '$path' in version '$versionHash' of '$repoName'"))
  }

  private def sha256Hex(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  // ---------------------------------------------------------------------------------------------
  // VersionedFileStorageClient
  // ---------------------------------------------------------------------------------------------

  override def healthCheck(): Unit =
    RetryUtil.withBackoff(
      description = "reach the S3 bucket and the database",
      maxAttempts = HealthCheckMaxAttempts,
      initialDelayMillis = HealthCheckInitialDelayMillis,
      onRetry = attempt => logger.warn(attempt.message)
    ) {
      s3(S3StorageClient.headBucket(bucket))
      db.selectOne().fetch()
    }

  override def initRepo(repoName: String): Unit = {
    VersionedFileStorageClient.requireValidRepositoryName(repoName)
    val created = db
      .insertInto(VERSIONED_FILE_REPOSITORY)
      .set(VERSIONED_FILE_REPOSITORY.NAME, repoName)
      .onConflictDoNothing()
      .execute()
    if (created == 0) {
      throw new VersionedFileStorageException(409, s"Repository '$repoName' already exists")
    }
  }

  /** Deletes the repository's row, then everything it kept in the bucket. */
  override def deleteRepo(repoName: String): Unit = {
    val deleted = db
      .deleteFrom(VERSIONED_FILE_REPOSITORY)
      .where(VERSIONED_FILE_REPOSITORY.NAME.eq(repoName))
      .execute()
    if (deleted == 0) throw repositoryNotFound(repoName)
    versions.asMap().keySet().removeIf(_._1 == repoName)
    deleteObjectsOf(repoName)
  }

  override def retrieveRepositorySize(repoName: String): Long =
    filesOf(repoName, readHead(db, repoName)).valuesIterator.map(_.sizeBytes).sum

  override def retrieveUncommittedObjects(repoName: String): List[Diff] = {
    val (head, changes) = SqlServer.withTransaction(db) { ctx =>
      (readHead(ctx, repoName, ForShare), stagedChanges(ctx, repoName))
    }
    val headFiles = filesOf(repoName, head)
    changes.flatMap { change =>
      diffType(change, headFiles).map { diffType =>
        val sizeBytes = if (diffType == Diff.Removed) 0L else change.sizeBytes
        Diff(change.path, "object", diffType, Some(sizeBytes))
      }
    }
  }

  override def deleteObject(repoName: String, filePath: String): Unit = {
    val dropped = SqlServer.withTransaction(db) { ctx =>
      val head = readHead(ctx, repoName, ForUpdate)
      val dropped = dropStagedChange(ctx, repoName, filePath)
      if (filesOf(repoName, head).contains(filePath)) {
        insertStagedChange(ctx, repoName, filePath).execute()
      }
      dropped
    }
    deleteUnreferenced(dropped)
  }

  override def resetObjectUploadOrDeletion(repoName: String, filePath: String): Unit = {
    val dropped = SqlServer.withTransaction(db) { ctx =>
      readHead(ctx, repoName, ForUpdate)
      dropStagedChange(ctx, repoName, filePath)
    }
    deleteUnreferenced(dropped)
  }

  override def getStagedObjectMtime(repoName: String, filePath: String): Long =
    stagedFile(repoName, filePath)
      .getOrElse(throw notFound(s"File '$filePath' in repository '$repoName'"))
      .mtime

  override protected def uploadPrefix(repoName: String): String = objectPrefix(repoName)

  override protected def requireRepository(repoName: String): Unit = readHead(db, repoName)

  /** The upload's object is the file's object. No lock is held while the store assembles it. */
  override protected def stageObject(
      repoName: String,
      filePath: String,
      uploaded: UploadedObject
  ): Unit = {
    val replaced = SqlServer.withTransaction(db) { ctx =>
      readHead(ctx, repoName, ForUpdate)
      val replaced = dropStagedChange(ctx, repoName, filePath)
      insertStagedChange(ctx, repoName, filePath)
        .set(VERSIONED_FILE_STAGED_CHANGE.OBJECT_KEY, uploaded.key)
        .set(VERSIONED_FILE_STAGED_CHANGE.SIZE_BYTES, java.lang.Long.valueOf(uploaded.sizeBytes))
        .set(VERSIONED_FILE_STAGED_CHANGE.ETAG, uploaded.etag)
        .execute()
      replaced
    }
    deleteUnreferenced(replaced)
  }

  /**
    * Writes the new version's manifest, then moves the repository's head to it and clears the
    * staging area in one transaction. If that transaction fails, the manifest is left behind
    * unreferenced and nothing else changes.
    */
  override def createCommit(repoName: String, commitMessage: String): String = {
    val (versionHash, unreferenced) = SqlServer.withTransaction(db) { ctx =>
      val head = readHead(ctx, repoName, ForUpdate)
      val headFiles = filesOf(repoName, head)
      val (changes, noChanges) =
        stagedChanges(ctx, repoName).partition(diffType(_, headFiles).nonEmpty)
      if (changes.isEmpty) {
        throw new VersionedFileStorageException(400, s"No changes to commit in '$repoName'")
      }
      val manifest = Manifest(
        parent = head,
        message = commitMessage,
        createdAt = Instant.now().toString,
        files = applied(headFiles, changes).values.toList.sortBy(_.path)(PathOrder)
      )
      val bytes = manifestMapper.writeValueAsBytes(manifest)
      val versionHash = sha256Hex(bytes)
      s3(S3StorageClient.putObject(bucket, manifestKey(repoName, versionHash), bytes))

      ctx
        .update(VERSIONED_FILE_REPOSITORY)
        .set(VERSIONED_FILE_REPOSITORY.HEAD_VERSION_HASH, versionHash)
        .where(VERSIONED_FILE_REPOSITORY.NAME.eq(repoName))
        .execute()
      ctx
        .deleteFrom(VERSIONED_FILE_STAGED_CHANGE)
        .where(VERSIONED_FILE_STAGED_CHANGE.REPOSITORY_NAME.eq(repoName))
        .execute()
      // an upload that changed nothing holds a copy of bytes the version already has
      (versionHash, noChanges.flatMap(_.objectKey))
    }
    deleteUnreferenced(unreferenced)
    versionHash
  }

  override def retrieveObjectsOfVersion(
      repoName: String,
      versionHash: String
  ): List[RepositoryFile] = {
    val files =
      if (versionHash == StagingRef) stagedFiles(repoName).values.toList.sortBy(_.path)(PathOrder)
      else version(repoName, versionHash).manifest.files
    files.map(f => RepositoryFile(f.path, f.sizeBytes))
  }

  override def getFileSize(repoName: String, versionHash: String, filePath: String): Long =
    fileOf(repoName, versionHash, filePath).sizeBytes

  override def getFileFromRepo(repoName: String, versionHash: String, filePath: String): File = {
    val objectKey = fileOf(repoName, versionHash, filePath).objectKey
    toTempFile(s3(S3StorageClient.downloadObject(bucket, objectKey)))
  }

  override def getFilePresignedUrl(
      repoName: String,
      versionHash: String,
      filePath: String
  ): String =
    presign(fileOf(repoName, versionHash, filePath).objectKey, filePath)
}
