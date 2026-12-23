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

package org.apache.texera.web.service.execution

import org.apache.texera.amber.core.storage.ExecutionTables
import org.apache.texera.amber.core.virtualidentity.OperatorIdentity
import org.apache.texera.amber.core.workflow.{
  CostHints,
  ExecutionPlan,
  PhysicalPlanCodec,
  PortIdentity
}
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.{LogicalOp, TestOperators}
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.{UserDao, WorkflowExecutionsDao}
import org.apache.texera.dao.jooq.generated.tables.pojos.{User, WorkflowExecutions}
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, WorkflowExecutionStatus}
import org.apache.texera.web.model.http.request.execution.{
  AskingAgent,
  CreateExecutionRequest,
  ReplayExecutionInfo
}
import org.apache.texera.web.service.execution.ComputingUnitClient.{Handover, Refused, Taken}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.sql.Timestamp
import javax.ws.rs.WebApplicationException
import scala.util.Try

/**
  * The executions an agent asks for that wait for a person's answer: how [[ExecutionCreator]] has
  * one wait, and how [[ExecutionApprovals]] approves or declines it.
  *
  * The rows are in `MockTexeraDB`. The compiling service compiles in this JVM, bound to the
  * fixtures, for the user the token it is asked with names; and the computing unit keeps what it is
  * handed and runs nothing ([[RecordingComputingUnits]]).
  *
  * Users: `askerUid` owns the unit and is whom the agent asks for, as a user who may only read the
  * workflow; `ownerUid` owns the workflow; `readerUid` may read it; `strangerUid` has no right to
  * it.
  */
class ExecutionApprovalsSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val ownerUid = 9871
  private val askerUid = 9872
  private val readerUid = 9873
  private val strangerUid = 9874

  private val testWid = 9881
  private val unitCuid = 9891
  private val terminatedCuid = 9892

  /** The executions this suite creates start after this id. */
  private val firstCreatedEid = 986000

  private val requestUri = new URI("http://texera.example:4200/api/executions")

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    Seq(ownerUid, askerUid, readerUid, strangerUid).foreach { uid =>
      new UserDao(getDSLContext.configuration()).insert(user(uid))
    }
    val now = new Timestamp(System.currentTimeMillis())
    ResourceFixtures.workflow(
      getDSLContext,
      Integer.valueOf(ownerUid),
      "execution-approvals-spec-workflow",
      description = "",
      wid = Integer.valueOf(testWid),
      creationTime = now,
      lastModifiedTime = now
    )
    ResourceFixtures.workflowVersion(getDSLContext, Integer.valueOf(testWid), "{}", now)
    share(askerUid)
    share(readerUid)
    Seq(unitCuid, terminatedCuid).foreach { cuid =>
      ResourceFixtures.computingUnit(
        getDSLContext,
        Integer.valueOf(askerUid),
        s"execution-approvals-unit-$cuid",
        uri = "local://test",
        resourceJson = "{}",
        cuid = Integer.valueOf(cuid),
        creationTime = now
      )
    }
    // The table is qualified from the generated metadata, as the connection's search_path does not
    // hold texera_db.
    getDSLContext.execute(
      "select setval(pg_get_serial_sequence(?, ?), ?, true)",
      s"${WORKFLOW_EXECUTIONS.getSchema.getName}.${WORKFLOW_EXECUTIONS.getName}",
      WORKFLOW_EXECUTIONS.EID.getName,
      Integer.valueOf(firstCreatedEid)
    )
  }

  override protected def afterAll(): Unit =
    try {
      catalogAccess.opened.keys.foreach(eid => Try(ExecutionTables.dropNamespace(eid, None)))
      closeConnectionPool()
    } finally super.afterAll()

  // --- fixtures ---

  private def nameOf(uid: Int): String = s"execution-approvals-user-$uid"

  private def user(uid: Int): User = {
    val user = new User
    user.setUid(uid)
    user.setName(nameOf(uid))
    user.setEmail(s"user-$uid@example.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private def share(uid: Int): Unit =
    ResourceFixtures.share(
      getDSLContext,
      Integer.valueOf(testWid),
      Integer.valueOf(uid),
      PrivilegeEnum.READ
    )

  private def unshare(uid: Int): Unit =
    getDSLContext
      .deleteFrom(RESOURCE_ACCESS)
      .where(RESOURCE_ACCESS.RID.eq(Integer.valueOf(testWid)))
      .and(RESOURCE_ACCESS.UID.eq(Integer.valueOf(uid)))
      .execute()

  @volatile private var unitAnswer: Handover = Taken
  private val units = new RecordingComputingUnits(unitAnswer)
  private val compiling = new FixtureCompilingService()

  /** Makes each execution's namespace, which the suite drops after it, and keeps its token. */
  private val catalogAccess = new RecordingCatalogAccess()

  private object NoHints extends CostHintsLoader(1) {
    override def load(wid: Long, uid: Int): Option[CostHints] = None
  }

  private val creator = new ExecutionCreator(
    compiling = compiling,
    units = units,
    files = new RecordingFileService(),
    replayLogRoot = None,
    warehousesEnabled = false,
    costHints = NoHints,
    background = _.run(),
    expiry = new ExecutionExpiry(
      warehousesEnabled = false,
      deleteBinaries = _ => (),
      access = catalogAccess
    ),
    access = catalogAccess
  )

  /** When a run is approved or declined, by the Dashboard's clock: well after it was asked for. */
  private val answeredAtMs = System.currentTimeMillis() + 3600000L

  private val approvals = new ExecutionApprovals(creator, now = () => answeredAtMs)

  private def named[T <: LogicalOp](op: T, id: String): T = {
    op.setOperatorId(id)
    op
  }

  /** `scan`, then a search for `keyword` on what it reads. */
  private def searchPlan(
      keyword: String = "Asia",
      scan: LogicalOp = TestOperators.smallCsvScanOpDesc()
  ): LogicalPlanPojo =
    LogicalPlanPojo(
      List(
        named(scan, "scan"),
        named(TestOperators.keywordSearchOpDesc("Region", keyword), "search")
      ),
      List(
        LogicalLink(
          OperatorIdentity("scan"),
          PortIdentity(),
          OperatorIdentity("search"),
          PortIdentity()
        )
      ),
      List.empty,
      List.empty
    )

  private def request(
      plan: LogicalPlanPojo = searchPlan(),
      agent: AskingAgent = AskingAgent("Texera Agent", awaitsApproval = true),
      cuid: Int = unitCuid,
      target: Option[String] = None,
      replay: Option[ReplayExecutionInfo] = None
  ): CreateExecutionRequest =
    CreateExecutionRequest(
      wid = testWid,
      workflow = TestUtils.sentWorkflow(plan),
      computingUnitId = cuid,
      warehouseId = None,
      replayFromExecution = replay,
      target = target,
      agent = Some(agent)
    )

  /** The execution that `sent` creates for the asker. */
  private def asked(sent: CreateExecutionRequest = request()): Long =
    creator
      .create(sent, user(askerUid), requestUri, FixtureCompilingService.authorizationOf(askerUid))
      .eid

  /** The plan handed over for execution `eid`, read as a computing unit reads it. */
  private def planHanded(eid: Long): ExecutionPlan =
    PhysicalPlanCodec.decode(
      PhysicalPlanCodec.fromJson(units.planOf(eid).getOrElse(fail("no plan was handed over")))
    )

  private def row(eid: Long): WorkflowExecutions =
    new WorkflowExecutionsDao(getDSLContext.configuration())
      .fetchOneByEid(Integer.valueOf(eid.toInt))

  private def waits(eid: Long): Boolean =
    row(eid).getAwaitsApproval && row(eid).getEndedAt == null

  /** The message of the refusal `body` throws, which answers `status`. */
  private def refused(status: Int)(body: => Any): String = {
    val refusal = intercept[WebApplicationException](body)
    withClue(refusal.getMessage)(refusal.getResponse.getStatus shouldBe status)
    refusal.getMessage
  }

  private def stopped(eid: Long, reason: String): Unit = {
    val closed = row(eid)
    closed.getOutcome shouldBe WorkflowExecutionStatus.Killed
    closed.getOutcomeReason shouldBe reason
    // It has nothing to expire, and it says that nobody approved it.
    closed.getResultsExpiredAt shouldBe closed.getEndedAt
    closed.getStoredBytes shouldBe 0L
    closed.getAwaitsApproval shouldBe true
    closed.getApproverUid shouldBe null
  }

  // --- asked for ---

  "A run an agent asks for that a person has to approve" should "wait, with its workflow kept and no plan handed to its unit" in {
    val eid = asked(request(target = Some("search:output-0")))

    waits(eid) shouldBe true
    val stored = row(eid)
    stored.getUid shouldBe askerUid
    stored.getAgent shouldBe "Texera Agent"
    stored.getTarget shouldBe "search:output-0"
    stored.getApproverUid shouldBe null
    units.planOf(eid) shouldBe None
    catalogAccess.opened.keySet should not contain eid
    new ExecutionRecordReader().state(eid, user(askerUid)).status shouldBe
      WorkflowExecutionStatus.Waiting
  }

  it should "be refused, and wait for nobody, when its workflow does not compile" in {
    val failure =
      intercept[WorkflowNotCompiled](asked(request(searchPlan(scan = new CSVScanSourceOpDesc()))))

    failure.operatorErrors.keySet should contain("scan")
    val closed = row(failure.eid)
    closed.getOutcome shouldBe WorkflowExecutionStatus.Failed
    closed.getOutcomeReason should startWith("compile error: ")
    closed.getAwaitsApproval shouldBe false
  }

  it should "take the place of what the same agent asked for before, for the same person, of the workflow" in {
    val first = asked()
    val anothers = asked(request(agent = AskingAgent("claude-code", awaitsApproval = true)))
    val running = asked(request(agent = AskingAgent("Texera Agent")))

    val second = asked()

    stopped(first, s"replaced by execution $second")
    waits(second) shouldBe true
    waits(anothers) shouldBe true
    row(running).getEndedAt shouldBe null
  }

  it should "be refused without the agent's name, with too long a name, or to replay an execution" in {
    refused(400)(asked(request(agent = AskingAgent(" ")))) shouldBe "The agent has no name."
    refused(400)(asked(request(agent = AskingAgent("a" * 101)))) shouldBe
      "The agent's name is longer than 100 characters."
    refused(400)(
      asked(request(replay = Some(ReplayExecutionInfo(firstCreatedEid + 1, "interaction-1"))))
    ) shouldBe "A run that replays an execution cannot wait for approval."
  }

  "A run an agent asks for that nobody has to approve" should "start at once, as asked for by the agent" in {
    val eid = asked(request(agent = AskingAgent("Texera Agent")))

    units.planOf(eid) should not be None
    row(eid).getAgent shouldBe "Texera Agent"
    row(eid).getAwaitsApproval shouldBe false
  }

  "The plan of a run an agent asks for" should "say that the run fails at an error of an operator, whether or not a person approved it" in {
    val atOnce = asked(request(agent = AskingAgent("Texera Agent")))
    val approved = asked()
    approvals.approve(approved, user(askerUid))
    val persons = asked(request().copy(agent = None))

    planHanded(atOnce).failsOnOperatorError shouldBe true
    planHanded(approved).failsOnOperatorError shouldBe true
    // A person is there to change the operator and retry.
    planHanded(persons).failsOnOperatorError shouldBe false
  }

  // --- approved ---

  "Approving a run" should "start what was asked for, for the person it was asked for, whatever became of the workflow since" in {
    val eid = asked(request(searchPlan(keyword = "Europe"), target = Some("scan:output-0")))
    // The workflow goes on: another run of it keeps a newer version.
    asked(request(searchPlan(keyword = "Africa"), agent = AskingAgent("claude-code")))
    val compiledBefore = compiling.plansAsked.size

    approvals.approve(eid, user(ownerUid))

    val handed = units.startOf(eid).getOrElse(fail("no plan was handed over"))
    (handed.cuid, handed.uid) shouldBe ((unitCuid, askerUid))
    val (planned, authorization) = compiling.plansAsked.drop(compiledBefore).last
    planned.workflow.toString should include("Europe")
    planned.target shouldBe Some("scan:output-0")
    FixtureCompilingService.userOf(authorization) shouldBe askerUid
    planHanded(eid).plan.operators.map(_.id.logicalOpId.id) shouldBe Set("scan")
    val stored = row(eid)
    stored.getAwaitsApproval shouldBe false
    stored.getApproverUid shouldBe ownerUid
    stored.getUid shouldBe askerUid
    stored.getStartingTime.getTime shouldBe answeredAtMs
    stored.getEndedAt shouldBe null
  }

  it should "be for the person it is asked for, or for whoever may change the workflow" in {
    val eid = asked()

    Seq(readerUid, strangerUid).foreach { uid =>
      refused(403)(approvals.approve(eid, user(uid))) shouldBe
        s"You may not approve or decline execution $eid."
      refused(403)(approvals.decline(eid, user(uid)))
    }
    refused(403)(approvals.approve(969999L, user(ownerUid))) shouldBe
      "You may not approve or decline execution 969999."
    waits(eid) shouldBe true

    approvals.approve(eid, user(askerUid))
    row(eid).getApproverUid shouldBe askerUid
  }

  it should "count once, and not for a run that waits for nobody" in {
    val eid = asked()
    approvals.approve(eid, user(ownerUid))

    refused(409)(approvals.approve(eid, user(askerUid))) shouldBe
      s"Execution $eid does not wait for approval."
    refused(409)(approvals.decline(eid, user(askerUid)))
    row(eid).getApproverUid shouldBe ownerUid
    units.starts.count(handed =>
      ExecutionStart.executionNamedBy(handed.text).contains(eid)
    ) shouldBe 1
  }

  it should "be refused while the person it is asked for may not run it, and leave it waiting" in {
    val eid = asked()
    unshare(askerUid)
    try {
      refused(403)(approvals.approve(eid, user(ownerUid))) shouldBe
        s"${nameOf(askerUid)} may not read workflow $testWid."
      refused(403)(approvals.approve(eid, user(askerUid))) shouldBe
        s"You may not read workflow $testWid."
      waits(eid) shouldBe true
    } finally share(askerUid)
  }

  it should "be refused once its unit is terminated" in {
    val eid = asked(request(cuid = terminatedCuid))
    getDSLContext
      .update(WORKFLOW_COMPUTING_UNIT)
      .set(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME, new Timestamp(System.currentTimeMillis()))
      .where(WORKFLOW_COMPUTING_UNIT.CUID.eq(Integer.valueOf(terminatedCuid)))
      .execute()

    refused(409)(approvals.approve(eid, user(askerUid))) shouldBe
      s"Computing unit $terminatedCuid is terminated."
  }

  it should "close the run as failed when its unit does not start it" in {
    val eid = asked()
    unitAnswer = Refused("It is busy.")
    try refused(409)(approvals.approve(eid, user(ownerUid))) should include("It is busy.")
    finally unitAnswer = Taken

    val closed = row(eid)
    closed.getOutcome shouldBe WorkflowExecutionStatus.Failed
    closed.getApproverUid shouldBe ownerUid
  }

  // --- declined ---

  "Declining a run" should "close it as stopped, naming who declined it, for good" in {
    val eid = asked()

    approvals.decline(eid, user(ownerUid))

    stopped(eid, s"declined by ${nameOf(ownerUid)}")
    refused(409)(approvals.approve(eid, user(askerUid)))
    units.planOf(eid) shouldBe None
  }
}
