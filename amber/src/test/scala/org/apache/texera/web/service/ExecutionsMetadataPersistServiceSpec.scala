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

package org.apache.texera.web.service

import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, SqlServer, StatementRecorder}
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.{ResourceKindEnum, UserWarehouseFlavorEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.{UserDao, WorkflowExecutionsDao}
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.web.model.http.request.execution.{AskedIn, AskingAgent}
import org.jooq.JSON
import org.jooq.exception.DataAccessException
import org.jooq.impl.{DSL, DefaultExecuteListenerProvider}
import org.jooq.{ExecuteContext, ExecuteListener}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.net.URI
import java.sql.Timestamp
import java.util.UUID

class ExecutionsMetadataPersistServiceSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with MockTexeraDB {

  // Randomise the seeded wid/uid so a parallel run of unrelated specs that
  // happen to seed the same ids wouldn't collide on the embedded postgres.
  private val testWid = 7000 + scala.util.Random.nextInt(1000)
  private val testUid = 7000 + scala.util.Random.nextInt(1000)

  private var workflowExecutionsDao: WorkflowExecutionsDao = _
  private var userDao: UserDao = _
  private var seededVid: Integer = _
  private var seededCuid: Integer = _
  private var recorder: StatementRecorder = _

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    recorder = StatementRecorder.installOn(getDSLContext)
  }

  override protected def afterAll(): Unit = {
    closeConnectionPool()
  }

  override protected def beforeEach(): Unit = {
    val cfg = getDSLContext.configuration()
    workflowExecutionsDao = new WorkflowExecutionsDao(cfg)
    userDao = new UserDao(cfg)
    cleanup()

    val user = new User
    user.setUid(testUid)
    user.setName("metadata_persist_spec_user")
    user.setEmail(s"user_${UUID.randomUUID()}@example.com")
    userDao.insert(user)

    ResourceFixtures.workflow(
      getDSLContext,
      testUid,
      s"wf_${UUID.randomUUID().toString.substring(0, 8)}",
      description = "",
      wid = testWid,
      creationTime = new Timestamp(System.currentTimeMillis()),
      lastModifiedTime = new Timestamp(System.currentTimeMillis())
    )

    // Seed one version explicitly, which holds what the executions here run, "{}": a workflow
    // made here, not by Workflows.create, has none.
    seededVid = ResourceFixtures
      .workflowVersion(getDSLContext, testWid, "{}", new Timestamp(System.currentTimeMillis()))
      .getVid

    // workflow_executions.cuid has a FK to workflow_computing_unit; seed one
    // so an execution inserted for it doesn't trip the constraint.
    seededCuid = ResourceFixtures.computingUnit(getDSLContext, testUid, "test-cu", unitType = null)
  }

  override protected def afterEach(): Unit = cleanup()

  private def cleanup(): Unit = {
    getDSLContext
      .deleteFrom(WORKFLOW_EXECUTIONS)
      .where(
        WORKFLOW_EXECUTIONS.VID.in(
          getDSLContext
            .select(WORKFLOW_VERSION.VID)
            .from(WORKFLOW_VERSION)
            .where(WORKFLOW_VERSION.WID.eq(testWid))
        )
      )
      .execute()
    getDSLContext
      .deleteFrom(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(testWid))
      .execute()
    // The workflow's own row goes with its resource row.
    getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.eq(testWid)).execute()
    // A unit's own row goes with its resource row, and so does a chat's, with its messages.
    getDSLContext
      .deleteFrom(RESOURCE)
      .where(
        RESOURCE.KIND
          .in(ResourceKindEnum.COMPUTING_UNIT, ResourceKindEnum.CONVERSATION)
          .and(RESOURCE.OWNER_UID.eq(testUid))
      )
      .execute()
    getDSLContext.deleteFrom(USER).where(USER.UID.eq(testUid)).execute()
  }

  // -- insertCreatedExecution -------------------------------------------------

  "insertCreatedExecution" should "record an execution as open, and starting now" in {
    val before = System.currentTimeMillis()
    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      "{}",
      testUid,
      executionName = "created-execution",
      computingUnitId = seededCuid,
      warehouseId = None,
      replayLogRoot = None
    )
    val after = System.currentTimeMillis()

    val stored = workflowExecutionsDao.fetchOneByEid(id.id.toInt)
    stored.getStartingTime.getTime should (be >= (before - 1000) and be <= (after + 1000))
    stored.getVid shouldBe seededVid
    stored.getUid shouldBe testUid
    stored.getCuid shouldBe seededCuid
    stored.getName shouldBe "created-execution"
    stored.getWhid shouldBe null
    // Nothing has run it, and nothing has closed it: no replay log, no ending.
    stored.getLogLocation shouldBe null
    stored.getOutcome shouldBe null
    stored.getOutcomeReason shouldBe null
    stored.getEndedAt shouldBe null
    stored.getOutcomeFromLog shouldBe false
  }

  it should "keep the column's default name for an empty name" in {
    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      "{}",
      testUid,
      executionName = "",
      computingUnitId = seededCuid,
      warehouseId = None,
      replayLogRoot = None
    )

    workflowExecutionsDao.fetchOneByEid(id.id.toInt).getName shouldBe "Untitled Execution"
  }

  it should "record the warehouse the execution writes into" in {
    val row = getDSLContext.newRecord(USER_WAREHOUSE)
    row.setUid(testUid)
    row.setName("created-warehouse")
    row.setLakekeeperWarehouseName(s"user-$testUid-created-warehouse")
    row.setLakekeeperWarehouseId(UUID.randomUUID())
    row.setFlavor(UserWarehouseFlavorEnum.local)
    row.store()

    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      "{}",
      testUid,
      executionName = "warehouse-run",
      computingUnitId = seededCuid,
      warehouseId = Some(row.getWhid),
      replayLogRoot = None
    )

    workflowExecutionsDao.fetchOneByEid(id.id.toInt).getWhid shouldBe row.getWhid
  }

  it should "name the newest version, which holds what the execution runs, and insert once" in {
    val newer = ResourceFixtures.workflowVersion(
      getDSLContext,
      testWid,
      "{}",
      new Timestamp(System.currentTimeMillis())
    )

    var id: ExecutionIdentity = null
    val statements = recorder.record {
      id = ExecutionsMetadataPersistService
        .insertCreatedExecution(
          WorkflowIdentity(testWid.toLong),
          "{}",
          testUid,
          executionName = "newest",
          computingUnitId = seededCuid,
          warehouseId = None,
          replayLogRoot = None
        )
        ._1
    }

    workflowExecutionsDao.fetchOneByEid(id.id.toInt).getVid shouldBe newer.getVid
    // The workflow is locked and its newest version read, then the row is inserted and its id
    // returned.
    statements.map(_.verb) shouldBe Seq("SELECT", "SELECT", "INSERT")
  }

  it should "record where the execution writes its replay log with its row" in {
    val root = new URI("file:///tmp/texera-spec-replay-logs/")
    var created: (ExecutionIdentity, Option[URI]) = null
    val statements = recorder.record {
      created = ExecutionsMetadataPersistService.insertCreatedExecution(
        WorkflowIdentity(testWid.toLong),
        "{}",
        testUid,
        executionName = "logged",
        computingUnitId = seededCuid,
        warehouseId = None,
        replayLogRoot = Some(root)
      )
    }

    val (id, replayLog) = created
    // <root>/<wid>/<eid>/, as the root resolves it (java.net.URI drops the empty authority).
    replayLog shouldBe Some(new URI(s"file:/tmp/texera-spec-replay-logs/$testWid/${id.id}/"))
    workflowExecutionsDao.fetchOneByEid(id.id.toInt).getLogLocation shouldBe replayLog.get.toString
    statements.map(_.verb) shouldBe Seq("SELECT", "SELECT", "INSERT", "UPDATE")
  }

  it should "leave no row when the location of its replay log cannot be recorded" in {
    val before = workflowExecutionsDao.fetchByVid(seededVid).size()
    val refusingUpdates = getDSLContext
      .configuration()
      .derive(new DefaultExecuteListenerProvider(new ExecuteListener {
        override def executeStart(ctx: ExecuteContext): Unit =
          if (ctx.sql().trim.toLowerCase.startsWith("update")) {
            throw new DataAccessException("the update is refused")
          }
      }))
    SqlServer.getInstance().replaceDSLContext(DSL.using(refusingUpdates))
    try {
      a[DataAccessException] should be thrownBy
        ExecutionsMetadataPersistService.insertCreatedExecution(
          WorkflowIdentity(testWid.toLong),
          "{}",
          testUid,
          executionName = "unlogged",
          computingUnitId = seededCuid,
          warehouseId = None,
          replayLogRoot = Some(new URI("file:///tmp/texera-spec-replay-logs/"))
        )
    } finally SqlServer.getInstance().replaceDSLContext(getDSLContext)

    workflowExecutionsDao.fetchByVid(seededVid).size() shouldBe before
  }

  it should "keep execution history when its warehouse is deleted (whid SET NULL)" in {
    val row = getDSLContext.newRecord(USER_WAREHOUSE)
    row.setUid(testUid)
    row.setName("doomed-warehouse")
    row.setLakekeeperWarehouseName(s"user-$testUid-doomed-warehouse")
    row.setLakekeeperWarehouseId(UUID.randomUUID())
    row.setFlavor(UserWarehouseFlavorEnum.local)
    row.store()

    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      "{}",
      testUid,
      executionName = "history-run",
      computingUnitId = seededCuid,
      warehouseId = Some(row.getWhid),
      replayLogRoot = None
    )

    getDSLContext.deleteFrom(USER_WAREHOUSE).where(USER_WAREHOUSE.WHID.eq(row.getWhid)).execute()

    val stored = workflowExecutionsDao.fetchOneByEid(id.id.toInt)
    stored should not be null
    stored.getWhid shouldBe null
  }

  it should "refuse a computing unit that does not exist, and write nothing" in {
    val before = workflowExecutionsDao.fetchByVid(seededVid).size()

    a[DataAccessException] should be thrownBy
      ExecutionsMetadataPersistService.insertCreatedExecution(
        WorkflowIdentity(testWid.toLong),
        "{}",
        testUid,
        executionName = "nowhere",
        computingUnitId = Int.MaxValue,
        warehouseId = None,
        replayLogRoot = None
      )

    workflowExecutionsDao.fetchByVid(seededVid).size() shouldBe before
  }

  it should "keep what the execution runs as a version of its own, when it is more than the newest" in {
    val ran =
      """{"operations":[{"id":"scan","operatorType":"CSVFileScan","position":{"x":0,"y":0}}]}"""
    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      ran,
      testUid,
      executionName = "unsaved",
      computingUnitId = seededCuid,
      warehouseId = None,
      replayLogRoot = None
    )

    val vid = workflowExecutionsDao.fetchOneByEid(id.id.toInt).getVid
    vid should not be seededVid
    val kept =
      getDSLContext.selectFrom(WORKFLOW_VERSION).where(WORKFLOW_VERSION.VID.eq(vid)).fetchOne()
    kept.getWid shouldBe testWid
    kept.getContent shouldBe ran

    // Run again with its operation moved, it names the same version.
    val moved = ran.replace("\"x\":0", "\"x\":40")
    val (again, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      moved,
      testUid,
      executionName = "moved",
      computingUnitId = seededCuid,
      warehouseId = None,
      replayLogRoot = None
    )
    workflowExecutionsDao.fetchOneByEid(again.id.toInt).getVid shouldBe vid
  }

  it should "name the agent, the chat message it answered, and who approved the run" in {
    val cid = chatWithMessage()

    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      "{}",
      testUid,
      executionName = "asked",
      computingUnitId = seededCuid,
      warehouseId = None,
      replayLogRoot = None,
      target = Some("scan:output-0"),
      agent = Some(AskingAgent("Texera Agent", askedIn = Some(AskedIn(cid, 1)))),
      approverUid = Some(testUid)
    )

    val stored = workflowExecutionsDao.fetchOneByEid(id.id.toInt)
    stored.getAgent shouldBe "Texera Agent"
    stored.getTarget shouldBe "scan:output-0"
    stored.getCid shouldBe cid
    stored.getMessageSeq shouldBe 1
    stored.getApproverUid shouldBe testUid
  }

  it should "keep the execution when its chat is deleted, naming no message" in {
    val cid = chatWithMessage()
    val (id, _) = ExecutionsMetadataPersistService.insertCreatedExecution(
      WorkflowIdentity(testWid.toLong),
      "{}",
      testUid,
      executionName = "asked",
      computingUnitId = seededCuid,
      warehouseId = None,
      replayLogRoot = None,
      agent = Some(AskingAgent("Texera Agent", askedIn = Some(AskedIn(cid, 1))))
    )

    getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.eq(cid)).execute()

    val stored = workflowExecutionsDao.fetchOneByEid(id.id.toInt)
    stored.getCid shouldBe null
    stored.getMessageSeq shouldBe null
  }

  /** A chat of the test's user that holds one message of theirs. @return its cid */
  private def chatWithMessage(): Integer = {
    val cid = ResourceFixtures.conversation(getDSLContext, testUid)
    getDSLContext
      .insertInto(CONVERSATION)
      .set(CONVERSATION.CID, cid)
      .set(CONVERSATION.MODEL_TYPE, "claude")
      .execute()
    getDSLContext
      .insertInto(MESSAGE)
      .set(MESSAGE.CID, cid)
      .set(MESSAGE.SEQ, Integer.valueOf(1))
      .set(MESSAGE.ROLE, "user")
      .set(MESSAGE.CONTENT, JSON.valueOf("\"Execute it\""))
      .set(MESSAGE.SENDER_UID, Integer.valueOf(testUid))
      .execute()
    cid
  }
}
