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

import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.DatasetUploadSession.DATASET_UPLOAD_SESSION
import org.apache.texera.dao.jooq.generated.tables.DatasetUploadSessionPart.DATASET_UPLOAD_SESSION_PART
import org.apache.texera.dao.jooq.generated.tables.ModelUploadSession.MODEL_UPLOAD_SESSION
import org.apache.texera.dao.jooq.generated.tables.ModelUploadSessionPart.MODEL_UPLOAD_SESSION_PART
import org.apache.texera.dao.jooq.generated.tables.Resource.RESOURCE
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.filespace.{Folders, Uploads, VersionedFolders}
import org.apache.texera.resource.Versions
import org.apache.texera.service.MockFileSpace
import org.apache.texera.service.resource.{DatasetResource, ModelResource, ResourceStorage}
import org.jooq.Record
import org.jooq.impl.DSL
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.attribute.{FileTime, PosixFilePermissions}
import java.time.{Instant, OffsetDateTime}
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{CountDownLatch, TimeUnit}
import java.util.{Optional, UUID}
import scala.concurrent.duration._
import scala.concurrent.{Await, ExecutionContext, Future}

/**
  * Spec for [[StagedFileCleanupJob]] (issue #3681 — automated cleanup of uploaded but
  * uncommitted files), on the file space (design/file-space.md).
  *
  * Contract under test:
  *   - `runCleanupOnce(now)` deletes the upload-session rows whose created_at is older than
  *     `retentionHours` relative to the injected `now`, and removes the file of each one's
  *     upload (part rows go away via ON DELETE CASCADE),
  *   - takes out of staging the files that were staged longer ago than the retention,
  *   - skips staged files whose path has a non-expired upload session,
  *   - removes the files of uploads that no session names, once they are older than the
  *     retention,
  *   - removes the folders that a deleted resource left,
  *   - never touches a published version,
  *   - does all of it for models as for datasets,
  *   - counts per-item failures in `errors` without aborting the batch,
  *   - is idempotent.
  *
  * Tests never sleep to age things: a session is aged either by passing a future `now`
  * (everything created "now" is then older than retention) or by writing an explicit
  * created_at via jOOQ, and a file by setting the time it was last written.
  */
class StagedFileCleanupJobSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockFileSpace
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private implicit val ec: ExecutionContext = ExecutionContext.global

  // ---------------------------------------------------------------------------
  // Job configuration under test
  // ---------------------------------------------------------------------------
  private val RetentionHours = 24
  private val IntervalMinutes = 60

  private lazy val job = new StagedFileCleanupJob(RetentionHours, IntervalMinutes)

  /** A `now` far enough in the future that anything created at real wall-clock time is expired. */
  private def farFuture: OffsetDateTime =
    OffsetDateTime.now().plusHours(RetentionHours.toLong + 1L)

  /** A time longer ago than the retention, for a round that runs at real wall-clock time. */
  private def longAgo: Instant = Instant.now().minusSeconds((RetentionHours.toLong + 1L) * 3600L)

  /** A round in which nothing was found to clean up, and nothing failed. */
  private val NothingDone = CleanupReport(0, 0, 0, 0, 0)

  // ---------------------------------------------------------------------------
  // Fixtures (minimal copies of the DatasetResourceSpec idioms)
  // ---------------------------------------------------------------------------
  private val ownerUser: User = {
    val user = new User
    user.setName("cleanup_test_user")
    user.setEmail("cleanup_test_user@test.com")
    user.setRole(UserRoleEnum.ADMIN)
    user
  }

  private val cleanupDatasetName = "cleanup-ds"
  private val cleanupModelName = "cleanup-model"

  /** The suite's dataset and the suite's model; made in `beforeAll`. */
  private var cleanupDid: Integer = _
  private var cleanupMid: Integer = _

  /** A dataset of the suite's user beside the suite's own, with nothing in the file space. */
  private def insertDataset(name: String): Integer =
    ResourceFixtures.dataset(
      getDSLContext,
      ownerUser.getUid,
      name,
      "dataset for staged-file cleanup tests",
      isPublic = true
    )

  /** A model of the suite's user beside the suite's own, with nothing in the file space. */
  private def insertModel(name: String): Integer =
    ResourceFixtures.model(
      getDSLContext,
      ownerUser.getUid,
      name,
      "model for staged-file cleanup tests",
      isPublic = true
    )

  /**
    * Deletes the rows of a dataset or of a model, and leaves its folders: what deleting one
    * leaves when its folders could not be removed after its rows were.
    */
  private def deleteRows(rid: Integer): Unit =
    getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.eq(rid)).execute()

  /** A file published once up-front; must survive every cleanup run (safety pin). */
  private val PinnedPublishedPath = "pinned/published-pin.bin"

  private lazy val sessionUser = new SessionUser(ownerUser)
  private lazy val datasetResource = new DatasetResource()
  private lazy val modelResource = new ModelResource()

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  override protected def beforeAll(): Unit = {
    super.beforeAll()

    initializeDBAndReplaceDSLContext()

    new UserDao(getDSLContext.configuration()).insert(ownerUser)
    cleanupDid = insertDataset(cleanupDatasetName)
    cleanupMid = insertModel(cleanupModelName)

    // Publish one file up-front: cleanup must NEVER touch a published version.
    stageFile(datasetFolders, cleanupDid, PinnedPublishedPath, bytes("pinned"))
    publishDatasetVersion(getDSLContext, cleanupDid, ownerUser.getUid)
  }

  override protected def beforeEach(): Unit = {
    super.beforeEach()

    // Clean slate so report counts are exact and independent of test order.
    // (Deliberately NOT done via the job under test, to keep fixtures independent of it.)
    getDSLContext.deleteFrom(DATASET_UPLOAD_SESSION).execute()
    getDSLContext.deleteFrom(MODEL_UPLOAD_SESSION).execute()
    Seq(datasetFolders -> cleanupDid, modelFolders -> cleanupMid).foreach {
      case (folders, kept) =>
        // What a test before made beside the suite's own resource goes whole; of the suite's
        // own, what is staged for it and the uploads on their way.
        folders.all.filterNot(_ == kept.intValue).foreach(folders.delete)
        Folders.remove(fileSpace.staging.resolve(folders.kind).resolve(kept.toString))
    }
  }

  override protected def afterAll(): Unit = {
    try closeConnectionPool()
    finally super.afterAll()
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------
  private def urlEnc(raw: String): String =
    URLEncoder.encode(raw, StandardCharsets.UTF_8.name())

  private def bytes(content: String): Array[Byte] = content.getBytes(StandardCharsets.UTF_8)

  private def uniquePath(prefix: String): String =
    s"$prefix/${System.nanoTime()}.bin"

  private def uniqueName(prefix: String): String =
    s"$prefix-${System.nanoTime()}"

  /** Begins a real upload to the suite's dataset (its rows and its file) and returns its uploadId. */
  private def initSession(filePath: String): String = {
    val resp = datasetResource.multipartUpload(
      "init",
      ownerUser.getEmail,
      cleanupDatasetName,
      urlEnc(filePath),
      Optional.of(java.lang.Long.valueOf(16L)),
      Optional.of(java.lang.Long.valueOf(32L)), // single part
      Optional.empty(),
      sessionUser
    )
    resp.getStatus shouldEqual 200
    val record = fetchSession(filePath)
    record should not be null
    Files.isRegularFile(uploadFile(datasetFolders, cleanupDid, record.getUploadId)) shouldBe true
    record.getUploadId
  }

  /** Begins a real upload to the suite's model (its rows and its file) and returns its uploadId. */
  private def initModelSession(filePath: String): String = {
    val resp = modelResource.multipartUpload(
      "init",
      ownerUser.getEmail,
      cleanupModelName,
      urlEnc(filePath),
      Optional.of(java.lang.Long.valueOf(16L)),
      Optional.of(java.lang.Long.valueOf(32L)), // single part
      Optional.empty(),
      sessionUser
    )
    resp.getStatus shouldEqual 200
    val record = fetchModelSession(filePath)
    record should not be null
    Files.isRegularFile(uploadFile(modelFolders, cleanupMid, record.getUploadId)) shouldBe true
    record.getUploadId
  }

  private def fetchSession(filePath: String) =
    getDSLContext
      .selectFrom(DATASET_UPLOAD_SESSION)
      .where(
        DATASET_UPLOAD_SESSION.UID
          .eq(ownerUser.getUid)
          .and(DATASET_UPLOAD_SESSION.DID.eq(cleanupDid))
          .and(DATASET_UPLOAD_SESSION.FILE_PATH.eq(filePath))
      )
      .fetchOne()

  private def fetchModelSession(filePath: String) =
    getDSLContext
      .selectFrom(MODEL_UPLOAD_SESSION)
      .where(
        MODEL_UPLOAD_SESSION.UID
          .eq(ownerUser.getUid)
          .and(MODEL_UPLOAD_SESSION.MID.eq(cleanupMid))
          .and(MODEL_UPLOAD_SESSION.FILE_PATH.eq(filePath))
      )
      .fetchOne()

  private def countPartRows(uploadId: String): Int =
    getDSLContext
      .selectCount()
      .from(DATASET_UPLOAD_SESSION_PART)
      .where(DATASET_UPLOAD_SESSION_PART.UPLOAD_ID.eq(uploadId))
      .fetchOne(0, classOf[Int])

  private def countModelPartRows(uploadId: String): Int =
    getDSLContext
      .selectCount()
      .from(MODEL_UPLOAD_SESSION_PART)
      .where(MODEL_UPLOAD_SESSION_PART.UPLOAD_ID.eq(uploadId))
      .fetchOne(0, classOf[Int])

  private def countDatasetUploadSessions(): Int =
    getDSLContext
      .selectCount()
      .from(DATASET_UPLOAD_SESSION)
      .where(DATASET_UPLOAD_SESSION.DID.eq(cleanupDid))
      .fetchOne(0, classOf[Int])

  /** Pins a session's age precisely — the injectable-clock counterpart on the DB side. */
  private def setSessionCreatedAt(uploadId: String, createdAt: OffsetDateTime): Unit =
    getDSLContext
      .update(DATASET_UPLOAD_SESSION)
      .set(DATASET_UPLOAD_SESSION.CREATED_AT, createdAt)
      .where(DATASET_UPLOAD_SESSION.UPLOAD_ID.eq(uploadId))
      .execute()

  private def setModelSessionCreatedAt(uploadId: String, createdAt: OffsetDateTime): Unit =
    getDSLContext
      .update(MODEL_UPLOAD_SESSION)
      .set(MODEL_UPLOAD_SESSION.CREATED_AT, createdAt)
      .where(MODEL_UPLOAD_SESSION.UPLOAD_ID.eq(uploadId))
      .execute()

  /**
    * Stages a file for the next version of the suite's dataset, WITHOUT publishing it, as a
    * finished upload does.
    *
    * @param written when the file is to have been written: now, when no time is given
    */
  private def stage(
      filePath: String,
      content: String = "staged-bytes",
      written: Instant = null
  ): Unit = stageFor(datasetFolders, cleanupDid, filePath, content, written)

  /** Stages a file for the next version of a dataset or of a model: see [[stage]]. */
  private def stageFor(
      folders: VersionedFolders,
      id: Integer,
      filePath: String,
      content: String = "staged-bytes",
      written: Instant = null
  ): Unit = {
    stageFile(folders, id, filePath, bytes(content))
    if (written != null)
      Files.setLastModifiedTime(stagedFile(folders, id, filePath), FileTime.from(written))
  }

  // What the next version of a resource would change of its latest one: each path with the
  // kind of change, in the order of the paths.
  private def changesOf(
      storage: ResourceStorage[_ <: Record, _ <: Record, _ <: Record],
      id: Integer
  ): Seq[(String, String)] =
    storage.folders
      .staged(id, storage.latestVersion(getDSLContext, id))
      .map(change => change.path -> change.change.name)

  /** The paths that have something staged for the next version of a dataset. */
  private def stagedPaths(did: Integer = cleanupDid): Seq[String] =
    changesOf(ResourceStorage.Dataset, did).map(_._1)

  /** The paths that have something staged for the next version of a model. */
  private def stagedModelPaths(mid: Integer = cleanupMid): Seq[String] =
    changesOf(ResourceStorage.Model, mid).map(_._1)

  /** What a published file of a dataset holds: None when the version has no such file. */
  private def published(did: Integer, version: Int, filePath: String): Option[String] =
    Some(datasetFolders.fileOf(did, version, filePath))
      .filter(Files.isRegularFile(_))
      .map(file => new String(Files.readAllBytes(file), StandardCharsets.UTF_8))

  /** The safety pin: the file published up-front is as it was published. */
  private def pinIsUntouched(): Unit = {
    published(cleanupDid, 1, PinnedPublishedPath) shouldBe Some("pinned")
    datasetFolders.manifest(cleanupDid, 1).map(_.files.map(_.path)) shouldBe
      Some(Seq(PinnedPublishedPath))
  }

  /**
    * The file of an upload that no session names: what an upload leaves when the service stops
    * under it, and what an upload in one request writes while it runs.
    *
    * @return the upload's name
    */
  private def strayUpload(
      written: Instant,
      folders: VersionedFolders = datasetFolders,
      id: Integer = null
  ): String = {
    val of: Integer = Option(id).getOrElse(cleanupDid)
    val upload = UUID.randomUUID().toString
    new Uploads(folders).init(of, upload)
    Files.setLastModifiedTime(uploadFile(folders, of, upload), FileTime.from(written))
    upload
  }

  /** Inserts a session row of a dataset, with no file of an upload behind it. */
  private def insertSessionRow(did: Integer, filePath: String, uploadId: String): Unit =
    getDSLContext
      .insertInto(DATASET_UPLOAD_SESSION)
      .set(DATASET_UPLOAD_SESSION.DID, did)
      .set(DATASET_UPLOAD_SESSION.UID, ownerUser.getUid)
      .set(DATASET_UPLOAD_SESSION.FILE_PATH, filePath)
      .set(DATASET_UPLOAD_SESSION.UPLOAD_ID, uploadId)
      .set(DATASET_UPLOAD_SESSION.NUM_PARTS_REQUESTED, Int.box(1))
      .set(DATASET_UPLOAD_SESSION.FILE_SIZE_BYTES, java.lang.Long.valueOf(16L))
      .set(DATASET_UPLOAD_SESSION.PART_SIZE_BYTES, java.lang.Long.valueOf(32L))
      .execute()

  /**
    * Inserts a session row whose upload cannot be given up (forces a per-item failure): where
    * the upload's file would be there is a folder that holds something, and removing one file
    * does not take such a folder away.
    *
    * @return the upload's name
    */
  private def insertStuckSession(filePath: String): String = {
    val uploadId = uniqueName("stuck-upload")
    val inTheWay = uploadFile(datasetFolders, cleanupDid, uploadId)
    Files.createDirectories(inTheWay)
    Files.write(inTheWay.resolve("held"), bytes("held"))
    insertSessionRow(cleanupDid, filePath, uploadId)
    uploadId
  }

  /** Clears what kept a stuck session's upload from being given up. */
  private def unstick(uploadId: String): Unit =
    Folders.remove(uploadFile(datasetFolders, cleanupDid, uploadId))

  // ===========================================================================
  // 1. Expired session is cleaned
  // ===========================================================================
  "StagedFileCleanupJob.runCleanupOnce" should "delete an expired upload session, its part rows and the file of its upload" in {
    val filePath = uniquePath("expired-session")
    val uploadId = initSession(filePath)
    countPartRows(uploadId) shouldEqual 1 // placeholder created at init

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(
      sessionsDeleted = 1,
      filesReset = 0,
      uploadsRemoved = 0,
      foldersRemoved = 0,
      errors = 0
    )
    fetchSession(filePath) shouldBe null
    countPartRows(uploadId) shouldEqual 0 // gone via ON DELETE CASCADE
    Files.exists(uploadFile(datasetFolders, cleanupDid, uploadId)) shouldBe false
  }

  // ===========================================================================
  // 2. Fresh session survives
  // ===========================================================================
  it should "keep a fresh (non-expired) upload session, with the file of its upload" in {
    val filePath = uniquePath("fresh-session")
    val uploadId = initSession(filePath)

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual NothingDone
    fetchSession(filePath) should not be null
    countPartRows(uploadId) shouldEqual 1
    Files.isRegularFile(uploadFile(datasetFolders, cleanupDid, uploadId)) shouldBe true
  }

  // ===========================================================================
  // 3. Expired staged file is taken out (published file untouched)
  // ===========================================================================
  it should "take an expired staged file out of staging but never a published one" in {
    val stagedPath = uniquePath("expired-staged")
    stage(stagedPath, written = longAgo)
    stagedPaths() should contain(stagedPath)

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual CleanupReport(0, 1, 0, 0, 0)
    stagedPaths() should not contain stagedPath
    Files.exists(stagedFile(datasetFolders, cleanupDid, stagedPath)) shouldBe false
    // safety pin: the published file survives every cleanup
    pinIsUntouched()
  }

  // ===========================================================================
  // 4. Fresh staged file survives
  // ===========================================================================
  it should "keep a freshly staged file when run with the real current time" in {
    val stagedPath = uniquePath("fresh-staged")
    stage(stagedPath)

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual NothingDone
    stagedPaths() shouldEqual Seq(stagedPath)
    stagedBytes(datasetFolders, cleanupDid, stagedPath).map(_.toSeq) shouldBe
      Some(bytes("staged-bytes").toSeq)
  }

  it should "take out a file staged just past retention but keep one staged just inside it" in {
    val now = OffsetDateTime.now()
    val cutoff = now.minusHours(RetentionHours.toLong).toInstant

    val survivorPath = uniquePath("boundary-staged-survivor")
    stage(survivorPath, written = cutoff.plusSeconds(60)) // retention - epsilon
    val expiredPath = uniquePath("boundary-staged-expired")
    stage(expiredPath, written = cutoff.minusSeconds(60)) // retention + epsilon

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(0, 1, 0, 0, 0)
    stagedPaths() shouldEqual Seq(survivorPath)
  }

  // ===========================================================================
  // 5. Idempotence
  // ===========================================================================
  it should "be idempotent: a second run with the same now reports all zeros" in {
    val sessionPath = uniquePath("idempotent-session")
    val stagedPath = uniquePath("idempotent-staged")
    initSession(sessionPath)
    stage(stagedPath)
    strayUpload(written = Instant.now())

    val now = farFuture

    val first = job.runCleanupOnce(now)
    first shouldEqual CleanupReport(1, 1, 1, 0, 0)

    val second = job.runCleanupOnce(now)
    second shouldEqual NothingDone
  }

  it should "process only a bounded number of expired sessions per cleanup round" in {
    val boundedJob =
      new StagedFileCleanupJob(RetentionHours, IntervalMinutes, sessionCleanupBatchSize = 1)

    val firstUpload = initSession(uniquePath("bounded-session-1"))
    val secondUpload = initSession(uniquePath("bounded-session-2"))
    countDatasetUploadSessions() shouldEqual 2

    val first = boundedJob.runCleanupOnce(farFuture)
    first shouldEqual CleanupReport(1, 0, 0, 0, 0)
    countDatasetUploadSessions() shouldEqual 1
    // The file of the upload whose session waits for the next round waits with it: a session
    // still names it.
    unfinishedUploads(datasetFolders, cleanupDid) should have size 1
    Seq(firstUpload, secondUpload) should contain(
      unfinishedUploads(datasetFolders, cleanupDid).head
    )

    val second = boundedJob.runCleanupOnce(farFuture)
    second shouldEqual CleanupReport(1, 0, 0, 0, 0)
    countDatasetUploadSessions() shouldEqual 0
    unfinishedUploads(datasetFolders, cleanupDid) shouldBe empty
  }

  // ===========================================================================
  // 6. Active upload is not touched while other items expire
  // ===========================================================================
  it should "not touch a non-expired session or the file staged at its path while expiring other items" in {
    val now = farFuture

    // Protected: a session that is fresh RELATIVE TO the injected now, at a path that has a
    // file staged by the upload before it. The skip rule must protect the file even though
    // it was written longer ago than the retention relative to the future now.
    val protectedPath = uniquePath("active-upload")
    stage(protectedPath)
    val protectedUploadId = initSession(protectedPath)
    setSessionCreatedAt(protectedUploadId, now.minusMinutes(5))

    // Expirees: another session and an orphan staged file, both created at real now,
    // i.e. older than retention relative to the future now.
    val expiredSessionPath = uniquePath("expired-other-session")
    val expiredUploadId = initSession(expiredSessionPath)
    val expiredStagedPath = uniquePath("expired-other-staged")
    stage(expiredStagedPath)

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(1, 1, 0, 0, 0)

    // survivors: the session, the file of its upload (old as it is, a session names it), and
    // the file staged at its path
    fetchSession(protectedPath) should not be null
    unfinishedUploads(datasetFolders, cleanupDid) shouldEqual Seq(protectedUploadId)
    stagedPaths() shouldEqual Seq(protectedPath)
    // expirees
    fetchSession(expiredSessionPath) shouldBe null
    Files.exists(uploadFile(datasetFolders, cleanupDid, expiredUploadId)) shouldBe false
  }

  // ===========================================================================
  // 7. Report counting on a mixed batch
  // ===========================================================================
  it should "report exact counts for a mix of expired and fresh items" in {
    val now = farFuture

    // 2 expired sessions
    val expired1 = uniquePath("mix-expired-1")
    val expired2 = uniquePath("mix-expired-2")
    initSession(expired1)
    initSession(expired2)

    // 1 fresh session protecting 1 staged file (fresh relative to the injected now)
    val freshPath = uniquePath("mix-fresh")
    stage(freshPath)
    val freshUploadId = initSession(freshPath)
    setSessionCreatedAt(freshUploadId, now.minusMinutes(5))

    // 1 expired staged file with no session
    val expiredStaged = uniquePath("mix-expired-staged")
    stage(expiredStaged)

    // 2 files of uploads that no session names: 1 expired, 1 written just before the round
    val expiredStray = strayUpload(written = Instant.now())
    val freshStray = strayUpload(written = now.minusMinutes(5).toInstant)

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(2, 1, 1, 0, 0)

    fetchSession(expired1) shouldBe null
    fetchSession(expired2) shouldBe null
    fetchSession(freshPath) should not be null
    stagedPaths() shouldEqual Seq(freshPath)
    val uploadsLeft = unfinishedUploads(datasetFolders, cleanupDid)
    uploadsLeft should contain theSameElementsAs Seq(freshUploadId, freshStray)
    uploadsLeft should not contain expiredStray
  }

  // ===========================================================================
  // 8. Retention boundary (precision via injectable clock + explicit created_at)
  // ===========================================================================
  it should "clean a session just past retention but keep one just inside it" in {
    val now = OffsetDateTime.now()
    val cutoff = now.minusHours(RetentionHours.toLong)

    val survivorPath = uniquePath("boundary-survivor")
    val survivorUploadId = initSession(survivorPath)
    setSessionCreatedAt(survivorUploadId, cutoff.plusMinutes(1)) // retention - epsilon

    val expiredPath = uniquePath("boundary-expired")
    val expiredUploadId = initSession(expiredPath)
    setSessionCreatedAt(expiredUploadId, cutoff.minusMinutes(1)) // retention + epsilon

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(1, 0, 0, 0, 0)
    fetchSession(survivorPath) should not be null
    fetchSession(expiredPath) shouldBe null
    unfinishedUploads(datasetFolders, cleanupDid) shouldEqual Seq(survivorUploadId)
  }

  // ===========================================================================
  // 9. Published versions are never touched (dedicated, with a version made in the test)
  // ===========================================================================
  it should "leave a published version intact while taking expired staged files out" in {
    // Publish two files in this test, alongside an expired staged file.
    val did = insertDataset(uniqueName("published-safe"))
    stageFor(datasetFolders, did, "kept/a.bin", "published-a")
    stageFor(datasetFolders, did, "kept/b.bin", "published-b")
    publishDatasetVersion(getDSLContext, did, ownerUser.getUid)
    val manifestBefore = Files.readAllBytes(datasetFolders.manifestOf(did, 1))

    val expiredStaged = uniquePath("doomed-staged")
    stageFor(datasetFolders, did, expiredStaged, written = longAgo)

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual CleanupReport(0, 1, 0, 0, 0)
    stagedPaths(did) shouldBe empty
    published(did, 1, "kept/a.bin") shouldBe Some("published-a")
    published(did, 1, "kept/b.bin") shouldBe Some("published-b")
    Files.readAllBytes(datasetFolders.manifestOf(did, 1)).toSeq shouldEqual manifestBefore.toSeq
    pinIsUntouched()
  }

  it should "not count a published file that is still in staging: its version was not settled" in {
    // A version is made, and the service stops before it clears what it published out of
    // staging: the file staged is the version's own file, and no change of it.
    val did = insertDataset(uniqueName("unsettled"))
    stageFor(datasetFolders, did, "data.bin", "published-bytes", written = longAgo)
    val manifest = datasetFolders.publish(did, None, 1)
    ResourceFixtures.datasetVersion(
      getDSLContext,
      did,
      ownerUser.getUid,
      versionHash = manifest.digest
    )
    Files.isRegularFile(stagedFile(datasetFolders, did, "data.bin")) shouldBe true
    stagedPaths(did) shouldBe empty

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual NothingDone
    published(did, 1, "data.bin") shouldBe Some("published-bytes")
  }

  // ===========================================================================
  // 10. An upload whose file is gone already is treated as cleaned, not an error
  // ===========================================================================
  it should "delete a session whose upload has no file any more, with no error" in {
    val filePath = uniquePath("already-aborted")
    val uploadId = initSession(filePath)
    // Remove the file out-of-band; the DB row stays behind (simulates a crash between the
    // file's removal and the row's deletion, or a previous partially-failed cleanup round).
    Files.delete(uploadFile(datasetFolders, cleanupDid, uploadId))
    fetchSession(filePath) should not be null

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(1, 0, 0, 0, 0)
    fetchSession(filePath) shouldBe null
  }

  // ===========================================================================
  // 11. Per-item failures are counted and never abort the batch
  // ===========================================================================
  it should "count per-item failures in errors without aborting the rest of the batch" in {
    // A session whose upload cannot be given up (a folder is where its file would be).
    val stuckPath = uniquePath("stuck-session")
    insertStuckSession(stuckPath) // created_at defaults to now -> expired under farFuture

    // A real expired session and an expired staged file that MUST still be cleaned.
    val realExpiredPath = uniquePath("real-expired-session")
    initSession(realExpiredPath)
    val expiredStaged = uniquePath("error-batch-staged")
    stage(expiredStaged)

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(1, 1, 0, 0, 1)
    // The failure must not stop the rest of the batch:
    fetchSession(realExpiredPath) shouldBe null
    stagedPaths() should not contain expiredStaged
  }

  it should "count a staged file it could not take out, and take out the others" in {
    val stuckPath = "locked/stuck.bin"
    stage(stuckPath, written = longAgo)
    val otherPath = uniquePath("beside-the-stuck-one")
    stage(otherPath, written = longAgo)

    // Nothing is removed from a folder that may not be written.
    val folder = stagedFile(datasetFolders, cleanupDid, stuckPath).getParent
    val rights = Files.getPosixFilePermissions(folder)
    Files.setPosixFilePermissions(folder, PosixFilePermissions.fromString("r-xr-xr-x"))
    try {
      // Whoever may write anything is not held back by the rights of a folder.
      assume(!Files.isWritable(folder), "the spec runs as a user who writes read-only folders")

      val report = job.runCleanupOnce(OffsetDateTime.now())

      report shouldEqual CleanupReport(0, 1, 0, 0, 1)
      stagedPaths() shouldEqual Seq(stuckPath)
    } finally Files.setPosixFilePermissions(folder, rights)

    // What failed is retried by the next round.
    job.runCleanupOnce(OffsetDateTime.now()) shouldEqual CleanupReport(0, 1, 0, 0, 0)
    stagedPaths() shouldBe empty
  }

  // ===========================================================================
  // 12. Lifecycle: stop() before start() is a no-op (executor == null guard)
  // ===========================================================================
  "StagedFileCleanupJob lifecycle" should "allow stop() before start() without throwing" in {
    val lifecycleJob = new StagedFileCleanupJob(RetentionHours, IntervalMinutes)
    noException should be thrownBy lifecycleJob.stop()
  }

  // ===========================================================================
  // 13. Lifecycle: start() then stop() schedules and tears down cleanly
  // ===========================================================================
  it should "start() then stop() without throwing" in {
    // The scheduled task has a 1-minute initial delay, so its body never runs during this
    // test; we are only covering the scheduling + teardown lines, not the lambda.
    val lifecycleJob = new StagedFileCleanupJob(RetentionHours, IntervalMinutes)
    try {
      noException should be thrownBy lifecycleJob.start()
    } finally {
      // Always stop so a started daemon executor never leaks between tests.
      lifecycleJob.stop()
    }
  }

  // ===========================================================================
  // 14. Path 1 (session cleanup): a session of a dataset that has nothing in the file space
  // ===========================================================================
  it should "delete an expired session of a dataset that has nothing in the file space, without error" in {
    // A second dataset that no file was ever uploaded to: it has no folder, so giving up the
    // upload finds no file, and the row is still deleted.
    val bareDid = insertDataset(uniqueName("bare-ds"))
    val orphanUploadId = uniqueName("orphan-upload")
    insertSessionRow(bareDid, "orphan/file.bin", orphanUploadId)
    datasetFolders.all should not contain bareDid.intValue

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(1, 0, 0, 0, 0)
    getDSLContext
      .selectCount()
      .from(DATASET_UPLOAD_SESSION)
      .where(DATASET_UPLOAD_SESSION.UPLOAD_ID.eq(orphanUploadId))
      .fetchOne(0, classOf[Int]) shouldEqual 0
    // Nothing was made for the dataset by looking for the file.
    datasetFolders.all should not contain bareDid.intValue
  }

  // ===========================================================================
  // 15. Path 2 (staged files): a staged REMOVAL of a published file is skipped (not taken back, not an error)
  // ===========================================================================
  it should "skip a staged removal (a removed change) without taking it back or counting an error" in {
    // Publish a file, then stage its removal WITHOUT publishing again. The pending removal is
    // a change of kind removed, which has no file behind it.
    val did = insertDataset(uniqueName("staged-removal"))
    stageFor(datasetFolders, did, "to-be-removed.bin", "to-be-removed")
    publishDatasetVersion(getDSLContext, did, ownerUser.getUid)
    datasetFolders.remove(did, "to-be-removed.bin", Some(1)) shouldBe true

    // Sanity: the pending change is a removal of this path.
    changesOf(ResourceStorage.Dataset, did) shouldEqual Seq("to-be-removed.bin" -> "removed")

    val report = job.runCleanupOnce(farFuture)

    // The removal is skipped: not counted in filesReset and not an error.
    report shouldEqual NothingDone
    // The staged removal is left intact (still pending, not reverted by cleanup).
    changesOf(ResourceStorage.Dataset, did) shouldEqual Seq("to-be-removed.bin" -> "removed")
    published(did, 1, "to-be-removed.bin") shouldBe Some("to-be-removed")
  }

  // ===========================================================================
  // 16. Path 2 (staged files): a dataset that has nothing in the file space is skipped, no error
  // ===========================================================================
  it should "skip a dataset that has nothing in the file space, without error" in {
    // A dataset row that no file was ever uploaded to: it has no folder to look into.
    val ghostDid = insertDataset(uniqueName("ghost-ds"))

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual NothingDone
    datasetFolders.all should not contain ghostDid.intValue
  }

  // ===========================================================================
  // 17. Path 2 (staged files): a staged CHANGE of a published file is taken out, not skipped
  // ===========================================================================
  it should "take out a staged content change (a changed file) while keeping the published version" in {
    // Publish content A, then stage content B at the SAME path without publishing. The
    // pending modification is a change of kind changed, which has a file behind it and must
    // be treated as a staged file and taken out.
    val did = insertDataset(uniqueName("staged-changed"))
    stageFor(datasetFolders, did, "changed.bin", "content-A")
    publishDatasetVersion(getDSLContext, did, ownerUser.getUid)

    stageFor(datasetFolders, did, "changed.bin", "content-B-modified")

    // Sanity: the path is now staged as changed, not added, since it was published.
    changesOf(ResourceStorage.Dataset, did) shouldEqual Seq("changed.bin" -> "changed")

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(0, 1, 0, 0, 0)
    // The staged change is taken back...
    stagedPaths(did) shouldBe empty
    // ...and the published version (content A) is intact and readable.
    published(did, 1, "changed.bin") shouldBe Some("content-A")
  }

  // ===========================================================================
  // 18. Several datasets are cleaned in a single round (path-2 loop > 1 dataset)
  // ===========================================================================
  it should "take expired staged files out across multiple datasets, keyed per-dataset" in {
    // A second dataset beside the suite's.
    val dataset2Did = insertDataset(uniqueName("cleanup-ds2"))

    val now = farFuture

    // One expired staged file in each dataset -> both must be taken out.
    val expired1 = uniquePath("multi-expired-1")
    stage(expired1) // the suite's dataset
    val expired2 = "multi-expired-2/obj.bin"
    stageFor(datasetFolders, dataset2Did, expired2)

    // An active session in dataset1 (path P) must NOT protect a same-named path in dataset2.
    // Stage P in dataset2 with no active session there.
    val sharedPath = "shared/same-path.bin"
    stage(sharedPath) // staged in dataset1 -> protected
    stageFor(datasetFolders, dataset2Did, sharedPath) // staged in dataset2 -> NOT protected
    val activeUploadId = initSession(sharedPath) // active session for dataset1 only
    setSessionCreatedAt(activeUploadId, now.minusMinutes(5)) // fresh relative to `now`

    val report = job.runCleanupOnce(now)

    // Taken out: expired1 (dataset1), expired2 and sharedPath (dataset2) = 3.
    report shouldEqual CleanupReport(0, 3, 0, 0, 0)

    // dataset1: expired file gone, but the active-session-protected path survives.
    stagedPaths() shouldEqual Seq(sharedPath)

    // dataset2: both staged files gone (the dataset1 active path did not protect them).
    stagedPaths(dataset2Did) shouldBe empty
  }

  // ===========================================================================
  // 19. Path 1 (session cleanup): a failure to give up the upload rolls back the row delete (transactional)
  // ===========================================================================
  it should "roll back the session-row delete when the upload's file cannot be removed" in {
    // The DB row must SURVIVE, proving the delete (staged first inside withTransaction) is
    // rolled back rather than committed. A filesystem that does not answer takes this same
    // failure -> rollback -> retry path.
    val stuckPath = uniquePath("rollback-stuck-session")
    insertStuckSession(stuckPath) // created_at defaults to now -> expired under farFuture

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(0, 0, 0, 0, 1)
    // The delete was rolled back together with the failed removal, so the row is still
    // present and the next round will retry it.
    fetchSession(stuckPath) should not be null
  }

  // ===========================================================================
  // 20. Path 1 (session cleanup): a transiently-failing session is cleaned on the NEXT round (self-heals)
  // ===========================================================================
  it should "clean a transiently-failing session on the next round (retried, not stuck)" in {
    // Round 1's removal fails and rolls back, leaving the row; once the transient condition
    // clears, a later round succeeds, so the row is retried rather than stuck.
    val filePath = uniquePath("transient-session")
    val stuckUploadId = insertStuckSession(filePath)

    // Round 1: removal fails -> transaction rolls back -> row survives, counted as an error.
    val round1 = job.runCleanupOnce(farFuture)
    round1 shouldEqual CleanupReport(0, 0, 0, 0, 1)
    fetchSession(filePath) should not be null

    // Clear the transient failure deterministically WITHOUT faking the file space: take away
    // what was in the way of the upload's file.
    unstick(stuckUploadId)

    // Round 2: the upload has no file left (success) -> row is deleted, no error.
    val round2 = job.runCleanupOnce(farFuture)
    round2 shouldEqual CleanupReport(1, 0, 0, 0, 0)
    fetchSession(filePath) shouldBe null
  }

  // ===========================================================================
  // 21. Path 1 (session cleanup): a failing item does not prevent a healthy item in the same round from cleaning
  // ===========================================================================
  it should "clean a healthy session in the same round where another item fails, keeping the failed row" in {
    // Verifies both halves in a single round: a healthy item is cleaned and the batch
    // continues, while the failing item's row is rolled back (survives) to retry next round.
    val healthyPath = uniquePath("healthy-alongside-failing")
    initSession(healthyPath) // removal succeeds -> row deleted
    val stuckPath = uniquePath("failing-alongside-healthy")
    insertStuckSession(stuckPath) // removal throws -> transaction rolls back

    val report = job.runCleanupOnce(farFuture)

    report shouldEqual CleanupReport(1, 0, 0, 0, 1)
    // Healthy item cleaned despite the sibling failure...
    fetchSession(healthyPath) shouldBe null
    // ...and the failing item's row is rolled back (survives), ready to retry next round.
    fetchSession(stuckPath) should not be null
  }

  // ===========================================================================
  // 22. TOCTOU guard: the time is read again right before the file is taken out; a now-fresh file is skipped
  // ===========================================================================
  it should "skip a file whose time, read again just before it is taken out, is fresh (TOCTOU guard)" in {
    val stagedPath = uniquePath("toctou-skip")
    stage(stagedPath)
    val now = farFuture
    val cutoff = now.minusHours(RetentionHours.toLong).toInstant

    // The first read looks expired (old), but the read taken once the dataset's row is held
    // sees a fresh time, as if a new upload was staged at the same path between the two
    // reads. The file must NOT be taken out, which is exactly the data-loss window the second
    // read closes.
    val calls = new AtomicInteger(0)
    val stagedAt: (VersionedFolders, Int, String) => Option[Instant] =
      (_, _, _) =>
        Some(
          if (calls.incrementAndGet() == 1) cutoff.minusSeconds(100) else cutoff.plusSeconds(100)
        )

    val report = job.runCleanupOnce(now, stagedAt)

    report shouldEqual NothingDone
    calls.get() shouldEqual 2 // both the initial read and the read under the row happened
    stagedPaths() should contain(stagedPath)
  }

  it should "skip a file that was taken back between the two reads, without error" in {
    val stagedPath = uniquePath("toctou-gone")
    stage(stagedPath)
    val now = farFuture
    val cutoff = now.minusHours(RetentionHours.toLong).toInstant

    // The second read finds nothing staged at the path: its user took the file back.
    val calls = new AtomicInteger(0)
    val stagedAt: (VersionedFolders, Int, String) => Option[Instant] =
      (_, _, _) => if (calls.incrementAndGet() == 1) Some(cutoff.minusSeconds(100)) else None

    val report = job.runCleanupOnce(now, stagedAt)

    report shouldEqual NothingDone
    calls.get() shouldEqual 2
  }

  // ===========================================================================
  // 23. TOCTOU guard: when the second read is still expired, the file is taken out (pass-through)
  // ===========================================================================
  it should "take the file out when its time, read again just before, is still expired" in {
    val stagedPath = uniquePath("toctou-reset")
    stage(stagedPath)
    val now = farFuture
    val cutoff = now.minusHours(RetentionHours.toLong).toInstant

    val report = job.runCleanupOnce(now, (_, _, _) => Some(cutoff.minusSeconds(100)))

    report shouldEqual CleanupReport(0, 1, 0, 0, 0)
    stagedPaths() should not contain stagedPath
  }

  it should "wait for a change that holds the dataset's row, and leave what the change staged" in {
    val stagedPath = uniquePath("staged-again")
    stage(stagedPath, content = "the upload before", written = longAgo)

    // A change of what is staged holds the dataset's row while it runs, as an upload that
    // finishes does.
    val held = new CountDownLatch(1)
    val release = new CountDownLatch(1)
    val change = Future {
      getDSLContext.transaction { configuration =>
        Versions.lock(DSL.using(configuration), cleanupDid)
        held.countDown()
        release.await(30, TimeUnit.SECONDS)
      }
    }
    held.await(30, TimeUnit.SECONDS) shouldBe true

    val round = Future(job.runCleanupOnce(OffsetDateTime.now()))
    // The round found the old file, and waits for the row before it takes the file out.
    Thread.sleep(500)
    round.isCompleted shouldBe false

    // The change stages a new file at the path, and ends.
    stage(stagedPath, content = "the upload that came")
    release.countDown()
    Await.result(change, 30.seconds)

    Await.result(round, 30.seconds) shouldEqual NothingDone
    stagedBytes(datasetFolders, cleanupDid, stagedPath).map(_.toSeq) shouldBe
      Some(bytes("the upload that came").toSeq)
  }

  // ===========================================================================
  // 24. Scheduled tick delegates to runCleanupOnce on each invocation
  // ===========================================================================
  "StagedFileCleanupJob scheduled tick" should "run a cleanup round on each invocation" in {
    val counter = new AtomicInteger(0)
    val countingJob = new StagedFileCleanupJob(RetentionHours, IntervalMinutes) {
      override def runCleanupOnce(
          now: OffsetDateTime,
          stagedAt: (VersionedFolders, Int, String) => Option[Instant]
      ): CleanupReport = {
        counter.incrementAndGet()
        CleanupReport(0, 0, 0, 0, 0)
      }
    }

    countingJob.runScheduledTick()
    countingJob.runScheduledTick()

    counter.get() shouldEqual 2
  }

  // ===========================================================================
  // 25. Scheduled tick swallows exceptions so the fixed-delay schedule is never cancelled
  // ===========================================================================
  it should "swallow exceptions from a cleanup round so the schedule keeps running" in {
    val throwingJob = new StagedFileCleanupJob(RetentionHours, IntervalMinutes) {
      override def runCleanupOnce(
          now: OffsetDateTime,
          stagedAt: (VersionedFolders, Int, String) => Option[Instant]
      ): CleanupReport = throw new RuntimeException("boom")
    }

    noException should be thrownBy throwingJob.runScheduledTick()
  }

  // ===========================================================================
  // 26. Constructor rejects non-positive configuration
  // ===========================================================================
  "StagedFileCleanupJob constructor" should "reject a non-positive retentionHours" in {
    assertThrows[IllegalArgumentException](new StagedFileCleanupJob(0, IntervalMinutes))
  }

  it should "reject a non-positive intervalMinutes" in {
    assertThrows[IllegalArgumentException](new StagedFileCleanupJob(RetentionHours, 0))
  }

  it should "reject a non-positive sessionCleanupBatchSize" in {
    assertThrows[IllegalArgumentException](
      new StagedFileCleanupJob(RetentionHours, IntervalMinutes, sessionCleanupBatchSize = 0)
    )
  }

  // ===========================================================================
  // 27. Path 3 (uploads): the file of an upload that no session names
  // ===========================================================================
  "The file of an upload that no session names" should "be removed once it was last written longer ago than the retention" in {
    // What an upload leaves when the service stops under it: a file, and no row.
    strayUpload(written = longAgo)

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual CleanupReport(0, 0, 1, 0, 0)
    unfinishedUploads(datasetFolders, cleanupDid) shouldBe empty
  }

  it should "be kept while it is younger than the retention: an upload in one request has no session" in {
    val beingWritten = strayUpload(written = Instant.now())

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual NothingDone
    unfinishedUploads(datasetFolders, cleanupDid) shouldEqual Seq(beingWritten)
  }

  it should "be removed just past retention and kept just inside it" in {
    val now = OffsetDateTime.now()
    val cutoff = now.minusHours(RetentionHours.toLong).toInstant
    val survivor = strayUpload(written = cutoff.plusSeconds(60)) // retention - epsilon
    strayUpload(written = cutoff.minusSeconds(60)) // retention + epsilon

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(0, 0, 1, 0, 0)
    unfinishedUploads(datasetFolders, cleanupDid) shouldEqual Seq(survivor)
  }

  "The file of an upload that a session names" should "be kept however long ago it was written" in {
    // An upload that goes on slowly: its session is within the retention, and its last part
    // was written longer ago than that.
    val filePath = uniquePath("slow-upload")
    val uploadId = initSession(filePath)
    val now = farFuture
    setSessionCreatedAt(uploadId, now.minusMinutes(5))

    val report = job.runCleanupOnce(now)

    report shouldEqual NothingDone
    fetchSession(filePath) should not be null
    unfinishedUploads(datasetFolders, cleanupDid) shouldEqual Seq(uploadId)
  }

  // ===========================================================================
  // 28. Path 4 (folders): what a deleted resource left
  // ===========================================================================
  "The folders of a deleted dataset" should "be removed, its versions with what was staged for it" in {
    val did = insertDataset(uniqueName("deleted-ds"))
    stageFor(datasetFolders, did, "data/a.bin", "published")
    publishDatasetVersion(getDSLContext, did, ownerUser.getUid)
    stageFor(datasetFolders, did, "waiting.bin", "staged")
    val upload = strayUpload(written = Instant.now(), id = did)

    // Its rows go, and its folders stay.
    deleteRows(did)
    datasetFolders.all should contain(did.intValue)

    // However young what it left is: nothing of it can be asked for any more.
    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual CleanupReport(0, 0, 0, 1, 0)
    datasetFolders.all should not contain did.intValue
    Files.exists(datasetFolders.folderOf(did, 1)) shouldBe false
    Files.exists(datasetFolders.manifestOf(did, 1)) shouldBe false
    Files.exists(stagedFile(datasetFolders, did, "waiting.bin")) shouldBe false
    Files.exists(uploadFile(datasetFolders, did, upload)) shouldBe false
    // Nothing of a dataset that is there went with it.
    pinIsUntouched()

    job.runCleanupOnce(OffsetDateTime.now()) shouldEqual NothingDone
  }

  "The folders of a dataset that is there" should "be kept, whatever is in them" in {
    val did = insertDataset(uniqueName("kept-ds"))
    stageFor(datasetFolders, did, "data/a.bin", "published")
    publishDatasetVersion(getDSLContext, did, ownerUser.getUid)
    stageFor(datasetFolders, did, "waiting.bin", "staged")

    val report = job.runCleanupOnce(OffsetDateTime.now())

    report shouldEqual NothingDone
    published(did, 1, "data/a.bin") shouldBe Some("published")
    stagedPaths(did) shouldEqual Seq("waiting.bin")
  }

  // ===========================================================================
  // 29. Models are cleaned as datasets are
  // ===========================================================================
  "The uploads and the staged files of a model" should "be cleaned as those of a dataset are" in {
    val now = farFuture

    // An expired session, with the file of its upload.
    val expiredSessionPath = uniquePath("model-expired-session")
    val expiredUploadId = initModelSession(expiredSessionPath)
    countModelPartRows(expiredUploadId) shouldEqual 1

    // A session that is fresh relative to the injected now, and the file staged at its path.
    val activePath = uniquePath("model-active-upload")
    stageFor(modelFolders, cleanupMid, activePath)
    val activeUploadId = initModelSession(activePath)
    setModelSessionCreatedAt(activeUploadId, now.minusMinutes(5))

    // An expired staged file, and the expired file of an upload that no session names.
    val expiredStagedPath = uniquePath("model-expired-staged")
    stageFor(modelFolders, cleanupMid, expiredStagedPath)
    val stray = strayUpload(written = Instant.now(), folders = modelFolders, id = cleanupMid)

    // A model that was deleted, and left its folders.
    val deletedMid = insertModel(uniqueName("deleted-model"))
    stageFor(modelFolders, deletedMid, "weights.bin")
    publishModelVersion(getDSLContext, deletedMid, ownerUser.getUid)
    deleteRows(deletedMid)

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(1, 1, 1, 1, 0)
    fetchModelSession(expiredSessionPath) shouldBe null
    countModelPartRows(expiredUploadId) shouldEqual 0
    fetchModelSession(activePath) should not be null
    stagedModelPaths() shouldEqual Seq(activePath)
    val uploadsLeft = unfinishedUploads(modelFolders, cleanupMid)
    uploadsLeft shouldEqual Seq(activeUploadId)
    uploadsLeft should not contain stray
    modelFolders.all should not contain deletedMid.intValue
    Files.exists(modelFolders.folderOf(deletedMid, 1)) shouldBe false
  }

  it should "not be protected by a dataset's session at a path of the same name" in {
    val now = farFuture
    val sharedPath = "shared/weights.bin"

    // An active session of the suite's dataset at the path, and a file staged there for each.
    stage(sharedPath)
    stageFor(modelFolders, cleanupMid, sharedPath)
    val activeUploadId = initSession(sharedPath)
    setSessionCreatedAt(activeUploadId, now.minusMinutes(5))

    val report = job.runCleanupOnce(now)

    report shouldEqual CleanupReport(0, 1, 0, 0, 0)
    stagedPaths() shouldEqual Seq(sharedPath)
    stagedModelPaths() shouldBe empty
  }

  it should "be counted with those of datasets in the round's report" in {
    stage(uniquePath("both-kinds-dataset"), written = longAgo)
    stageFor(modelFolders, cleanupMid, uniquePath("both-kinds-model"), written = longAgo)
    strayUpload(written = longAgo)
    strayUpload(written = longAgo, folders = modelFolders, id = cleanupMid)

    job.runCleanupOnce(OffsetDateTime.now()) shouldEqual CleanupReport(0, 2, 2, 0, 0)
  }

  // ===========================================================================
  // 30. The report of a round is the sum of what it did for each kind
  // ===========================================================================
  "CleanupReport" should "add up count by count" in {
    CleanupReport(1, 2, 3, 4, 5) + CleanupReport(10, 20, 30, 40, 50) shouldEqual
      CleanupReport(11, 22, 33, 44, 55)
    NothingDone + NothingDone shouldEqual NothingDone
  }
}
