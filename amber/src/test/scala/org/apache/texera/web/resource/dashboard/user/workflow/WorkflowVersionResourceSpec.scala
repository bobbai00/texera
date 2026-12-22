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

package org.apache.texera.web.resource.dashboard.user.workflow

import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables
import org.apache.texera.dao.jooq.generated.enums.DefaultViewEnum
import org.apache.texera.dao.jooq.generated.tables.daos.{UserDao, WorkflowDao}
import org.apache.texera.dao.jooq.generated.tables.pojos.{User, Workflow, WorkflowVersion}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach, PrivateMethodTester}

import java.sql.Timestamp
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.ws.rs.{ForbiddenException, NotFoundException}
import scala.jdk.CollectionConverters._

class WorkflowVersionResourceSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with PrivateMethodTester
    with MockTexeraDB {

  private val testWorkflowWid = 2000 + scala.util.Random.nextInt(1000)
  private val ownerUid = 4000 + scala.util.Random.nextInt(1000)
  private val strangerUid = 6000 + scala.util.Random.nextInt(1000)

  /** The test workflow's own row: its content and its default view, as the tests change them. */
  private var testWorkflow: Workflow = _
  private var owner: User = _
  private var stranger: User = _
  private var workflowDao: WorkflowDao = _
  private var userDao: UserDao = _
  private var resource: WorkflowVersionResource = _

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
  }

  override protected def beforeEach(): Unit = {
    workflowDao = new WorkflowDao(getDSLContext.configuration())
    userDao = new UserDao(getDSLContext.configuration())
    resource = new WorkflowVersionResource()

    owner = makeUser(ownerUid, "wfv_owner")
    stranger = makeUser(strangerUid, "wfv_stranger")

    cleanupTestData()
    userDao.insert(owner)
    userDao.insert(stranger)
    // A private workflow that the owner owns, with no version yet.
    ResourceFixtures.workflow(
      getDSLContext,
      Integer.valueOf(ownerUid),
      name = "test_workflow_" + UUID.randomUUID().toString.substring(0, 8),
      content = contentOf("initial"),
      description = "test description",
      wid = Integer.valueOf(testWorkflowWid)
    )
    testWorkflow = workflowDao.fetchOneByWid(Integer.valueOf(testWorkflowWid))
  }

  override protected def afterEach(): Unit = {
    cleanupTestData()
  }

  private def cleanupTestData(): Unit = {
    val ctx = getDSLContext
    // Purge the fixed test workflow plus anything our test users came to own
    // (cloneVersion creates a fresh workflow). A workflow's own row, its versions and its
    // access list go with its resource row, so the user rows can then be removed.
    ctx
      .deleteFrom(Tables.RESOURCE)
      .where(
        Tables.RESOURCE.RID
          .eq(Integer.valueOf(testWorkflowWid))
          .or(
            Tables.RESOURCE.OWNER_UID.in(Integer.valueOf(ownerUid), Integer.valueOf(strangerUid))
          )
      )
      .execute()
    ctx
      .deleteFrom(Tables.USER)
      .where(Tables.USER.UID.in(Integer.valueOf(ownerUid), Integer.valueOf(strangerUid)))
      .execute()
  }

  override protected def afterAll(): Unit = {
    closeConnectionPool()
  }

  private def makeUser(uid: Int, name: String): User = {
    val user = new User
    user.setUid(Integer.valueOf(uid))
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user
  }

  private def session(user: User): SessionUser = new SessionUser(user)

  /**
    * A workflow's content, as the app saves it: a scan named `name`, at `x` on the canvas, that
    * reads a file of version 1 of dataset 7.
    */
  private def contentOf(name: String, x: Int = 0): String =
    s"""{"versions":[{"id":"version-1","rid":7,"vno":1,"position":{"x":0,"y":0}}],
       |"externalResources":[],
       |"results":[{"id":"op-scan:output-0","operation":"op-scan","port":"output-0","kept":false,
       |  "position":{"x":${x + 200},"y":0}}],
       |"operations":[{"id":"op-scan","operatorType":"CSVFileScan","operatorVersion":"1",
       |  "name":"$name","settings":{"fileEncoding":"UTF_8"},"inputPorts":[],
       |  "outputPorts":[{"portID":"output-0"}],"position":{"x":$x,"y":0}}],
       |"reads":[{"id":"read-1","resource":"version-1","operation":"op-scan",
       |  "port":"setting:fileName","file":"a.csv"}],
       |"notes":[],"settings":{"dataTransferBatchSize":400}}""".stripMargin

  /** A version of the test workflow saved `minutesAgo`, as it is stored. */
  private def seedVersion(content: String, minutesAgo: Int): WorkflowVersion = {
    val vid = ResourceFixtures
      .workflowVersion(
        getDSLContext,
        Integer.valueOf(testWorkflowWid),
        content,
        new Timestamp(System.currentTimeMillis() - TimeUnit.MINUTES.toMillis(minutesAgo))
      )
      .getVid
    versions().find(_.getVid == vid).get
  }

  /** The test workflow's versions, oldest first. */
  private def versions(): List[WorkflowVersion] =
    getDSLContext
      .selectFrom(Tables.WORKFLOW_VERSION)
      .where(Tables.WORKFLOW_VERSION.WID.eq(Integer.valueOf(testWorkflowWid)))
      .orderBy(Tables.WORKFLOW_VERSION.VID.asc())
      .fetchInto(classOf[WorkflowVersion])
      .asScala
      .toList

  /** The test workflow as the endpoints read it: its own row with its resource row. */
  private def storedWorkflow(): WorkflowEntry =
    Workflows.find(Integer.valueOf(testWorkflowWid)).get

  private def save(content: String): Unit =
    WorkflowVersionResource.insertVersion(getDSLContext, testWorkflow.getWid, content)

  "insertVersion" should "give a workflow without a version its first, which holds its whole content" in {
    save(testWorkflow.getContent)

    versions().map(version => (version.getVno.intValue, version.getContent)) shouldBe
      List((1, testWorkflow.getContent))
  }

  it should "make a new version, holding the whole content, of a save that changes more than places" in {
    save(contentOf("Scan"))
    save(contentOf("Scan penguins"))

    versions().map(version => (version.getVno.intValue, version.getContent)) shouldBe
      List((1, contentOf("Scan")), (2, contentOf("Scan penguins")))
  }

  it should "leave every version as it was written when a save only moves nodes" in {
    val first = seedVersion(contentOf("Scan"), minutesAgo = 2)
    val newest = seedVersion(contentOf("Scan penguins"), minutesAgo = 1)

    save(contentOf("Scan penguins", x = 300))

    // An execution's record names the version that ran, so no version changes once written.
    versions().map(version => (version.getVid, version.getContent)) shouldBe List(
      (first.getVid, contentOf("Scan")),
      (newest.getVid, contentOf("Scan penguins"))
    )
    versions().last.getCreationTime shouldBe newest.getCreationTime
    // A save of what the newest version holds makes no version either.
    save(contentOf("Scan penguins"))
    versions() should have size 2
  }

  "getLatestVersion" should "return the highest vid when versions exist" in {
    seedVersion(contentOf("a"), minutesAgo = 2)
    seedVersion(contentOf("b"), minutesAgo = 1)

    WorkflowVersionResource.getLatestVersion(testWorkflowWid) shouldBe versions().last.getVid
  }

  it should "refuse a workflow with no version" in {
    the[NotFoundException] thrownBy WorkflowVersionResource.getLatestVersion(
      testWorkflowWid
    ) should have message s"Workflow $testWorkflowWid has no version."
    versions() shouldBe empty
  }

  "retrieveVersionsOfWorkflow" should "return each version with its whole content, newest first, for a user with access" in {
    seedVersion(contentOf("a"), minutesAgo = 2)
    seedVersion(contentOf("b"), minutesAgo = 1)

    val listed = resource.retrieveVersionsOfWorkflow(testWorkflowWid, session(owner))

    // newest first, each with its number in the workflow, which counts its saves from 1
    listed.map(version => (version.vNo.intValue, version.content)) shouldBe
      List((2, contentOf("b")), (1, contentOf("a")))
    listed.map(_.vId) shouldBe versions().map(_.getVid).reverse
    // the latest version is always marked important
    listed.head.importance shouldBe true
  }

  it should "return an empty list for a user without read access" in {
    seedVersion(contentOf("a"), minutesAgo = 1)

    resource.retrieveVersionsOfWorkflow(testWorkflowWid, session(stranger)) shouldBe empty
  }

  "retrieveWorkflowVersion" should "return the workflow as a version holds it, as of when it was saved" in {
    val older = seedVersion(contentOf("a"), minutesAgo = 2)
    seedVersion(contentOf("b"), minutesAgo = 1)

    val result = resource.retrieveWorkflowVersion(testWorkflowWid, older.getVid, session(owner))

    result.content shouldBe contentOf("a")
    result.creationTime shouldBe older.getCreationTime
    result.lastModifiedTime shouldBe older.getCreationTime
    result.name shouldBe storedWorkflow().name
  }

  it should "throw ForbiddenException for a user without read access" in {
    val version = seedVersion(contentOf("a"), minutesAgo = 1)

    assertThrows[ForbiddenException] {
      resource.retrieveWorkflowVersion(testWorkflowWid, version.getVid, session(stranger))
    }
  }

  it should "throw NotFoundException for a version of another workflow" in {
    val other = ResourceFixtures.workflow(getDSLContext, Integer.valueOf(ownerUid), "other")
    val theirs = ResourceFixtures.workflowVersion(getDSLContext, other, contentOf("theirs"))

    assertThrows[NotFoundException] {
      resource.retrieveWorkflowVersion(testWorkflowWid, theirs.getVid, session(owner))
    }
  }

  "cloneVersion" should "create a new workflow of a version's content, with new ids" in {
    val version = seedVersion(contentOf("Scan"), minutesAgo = 1)

    val newWid = resource.cloneVersion(
      version.getVid,
      session(owner),
      Map("displayedVersionId" -> 1).asJava
    )

    newWid should not be Integer.valueOf(testWorkflowWid)
    val cloned = Workflows.find(newWid).get
    cloned.name shouldBe s"${storedWorkflow().name}_v1_copy"
    val content = objectMapper.readTree(cloned.content)
    val scan = content.get("operations").get(0).get("id").asText()
    scan should startWith("CSVFileScan-operator-")
    content.get("results").get(0).get("id").asText() shouldBe s"$scan:output-0"
    content.get("reads").get(0).get("operation").asText() shouldBe scan
    content.get("operations").get(0).get("name").asText() shouldBe "Scan"
  }

  it should "inherit the source workflow's default view" in {
    testWorkflow.setDefaultView(DefaultViewEnum.FORM)
    workflowDao.update(testWorkflow)
    val version = seedVersion(contentOf("Scan"), minutesAgo = 1)

    val newWid = resource.cloneVersion(
      version.getVid,
      session(owner),
      Map("displayedVersionId" -> 1).asJava
    )

    workflowDao.fetchOneByWid(newWid).getDefaultView shouldBe DefaultViewEnum.FORM
  }

  it should "leave the clone defaulting to canvas when the source does" in {
    val version = seedVersion(contentOf("Scan"), minutesAgo = 1)

    val newWid = resource.cloneVersion(
      version.getVid,
      session(owner),
      Map("displayedVersionId" -> 1).asJava
    )

    workflowDao.fetchOneByWid(newWid).getDefaultView shouldBe DefaultViewEnum.CANVAS
  }

  // ─── version-importance helpers (pure timestamp logic) ─────────────────────

  private val isWithinTimeLimit = PrivateMethod[Boolean](Symbol("isWithinTimeLimit"))
  private val encodeVersionImportance =
    PrivateMethod[List[WorkflowVersionResource.VersionEntry]](Symbol("encodeVersionImportance"))

  "isWithinTimeLimit" should "hold for timestamps closer together than the aggregate limit" in {
    val later = new Timestamp(1_700_000_000_000L)
    val earlier = new Timestamp(later.getTime - TimeUnit.SECONDS.toMillis(1))
    (WorkflowVersionResource invokePrivate isWithinTimeLimit(later, earlier)) shouldBe true
  }

  it should "not hold once the gap exceeds the aggregate limit" in {
    val later = new Timestamp(1_700_000_000_000L)
    val earlier = new Timestamp(later.getTime - TimeUnit.DAYS.toMillis(30))
    (WorkflowVersionResource invokePrivate isWithinTimeLimit(later, earlier)) shouldBe false
  }

  "encodeVersionImportance" should "mark the latest version important and collapse each saved close before an important one into it" in {
    val base = 1_700_000_000_000L
    def version(vid: Int, offsetMillis: Long): WorkflowVersion = {
      val v = new WorkflowVersion
      v.setVid(vid)
      v.setVno(vid + 10)
      v.setWid(testWorkflowWid)
      v.setContent(contentOf(s"v$vid"))
      v.setCreationTime(new Timestamp(base - offsetMillis))
      v
    }

    val encoded = WorkflowVersionResource invokePrivate encodeVersionImportance(
      List(
        version(4, 0L), // latest
        version(3, TimeUnit.SECONDS.toMillis(1)), // within the window of the latest
        version(2, TimeUnit.DAYS.toMillis(30)), // outside it
        version(1, TimeUnit.DAYS.toMillis(30) + TimeUnit.SECONDS.toMillis(1)) // within the 2nd's
      )
    )

    encoded.map(_.vId) shouldBe List(4, 3, 2, 1)
    encoded.map(_.vNo.intValue) shouldBe List(14, 13, 12, 11)
    encoded.map(_.content) shouldBe List(4, 3, 2, 1).map(vid => contentOf(s"v$vid"))
    encoded.map(_.importance) shouldBe List(true, false, true, false)
    (WorkflowVersionResource invokePrivate encodeVersionImportance(Nil)) shouldBe empty
  }
}
