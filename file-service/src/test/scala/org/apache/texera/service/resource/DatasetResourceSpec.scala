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

import ch.qos.logback.classic.{Level, Logger}
import jakarta.ws.rs._
import jakarta.ws.rs.core._
import org.apache.texera.amber.core.storage.{DatasetEntry, Datasets}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.AuthProvider.AUTH_PROVIDER
import org.apache.texera.dao.jooq.generated.tables.Dataset.DATASET
import org.apache.texera.dao.jooq.generated.tables.DatasetUploadSession.DATASET_UPLOAD_SESSION
import org.apache.texera.dao.jooq.generated.tables.DatasetUploadSessionPart.DATASET_UPLOAD_SESSION_PART
import org.apache.texera.dao.jooq.generated.tables.Resource.RESOURCE
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.{DatasetVersion, User}
import org.apache.texera.filespace.Uploads
import org.apache.texera.resource.Resources
import org.apache.texera.service.MockFileSpace
import org.apache.texera.service.`type`.{ExistingUploadFile, ExistingUploadFilesRequest, FileNode}
import org.apache.texera.service.util.CoverImageUtils
import org.apache.texera.service.util.S3StorageClient
import org.jooq.SQLDialect
import org.jooq.impl.DSL
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.tagobjects.Slow
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach, Tag}
import org.slf4j.LoggerFactory

import java.io.{ByteArrayInputStream, ByteArrayOutputStream, IOException, InputStream}
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.security.MessageDigest
import java.sql.Timestamp
import java.util.concurrent.{CountDownLatch, CyclicBarrier, TimeUnit}
import java.util.{Collections, Date, Locale, Optional}
import scala.concurrent.duration._
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.jdk.CollectionConverters._
import scala.util.Random

object StressMultipart extends Tag("org.apache.texera.stress.multipart")

class DatasetResourceSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockFileSpace
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  // ---------- Response entity helpers ----------
  private def entityAsScalaMap(resp: Response): Map[String, Any] = {
    resp.getEntity match {
      case m: scala.collection.Map[_, _] =>
        m.asInstanceOf[scala.collection.Map[String, Any]].toMap
      case m: java.util.Map[_, _] =>
        m.asScala.toMap.asInstanceOf[Map[String, Any]]
      case null => Map.empty
      case other =>
        fail(s"Unexpected response entity type: ${other.getClass}")
    }
  }

  private def mapListOfInts(x: Any): List[Int] =
    x match {
      case l: java.util.List[_]       => l.asScala.map(_.toString.toInt).toList
      case l: scala.collection.Seq[_] => l.map(_.toString.toInt).toList
      case other                      => fail(s"Expected list, got: ${other.getClass}")
    }

  private def mapListOfStrings(x: Any): List[String] =
    x match {
      case l: java.util.List[_]       => l.asScala.map(_.toString).toList
      case l: scala.collection.Seq[_] => l.map(_.toString).toList
      case other                      => fail(s"Expected list, got: ${other.getClass}")
    }

  private def listUploads(
      user: SessionUser = multipartOwnerSessionUser
  ): List[String] = {
    val resp = datasetResource.multipartUpload(
      "list",
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc("ignored"),
      Optional.empty(),
      Optional.empty(),
      Optional.empty(),
      user
    )
    resp.getStatus shouldEqual 200
    val m = entityAsScalaMap(resp)
    mapListOfStrings(m("filePaths"))
  }

  // ---------- logging (multipart tests can be noisy) ----------
  private var savedLevels: Map[String, Level] = Map.empty

  private def setLoggerLevel(loggerName: String, newLevel: Level): Level = {
    val logger = LoggerFactory.getLogger(loggerName).asInstanceOf[Logger]
    val prev = logger.getLevel
    logger.setLevel(newLevel)
    prev
  }

  // ---------- execution context (multipart race tests) ----------
  private implicit val ec: ExecutionContext = ExecutionContext.global

  // ---------------------------------------------------------------------------
  // Shared fixtures (DatasetResource basic tests)
  // ---------------------------------------------------------------------------
  private val ownerUser: User = {
    val user = new User
    user.setName("test_user")
    user.setEmail("test_user@test.com")
    user.setRole(UserRoleEnum.ADMIN)
    user
  }

  private val otherAdminUser: User = {
    val user = new User
    user.setName("test_user2")
    user.setEmail("test_user2@test.com")
    user.setRole(UserRoleEnum.ADMIN)
    user
  }

  // REGULAR user used specifically for multipart "no WRITE access" tests.
  private val multipartNoWriteUser: User = {
    val user = new User
    user.setName("multipart_user2")
    user.setEmail("multipart_user2@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  /** The suite's dataset, owned by `ownerUser`; made in `beforeAll`. */
  private var baseDataset: DatasetEntry = _

  // ---------------------------------------------------------------------------
  // Multipart fixtures
  // ---------------------------------------------------------------------------
  private val multipartRepoName: String =
    s"multipart-ds-${System.nanoTime()}-${Random.alphanumeric.take(6).mkString.toLowerCase}"

  /** The dataset of the multipart tests, owned by `ownerUser`; made in `beforeAll`. */
  private var multipartDataset: DatasetEntry = _

  // Test fixtures for cover image tests. Puts a file into the file space, and makes the
  // version of the suite's dataset that holds it.
  private val testCoverImagePath = "v1/test-cover.jpg"
  private val testImageBytes: Array[Byte] = Array.fill[Byte](1024)(0xff.toByte)

  private lazy val testDatasetVersion: DatasetVersion = {
    stageFile(datasetFolders, baseDataset.did, "test-cover.jpg", testImageBytes)
    publishDatasetVersion(getDSLContext, baseDataset.did, ownerUser.getUid, name = "v1")
  }

  /** The logical path of a file of a version of a dataset, as a client names one. */
  private def logicalPath(dataset: DatasetEntry, versionName: String, file: String): String =
    s"/dataset/${Datasets.ownerEmailOf(getDSLContext, dataset.did)}/${dataset.name}/$versionName/$file"

  /** What a response streams, read to its end. */
  private def bodyOf(resp: Response): Array[Byte] = {
    val out = new ByteArrayOutputStream()
    resp.getEntity.asInstanceOf[StreamingOutput].write(out)
    out.toByteArray
  }

  /** The link a presign route answered with. */
  private def linkIn(resp: Response): String = {
    resp.getStatus shouldEqual 200
    val link = entityAsScalaMap(resp)("presignedUrl").toString
    link should startWith(DownloadLink)
    link
  }

  private val DownloadLink = "/api/dataset/download?token="

  private def text(content: String): Array[Byte] = content.getBytes(StandardCharsets.UTF_8)

  private def hex(bytes: Array[Byte]): String = bytes.map(byte => f"${byte & 0xff}%02x").mkString

  /** The files under some nodes of a file tree, whatever folders they are in. */
  private def filesIn(nodes: List[FileNode]): List[FileNode] =
    nodes.flatMap(node => if (node.getNodeType == "file") List(node) else filesIn(node.getChildren))

  /** What is staged for the next version of a dataset, as its diff route says. */
  private def diffOf(
      dataset: DatasetEntry,
      user: SessionUser = sessionUser
  ): List[(String, String, Option[Long])] =
    datasetResource
      .getDatasetDiff(dataset.did, user)
      .map(diff => (diff.path, diff.diffType, diff.sizeBytes))

  /** What a download link leads to, as the route it names answers: all of it, or a range. */
  private def follow(link: String, range: String = null): Response =
    datasetResource.downloadFile(link.stripPrefix(DownloadLink), range)

  // ---------- fixtures / resource ----------

  /**
    * Makes a dataset as the service makes one, its resource row and its own row, and answers
    * with it as the service reads it. Its repository is named, and made by no one.
    */
  private def insertDataset(
      ownerUid: Integer,
      name: String,
      repositoryName: String,
      description: String = "",
      isPublic: Boolean = true,
      isDownloadable: Boolean = true
  ): DatasetEntry =
    storedDataset(
      ResourceFixtures.dataset(
        getDSLContext,
        ownerUid,
        name,
        description,
        isPublic,
        isDownloadable,
        repositoryName
      )
    )

  /** The dataset as the service reads it now, or null when there is none. */
  private def storedDataset(did: Integer): DatasetEntry =
    Datasets.find(getDSLContext, did).orNull

  /** Sets whether the suite's dataset is public and what its cover image is. */
  private def setBaseDataset(isPublic: Boolean, coverImage: String): Unit = {
    Resources.update(getDSLContext, baseDataset.did, isPublic = Some(isPublic))
    getDSLContext
      .update(DATASET)
      .set(DATASET.COVER_IMAGE, coverImage)
      .where(DATASET.DID.eq(baseDataset.did))
      .execute()
  }

  lazy val datasetResource = new DatasetResource()

  // ---------- session users ----------
  lazy val sessionUser = new SessionUser(ownerUser)
  lazy val sessionUser2 = new SessionUser(otherAdminUser)

  // Multipart callers
  lazy val multipartOwnerSessionUser = sessionUser
  lazy val multipartNoWriteSessionUser = new SessionUser(multipartNoWriteUser)

  // ---------------------------------------------------------------------------
  // Lifecycle
  // ---------------------------------------------------------------------------
  override protected def beforeAll(): Unit = {
    super.beforeAll()

    // init db
    initializeDBAndReplaceDSLContext()

    // insert users
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(ownerUser)
    userDao.insert(otherAdminUser)
    userDao.insert(multipartNoWriteUser)

    // insert datasets (owned by ownerUser)
    baseDataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "test-dataset",
      repositoryName = "test-dataset",
      description = "dataset for test"
    )
    multipartDataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "multipart-ds",
      repositoryName = multipartRepoName,
      description = "dataset for multipart upload tests"
    )

    savedLevels = Map(
      "org.apache.http.wire" -> setLoggerLevel("org.apache.http.wire", Level.WARN),
      "org.apache.http.headers" -> setLoggerLevel("org.apache.http.headers", Level.WARN)
    )
  }

  override protected def beforeEach(): Unit = {
    super.beforeEach()

    // Ensure max upload size setting does not leak between tests
    clearMaxUploadMiB()
  }

  override protected def afterAll(): Unit = {
    try closeConnectionPool()
    finally {
      try savedLevels.foreach { case (name, prev) => setLoggerLevel(name, prev) } finally super
        .afterAll()
    }
  }

  // ===========================================================================
  // DatasetResourceSpec (original basic tests)
  // ===========================================================================
  "createDataset" should "create dataset successfully if user does not have a dataset with the same name" in {
    val createDatasetRequest = DatasetResource.CreateDatasetRequest(
      datasetName = "new-dataset",
      datasetDescription = "description for new dataset",
      isDatasetPublic = false,
      isDatasetDownloadable = true
    )

    val createdDataset = datasetResource.createDataset(createDatasetRequest, sessionUser)
    createdDataset.dataset.name shouldEqual "new-dataset"
    createdDataset.dataset.description shouldEqual "description for new dataset"
    createdDataset.dataset.isPublic shouldBe false
    createdDataset.dataset.isDownloadable shouldBe true
  }

  it should "refuse to create dataset if user already has a dataset with the same name" in {
    val createDatasetRequest = DatasetResource.CreateDatasetRequest(
      datasetName = "test-dataset",
      datasetDescription = "description for new dataset",
      isDatasetPublic = false,
      isDatasetDownloadable = true
    )

    assertThrows[BadRequestException] {
      datasetResource.createDataset(createDatasetRequest, sessionUser)
    }
  }

  it should "create dataset successfully if another user has a dataset with the same name" in {
    val createDatasetRequest = DatasetResource.CreateDatasetRequest(
      datasetName = "test-dataset",
      datasetDescription = "description for new dataset",
      isDatasetPublic = false,
      isDatasetDownloadable = true
    )

    val createdDataset = datasetResource.createDataset(createDatasetRequest, sessionUser2)
    createdDataset.dataset.name shouldEqual "test-dataset"
    createdDataset.dataset.description shouldEqual "description for new dataset"
    createdDataset.dataset.isPublic shouldBe false
    createdDataset.dataset.isDownloadable shouldBe true
  }

  it should "return DashboardDataset with correct owner email, WRITE privilege, and isOwner=true" in {
    val createDatasetRequest = DatasetResource.CreateDatasetRequest(
      datasetName = "dashboard-dataset-test",
      datasetDescription = "test for DashboardDataset properties",
      isDatasetPublic = true,
      isDatasetDownloadable = false
    )

    val dashboardDataset = datasetResource.createDataset(createDatasetRequest, sessionUser)

    dashboardDataset.ownerEmail shouldEqual ownerUser.getEmail
    dashboardDataset.accessPrivilege shouldEqual PrivilegeEnum.WRITE
    dashboardDataset.isOwner shouldBe true
    dashboardDataset.size shouldEqual 0

    dashboardDataset.dataset.name shouldEqual "dashboard-dataset-test"
    dashboardDataset.dataset.description shouldEqual "test for DashboardDataset properties"
    dashboardDataset.dataset.isPublic shouldBe true
    dashboardDataset.dataset.isDownloadable shouldBe false
  }

  it should "persist contributors and return them in the response" in {
    val contributors = List(
      DatasetResource.Contributor(
        name = "test1",
        creator = true,
        affiliation = "Test Lab A",
        email = "contributor-a@test.com",
        comments = "collected the data"
      ),
      DatasetResource.Contributor(
        name = "test2",
        creator = false,
        affiliation = "Test Lab B",
        email = "contributor-b@test.com",
        comments = null
      )
    )
    val createDatasetRequest = DatasetResource.CreateDatasetRequest(
      datasetName = "contributor-ds",
      datasetDescription = "dataset with contributors",
      isDatasetPublic = false,
      isDatasetDownloadable = true,
      contributors = Some(contributors)
    )

    val createdDataset = datasetResource.createDataset(createDatasetRequest, sessionUser)

    createdDataset.contributors.map(
      _.copy(uid = None)
    ) should contain theSameElementsAs contributors
    DatasetResource
      .getContributorsByDid(getDSLContext, createdDataset.dataset.did)
      .map(_.copy(uid = None)) should contain theSameElementsAs contributors
  }

  it should "delete dataset successfully if user owns it" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "delete-ds",
      repositoryName = "delete-ds",
      description = "for delete test",
      isPublic = true,
      isDownloadable = true
    )
    // A version of it, and a file staged for the next.
    stageFile(datasetFolders, dataset.did, "kept.csv", "published".getBytes(StandardCharsets.UTF_8))
    val version = publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "waiting.csv", "staged".getBytes(StandardCharsets.UTF_8))
    Files.isRegularFile(
      datasetFolders.fileOf(dataset.did, version.getVno, "kept.csv")
    ) shouldBe true

    val response = datasetResource.deleteDataset(dataset.did, sessionUser)

    response.getStatus shouldEqual 200
    storedDataset(dataset.did) shouldBe null
    // Its folders went with it: the versions, and what was staged.
    datasetFolders.all should not contain dataset.did.intValue
    Files.exists(datasetFolders.folderOf(dataset.did, version.getVno)) shouldBe false
    Files.exists(stagedFile(datasetFolders, dataset.did, "waiting.csv")) shouldBe false
  }

  it should "refuse to delete dataset if not owned by user" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "user1-ds",
      repositoryName = "user1-ds",
      description = "for forbidden test",
      isPublic = true,
      isDownloadable = true
    )
    stageFile(datasetFolders, dataset.did, "kept.csv", "staged".getBytes(StandardCharsets.UTF_8))

    assertThrows[ForbiddenException] {
      datasetResource.deleteDataset(dataset.did, sessionUser2)
    }

    storedDataset(dataset.did) should not be null
    stagedBytes(datasetFolders, dataset.did, "kept.csv").map(new String(_)) shouldBe Some("staged")
  }

  it should "delete a dataset that has no file" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "delete-ds-no-file",
      repositoryName = "delete-ds-no-file",
      description = "for the delete of a dataset nothing was uploaded to",
      isPublic = true,
      isDownloadable = true
    )
    // Nothing was staged for it, so it has no folder in the file space.
    datasetFolders.all should not contain dataset.did.intValue

    datasetResource.deleteDataset(dataset.did, sessionUser).getStatus shouldEqual 200

    storedDataset(dataset.did) shouldBe null
  }

  it should "answer 404 for a dataset that is not there" in {
    val ex = intercept[NotFoundException] {
      datasetResource.deleteDataset(Integer.valueOf(Int.MaxValue), sessionUser)
    }
    assertStatus(ex, 404)
  }

  "getDataset" should "return the dashboard dataset with the size of its latest version" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "sized-ds",
      repositoryName = "sized-ds",
      description = "for the size of a dataset"
    )
    stageFile(datasetFolders, dataset.did, "a.csv", Array.fill[Byte](10)(1))
    stageFile(datasetFolders, dataset.did, "folder/b.csv", Array.fill[Byte](32)(2))
    publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)

    val first = datasetResource.getDataset(dataset.did, sessionUser)
    first.dataset.did shouldEqual dataset.did
    first.size shouldEqual 42L

    // A file staged for the next version is in no version yet.
    stageFile(datasetFolders, dataset.did, "c.csv", Array.fill[Byte](100)(3))
    datasetResource.getDataset(dataset.did, sessionUser).size shouldEqual 42L

    // The next version drops one file and takes the staged one.
    datasetResource.deleteDatasetFile(dataset.did, urlEnc("a.csv"), sessionUser)
    publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)
    datasetResource.getDataset(dataset.did, sessionUser).size shouldEqual 132L
  }

  it should "size a dataset that has no version as empty" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "unsized-ds",
      repositoryName = "unsized-ds",
      description = "for the size of a dataset that has no version"
    )
    stageFile(datasetFolders, dataset.did, "waiting.csv", Array.fill[Byte](10)(1))

    datasetResource.getDataset(dataset.did, sessionUser).size shouldEqual 0L
  }

  "updateDatasetContributors" should "replace the contributor list of the dataset" in {
    val initial = List(
      DatasetResource.Contributor(
        "test1",
        creator = true,
        "Test Lab A",
        "contributor-a@test.com",
        "initial"
      )
    )
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "contributor-update-ds",
        datasetDescription = "dataset for contributor update",
        isDatasetPublic = false,
        isDatasetDownloadable = true,
        contributors = Some(initial)
      ),
      sessionUser
    )
    val did = createdDataset.dataset.did

    val replacement = List(
      DatasetResource
        .Contributor("test2", creator = false, "Test Lab C", "contributor-c@test.com", "curation"),
      DatasetResource.Contributor(
        "test3",
        creator = true,
        "Test Lab D",
        "contributor-d@test.com",
        "analysis"
      )
    )
    val response = datasetResource.updateDatasetContributors(
      DatasetResource.DatasetContributorsModification(did, Some(replacement)),
      sessionUser
    )

    response.getStatus shouldEqual 200
    DatasetResource
      .getContributorsByDid(getDSLContext, did)
      .map(_.copy(uid = None)) should contain theSameElementsAs replacement
  }

  it should "clear all contributors when given an empty list" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "contributor-clear-ds",
        datasetDescription = "dataset for contributor clear test",
        isDatasetPublic = false,
        isDatasetDownloadable = true,
        contributors = Some(
          List(
            DatasetResource
              .Contributor("test1", creator = true, "Test Lab A", "contributor-a@test.com", null),
            DatasetResource
              .Contributor("test2", creator = false, "Test Lab B", "contributor-b@test.com", null)
          )
        )
      ),
      sessionUser
    )
    val did = createdDataset.dataset.did
    DatasetResource.getContributorsByDid(getDSLContext, did) should have size 2

    val response = datasetResource.updateDatasetContributors(
      DatasetResource.DatasetContributorsModification(did, Some(Nil)),
      sessionUser
    )

    response.getStatus shouldEqual 200
    DatasetResource.getContributorsByDid(getDSLContext, did) shouldBe empty
  }

  it should "reject a contributor without a name" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "contributor-noname-ds",
        datasetDescription = "dataset for contributor validation test",
        isDatasetPublic = false,
        isDatasetDownloadable = true
      ),
      sessionUser
    )
    val did = createdDataset.dataset.did

    assertThrows[BadRequestException] {
      datasetResource.updateDatasetContributors(
        DatasetResource.DatasetContributorsModification(
          did,
          Some(
            List(
              DatasetResource
                .Contributor(null, creator = false, "Test Lab A", "contributor-x@test.com", null)
            )
          )
        ),
        sessionUser
      )
    }
    DatasetResource.getContributorsByDid(getDSLContext, did) shouldBe empty
  }

  it should "reject contributor fields longer than 256 characters" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "contributor-toolong-ds",
        datasetDescription = "dataset for contributor length test",
        isDatasetPublic = false,
        isDatasetDownloadable = true
      ),
      sessionUser
    )

    assertThrows[BadRequestException] {
      datasetResource.updateDatasetContributors(
        DatasetResource.DatasetContributorsModification(
          createdDataset.dataset.did,
          Some(
            List(
              DatasetResource
                .Contributor(
                  "A" * 257,
                  creator = false,
                  "Test Lab A",
                  "contributor-x@test.com",
                  null
                )
            )
          )
        ),
        sessionUser
      )
    }
  }

  it should "refuse to update contributors without write access" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "contributor-forbidden-ds",
        datasetDescription = "dataset for contributor permission test",
        isDatasetPublic = true,
        isDatasetDownloadable = true
      ),
      sessionUser
    )
    val did = createdDataset.dataset.did

    assertThrows[ForbiddenException] {
      datasetResource.updateDatasetContributors(
        DatasetResource.DatasetContributorsModification(
          did,
          Some(
            List(
              DatasetResource
                .Contributor("test1", creator = false, "Test Lab E", "contributor-e@test.com", null)
            )
          )
        ),
        multipartNoWriteSessionUser
      )
    }

    DatasetResource.getContributorsByDid(getDSLContext, did) shouldBe empty
  }

  it should "remove contributors when their dataset is deleted" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "contributor-cascade-ds",
        datasetDescription = "dataset for contributor cascade test",
        isDatasetPublic = false,
        isDatasetDownloadable = true,
        contributors = Some(
          List(
            DatasetResource
              .Contributor("test1", creator = true, "Test Lab A", "contributor-f@test.com", null)
          )
        )
      ),
      sessionUser
    )
    val did = createdDataset.dataset.did
    DatasetResource.getContributorsByDid(getDSLContext, did) should have size 1

    datasetResource.deleteDataset(did, sessionUser).getStatus shouldEqual 200

    DatasetResource.getContributorsByDid(getDSLContext, did) shouldBe empty
  }

  "contributor-user linking" should "link a contributor to an existing user by email, case-insensitively" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "link-existing-ds",
        datasetDescription = "dataset for linking test",
        isDatasetPublic = false,
        isDatasetDownloadable = true,
        contributors = Some(
          List(
            DatasetResource
              .Contributor("test1", creator = true, "Test Lab A", " TEST_USER@test.com ", null)
          )
        )
      ),
      sessionUser
    )

    val contributors =
      DatasetResource.getContributorsByDid(getDSLContext, createdDataset.dataset.did)
    contributors.head.uid shouldEqual Some(ownerUser.getUid)
  }

  it should "create a placeholder user for an unknown email and reuse it on re-save" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "link-placeholder-ds",
        datasetDescription = "dataset for placeholder test",
        isDatasetPublic = false,
        isDatasetDownloadable = true,
        contributors = Some(
          List(
            DatasetResource
              .Contributor("test1", creator = false, "Test Lab B", "Ghost@Nowhere.com", null)
          )
        )
      ),
      sessionUser
    )
    val did = createdDataset.dataset.did

    val userDao = new UserDao(getDSLContext.configuration())
    val placeholder = userDao.fetchOneByEmail("ghost@nowhere.com")
    placeholder should not be null
    placeholder.getIsPlaceholder shouldBe true
    placeholder.getRole shouldEqual UserRoleEnum.INACTIVE
    // credentials live in auth_provider now, and a placeholder has none at all
    getDSLContext.fetchCount(
      AUTH_PROVIDER,
      AUTH_PROVIDER.UID.eq(placeholder.getUid)
    ) shouldBe 0

    val firstUid = DatasetResource.getContributorsByDid(getDSLContext, did).head.uid

    datasetResource.updateDatasetContributors(
      DatasetResource.DatasetContributorsModification(
        did,
        Some(
          List(
            DatasetResource
              .Contributor("test1", creator = false, "Test Lab B", "ghost@nowhere.com", "updated")
          )
        )
      ),
      sessionUser
    )

    DatasetResource.getContributorsByDid(getDSLContext, did).head.uid shouldEqual firstUid
    userDao.fetchByEmail("ghost@nowhere.com").size() shouldEqual 1
  }

  it should "leave the contributor unlinked when no email is given" in {
    val createdDataset = datasetResource.createDataset(
      DatasetResource.CreateDatasetRequest(
        datasetName = "link-noemail-ds",
        datasetDescription = "dataset for unlinked test",
        isDatasetPublic = false,
        isDatasetDownloadable = true,
        contributors = Some(
          List(DatasetResource.Contributor("test1", creator = false, "Test Lab C", null, null))
        )
      ),
      sessionUser
    )

    DatasetResource
      .getContributorsByDid(getDSLContext, createdDataset.dataset.did)
      .head
      .uid shouldEqual None
  }

  it should "reject an invalid contributor email" in {
    assertThrows[BadRequestException] {
      datasetResource.createDataset(
        DatasetResource.CreateDatasetRequest(
          datasetName = "link-bademail-ds",
          datasetDescription = "dataset for invalid email test",
          isDatasetPublic = false,
          isDatasetDownloadable = true,
          contributors = Some(
            List(
              DatasetResource
                .Contributor("test1", creator = false, "Test Lab D", "not-an-email", null)
            )
          )
        ),
        sessionUser
      )
    }
  }

  it should "reject an invalid contributor before creating a dataset row" in {
    // The id the next dataset would get (a dataset's id is its resource row's): a contributor
    // is checked before the row is made, so the id is not taken.
    val didSequence =
      getDSLContext.fetchValue("select pg_get_serial_sequence('texera_db.resource', 'rid')")
    def nextDid(): Int =
      getDSLContext
        .fetchValue(s"select last_value + case when is_called then 1 else 0 end from $didSequence")
        .toString
        .toInt
    val didBefore = nextDid()

    assertThrows[BadRequestException] {
      datasetResource.createDataset(
        DatasetResource.CreateDatasetRequest(
          datasetName = "orphan-repo-ds",
          datasetDescription = "",
          isDatasetPublic = false,
          isDatasetDownloadable = true,
          contributors = Some(List(DatasetResource.Contributor("Ada", email = "not-an-email")))
        ),
        sessionUser
      )
    }

    nextDid() shouldBe didBefore
    datasetFolders.all should not contain didBefore
  }

  it should "reject two contributors sharing the same email, case-insensitively" in {
    assertThrows[BadRequestException] {
      datasetResource.createDataset(
        DatasetResource.CreateDatasetRequest(
          datasetName = "link-dupemail-ds",
          datasetDescription = "dataset for duplicate email test",
          isDatasetPublic = false,
          isDatasetDownloadable = true,
          contributors = Some(
            List(
              DatasetResource
                .Contributor("test1", creator = false, "Test Lab E", "shared@test.com", null),
              DatasetResource
                .Contributor("test2", creator = false, "Test Lab E", " Shared@Test.com ", null)
            )
          )
        ),
        sessionUser
      )
    }
  }

  "findExistingUploadFiles" should "match committed and staged files by path and size" in {
    val repoName = s"existing-upload-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "existing upload checks",
      isPublic = true,
      isDownloadable = true
    )

    val committed = "committed".getBytes(StandardCharsets.UTF_8)
    stageFile(datasetFolders, dataset.did, "committed.csv", committed)
    publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)

    val staged = "staged".getBytes(StandardCharsets.UTF_8)
    stageFile(datasetFolders, dataset.did, "staged.csv", staged)

    val resp = datasetResource.findExistingUploadFiles(
      dataset.did,
      ExistingUploadFilesRequest(
        List(
          ExistingUploadFile("committed.csv", committed.length),
          ExistingUploadFile("staged.csv", staged.length),
          ExistingUploadFile("wrong-size.csv", staged.length + 1),
          ExistingUploadFile("missing.csv", 1L)
        )
      ),
      sessionUser
    )

    resp.getStatus shouldEqual 200
    mapListOfStrings(entityAsScalaMap(resp)("filePaths")) should contain theSameElementsAs List(
      "committed.csv",
      "staged.csv"
    )
  }

  it should "return the original request path when matching a normalized path" in {
    val repoName = s"existing-upload-normalized-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "existing upload normalized path checks",
      isPublic = true,
      isDownloadable = true
    )

    val committed = "committed".getBytes(StandardCharsets.UTF_8)
    stageFile(datasetFolders, dataset.did, "committed.csv", committed)
    publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)

    val requestPath = "folder/../committed.csv"
    val resp = datasetResource.findExistingUploadFiles(
      dataset.did,
      ExistingUploadFilesRequest(
        List(ExistingUploadFile(requestPath, committed.length))
      ),
      sessionUser
    )

    resp.getStatus shouldEqual 200
    mapListOfStrings(entityAsScalaMap(resp)("filePaths")) shouldEqual List(requestPath)
  }

  it should "treat a missing files list as empty" in {
    val repoName = s"existing-upload-empty-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "existing upload empty request check",
      isPublic = true,
      isDownloadable = true
    )

    val resp = datasetResource.findExistingUploadFiles(
      dataset.did,
      ExistingUploadFilesRequest(null),
      sessionUser
    )

    resp.getStatus shouldEqual 200
    mapListOfStrings(entityAsScalaMap(resp)("filePaths")) shouldBe empty
  }

  it should "reject negative file sizes" in {
    val ex = intercept[BadRequestException] {
      datasetResource.findExistingUploadFiles(
        baseDataset.did,
        ExistingUploadFilesRequest(
          List(ExistingUploadFile("bad-size.csv", -1L))
        ),
        sessionUser
      )
    }

    ex.getMessage should include("sizeBytes")
  }

  it should "reject users without write access" in {
    val ex = intercept[ForbiddenException] {
      datasetResource.findExistingUploadFiles(
        multipartDataset.did,
        ExistingUploadFilesRequest(
          List(ExistingUploadFile("private.csv", 1L))
        ),
        multipartNoWriteSessionUser
      )
    }

    assertStatus(ex, 403)
  }

  it should "match nothing for a dataset that has no file" in {
    val repoName = s"existing-upload-no-file-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "existing upload check of a dataset nothing was uploaded to"
    )

    val resp = datasetResource.findExistingUploadFiles(
      dataset.did,
      ExistingUploadFilesRequest(List(ExistingUploadFile("missing.csv", 1L))),
      sessionUser
    )

    resp.getStatus shouldEqual 200
    mapListOfStrings(entityAsScalaMap(resp)("filePaths")) shouldBe empty
  }

  it should "not count a staged removal as a match, nor take the published file back" in {
    val repoName = s"existing-upload-removed-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "existing upload check beside a staged removal"
    )
    val committed = "committed".getBytes(StandardCharsets.UTF_8)
    stageFile(datasetFolders, dataset.did, "committed.csv", committed)
    publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)
    datasetResource.deleteDatasetFile(dataset.did, urlEnc("committed.csv"), sessionUser)

    val resp = datasetResource.findExistingUploadFiles(
      dataset.did,
      ExistingUploadFilesRequest(List(ExistingUploadFile("committed.csv", committed.length))),
      sessionUser
    )

    // The latest version still holds the file, which is what a match says.
    mapListOfStrings(entityAsScalaMap(resp)("filePaths")) shouldEqual List("committed.csv")
  }

  it should "answer 404 when the files of the latest version are not in the file space" in {
    val repoName = s"existing-upload-missing-files-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "existing upload check of a version that has no folder",
      isPublic = true,
      isDownloadable = true
    )

    // A row that names a version nothing published: its folder is not there.
    ResourceFixtures.datasetVersion(
      getDSLContext,
      dataset.did,
      ownerUser.getUid,
      name = "v1",
      versionHash = "missing-version"
    )

    val ex = intercept[NotFoundException] {
      datasetResource.findExistingUploadFiles(
        dataset.did,
        ExistingUploadFilesRequest(
          List(ExistingUploadFile("missing.csv", 1L))
        ),
        sessionUser
      )
    }

    assertStatus(ex, 404)
  }

  "uploadOneFileToDataset" should "stream a small file and stage it for the next version" in {
    val payload = tinyBytes(0x5a, 2048)
    val resp = datasetResource.uploadOneFileToDataset(
      baseDataset.did,
      urlEnc("upload-one-shot/sample.bin"),
      "upload via single-file endpoint",
      new ByteArrayInputStream(payload),
      mkHeaders(payload.length.toLong),
      sessionUser
    )
    resp.getStatus shouldEqual 200
    stagedBytes(datasetFolders, baseDataset.did, "upload-one-shot/sample.bin")
      .map(_.toSeq) shouldBe Some(payload.toSeq)
    // The upload it was written into is no upload any more.
    new Uploads(datasetFolders).list(baseDataset.did) shouldBe empty
  }

  it should "stage an empty file" in {
    val resp = datasetResource.uploadOneFileToDataset(
      baseDataset.did,
      urlEnc("upload-one-shot/empty.bin"),
      "an empty file",
      new ByteArrayInputStream(Array.emptyByteArray),
      mkHeaders(0L),
      sessionUser
    )
    resp.getStatus shouldEqual 200
    stagedBytes(datasetFolders, baseDataset.did, "upload-one-shot/empty.bin")
      .map(_.length) shouldBe Some(0)
  }

  it should "refuse a path that names no file in a folder, and stage nothing" in {
    Seq("../escape.bin", "/absolute.bin", "folder/", s"a/${0.toChar}b.bin", "x" * 256).foreach {
      path =>
        withClue(s"'$path': ") {
          val ex = intercept[BadRequestException] {
            datasetResource.uploadOneFileToDataset(
              baseDataset.did,
              urlEnc(path),
              "a bad path",
              new ByteArrayInputStream(tinyBytes(0x01)),
              mkHeaders(1L),
              sessionUser
            )
          }
          assertStatus(ex, 400)
        }
    }
    new Uploads(datasetFolders).list(baseDataset.did) shouldBe empty
  }

  it should "refuse a file where a folder is staged, with a conflict" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "upload-one-shot-conflict",
      repositoryName = "upload-one-shot-conflict"
    )
    stageFile(datasetFolders, dataset.did, "folder/inner.bin", tinyBytes(0x01))

    val ex = intercept[WebApplicationException] {
      datasetResource.uploadOneFileToDataset(
        dataset.did,
        urlEnc("folder"),
        "a file where a folder is",
        new ByteArrayInputStream(tinyBytes(0x02)),
        mkHeaders(1L),
        sessionUser
      )
    }
    assertStatus(ex, 409)
    stagedBytes(datasetFolders, dataset.did, "folder/inner.bin").map(_.toSeq) shouldBe
      Some(tinyBytes(0x01).toSeq)
    new Uploads(datasetFolders).list(dataset.did) shouldBe empty
  }

  it should "abort and wrap a mid-stream failure in a WebApplicationException" in {
    val payload = tinyBytes(0x33, 4096)
    val ex = intercept[WebApplicationException] {
      datasetResource.uploadOneFileToDataset(
        baseDataset.did,
        urlEnc("upload-one-shot/flaky.bin"),
        "should fail mid-stream",
        flakyStream(payload, failAfterBytes = 16),
        mkHeaders(payload.length.toLong),
        sessionUser
      )
    }
    assertStatus(ex, 500)
    ex.getMessage should include("Failed to upload file to dataset")
    // Nothing of it is staged, and what was written of it is gone.
    stagedBytes(datasetFolders, baseDataset.did, "upload-one-shot/flaky.bin") shouldBe None
    new Uploads(datasetFolders).list(baseDataset.did) shouldBe empty
  }

  it should "rethrow WebApplicationExceptions unchanged when the user has no write access" in {
    val ex = intercept[ForbiddenException] {
      datasetResource.uploadOneFileToDataset(
        multipartDataset.did,
        urlEnc("upload-one-shot/forbidden.bin"),
        "no write access",
        new ByteArrayInputStream(tinyBytes(0x01)),
        mkHeaders(1L),
        multipartNoWriteSessionUser
      )
    }
    assertStatus(ex, 403)
  }

  /** The entries of a ZIP, by name, each with its bytes. */
  private def unzipped(zip: Array[Byte]): Map[String, Seq[Byte]] = {
    val in = new java.util.zip.ZipInputStream(new ByteArrayInputStream(zip))
    try Iterator
      .continually(in.getNextEntry)
      .takeWhile(_ != null)
      .map(entry => entry.getName -> in.readAllBytes().toSeq)
      .toMap
    finally in.close()
  }

  "getDatasetVersionZip" should "zip all files of a dataset version" in {
    val version = testDatasetVersion
    val resp =
      datasetResource.getDatasetVersionZip(baseDataset.did, version.getDvid, null, sessionUser)
    resp.getStatus shouldEqual 200
    unzipped(bodyOf(resp)).get("test-cover.jpg") shouldBe Some(testImageBytes.toSeq)
  }

  it should "hold each file of the version at its path, and none of another version" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "zipped-ds",
      repositoryName = "zipped-ds"
    )
    stageFile(datasetFolders, dataset.did, "a.csv", "a".getBytes(StandardCharsets.UTF_8))
    stageFile(datasetFolders, dataset.did, "folder/b c.csv", "bc".getBytes(StandardCharsets.UTF_8))
    val first = publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)
    datasetResource.deleteDatasetFile(dataset.did, urlEnc("a.csv"), sessionUser)
    stageFile(datasetFolders, dataset.did, "d.csv", "d".getBytes(StandardCharsets.UTF_8))
    val second = publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid)

    def zipOf(dvid: Integer): Map[String, String] =
      unzipped(
        bodyOf(datasetResource.getDatasetVersionZip(dataset.did, dvid, null, sessionUser))
      ).view.mapValues(bytes => new String(bytes.toArray, StandardCharsets.UTF_8)).toMap

    zipOf(first.getDvid) shouldBe Map("a.csv" -> "a", "folder/b c.csv" -> "bc")
    zipOf(second.getDvid) shouldBe Map("folder/b c.csv" -> "bc", "d.csv" -> "d")
    // The latest is the one its versions were numbered up to.
    val latest = datasetResource.getDatasetVersionZip(dataset.did, null, true, sessionUser)
    unzipped(bodyOf(latest)).keySet shouldBe Set("folder/b c.csv", "d.csv")
    latest.getHeaderString("Content-Disposition") shouldBe
      s"""attachment; filename="zipped-ds-${second.getName}.zip""""
  }

  "getPresignedUrl" should "answer with a link that downloads the file" in {
    testDatasetVersion
    val resp = datasetResource.getPresignedUrl(
      urlEnc(logicalPath(baseDataset, "v1", "test-cover.jpg")),
      sessionUser
    )

    val downloaded = follow(linkIn(resp))
    downloaded.getStatus shouldEqual 200
    bodyOf(downloaded).toSeq shouldBe testImageBytes.toSeq
  }

  it should "answer 404 for a file the version does not have" in {
    testDatasetVersion
    val ex = intercept[NotFoundException] {
      datasetResource.getPresignedUrl(
        urlEnc(logicalPath(baseDataset, "v1", "does-not-exist.bin")),
        sessionUser
      )
    }
    assertStatus(ex, 404)
  }

  it should "answer 404 for a version the dataset does not have" in {
    testDatasetVersion
    val ex = intercept[NotFoundException] {
      datasetResource.getPresignedUrl(
        urlEnc(logicalPath(baseDataset, "v999", "test-cover.jpg")),
        sessionUser
      )
    }
    assertStatus(ex, 404)
  }

  it should "refuse a request that names no file" in {
    Seq(null, "").foreach { path =>
      assertStatus(
        intercept[BadRequestException](datasetResource.getPresignedUrl(path, sessionUser)),
        400
      )
    }
  }

  "listDatasets" should "include a dataset that has no version, with no size" in {
    val repoName = s"list-ok-${System.nanoTime()}"
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "list endpoint - a dataset nothing was uploaded to",
      isPublic = true,
      isDownloadable = true
    )

    val result = datasetResource.listDatasets(sessionUser)

    result.find(_.dataset.did == dataset.did).map(_.size) shouldBe Some(0L)
  }

  it should "list each dataset with the size of its latest version, its own or not" in {
    val repoName = s"list-sized-${System.nanoTime()}"
    // Someone else's public dataset, so the caller reaches it only through the public pass.
    val public = insertDataset(
      ownerUid = otherAdminUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "list endpoint - someone else's public dataset",
      isPublic = true,
      isDownloadable = true
    )
    stageFile(datasetFolders, public.did, "a.csv", Array.fill[Byte](7)(1))
    publishDatasetVersion(getDSLContext, public.did, otherAdminUser.getUid)
    // The caller's own, with two versions: the second is the one that counts.
    val own = insertDataset(
      ownerUid = ownerUser.getUid,
      name = s"$repoName-own",
      repositoryName = s"$repoName-own",
      description = "list endpoint - the caller's own dataset",
      isPublic = false
    )
    stageFile(datasetFolders, own.did, "a.csv", Array.fill[Byte](5)(1))
    publishDatasetVersion(getDSLContext, own.did, ownerUser.getUid)
    stageFile(datasetFolders, own.did, "b.csv", Array.fill[Byte](20)(2))
    publishDatasetVersion(getDSLContext, own.did, ownerUser.getUid)

    val result = datasetResource.listDatasets(sessionUser)

    result.find(_.dataset.did == public.did).map(_.size) shouldBe Some(7L)
    result.find(_.dataset.did == own.did).map(_.size) shouldBe Some(25L)
  }

  it should "deduplicate a dataset accessible via both explicit access and public visibility" in {
    val repoName = s"list-dedup-${System.nanoTime()}"
    // Someone else's public dataset that is also shared with the caller: the caller reaches it
    // both as shared with them and as public, and it is listed once, as shared.
    val dataset = insertDataset(
      ownerUid = otherAdminUser.getUid,
      name = repoName,
      repositoryName = repoName,
      description = "list endpoint - dedup",
      isPublic = true,
      isDownloadable = true
    )
    grantAccess(dataset.did, sessionUser.getUid, PrivilegeEnum.READ)
    // The caller's own public dataset is theirs and public at once.
    val own = insertDataset(
      ownerUid = ownerUser.getUid,
      name = s"$repoName-own",
      repositoryName = s"$repoName-own",
      description = "list endpoint - dedup",
      isPublic = true,
      isDownloadable = true
    )

    val result = datasetResource.listDatasets(sessionUser)

    val listed = result.filter(_.dataset.did == dataset.did)
    listed should have size 1
    listed.head.accessPrivilege shouldEqual PrivilegeEnum.READ
    listed.head.isOwner shouldBe false
    val ownListed = result.filter(_.dataset.did == own.did)
    ownListed should have size 1
    ownListed.head.accessPrivilege shouldEqual PrivilegeEnum.WRITE
    ownListed.head.isOwner shouldBe true
  }

  "updateDatasetName" should "rename dataset successfully if user has write access" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-before",
      repositoryName = "rename-before-repo",
      description = "for rename happy path",
      isPublic = true,
      isDownloadable = true
    )

    val response = datasetResource.updateDatasetName(
      DatasetResource.DatasetNameModification(dataset.did, "rename-after"),
      sessionUser
    )

    response.getStatus shouldEqual 200
    storedDataset(dataset.did).name shouldEqual "rename-after"
  }

  it should "refuse to rename dataset if user lacks write access" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-forbidden",
      repositoryName = "rename-forbidden-repo",
      description = "for rename forbidden test",
      isPublic = true,
      isDownloadable = true
    )

    assertThrows[ForbiddenException] {
      datasetResource.updateDatasetName(
        DatasetResource.DatasetNameModification(dataset.did, "hijacked"),
        sessionUser2
      )
    }

    storedDataset(dataset.did).name shouldEqual "rename-forbidden"
  }

  it should "throw NotFoundException when renaming a non-existent dataset" in {
    val nonExistentDid: Integer = Int.box(Int.MaxValue)

    assertThrows[NotFoundException] {
      datasetResource.updateDatasetName(
        DatasetResource.DatasetNameModification(nonExistentDid, "ghost"),
        sessionUser
      )
    }
  }

  it should "leave repository_name unchanged after rename" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-keeps-repo",
      repositoryName = "rename-keeps-repo-stable",
      description = "for repo-name invariance test",
      isPublic = true,
      isDownloadable = true
    )

    datasetResource.updateDatasetName(
      DatasetResource.DatasetNameModification(dataset.did, "rename-keeps-repo-renamed"),
      sessionUser
    )

    val reloaded = storedDataset(dataset.did)
    reloaded.name shouldEqual "rename-keeps-repo-renamed"
    reloaded.repositoryName shouldEqual "rename-keeps-repo-stable"
  }

  it should "refuse to rename dataset to an invalid name" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-invalid-src",
      repositoryName = "rename-invalid-src-repo",
      description = "for rename invalid-name test",
      isPublic = true,
      isDownloadable = true
    )

    Seq("", "a/b", "has space", "名前", "dot.dot", "a" * 129, null) foreach { invalidName =>
      withClue(s"renaming to '$invalidName': ") {
        assertThrows[BadRequestException] {
          datasetResource.updateDatasetName(
            DatasetResource.DatasetNameModification(dataset.did, invalidName),
            sessionUser
          )
        }
      }
    }

    storedDataset(dataset.did).name shouldEqual "rename-invalid-src"
  }

  it should "refuse to rename dataset to a name already used by another dataset of the same owner" in {
    val existing = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-dup-existing",
      repositoryName = "rename-dup-existing-repo",
      description = "existing dataset for duplicate rename test",
      isPublic = true,
      isDownloadable = true
    )

    val renamed = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-dup-source",
      repositoryName = "rename-dup-source-repo",
      description = "dataset being renamed in duplicate rename test",
      isPublic = true,
      isDownloadable = true
    )

    assertThrows[BadRequestException] {
      datasetResource.updateDatasetName(
        DatasetResource.DatasetNameModification(renamed.did, "rename-dup-existing"),
        sessionUser
      )
    }

    storedDataset(renamed.did).name shouldEqual "rename-dup-source"
  }

  it should "allow renaming a dataset to its own current name" in {
    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-self-noop",
      repositoryName = "rename-self-noop-repo",
      description = "for rename-to-self test",
      isPublic = true,
      isDownloadable = true
    )

    val response = datasetResource.updateDatasetName(
      DatasetResource.DatasetNameModification(dataset.did, "rename-self-noop"),
      sessionUser
    )

    response.getStatus shouldEqual 200
    storedDataset(dataset.did).name shouldEqual "rename-self-noop"
  }

  it should "allow renaming to a name used by a dataset of a different owner" in {
    val otherOwners = insertDataset(
      ownerUid = otherAdminUser.getUid,
      name = "rename-cross-owner",
      repositoryName = "rename-cross-owner-repo",
      description = "other owner's dataset for cross-owner rename test",
      isPublic = true,
      isDownloadable = true
    )

    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "rename-cross-source",
      repositoryName = "rename-cross-source-repo",
      description = "dataset being renamed in cross-owner rename test",
      isPublic = true,
      isDownloadable = true
    )

    val response = datasetResource.updateDatasetName(
      DatasetResource.DatasetNameModification(dataset.did, "rename-cross-owner"),
      sessionUser
    )

    response.getStatus shouldEqual 200
    storedDataset(dataset.did).name shouldEqual "rename-cross-owner"
  }

  "the resource table" should "enforce uniqueness of a dataset's (owner_uid, name) at the database level" in {
    insertDataset(
      ownerUid = ownerUser.getUid,
      name = "db-unique-ds",
      repositoryName = "db-unique-ds-repo",
      description = "first dataset for unique constraint test",
      isPublic = true,
      isDownloadable = true
    )

    val refused = intercept[org.jooq.exception.DataAccessException] {
      insertDataset(
        ownerUid = ownerUser.getUid,
        name = "db-unique-ds",
        repositoryName = "db-unique-ds-repo-2",
        description = "duplicate dataset for unique constraint test",
        isPublic = true,
        isDownloadable = true
      )
    }
    refused.sqlState() shouldEqual "23505"
    // The refused insert left no second dataset behind.
    getDSLContext.fetchCount(
      RESOURCE,
      RESOURCE.KIND.eq(ResourceKindEnum.DATASET).and(RESOURCE.NAME.eq("db-unique-ds"))
    ) shouldEqual 1
  }

  it should "let another owner, and a resource of another kind, have the same name" in {
    insertDataset(
      ownerUid = ownerUser.getUid,
      name = "db-shared-name",
      repositoryName = "db-shared-name-repo"
    )

    // The name is unique among one owner's datasets: the paths of a dataset's files name its
    // owner and it, and nothing else.
    insertDataset(
      ownerUid = otherAdminUser.getUid,
      name = "db-shared-name",
      repositoryName = "db-shared-name-repo-2"
    ).name shouldEqual "db-shared-name"
    ResourceFixtures.workflow(getDSLContext, ownerUser.getUid, "db-shared-name") should not be null
  }

  "failOnDuplicateDatasetName" should "translate a unique-constraint violation into BadRequestException" in {
    val existing = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "race-existing",
      repositoryName = "race-existing-repo",
      description = "existing dataset for constraint-translation test",
      isPublic = true,
      isDownloadable = true
    )

    val victim = insertDataset(
      ownerUid = ownerUser.getUid,
      name = "race-victim",
      repositoryName = "race-victim-repo",
      description = "dataset whose rename loses the race",
      isPublic = true,
      isDownloadable = true
    )

    // Simulate the write that loses the race: the constraint fires because the
    // duplicate already exists, and the helper must map it to a 400.
    assertThrows[BadRequestException] {
      datasetResource.failOnDuplicateDatasetName {
        Resources.update(getDSLContext, victim.did, name = Some("race-existing"))
      }
    }

    storedDataset(victim.did).name shouldEqual "race-victim"
  }

  it should "rethrow DataAccessExceptions that are not unique violations" in {
    assertThrows[org.jooq.exception.DataAccessException] {
      datasetResource.failOnDuplicateDatasetName {
        throw new org.jooq.exception.DataAccessException(
          "lock timeout",
          new java.sql.SQLException("lock timeout", "55P03")
        )
      }
    }
  }

  it should "rethrow DataAccessExceptions whose cause carries no SQL state" in {
    assertThrows[org.jooq.exception.DataAccessException] {
      datasetResource.failOnDuplicateDatasetName {
        throw new org.jooq.exception.DataAccessException(
          "no sql state",
          new java.sql.SQLException("constructed without a SQL state")
        )
      }
    }
  }

  it should "let exceptions other than DataAccessException propagate unchanged" in {
    assertThrows[IllegalStateException] {
      datasetResource.failOnDuplicateDatasetName {
        throw new IllegalStateException("unrelated failure")
      }
    }
  }

  it should "return the result of the operation when no exception is thrown" in {
    datasetResource.failOnDuplicateDatasetName(42) shouldEqual 42
  }

  // ===========================================================================
  // Publicity / downloadable toggles, description, and the public version list
  // ===========================================================================

  /** Inserts a dataset owned by `ownerUid`, private and not downloadable unless said otherwise. */
  private def seedDataset(
      name: String,
      ownerUid: Integer,
      isPublic: Boolean = false,
      isDownloadable: Boolean = false,
      description: String = "seeded for the toggle tests"
  ): DatasetEntry =
    insertDataset(
      ownerUid = ownerUid,
      name = name,
      repositoryName = s"$name-repo",
      description = description,
      isPublic = isPublic,
      isDownloadable = isDownloadable
    )

  /** Shares the dataset with `uid`: a row of its access list, which its owner never has. */
  private def grantAccess(did: Integer, uid: Integer, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, did, uid, privilege)

  private def seedUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    new UserDao(getDSLContext.configuration()).insert(user)
    user
  }

  /**
    * Creation times are set explicitly because the version list is ordered by them and
    * the column default would stamp every row inserted in one test with the same value.
    */
  private def seedVersion(did: Integer, name: String, creationTime: Timestamp): DatasetVersion = {
    ResourceFixtures.datasetVersion(
      getDSLContext,
      did,
      storedDataset(did).ownerUid,
      name = name,
      versionHash = s"hash-$did-$name",
      creationTime = creationTime
    )
  }

  "toggleDatasetPublicity" should "flip the flag on each call for the owner" in {
    val dataset = seedDataset("toggle-publicity", ownerUser.getUid, isPublic = false)

    datasetResource.toggleDatasetPublicity(dataset.did, sessionUser).getStatus shouldEqual 200
    storedDataset(dataset.did).isPublic shouldBe true

    // It is a toggle rather than a setter, so the second call flips it back.
    datasetResource.toggleDatasetPublicity(dataset.did, sessionUser).getStatus shouldEqual 200
    storedDataset(dataset.did).isPublic shouldBe false
  }

  it should "accept a non-owner holding WRITE access" in {
    val dataset = seedDataset("toggle-publicity-shared", ownerUser.getUid, isPublic = false)
    grantAccess(dataset.did, otherAdminUser.getUid, PrivilegeEnum.WRITE)

    datasetResource.toggleDatasetPublicity(dataset.did, sessionUser2).getStatus shouldEqual 200
    storedDataset(dataset.did).isPublic shouldBe true
  }

  it should "refuse a user holding only READ access" in {
    val dataset = seedDataset("toggle-publicity-forbidden", ownerUser.getUid, isPublic = false)
    val reader = seedUser("publicity_reader")
    grantAccess(dataset.did, reader.getUid, PrivilegeEnum.READ)

    assertThrows[ForbiddenException] {
      datasetResource.toggleDatasetPublicity(dataset.did, new SessionUser(reader))
    }
    storedDataset(dataset.did).isPublic shouldBe false
  }

  "toggleDatasetDownloadable" should "flip the flag on each call for the owner" in {
    val dataset = seedDataset("toggle-downloadable", ownerUser.getUid, isDownloadable = false)

    datasetResource.toggleDatasetDownloadable(dataset.did, sessionUser).getStatus shouldEqual 200
    storedDataset(dataset.did).isDownloadable shouldBe true

    datasetResource.toggleDatasetDownloadable(dataset.did, sessionUser).getStatus shouldEqual 200
    storedDataset(dataset.did).isDownloadable shouldBe false
  }

  // This endpoint needs the OWN level, not WRITE: WRITE access is enough to flip publicity but
  // not to hand out download permission.
  it should "refuse a non-owner even when they hold WRITE access" in {
    val dataset =
      seedDataset("toggle-downloadable-shared", ownerUser.getUid, isDownloadable = false)
    grantAccess(dataset.did, otherAdminUser.getUid, PrivilegeEnum.WRITE)

    val thrown = intercept[ForbiddenException] {
      datasetResource.toggleDatasetDownloadable(dataset.did, sessionUser2)
    }
    thrown.getMessage should include("Only dataset owners can modify download permissions")
    storedDataset(dataset.did).isDownloadable shouldBe false
  }

  "updateDatasetDescription" should "persist the new description for a user with write access" in {
    val dataset = seedDataset("describe-ds", ownerUser.getUid, description = "before")

    val response = datasetResource.updateDatasetDescription(
      DatasetResource.DatasetDescriptionModification(dataset.did, "after"),
      sessionUser
    )

    response.getStatus shouldEqual 200
    storedDataset(dataset.did).description shouldEqual "after"
  }

  it should "refuse to update the description without write access" in {
    val dataset = seedDataset("describe-forbidden", ownerUser.getUid, description = "untouched")

    assertThrows[ForbiddenException] {
      datasetResource.updateDatasetDescription(
        DatasetResource.DatasetDescriptionModification(dataset.did, "hijacked"),
        sessionUser2
      )
    }
    storedDataset(dataset.did).description shouldEqual "untouched"
  }

  "getPublicDatasetVersionList" should "return that dataset's versions, newest first" in {
    val dataset = seedDataset("public-versions", ownerUser.getUid, isPublic = true)
    seedVersion(dataset.did, "v1", Timestamp.valueOf("2026-01-01 00:00:00"))
    seedVersion(dataset.did, "v3", Timestamp.valueOf("2026-01-03 00:00:00"))
    seedVersion(dataset.did, "v2", Timestamp.valueOf("2026-01-02 00:00:00"))

    // A second public dataset with its own versions: the query must stay scoped to `did`.
    val sibling = seedDataset("public-versions-sibling", otherAdminUser.getUid, isPublic = true)
    seedVersion(sibling.did, "sibling-v1", Timestamp.valueOf("2026-02-01 00:00:00"))

    val versions = datasetResource.getPublicDatasetVersionList(dataset.did)

    versions.map(_.getName) shouldEqual List("v3", "v2", "v1")
    versions.map(_.getDid).distinct shouldEqual List(dataset.did)
  }

  it should "return an empty list for a public dataset that has no versions" in {
    val dataset = seedDataset("public-versions-empty", ownerUser.getUid, isPublic = true)

    datasetResource.getPublicDatasetVersionList(dataset.did) shouldBe empty
  }

  it should "refuse to list the versions of a private dataset" in {
    val dataset = seedDataset("private-versions", ownerUser.getUid, isPublic = false)
    seedVersion(dataset.did, "v1", Timestamp.valueOf("2026-01-01 00:00:00"))

    assertThrows[ForbiddenException] {
      datasetResource.getPublicDatasetVersionList(dataset.did)
    }
  }

  "retrieveOwners" should "return one email per distinct owner the caller has access to" in {
    // The caller is created here rather than reused: the shared session users accumulate
    // access rows from other tests, which would make this result depend on test order.
    val viewer = seedUser("owners_viewer")
    val hiddenOwner = seedUser("owners_hidden")

    val ownedA = seedDataset("owners-a-1", ownerUser.getUid)
    val ownedB = seedDataset("owners-a-2", ownerUser.getUid)
    val ownedC = seedDataset("owners-b-1", otherAdminUser.getUid)
    // Not granted to the viewer, so its owner must not show up.
    seedDataset("owners-c-1", hiddenOwner.getUid)

    List(ownedA, ownedB, ownedC).foreach(dataset =>
      grantAccess(dataset.did, viewer.getUid, PrivilegeEnum.READ)
    )

    val owners = datasetResource.retrieveOwners(new SessionUser(viewer)).asScala.toList

    // ownedA and ownedB share an owner; the query selects distinct emails.
    owners should contain theSameElementsAs List(ownerUser.getEmail, otherAdminUser.getEmail)
  }

  it should "return nothing for a user with no dataset access" in {
    val stranger = seedUser("owners_stranger")

    datasetResource.retrieveOwners(new SessionUser(stranger)).asScala shouldBe empty
  }

  // ===========================================================================
  // Multipart upload tests (merged in)
  // ===========================================================================

  // ---------- SHA-256 Utils ----------
  private def sha256OfChunks(chunks: Seq[Array[Byte]]): Array[Byte] = {
    val messageDigest = MessageDigest.getInstance("SHA-256")
    chunks.foreach(messageDigest.update)
    messageDigest.digest()
  }

  private def sha256OfFile(path: java.nio.file.Path): Array[Byte] = {
    val messageDigest = MessageDigest.getInstance("SHA-256")
    val inputStream = Files.newInputStream(path)
    try {
      val buffer = new Array[Byte](8192)
      var bytesRead = inputStream.read(buffer)
      while (bytesRead != -1) {
        messageDigest.update(buffer, 0, bytesRead)
        bytesRead = inputStream.read(buffer)
      }
      messageDigest.digest()
    } finally inputStream.close()
  }

  // ---------- helpers ----------
  private def urlEnc(raw: String): String =
    URLEncoder.encode(raw, StandardCharsets.UTF_8.name())

  /** Minimum part-size rule (S3-style): every part except the LAST must be >= 5 MiB. */
  private val MinNonFinalPartBytes: Int = 5 * 1024 * 1024
  private def minPartBytes(fillByte: Byte): Array[Byte] =
    Array.fill[Byte](MinNonFinalPartBytes)(fillByte)

  private def tinyBytes(fillByte: Byte, n: Int = 1): Array[Byte] =
    Array.fill[Byte](n)(fillByte)

  /** InputStream that behaves like a mid-flight network drop after N bytes. */
  private def flakyStream(
      payload: Array[Byte],
      failAfterBytes: Int,
      msg: String = "simulated network drop"
  ): InputStream =
    new InputStream {
      private var pos = 0
      override def read(): Int = {
        if (pos >= failAfterBytes) throw new IOException(msg)
        if (pos >= payload.length) return -1
        val nextByte = payload(pos) & 0xff
        pos += 1
        nextByte
      }
    }

  /** Minimal HttpHeaders impl needed by DatasetResource.uploadPart */
  private def mkHeaders(contentLength: Long): HttpHeaders =
    new HttpHeaders {
      private val headers = new MultivaluedHashMap[String, String]()
      headers.putSingle(HttpHeaders.CONTENT_LENGTH, contentLength.toString)

      override def getHeaderString(name: String): String = headers.getFirst(name)
      override def getRequestHeaders = headers
      override def getRequestHeader(name: String) =
        Option(headers.get(name)).getOrElse(Collections.emptyList[String]())

      override def getAcceptableMediaTypes = Collections.emptyList[MediaType]()
      override def getAcceptableLanguages = Collections.emptyList[Locale]()
      override def getMediaType: MediaType = null
      override def getLanguage: Locale = null
      override def getCookies = Collections.emptyMap[String, Cookie]()
      override def getDate: Date = null
      override def getLength: Int = contentLength.toInt
    }

  private def mkHeadersMissingContentLength: HttpHeaders =
    new HttpHeaders {
      private val headers = new MultivaluedHashMap[String, String]()
      override def getHeaderString(name: String): String = null
      override def getRequestHeaders = headers
      override def getRequestHeader(name: String) = Collections.emptyList[String]()
      override def getAcceptableMediaTypes = Collections.emptyList[MediaType]()
      override def getAcceptableLanguages = Collections.emptyList[Locale]()
      override def getMediaType: MediaType = null
      override def getLanguage: Locale = null
      override def getCookies = Collections.emptyMap[String, Cookie]()
      override def getDate: Date = null
      override def getLength: Int = -1
    }
  private def mkHeadersRawContentLength(raw: String): HttpHeaders =
    new HttpHeaders {
      override def getRequestHeader(name: String): java.util.List[String] =
        if (HttpHeaders.CONTENT_LENGTH.equalsIgnoreCase(name)) Collections.singletonList(raw)
        else Collections.emptyList()

      override def getHeaderString(name: String): String =
        if (HttpHeaders.CONTENT_LENGTH.equalsIgnoreCase(name)) raw else null
      override def getRequestHeaders: MultivaluedMap[String, String] = {
        val map = new MultivaluedHashMap[String, String]()
        map.putSingle(HttpHeaders.CONTENT_LENGTH, raw)
        map
      }
      override def getAcceptableMediaTypes: java.util.List[MediaType] = Collections.emptyList()
      override def getAcceptableLanguages: java.util.List[Locale] = Collections.emptyList()
      override def getMediaType: MediaType = null
      override def getLanguage: Locale = null
      override def getCookies: java.util.Map[String, Cookie] = Collections.emptyMap()
      // Not used by the resource (it reads getHeaderString), but keep it safe.
      override def getLength: Int = -1

      override def getDate: Date = ???
    }
  private def uniqueFilePath(prefix: String): String =
    s"$prefix/${System.nanoTime()}-${Random.alphanumeric.take(8).mkString}.bin"

  // ---------- site_settings helpers (max upload size) ----------
  private val MaxUploadKey = "dataset_single_file_upload_max_size_mib"

  private def upsertSiteSetting(key: String, value: String): Unit = {
    val table = DSL.table(DSL.name("texera_db", "site_settings"))
    val keyField = DSL.field(DSL.name("key"), classOf[String])
    val valField = DSL.field(DSL.name("value"), classOf[String])

    // Keep it simple + compatible across jOOQ versions: delete then insert.
    val ctx = getDSLContext
    ctx.deleteFrom(table).where(keyField.eq(key)).execute()
    ctx.insertInto(table).columns(keyField, valField).values(key, value).execute()
  }

  private def deleteSiteSetting(key: String): Boolean = {
    val table = DSL.table(DSL.name("texera_db", "site_settings"))
    val keyField = DSL.field(DSL.name("key"), classOf[String])
    getDSLContext.deleteFrom(table).where(keyField.eq(key)).execute() > 0
  }

  private def setMaxUploadMiB(mib: Long): Unit = upsertSiteSetting(MaxUploadKey, mib.toString)
  private def clearMaxUploadMiB(): Unit = deleteSiteSetting(MaxUploadKey)

  /**
    * Convenience helper that adapts legacy "numParts" tests to the new init API:
    * init now takes (fileSizeBytes, partSizeBytes) and computes numParts internally.
    *
    * - Non-final parts are exactly partSizeBytes.
    * - Final part is exactly lastPartBytes.
    */
  private def initUpload(
      filePath: String,
      numParts: Int,
      lastPartBytes: Int = 1,
      partSizeBytes: Int = MinNonFinalPartBytes,
      user: SessionUser = multipartOwnerSessionUser,
      restart: Optional[java.lang.Boolean] = Optional.empty()
  ): Response = {
    require(numParts >= 1, "numParts must be >= 1")
    require(lastPartBytes > 0, "lastPartBytes must be > 0")
    require(partSizeBytes > 0, "partSizeBytes must be > 0")
    if (numParts > 1)
      require(
        lastPartBytes <= partSizeBytes,
        "lastPartBytes must be <= partSizeBytes for multipart"
      )

    val fileSizeBytes: Long =
      if (numParts == 1) lastPartBytes.toLong
      else partSizeBytes.toLong * (numParts.toLong - 1L) + lastPartBytes.toLong

    // For numParts == 1, allow partSizeBytes >= fileSizeBytes (still computes 1 part).
    val maxPartSizeBytes: Long =
      if (numParts == 1) Math.max(partSizeBytes.toLong, fileSizeBytes) else partSizeBytes.toLong

    datasetResource.multipartUpload(
      "init",
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc(filePath),
      Optional.of(java.lang.Long.valueOf(fileSizeBytes)),
      Optional.of(java.lang.Long.valueOf(maxPartSizeBytes)),
      restart,
      user
    )
  }
  private def initRaw(
      filePath: String,
      fileSizeBytes: Long,
      partSizeBytes: Long,
      user: SessionUser = multipartOwnerSessionUser
  ): Response = {
    datasetResource.multipartUpload(
      "init",
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc(filePath),
      Optional.of(java.lang.Long.valueOf(fileSizeBytes)),
      Optional.of(java.lang.Long.valueOf(partSizeBytes)),
      Optional.empty(),
      user
    )
  }

  private def finishUpload(
      filePath: String,
      user: SessionUser = multipartOwnerSessionUser
  ): Response =
    datasetResource.multipartUpload(
      "finish",
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc(filePath),
      Optional.empty(),
      Optional.empty(),
      Optional.empty(),
      user
    )

  private def abortUpload(
      filePath: String,
      user: SessionUser = multipartOwnerSessionUser
  ): Response =
    datasetResource.multipartUpload(
      "abort",
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc(filePath),
      Optional.empty(),
      Optional.empty(),
      Optional.empty(),
      user
    )

  private def uploadPart(
      filePath: String,
      partNumber: Int,
      bytes: Array[Byte],
      user: SessionUser = multipartOwnerSessionUser,
      contentLengthOverride: Option[Long] = None,
      missingContentLength: Boolean = false,
      rawContentLengthOverride: Option[String] = None
  ): Response = {
    val contentLength = contentLengthOverride.getOrElse(bytes.length.toLong)
    val headers =
      if (missingContentLength) mkHeadersMissingContentLength
      else
        rawContentLengthOverride.map(mkHeadersRawContentLength).getOrElse(mkHeaders(contentLength))

    datasetResource.uploadPart(
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc(filePath),
      partNumber,
      new ByteArrayInputStream(bytes),
      headers,
      user
    )
  }

  private def uploadPartWithStream(
      filePath: String,
      partNumber: Int,
      stream: InputStream,
      contentLength: Long,
      user: SessionUser = multipartOwnerSessionUser,
      rawContentLengthOverride: Option[String] = None
  ): Response = {
    val headers =
      rawContentLengthOverride.map(mkHeadersRawContentLength).getOrElse(mkHeaders(contentLength))
    datasetResource.uploadPart(
      ownerUser.getEmail,
      multipartDataset.name,
      urlEnc(filePath),
      partNumber,
      stream,
      headers,
      user
    )
  }

  private def fetchSession(filePath: String) =
    getDSLContext
      .selectFrom(DATASET_UPLOAD_SESSION)
      .where(
        DATASET_UPLOAD_SESSION.UID
          .eq(ownerUser.getUid)
          .and(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
          .and(DATASET_UPLOAD_SESSION.FILE_PATH.eq(filePath))
      )
      .fetchOne()

  private def fetchPartRows(uploadId: String) =
    getDSLContext
      .selectFrom(DATASET_UPLOAD_SESSION_PART)
      .where(DATASET_UPLOAD_SESSION_PART.UPLOAD_ID.eq(uploadId))
      .fetch()
      .asScala
      .toList

  private def fetchUploadIdOrFail(filePath: String): String = {
    val sessionRecord = fetchSession(filePath)
    sessionRecord should not be null
    sessionRecord.getUploadId
  }

  private def expireUploadSession(uploadId: String): Unit = {
    val expiredHoursAgo = S3StorageClient.PHYSICAL_ADDRESS_EXPIRATION_TIME_HRS + 1
    getDSLContext
      .update(DATASET_UPLOAD_SESSION)
      .set(
        DATASET_UPLOAD_SESSION.CREATED_AT,
        DSL
          .field(s"current_timestamp - interval '${expiredHoursAgo} hours'")
          .cast(classOf[java.time.OffsetDateTime])
      )
      .where(DATASET_UPLOAD_SESSION.UPLOAD_ID.eq(uploadId))
      .execute()
  }

  private def assertPlaceholdersCreated(uploadId: String, expectedParts: Int): Unit = {
    val rows = fetchPartRows(uploadId).sortBy(_.getPartNumber)
    rows.size shouldEqual expectedParts
    rows.head.getPartNumber shouldEqual 1
    rows.last.getPartNumber shouldEqual expectedParts
    rows.foreach { r =>
      r.getEtag should not be null
      r.getEtag shouldEqual "" // placeholder convention
    }
  }

  private def assertStatus(ex: WebApplicationException, status: Int): Unit =
    ex.getResponse.getStatus shouldEqual status

  // ---------------------------------------------------------------------------
  // LIST TESTS (type=list)
  // ---------------------------------------------------------------------------
  "multipart-upload?type=list" should "return empty when no active sessions exist for the dataset" in {
    // Make deterministic: remove any leftover sessions from other tests.
    getDSLContext
      .deleteFrom(DATASET_UPLOAD_SESSION)
      .where(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
      .execute()

    listUploads() shouldBe empty
  }

  it should "reject list when caller lacks WRITE access" in {
    val ex = intercept[ForbiddenException] {
      listUploads(user = multipartNoWriteSessionUser)
    }
    ex.getResponse.getStatus shouldEqual 403
  }

  it should "return only non-expired sessions, sorted by filePath (and exclude expired ones)" in {
    // Clean slate
    getDSLContext
      .deleteFrom(DATASET_UPLOAD_SESSION)
      .where(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
      .execute()

    val fpA = uniqueFilePath("list-a")
    val fpB = uniqueFilePath("list-b")

    initUpload(fpB, numParts = 2).getStatus shouldEqual 200
    initUpload(fpA, numParts = 2).getStatus shouldEqual 200

    // Expire fpB by pushing created_at back beyond the real session expiration window.
    val uploadIdB = fetchUploadIdOrFail(fpB)
    expireUploadSession(uploadIdB)

    val listed = listUploads()
    listed shouldEqual listed.sorted
    listed should contain(fpA)
    listed should not contain fpB
  }

  it should "not list sessions after abort (cleanup works end-to-end)" in {
    // Clean slate
    getDSLContext
      .deleteFrom(DATASET_UPLOAD_SESSION)
      .where(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
      .execute()

    val fp = uniqueFilePath("list-after-abort")
    initUpload(fp, numParts = 2).getStatus shouldEqual 200

    listUploads() should contain(fp)

    abortUpload(fp).getStatus shouldEqual 200

    listUploads() should not contain fp
  }

  // ---------------------------------------------------------------------------
  // INIT TESTS
  // ---------------------------------------------------------------------------
  "multipart-upload?type=init" should "create an upload session row + precreate part placeholders (happy path)" in {
    val filePath = uniqueFilePath("init-happy")
    val resp = initUpload(filePath, numParts = 3)

    resp.getStatus shouldEqual 200

    val sessionRecord = fetchSession(filePath)
    sessionRecord should not be null
    sessionRecord.getNumPartsRequested shouldEqual 3
    sessionRecord.getUploadId should not be null
    // The session's upload is a file of the file space, which its parts are written into.
    unfinishedUploads(datasetFolders, multipartDataset.did) should contain(
      sessionRecord.getUploadId
    )

    assertPlaceholdersCreated(sessionRecord.getUploadId, expectedParts = 3)
  }
  it should "restart session when restart=true is explicitly requested (even if config is unchanged) and reset progress" in {
    val filePath = uniqueFilePath("init-restart-true")

    // Initial init
    initUpload(filePath, numParts = 2, lastPartBytes = 123).getStatus shouldEqual 200
    val oldUploadId = fetchUploadIdOrFail(filePath)

    // Make progress in old session
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    fetchPartRows(oldUploadId).find(_.getPartNumber == 1).get.getEtag.trim should not be ""

    // Re-init with same config but restart=true => must restart
    val r2 = initUpload(
      filePath,
      numParts = 2,
      lastPartBytes = 123,
      restart = Optional.of(java.lang.Boolean.TRUE)
    )
    r2.getStatus shouldEqual 200

    val newUploadId = fetchUploadIdOrFail(filePath)
    newUploadId should not equal oldUploadId

    // Old part rows gone, new placeholders empty
    fetchPartRows(oldUploadId) shouldBe empty
    assertPlaceholdersCreated(newUploadId, expectedParts = 2)

    // Response should look like a fresh session
    val m = entityAsScalaMap(r2)
    mapListOfInts(m("missingParts")) shouldEqual List(1, 2)
    m("completedPartsCount").toString.toInt shouldEqual 0
  }

  it should "not restart session when restart=false (same config) and preserve uploadId + progress" in {
    val filePath = uniqueFilePath("init-restart-false")

    initUpload(filePath, numParts = 3, lastPartBytes = 123).getStatus shouldEqual 200
    val uploadId1 = fetchUploadIdOrFail(filePath)

    uploadPart(filePath, 1, minPartBytes(7.toByte)).getStatus shouldEqual 200

    val r2 = initUpload(
      filePath,
      numParts = 3,
      lastPartBytes = 123,
      restart = Optional.of(java.lang.Boolean.FALSE)
    )
    r2.getStatus shouldEqual 200

    val uploadId2 = fetchUploadIdOrFail(filePath)
    uploadId2 shouldEqual uploadId1

    val m = entityAsScalaMap(r2)
    mapListOfInts(m("missingParts")) shouldEqual List(2, 3)
    m("completedPartsCount").toString.toInt shouldEqual 1
  }

  it should "restart even when all parts were already uploaded (restart=true makes missingParts full again)" in {
    val filePath = uniqueFilePath("init-restart-after-all-parts")

    initUpload(filePath, numParts = 2, lastPartBytes = 123).getStatus shouldEqual 200
    val oldUploadId = fetchUploadIdOrFail(filePath)

    // Upload everything (but don't finish)
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(2.toByte, n = 123)).getStatus shouldEqual 200

    // Confirm "all done" without restart
    val rNoRestart = initUpload(filePath, numParts = 2, lastPartBytes = 123)
    rNoRestart.getStatus shouldEqual 200
    val mNoRestart = entityAsScalaMap(rNoRestart)
    mapListOfInts(mNoRestart("missingParts")) shouldEqual Nil
    mNoRestart("completedPartsCount").toString.toInt shouldEqual 2

    // Now force restart => must reset
    val rRestart = initUpload(
      filePath,
      numParts = 2,
      lastPartBytes = 123,
      restart = Optional.of(java.lang.Boolean.TRUE)
    )
    rRestart.getStatus shouldEqual 200

    val newUploadId = fetchUploadIdOrFail(filePath)
    newUploadId should not equal oldUploadId
    fetchPartRows(oldUploadId) shouldBe empty
    assertPlaceholdersCreated(newUploadId, expectedParts = 2)

    val m = entityAsScalaMap(rRestart)
    mapListOfInts(m("missingParts")) shouldEqual List(1, 2)
    m("completedPartsCount").toString.toInt shouldEqual 0
  }

  "multipart-upload?type=init" should "restart session when init config changes (fileSize/partSize/numParts) and recreate placeholders" in {
    val filePath = uniqueFilePath("init-conflict-restart")

    // First init => 2 parts
    initUpload(filePath, numParts = 2, lastPartBytes = 123).getStatus shouldEqual 200
    val oldUploadId = fetchUploadIdOrFail(filePath)

    // Upload part 1 so old session isn't empty
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    fetchPartRows(oldUploadId).find(_.getPartNumber == 1).get.getEtag.trim should not be ""

    // Second init with DIFFERENT config => 3 parts now
    val resp2 = initUpload(filePath, numParts = 3, lastPartBytes = 50)
    resp2.getStatus shouldEqual 200

    val newUploadId = fetchUploadIdOrFail(filePath)
    newUploadId should not equal oldUploadId

    // Old part rows should have been deleted via ON DELETE CASCADE
    fetchPartRows(oldUploadId) shouldBe empty

    // New placeholders should exist and be empty
    assertPlaceholdersCreated(newUploadId, expectedParts = 3)

    val m2 = entityAsScalaMap(resp2)
    mapListOfInts(m2("missingParts")) shouldEqual List(1, 2, 3)
    m2("completedPartsCount").toString.toInt shouldEqual 0
  }

  it should "restart a session that has outlived its lifetime (created_at too old), even if config is unchanged" in {
    val filePath = uniqueFilePath("init-expired-restart")

    // First init (2 parts)
    val r1 = initUpload(filePath, numParts = 2, lastPartBytes = 123)
    r1.getStatus shouldEqual 200

    val oldUploadId = fetchUploadIdOrFail(filePath)
    oldUploadId should not be null

    // Optional: create some progress so we know it truly resets
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    fetchPartRows(oldUploadId).find(_.getPartNumber == 1).get.getEtag.trim should not be ""

    // Age the session so it is definitely expired (> PHYSICAL_ADDRESS_EXPIRATION_TIME_HRS)
    expireUploadSession(oldUploadId)

    // Same init config again -> should restart because it's expired
    val r2 = initUpload(filePath, numParts = 2, lastPartBytes = 123)
    r2.getStatus shouldEqual 200

    val newUploadId = fetchUploadIdOrFail(filePath)
    newUploadId should not equal oldUploadId

    // Old part rows should have been deleted (ON DELETE CASCADE)
    fetchPartRows(oldUploadId) shouldBe empty

    // New placeholders should exist, empty
    assertPlaceholdersCreated(newUploadId, expectedParts = 2)

    // Response should reflect a fresh session
    val m2 = entityAsScalaMap(r2)
    mapListOfInts(m2("missingParts")) shouldEqual List(1, 2)
    m2("completedPartsCount").toString.toInt shouldEqual 0

    // The file of the session that was given up went with it, and the new one has its own.
    val unfinished = unfinishedUploads(datasetFolders, multipartDataset.did)
    unfinished should contain(newUploadId)
    unfinished should not contain oldUploadId
  }

  it should "keep the upload it restarts, with its parts and its file, when the restart fails" in {
    val filePath = uniqueFilePath("init-restart-fails")
    initUpload(filePath, numParts = 2, lastPartBytes = 123).getStatus shouldEqual 200
    val uploadId = fetchUploadIdOrFail(filePath)
    val firstPart = minPartBytes(1.toByte)
    uploadPart(filePath, 1, firstPart).getStatus shouldEqual 200
    val uploadsBefore = unfinishedUploads(datasetFolders, multipartDataset.did)
    uploadsBefore should contain(uploadId)

    // While this trigger is there no session row is written: the restart deletes the row of
    // the upload it gives up, and fails when it writes the row of the new one.
    val sessions = getDSLContext.render(DATASET_UPLOAD_SESSION)
    getDSLContext.execute(
      "CREATE FUNCTION refuse_a_session() RETURNS trigger LANGUAGE plpgsql AS " +
        "'BEGIN RAISE EXCEPTION ''no session is written in this test''; END'"
    )
    getDSLContext.execute(
      s"CREATE TRIGGER refuse_a_session BEFORE INSERT ON $sessions " +
        "FOR EACH ROW EXECUTE PROCEDURE refuse_a_session()"
    )
    try {
      val failed = intercept[Exception] {
        initUpload(
          filePath,
          numParts = 2,
          lastPartBytes = 123,
          restart = Optional.of(java.lang.Boolean.TRUE)
        )
      }
      failed.getMessage should include("no session is written in this test")
    } finally {
      getDSLContext.execute(s"DROP TRIGGER refuse_a_session ON $sessions")
      getDSLContext.execute("DROP FUNCTION refuse_a_session()")
    }

    // The upload is as it was: its row, the part it has, and its file. The file of the upload
    // that was not begun is gone.
    fetchUploadIdOrFail(filePath) shouldEqual uploadId
    fetchPartRows(uploadId).map(row => (row.getPartNumber.intValue, row.getEtag)) should
      contain theSameElementsAs Seq((1, hex(sha256OfChunks(Seq(firstPart)))), (2, ""))
    unfinishedUploads(datasetFolders, multipartDataset.did) shouldEqual uploadsBefore

    // And it goes on: the part that was missing is taken, and the file is staged.
    val lastPart = tinyBytes(2.toByte, 123)
    uploadPart(filePath, 2, lastPart).getStatus shouldEqual 200
    finishUpload(filePath).getStatus shouldEqual 200
    stagedBytes(datasetFolders, multipartDataset.did, filePath).map(_.toSeq) shouldBe
      Some((firstPart ++ lastPart).toSeq)
  }

  it should "be resumable: repeated init with same config keeps uploadId and returns missingParts + completedPartsCount" in {
    val filePath = uniqueFilePath("init-resume-same-config")

    val resp1 = initUpload(filePath, numParts = 3, lastPartBytes = 123)
    resp1.getStatus shouldEqual 200
    val uploadId1 = fetchUploadIdOrFail(filePath)

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200

    val resp2 = initUpload(filePath, numParts = 3, lastPartBytes = 123)
    resp2.getStatus shouldEqual 200
    val uploadId2 = fetchUploadIdOrFail(filePath)

    uploadId2 shouldEqual uploadId1

    val m2 = entityAsScalaMap(resp2)
    val missing = mapListOfInts(m2("missingParts"))
    missing shouldEqual List(2, 3)
    m2("completedPartsCount").toString.toInt shouldEqual 1
  }
  it should "return missingParts=[] when all parts are already uploaded (completedPartsCount == numParts)" in {
    val filePath = uniqueFilePath("init-all-done")
    initUpload(filePath, numParts = 2, lastPartBytes = 123).getStatus shouldEqual 200

    uploadPart(filePath, 1, minPartBytes(7.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(8.toByte, n = 123)).getStatus shouldEqual 200

    val resp2 = initUpload(filePath, numParts = 2, lastPartBytes = 123)
    resp2.getStatus shouldEqual 200

    val m2 = entityAsScalaMap(resp2)
    mapListOfInts(m2("missingParts")) shouldEqual Nil
    m2("completedPartsCount").toString.toInt shouldEqual 2
  }
  it should "return 409 CONFLICT if the upload session row is locked by another transaction" in {
    val filePath = uniqueFilePath("init-session-row-locked")
    initUpload(filePath, numParts = 2).getStatus shouldEqual 200

    val connection = newRawConnection()
    connection.setAutoCommit(false)

    try {
      val locking = DSL.using(connection, SQLDialect.POSTGRES)
      locking
        .selectFrom(DATASET_UPLOAD_SESSION)
        .where(
          DATASET_UPLOAD_SESSION.UID
            .eq(ownerUser.getUid)
            .and(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
            .and(DATASET_UPLOAD_SESSION.FILE_PATH.eq(filePath))
        )
        .forUpdate()
        .fetchOne()

      val ex = intercept[WebApplicationException] {
        initUpload(filePath, numParts = 2)
      }
      ex.getResponse.getStatus shouldEqual 409
    } finally {
      connection.rollback()
      connection.close()
    }

    // lock released => init works again
    initUpload(filePath, numParts = 2).getStatus shouldEqual 200
  }
  it should "treat normalized-equivalent paths as the same session (no duplicate sessions)" in {
    val base = s"norm-${System.nanoTime()}.bin"
    val raw = s"a/../$base" // normalizes to base

    // init using traversal-ish but normalizable path
    initUpload(raw, numParts = 1, lastPartBytes = 16, partSizeBytes = 16).getStatus shouldEqual 200
    val uploadId1 = fetchUploadIdOrFail(base) // stored path should be normalized

    // init using normalized path should hit the same session (resume)
    val resp2 = initUpload(base, numParts = 1, lastPartBytes = 16, partSizeBytes = 16)
    resp2.getStatus shouldEqual 200
    val uploadId2 = fetchUploadIdOrFail(base)

    uploadId2 shouldEqual uploadId1

    val m2 = entityAsScalaMap(resp2)
    mapListOfInts(m2("missingParts")) shouldEqual List(1)
    m2("completedPartsCount").toString.toInt shouldEqual 0
  }
  it should "restart session when fileSizeBytes differs (single-part; computedNumParts unchanged)" in {
    val filePath = uniqueFilePath("init-conflict-filesize")

    val declared = 16
    val r1 = initRaw(filePath, fileSizeBytes = declared, partSizeBytes = 32L) // numParts=1
    r1.getStatus shouldEqual 200
    val oldUploadId = fetchUploadIdOrFail(filePath)

    // Add progress in old session
    uploadPart(filePath, 1, Array.fill[Byte](declared)(1.toByte)).getStatus shouldEqual 200

    fetchPartRows(oldUploadId).find(_.getPartNumber == 1).get.getEtag.trim should not be ""

    val r2 = initRaw(filePath, fileSizeBytes = 17L, partSizeBytes = 32L) // numParts=1 still
    r2.getStatus shouldEqual 200
    val newUploadId = fetchUploadIdOrFail(filePath)

    newUploadId should not equal oldUploadId
    fetchPartRows(oldUploadId) shouldBe empty // old placeholders removed

    val session = fetchSession(filePath)
    session.getFileSizeBytes shouldEqual 17L
    session.getPartSizeBytes shouldEqual 32L
    session.getNumPartsRequested shouldEqual 1

    val m = entityAsScalaMap(r2)
    mapListOfInts(m("missingParts")) shouldEqual List(1)
    m("completedPartsCount").toString.toInt shouldEqual 0 // progress reset
  }

  it should "restart session when partSizeBytes differs (single-part; computedNumParts unchanged)" in {
    val filePath = uniqueFilePath("init-conflict-partsize")

    initRaw(filePath, fileSizeBytes = 16L, partSizeBytes = 32L).getStatus shouldEqual 200
    val oldUploadId = fetchUploadIdOrFail(filePath)

    // Second init, same fileSize, different partSize, still 1 part
    val r2 = initRaw(filePath, fileSizeBytes = 16L, partSizeBytes = 64L)
    r2.getStatus shouldEqual 200
    val newUploadId = fetchUploadIdOrFail(filePath)

    newUploadId should not equal oldUploadId
    fetchPartRows(oldUploadId) shouldBe empty

    val session = fetchSession(filePath)
    session.getFileSizeBytes shouldEqual 16L
    session.getPartSizeBytes shouldEqual 64L
    session.getNumPartsRequested shouldEqual 1

    val m = entityAsScalaMap(r2)
    mapListOfInts(m("missingParts")) shouldEqual List(1)
    m("completedPartsCount").toString.toInt shouldEqual 0
  }
  it should "restart session when computed numParts differs (multipart -> single-part)" in {
    val filePath = uniqueFilePath("init-conflict-numparts")

    val partSize = MinNonFinalPartBytes.toLong // 5 MiB
    val fileSize = partSize * 2L + 123L // => computedNumParts = 3

    val r1 = initRaw(filePath, fileSizeBytes = fileSize, partSizeBytes = partSize)
    r1.getStatus shouldEqual 200
    val oldUploadId = fetchUploadIdOrFail(filePath)
    fetchSession(filePath).getNumPartsRequested shouldEqual 3

    // Create progress
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200

    // Re-init with a partSize >= fileSize => computedNumParts becomes 1
    val r2 = initRaw(filePath, fileSizeBytes = fileSize, partSizeBytes = fileSize)
    r2.getStatus shouldEqual 200
    val newUploadId = fetchUploadIdOrFail(filePath)

    newUploadId should not equal oldUploadId
    fetchPartRows(oldUploadId) shouldBe empty

    val session = fetchSession(filePath)
    session.getNumPartsRequested shouldEqual 1
    session.getFileSizeBytes shouldEqual fileSize
    session.getPartSizeBytes shouldEqual fileSize

    val m = entityAsScalaMap(r2)
    mapListOfInts(m("missingParts")) shouldEqual List(1)
    m("completedPartsCount").toString.toInt shouldEqual 0
  }

  it should "reject missing fileSizeBytes / partSizeBytes" in {
    val filePath1 = uniqueFilePath("init-missing-filesize")
    val ex1 = intercept[BadRequestException] {
      datasetResource.multipartUpload(
        "init",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePath1),
        Optional.empty(),
        Optional.of(java.lang.Long.valueOf(MinNonFinalPartBytes.toLong)),
        Optional.empty(),
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex1, 400)

    val filePath2 = uniqueFilePath("init-missing-partsize")
    val ex2 = intercept[BadRequestException] {
      datasetResource.multipartUpload(
        "init",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePath2),
        Optional.of(java.lang.Long.valueOf(1L)),
        Optional.empty(),
        Optional.empty(),
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex2, 400)
  }

  it should "reject invalid fileSizeBytes / partSizeBytes (<= 0)" in {
    val filePath = uniqueFilePath("init-bad-sizes")

    assertStatus(
      intercept[BadRequestException] {
        datasetResource.multipartUpload(
          "init",
          ownerUser.getEmail,
          multipartDataset.name,
          urlEnc(filePath),
          Optional.of(java.lang.Long.valueOf(0L)),
          Optional.of(java.lang.Long.valueOf(1L)),
          Optional.empty(),
          multipartOwnerSessionUser
        )
      },
      400
    )

    assertStatus(
      intercept[BadRequestException] {
        datasetResource.multipartUpload(
          "init",
          ownerUser.getEmail,
          multipartDataset.name,
          urlEnc(filePath),
          Optional.of(java.lang.Long.valueOf(1L)),
          Optional.of(java.lang.Long.valueOf(0L)),
          Optional.empty(),
          multipartOwnerSessionUser
        )
      },
      400
    )
  }

  it should "enforce max upload size at init (>, == boundary)" in {
    // Use a tiny limit so the test doesn't allocate big buffers.
    setMaxUploadMiB(1) // 1 MiB

    val oneMiB: Long = 1024L * 1024L

    val filePathOver = uniqueFilePath("init-max-over")
    assertStatus(
      intercept[BadRequestException] {
        datasetResource.multipartUpload(
          "init",
          ownerUser.getEmail,
          multipartDataset.name,
          urlEnc(filePathOver),
          Optional.of(java.lang.Long.valueOf(oneMiB + 1L)),
          Optional.of(java.lang.Long.valueOf(oneMiB + 1L)), // single-part
          Optional.empty(),
          multipartOwnerSessionUser
        )
      },
      400
    )

    val filePathEq = uniqueFilePath("init-max-eq")
    val resp =
      datasetResource.multipartUpload(
        "init",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePathEq),
        Optional.of(java.lang.Long.valueOf(oneMiB)),
        Optional.of(java.lang.Long.valueOf(oneMiB)), // single-part
        Optional.empty(),
        multipartOwnerSessionUser
      )

    resp.getStatus shouldEqual 200
    fetchSession(filePathEq) should not be null
  }

  it should "enforce max upload size for multipart (2-part boundary)" in {
    setMaxUploadMiB(6) // 6 MiB

    val max6MiB: Long = 6L * 1024L * 1024L
    val partSize: Long = MinNonFinalPartBytes.toLong // 5 MiB

    val filePathEq = uniqueFilePath("init-max-multipart-eq")
    val respEq =
      datasetResource.multipartUpload(
        "init",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePathEq),
        Optional.of(java.lang.Long.valueOf(max6MiB)),
        Optional.of(java.lang.Long.valueOf(partSize)),
        Optional.empty(),
        multipartOwnerSessionUser
      )

    respEq.getStatus shouldEqual 200
    fetchSession(filePathEq).getNumPartsRequested shouldEqual 2

    val filePathOver = uniqueFilePath("init-max-multipart-over")
    assertStatus(
      intercept[BadRequestException] {
        datasetResource.multipartUpload(
          "init",
          ownerUser.getEmail,
          multipartDataset.name,
          urlEnc(filePathOver),
          Optional.of(java.lang.Long.valueOf(max6MiB + 1L)),
          Optional.of(java.lang.Long.valueOf(partSize)),
          Optional.empty(),
          multipartOwnerSessionUser
        )
      },
      400
    )
  }

  it should "reject init when fileSizeBytes/partSizeBytes would overflow numParts computation (malicious huge inputs)" in {
    // Make max big enough to get past the max-size gate without overflowing maxBytes itself.
    val maxMiB: Long = Long.MaxValue / (1024L * 1024L)
    setMaxUploadMiB(maxMiB)
    val totalMaxBytes: Long = maxMiB * 1024L * 1024L
    val filePath = uniqueFilePath("init-overflow-numParts")

    val ex = intercept[WebApplicationException] {
      datasetResource.multipartUpload(
        "init",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePath),
        Optional.of(java.lang.Long.valueOf(totalMaxBytes)),
        Optional.of(java.lang.Long.valueOf(MinNonFinalPartBytes.toLong)),
        Optional.empty(),
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex, 500)
  }

  it should "reject invalid filePath (empty, absolute, '..', control chars)" in {
    // failures (must throw)
    assertStatus(intercept[BadRequestException] { initUpload("/absolute.bin", 2) }, 400)
    assertStatus(intercept[BadRequestException] { initUpload("../escape.bin", 2) }, 400)
    // control chars rejected
    assertStatus(intercept[BadRequestException] { initUpload(s"a/${0.toChar}b.bin", 2) }, 400)
    // a path that names a folder, a name too long for a file, a path too long for one
    assertStatus(intercept[BadRequestException] { initUpload("folder/", 2) }, 400)
    assertStatus(intercept[BadRequestException] { initUpload("x" * 256, 2) }, 400)
    assertStatus(
      intercept[BadRequestException] { initUpload(Seq.fill(5)("y" * 255).mkString("/"), 2) },
      400
    )

    // now succeed (no intercept, because no throw)
    assert(initUpload("./nope.bin", 2).getStatus == 200)
    assert(initUpload("a/./b.bin", 2).getStatus == 200)
    assert(initUpload("a/../escape.bin", 2).getStatus == 200)
  }

  it should "reject invalid type parameter" in {
    val filePath = uniqueFilePath("init-bad-type")
    val ex = intercept[BadRequestException] {
      datasetResource.multipartUpload(
        "not-a-real-type",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePath),
        Optional.empty(),
        Optional.empty(),
        Optional.empty(),
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex, 400)
  }

  it should "reject a missing type parameter with a 400" in {
    val ex = intercept[BadRequestException] {
      datasetResource.multipartUpload(
        null,
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(uniqueFilePath("init-no-type")),
        Optional.empty(),
        Optional.empty(),
        Optional.empty(),
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex, 400)
  }

  it should "reject init when caller lacks WRITE access" in {
    val filePath = uniqueFilePath("init-forbidden")
    val ex = intercept[ForbiddenException] {
      initUpload(filePath, numParts = 2, user = multipartNoWriteSessionUser)
    }
    assertStatus(ex, 403)
  }

  it should "handle init race: concurrent init calls converge to a single session (both return 200)" in {
    val filePath = uniqueFilePath("init-race")
    val barrier = new CyclicBarrier(2)

    def callInit(): Either[Throwable, Response] =
      try {
        barrier.await()
        Right(initUpload(filePath, numParts = 2))
      } catch {
        case t: Throwable => Left(t)
      }

    val future1 = Future(callInit())
    val future2 = Future(callInit())
    val results = Await.result(Future.sequence(Seq(future1, future2)), 30.seconds)

    // No unexpected failures
    val fails = results.collect { case Left(t) => t }
    withClue(s"init race failures: ${fails.map(_.getMessage).mkString(", ")}") {
      fails shouldBe empty
    }

    // Both should be OK
    val oks = results.collect { case Right(r) => r }
    oks.size shouldEqual 2
    oks.foreach(_.getStatus shouldEqual 200)

    // Exactly one session row exists for this file path
    val sessionRecord = fetchSession(filePath)
    sessionRecord should not be null

    // Placeholders created for expected parts
    assertPlaceholdersCreated(sessionRecord.getUploadId, expectedParts = 2)

    //Both responses should report missingParts [1,2] and completedPartsCount 0
    oks.foreach { r =>
      val m = entityAsScalaMap(r)
      mapListOfInts(m("missingParts")) shouldEqual List(1, 2)
      m("completedPartsCount").toString.toInt shouldEqual 0
    }
  }

  it should "return 409 if init cannot acquire the session row lock (NOWAIT)" in {
    val filePath = uniqueFilePath("init-lock-409")
    initUpload(filePath, numParts = 2).getStatus shouldEqual 200

    // Open a completely independent connection to simulate a second concurrent user
    val connection = newRawConnection()
    connection.setAutoCommit(false)

    try {
      val locking = DSL.using(connection, SQLDialect.POSTGRES)
      locking
        .selectFrom(DATASET_UPLOAD_SESSION)
        .where(
          DATASET_UPLOAD_SESSION.UID
            .eq(ownerUser.getUid)
            .and(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
            .and(DATASET_UPLOAD_SESSION.FILE_PATH.eq(filePath))
        )
        .forUpdate()
        .fetchOne()

      val ex = intercept[WebApplicationException] {
        initUpload(filePath, numParts = 2)
      }
      ex.getResponse.getStatus shouldEqual 409
    } finally {
      connection.rollback()
      connection.close()
    }
  }

  // ---------------------------------------------------------------------------
  // PART UPLOAD TESTS
  // ---------------------------------------------------------------------------
  "multipart-upload/part" should "reject uploadPart if init was not called" in {
    val filePath = uniqueFilePath("part-no-init")
    val ex = intercept[NotFoundException] {
      uploadPart(filePath, partNumber = 1, bytes = Array[Byte](1, 2, 3))
    }
    assertStatus(ex, 404)
  }

  it should "reject missing/invalid Content-Length" in {
    val filePath = uniqueFilePath("part-bad-cl")
    initUpload(filePath, numParts = 2)

    assertStatus(
      intercept[BadRequestException] {
        uploadPart(
          filePath,
          partNumber = 1,
          bytes = Array[Byte](1, 2, 3),
          missingContentLength = true
        )
      },
      400
    )

    assertStatus(
      intercept[BadRequestException] {
        uploadPart(
          filePath,
          partNumber = 1,
          bytes = Array[Byte](1, 2, 3),
          contentLengthOverride = Some(0L)
        )
      },
      400
    )

    assertStatus(
      intercept[BadRequestException] {
        uploadPart(
          filePath,
          partNumber = 1,
          bytes = Array[Byte](1, 2, 3),
          contentLengthOverride = Some(-5L)
        )
      },
      400
    )
  }
  it should "reject non-numeric Content-Length (header poisoning)" in {
    val filePath = uniqueFilePath("part-cl-nonnumeric")
    initUpload(filePath, numParts = 1)
    val ex = intercept[BadRequestException] {
      uploadPart(
        filePath,
        partNumber = 1,
        bytes = tinyBytes(1.toByte),
        rawContentLengthOverride = Some("not-a-number")
      )
    }
    assertStatus(ex, 400)
  }
  it should "reject Content-Length that overflows Long (header poisoning)" in {
    val filePath = uniqueFilePath("part-cl-overflow")
    initUpload(filePath, numParts = 1)
    val ex = intercept[BadRequestException] {
      uploadPart(
        filePath,
        partNumber = 1,
        bytes = tinyBytes(1.toByte),
        rawContentLengthOverride = Some("999999999999999999999999999999999999999")
      )
    }
    assertStatus(ex, 400)
  }
  it should "reject when Content-Length does not equal the expected part size (attempted size-bypass)" in {
    val filePath = uniqueFilePath("part-cl-mismatch-expected")
    initUpload(filePath, numParts = 2)
    val uploadId = fetchUploadIdOrFail(filePath)
    val bytes = minPartBytes(1.toByte) // exactly MinNonFinalPartBytes
    val ex = intercept[BadRequestException] {
      uploadPart(
        filePath,
        partNumber = 1,
        bytes = bytes,
        contentLengthOverride = Some(bytes.length.toLong - 1L) // lie by 1 byte
      )
    }
    assertStatus(ex, 400)
    // Ensure we didn't accidentally persist an ETag for a rejected upload.
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""
  }

  it should "refuse a part that goes on after its declared Content-Length (send 2x bytes, claim x)" in {
    val filePath = uniqueFilePath("part-body-gt-cl")
    val declared: Int = 1024
    initUpload(filePath, numParts = 1, lastPartBytes = declared, partSizeBytes = declared)
    val uploadId = fetchUploadIdOrFail(filePath)

    val first = Array.fill[Byte](declared)(1.toByte)
    val extra = Array.fill[Byte](declared)(2.toByte)
    val sent = first ++ extra // 2x bytes sent

    val ex = intercept[BadRequestException] {
      uploadPart(
        filePath,
        partNumber = 1,
        bytes = sent,
        contentLengthOverride = Some(declared.toLong) // claim only x
      )
    }
    assertStatus(ex, 400)
    ex.getMessage should include("Part 1 was not received as it was announced")
    // The part does not count as written, and nothing past what it declared is in the file.
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""
    new Uploads(datasetFolders).size(multipartDataset.did, uploadId) should be <= declared.toLong

    // Sent again as it was announced, the part is taken, and the file is what was declared.
    uploadPart(filePath, 1, first).getStatus shouldEqual 200
    finishUpload(filePath).getStatus shouldEqual 200
    val staged = stagedFile(datasetFolders, multipartDataset.did, filePath)
    Files.size(staged) shouldEqual declared.toLong
    sha256OfFile(staged).toSeq shouldEqual sha256OfChunks(Seq(first)).toSeq
  }

  it should "refuse a part that ends before its declared Content-Length, and take it when sent again" in {
    val filePath = uniqueFilePath("part-body-lt-cl")
    val declared: Int = 1024
    initUpload(filePath, numParts = 1, lastPartBytes = declared, partSizeBytes = declared)
    val uploadId = fetchUploadIdOrFail(filePath)
    val whole = Array.fill[Byte](declared)(7.toByte)

    val ex = intercept[BadRequestException] {
      uploadPart(
        filePath,
        partNumber = 1,
        bytes = whole.take(declared / 2),
        contentLengthOverride = Some(declared.toLong)
      )
    }
    assertStatus(ex, 400)
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""
    // Half a file is no file to stage.
    assertStatus(intercept[WebApplicationException] { finishUpload(filePath) }, 409)

    uploadPart(filePath, 1, whole).getStatus shouldEqual 200
    finishUpload(filePath).getStatus shouldEqual 200
    stagedBytes(datasetFolders, multipartDataset.did, filePath).map(_.toSeq) shouldBe
      Some(whole.toSeq)
  }

  it should "write each part at its place in the file, in whatever order the parts come" in {
    val filePath = uniqueFilePath("part-out-of-order")
    initUpload(filePath, numParts = 3, lastPartBytes = 123).getStatus shouldEqual 200
    val uploadId = fetchUploadIdOrFail(filePath)

    val part1 = minPartBytes(1.toByte)
    val part2 = minPartBytes(2.toByte)
    val part3 = Array.fill[Byte](123)(3.toByte)

    uploadPart(filePath, 3, part3).getStatus shouldEqual 200
    uploadPart(filePath, 1, part1).getStatus shouldEqual 200
    uploadPart(filePath, 2, part2).getStatus shouldEqual 200

    // A part's row holds the SHA-256 of the part as it was written.
    fetchPartRows(uploadId).sortBy(_.getPartNumber).map(_.getEtag) shouldEqual
      Seq(part1, part2, part3).map(part => hex(sha256OfChunks(Seq(part))))

    finishUpload(filePath).getStatus shouldEqual 200
    sha256OfFile(stagedFile(datasetFolders, multipartDataset.did, filePath)).toSeq shouldEqual
      sha256OfChunks(Seq(part1, part2, part3)).toSeq
    // Its file was staged: it is no upload any more.
    unfinishedUploads(datasetFolders, multipartDataset.did) should not contain uploadId
  }

  it should "reject null/empty filePath param early without depending on error text" in {
    val httpHeaders = mkHeaders(1L)

    val ex1 = intercept[BadRequestException] {
      datasetResource.uploadPart(
        ownerUser.getEmail,
        multipartDataset.name,
        null,
        1,
        new ByteArrayInputStream(Array.emptyByteArray),
        httpHeaders,
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex1, 400)

    val ex2 = intercept[BadRequestException] {
      datasetResource.uploadPart(
        ownerUser.getEmail,
        multipartDataset.name,
        "",
        1,
        new ByteArrayInputStream(Array.emptyByteArray),
        httpHeaders,
        multipartOwnerSessionUser
      )
    }
    assertStatus(ex2, 400)
  }

  it should "reject invalid partNumber (< 1) and partNumber > requested" in {
    val filePath = uniqueFilePath("part-bad-pn")
    initUpload(filePath, numParts = 2)

    assertStatus(
      intercept[BadRequestException] {
        uploadPart(filePath, partNumber = 0, bytes = tinyBytes(1.toByte))
      },
      400
    )

    assertStatus(
      intercept[BadRequestException] {
        uploadPart(filePath, partNumber = 3, bytes = minPartBytes(2.toByte))
      },
      400
    )
  }

  it should "reject a non-final part smaller than the minimum size (without checking message)" in {
    val filePath = uniqueFilePath("part-too-small-nonfinal")
    initUpload(filePath, numParts = 2)

    val ex = intercept[BadRequestException] {
      uploadPart(filePath, partNumber = 1, bytes = tinyBytes(1.toByte))
    }
    assertStatus(ex, 400)

    val uploadId = fetchUploadIdOrFail(filePath)
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""
  }

  it should "upload a part successfully and persist its ETag into DATASET_UPLOAD_SESSION_PART" in {
    val filePath = uniqueFilePath("part-happy-db")
    initUpload(filePath, numParts = 2)

    val uploadId = fetchUploadIdOrFail(filePath)
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""

    val bytes = minPartBytes(7.toByte)
    uploadPart(filePath, partNumber = 1, bytes = bytes).getStatus shouldEqual 200

    val after = fetchPartRows(uploadId).find(_.getPartNumber == 1).get
    after.getEtag should not equal ""
  }

  it should "allow retrying the same part sequentially (no duplicates, etag ends non-empty)" in {
    val filePath = uniqueFilePath("part-retry")
    initUpload(filePath, numParts = 2)
    val uploadId = fetchUploadIdOrFail(filePath)

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 1, minPartBytes(2.toByte)).getStatus shouldEqual 200

    val rows = fetchPartRows(uploadId).filter(_.getPartNumber == 1)
    rows.size shouldEqual 1
    rows.head.getEtag should not equal ""
  }

  it should "apply per-part locking: return 409 if that part row is locked by another uploader" in {
    val filePath = uniqueFilePath("part-lock")
    initUpload(filePath, numParts = 2)
    val uploadId = fetchUploadIdOrFail(filePath)

    val connection = newRawConnection()
    connection.setAutoCommit(false)

    try {
      val locking = DSL.using(connection, SQLDialect.POSTGRES)
      locking
        .selectFrom(DATASET_UPLOAD_SESSION_PART)
        .where(
          DATASET_UPLOAD_SESSION_PART.UPLOAD_ID
            .eq(uploadId)
            .and(DATASET_UPLOAD_SESSION_PART.PART_NUMBER.eq(1))
        )
        .forUpdate()
        .fetchOne()

      val ex = intercept[WebApplicationException] {
        uploadPart(filePath, 1, minPartBytes(1.toByte))
      }
      assertStatus(ex, 409)
    } finally {
      connection.rollback()
      connection.close()
    }

    uploadPart(filePath, 1, minPartBytes(3.toByte)).getStatus shouldEqual 200
  }

  it should "not block other parts: locking part 1 does not prevent uploading part 2" in {
    val filePath = uniqueFilePath("part-lock-other-part")
    initUpload(filePath, numParts = 2)
    val uploadId = fetchUploadIdOrFail(filePath)

    val connection = newRawConnection()
    connection.setAutoCommit(false)

    try {
      val locking = DSL.using(connection, SQLDialect.POSTGRES)
      locking
        .selectFrom(DATASET_UPLOAD_SESSION_PART)
        .where(
          DATASET_UPLOAD_SESSION_PART.UPLOAD_ID
            .eq(uploadId)
            .and(DATASET_UPLOAD_SESSION_PART.PART_NUMBER.eq(1))
        )
        .forUpdate()
        .fetchOne()

      uploadPart(filePath, 2, tinyBytes(9.toByte)).getStatus shouldEqual 200
    } finally {
      connection.rollback()
      connection.close()
    }
  }

  it should "reject uploadPart when caller lacks WRITE access" in {
    val filePath = uniqueFilePath("part-forbidden")
    initUpload(filePath, numParts = 2)

    val ex = intercept[ForbiddenException] {
      uploadPart(filePath, 1, minPartBytes(1.toByte), user = multipartNoWriteSessionUser)
    }
    assertStatus(ex, 403)
  }

  "multipart-upload/part" should "treat retries as idempotent once ETag is set (no overwrite on second call)" in {
    val filePath = uniqueFilePath("part-idempotent")
    initUpload(
      filePath,
      numParts = 1,
      lastPartBytes = 16,
      partSizeBytes = 16
    ).getStatus shouldEqual 200

    val uploadId = fetchUploadIdOrFail(filePath)

    val n = 16
    val bytes1: Array[Byte] = Array.tabulate[Byte](n)(i => (i + 1).toByte)
    // Other bytes under the same number: a part that was written is not written again.
    val bytes2: Array[Byte] = Array.tabulate[Byte](n)(i => (n - i).toByte)

    uploadPart(filePath, 1, bytes1).getStatus shouldEqual 200
    val etag1 = fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag

    uploadPart(filePath, 1, bytes2).getStatus shouldEqual 200
    val etag2 = fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag

    etag2 shouldEqual etag1
    etag1 shouldEqual hex(sha256OfChunks(Seq(bytes1)))

    finishUpload(filePath).getStatus shouldEqual 200

    stagedBytes(datasetFolders, multipartDataset.did, filePath).map(_.toSeq) shouldBe
      Some(bytes1.toSeq)
  }

  // ---------------------------------------------------------------------------
  // FINISH TESTS
  // ---------------------------------------------------------------------------
  "multipart-upload?type=finish" should "reject finish if init was not called" in {
    val filePath = uniqueFilePath("finish-no-init")
    val ex = intercept[NotFoundException] { finishUpload(filePath) }
    assertStatus(ex, 404)
  }

  it should "not stage an oversized upload if the max upload size is tightened before finish" in {
    val filePath = uniqueFilePath("finish-max-tightened")
    val twoMiB: Long = 2L * 1024L * 1024L

    // Allow init + part upload under a higher limit.
    setMaxUploadMiB(3) // 3 MiB
    datasetResource
      .multipartUpload(
        "init",
        ownerUser.getEmail,
        multipartDataset.name,
        urlEnc(filePath),
        Optional.of(java.lang.Long.valueOf(twoMiB)),
        Optional.of(java.lang.Long.valueOf(twoMiB)),
        Optional.empty(),
        multipartOwnerSessionUser
      )
      .getStatus shouldEqual 200

    uploadPart(filePath, 1, Array.fill[Byte](twoMiB.toInt)(7.toByte)).getStatus shouldEqual 200

    // Tighten the limit just before finish.
    setMaxUploadMiB(1) // 1 MiB

    val ex = intercept[WebApplicationException] {
      finishUpload(filePath) // this now THROWS 413 (doesn't return Response)
    }
    ex.getResponse.getStatus shouldEqual 413

    // An oversized file is not staged.
    stagedBytes(datasetFolders, multipartDataset.did, filePath) shouldBe None

    // Session still available, with its file: the client aborts it, or the limit is raised
    // and the same finish goes through.
    val uploadId = fetchUploadIdOrFail(filePath)
    unfinishedUploads(datasetFolders, multipartDataset.did) should contain(uploadId)

    setMaxUploadMiB(3)
    finishUpload(filePath).getStatus shouldEqual 200
    stagedBytes(datasetFolders, multipartDataset.did, filePath).map(_.length) shouldBe
      Some(twoMiB.toInt)
    unfinishedUploads(datasetFolders, multipartDataset.did) should not contain uploadId
  }

  it should "reject finish when no parts were uploaded (all placeholders empty) without checking messages" in {
    val filePath = uniqueFilePath("finish-no-parts")
    initUpload(filePath, numParts = 2)

    val ex = intercept[WebApplicationException] { finishUpload(filePath) }
    assertStatus(ex, 409)

    fetchSession(filePath) should not be null
  }

  it should "reject finish when some parts are missing (etag empty treated as missing)" in {
    val filePath = uniqueFilePath("finish-missing")
    initUpload(filePath, numParts = 3)

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200

    val ex = intercept[WebApplicationException] { finishUpload(filePath) }
    assertStatus(ex, 409)

    val uploadId = fetchUploadIdOrFail(filePath)
    fetchPartRows(uploadId).find(_.getPartNumber == 2).get.getEtag shouldEqual ""
    fetchPartRows(uploadId).find(_.getPartNumber == 3).get.getEtag shouldEqual ""
  }

  it should "reject finish when extra part rows exist in DB (bypass endpoint) without checking messages" in {
    val filePath = uniqueFilePath("finish-extra-db")
    initUpload(filePath, numParts = 2)

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(2.toByte)).getStatus shouldEqual 200

    val sessionRecord = fetchSession(filePath)
    val uploadId = sessionRecord.getUploadId

    getDSLContext
      .insertInto(DATASET_UPLOAD_SESSION_PART)
      .set(DATASET_UPLOAD_SESSION_PART.UPLOAD_ID, uploadId)
      .set(DATASET_UPLOAD_SESSION_PART.PART_NUMBER, Integer.valueOf(3))
      .set(DATASET_UPLOAD_SESSION_PART.ETAG, "bogus-etag")
      .execute()

    val ex = intercept[WebApplicationException] { finishUpload(filePath) }
    assertStatus(ex, 500)

    fetchSession(filePath) should not be null
    fetchPartRows(uploadId).nonEmpty shouldEqual true
  }

  it should "finish successfully when all parts have non-empty etags; delete session + part rows" in {
    val filePath = uniqueFilePath("finish-happy")
    initUpload(filePath, numParts = 3)

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, minPartBytes(2.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 3, tinyBytes(3.toByte)).getStatus shouldEqual 200

    val uploadId = fetchUploadIdOrFail(filePath)

    val resp = finishUpload(filePath)
    resp.getStatus shouldEqual 200

    fetchSession(filePath) shouldBe null
    fetchPartRows(uploadId) shouldBe empty
  }

  it should "be idempotent-ish: second finish should return NotFound after successful finish" in {
    val filePath = uniqueFilePath("finish-twice")
    initUpload(filePath, numParts = 1)
    uploadPart(filePath, 1, tinyBytes(1.toByte)).getStatus shouldEqual 200

    finishUpload(filePath).getStatus shouldEqual 200

    val ex = intercept[NotFoundException] { finishUpload(filePath) }
    assertStatus(ex, 404)
  }

  it should "reject finish when caller lacks WRITE access" in {
    val filePath = uniqueFilePath("finish-forbidden")
    initUpload(filePath, numParts = 1)
    uploadPart(filePath, 1, tinyBytes(1.toByte)).getStatus shouldEqual 200

    val ex = intercept[ForbiddenException] {
      finishUpload(filePath, user = multipartNoWriteSessionUser)
    }
    assertStatus(ex, 403)
  }

  it should "return 409 CONFLICT if the session row is locked by another finalizer/aborter" in {
    val filePath = uniqueFilePath("finish-lock-race")
    initUpload(filePath, numParts = 1)
    uploadPart(filePath, 1, tinyBytes(1.toByte)).getStatus shouldEqual 200

    val connection = newRawConnection()
    connection.setAutoCommit(false)

    try {
      val locking = DSL.using(connection, SQLDialect.POSTGRES)
      locking
        .selectFrom(DATASET_UPLOAD_SESSION)
        .where(
          DATASET_UPLOAD_SESSION.UID
            .eq(ownerUser.getUid)
            .and(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
            .and(DATASET_UPLOAD_SESSION.FILE_PATH.eq(filePath))
        )
        .forUpdate()
        .fetchOne()

      val ex = intercept[WebApplicationException] { finishUpload(filePath) }
      assertStatus(ex, 409)
    } finally {
      connection.rollback()
      connection.close()
    }
  }

  // ---------------------------------------------------------------------------
  // ABORT TESTS
  // ---------------------------------------------------------------------------
  "multipart-upload?type=abort" should "reject abort if init was not called" in {
    val filePath = uniqueFilePath("abort-no-init")
    val ex = intercept[NotFoundException] { abortUpload(filePath) }
    assertStatus(ex, 404)
  }

  it should "abort successfully; delete session + part rows" in {
    val filePath = uniqueFilePath("abort-happy")
    initUpload(filePath, numParts = 2)
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200

    val uploadId = fetchUploadIdOrFail(filePath)

    abortUpload(filePath).getStatus shouldEqual 200

    fetchSession(filePath) shouldBe null
    fetchPartRows(uploadId) shouldBe empty
  }

  it should "reject abort when caller lacks WRITE access" in {
    val filePath = uniqueFilePath("abort-forbidden")
    initUpload(filePath, numParts = 1)

    val ex = intercept[ForbiddenException] {
      abortUpload(filePath, user = multipartNoWriteSessionUser)
    }
    assertStatus(ex, 403)
  }

  it should "return 409 CONFLICT if the session row is locked by another finalizer/aborter" in {
    val filePath = uniqueFilePath("abort-lock-race")
    initUpload(filePath, numParts = 1)

    val connection = newRawConnection()
    connection.setAutoCommit(false)

    try {
      val locking = DSL.using(connection, SQLDialect.POSTGRES)
      locking
        .selectFrom(DATASET_UPLOAD_SESSION)
        .where(
          DATASET_UPLOAD_SESSION.UID
            .eq(ownerUser.getUid)
            .and(DATASET_UPLOAD_SESSION.DID.eq(multipartDataset.did))
            .and(DATASET_UPLOAD_SESSION.FILE_PATH.eq(filePath))
        )
        .forUpdate()
        .fetchOne()

      val ex = intercept[WebApplicationException] { abortUpload(filePath) }
      assertStatus(ex, 409)
    } finally {
      connection.rollback()
      connection.close()
    }
  }

  it should "be consistent: abort after finish should return NotFound" in {
    val filePath = uniqueFilePath("abort-after-finish")
    initUpload(filePath, numParts = 1)
    uploadPart(filePath, 1, tinyBytes(1.toByte)).getStatus shouldEqual 200

    finishUpload(filePath).getStatus shouldEqual 200

    val ex = intercept[NotFoundException] { abortUpload(filePath) }
    assertStatus(ex, 404)
  }

  // ---------------------------------------------------------------------------
  // FAILURE / RESILIENCE (still unit tests; simulated failures)
  // ---------------------------------------------------------------------------
  "multipart upload implementation" should "release locks and keep DB consistent if the incoming stream fails mid-upload (simulated network drop)" in {
    val filePath = uniqueFilePath("netfail-upload-stream")
    initUpload(filePath, numParts = 2).getStatus shouldEqual 200
    val uploadId = fetchUploadIdOrFail(filePath)

    val payload = minPartBytes(5.toByte)

    val flaky = new InputStream {
      private var pos = 0
      override def read(): Int = {
        if (pos >= 1024) throw new IOException("simulated network drop")
        val b = payload(pos) & 0xff
        pos += 1
        b
      }
    }

    intercept[Throwable] {
      uploadPartWithStream(
        filePath,
        partNumber = 1,
        stream = flaky,
        contentLength = payload.length.toLong
      )
    }

    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""

    uploadPart(filePath, 1, payload).getStatus shouldEqual 200
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag should not equal ""
  }

  it should "not delete session/parts if the finish fails (the upload's file does not hold what its rows say)" in {
    val filePath = uniqueFilePath("netfail-finish")
    initUpload(filePath, numParts = 2).getStatus shouldEqual 200

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(2.toByte)).getStatus shouldEqual 200

    val uploadId = fetchUploadIdOrFail(filePath)

    // The rows say that both parts were written, and the file holds a few bytes.
    Files.write(uploadFile(datasetFolders, multipartDataset.did, uploadId), tinyBytes(9.toByte, 16))

    val ex = intercept[WebApplicationException] { finishUpload(filePath) }
    assertStatus(ex, 500)
    ex.getMessage should include("Upload session does not match its file")
    ex.getMessage should include("Restart the upload")

    fetchSession(filePath) should not be null
    fetchPartRows(uploadId).nonEmpty shouldEqual true
    stagedBytes(datasetFolders, multipartDataset.did, filePath) shouldBe None
  }

  it should "allow abort + re-init after part 1 succeeded but part 2 drops mid-flight; then complete successfully" in {
    val filePath = uniqueFilePath("reinit-after-part2-drop")

    initUpload(filePath, numParts = 2, lastPartBytes = 1024 * 1024).getStatus shouldEqual 200
    val uploadId1 = fetchUploadIdOrFail(filePath)

    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200

    val bytesPart2 = Array.fill[Byte](1024 * 1024)(2.toByte)
    intercept[Throwable] {
      uploadPartWithStream(
        filePath,
        partNumber = 2,
        stream = flakyStream(bytesPart2, failAfterBytes = 4096),
        contentLength = bytesPart2.length.toLong
      )
    }

    abortUpload(filePath).getStatus shouldEqual 200
    fetchSession(filePath) shouldBe null
    fetchPartRows(uploadId1) shouldBe empty

    initUpload(filePath, numParts = 2, lastPartBytes = 123).getStatus shouldEqual 200
    uploadPart(filePath, 1, minPartBytes(3.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(4.toByte, n = 123)).getStatus shouldEqual 200
    finishUpload(filePath).getStatus shouldEqual 200
    fetchSession(filePath) shouldBe null
  }

  it should "allow re-upload after failures: (1) part1 drop, (2) part2 drop, (3) finalize failure; each followed by abort + re-init + success" in {
    def abortAndAssertClean(filePath: String, uploadId: String): Unit = {
      abortUpload(filePath).getStatus shouldEqual 200
      fetchSession(filePath) shouldBe null
      fetchPartRows(uploadId) shouldBe empty
      unfinishedUploads(datasetFolders, multipartDataset.did) should not contain uploadId
    }

    def reinitAndFinishHappy(filePath: String): Unit = {
      initUpload(filePath, numParts = 2, lastPartBytes = 321).getStatus shouldEqual 200
      uploadPart(filePath, 1, minPartBytes(7.toByte)).getStatus shouldEqual 200
      uploadPart(filePath, 2, tinyBytes(8.toByte, n = 321)).getStatus shouldEqual 200
      finishUpload(filePath).getStatus shouldEqual 200
      fetchSession(filePath) shouldBe null
      // What is staged is what the upload after the failure sent, and nothing of the one before.
      stagedBytes(datasetFolders, multipartDataset.did, filePath).map(_.toSeq) shouldBe
        Some((minPartBytes(7.toByte) ++ tinyBytes(8.toByte, n = 321)).toSeq)
    }

    withClue("scenario (1): part1 mid-flight drop") {
      val filePath = uniqueFilePath("reupload-part1-drop")
      initUpload(filePath, numParts = 2).getStatus shouldEqual 200
      val uploadId = fetchUploadIdOrFail(filePath)

      val p1 = minPartBytes(5.toByte)
      intercept[Throwable] {
        uploadPartWithStream(
          filePath,
          partNumber = 1,
          stream = flakyStream(p1, failAfterBytes = 4096),
          contentLength = p1.length.toLong
        )
      }

      fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""

      abortAndAssertClean(filePath, uploadId)
      reinitAndFinishHappy(filePath)
    }

    withClue("scenario (2): part2 mid-flight drop") {
      val filePath = uniqueFilePath("reupload-part2-drop")
      initUpload(filePath, numParts = 2, lastPartBytes = 1024 * 1024).getStatus shouldEqual 200
      val uploadId = fetchUploadIdOrFail(filePath)

      uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
      val bytesPart2 = Array.fill[Byte](1024 * 1024)(2.toByte)
      intercept[Throwable] {
        uploadPartWithStream(
          filePath,
          partNumber = 2,
          stream = flakyStream(bytesPart2, failAfterBytes = 4096),
          contentLength = bytesPart2.length.toLong
        )
      }

      abortAndAssertClean(filePath, uploadId)
      reinitAndFinishHappy(filePath)
    }

    withClue("scenario (3): finalize failure then re-upload") {
      val filePath = uniqueFilePath("reupload-finalize-fail")
      initUpload(filePath, numParts = 2).getStatus shouldEqual 200

      uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
      uploadPart(filePath, 2, tinyBytes(2.toByte)).getStatus shouldEqual 200

      val uploadId = fetchUploadIdOrFail(filePath)
      // The upload's file is cut short behind the service: it no longer holds what its rows
      // say, so the finish is refused.
      Files.write(
        uploadFile(datasetFolders, multipartDataset.did, uploadId),
        tinyBytes(9.toByte, 16)
      )

      intercept[Throwable] { finishUpload(filePath) }
      fetchSession(filePath) should not be null
      fetchPartRows(uploadId).nonEmpty shouldEqual true
      stagedBytes(datasetFolders, multipartDataset.did, filePath) shouldBe None

      abortAndAssertClean(filePath, uploadId)
      reinitAndFinishHappy(filePath)
    }
  }

  // ---------------------------------------------------------------------------
  // CORRUPTION CHECKS
  // ---------------------------------------------------------------------------
  it should "upload without corruption (sha256 matches final object)" in {
    val filePath = uniqueFilePath("sha256-positive")
    initUpload(filePath, numParts = 3, lastPartBytes = 123).getStatus shouldEqual 200

    val part1 = minPartBytes(1.toByte)
    val part2 = minPartBytes(2.toByte)
    val part3 = Array.fill[Byte](123)(3.toByte)

    uploadPart(filePath, 1, part1).getStatus shouldEqual 200
    uploadPart(filePath, 2, part2).getStatus shouldEqual 200
    uploadPart(filePath, 3, part3).getStatus shouldEqual 200

    finishUpload(filePath).getStatus shouldEqual 200

    val expected = sha256OfChunks(Seq(part1, part2, part3))

    val got = sha256OfFile(stagedFile(datasetFolders, multipartDataset.did, filePath))
    got.toSeq shouldEqual expected.toSeq
  }

  it should "detect corruption (sha256 mismatch when a part is altered)" in {
    val filePath = uniqueFilePath("sha256-negative")
    initUpload(filePath, numParts = 3, lastPartBytes = 123).getStatus shouldEqual 200

    val part1 = minPartBytes(1.toByte)
    val part2 = minPartBytes(2.toByte)
    val part3 = Array.fill[Byte](123)(3.toByte)

    val intendedHash = sha256OfChunks(Seq(part1, part2, part3))

    val part2corrupt = part2.clone()
    part2corrupt(0) = (part2corrupt(0) ^ 0x01).toByte

    uploadPart(filePath, 1, part1).getStatus shouldEqual 200
    uploadPart(filePath, 2, part2corrupt).getStatus shouldEqual 200
    uploadPart(filePath, 3, part3).getStatus shouldEqual 200

    finishUpload(filePath).getStatus shouldEqual 200

    val gotHash = sha256OfFile(stagedFile(datasetFolders, multipartDataset.did, filePath))
    gotHash.toSeq should not equal intendedHash.toSeq

    val corruptHash = sha256OfChunks(Seq(part1, part2corrupt, part3))
    gotHash.toSeq shouldEqual corruptHash.toSeq
  }

  // ---------------------------------------------------------------------------
  // STRESS / SOAK TESTS (tagged)
  // ---------------------------------------------------------------------------
  it should "survive 2 concurrent multipart uploads (fan-out)" taggedAs (StressMultipart, Slow) in {
    val parallelUploads = 2
    val maxParts = 2

    def oneUpload(i: Int): Future[Unit] =
      Future {
        val filePath = uniqueFilePath(s"stress-$i")
        val numParts = 2 + Random.nextInt(maxParts - 1)

        initUpload(filePath, numParts, lastPartBytes = 1024).getStatus shouldEqual 200

        val sharedMin = minPartBytes((i % 127).toByte)
        val partFuts = (1 to numParts).map { partN =>
          Future {
            val bytes =
              if (partN < numParts) sharedMin
              else tinyBytes((partN % 127).toByte, n = 1024)
            uploadPart(filePath, partN, bytes).getStatus shouldEqual 200
          }
        }

        Await.result(Future.sequence(partFuts), 60.seconds)

        finishUpload(filePath).getStatus shouldEqual 200
        fetchSession(filePath) shouldBe null
      }

    val all = Future.sequence((1 to parallelUploads).map(oneUpload))
    Await.result(all, 180.seconds)
  }

  it should "throttle concurrent uploads of the SAME part via per-part locks" taggedAs (StressMultipart, Slow) in {
    val filePath = uniqueFilePath("stress-same-part")
    initUpload(filePath, numParts = 2).getStatus shouldEqual 200

    val contenders = 2
    val barrier = new CyclicBarrier(contenders)

    def tryUploadStatus(): Future[Int] =
      Future {
        barrier.await()
        try {
          uploadPart(filePath, 1, minPartBytes(7.toByte)).getStatus
        } catch {
          case e: WebApplicationException => e.getResponse.getStatus
        }
      }

    val statuses =
      Await.result(Future.sequence((1 to contenders).map(_ => tryUploadStatus())), 60.seconds)

    statuses.foreach { s => s should (be(200) or be(409)) }
    statuses.count(_ == 200) should be >= 1

    val uploadId = fetchUploadIdOrFail(filePath)
    val part1 = fetchPartRows(uploadId).find(_.getPartNumber == 1).get
    part1.getEtag.trim should not be ""
  }

  // ===========================================================================
  // Cover Image Tests
  // ===========================================================================

  "updateDatasetCoverImage" should "reject path traversal attempts" in {
    val maliciousPaths = Seq(
      "../../../etc/passwd",
      "v1/../../secret.txt",
      "../escape.jpg"
    )

    maliciousPaths.foreach { path =>
      val request = CoverImageUtils.CoverImageRequest(path)

      assertThrows[BadRequestException] {
        datasetResource.updateDatasetCoverImage(
          baseDataset.did,
          request,
          sessionUser
        )
      }
    }
  }

  it should "reject absolute paths" in {
    val absolutePaths = Seq(
      "/etc/passwd",
      "/var/log/system.log"
    )

    absolutePaths.foreach { path =>
      val request = CoverImageUtils.CoverImageRequest(path)

      assertThrows[BadRequestException] {
        datasetResource.updateDatasetCoverImage(
          baseDataset.did,
          request,
          sessionUser
        )
      }
    }
  }

  it should "reject invalid file types" in {
    val invalidPaths = Seq(
      "v1/script.js",
      "v1/document.pdf",
      "v1/data.csv"
    )

    invalidPaths.foreach { path =>
      val request = CoverImageUtils.CoverImageRequest(path)

      assertThrows[BadRequestException] {
        datasetResource.updateDatasetCoverImage(
          baseDataset.did,
          request,
          sessionUser
        )
      }
    }
  }

  it should "reject empty or null cover image path" in {
    assertThrows[BadRequestException] {
      datasetResource.updateDatasetCoverImage(
        baseDataset.did,
        CoverImageUtils.CoverImageRequest(""),
        sessionUser
      )
    }

    assertThrows[BadRequestException] {
      datasetResource.updateDatasetCoverImage(
        baseDataset.did,
        CoverImageUtils.CoverImageRequest(null),
        sessionUser
      )
    }
  }

  it should "reject when user lacks WRITE access" in {
    val request = CoverImageUtils.CoverImageRequest("v1/cover.jpg")

    assertThrows[ForbiddenException] {
      datasetResource.updateDatasetCoverImage(
        baseDataset.did,
        request,
        sessionUser2
      )
    }
  }

  it should "set cover image successfully" in {
    testDatasetVersion

    val request = CoverImageUtils.CoverImageRequest(testCoverImagePath)
    val response = datasetResource.updateDatasetCoverImage(
      baseDataset.did,
      request,
      sessionUser
    )

    response.getStatus shouldEqual 200

    val updated = storedDataset(baseDataset.did)
    updated.coverImage shouldEqual testCoverImagePath
  }

  "getDatasetCover" should "reject private dataset cover for anonymous users" in {
    setBaseDataset(isPublic = false, coverImage = "v1/cover.jpg")

    assertThrows[ForbiddenException] {
      datasetResource.getDatasetCover(baseDataset.did, Optional.empty())
    }
  }

  it should "reject private dataset cover for users without access" in {
    setBaseDataset(isPublic = false, coverImage = "v1/cover.jpg")

    assertThrows[ForbiddenException] {
      datasetResource.getDatasetCover(baseDataset.did, Optional.of(sessionUser2))
    }
  }

  it should "return 404 when no cover image is set" in {
    setBaseDataset(isPublic = true, coverImage = null)

    assertThrows[NotFoundException] {
      datasetResource.getDatasetCover(baseDataset.did, Optional.of(sessionUser))
    }
  }

  it should "get cover image successfully with 307 redirect" in {
    testDatasetVersion

    setBaseDataset(isPublic = true, coverImage = testCoverImagePath)

    val response = datasetResource.getDatasetCover(
      baseDataset.did,
      Optional.empty()
    )

    response.getStatus shouldEqual 307
    response.getHeaderString("Location") should not be null
  }

  "getDatasetCoverUrl" should "return presigned url for owner of private dataset" in {
    testDatasetVersion

    setBaseDataset(isPublic = false, coverImage = testCoverImagePath)

    val response = datasetResource.getDatasetCoverUrl(
      baseDataset.did,
      Optional.of(sessionUser)
    )

    response.getStatus shouldEqual 200
    Option(entityAsScalaMap(response)("url")) shouldBe defined
  }

  it should "reject private dataset cover for users without access" in {
    setBaseDataset(isPublic = false, coverImage = "v1/cover.jpg")

    assertThrows[ForbiddenException] {
      datasetResource.getDatasetCoverUrl(baseDataset.did, Optional.of(sessionUser2))
    }
  }

  it should "return null url when no cover image is set" in {
    setBaseDataset(isPublic = true, coverImage = null)

    val response = datasetResource.getDatasetCoverUrl(
      baseDataset.did,
      Optional.of(sessionUser)
    )

    response.getStatus shouldEqual 200
    Option(entityAsScalaMap(response)("url")) shouldBe empty
  }

  "An upload whose file is gone" should "answer its finish with 500 and say to restart, and be aborted as any other" in {
    val filePath = uniqueFilePath("lost-upload-finish")

    initUpload(filePath, 2).getStatus shouldEqual 200
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(2.toByte)).getStatus shouldEqual 200

    val uploadId = fetchUploadIdOrFail(filePath)
    Files.delete(uploadFile(datasetFolders, multipartDataset.did, uploadId))

    val ex = intercept[WebApplicationException] {
      finishUpload(filePath)
    }

    ex.getResponse.getStatus shouldEqual 500
    ex.getMessage should include("Upload session has lost its file. Restart the upload.")
    stagedBytes(datasetFolders, multipartDataset.did, filePath) shouldBe None

    // The session is still there to abort, and aborting one whose file is gone succeeds.
    fetchSession(filePath) should not be null
    abortUpload(filePath).getStatus shouldEqual 200
    fetchSession(filePath) shouldBe null
    fetchPartRows(uploadId) shouldBe empty
  }

  it should "answer a part with 404, and take the upload again after a restart" in {
    val filePath = uniqueFilePath("lost-upload-part")

    initUpload(filePath, 2).getStatus shouldEqual 200
    val uploadId = fetchUploadIdOrFail(filePath)
    Files.delete(uploadFile(datasetFolders, multipartDataset.did, uploadId))

    val ex = intercept[NotFoundException] { uploadPart(filePath, 1, minPartBytes(1.toByte)) }
    assertStatus(ex, 404)
    // Nothing was made in the lost file's place, and the part does not count as written.
    Files.exists(uploadFile(datasetFolders, multipartDataset.did, uploadId)) shouldBe false
    fetchPartRows(uploadId).find(_.getPartNumber == 1).get.getEtag shouldEqual ""

    // A restart gives the upload a new file.
    initUpload(filePath, 2, restart = Optional.of(java.lang.Boolean.TRUE)).getStatus shouldEqual 200
    fetchUploadIdOrFail(filePath) should not equal uploadId
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    uploadPart(filePath, 2, tinyBytes(2.toByte)).getStatus shouldEqual 200
    finishUpload(filePath).getStatus shouldEqual 200
    stagedBytes(datasetFolders, multipartDataset.did, filePath).map(_.length) shouldBe
      Some(MinNonFinalPartBytes + 1)
  }

  "abort" should "remove the file of the upload with its session" in {
    val filePath = uniqueFilePath("abort-removes-file")
    initUpload(filePath, 2).getStatus shouldEqual 200
    uploadPart(filePath, 1, minPartBytes(1.toByte)).getStatus shouldEqual 200
    val uploadId = fetchUploadIdOrFail(filePath)
    unfinishedUploads(datasetFolders, multipartDataset.did) should contain(uploadId)

    abortUpload(filePath).getStatus shouldEqual 200

    unfinishedUploads(datasetFolders, multipartDataset.did) should not contain uploadId
    stagedBytes(datasetFolders, multipartDataset.did, filePath) shouldBe None
  }

  "finish" should "refuse a file where a folder is staged, with a conflict, and keep the upload" in {
    val taken = s"finish-conflict-${System.nanoTime()}"
    stageFile(datasetFolders, multipartDataset.did, s"$taken/inner.bin", tinyBytes(1.toByte))
    initUpload(taken, numParts = 1, lastPartBytes = 8, partSizeBytes = 8).getStatus shouldEqual 200
    uploadPart(taken, 1, tinyBytes(2.toByte, 8)).getStatus shouldEqual 200

    val ex = intercept[WebApplicationException] { finishUpload(taken) }
    assertStatus(ex, 409)

    fetchSession(taken) should not be null
    stagedBytes(datasetFolders, multipartDataset.did, s"$taken/inner.bin").map(_.toSeq) shouldBe
      Some(tinyBytes(1.toByte).toSeq)
    // Once the folder's file is taken back, the same finish goes through.
    datasetResource
      .resetDatasetFileDiff(
        multipartDataset.did,
        urlEnc(s"$taken/inner.bin"),
        multipartOwnerSessionUser
      )
      .getStatus shouldEqual 200
    finishUpload(taken).getStatus shouldEqual 200
    stagedBytes(datasetFolders, multipartDataset.did, taken).map(_.length) shouldBe Some(8)
  }

  // ===========================================================================
  // A version of many files, in folders: what is staged, then what the version holds
  // ===========================================================================

  "A version of many files" should "list each of them as staged, then as a file of the version" in {
    val dataset = seedDataset(s"many-files-${System.nanoTime()}", ownerUser.getUid)
    val paths = (1 to 250).map(i => s"folder-${i % 7}/sub-${i % 3}/file-$i.txt").toList
    val bytes = paths.map(_.length.toLong).sum
    paths.foreach(path => stageFile(datasetFolders, dataset.did, path, text(path)))

    // before the version: each file is a staged change
    diffOf(dataset) should contain theSameElementsAs
      paths.map(path => (path, "added", Some(path.length.toLong)))

    // after it: each is a file of the version at its path, and nothing is staged
    val version = createVersion(dataset, null).datasetVersion
    version.getFileCount shouldBe paths.size
    version.getSizeBytes shouldBe bytes
    val nodes = datasetResource.retrieveDatasetVersionRootFileNodes(
      dataset.did,
      version.getDvid,
      sessionUser
    )
    filesIn(nodes.fileNodes).map(_.getFilePath) should contain theSameElementsAs
      paths.map(logicalPath(dataset, version.getName, _))
    nodes.size shouldBe bytes
    diffOf(dataset) shouldBe empty
  }

  // ===========================================================================
  // Public (anonymous) read path: presigned download, dataset read, file nodes
  // ===========================================================================

  /** Seeds a dataset owned by `ownerUser` plus a committed version holding `files`.
    * Each call gets its own repository and rows, so these tests never depend on
    * another test's uploads nor on a shared fixture's publicity being left in a
    * particular state.
    */
  private def seedDatasetWithVersion(
      prefix: String,
      files: Seq[(String, String)],
      isPublic: Boolean = true
  ): (DatasetEntry, DatasetVersion) = {
    val repositoryName =
      s"$prefix-${System.nanoTime()}-${Random.alphanumeric.take(6).mkString.toLowerCase}"

    val dataset = insertDataset(
      ownerUid = ownerUser.getUid,
      name = repositoryName,
      repositoryName = repositoryName,
      description = "dataset for public-read tests",
      isPublic = isPublic,
      isDownloadable = true
    )

    files.foreach {
      case (path, content) => stageFile(datasetFolders, dataset.did, path, text(content))
    }
    // The version holds what was staged: its folder, and the row that makes it a version.
    val version = publishDatasetVersion(getDSLContext, dataset.did, ownerUser.getUid, name = "v1")

    (dataset, version)
  }

  "getPublicPresignedUrl" should "hand an anonymous caller a link that downloads a public dataset's file" in {
    val (dataset, version) =
      seedDatasetWithVersion("public-presign", Seq("data/report.csv" -> "a,b"))

    val response = datasetResource.getPublicPresignedUrl(
      urlEnc(logicalPath(dataset, version.getName, "data/report.csv"))
    )

    // The link leads to this service, and names neither the caller nor where the file is.
    val link = linkIn(response)
    link should not include dataset.name
    link should not include "report.csv"
    new String(bodyOf(follow(link)), StandardCharsets.UTF_8) shouldBe "a,b"
  }

  it should "refuse an anonymous caller a private dataset's file" in {
    val (dataset, version) =
      seedDatasetWithVersion("public-presign-private", Seq("f.txt" -> "x"), isPublic = false)

    val ex = intercept[ForbiddenException] {
      datasetResource.getPublicPresignedUrl(urlEnc(logicalPath(dataset, version.getName, "f.txt")))
    }
    assertStatus(ex, 403)
  }

  it should "refuse a path that names a model" in {
    val (dataset, version) = seedDatasetWithVersion("public-presign-kind", Seq("f.txt" -> "x"))
    val asModel =
      logicalPath(dataset, version.getName, "f.txt").replaceFirst("/dataset/", "/model/")

    // No model has that owner and name: the path names nothing.
    assertStatus(
      intercept[NotFoundException](datasetResource.getPublicPresignedUrl(urlEnc(asModel))),
      404
    )
  }

  "getPresignedUrl" should "refuse a signed-in caller a dataset that is not shared with them" in {
    val (dataset, version) =
      seedDatasetWithVersion("presign-private", Seq("f.txt" -> "x"), isPublic = false)
    val path = urlEnc(logicalPath(dataset, version.getName, "f.txt"))

    assertStatus(
      intercept[ForbiddenException](datasetResource.getPresignedUrl(path, sessionUser2)),
      403
    )

    grantAccess(dataset.did, sessionUser2.getUid, PrivilegeEnum.READ)
    new String(
      bodyOf(follow(linkIn(datasetResource.getPresignedUrl(path, sessionUser2)))),
      StandardCharsets.UTF_8
    ) shouldBe "x"
  }

  "getPublicPresignedUrlWithS3" should "hand an anonymous caller a link that downloads a public dataset's file" in {
    val (dataset, version) =
      seedDatasetWithVersion("public-presign-s3", Seq("model.bin" -> "weights"))

    val response = datasetResource.getPublicPresignedUrlWithS3(
      urlEnc(logicalPath(dataset, version.getName, "model.bin"))
    )

    new String(bodyOf(follow(linkIn(response))), StandardCharsets.UTF_8) shouldBe "weights"
  }

  it should "decode a percent-encoded file path before resolving it" in {
    val filePath = "nested dir/a b.txt"
    val (dataset, version) =
      seedDatasetWithVersion("public-presign-enc", Seq(filePath -> "encoded"))

    // The encoded form differs from the raw path, so this only resolves if the
    // endpoint decodes the query parameter first.
    val raw = logicalPath(dataset, version.getName, filePath)
    val encoded = urlEnc(raw)
    encoded should not equal raw

    val response = datasetResource.getPublicPresignedUrlWithS3(encoded)

    new String(bodyOf(follow(linkIn(response))), StandardCharsets.UTF_8) shouldBe "encoded"
  }

  "getPublicDataset" should "return the dashboard dataset for a public dataset" in {
    val (dataset, _) = seedDatasetWithVersion("public-dataset", Seq("f.txt" -> "x"))

    val dashboard = datasetResource.getPublicDataset(dataset.did)

    dashboard.dataset.did shouldEqual dataset.did
    dashboard.dataset.name shouldEqual dataset.name
    dashboard.ownerEmail shouldEqual ownerUser.getEmail
    dashboard.isOwner shouldBe false
  }

  it should "refuse an anonymous read of a private dataset" in {
    val (dataset, _) =
      seedDatasetWithVersion("private-dataset", Seq("f.txt" -> "x"), isPublic = false)

    assertThrows[ForbiddenException] {
      datasetResource.getPublicDataset(dataset.did)
    }
  }

  "retrievePublicDatasetVersionRootFileNodes" should "return the version's nested file tree to an anonymous caller" in {
    val (dataset, version) = seedDatasetWithVersion(
      "public-nodes",
      Seq(
        "top.txt" -> "root file",
        "docs/readme.md" -> "docs",
        "docs/img/logo.png" -> "deeper",
        "data/train.csv" -> "data"
      )
    )

    val response =
      datasetResource.retrievePublicDatasetVersionRootFileNodes(dataset.did, version.getDvid)

    response.fileNodes.map(_.getName).toSet shouldEqual Set("top.txt", "docs", "data")

    // The tree is assembled rather than flattened: docs/ keeps its own children.
    val docs = response.fileNodes.find(_.getName == "docs").get
    docs.getChildren.map(_.getName).toSet shouldEqual Set("readme.md", "img")
    docs.getChildren
      .find(_.getName == "img")
      .get
      .getChildren
      .map(_.getName) shouldEqual List("logo.png")
  }

  it should "return 404 for a version of another dataset" in {
    val (publicDataset, _) = seedDatasetWithVersion("public-host", Seq("a.txt" -> "a"))
    val (_, otherVersion) =
      seedDatasetWithVersion("private-other", Seq("b.txt" -> "b"), isPublic = false)

    assertThrows[NotFoundException] {
      datasetResource.retrievePublicDatasetVersionRootFileNodes(
        publicDataset.did,
        otherVersion.getDvid
      )
    }
  }

  "retrieveDatasetVersionRootFileNodes" should "return 404 for a version of another dataset" in {
    val (dataset, _) = seedDatasetWithVersion("owner-host", Seq("a.txt" -> "a"), isPublic = false)
    val (_, otherVersion) =
      seedDatasetWithVersion("owner-other", Seq("b.txt" -> "b"), isPublic = false)

    assertThrows[NotFoundException] {
      datasetResource.retrieveDatasetVersionRootFileNodes(
        dataset.did,
        otherVersion.getDvid,
        sessionUser
      )
    }
    assertThrows[NotFoundException] {
      datasetResource.getDatasetVersionZip(dataset.did, otherVersion.getDvid, null, sessionUser)
    }
  }

  it should "return the same tree to the dataset's owner" in {
    val (dataset, version) =
      seedDatasetWithVersion("owner-nodes", Seq("a.txt" -> "1", "sub/b.txt" -> "2"))

    val response = datasetResource.retrieveDatasetVersionRootFileNodes(
      dataset.did,
      version.getDvid,
      sessionUser
    )

    response.fileNodes.map(_.getName).toSet shouldEqual Set("a.txt", "sub")
  }

  // Guards the resource-type prefix the file tree is rooted at. `FileResolver` dispatches on
  // that leading segment to choose the backing table, so a dataset tree must stay under
  // `/dataset/...` now that the builder takes the resource type as a parameter.
  "retrieveDatasetVersionRootFileNodes" should "root a dataset version's tree at the dataset prefix" in {
    val version = testDatasetVersion

    val response = datasetResource.retrieveDatasetVersionRootFileNodes(
      baseDataset.did,
      version.getDvid,
      sessionUser
    )

    response.fileNodes should not be empty
    response.size should be > 0L

    val file = response.fileNodes.find(_.getName == "test-cover.jpg").get
    file.getFilePath shouldBe
      s"/dataset/${ownerUser.getEmail}/${baseDataset.name}/${version.getName}/test-cover.jpg"
  }

  "retrieveLatestDatasetVersion" should "return the latest version rooted at the dataset prefix" in {
    testDatasetVersion

    val latest = datasetResource.retrieveLatestDatasetVersion(baseDataset.did, sessionUser)

    latest.datasetVersion.getName shouldBe "v1"
    latest.fileNodes.map(_.getName) should contain("test-cover.jpg")
    latest.fileNodes
      .find(_.getName == "test-cover.jpg")
      .get
      .getFilePath should startWith("/dataset/")
  }

  // ---------------------------------------------------------------------------
  // createDatasetVersion
  // ---------------------------------------------------------------------------

  // The state right after a user drops a file on "Create New Version": a dataset whose
  // repository holds one staged (uncommitted) file and no version row yet.
  private def seedDatasetWithStagedFile(prefix: String): DatasetEntry = {
    val dataset = seedDataset(s"$prefix-${System.nanoTime()}", ownerUser.getUid)
    stageContent(dataset, "staged.txt")
    dataset
  }

  private def stageContent(dataset: DatasetEntry, path: String): Unit =
    stageFile(datasetFolders, dataset.did, path, text("content"))

  private def createVersion(
      dataset: DatasetEntry,
      description: String
  ): DatasetResource.DashboardDatasetVersion =
    datasetResource.createDatasetVersion(description, dataset.did, sessionUser)

  // "v1 - " takes 5 of the 128 characters dataset_version.name allows.
  private val maxDescriptionLength = 128 - "v1 - ".length

  "createDatasetVersion" should "name versions by their number, followed by the description when given" in {
    val dataset = seedDatasetWithStagedFile("version-naming")

    createVersion(dataset, null).datasetVersion.getName shouldBe "v1"

    stageContent(dataset, "second.txt")
    createVersion(dataset, "second upload").datasetVersion.getName shouldBe "v2 - second upload"

    stageContent(dataset, "third.txt")
    createVersion(dataset, "").datasetVersion.getName shouldBe "v3"
  }

  it should "accept a description that makes the version name exactly 128 characters" in {
    val dataset = seedDatasetWithStagedFile("version-name-at-limit")

    val created = createVersion(dataset, "d" * maxDescriptionLength)

    created.datasetVersion.getName should have length 128
  }

  it should "reject a description that pushes the version name past 128 characters without committing" in {
    val dataset = seedDatasetWithStagedFile("version-name-too-long")

    val ex = intercept[WebApplicationException] {
      createVersion(dataset, "d" * (maxDescriptionLength + 1))
    }
    assertStatus(ex, 400)
    ex.getMessage should include("too long")

    // Nothing was committed: the file is still staged, so the dataset page keeps showing it
    // as a pending change.
    diffOf(dataset) shouldBe List(("staged.txt", "added", Some(7L)))

    // The user can fix the description and retry; no version row was created, so it is still v1.
    createVersion(dataset, "shorter").datasetVersion.getName shouldBe "v1 - shorter"
  }

  it should "count characters rather than UTF-16 code units against the 128 limit" in {
    val dataset = seedDatasetWithStagedFile("version-name-unicode")
    // U+1F600 is one character but two UTF-16 code units.
    val emoji = new String(Character.toChars(0x1f600))

    val ex = intercept[WebApplicationException] {
      createVersion(dataset, emoji * (maxDescriptionLength + 1))
    }
    assertStatus(ex, 400)
    ex.getMessage should include("129 characters")

    val name = createVersion(dataset, emoji * maxDescriptionLength).datasetVersion.getName
    name.codePointCount(0, name.length) shouldBe 128
  }

  it should "reject a version when there are no staged changes" in {
    val dataset = seedDatasetWithStagedFile("version-no-changes")
    createVersion(dataset, "first")

    val ex = intercept[WebApplicationException] {
      createVersion(dataset, "empty")
    }
    assertStatus(ex, 400)
    ex.getMessage should include("No changes detected in dataset")
    datasetResource.getDatasetVersionList(dataset.did, sessionUser) should have size 1
  }

  it should "reject a description containing a slash without committing" in {
    val dataset = seedDatasetWithStagedFile("version-slash")

    val ex = intercept[WebApplicationException] {
      createVersion(dataset, "2024/01 snapshot")
    }
    assertStatus(ex, 400)

    // Nothing was committed: the file is still staged and no version row exists, so the retry
    // with a usable description succeeds as the first version.
    diffOf(dataset) shouldBe List(("staged.txt", "added", Some(7L)))
    val retried = createVersion(dataset, "2024-01 snapshot")
    retried.datasetVersion.getName shouldBe "v1 - 2024-01 snapshot"
  }

  it should "record in the version's row what the version holds: the digest of its manifest, its files, its bytes" in {
    val dataset = seedDatasetWithStagedFile("version-row")
    stageFile(datasetFolders, dataset.did, "folder/second.txt", text("more"))

    val version = createVersion(dataset, null).datasetVersion

    val manifest = datasetFolders.manifest(dataset.did, version.getVno).get
    manifest.files.map(file => file.path -> file.size) shouldBe
      Seq("folder/second.txt" -> 4L, "staged.txt" -> 7L)
    version.getVno shouldBe 1
    version.getVersionHash shouldBe manifest.digest
    version.getFileCount shouldBe 2
    version.getSizeBytes shouldBe 11L
  }

  it should "answer with the files of the new version, and leave nothing staged" in {
    val dataset = seedDatasetWithStagedFile("version-answer")

    val created = createVersion(dataset, null)

    filesIn(created.fileNodes).map(_.getFilePath) shouldBe
      List(logicalPath(dataset, "v1", "staged.txt"))
    diffOf(dataset) shouldBe empty
    stagedBytes(datasetFolders, dataset.did, "staged.txt") shouldBe None
    // A published file is read, and written by no one.
    val published = datasetFolders.fileOf(dataset.did, 1, "staged.txt")
    new String(Files.readAllBytes(published), StandardCharsets.UTF_8) shouldBe "content"
    Files.isWritable(published) shouldBe false
  }

  it should "build a version on the one before: what was kept, what changed, and not what was removed" in {
    val dataset = seedDataset(s"version-next-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "kept.txt", text("kept"))
    stageFile(datasetFolders, dataset.did, "changed.txt", text("before"))
    stageFile(datasetFolders, dataset.did, "removed.txt", text("removed"))
    val first = createVersion(dataset, null).datasetVersion

    stageFile(datasetFolders, dataset.did, "changed.txt", text("after!"))
    stageFile(datasetFolders, dataset.did, "added.txt", text("added"))
    datasetResource
      .deleteDatasetFile(dataset.did, urlEnc("removed.txt"), sessionUser)
      .getStatus shouldEqual 200
    val second = createVersion(dataset, null).datasetVersion

    def filesOf(version: DatasetVersion): Map[String, String] =
      datasetFolders
        .manifest(dataset.did, version.getVno)
        .get
        .files
        .map { file =>
          val bytes =
            Files.readAllBytes(datasetFolders.fileOf(dataset.did, version.getVno, file.path))
          file.path -> new String(bytes, StandardCharsets.UTF_8)
        }
        .toMap
    filesOf(second) shouldBe Map(
      "added.txt" -> "added",
      "changed.txt" -> "after!",
      "kept.txt" -> "kept"
    )
    // The version before is as it was.
    filesOf(first) shouldBe
      Map("changed.txt" -> "before", "kept.txt" -> "kept", "removed.txt" -> "removed")
    second.getVno shouldBe 2
    second.getFileCount shouldBe 3
    second.getSizeBytes shouldBe 15L
    // A file that did not change is stored once: one file, under a name in each version.
    Files.isSameFile(
      datasetFolders.fileOf(dataset.did, 1, "kept.txt"),
      datasetFolders.fileOf(dataset.did, 2, "kept.txt")
    ) shouldBe true
    Files.isSameFile(
      datasetFolders.fileOf(dataset.did, 1, "changed.txt"),
      datasetFolders.fileOf(dataset.did, 2, "changed.txt")
    ) shouldBe false
  }

  it should "refuse a version in which a file would be where the version before has a folder" in {
    val dataset = seedDataset(s"version-conflict-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "data/part.csv", text("part"))
    createVersion(dataset, null)
    // The version before has the folder `data`, and a file by that name is staged for the next.
    stageFile(datasetFolders, dataset.did, "data", text("a file"))

    val ex = intercept[WebApplicationException] { createVersion(dataset, null) }
    assertStatus(ex, 409)
    datasetResource.getDatasetVersionList(dataset.did, sessionUser) should have size 1
    diffOf(dataset) shouldBe List(("data", "added", Some(6L)))

    // Leaving the folder's file out of the next version settles it, under the same number.
    datasetResource
      .deleteDatasetFile(dataset.did, urlEnc("data/part.csv"), sessionUser)
      .getStatus shouldEqual 200
    val second = createVersion(dataset, null).datasetVersion
    second.getVno shouldBe 2
    datasetFolders.manifest(dataset.did, 2).get.files.map(_.path) shouldBe Seq("data")
  }

  it should "refuse a caller who may not write the dataset, and make no version" in {
    val dataset = seedDatasetWithStagedFile("version-forbidden")
    grantAccess(dataset.did, sessionUser2.getUid, PrivilegeEnum.READ)

    assertThrows[ForbiddenException] {
      datasetResource.createDatasetVersion(null, dataset.did, sessionUser2)
    }

    datasetResource.getDatasetVersionList(dataset.did, sessionUser) shouldBe empty
    datasetFolders.manifest(dataset.did, 1) shouldBe None
    diffOf(dataset) shouldBe List(("staged.txt", "added", Some(7L)))
  }

  // ---------------------------------------------------------------------------
  // What is staged for the next version: the diff, taking a change back, leaving a file out
  // ---------------------------------------------------------------------------

  "getDatasetDiff" should "say what the next version would add, change and remove" in {
    val dataset = seedDataset(s"diff-${System.nanoTime()}", ownerUser.getUid)
    diffOf(dataset) shouldBe empty

    stageFile(datasetFolders, dataset.did, "changed.txt", text("before"))
    stageFile(datasetFolders, dataset.did, "removed.txt", text("removed"))
    diffOf(dataset) shouldBe
      List(("changed.txt", "added", Some(6L)), ("removed.txt", "added", Some(7L)))
    createVersion(dataset, null)
    diffOf(dataset) shouldBe empty

    stageFile(datasetFolders, dataset.did, "changed.txt", text("after!!"))
    stageFile(datasetFolders, dataset.did, "folder/added.txt", text("added"))
    datasetResource
      .deleteDatasetFile(dataset.did, urlEnc("removed.txt"), sessionUser)
      .getStatus shouldEqual 200

    diffOf(dataset) shouldBe List(
      ("changed.txt", "changed", Some(7L)),
      ("folder/added.txt", "added", Some(5L)),
      ("removed.txt", "removed", Some(7L))
    )
    datasetResource.getDatasetDiff(dataset.did, sessionUser).map(_.pathType).distinct shouldBe
      List("object")
  }

  it should "be read by whoever may read the dataset, and by no one else" in {
    val dataset = seedDataset(s"diff-access-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "a.txt", text("a"))

    assertStatus(intercept[ForbiddenException](diffOf(dataset, sessionUser2)), 403)

    grantAccess(dataset.did, sessionUser2.getUid, PrivilegeEnum.READ)
    diffOf(dataset, sessionUser2) shouldBe List(("a.txt", "added", Some(1L)))
  }

  "resetDatasetFileDiff" should "take back a staged file, a staged change and a staged removal" in {
    val dataset = seedDataset(s"reset-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "changed.txt", text("before"))
    stageFile(datasetFolders, dataset.did, "removed.txt", text("removed"))
    createVersion(dataset, null)
    stageFile(datasetFolders, dataset.did, "changed.txt", text("after"))
    stageFile(datasetFolders, dataset.did, "folder/added.txt", text("added"))
    datasetResource.deleteDatasetFile(dataset.did, urlEnc("removed.txt"), sessionUser)

    Seq("changed.txt", "folder/added.txt", "removed.txt").foreach { path =>
      datasetResource
        .resetDatasetFileDiff(dataset.did, urlEnc(path), sessionUser)
        .getStatus shouldEqual 200
    }

    diffOf(dataset) shouldBe empty
    // With nothing staged there is no next version, and the latest has the files it had.
    assertStatus(intercept[WebApplicationException](createVersion(dataset, null)), 400)
    datasetFolders.manifest(dataset.did, 1).get.files.map(_.path) shouldBe
      Seq("changed.txt", "removed.txt")
  }

  it should "answer 200 for a path nothing is staged at" in {
    val dataset = seedDataset(s"reset-nothing-${System.nanoTime()}", ownerUser.getUid)

    datasetResource
      .resetDatasetFileDiff(dataset.did, urlEnc("nothing.txt"), sessionUser)
      .getStatus shouldEqual 200
  }

  it should "refuse a caller who may not write the dataset, and a path that names no file" in {
    val dataset = seedDataset(s"reset-refused-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "a.txt", text("a"))
    grantAccess(dataset.did, sessionUser2.getUid, PrivilegeEnum.READ)

    assertStatus(
      intercept[ForbiddenException](
        datasetResource.resetDatasetFileDiff(dataset.did, urlEnc("a.txt"), sessionUser2)
      ),
      403
    )
    Seq(urlEnc("../a.txt"), urlEnc("/a.txt"), "", null).foreach { path =>
      assertStatus(
        intercept[BadRequestException](
          datasetResource.resetDatasetFileDiff(dataset.did, path, sessionUser)
        ),
        400
      )
    }
    diffOf(dataset) shouldBe List(("a.txt", "added", Some(1L)))
  }

  "deleteDatasetFile" should "take a staged file out of staging, and mark a published one as removed" in {
    val dataset = seedDataset(s"delete-file-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "published.txt", text("published"))
    createVersion(dataset, null)
    stageFile(datasetFolders, dataset.did, "staged.txt", text("staged"))

    datasetResource
      .deleteDatasetFile(dataset.did, urlEnc("staged.txt"), sessionUser)
      .getStatus shouldEqual 200
    diffOf(dataset) shouldBe empty

    datasetResource
      .deleteDatasetFile(dataset.did, urlEnc("published.txt"), sessionUser)
      .getStatus shouldEqual 200
    diffOf(dataset) shouldBe List(("published.txt", "removed", Some(9L)))
    // The published version keeps its file: a version never changes.
    Files.isRegularFile(datasetFolders.fileOf(dataset.did, 1, "published.txt")) shouldBe true
  }

  it should "answer 404 for a file that is neither staged nor in the latest version" in {
    val dataset = seedDataset(s"delete-file-missing-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "a.txt", text("a"))

    val ex = intercept[NotFoundException] {
      datasetResource.deleteDatasetFile(dataset.did, urlEnc("b.txt"), sessionUser)
    }
    assertStatus(ex, 404)
    diffOf(dataset) shouldBe List(("a.txt", "added", Some(1L)))
  }

  it should "refuse a caller who may not write the dataset, and a path that names no file" in {
    val dataset = seedDataset(s"delete-file-refused-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "a.txt", text("a"))
    grantAccess(dataset.did, sessionUser2.getUid, PrivilegeEnum.READ)

    assertStatus(
      intercept[ForbiddenException](
        datasetResource.deleteDatasetFile(dataset.did, urlEnc("a.txt"), sessionUser2)
      ),
      403
    )
    Seq(urlEnc("../a.txt"), urlEnc("folder/"), "", null).foreach { path =>
      assertStatus(
        intercept[BadRequestException](
          datasetResource.deleteDatasetFile(dataset.did, path, sessionUser)
        ),
        400
      )
    }
    diffOf(dataset) shouldBe List(("a.txt", "added", Some(1L)))
  }

  it should "refuse a change that waited for the dataset's row while the dataset was deleted" in {
    val dataset = seedDataset(s"delete-file-raced-${System.nanoTime()}", ownerUser.getUid)
    stageFile(datasetFolders, dataset.did, "a.txt", text("a"))
    val deleted = new CountDownLatch(1)
    val commit = new CountDownLatch(1)

    // Another request deletes the dataset: its rows are gone in a transaction that is open.
    val deleting = Future {
      getDSLContext.transaction { configuration =>
        Datasets.delete(DSL.using(configuration), dataset.did)
        deleted.countDown()
        commit.await(60, TimeUnit.SECONDS)
      }
    }
    deleted.await(60, TimeUnit.SECONDS) shouldBe true

    // The change may write the dataset as far as it can see, and waits for the dataset's row.
    val change = Future {
      datasetResource.deleteDatasetFile(dataset.did, urlEnc("a.txt"), sessionUser)
    }
    Thread.sleep(500)
    change.isCompleted shouldBe false

    commit.countDown()
    Await.result(deleting, 60.seconds)
    // The row it waited for is gone, and so is what the caller could write: nothing changed.
    assertStatus(intercept[ForbiddenException](Await.result(change, 60.seconds)), 403)
    stagedBytes(datasetFolders, dataset.did, "a.txt").map(new String(_)) shouldBe Some("a")
  }
}
