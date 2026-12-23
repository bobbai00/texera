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

import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import io.dropwizard.setup.Bootstrap
import org.apache.texera.amber.core.executor.{
  ExecFactory,
  FileListing,
  InputFile,
  InputVersion,
  OpExecWithClassName,
  OperatorInputs
}
import org.apache.iceberg.catalog.{Namespace, SupportsNamespaces}
import org.apache.texera.amber.core.storage.{
  ConsoleMessageStore,
  ConsoleRow,
  DocumentFactory,
  ExecutionLabel,
  ExecutionLogEntry,
  ExecutionLogStore,
  ExecutionNamespace,
  ExecutionTables,
  IcebergCatalogInstance,
  InputFileLocator,
  ListedFile,
  VFSURIFactory
}
import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.OutputPort.OutputMode
import org.apache.texera.amber.core.workflow.{
  CostHints,
  ExecutionMode,
  ExecutionPlan,
  PhysicalPlanCodec,
  PortIdentity,
  PythonEnvironmentRef,
  ReplaySource,
  ResultTable,
  WorkflowSettings
}
import org.apache.texera.amber.core.workflowruntimestate.FatalErrorType.{
  COMPILATION_ERROR,
  EXECUTION_FAILURE
}
import org.apache.texera.amber.core.workflowruntimestate.WorkflowFatalError
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.amber.operator.source.dataset.FileListerSourceOpDesc
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.file.{FileScanOpDesc, FileScanSourceOpDesc}
import org.apache.texera.amber.operator.source.scan.text.TextInputSourceOpDesc
import org.apache.texera.amber.operator.udf.UiUDFParameter
import org.apache.texera.amber.operator.{FixtureInputs, LogicalOp, TestOperators}
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde.SerdeOps
import org.apache.texera.auth.SessionUser
import org.apache.texera.common.compiler.WorkflowOf.resultOf
import org.apache.texera.common.compiler.{CompileFor, PlanToRun, WorkflowOf}
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.common.config.{ApplicationConfig, StorageConfig}
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, SiteSettings, WorkflowExecutionStatus}
import org.apache.texera.dao.jooq.generated.Tables.{
  CONVERSATION,
  ENVIRONMENT_BUILD,
  MESSAGE,
  OPERATOR_PORT_EXECUTIONS,
  RESOURCE,
  RESOURCE_ACCESS,
  SITE_SETTINGS,
  USER_WAREHOUSE,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  PrivilegeEnum,
  UserRoleEnum,
  UserWarehouseFlavorEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.{UserDao, WorkflowExecutionsDao}
import org.apache.texera.dao.jooq.generated.tables.pojos.{User, WorkflowExecutions}
import org.apache.texera.resource.Environments
import org.apache.texera.web.model.http.request.execution.{
  AskedIn,
  AskingAgent,
  CreateExecutionRequest,
  ExecutionApprovalRequest,
  ReplayExecutionInfo,
  SavedResultsRequest
}
import org.apache.texera.web.model.http.response.execution.{
  CreateExecutionFailure,
  CreateExecutionResponse,
  ExecutionClosingResponse,
  ExecutionConsoleMessageResponse,
  ExecutionConsoleResponse,
  ExecutionLogEntryResponse,
  ExecutionLogResponse,
  ExecutionStateResponse,
  SavedOperatorResult
}
import org.apache.texera.web.resource.EmailMessage
import org.apache.texera.web.service.{ExecutionsMetadataPersistService, WorkflowEmailNotifier}
import org.apache.texera.web.service.WorkflowEmailNotifier.Notification
import org.apache.texera.web.service.WorkflowService
import org.apache.texera.web.service.execution.ComputingUnitClient.{
  Handover,
  Refused,
  Taken,
  Unanswered,
  Unreached
}
import org.apache.texera.web.service.execution.FileServiceClient.{AttachRefused, AttachUnanswered}
import org.apache.texera.web.service.execution.RecordingFileService.Attached
import org.apache.texera.web.service.execution.WorkflowCompilingService.{
  CompileRefused,
  PlanRequest
}
import org.apache.texera.web.service.execution.{
  ClosingRecord,
  ComputingUnitClient,
  CostHintsLoader,
  CreatedExecution,
  ExecutionApprovals,
  ExecutionCatalogAccess,
  ExecutionCloser,
  ExecutionClosing,
  ExecutionCreator,
  ExecutionEnvironments,
  ExecutionExpiry,
  ExecutionRecordReader,
  ExecutionRecords,
  ExecutionStart,
  FileServiceClient,
  FixtureCompilingService,
  KeptResults,
  OpenExecutionLook,
  OperatorExecutions,
  OperatorUpdates,
  RecordingCatalogAccess,
  RecordingComputingUnits,
  RecordingFileService,
  RecordingLakekeeper,
  ResultToKeep,
  SavedResultLookup,
  StubCompilingServer,
  WorkflowCompilingService,
  WorkflowCompilingServiceClient
}
import org.apache.texera.web.{TexeraWebApplication, TexeraWebConfiguration}
import org.jooq.JSON
import org.jooq.exception.DataAccessException
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.lang.reflect.Proxy
import java.net.URI
import java.nio.charset.StandardCharsets
import java.nio.file.Paths
import java.sql.Timestamp
import java.util.concurrent.Executor
import javax.ws.rs.core.{Response, UriInfo}
import javax.ws.rs.{
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  WebApplicationException
}
import scala.collection.mutable
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._
import scala.util.{Try, Using}

/**
  * Creating an execution at the Dashboard service, through [[ExecutionResource]].
  *
  * The rows are in `MockTexeraDB`; results and consoles are tables of the catalog the build's
  * tests use (the Postgres JDBC catalog in CI), in the namespaces of this suite's own
  * executions, which a create makes as on a REST catalog, its catalog users and grants kept
  * rather than made ([[RecordingCatalogAccess]]). The executions it creates take ids after
  * 962000, set in `beforeAll`, so their namespaces and their large binaries' prefixes are this
  * suite's own too. The compiling
  * service is a fixture that compiles in this JVM ([[FixtureCompilingService]]), with the
  * fixture resolvers of `TestOperators` (scan files on the local disk) unless a case binds
  * them otherwise, or a server a case asks over HTTP ([[StubCompilingServer]]); a fixture
  * file is at a place in the fixture's folder, which stands for a unit's, and the cost hints,
  * the replay log root and the warehouse switch are the creator's seams. No file service
  * runs: the suite's keeps what each create asks it to give a unit, and gives nothing, unless
  * a case has it answer otherwise ([[RecordingFileService]]). No computing unit runs: the
  * units keep the plan each create hands them, which is the plan a case reads, and answer
  * that they took it unless a case has them answer otherwise ([[RecordingComputingUnits]]).
  *
  * Users: `creatorUid` owns the workflows and most units; `readerUid` may only read
  * `testWid`, owns `readerCuid`, and has shares of `unitCuid` (READ) and `sharedCuid` (WRITE),
  * which give them nothing: units are not shared in this suite's JVM
  * (`COMPUTING_UNIT_SHARING_ENABLED` is unset); `strangerUid` has no right to `testWid` and owns
  * `strangerCuid`.
  */
class ExecutionResourceSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val creatorUid = 9601
  private val readerUid = 9602
  private val strangerUid = 9603
  private val creatorEmail = "creator-9601@example.com"

  private val testWid = 9611
  private val otherWid = 9612
  private val workflowName = "execution-resource-spec-workflow"

  private val unitCuid = 9621
  private val readerCuid = 9622
  private val terminatedCuid = 9623
  private val otherUnitCuid = 9624
  private val strangerCuid = 9625
  private val clearingCuid = 9626
  private val sharedCuid = 9627
  private val closingCuid = 9628
  private val closingOtherCuid = 9629
  private val lastRunCuid = 9630
  private val unknownCuid = 9699

  /**
    * Executions of the fixtures: a replay log to replay, none, one of another workflow, and one
    * at a location that is not an absolute URI.
    */
  private val replaySourceEid = 961901
  private val noLogEid = 961902
  private val otherWorkflowEid = 961903
  private val relativeLogEid = 961904
  private val replayLog = s"file:///tmp/texera-spec-replay-logs/$testWid/$replaySourceEid/"

  /** The executions this suite creates start after this id, far below 969001. */
  private val firstCreatedEid = 962000

  private val creatorWarehouse = s"user-$creatorUid-spec"
  private var creatorWhid: Integer = _
  private var strangerWhid: Integer = _

  // A private dataset of the creator's, with one version, and a file of it as a scan names it and
  // as the creator's resolver resolves it.
  private val notesDid = 9631
  private val notesPath = s"/dataset/$creatorEmail/execution-resource-notes/v1/2026/notes.txt"
  private val notesUri = new URI(s"dataset:///$notesDid/1/2026/notes.txt")

  private val requestUri = new URI("http://texera.example:4200/api/executions")
  private val logRoot = new URI("file:///tmp/texera-spec-replay-logs/")

  /**
    * The Dashboard's catalog access for every create of the suite: it makes each execution's
    * namespace in the catalog the build's tests use, and keeps its catalog user, its grants and
    * its token, as on a REST catalog.
    */
  private val catalogAccess = new RecordingCatalogAccess()

  /** The warehouse of an execution that names none. */
  private val defaultWarehouse = StorageConfig.icebergRESTCatalogWarehouseName

  /**
    * The namespace of every execution the suite gave tables to, in its warehouse, each dropped
    * with its tables after the suite; with those of the executions it created.
    */
  private val madeNamespaces = mutable.Set.empty[(Long, Option[String])]

  /** Makes the namespace of execution `eid` in `warehouse`, as the Dashboard makes it. */
  private def withNamespace(eid: Long, warehouse: Option[String] = None): Unit = {
    TestUtils.makeExecutionNamespace(eid, warehouse)
    madeNamespaces.synchronized(madeNamespaces += ((eid, warehouse)))
  }

  private def hasNamespace(eid: Long): Boolean =
    IcebergCatalogInstance
      .getInstance()
      .asInstanceOf[SupportsNamespaces]
      .namespaceExists(Namespace.of(ExecutionNamespace.of(eid)))

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val cfg = getDSLContext.configuration()

    Seq(
      creatorUid -> creatorEmail,
      readerUid -> "reader-9602@example.com",
      strangerUid -> "stranger-9603@example.com"
    ).foreach {
      case (uid, email) =>
        val user = new User
        user.setUid(uid)
        user.setName(s"execution-resource-user-$uid")
        user.setEmail(email)
        user.setRole(UserRoleEnum.REGULAR)
        new UserDao(cfg).insert(user)
    }

    Seq(testWid -> workflowName, otherWid -> "execution-resource-spec-other").foreach {
      case (wid, name) =>
        // The creator owns each workflow, which has the one version its executions are of.
        ResourceFixtures.workflow(
          getDSLContext,
          Integer.valueOf(creatorUid),
          name,
          description = "",
          wid = Integer.valueOf(wid)
        )
        ResourceFixtures.workflowVersion(
          getDSLContext,
          Integer.valueOf(wid),
          "{}",
          new Timestamp(System.currentTimeMillis())
        )
    }
    ResourceFixtures.share(
      getDSLContext,
      Integer.valueOf(testWid),
      Integer.valueOf(readerUid),
      PrivilegeEnum.READ
    )

    Seq(
      (unitCuid, creatorUid, false),
      (readerCuid, readerUid, false),
      (terminatedCuid, creatorUid, true),
      (otherUnitCuid, creatorUid, false),
      (strangerCuid, strangerUid, false),
      (clearingCuid, creatorUid, false),
      (sharedCuid, creatorUid, false),
      (closingCuid, creatorUid, false),
      (closingOtherCuid, creatorUid, false),
      (lastRunCuid, creatorUid, false)
    ).foreach {
      case (cuid, owner, terminated) =>
        ResourceFixtures.computingUnit(
          getDSLContext,
          Integer.valueOf(owner),
          s"execution-resource-unit-$cuid",
          uri = "local://test",
          resourceJson = "{}",
          terminateTime = if (terminated) new Timestamp(System.currentTimeMillis()) else null,
          cuid = Integer.valueOf(cuid),
          creationTime = new Timestamp(System.currentTimeMillis())
        )
    }
    Seq(unitCuid -> PrivilegeEnum.READ, sharedCuid -> PrivilegeEnum.WRITE).foreach {
      case (cuid, privilege) =>
        ResourceFixtures.share(
          getDSLContext,
          Integer.valueOf(cuid),
          Integer.valueOf(readerUid),
          privilege
        )
    }

    ResourceFixtures.dataset(
      getDSLContext,
      Integer.valueOf(creatorUid),
      "execution-resource-notes",
      did = Integer.valueOf(notesDid)
    )
    ResourceFixtures.datasetVersion(
      getDSLContext,
      Integer.valueOf(notesDid),
      Integer.valueOf(creatorUid),
      name = "v1"
    )

    creatorWhid = insertWarehouse(creatorUid, creatorWarehouse)
    strangerWhid = insertWarehouse(strangerUid, s"user-$strangerUid-spec")

    insertExecution(replaySourceEid, testWid, unitCuid, status = 3, logLocation = Some(replayLog))
    insertExecution(noLogEid, testWid, unitCuid, status = 3)
    insertExecution(otherWorkflowEid, otherWid, unitCuid, status = 3, logLocation = Some(replayLog))
    insertExecution(relativeLogEid, testWid, unitCuid, status = 3, Some("relative/logs/"))

    // Executions created below take ids after every fixture's. The table is qualified from the
    // generated metadata, as the connection's search_path does not hold texera_db.
    getDSLContext.execute(
      "select setval(pg_get_serial_sequence(?, ?), ?, true)",
      s"${WORKFLOW_EXECUTIONS.getSchema.getName}.${WORKFLOW_EXECUTIONS.getName}",
      WORKFLOW_EXECUTIONS.EID.getName,
      Integer.valueOf(firstCreatedEid)
    )
  }

  override protected def afterAll(): Unit =
    try {
      (madeNamespaces ++ catalogAccess.opened.keys.map(_ -> None)).foreach {
        case (eid, warehouse) => Try(ExecutionTables.dropNamespace(eid, warehouse))
      }
    } finally {
      closeConnectionPool()
      super.afterAll()
    }

  // --- fixtures ---

  private def insertWarehouse(uid: Int, name: String): Integer = {
    val row = getDSLContext.newRecord(USER_WAREHOUSE)
    row.setUid(uid)
    row.setName(name)
    row.setLakekeeperWarehouseName(name)
    row.setLakekeeperWarehouseId(java.util.UUID.randomUUID())
    row.setFlavor(UserWarehouseFlavorEnum.local)
    row.store()
    row.getWhid
  }

  /**
    * Execution `eid`, as a unit left it at `status`: one that ended is closed as it ended,
    * unless it is to be `open`, as it is until the closing job has looked at it.
    */
  private def insertExecution(
      eid: Int,
      wid: Int,
      cuid: Int,
      status: Short,
      logLocation: Option[String] = None,
      uid: Int = creatorUid,
      open: Boolean = false,
      whid: Option[Integer] = None
  ): Unit = {
    val closed = !open && WorkflowExecutionStatus.Ended.contains(status)
    // Its newest version: a create keeps what it ran as a version of its own.
    val vid = getDSLContext
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(Integer.valueOf(wid)))
      .orderBy(WORKFLOW_VERSION.VID.desc())
      .limit(1)
      .fetchOneInto(classOf[Integer])
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.EID, Integer.valueOf(eid))
      .set(WORKFLOW_EXECUTIONS.VID, vid)
      .set(WORKFLOW_EXECUTIONS.UID, Integer.valueOf(uid))
      .set(WORKFLOW_EXECUTIONS.CUID, Integer.valueOf(cuid))
      .set(WORKFLOW_EXECUTIONS.LOG_LOCATION, logLocation.orNull)
      .set(WORKFLOW_EXECUTIONS.WHID, whid.orNull)
      .set(WORKFLOW_EXECUTIONS.OUTCOME, if (closed) java.lang.Short.valueOf(status) else null)
      .set(
        WORKFLOW_EXECUTIONS.ENDED_AT,
        if (closed) new Timestamp(System.currentTimeMillis()) else null
      )
      .execute()
  }

  /** Gives execution `eid` of `wid` its console table. */
  private def withConsole(wid: Int, eid: Int): URI = {
    val uri = ConsoleMessageStore.consoleUri(
      WorkflowIdentity(wid.toLong),
      ExecutionIdentity(eid.toLong),
      None
    )
    withNamespace(eid.toLong)
    ConsoleMessageStore.create(uri)
    uri
  }

  private def hasTable(uri: URI): Boolean = Try(DocumentFactory.openDocument(uri)).isSuccess

  private def executionCount: Int = getDSLContext.fetchCount(WORKFLOW_EXECUTIONS)

  private def row(eid: Long): WorkflowExecutions =
    new WorkflowExecutionsDao(getDSLContext.configuration())
      .fetchOneByEid(Integer.valueOf(eid.toInt))

  /** The result tables recorded for execution `eid`: each port, its table and output mode. */
  private def resultRowsOf(eid: Long): Seq[(String, String, String)] =
    getDSLContext
      .select(
        OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID,
        OPERATOR_PORT_EXECUTIONS.RESULT_URI,
        OPERATOR_PORT_EXECUTIONS.OUTPUT_MODE
      )
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID.eq(Integer.valueOf(eid.toInt)))
      .orderBy(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID)
      .fetch()
      .asScala
      .map(row => (row.value1(), row.value2(), row.value3().getLiteral))
      .toSeq

  /** The cost hints the creator is handed, and the (workflow, user) each load asked for. */
  private class RecordingHints(hints: Option[CostHints]) extends CostHintsLoader(1) {
    val asked: mutable.ListBuffer[(Long, Int)] = mutable.ListBuffer.empty
    override def load(wid: Long, uid: Int): Option[CostHints] = {
      asked += ((wid, uid))
      hints
    }
  }

  /** Cost hints that cannot be found, for a reason that is not the workflow's: `failure`. */
  private class FailingHints(failure: RuntimeException) extends RecordingHints(None) {
    override def load(wid: Long, uid: Int): Option[CostHints] = throw failure
  }

  /** The emails the closers of this suite would have sent: none leaves it. */
  private val sentEmails = mutable.ListBuffer.empty[EmailMessage]

  /**
    * A closer whose emails are noted in `sentEmails`, on the thread that closes, and whose lake
    * calls are the stores' unless `label` is given.
    */
  private def recordingCloser(
      label: URI => Option[ExecutionLabel] = ExecutionLogStore.label
  ): ExecutionCloser =
    new ExecutionCloser(
      label = label,
      emails = new WorkflowEmailNotifier((message, _) => {
        sentEmails.synchronized(sentEmails += message)
        Right(())
      }),
      emailThread = _.run()
    )

  /** What a unit answers a plan it is handed: that it took it, unless a case says otherwise. */
  @volatile private var unitAnswer: Handover = Taken

  /** The units' side of every create of the suite: they keep each plan handed over. */
  private val handedOver = new RecordingComputingUnits(unitAnswer)

  /**
    * The file service's side of every create of the suite, unless a case gives another: it
    * keeps what it is asked to give a unit.
    */
  private val givenFiles = new RecordingFileService()

  /** Runs `body` while a unit answers `answer` to the plan it is handed. */
  private def whileUnitAnswers[T](answer: Handover)(body: => T): T = {
    unitAnswer = answer
    try body
    finally unitAnswer = Taken
  }

  /** An expiry whose lake calls are the stores', and which deletes no large binary. */
  private val expiryWithoutBinaries =
    new ExecutionExpiry(warehousesEnabled = false, deleteBinaries = _ => (), access = catalogAccess)

  /**
    * The creator under test, set up as the case needs. Its compiling service compiles in this
    * JVM, bound to the fixture files and versions in place of a user's, each file at a place in
    * the fixture's folder. `resolvedFor` records the user each plan was bound for. The
    * site's settings stay the ones the database holds, and the earlier executions a create has
    * closed are closed on its own thread, unless a case says otherwise.
    *
    * @param bindings  what the compiling service binds a plan to, given what the deployment
    *                  binds it to for its user; the fixtures', unless a case gives another
    * @param files     the file service a unit is given a plan's files by; the suite's, which
    *                  keeps what it is asked
    * @param compiling the compiling service, for a case that asks one of its own
    * @param units     the units the plans are handed to; the suite's, which keep them
    * @param access    makes each execution's namespace and token; the suite's, which keeps them
    */
  private class FixtureCreator(
      logRoot: Option[URI] = None,
      warehouses: Boolean = false,
      val hints: RecordingHints = new RecordingHints(None),
      bindings: CompileFor.Run => CompileFor.Run = _ => TestUtils.fixtureBindings,
      files: FileServiceClient = givenFiles,
      background: Executor = _.run(),
      closer: ExecutionCloser = recordingCloser(),
      expiry: ExecutionExpiry = expiryWithoutBinaries,
      compileDeadline: FiniteDuration = ExecutionCreator.CompileDeadline,
      val resolvedFor: mutable.ListBuffer[Integer] = mutable.ListBuffer.empty,
      compiling: Option[WorkflowCompilingService] = None,
      units: ComputingUnitClient = handedOver,
      access: ExecutionCatalogAccess = catalogAccess,
      lookLimit: FiniteDuration = ExecutionCreator.LookLimit
  ) extends ExecutionCreator(
        compiling = compiling.getOrElse(
          new FixtureCompilingService(
            pathsFor = _ => WorkflowOf.pathsOf(sentVersions),
            bindingsFor = uid => {
              resolvedFor += uid
              val forUser = PlanToRun.bindingsFor(uid)
              bindings(forUser).copy(settings = forUser.settings)
            }
          )
        ),
        units = units,
        files = files,
        replayLogRoot = logRoot,
        warehousesEnabled = warehouses,
        costHints = hints,
        background = background,
        closer = closer,
        compileDeadline = compileDeadline,
        expiry = expiry,
        access = access,
        lookLimit = lookLimit
      )

  private def sessionUser(uid: Int): SessionUser = {
    val user = new User
    user.setUid(uid)
    user.setName(s"execution-resource-user-$uid")
    user.setEmail(if (uid == creatorUid) creatorEmail else s"user-$uid@example.com")
    user.setRole(UserRoleEnum.REGULAR)
    new SessionUser(user)
  }

  private val uriInfo: UriInfo =
    Proxy
      .newProxyInstance(
        classOf[UriInfo].getClassLoader,
        Array[Class[_]](classOf[UriInfo]),
        (_, method, _) =>
          method.getName match {
            case "getRequestUri" => requestUri
            case other           => throw new UnsupportedOperationException(other)
          }
      )
      .asInstanceOf[UriInfo]

  private def post(
      request: CreateExecutionRequest,
      uid: Int = creatorUid,
      creator: FixtureCreator = new FixtureCreator()
  ): Response =
    resource(creator)
      .create(request, sessionUser(uid), uriInfo, FixtureCompilingService.authorizationOf(uid))

  /** The resource, whose executions `creator` creates, and starts once they are approved. */
  private def resource(
      creator: FixtureCreator = new FixtureCreator(),
      records: ExecutionRecordReader = new ExecutionRecordReader(),
      savedResults: SavedResultLookup = new SavedResultLookup()
  ): ExecutionResource =
    new ExecutionResource(
      creator,
      new ExecutionApprovals(creator),
      new OperatorUpdates(),
      records,
      savedResults
    )

  private def named[T <: LogicalOp](op: T, id: String): T = {
    op.setOperatorId(id)
    op
  }

  private def link(from: String, to: String): LogicalLink =
    LogicalLink(OperatorIdentity(from), PortIdentity(), OperatorIdentity(to), PortIdentity())

  /** A scan of a fixture file, then a search on what it reads. */
  private def searchPlan(): LogicalPlanPojo =
    LogicalPlanPojo(
      List(
        named(TestOperators.smallCsvScanOpDesc(), "scan"),
        named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "search")
      ),
      List(link("scan", "search")),
      List.empty,
      List.empty
    )

  /** A scan with no file chosen, then a search on what it would read. */
  private def brokenPlan(): LogicalPlanPojo =
    LogicalPlanPojo(
      List(
        named(new CSVScanSourceOpDesc(), "scan"),
        named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "search")
      ),
      List(link("scan", "search")),
      List.empty,
      List.empty
    )

  private val sentSettings = WorkflowSettings(77, ExecutionMode.MATERIALIZED)

  private def request(
      plan: LogicalPlanPojo = searchPlan(),
      wid: Long = testWid,
      cuid: Int = unitCuid,
      settings: WorkflowSettings = sentSettings,
      emailNotificationEnabled: Boolean = false,
      warehouseId: Option[Int] = None,
      replay: Option[ReplayExecutionInfo] = None,
      target: Option[String] = None
  ): CreateExecutionRequest =
    CreateExecutionRequest(
      wid = wid,
      executionName = "spec-execution",
      workflow = Option(plan).map(TestUtils.sentWorkflow(_, settings, sentVersions)).orNull,
      emailNotificationEnabled = emailNotificationEnabled,
      computingUnitId = cuid,
      warehouseId = warehouseId,
      replayFromExecution = replay,
      target = target
    )

  /** The execution a 201 created, with the plan the create handed its unit. */
  private def created(response: Response): CreatedExecution = {
    withClue(s"${response.getEntity}: ") { response.getStatus shouldBe 201 }
    handedOver.created(response.getEntity.asInstanceOf[CreateExecutionResponse])
  }

  private def compileFailure(response: Response): CreateExecutionFailure = {
    response.getStatus shouldBe 400
    response.getEntity.asInstanceOf[CreateExecutionFailure]
  }

  /** The plan the create of `execution` handed over, read as a computing unit reads it. */
  private def planOf(execution: CreatedExecution): ExecutionPlan =
    PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(execution.plan))

  /** The id of the execution created last. */
  private def newestEid: Int =
    getDSLContext
      .select(WORKFLOW_EXECUTIONS.EID)
      .from(WORKFLOW_EXECUTIONS)
      .orderBy(WORKFLOW_EXECUTIONS.EID.desc())
      .limit(1)
      .fetchOneInto(classOf[Integer])
      .intValue()

  /** The descriptor `plan` gives the executor of operator `id`, as JSON. */
  private def descriptorOf(plan: ExecutionPlan, id: String): JsonNode =
    plan.plan.getPhysicalOpsOfLogicalOp(OperatorIdentity(id)).head.opExecInitInfo match {
      case OpExecWithClassName(_, descString) => objectMapper.readTree(descString)
      case other                              => fail(s"the executor of $id is $other")
    }

  /** What `plan` says operator `id` reads from outside the run. */
  private def inputsOf(plan: ExecutionPlan, id: String): OperatorInputs =
    plan.plan.getPhysicalOpsOfLogicalOp(OperatorIdentity(id)).head.inputs

  /** A scan of the creator's private dataset file, which reads nothing of it to compile. */
  private def notesPlan(): LogicalPlanPojo = {
    val scan = named(new FileScanSourceOpDesc(), "notes")
    scan.fileName = Some(notesPath)
    LogicalPlanPojo(List(scan), List.empty, List.empty, List.empty)
  }

  /** The place of the creator's dataset file in the file space, as the compiling service finds it. */
  private val notesPlace = s"datasets/$notesDid/1/2026/notes.txt"

  /** What a scan of the creator's dataset file reads in a plan: the file, at its place. */
  private def readAtItsPlace: OperatorInputs =
    OperatorInputs(files = Seq(InputFile(notesUri.toASCIIString, notesPlace)))

  /**
    * A creator whose compiling service binds a plan as the deployment binds it for its user,
    * files resolved as the user may read them, but for where a file is, which `locate` says in
    * place of the file space, and whose unit is given files by `files`.
    */
  private def creatorLocatingWith(
      locate: URI => String = _ => notesPlace,
      files: FileServiceClient = givenFiles
  ): FixtureCreator =
    new FixtureCreator(
      bindings = _.copy(locator = (file => locate(file)): InputFileLocator),
      files = files
    )

  /**
    * What the file service is asked, to give unit `cuid` the files at `places`, and every file
    * of the versions at `versions`, for user `uid`.
    */
  private def askedToGive(
      cuid: Int,
      places: Seq[String],
      uid: Int = creatorUid,
      versions: Seq[String] = Nil
  ): Attached =
    Attached(
      cuid,
      places,
      versions,
      FixtureCompilingService.authorizationOf(uid),
      ExecutionCreator.AttachDeadline
    )

  /** The dataset version of the creator's private dataset, as a File Lister names it. */
  private val notesVersionPath = s"/dataset/$creatorEmail/execution-resource-notes/v1"

  /**
    * The versions the suite's workflows read, by the path their operators name each by: the
    * creator's private dataset's, beside the fixtures' ([[WorkflowOf.versions]]).
    */
  private val sentVersions: Map[String, (Int, Int)] =
    WorkflowOf.versions + (notesVersionPath -> ((notesDid, 1)))

  /** A File Lister of the version at `versionPath`, then a File Scan From Input of its files. */
  private def listedPlan(versionPath: String): LogicalPlanPojo = {
    val lister = named(new FileListerSourceOpDesc(), "lister")
    lister.datasetVersionPath = versionPath
    LogicalPlanPojo(
      List(lister, named(new FileScanOpDesc(), "scan")),
      List(link("lister", "scan")),
      List.empty,
      List.empty
    )
  }

  /**
    * The message of the refusal `body` throws, which answers `status`; the refusal must leave no
    * execution behind.
    */
  private def refused(status: Int)(body: => Any): String = {
    val before = executionCount
    val refusal = intercept[WebApplicationException](body)
    refusal.getResponse.getStatus shouldBe status
    executionCount shouldBe before
    refusal.getMessage
  }

  /**
    * The message of the 400 `body` throws for a workflow the compiling service cannot read. The
    * service is asked once the execution's row exists, so the refusal leaves the execution
    * behind, failed, and closed by its create with why.
    */
  private def refusedByCompiler(body: => Any): String = {
    val before = executionCount
    val since = System.currentTimeMillis()
    val refusal = intercept[BadRequestException](body)
    refusal.getResponse.getStatus shouldBe 400
    executionCount shouldBe before + 1
    val eid = newestEid.toLong
    closedAtCreate(eid, s"compile error: ${refusal.getMessage}", since)
    refusal.getMessage
  }

  /**
    * Fails unless the create of execution `eid`, which failed after `since`, closed the row
    * itself: as failed for `reason`, by no log, and as an execution no unit ever started, whose
    * results are marked expired and which holds nothing.
    */
  private def closedAtCreate(eid: Long, reason: String, since: Long): Unit = {
    val closed = row(eid)
    closed.getOutcome shouldBe WorkflowExecutionStatus.Failed
    closed.getOutcomeReason shouldBe reason
    closed.getOutcomeFromLog shouldBe false
    closed.getEndedAt.getTime should be >= (since - 1000)
    closed.getEndedAt.getTime should be <= (System.currentTimeMillis() + 1000)
    closed.getResultsExpiredAt shouldBe closed.getEndedAt
    closed.getStoredBytes shouldBe 0L
  }

  private lazy val dashboardMapper: ObjectMapper = {
    val application = new TexeraWebApplication
    val bootstrap = new Bootstrap[TexeraWebConfiguration](application)
    application.initialize(bootstrap)
    bootstrap.getObjectMapper
  }

  // --- created ---

  "ExecutionResource.create" should
    "record the execution as Created, hand its plan made for the creator to its unit, and answer 201 with its id" in {
    val creator = new FixtureCreator()
    val sent = request()
    val before = System.currentTimeMillis()
    val handedBefore = handedOver.starts.size
    val givenBefore = givenFiles.attaches.size

    val answer = post(sent, creator = creator)
    val execution = created(answer)

    execution.eid should be > firstCreatedEid.toLong
    // The answer is the execution's id, and nothing of its plan.
    answer.getEntity shouldBe CreateExecutionResponse(execution.eid)
    // The plan went to the unit the execution was created for, once, for the caller, with the
    // token the execution's catalog requests carry.
    val token = catalogAccess.opened.get(execution.eid)
    token shouldBe defined
    handedOver.starts.drop(handedBefore) shouldBe Seq(
      RecordingComputingUnits.Handed(unitCuid, execution.plan, creatorUid, token)
    )
    // The run writes into a namespace of its own, which only its catalog user may use.
    hasNamespace(execution.eid) shouldBe true
    val user = ExecutionCatalogAccess.userOf(execution.eid)
    catalogAccess.management.calls should contain allOf (
      RecordingLakekeeper.UserMade(user, s"execution ${execution.eid}"),
      RecordingLakekeeper.Granted(
        RecordingLakekeeper.idOf(defaultWarehouse, ExecutionNamespace.of(execution.eid)),
        user,
        ExecutionCatalogAccess.Grants
      )
    )
    catalogAccess.management.revokedSinceMade(user) shouldBe false

    val stored = row(execution.eid)
    // Open: nothing of its closing record is written until it is over.
    stored.getOutcome shouldBe null
    stored.getOutcomeReason shouldBe null
    stored.getEndedAt shouldBe null
    stored.getOutcomeFromLog shouldBe false
    stored.getResultsExpiredAt shouldBe null
    stored.getStoredBytes shouldBe null
    stored.getStartingTime.getTime should be >= (before - 1000)
    stored.getUid shouldBe creatorUid
    stored.getCuid shouldBe unitCuid
    stored.getWhid shouldBe null
    stored.getName shouldBe "spec-execution"
    stored.getLogLocation shouldBe null

    val plan = planOf(execution)
    // The request asked for no email.
    stored.getNotification shouldBe null

    plan.context.workflowId shouldBe WorkflowIdentity(testWid)
    plan.context.executionId shouldBe ExecutionIdentity(execution.eid)
    plan.context.warehouse shouldBe None
    plan.context.workflowSettings.dataTransferBatchSize shouldBe 77
    plan.context.workflowSettings.executionMode shouldBe ExecutionMode.MATERIALIZED
    // The compiler found the ports whose results are stored: those of the last operator.
    plan.context.workflowSettings.outputPortsNeedingStorage.map(_.opId.logicalOpId) shouldBe
      Set(OperatorIdentity("search"))
    plan.plan.operators.map(_.id.logicalOpId) shouldBe
      Set(OperatorIdentity("scan"), OperatorIdentity("search"))
    plan.replay shouldBe None
    plan.replayLog shouldBe None
    // The scan's file is the one file the plan reads, which the plan gives the scan by its
    // place in the file space: nothing in the plan opens the file, or grows old.
    val scanned = TestOperators.localFileUri(TestOperators.CountrySalesSmallCsvPath)
    val files = inputsOf(plan, "scan").files
    files shouldBe Seq(InputFile(scanned.toASCIIString, FixtureInputs.locator.locate(scanned)))
    inputsOf(plan, "search") shouldBe OperatorInputs.defaultInstance
    execution.plan should not include "expiresAtMs"
    execution.plan should not include "\"url\""
    // The unit was given that file, once, with the caller's own token: the file service gives
    // a unit what its user may read.
    givenFiles.attaches.drop(givenBefore) shouldBe Seq(askedToGive(unitCuid, files.map(_.place)))

    // Where the run writes each result the plan keeps, recorded for the result service: the
    // last operator's, in the table the plan names for its port.
    plan.resultTables.map(_.port.opId.logicalOpId) shouldBe Seq(OperatorIdentity("search"))
    resultRowsOf(execution.eid) shouldBe plan.resultTables.map(table =>
      (
        table.port.serializeAsString,
        table.uri.toString,
        ExecutionsMetadataPersistService.outputModeEnumOf(table.mode).getLiteral
      )
    )

    // Compiled as the creator may read files, datasets and models.
    creator.resolvedFor.toSet shouldBe Set(Integer.valueOf(creatorUid))
  }

  it should "save the cost hints of the creator's runs of the workflow with the plan" in {
    val hints = CostHints(ExecutionIdentity(replaySourceEid), Map("scan" -> 2.5, "gone" -> 0.0))
    val creator = new FixtureCreator(hints = new RecordingHints(Some(hints)))

    val plan = planOf(created(post(request(), creator = creator)))

    plan.context.costHints shouldBe Some(hints)
    creator.hints.asked.toList shouldBe List((testWid.toLong, creatorUid))
  }

  it should "keep where the run writes its replay log, in the row and in the plan" in {
    val execution =
      created(post(request(), creator = new FixtureCreator(logRoot = Some(logRoot))))

    // <root>/<wid>/<eid>/, as the root resolves it (java.net.URI drops the empty authority).
    val location = s"file:/tmp/texera-spec-replay-logs/$testWid/${execution.eid}/"
    row(execution.eid).getLogLocation shouldBe location
    planOf(execution).replayLog shouldBe Some(new URI(location))
  }

  it should "save the replay log the run replays with the plan" in {
    val execution = created(
      post(request(replay = Some(ReplayExecutionInfo(replaySourceEid, "interaction-1"))))
    )

    planOf(execution).replay shouldBe Some(
      ReplaySource(ExecutionIdentity(replaySourceEid), new URI(replayLog), "interaction-1")
    )
  }

  it should "write into the creator's warehouse while per-user warehouses are enabled" in {
    val execution = created(
      post(
        request(warehouseId = Some(creatorWhid)),
        creator = new FixtureCreator(warehouses = true)
      )
    )

    row(execution.eid).getWhid shouldBe creatorWhid
    planOf(execution).context.warehouse shouldBe Some(creatorWarehouse)
  }

  it should "run under the site's mode a workflow whose settings name none" in {
    val sent = request()
    sent.workflow.get("settings").asInstanceOf[ObjectNode].remove("executionMode")

    val plan = planOf(created(post(sent)))

    plan.context.workflowSettings.dataTransferBatchSize shouldBe 77
    plan.context.workflowSettings.executionMode shouldBe WorkflowSettings().executionMode
    plan.context.workflowSettings.outputPortsNeedingStorage should not be empty
  }

  it should "save the plan under the site's CSV column limit as it stands" in {
    // The limit is fixed in the plan when the execution is created: the unit that runs it asks
    // the site for none.
    val scan = named(TestOperators.smallCsvScanOpDesc(), "scan")
    SiteSettings.upsert(getDSLContext, "csv_parser_max_columns", "731", "spec")
    try {
      val sent = LogicalPlanPojo(List(scan), List.empty, List.empty, List.empty)

      val plan = planOf(created(post(request(plan = sent))))

      inputsOf(plan, "scan").csvParserMaxColumns shouldBe Some(731)
    } finally {
      getDSLContext
        .deleteFrom(SITE_SETTINGS)
        .where(SITE_SETTINGS.KEY.eq("csv_parser_max_columns"))
        .execute()
    }
  }

  it should "name each file the creator may read by its place, in what its scan reads and nowhere else, and have the unit given it" in {
    val located = mutable.ListBuffer.empty[URI]
    val files = new RecordingFileService()
    val creator = creatorLocatingWith(
      locate = { file =>
        located += file
        notesPlace
      },
      files = files
    )

    val execution = created(post(request(plan = notesPlan()), creator = creator))
    val plan = planOf(execution)

    // Resolved for the creator, by the name as typed, and that file located.
    located.toList shouldBe List(notesUri)
    inputsOf(plan, "notes") shouldBe readAtItsPlace
    descriptorOf(plan, "notes").get("fileName").asText() shouldBe notesUri.toASCIIString
    // The plan holds the place once: in what the scan reads, and not in the scan's descriptor.
    execution.plan.split(notesPlace, -1) should have length 2
    descriptorOf(plan, "notes").toString should not include notesPlace
    // The creator's unit was given the file, by that place, with the creator's own token.
    files.attaches shouldBe Seq(askedToGive(unitCuid, Seq(notesPlace)))
  }

  it should "refuse a file its creator may not read as the scan's error, and have no unit given it" in {
    // The reader may read the workflow and run it on a unit of their own, but not the dataset
    // its scan names, which is the creator's and private.
    val files = new RecordingFileService()
    val creator = creatorLocatingWith(files = files)
    def createdByReader(): Response =
      post(request(plan = notesPlan(), cuid = readerCuid), uid = readerUid, creator = creator)

    val failure = compileFailure(createdByReader())

    failure.operatorErrors.keySet shouldBe Set("notes")
    val error = failure.operatorErrors("notes")
    error.`type` shouldBe COMPILATION_ERROR
    error.message should startWith("org.apache.commons.vfs2.FileNotFoundException")
    error.message should include(notesPath)
    files.attaches shouldBe empty
    row(failure.eid).getOutcome shouldBe 4

    // Once the dataset is shared with the reader, the same request makes a plan that names the
    // file, and the reader's unit is given it, with the reader's own token.
    ResourceFixtures.share(
      getDSLContext,
      Integer.valueOf(notesDid),
      Integer.valueOf(readerUid),
      PrivilegeEnum.READ
    )
    try {
      val plan = planOf(created(createdByReader()))

      inputsOf(plan, "notes") shouldBe readAtItsPlace
      files.attaches shouldBe Seq(askedToGive(readerCuid, Seq(notesPlace), uid = readerUid))
    } finally {
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(Integer.valueOf(notesDid)))
        .execute()
    }
  }

  // --- Python environments ---

  /** Makes user `uid`'s environment `name`, based on Default, adding `requirements`. */
  private def saveEnvironment(uid: Int, name: String, requirements: Seq[String]): Int = {
    Environments.syncBuiltins(getDSLContext)
    Environments
      .create(getDSLContext, Integer.valueOf(uid), name, None, None, requirements, gpu = false)
      .fold(refusal => fail(refusal.message), identity)
      .intValue
  }

  /** A text source, then a Python UDF, `udf`, that runs in the environment `picked`, or Default's. */
  private def udfPlanIn(picked: Option[Int]): LogicalPlanPojo = {
    val text = named(new TextInputSourceOpDesc(), "text")
    text.textInput = "one\ntwo"
    val udf = named(TestOperators.pythonOpDesc(), "udf")
    picked.foreach(rid => udf.environment = rid)
    LogicalPlanPojo(List(text, udf), List(link("text", "udf")), List.empty, List.empty)
  }

  /**
    * A creator bound to the fixtures, but for the environments, which are bound as the
    * deployment binds them for its user: to the catalog's environments the user may use.
    */
  private def creatorOfOwnEnvironments(): FixtureCreator =
    new FixtureCreator(
      bindings = forUser => TestUtils.fixtureBindings.copy(environments = forUser.environments)
    )

  /** The environment the plan of `execution` gives its operator `udf`. */
  private def environmentOf(execution: CreatedExecution): PythonEnvironmentRef =
    planOf(execution).plan
      .getOperator(PhysicalOpIdentity(OperatorIdentity("udf"), "main"))
      .pythonEnvironment

  it should "bind a UDF to the newest version of the environment its creator picked, in the plan" in {
    val nlp = saveEnvironment(creatorUid, "nlp", Seq("Tabulate==0.9.0"))
    val creator = creatorOfOwnEnvironments()

    val execution = created(post(request(plan = udfPlanIn(Some(nlp))), creator = creator))

    // The creator's newest version, on its build and Default's under it, each at its place:
    // asked for, as none is made yet, so the unit that runs the plan waits for them there.
    val PythonEnvironmentRef.Bound(environment, requested) = environmentOf(execution)
    requested shouldBe PythonEnvironmentRef.Requested(picked = Some(nlp))
    (environment.name, environment.rid, environment.version) shouldBe (("nlp", nlp, 1))
    environment.builds should have size 2
    environment.builds.head.place should startWith(s"$nlp/1/")
    environment.builds.last.place should not startWith s"$nlp/"
    // Its workers run on any node of the unit: each makes the environments of its workers ready.
    planOf(execution).plan
      .getOperator(PhysicalOpIdentity(OperatorIdentity("udf"), "main"))
      .locationPreference shouldBe None
    // A UDF that picks none runs in Default's newest version.
    val inDefault = created(post(request(plan = udfPlanIn(None)), creator = creator))
    val PythonEnvironmentRef.Bound(default, _) = environmentOf(inDefault)
    (default.name, default.builds) shouldBe (("Default", environment.builds.tail))
    creator.resolvedFor.toList shouldBe List.fill(2)(Integer.valueOf(creatorUid))
    // Each execution records what its UDF runs in, and nothing of the text source: the version,
    // and the version's own build, which is not made yet, so its Python is not known.
    ExecutionEnvironments.of(execution.eid) shouldBe Seq(
      ExecutionEnvironments.OperatorEnvironment(
        "udf",
        Some(nlp),
        "nlp",
        1,
        Some(environment.top.key),
        None,
        Some("CPU")
      )
    )
    ExecutionEnvironments.of(inDefault.eid) shouldBe Seq(
      ExecutionEnvironments.OperatorEnvironment(
        "udf",
        Some(default.rid),
        "Default",
        default.version,
        Some(default.top.key),
        None,
        Some("CPU")
      )
    )
  }

  it should "refuse an environment its creator may not use as the UDF's error, another user's private one included" in {
    val strangers = saveEnvironment(strangerUid, "strangers-own", Seq("tabulate==0.9.0"))

    Seq(strangers, strangers + 1000).foreach { rid =>
      withClue(s"$rid: ") {
        val failure = compileFailure(
          post(request(plan = udfPlanIn(Some(rid))), creator = creatorOfOwnEnvironments())
        )

        failure.operatorErrors.keySet shouldBe Set("udf")
        val error = failure.operatorErrors("udf")
        error.`type` shouldBe COMPILATION_ERROR
        error.operatorId shouldBe "udf"
        error.message shouldBe "org.apache.texera.common.compiler.PythonEnvironmentNotResolved: " +
          s"The environment picked for this operator (id $rid) is not one you can use: it was " +
          "removed, or it is someone else's and is not shared with you. Pick another, or none."
        // No plan is made to run in another environment, or in none, and nothing is recorded.
        row(failure.eid).getOutcome shouldBe 4
        ExecutionEnvironments.of(failure.eid) shouldBe empty
      }
    }
  }

  it should "refuse a UDF bound to a version whose build failed as the UDF's error, with the builder's reason" in {
    val broken = saveEnvironment(creatorUid, "broken", Seq("nosuchpackage==1"))
    // The unit manager's builder could not make it.
    getDSLContext
      .update(ENVIRONMENT_BUILD)
      .set(ENVIRONMENT_BUILD.STATUS, EnvironmentBuildStatusEnum.FAILED)
      .set(ENVIRONMENT_BUILD.ERROR, "Because nosuchpackage was not found in the package registry.")
      .where(ENVIRONMENT_BUILD.EVID.eq(Environments.newest(getDSLContext, broken).get.getEvid))
      .execute()

    val failure = compileFailure(
      post(request(plan = udfPlanIn(Some(broken))), creator = creatorOfOwnEnvironments())
    )

    failure.operatorErrors("udf").message shouldBe
      "org.apache.texera.common.compiler.PythonEnvironmentNotResolved: broken, version 1 could " +
        "not be built: Because nosuchpackage was not found in the package registry."
    row(failure.eid).getOutcome shouldBe 4
  }

  it should "answer 500, not the UDF's error, when an environment cannot be resolved for a reason not the workflow's" in {
    val databaseDown = new DataAccessException("the database does not answer")
    val creator = new FixtureCreator(
      bindings = _ => TestUtils.fixtureBindings.copy(environments = _ => throw databaseDown)
    )

    val failure = intercept[InternalServerErrorException] {
      post(request(plan = udfPlanIn(None)), creator = creator)
    }

    failure.getResponse.getStatus shouldBe 500
    // The compiling service's own failure, of which the Dashboard has only the status.
    failure.getCause shouldBe a[CompileRefused]
    failure.getMessage shouldBe
      s"Execution $newestEid could not be created: its plan could not be made."
    row(newestEid.toLong).getOutcome shouldBe 4
  }

  it should "list each File Lister's dataset version and name the files listed by their places, in what is read and nowhere else, and have the unit given them" in {
    val files = FixtureInputs.datasetFiles.map {
      case (file, _) => s"${FixtureInputs.datasetVersionPath}/$file"
    }
    val places = FixtureInputs.datasetFiles.map {
      case (_, localPath) => FixtureInputs.placeOf(Paths.get(localPath))
    }
    val givenBefore = givenFiles.attaches.size

    val execution =
      created(post(request(plan = listedPlan(FixtureInputs.datasetVersionPath))))
    val plan = planOf(execution)

    // The File Lister is given the version's listing to output, and the File Scan From Input
    // each file listed, at its place.
    inputsOf(plan, "lister") shouldBe OperatorInputs(listing = Some(FileListing(files)))
    val read = inputsOf(plan, "scan")
    read.files.map(file => file.name -> file.place) shouldBe files.zip(places)
    read.listing shouldBe None
    // Neither is in a descriptor: the File Lister's names the dataset version by its path, and
    // neither what it lists nor a place.
    val listerDescriptor = descriptorOf(plan, "lister").toString
    listerDescriptor should include(FixtureInputs.datasetVersionPath)
    files.foreach(file => listerDescriptor should not include file)
    places.foreach { place =>
      listerDescriptor should not include place
      descriptorOf(plan, "scan").toString should not include place
    }
    // The unit was given every file listed, in one request.
    givenFiles.attaches.drop(givenBefore) shouldBe Seq(askedToGive(unitCuid, places.sorted))
  }

  it should "refuse a dataset version its creator may not read as the File Lister's error, and list nothing of it" in {
    // Bound as the deployment binds a plan for its user. The reader may read the workflow and
    // run it on a unit of their own, but not the dataset its File Lister names, which is the
    // creator's and private: the version is refused before the storage is asked what it holds.
    def createdByReader(): Response =
      post(
        request(plan = listedPlan(notesVersionPath), cuid = readerCuid),
        uid = readerUid,
        creator = new FixtureCreator(bindings = identity)
      )

    val failure = compileFailure(createdByReader())

    failure.operatorErrors.keySet shouldBe Set("lister")
    val error = failure.operatorErrors("lister")
    error.`type` shouldBe COMPILATION_ERROR
    error.message shouldBe s"java.lang.IllegalArgumentException: Dataset version " +
      s"$notesVersionPath was not found: it does not exist, or you do not have access to it."
    row(failure.eid).getOutcome shouldBe 4

    // Once the dataset is shared with the reader, the version is the reader's to list, and its
    // files are looked for in the file space. No file space holds this dataset here, so that
    // fails: as the server's failure, not as an error of the File Lister's.
    ResourceFixtures.share(
      getDSLContext,
      Integer.valueOf(notesDid),
      Integer.valueOf(readerUid),
      PrivilegeEnum.READ
    )
    try {
      val storageFailure = intercept[InternalServerErrorException](createdByReader())

      storageFailure.getMessage shouldBe
        s"Execution $newestEid could not be created: its plan could not be made."
    } finally {
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(Integer.valueOf(notesDid)))
        .execute()
    }
  }

  it should "refuse a File Scan From Input that no File Lister is upstream of, as its error" in {
    // The file's path typed by hand, where a File Lister would list it.
    val names = named(new TextInputSourceOpDesc(), "names")
    names.textInput = s"${FixtureInputs.datasetVersionPath}/line_numbers.txt"
    val plan = LogicalPlanPojo(
      List(names, named(new FileScanOpDesc(), "scan")),
      List(link("names", "scan")),
      List.empty,
      List.empty
    )

    val failure = compileFailure(post(request(plan = plan)))

    failure.operatorErrors.keySet shouldBe Set("scan")
    failure.operatorErrors("scan").message shouldBe "java.lang.IllegalArgumentException: File " +
      "Scan From Input reads only the files a File Lister upstream of it lists. Link a File " +
      "Lister to its input, directly or through other operators."
    row(failure.eid).getOutcome shouldBe 4
  }

  /** A dataset version as a File Lister names it, which only [[creatorListing]] lists. */
  private val archiveVersionPath = s"/dataset/$creatorEmail/sensor-archive-2026/v12"

  /**
    * A creator whose File Listers list `files` files of a dataset version, each `depth`
    * folders deep, a folder taking 200 characters of the file's path, and whose unit is given
    * files by `service`.
    */
  private def creatorListing(
      files: Int,
      depth: Int = 0,
      service: FileServiceClient = givenFiles
  ): FixtureCreator = {
    val folders = Seq.fill(depth)("a" * 199 + "/").mkString
    new FixtureCreator(
      bindings = _ =>
        TestUtils.fixtureBindings.copy(
          lister = (versionPath, atMost) =>
            (1 to files).take(atMost).map { i =>
              val file = f"site-042/2026/11/${folders}readings-$i%06d.parquet"
              ListedFile(s"$versionPath/$file", s"datasets/9631/12/$file")
            },
          locator = (file => fail(s"asked where the file $file is")): InputFileLocator
        ),
      files = service
    )
  }

  it should "hand over a plan of as many files as an operator may list, which a computing unit reads and starts from, and have the unit given them all" in {
    val files = ApplicationConfig.maxListedFiles
    val service = new RecordingFileService()
    val execution = created(
      post(
        request(plan = listedPlan(archiveVersionPath)),
        creator = creatorListing(files, service = service)
      )
    )

    // About 2 MiB for the 10,000 files an operator may list by default.
    execution.plan.getBytes(StandardCharsets.UTF_8).length should be <=
      PhysicalPlanCodec.MaxPlanBytes
    // What a unit checks before it starts the execution passes, on the plan whole.
    val plan = WorkflowService
      .checkStart(
        execution.plan,
        sessionUser(creatorUid).getUser,
        unitCuid
      )
      .fold(why => fail(s"the start was refused: $why"), _.executionPlan)
    val read = inputsOf(plan, "scan")
    read.files should have size files
    // The unit was given every one of them, in one request.
    service.attaches.map(asked => (asked.cuid, asked.places.size)) shouldBe Seq((unitCuid, files))
    service.attaches.head.places shouldBe read.files.map(_.place).sorted
    // A worker builds the scan's executor from the descriptor and the inputs it is handed.
    val OpExecWithClassName(className, descriptor) =
      plan.plan.getPhysicalOpsOfLogicalOp(OperatorIdentity("scan")).head.opExecInitInfo: @unchecked
    noException should be thrownBy ExecFactory.newExecFromJavaClassName(
      className,
      descriptor,
      inputs = FixtureInputs.executorInputs(read)
    )
  }

  it should "compile only the target and what is upstream of it, given a target" in {
    val whole = LogicalPlanPojo(
      List(
        named(TestOperators.smallCsvScanOpDesc(), "scan"),
        named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "search"),
        named(TestOperators.keywordSearchOpDesc("Country", "China"), "search-2")
      ),
      List(link("scan", "search"), link("search", "search-2")),
      List("search-2"),
      List.empty
    )

    val execution = created(post(request(plan = whole, target = Some(resultOf("search")))))
    val plan = planOf(execution)

    plan.plan.operators.map(_.id.logicalOpId) shouldBe
      Set(OperatorIdentity("scan"), OperatorIdentity("search"))
    plan.context.workflowSettings.outputPortsNeedingStorage.map(_.opId.logicalOpId) shouldBe
      Set(OperatorIdentity("search"))
  }

  it should "refuse a target the workflow does not have, in the compiling service's words" in {
    refusedByCompiler(post(request(target = Some("ghost")))) shouldBe
      "The workflow has no result ghost to execute up to."
    // Not the whole workflow in its place.
    refusedByCompiler(post(request(target = Some("")))) shouldBe
      "The workflow has no result  to execute up to."
  }

  it should "refuse a workflow whose reads form a cycle, whatever the target" in {
    // scan -> search, and elsewhere two operations that read each other's results.
    def withCycleElsewhere(): LogicalPlanPojo =
      LogicalPlanPojo(
        List(
          named(TestOperators.smallCsvScanOpDesc(), "scan"),
          named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "search"),
          named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "x"),
          named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "y")
        ),
        List(link("scan", "search"), link("x", "y"), link("y", "x")),
        List.empty,
        List.empty
      )

    Seq(Some(resultOf("search")), Some(resultOf("y")), None).foreach { target =>
      withClue(s"target $target: ") {
        refusedByCompiler(post(request(plan = withCycleElsewhere(), target = target))) shouldBe
          "The workflow's reads form a cycle: x -> y -> x."
      }
    }
  }

  it should "let any user run a public workflow on a unit of their own" in {
    // Upstream checked only the unit when a workflow was run, and its editor let whoever could
    // open a workflow run it: a public one is open to every user.
    refused(403)(post(request(cuid = strangerCuid), uid = strangerUid))
    getDSLContext
      .update(RESOURCE)
      .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.TRUE)
      .where(RESOURCE.RID.eq(Integer.valueOf(testWid)))
      .execute()
    try {
      val execution = created(post(request(cuid = strangerCuid), uid = strangerUid))

      row(execution.eid).getUid shouldBe strangerUid
    } finally {
      getDSLContext
        .update(RESOURCE)
        .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.FALSE)
        .where(RESOURCE.RID.eq(Integer.valueOf(testWid)))
        .execute()
    }
  }

  it should "let a user who may read a workflow run it on a unit of their own" in {
    val creator = new FixtureCreator()

    val execution = created(post(request(cuid = readerCuid), uid = readerUid, creator = creator))

    row(execution.eid).getUid shouldBe readerUid
    row(execution.eid).getCuid shouldBe readerCuid
    creator.resolvedFor.toSet shouldBe Set(Integer.valueOf(readerUid))
  }

  it should "name the version of the workflow that holds what it ran, kept as a new one when the newest does not" in {
    val sent = request()

    val first = created(post(sent))

    val vid = row(first.eid).getVid
    val kept = getDSLContext
      .select(WORKFLOW_VERSION.WID, WORKFLOW_VERSION.CONTENT)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.VID.eq(vid))
      .fetchOne()
    kept.value1() shouldBe Integer.valueOf(testWid.toInt)
    objectMapper.readTree(kept.value2()) shouldBe sent.workflow
    // The same workflow run again is the same version.
    row(created(post(sent)).eid).getVid shouldBe vid
  }

  it should "record each operation of its plan, with whether it reads saved results in its place" in {
    val execution = created(post(request()))

    OperatorExecutions.of(execution.eid) shouldBe Map("scan" -> false, "search" -> false)
  }

  /** The app's agent, as it asks for a run by answering message `seq` of chat `cid`. */
  private def answering(cid: Int, seq: Int = 1): Option[AskingAgent] =
    Some(AskingAgent("Texera Agent", askedIn = Some(AskedIn(cid, seq))))

  it should "name the agent, the chat message it answered, and who approved the run" in {
    val cid = chatWithMessageOf(creatorUid)
    ResourceFixtures.share(getDSLContext, cid, readerUid, PrivilegeEnum.WRITE)

    val execution = created(
      post(request().copy(agent = answering(cid), approverUid = Some(readerUid)))
    )

    val stored = row(execution.eid)
    stored.getAgent shouldBe "Texera Agent"
    stored.getCid shouldBe cid
    stored.getMessageSeq shouldBe 1
    stored.getApproverUid shouldBe readerUid
  }

  it should "refuse a chat message that is not the user's own, in a chat they may write in, and an approver who may not write there" in {
    val cid = chatWithMessageOf(creatorUid)
    val readers = request(cuid = readerCuid).copy(agent = answering(cid))

    // The reader may not write in the chat, and then may, but the message is not theirs.
    refused(400)(post(readers, uid = readerUid)) should include(s"chat $cid")
    ResourceFixtures.share(getDSLContext, cid, readerUid, PrivilegeEnum.WRITE)
    refused(400)(post(readers, uid = readerUid)) should include("not one you sent")
    // A message the chat does not hold.
    refused(400)(post(request().copy(agent = answering(cid, seq = 9)))) should include(
      "not one you sent"
    )
    // Someone who may not write in the chat did not approve the run, and only a run asked for
    // in a chat is approved by anyone.
    refused(400)(post(request().copy(agent = answering(cid), approverUid = Some(strangerUid))))
    refused(400)(post(request().copy(approverUid = Some(readerUid)))) should include(
      "approved"
    )
  }

  /** A chat of `owner`'s that holds one message, which they sent. @return its cid */
  private def chatWithMessageOf(owner: Int): Integer = {
    val cid = ResourceFixtures.conversation(getDSLContext, Integer.valueOf(owner))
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
      .set(MESSAGE.SENDER_UID, Integer.valueOf(owner))
      .execute()
    cid
  }

  it should "keep where the email about the run goes in the execution's row, when the request asks for one" in {
    val execution = created(post(request(emailNotificationEnabled = true)))

    Option(row(execution.eid).getNotification).map(Notification.fromJson) shouldBe Some(
      Notification(
        creatorEmail,
        workflowName,
        s"http://texera.example:4200/user/workspace/$testWid"
      )
    )
  }

  // A computing unit runs the plan, and has no use for an address.
  it should "keep the user's address out of the plan" in {
    val execution = created(post(request(emailNotificationEnabled = true)))

    execution.plan should not include creatorEmail
  }

  it should "keep no notification for a user with no email address, or a blank one" in {
    Seq(null, "", "  ").foreach { email =>
      val noAddress = sessionUser(creatorUid)
      noAddress.getUser.setEmail(email)
      val fixture = new FixtureCreator()

      val response = resource(fixture)
        .create(
          request(emailNotificationEnabled = true),
          noAddress,
          uriInfo,
          FixtureCompilingService.authorizationOf(creatorUid)
        )

      withClue(s"email '$email': ") {
        row(created(response).eid).getNotification shouldBe null
      }
    }
  }

  // The user is looking at the failure.
  it should "send no email about an execution whose create fails, though it asked for one" in {
    val before = sentEmails.size

    val failure =
      compileFailure(post(request(plan = brokenPlan(), emailNotificationEnabled = true)))

    row(failure.eid).getNotification should not be null
    row(failure.eid).getEndedAt should not be null
    sentEmails.size shouldBe before
  }

  // --- the workflow does not compile ---

  it should "answer 400 with each operator's error, and record the execution FAILED" in {
    val before = System.currentTimeMillis()

    val failure = compileFailure(post(request(plan = brokenPlan())))

    failure.code shouldBe 400
    failure.message should startWith("The workflow does not compile: 2 operators have errors.")
    failure.operatorErrors.keySet shouldBe Set("scan", "search")
    failure.operatorErrors("scan").message should include("No file selected")
    failure.operatorErrors.foreach {
      case (operator, error) =>
        error.`type` shouldBe COMPILATION_ERROR
        error.operatorId shouldBe operator
    }
    // Closed by its create, with the error of one operator: the first by its id.
    closedAtCreate(
      failure.eid,
      s"compile error: ${failure.operatorErrors("scan").message}",
      since = before
    )
    // No plan was made, so none was written.
  }

  it should "write a workflow that does not compile as the refusal it is, with the execution and the operators' errors" in {
    val failure = compileFailure(post(request(plan = brokenPlan())))

    val written = dashboardMapper.readTree(dashboardMapper.writeValueAsString(failure))

    // The code and the message every refusal has, and the two fields only this one has.
    written.fieldNames().asScala.toSet shouldBe Set("code", "message", "eid", "operatorErrors")
    written.get("code").asInt() shouldBe 400
    written.get("message").asText() should startWith("The workflow does not compile: ")
    written.get("eid").asLong() shouldBe failure.eid
    // Each error as the compiling service writes an operator's.
    written.get("operatorErrors").fieldNames().asScala.toSet shouldBe Set("scan", "search")
    val scanError = written.get("operatorErrors").get("scan")
    scanError.get("type").get("name").asText() shouldBe "COMPILATION_ERROR"
    scanError.get("timestamp").get("seconds").isNumber shouldBe true
    scanError.get("timestamp").get("nanos").isNumber shouldBe true
    scanError.get("message").asText() should include("No file selected")
    scanError.get("operatorId").asText() shouldBe "scan"
    scanError.has("details") shouldBe true
    scanError.has("workerId") shouldBe true
  }

  it should "write the execution it created as {eid}, with nothing of its plan" in {
    val answer = post(request())
    val execution = created(answer)

    val written = dashboardMapper.readTree(dashboardMapper.writeValueAsString(answer.getEntity))

    written.fieldNames().asScala.toList shouldBe List("eid")
    written.get("eid").asLong() shouldBe execution.eid
  }

  // --- the plan cannot be made ---

  it should "answer 400 with how large the plan is and may be, and record the execution FAILED, when its plan is larger than a computing unit takes" in {
    // A thousand files, each so deep in folders that their places alone fill what a plan may
    // hold.
    val before = executionCount
    val since = System.currentTimeMillis()
    val handedBefore = handedOver.starts.size
    val service = new RecordingFileService()

    val failure = intercept[BadRequestException] {
      post(
        request(plan = listedPlan(archiveVersionPath)),
        // A file's path is in the plan three times: in what the lister is given to list, in
        // the name a scan knows the file by, and in its place.
        creator = creatorListing(
          1000,
          depth = PhysicalPlanCodec.MaxPlanBytes / 1000 / 3 / 200 + 1,
          service = service
        )
      )
    }

    failure.getResponse.getStatus shouldBe 400
    executionCount shouldBe before + 1
    val eid = newestEid
    failure.getMessage should fullyMatch regex
      s"Execution $eid could not be created\\. Its plan is 1[67]\\.[0-9] MiB, and a plan may be " +
        "at most 16 MiB\\. A plan names each file its operators read, so a workflow that lists " +
        "fewer files makes a smaller plan\\."
    closedAtCreate(eid.toLong, "its plan is too large", since)
    // No unit is given a file of it, or handed its plan, so no result of it is recorded.
    service.attaches shouldBe empty
    handedOver.starts should have size handedBefore
    resultRowsOf(eid.toLong) shouldBe empty
  }

  it should "answer 500 and record the execution FAILED when its plan cannot be made for a reason not the workflow's" in {
    // An ended run of the workflow on the unit that a later one replaced: a create that goes
    // through expires its results.
    insertExecution(961921, testWid, unitCuid, status = 3)
    insertExecution(961923, testWid, unitCuid, status = 1)
    val console = withConsole(testWid, 961921)
    logged(961923, "READY", "RUNNING")
    val databaseDown = new RuntimeException("db down")
    val before = executionCount
    val since = System.currentTimeMillis()

    val failure = intercept[InternalServerErrorException] {
      post(request(), creator = new FixtureCreator(hints = new FailingHints(databaseDown)))
    }

    failure.getResponse.getStatus shouldBe 500
    failure.getCause shouldBe databaseDown
    executionCount shouldBe before + 1
    val eid = newestEid
    failure.getMessage shouldBe
      s"Execution $eid could not be created: its plan could not be made."
    closedAtCreate(eid.toLong, "its plan could not be made", since)
    // A create that fails expires nothing.
    hasTable(console) shouldBe true
    row(961921).getResultsExpiredAt shouldBe null
  }

  // --- the unit is given the plan's files ---

  it should "have the unit given the plan's files before it makes the execution's namespace and hands the unit the plan" in {
    val units = new RecordingComputingUnits()
    @volatile var handedByThen = -1
    @volatile var namespaceByThen: Option[Boolean] = None
    @volatile var rowsByThen: Seq[(String, String, String)] = Nil
    val files = new RecordingFileService({
      val eid = newestEid.toLong
      handedByThen = units.starts.size
      namespaceByThen = Some(hasNamespace(eid))
      rowsByThen = resultRowsOf(eid)
    })

    val answer = post(request(), creator = new FixtureCreator(files = files, units = units))

    answer.getStatus shouldBe 201
    val eid = answer.getEntity.asInstanceOf[CreateExecutionResponse].eid
    // Asked once, of the plan as it is handed over: after its results were recorded, and
    // before anything is made in the lake for a unit that may not get its files.
    files.attaches.map(_.cuid) shouldBe Seq(unitCuid)
    handedByThen shouldBe 0
    namespaceByThen shouldBe Some(false)
    rowsByThen shouldBe resultRowsOf(eid)
    rowsByThen should not be empty
    // Then the unit is handed the plan, which names the files it was given.
    val handed = units.planOf(eid).getOrElse(fail("no plan was handed over"))
    files.attaches.head.places shouldBe
      PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(handed)).plan.inputPlaces
    hasNamespace(eid) shouldBe true
  }

  it should "ask the file service for nothing when the plan reads no file" in {
    val names = named(new TextInputSourceOpDesc(), "names")
    names.textInput = "ada\ngrace"
    val files =
      new RecordingFileService(fail("asked to give a unit the files of a plan that reads none"))

    val execution = created(
      post(
        request(plan = LogicalPlanPojo(List(names), List.empty, List.empty, List.empty)),
        creator = new FixtureCreator(files = files)
      )
    )

    planOf(execution).plan.inputPlaces shouldBe empty
    planOf(execution).plan.inputVersions shouldBe empty
    files.attaches shouldBe empty
  }

  // --- the unit is given the datasets and models the plan's code reads ---

  /** A parameter `name` of a UDF that names a version of a dataset or of a model (`inputType`). */
  private def versionParameter(
      name: String,
      value: String,
      inputType: String = "dataset"
  ): UiUDFParameter = {
    val parameter = new UiUDFParameter
    parameter.attribute = new Attribute(name, AttributeType.STRING)
    parameter.inputType = inputType
    parameter.value = value
    parameter
  }

  /** `source`, then a Python UDF, `udf`, with `parameters`. */
  private def udfPlanOn(source: LogicalOp, parameters: UiUDFParameter*): LogicalPlanPojo = {
    val udf = named(TestOperators.pythonOpDesc(), "udf")
    udf.uiParameters = parameters.toList
    LogicalPlanPojo(
      List(source, udf),
      List(link(source.operatorIdentifier.id, "udf")),
      List.empty,
      List.empty
    )
  }

  /** A text source, then a Python UDF, `udf`, with `parameters`. */
  private def udfPlanReading(parameters: UiUDFParameter*): LogicalPlanPojo = {
    val text = named(new TextInputSourceOpDesc(), "text")
    text.textInput = "one\ntwo"
    udfPlanOn(text, parameters: _*)
  }

  // The fixture versions a UDF's parameter may name, and where the fixtures say they are.
  private val salesVersionPath = "/dataset/owner@x.com/sales/v1"
  private val irisVersionPath = "/model/owner@x.com/iris/v2"
  private val salesPlace = TestOperators.fixtureRepositoryVersions(salesVersionPath)
  private val irisPlace = TestOperators.fixtureRepositoryVersions(irisVersionPath)

  it should "name each version the code of an operator reads by its place, in what the operator reads, and have the unit given it whole" in {
    val files = new RecordingFileService()

    val execution = created(
      post(
        request(plan =
          udfPlanReading(
            versionParameter("WEIGHTS", irisVersionPath, inputType = "model"),
            versionParameter("DATA", salesVersionPath),
            // The same version again, under another parameter.
            versionParameter("AGAIN", salesVersionPath)
          )
        ),
        creator = new FixtureCreator(files = files)
      )
    )
    val plan = planOf(execution)

    // Each version once, by the path a parameter names it by, in the order of the paths.
    inputsOf(plan, "udf") shouldBe OperatorInputs(versions =
      Seq(InputVersion(salesVersionPath, salesPlace), InputVersion(irisVersionPath, irisPlace))
    )
    inputsOf(plan, "text") shouldBe OperatorInputs()
    plan.plan.inputVersions shouldBe Seq(salesPlace, irisPlace)
    plan.plan.inputPlaces shouldBe empty
    // The creator's unit was given both, whole, in one request, with the creator's own
    // token, and no file beside them: no scan of the plan reads one.
    files.attaches shouldBe Seq(
      askedToGive(unitCuid, Nil, versions = Seq(salesPlace, irisPlace))
    )
  }

  it should "have the unit given the files a plan's scans read and the versions its code reads in one request" in {
    val files = new RecordingFileService()

    val execution = created(
      post(
        request(plan =
          udfPlanOn(
            named(TestOperators.smallCsvScanOpDesc(), "scan"),
            versionParameter("DATA", salesVersionPath)
          )
        ),
        creator = new FixtureCreator(files = files)
      )
    )
    val plan = planOf(execution).plan

    plan.inputPlaces should have size 1
    plan.inputVersions shouldBe Seq(salesPlace)
    // A scan's file is given alone, and a version the code reads with every file it has.
    files.attaches shouldBe Seq(
      askedToGive(unitCuid, plan.inputPlaces, versions = Seq(salesPlace))
    )
  }

  it should "have the unit given a plan's versions before the unit is handed the plan, which names them" in {
    val units = new RecordingComputingUnits()
    @volatile var handedByThen = -1
    val files = new RecordingFileService({ handedByThen = units.starts.size })

    val answer = post(
      request(plan = udfPlanReading(versionParameter("DATA", salesVersionPath))),
      creator = new FixtureCreator(files = files, units = units)
    )

    answer.getStatus shouldBe 201
    val eid = answer.getEntity.asInstanceOf[CreateExecutionResponse].eid
    handedByThen shouldBe 0
    val handed = units.planOf(eid).getOrElse(fail("no plan was handed over"))
    files.attaches.map(_.versions) shouldBe
      Seq(PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(handed)).plan.inputVersions)
    // The code is handed over naming the version's place: the unit puts its folder in front.
    handed should include(salesPlace)
  }

  /**
    * A creator bound to the fixtures, but for the datasets and models a UDF names, which are
    * pinned as the deployment pins them for its user: to the versions the user may read.
    */
  private def creatorPinningAsDeployed(files: FileServiceClient): FixtureCreator =
    new FixtureCreator(
      bindings = forUser => TestUtils.fixtureBindings.copy(repositories = forUser.repositories),
      files = files
    )

  it should "pin a version the creator may read to its place in the file space, and refuse one they may not as the UDF's error, with no unit given it" in {
    val files = new RecordingFileService()
    val plan = udfPlanReading(versionParameter("DATA", notesVersionPath))
    val notesVersionPlace = s"datasets/$notesDid/1"

    // The creator's own, private dataset.
    val own = planOf(
      created(post(request(plan = plan), creator = creatorPinningAsDeployed(files)))
    )

    inputsOf(own, "udf").versions shouldBe Seq(InputVersion(notesVersionPath, notesVersionPlace))
    files.attaches shouldBe Seq(askedToGive(unitCuid, Nil, versions = Seq(notesVersionPlace)))

    // The reader may read the workflow and run it on a unit of their own, but not the dataset.
    def createdByReader(): Response =
      post(
        request(plan = plan, cuid = readerCuid),
        uid = readerUid,
        creator = creatorPinningAsDeployed(files)
      )
    val failure = compileFailure(createdByReader())

    failure.operatorErrors.keySet shouldBe Set("udf")
    failure.operatorErrors("udf").`type` shouldBe COMPILATION_ERROR
    failure.operatorErrors("udf").message should include(notesVersionPath)
    // Nothing of the dataset is given away: neither its id nor its version's number.
    failure.operatorErrors("udf").message should not include notesVersionPlace
    files.attaches should have size 1
    row(failure.eid).getOutcome shouldBe 4

    // Once the dataset is shared with the reader, the same request makes a plan that names the
    // version, and the reader's unit is given it, with the reader's own token.
    ResourceFixtures.share(
      getDSLContext,
      Integer.valueOf(notesDid),
      Integer.valueOf(readerUid),
      PrivilegeEnum.READ
    )
    try {
      inputsOf(planOf(created(createdByReader())), "udf").versions shouldBe
        Seq(InputVersion(notesVersionPath, notesVersionPlace))
      files.attaches.drop(1) shouldBe
        Seq(askedToGive(readerCuid, Nil, uid = readerUid, versions = Seq(notesVersionPlace)))
    } finally {
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(Integer.valueOf(notesDid)))
        .execute()
    }
  }

  it should "answer as the file service refuses, and record the execution FAILED, when its unit is not given a version the plan's code reads" in {
    val units = new RecordingComputingUnits()
    val why = "Version 1 of dataset 1 is not there, or you may not read it."
    val files = new RecordingFileService(throw new AttachRefused(403, why))
    val before = executionCount
    val since = System.currentTimeMillis()

    val failure = intercept[WebApplicationException] {
      post(
        request(plan = udfPlanReading(versionParameter("DATA", salesVersionPath))),
        creator = new FixtureCreator(files = files, units = units)
      )
    }

    failure.getResponse.getStatus shouldBe 403
    executionCount shouldBe before + 1
    val eid = newestEid.toLong
    failure.getMessage shouldBe
      s"Execution $eid could not be created: its computing unit was not given the files it " +
        s"reads. $why"
    closedAtCreate(eid, s"its computing unit was not given its files: $why", since)
    // Asked once, for the version, and no unit has the plan.
    files.attaches shouldBe Seq(askedToGive(unitCuid, Nil, versions = Seq(salesPlace)))
    units.starts shouldBe empty
  }

  /**
    * The create of an execution of the search plan whose unit the file service does not give
    * the plan's files, for `why`: the failure it is answered, and the execution, which no unit
    * was handed the plan of.
    */
  private def notGivenFiles(why: RuntimeException): (WebApplicationException, Long) = {
    val units = new RecordingComputingUnits()
    val files = new RecordingFileService(throw why)
    val before = executionCount

    val failure = intercept[WebApplicationException] {
      post(request(), creator = new FixtureCreator(files = files, units = units))
    }

    executionCount shouldBe before + 1
    val eid = newestEid.toLong
    // Asked once. No unit has the plan, so none will ever start it: the rows of its result
    // tables are gone, and nothing was made for it in the lake.
    files.attaches.map(_.cuid) shouldBe Seq(unitCuid)
    units.starts shouldBe empty
    resultRowsOf(eid) shouldBe empty
    hasNamespace(eid) shouldBe false
    (failure, eid)
  }

  it should "answer as the file service refuses, and record the execution FAILED with its reason, when its unit is not given the plan's files" in {
    Seq(
      403 -> "Version 3 of dataset 7 is not there, or you may not read it.",
      404 -> s"A file to attach to computing unit $unitCuid is not there: raw/visits.csv.",
      409 -> (s"Computing unit $unitCuid has no folder in the file space, so it can be given " +
        "no file. Make a new computing unit."),
      503 -> (s"Computing unit $unitCuid is busy: what it may no longer read is being taken " +
        "from it. Try again in a moment.")
    ).foreach {
      case (status, why) =>
        withClue(s"$status: ") {
          val since = System.currentTimeMillis()

          val (failure, eid) = notGivenFiles(new AttachRefused(status, why))

          failure.getResponse.getStatus shouldBe status
          failure.getMessage shouldBe
            s"Execution $eid could not be created: its computing unit was not given the files " +
              s"it reads. $why"
          closedAtCreate(eid, s"its computing unit was not given its files: $why", since)
        }
    }
  }

  it should "answer 500, and record the execution FAILED, when the file service refuses in a way the user can do nothing about" in {
    Seq(
      // A place the Dashboard itself sent, a token the Dashboard itself took, the service's own
      // failure, and an answer of something that is no file service.
      400 -> "'../../etc/passwd' is not the place of a file of a dataset or of a model.",
      401 -> "Credentials are required to access this resource.",
      500 -> "There was an error processing your request. It has been logged (ID 4f1b).",
      302 -> "The file service answered 302."
    ).foreach {
      case (status, why) =>
        withClue(s"$status: ") {
          val since = System.currentTimeMillis()
          val refused = new AttachRefused(status, why)

          val (failure, eid) = notGivenFiles(refused)

          failure.getResponse.getStatus shouldBe 500
          failure.getCause shouldBe refused
          // The service's words are logged, and are not the user's to read.
          failure.getMessage shouldBe
            s"Execution $eid could not be created: its computing unit could not be given the " +
              "files it reads."
          closedAtCreate(eid, "its computing unit could not be given its files", since)
        }
    }
  }

  it should "answer 503, and record the execution FAILED, when the file service cannot be reached" in {
    val since = System.currentTimeMillis()

    val (failure, eid) = notGivenFiles(
      new AttachUnanswered(
        timedOut = false,
        "The file service at http://file-service:9092 could not be reached.",
        new java.net.ConnectException("Connection refused")
      )
    )

    failure.getResponse.getStatus shouldBe 503
    failure.getMessage shouldBe
      s"Execution $eid could not be created: the file service could not be reached. Try again " +
        "in a moment."
    closedAtCreate(eid, "its computing unit could not be given its files", since)
  }

  it should "answer 504, and record the execution FAILED, when the file service does not say in time that the unit has the files" in {
    val since = System.currentTimeMillis()

    val (failure, eid) = notGivenFiles(
      new AttachUnanswered(
        timedOut = true,
        "The file service did not answer within 45 seconds.",
        new java.net.http.HttpTimeoutException("request timed out")
      )
    )

    failure.getResponse.getStatus shouldBe 504
    failure.getMessage shouldBe
      s"Execution $eid could not be created: giving its computing unit the files it reads " +
        "took longer than 45 seconds."
    // Unlike a unit that does not say whether it started the execution, no unit has the plan:
    // the row is closed, and a file the unit is given all the same is one it may read.
    closedAtCreate(eid, "its computing unit could not be given its files", since)
  }

  it should "give the file service the time it takes to say that a unit is busy, and more" in {
    // The file service waits 30 seconds for a unit whose files are being taken back before it
    // answers that the unit is busy: a create that gave up sooner would never hear it.
    ExecutionCreator.AttachDeadline should be > 30.seconds
    ExecutionCreator.AttachRefusals shouldBe Set(403, 404, 409, 503)
  }

  // --- the plan is handed to the unit ---

  /**
    * Units that answer `answer` to the plan they are handed, and note the result tables
    * recorded for its execution by then, and whether its namespace was there.
    */
  private class NotingUnits(answer: Handover) extends RecordingComputingUnits(answer) {
    @volatile var rowsAtHandover: Seq[(String, String, String)] = Nil
    @volatile var namespaceAtHandover: Boolean = false

    override def start(
        cuid: Int,
        plan: String,
        uid: Int,
        catalogToken: Option[String]
    ): Handover = {
      val eid = ExecutionStart.executionNamedBy(plan)
      rowsAtHandover = eid.toSeq.flatMap(resultRowsOf)
      namespaceAtHandover = eid.exists(hasNamespace)
      super.start(cuid, plan, uid, catalogToken)
    }
  }

  /**
    * Fails unless what execution `eid` was let do in the lake is gone: its namespace, with every
    * table a refused start may have made in it, and its catalog user.
    */
  private def accessDropped(eid: Long): Unit = {
    hasNamespace(eid) shouldBe false
    catalogAccess.management.revokedSinceMade(ExecutionCatalogAccess.userOf(eid)) shouldBe true
  }

  /**
    * The create of an execution of the search plan whose unit answers `answer` to its plan:
    * the failure it is answered, and the units it was handed to.
    */
  private def createdOn(answer: Handover): (WebApplicationException, NotingUnits) = {
    val units = new NotingUnits(answer)
    val failure = intercept[WebApplicationException] {
      post(request(), creator = new FixtureCreator(units = units))
    }
    (failure, units)
  }

  it should "answer 409 with the unit's reason, and record the execution FAILED, when its unit refuses to start it" in {
    val before = executionCount
    val since = System.currentTimeMillis()
    val why = s"This is computing unit $otherUnitCuid, not $unitCuid."

    val (failure, units) = createdOn(Refused(why))

    failure.getResponse.getStatus shouldBe 409
    executionCount shouldBe before + 1
    val eid = newestEid.toLong
    failure.getMessage shouldBe
      s"Execution $eid could not be started on computing unit $unitCuid. $why"
    // Handed over once, with its result tables recorded and its namespace made by then: a unit
    // that starts it finds them.
    units.starts.map(_.cuid) shouldBe Seq(unitCuid)
    units.starts.map(_.catalogToken) shouldBe Seq(catalogAccess.opened.get(eid))
    units.rowsAtHandover should not be empty
    units.namespaceAtHandover shouldBe true
    // No unit has the plan, so none will ever start it: closed as failed, with the unit's
    // reason, its results marked expired and the rows of its result tables gone, and its
    // namespace dropped with what it was let do.
    closedAtCreate(eid, s"its computing unit did not start it: $why", since)
    resultRowsOf(eid) shouldBe empty
    accessDropped(eid)
  }

  it should "drop the tables a start its unit refused made, with the execution's namespace" in {
    // A unit that took the start, made its run's log, and then failed to set the run up.
    val units = new NotingUnits(Refused("The run could not be set up.")) {
      override def start(
          cuid: Int,
          plan: String,
          uid: Int,
          catalogToken: Option[String]
      ): Handover = {
        ExecutionStart.executionNamedBy(plan).foreach { eid =>
          ExecutionLogStore.create(logOfUri(eid), System.currentTimeMillis(), 30000L)
        }
        super.start(cuid, plan, uid, catalogToken)
      }
    }

    val failure = intercept[WebApplicationException] {
      post(request(), creator = new FixtureCreator(units = units))
    }

    failure.getResponse.getStatus shouldBe 409
    val eid = newestEid.toLong
    hasTable(logOfUri(eid)) shouldBe false
    accessDropped(eid)
  }

  it should "answer 503, and record the execution FAILED, when its unit cannot be reached" in {
    val before = executionCount
    val since = System.currentTimeMillis()

    val (failure, units) =
      createdOn(Unreached(new java.net.ConnectException("Connection refused")))

    failure.getResponse.getStatus shouldBe 503
    executionCount shouldBe before + 1
    val eid = newestEid.toLong
    failure.getMessage shouldBe
      s"Execution $eid could not be started: computing unit $unitCuid could not be reached."
    units.starts.map(_.cuid) shouldBe Seq(unitCuid)
    units.rowsAtHandover should not be empty
    closedAtCreate(eid, "its computing unit could not be reached", since)
    resultRowsOf(eid) shouldBe empty
    accessDropped(eid)
  }

  it should "answer 504, and leave the execution open, when its unit does not say whether it started it" in {
    val before = executionCount

    val (failure, units) =
      createdOn(Unanswered(new java.net.http.HttpTimeoutException("request timed out")))

    failure.getResponse.getStatus shouldBe 504
    executionCount shouldBe before + 1
    val eid = newestEid.toLong
    failure.getMessage shouldBe
      s"Computing unit $unitCuid did not answer whether it started execution $eid. It may be " +
        "running."
    // The unit was sent the plan and may run it: the row stays open, for the closing job to
    // close by what the execution's log shows, and its result tables stay recorded. So does
    // what it may do in the lake.
    units.starts.map(_.cuid) shouldBe Seq(unitCuid)
    val open = row(eid)
    open.getOutcome shouldBe null
    open.getOutcomeReason shouldBe null
    open.getEndedAt shouldBe null
    open.getResultsExpiredAt shouldBe null
    resultRowsOf(eid) should not be empty
    resultRowsOf(eid) shouldBe units.rowsAtHandover
    hasNamespace(eid) shouldBe true
    catalogAccess.management.revokedSinceMade(ExecutionCatalogAccess.userOf(eid)) shouldBe false
  }

  // --- the namespace and the token cannot be made ---

  it should "answer 500, record the execution FAILED, and hand no unit its plan, when the catalog is not ready" in {
    val lakeDown = new RuntimeException("the catalog is not set up")
    val management = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(management, rest = true, setup = () => throw lakeDown)
    val since = System.currentTimeMillis()
    val handedBefore = handedOver.starts.size

    val failure = intercept[InternalServerErrorException] {
      post(request(), creator = new FixtureCreator(access = access))
    }

    failure.getResponse.getStatus shouldBe 500
    failure.getCause shouldBe lakeDown
    val eid = newestEid.toLong
    failure.getMessage shouldBe s"Execution $eid could not be created: its plan could not be made."
    closedAtCreate(eid, "its plan could not be made", since)
    handedOver.starts should have size handedBefore.toLong
    hasNamespace(eid) shouldBe false
    management.deleted shouldBe Seq(ExecutionCatalogAccess.userOf(eid))
  }

  it should "drop the namespace it made when the execution's catalog user cannot be granted it" in {
    val refused = new RuntimeException("Lakekeeper grant failed (HTTP 403)")
    val management = new RecordingLakekeeper {
      override def grantNamespace(namespaceId: String, user: String, kinds: Seq[String]): Unit =
        throw refused
    }
    val access = new ExecutionCatalogAccess(management, rest = true, setup = () => ())
    val since = System.currentTimeMillis()
    val handedBefore = handedOver.starts.size

    val failure = intercept[InternalServerErrorException] {
      post(request(), creator = new FixtureCreator(access = access))
    }

    failure.getCause shouldBe refused
    val eid = newestEid.toLong
    closedAtCreate(eid, "its plan could not be made", since)
    handedOver.starts should have size handedBefore.toLong
    hasNamespace(eid) shouldBe false
    // The make starts by deleting any stale user of the id; the drop deletes the one it made.
    management.deleted shouldBe Seq.fill(2)(ExecutionCatalogAccess.userOf(eid))
  }

  // --- the compiling service, asked over HTTP ---

  /** A creator that asks the compiling service at `endpoint`, as the deployment's creator does. */
  private def creatorAsking(
      endpoint: URI,
      deadline: FiniteDuration = ExecutionCreator.CompileDeadline,
      files: FileServiceClient = givenFiles
  ): FixtureCreator =
    new FixtureCreator(
      compiling = Some(new WorkflowCompilingServiceClient(endpoint, connectTimeout = 2.seconds)),
      compileDeadline = deadline,
      files = files
    )

  /**
    * The create of an execution of the search plan that the compiling service `answer`s: what
    * it answers `status`, with the execution left failed, and closed with `reason`.
    */
  private def refusedAfterAsking(
      status: Int,
      reason: String,
      deadline: FiniteDuration = ExecutionCreator.CompileDeadline
  )(answer: StubCompilingServer.Request => StubCompilingServer.Answer): String =
    Using.resource(new StubCompilingServer(answer)) { server =>
      val before = executionCount
      val since = System.currentTimeMillis()
      val failure = intercept[WebApplicationException] {
        post(request(), creator = creatorAsking(server.endpoint, deadline))
      }
      failure.getResponse.getStatus shouldBe status
      server.requests should have size 1
      executionCount shouldBe before + 1
      val eid = newestEid.toLong
      closedAtCreate(eid, reason, since)
      failure.getMessage
    }

  it should "ask the compiling service for the plan with the caller's own token, and the file service for each file the plan names with the same" in {
    val files = new RecordingFileService()
    Using.resource(StubCompilingServer.compiling()) { server =>
      val creator = creatorAsking(server.endpoint, files = files)
      val sent = request()

      val execution = created(post(sent, creator = creator))

      // Asked once, as the caller: with the request's own Authorization header.
      val asked = server.requests.toList
      asked.map(ask => (ask.path, ask.authorization)) shouldBe
        List(("/api/compile/run", FixtureCompilingService.authorizationOf(creatorUid)))
      val body = asked.head.body
      body.fieldNames().asScala.toSet shouldBe Set("workflowId", "executionId", "workflow")
      body.get("workflowId").asLong() shouldBe testWid
      body.get("executionId").asLong() shouldBe execution.eid
      // The workflow as the request sent it, with its settings: the Dashboard reads nothing in it.
      body.get("workflow") shouldBe sent.workflow

      // The plan handed over names the scan's file by the place the compiling service
      // answered, as it is, and the file service was asked to give the unit the file there.
      val scanned = TestOperators.localFileUri(TestOperators.CountrySalesSmallCsvPath)
      val place = FixtureInputs.locator.locate(scanned)
      val plan = planOf(execution)
      inputsOf(plan, "scan").files shouldBe Seq(InputFile(scanned.toASCIIString, place))
      files.attaches shouldBe Seq(askedToGive(unitCuid, Seq(place)))
      // What a unit checks before it starts the execution passes.
      WorkflowService
        .checkStart(
          execution.plan,
          sessionUser(creatorUid).getUser,
          unitCuid
        )
        .isRight shouldBe true
    }
  }

  it should "send the warehouse and the target of the run to the compiling service" in {
    Using.resource(StubCompilingServer.compiling()) { server =>
      val creator = new FixtureCreator(
        warehouses = true,
        compiling = Some(new WorkflowCompilingServiceClient(server.endpoint))
      )

      val execution = created(
        post(
          request(warehouseId = Some(creatorWhid), target = Some(resultOf("scan"))),
          creator = creator
        )
      )

      val body = server.requests.toList.head.body
      body.get("warehouse").asText() shouldBe creatorWarehouse
      body.get("target").asText() shouldBe resultOf("scan")
      val plan = planOf(execution)
      plan.context.warehouse shouldBe Some(creatorWarehouse)
      plan.plan.operators.map(_.id.logicalOpId.id) shouldBe Set("scan")
    }
  }

  it should "relay each operator's error as the compiling service answers it, and record the execution FAILED" in {
    Using.resource(StubCompilingServer.compiling()) { server =>
      val since = System.currentTimeMillis()

      val failure =
        compileFailure(post(request(plan = brokenPlan()), creator = creatorAsking(server.endpoint)))

      failure.code shouldBe 400
      failure.message should startWith("The workflow does not compile: 2 operators have errors.")
      // In the order the service wrote them: an operator before those downstream of it.
      failure.operatorErrors.keys.toList shouldBe List("scan", "search")
      failure.operatorErrors("scan").message should include("No file selected")
      failure.operatorErrors.foreach {
        case (operator, error) =>
          error.`type` shouldBe COMPILATION_ERROR
          error.operatorId shouldBe operator
          error.timestamp.seconds should be >= (since / 1000 - 1)
          error.details should not be empty
      }
      closedAtCreate(
        failure.eid,
        s"compile error: ${failure.operatorErrors("scan").message}",
        since
      )
    }
  }

  it should "relay what the compiling service says of a workflow it cannot read, and record the execution FAILED" in {
    refusedAfterAsking(400, "compile error: The workflow's links form a cycle: a -> b -> a.") { _ =>
      StubCompilingServer.Answer(
        400,
        """{"code": 400, "message": "The workflow's links form a cycle: a -> b -> a."}"""
      )
    } shouldBe "The workflow's links form a cycle: a -> b -> a."
  }

  it should "answer 504 and record the execution FAILED when the compiling service does not answer by the deadline" in {
    val message = refusedAfterAsking(504, "its plan could not be made", deadline = 500.millis) {
      _ =>
        Thread.sleep(3000)
        StubCompilingServer.Answer(200, "{}")
    }

    message shouldBe s"Execution $newestEid could not be created: compiling the workflow took " +
      "longer than 500 milliseconds."
  }

  it should "answer 504 when the compiling service gives a compile up at its own deadline" in {
    refusedAfterAsking(504, "its plan could not be made") { _ =>
      StubCompilingServer.Answer(
        504,
        """{"code": 504, "message": "Compiling the workflow took longer than 60 seconds."}"""
      )
    } shouldBe s"Execution $newestEid could not be created: compiling the workflow took longer " +
      "than 60 seconds."
  }

  it should "answer 503 and record the execution FAILED when the compiling service has too many compiles waiting" in {
    refusedAfterAsking(503, "its plan could not be made") { _ =>
      StubCompilingServer.Answer(
        503,
        """{"code": 503, "message": "Too many workflows are being compiled. Try again in a moment."}"""
      )
    } shouldBe s"Execution $newestEid could not be created: too many workflows are being " +
      "compiled. Try again in a moment."
  }

  it should "answer 503 and record the execution FAILED when the compiling service cannot be reached" in {
    // An address nothing listens at: the server that had it is closed.
    val server = new StubCompilingServer(_ => StubCompilingServer.Answer(200, "{}"))
    val endpoint = server.endpoint
    server.close()
    val before = executionCount
    val since = System.currentTimeMillis()

    val failure = intercept[WebApplicationException] {
      post(request(), creator = creatorAsking(endpoint))
    }

    failure.getResponse.getStatus shouldBe 503
    executionCount shouldBe before + 1
    val eid = newestEid
    failure.getMessage shouldBe s"Execution $eid could not be created: the workflow compiling " +
      "service could not be reached. Try again in a moment."
    closedAtCreate(eid.toLong, "its plan could not be made", since)
  }

  it should "answer 500 and record the execution FAILED when the compiling service fails, or answers what is no plan" in {
    Seq[(String, StubCompilingServer.Answer)](
      "its own failure" -> StubCompilingServer.Answer(
        500,
        """{"code": 500, "message": "There was an error processing your request."}"""
      ),
      "a refusal of the caller's token" -> StubCompilingServer.Answer(401, ""),
      "no JSON" -> StubCompilingServer.Answer(200, "<html>a proxy's page</html>"),
      "no plan" -> StubCompilingServer.Answer(200, """{}"""),
      "text that is no plan" ->
        StubCompilingServer.Answer(200, """{"plan": "{}"}""")
    ).foreach {
      case (what, answer) =>
        withClue(s"$what: ") {
          refusedAfterAsking(500, "its plan could not be made")(_ => answer) shouldBe
            s"Execution $newestEid could not be created: its plan could not be made."
        }
    }
  }

  it should "answer 500 when the compiling service answers the plan of another execution" in {
    // A plan as the service makes one, of an execution the Dashboard did not ask for.
    val others = TestUtils.fixtureCompiling
      .planToRun(
        WorkflowCompilingService.PlanRequest(
          testWid,
          firstCreatedEid - 1L,
          None,
          request().workflow,
          None
        ),
        FixtureCompilingService.authorizationOf(creatorUid),
        ExecutionCreator.CompileDeadline
      )

    refusedAfterAsking(500, "its plan could not be made") { _ =>
      StubCompilingServer.Answer(
        200,
        objectMapper.writeValueAsString(
          objectMapper
            .createObjectNode()
            .put("plan", others)
        )
      )
    } shouldBe s"Execution $newestEid could not be created: its plan could not be made."
  }

  it should "answer 500, not the scan's error, when a file cannot be resolved or located for a reason not the workflow's" in {
    // The database or the file space not answering says nothing about the file a scan names:
    // it is the server's failure, and not an error of the workflow for its user to fix. Both
    // are in the compiling service, of whose failure the Dashboard has only the status.
    val databaseDown = new DataAccessException("the database does not answer")
    val spaceGone = new IllegalStateException("datasets/1/1 is not in the file space")
    Seq(
      new FixtureCreator(
        bindings = _ => TestUtils.fixtureBindings.copy(files = _ => throw databaseDown)
      ),
      new FixtureCreator(
        bindings = _ =>
          TestUtils.fixtureBindings
            .copy(locator = (_ => throw spaceGone): InputFileLocator)
      )
    ).foreach { creator =>
      val before = executionCount

      val failure = intercept[InternalServerErrorException] {
        post(request(), creator = creator)
      }

      failure.getResponse.getStatus shouldBe 500
      failure.getCause shouldBe a[CompileRefused]
      executionCount shouldBe before + 1
      val eid = newestEid
      failure.getMessage shouldBe
        s"Execution $eid could not be created: its plan could not be made."
      row(eid.toLong).getOutcome shouldBe 4
    }
  }

  // --- what earlier executions keep ---

  /** Makes a table of three lines at `uri`, as a unit's writers make a result. */
  private def tableOfLines(uri: URI): URI = {
    val schema = Schema().add("line", AttributeType.STRING)
    val document =
      DocumentFactory.createDocument(uri, schema).asInstanceOf[VirtualDocument[Tuple]]
    val writer = document.writer(java.util.UUID.randomUUID().toString)
    writer.open()
    (1 to 3).foreach(line => writer.putOne(Tuple(schema, Array[Any](s"line $line"))))
    writer.close()
    uri
  }

  /** Gives execution `eid` the table of each result it keeps, as its unit writes them. */
  private def withResults(eid: Long): Seq[URI] = {
    withNamespace(eid)
    val tables = KeptResults.of(eid).map(kept => tableOfLines(kept.uri))
    tables should not be empty
    tables
  }

  it should "let go of nothing an earlier execution keeps as it creates one, though a unit has started a later one" in {
    insertExecution(961911, testWid, clearingCuid, status = 3) // what the unit executed last
    insertExecution(961913, testWid, otherUnitCuid, status = 3) // another unit's
    insertExecution(961914, otherWid, clearingCuid, status = 3) // another workflow's
    val consoles = mutable.Map(
      961911L -> withConsole(testWid, 961911),
      961913L -> withConsole(testWid, 961913),
      961914L -> withConsole(otherWid, 961914)
    )
    def kept(eids: Long*): Unit =
      eids.foreach { eid =>
        withClue(s"execution $eid: ") {
          hasTable(consoles(eid)) shouldBe true
          row(eid).getResultsExpiredAt shouldBe null
        }
      }

    // A workflow that does not compile, then two executions whose plans the unit was handed.
    compileFailure(post(request(plan = brokenPlan(), cuid = clearingCuid)))
    val abandoned = created(post(request(cuid = clearingCuid)))
    val started = created(post(request(cuid = clearingCuid)))
    row(abandoned.eid).getEndedAt shouldBe null
    // What the unit executed last keeps a result of the port the new executions keep one of.
    val port = KeptResults.of(started.eid).head.port
    val lastResult = VFSURIFactory.resultURI(
      VFSURIFactory.createPortBaseURI(WorkflowIdentity(testWid), ExecutionIdentity(961911), port)
    )
    KeptResults.keep(
      testWid,
      961911,
      Seq(ResultToKeep(ResultTable(port, tableOfLines(lastResult), OutputMode.SET_SNAPSHOT), None))
    ) shouldBe true

    // The unit starts the second, and a third is created: an execution takes no other's place
    // until it is closed.
    logged(started.eid, "READY", "RUNNING")
    consoles += started.eid -> withConsole(testWid, started.eid.toInt)
    created(post(request(cuid = clearingCuid)))

    kept(961911, 961913, 961914, started.eid)
    hasTable(lastResult) shouldBe true
    KeptResults.of(961911).map(_.uri) shouldBe Seq(lastResult)
  }

  it should "have the earlier executions closed off the request's thread, and go on without them when that takes too long" in {
    // Of a workflow no other case executes: the one execution of it a create looks at is this.
    val ended = created(post(request(wid = otherWid, cuid = clearingCuid)))
    val log = logOf(ended.eid, wid = otherWid)
    Seq("READY", "RUNNING", "COMPLETED").zipWithIndex.foreach {
      case (state, index) => record(log, ended.eid, index + 1, state)
    }
    val left = mutable.ListBuffer.empty[Runnable]

    created(
      post(
        request(wid = otherWid, cuid = clearingCuid),
        creator = new FixtureCreator(background = left += _, lookLimit = 50.millis)
      )
    )

    row(ended.eid).getEndedAt shouldBe null
    left should have size 1

    left.toList.foreach(_.run())

    row(ended.eid).getEndedAt should not be null
    // What gives way to the results of the one it closed is let go of off that thread too.
    left should have size 2
  }

  it should "leave what another user's execution keeps as it closes an execution of the workflow" in {
    // The creator's execution on their unit, and the reader's after it on the reader's own: each
    // ended, and keeps a result of the same port.
    val creators = created(post(request(cuid = sharedCuid)))
    val creatorsResults = withResults(creators.eid)
    logged(creators.eid, "READY", "RUNNING", "COMPLETED")
    val readers = created(post(request(cuid = readerCuid), uid = readerUid))
    // The reader's create does not look at the creator's execution, whose results it never
    // reuses: the creator's next create closes it.
    row(creators.eid).getEndedAt shouldBe null
    created(post(request(cuid = sharedCuid)))
    row(creators.eid).getEndedAt should not be null
    val readersResults = withResults(readers.eid)
    logged(readers.eid, "READY", "RUNNING", "COMPLETED")

    val next = created(post(request(cuid = readerCuid), uid = readerUid))

    row(next.eid).getUid shouldBe readerUid
    row(readers.eid).getEndedAt should not be null
    (creatorsResults ++ readersResults).foreach { table =>
      withClue(s"$table: ") { hasTable(table) shouldBe true }
    }
    KeptResults.of(creators.eid).map(_.uri) shouldBe creatorsResults
    KeptResults.of(readers.eid).map(_.uri) shouldBe readersResults
  }

  it should "refuse another user an execution on a unit shared with them, while units are not shared" in {
    // The unit is shared with the reader at WRITE, and this deployment does not share units: the
    // share gives the reader nothing, and the unit stays its owner's.
    refused(403) {
      post(request(cuid = sharedCuid), uid = readerUid)
    } shouldBe s"You may not run workflows on computing unit $sharedCuid."

    row(created(post(request(cuid = sharedCuid))).eid).getUid shouldBe creatorUid
  }

  // --- closing earlier executions ---

  /** Makes the log of execution `eid` and records `states` in it, a second apart. */
  private def logged(eid: Long, states: String*): URI = {
    val log = logOf(eid)
    states.zipWithIndex.foreach { case (state, index) => record(log, eid, index + 1, state) }
    log
  }

  it should "close an earlier execution whose log shows an ending while its row is still open, then let go of the result that gives way to a later one's" in {
    // The unit ran three executions and has just ended the second; a fourth was created and
    // never started. The closing job has looked at none of them, so every row is open.
    val Seq(first, second, third, unstarted) =
      (1 to 4).map(_ => created(post(request(cuid = closingCuid))))
    logged(first.eid, "READY", "RUNNING", "COMPLETED")
    val failing = logged(second.eid, "READY", "RUNNING")
    record(failing, second.eid, 3, "FAILED", errors = Seq(boom))
    logged(third.eid, "READY", "RUNNING")
    val consoles = Seq(first, second, third)
      .map(execution => execution.eid -> withConsole(testWid, execution.eid.toInt))
      .toMap
    val results = Seq(first, second, third)
      .map(execution => execution.eid -> withResults(execution.eid))
      .toMap
    // Another user's, whose log shows an ending too: not this create's to look at.
    val elsewhere = created(post(request(cuid = readerCuid), uid = readerUid))
    logged(elsewhere.eid, "READY", "RUNNING", "KILLED")
    Seq(first, second, third, unstarted, elsewhere).foreach { execution =>
      row(execution.eid).getEndedAt shouldBe null
    }

    val next = created(post(request(cuid = closingCuid)))

    // Closed with what their logs say, at a time between their creation and now.
    val closedFirst = ExecutionRecords.find(first.eid).get.closing.get
    closedFirst.copy(endedAtMs = 0L) shouldBe
      ClosingRecord(WorkflowExecutionStatus.Completed, None, 0L, fromLog = true)
    closedFirst.endedAtMs should (be >= createdAt(first.eid) and be <= System.currentTimeMillis())
    ExecutionRecords.find(second.eid).get.closing.get.copy(endedAtMs = 0L) shouldBe
      ClosingRecord(WorkflowExecutionStatus.Failed, Some(boom.message), 0L, fromLog = true)
    // What they hold was measured as they were closed: a plan and a log, at least.
    row(first.eid).getStoredBytes.longValue() should be > 0L
    row(second.eid).getStoredBytes.longValue() should be > 0L
    // The result the first keeps gives way to the second's, which was closed after it. All
    // else of the first stays: its results are not expired.
    results(first.eid).foreach(table => withClue(s"$table: ") { hasTable(table) shouldBe false })
    KeptResults.of(first.eid) shouldBe empty
    hasTable(consoles(first.eid)) shouldBe true
    hasTable(logOfUri(first.eid)) shouldBe true
    row(first.eid).getResultsExpiredAt shouldBe null
    // The second keeps its own: no later execution is closed.
    results(second.eid).foreach(table => withClue(s"$table: ") { hasTable(table) shouldBe true })
    KeptResults.of(second.eid).map(_.uri) shouldBe results(second.eid)
    row(second.eid).getResultsExpiredAt shouldBe null
    // The one that runs is left open, and untouched; so are the ones no unit started, and
    // the other user's.
    Seq(third, unstarted, next, elsewhere).foreach { execution =>
      withClue(s"execution ${execution.eid}: ") {
        val left = row(execution.eid)
        left.getEndedAt shouldBe null
        left.getOutcome shouldBe null
        left.getStoredBytes shouldBe null
      }
    }
    hasTable(consoles(third.eid)) shouldBe true
    results(third.eid).foreach(table => withClue(s"$table: ") { hasTable(table) shouldBe true })
  }

  it should "keep the result of the execution it has just closed, and let go of that of the one before it" in {
    // The unit ran two executions, one after the other; the closing job has looked at neither.
    val Seq(before, last) = (1 to 2).map(_ => created(post(request(cuid = lastRunCuid))))
    logged(before.eid, "READY", "RUNNING", "COMPLETED")
    logged(last.eid, "READY", "RUNNING", "COMPLETED")
    val results = Seq(before, last)
      .map(execution => execution.eid -> withResults(execution.eid))
      .toMap

    created(post(request(cuid = lastRunCuid)))

    Seq(before, last).foreach { execution =>
      row(execution.eid).getEndedAt should not be null
      row(execution.eid).getResultsExpiredAt shouldBe null
    }
    results(before.eid).foreach(table => withClue(s"$table: ") { hasTable(table) shouldBe false })
    KeptResults.of(before.eid) shouldBe empty
    results(last.eid).foreach(table => withClue(s"$table: ") { hasTable(table) shouldBe true })
    KeptResults.of(last.eid).map(_.uri) shouldBe results(last.eid)
  }

  it should "leave earlier executions to the closing job when their logs cannot be read" in {
    val ended = created(post(request(cuid = closingOtherCuid)))
    logged(ended.eid, "READY", "RUNNING", "COMPLETED")
    val unread = recordingCloser(label = lakeDown)

    created(post(request(cuid = closingOtherCuid), creator = new FixtureCreator(closer = unread)))

    row(ended.eid).getEndedAt shouldBe null
  }

  it should "not read the log of an earlier execution in a warehouse the deployment cannot reach" in {
    // Its log's URI would name the shared warehouse, where a log of that name is another's.
    insertExecution(961951, testWid, closingOtherCuid, status = 1, whid = Some(creatorWhid))
    val read = mutable.ListBuffer.empty[URI]
    val noting = recordingCloser(label = uri => {
      read.synchronized(read += uri)
      ExecutionLogStore.label(uri)
    })

    created(post(request(cuid = closingOtherCuid), creator = new FixtureCreator(closer = noting)))

    read.map(VFSURIFactory.decodeURI(_).executionId.id) should not contain 961951L
    row(961951).getEndedAt shouldBe null
  }

  it should "email the user of an earlier execution it closes how that one ended" in {
    val asked =
      created(post(request(cuid = closingOtherCuid, emailNotificationEnabled = true)))
    val unasked = created(post(request(cuid = closingOtherCuid)))
    val failing = logged(asked.eid, "READY", "RUNNING")
    record(failing, asked.eid, 3, "FAILED", errors = Seq(boom))
    logged(unasked.eid, "READY", "RUNNING", "COMPLETED")
    val before = sentEmails.size

    created(post(request(cuid = closingOtherCuid)))

    Seq(asked, unasked).foreach(execution => row(execution.eid).getEndedAt should not be null)
    val sent = sentEmails.drop(before).toList
    sent.map(email => (email.receiver, email.subject)) shouldBe
      List((creatorEmail, s"[Texera] Workflow $workflowName ($testWid): Failed"))
    sent.head.content should include(s"- Reason: ${boom.message}\n")
  }

  // --- refused: rights ---

  it should "refuse a user who may not read the workflow" in {
    refused(403) {
      post(request(cuid = strangerCuid), uid = strangerUid)
    } shouldBe s"You may not read workflow $testWid."
    // Nor a workflow that does not exist.
    refused(403)(post(request(wid = 9698))) shouldBe "You may not read workflow 9698."
  }

  it should "refuse a user who may not run workflows on the unit" in {
    refused(403) {
      post(request(cuid = unitCuid), uid = readerUid)
    } shouldBe s"You may not run workflows on computing unit $unitCuid."
    refused(403) {
      post(request(cuid = strangerCuid))
    } shouldBe s"You may not run workflows on computing unit $strangerCuid."
  }

  it should "refuse a unit that does not exist as one the user may not use" in {
    refused(403) {
      post(request(cuid = unknownCuid))
    } shouldBe s"You may not run workflows on computing unit $unknownCuid."
  }

  it should "refuse a terminated unit with 409" in {
    refused(409) {
      post(request(cuid = terminatedCuid))
    } shouldBe s"Computing unit $terminatedCuid is terminated."
  }

  // --- refused: warehouse ---

  it should "refuse a warehouse the run may not write into, by each rule" in {
    refused(400) {
      post(request(warehouseId = None), creator = new FixtureCreator(warehouses = true))
    } shouldBe "A warehouse must be selected for this execution."
    refused(400) {
      post(
        request(warehouseId = Some(strangerWhid)),
        creator = new FixtureCreator(warehouses = true)
      )
    } shouldBe s"You have no warehouse with id $strangerWhid."
    refused(400) {
      post(request(warehouseId = Some(creatorWhid)), creator = new FixtureCreator())
    } shouldBe "Per-user warehouses are disabled in this deployment."
  }

  // --- refused: replay ---

  it should "refuse a replay of another workflow's run, of no run, or of a run whose log it cannot read" in {
    refused(400) {
      post(request(replay = Some(ReplayExecutionInfo(otherWorkflowEid, "interaction-1"))))
    } shouldBe s"Workflow $testWid has no execution $otherWorkflowEid to replay."
    refused(400) {
      post(request(replay = Some(ReplayExecutionInfo(969999, "interaction-1"))))
    } shouldBe s"Workflow $testWid has no execution 969999 to replay."
    refused(400) {
      post(request(replay = Some(ReplayExecutionInfo(Long.MaxValue, "interaction-1"))))
    } shouldBe s"Workflow $testWid has no execution ${Long.MaxValue} to replay."
    refused(400) {
      post(request(replay = Some(ReplayExecutionInfo(noLogEid, "interaction-1"))))
    } shouldBe s"Execution $noLogEid kept no replay log to replay."
    // A replay log is read from where its row says, which must be a location with a scheme.
    refused(400) {
      post(request(replay = Some(ReplayExecutionInfo(relativeLogEid, "interaction-1"))))
    } shouldBe s"The replay log of execution $relativeLogEid is not at an absolute URI."
    refused(400) {
      post(request(replay = Some(ReplayExecutionInfo(replaySourceEid, " "))))
    } shouldBe s"The replay of execution $replaySourceEid names no interaction to replay up to."
  }

  it should "refuse a replay of another user's run of the workflow" in {
    // The reader may read the workflow, and so may run it, but the replay log is the creator's.
    refused(400) {
      post(
        request(cuid = readerCuid, replay = Some(ReplayExecutionInfo(replaySourceEid, "i-1"))),
        uid = readerUid
      )
    } shouldBe
      s"Execution $replaySourceEid is another user's: only your own executions can be replayed."
  }

  // --- refused: malformed ---

  it should "refuse a workflow whose reads form a cycle or name an operation it does not have, in the compiling service's words" in {
    val cyclic = LogicalPlanPojo(
      List(
        named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "a"),
        named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "b")
      ),
      List(link("a", "b"), link("b", "a")),
      List.empty,
      List.empty
    )
    val dangling = searchPlan().copy(links = List(link("scan", "ghost")))

    refusedByCompiler(post(request(plan = cyclic))) shouldBe
      "The workflow's reads form a cycle: a -> b -> a."
    refusedByCompiler(post(request(plan = dangling))) shouldBe
      "Read scan:output-0->ghost:input-0 is into operation ghost, which the workflow does not have."
  }

  it should "refuse a request that names no workflow or unit, or sends no workflow" in {
    refused(400)(post(null)) shouldBe "The request has no body."
    refused(400)(post(request(wid = 0))) shouldBe "The request names no workflow."
    refused(400)(post(request(wid = Int.MaxValue.toLong + 1))) shouldBe
      "The request names no workflow."
    refused(400)(post(request(cuid = 0))) shouldBe
      "The request names no computing unit to run the workflow on."
    refused(400)(post(request(plan = null))) shouldBe "The request has no workflow."
    // A workflow is an object: the Dashboard reads nothing else of it.
    Seq(
      objectMapper.readTree("[]"),
      objectMapper.readTree("\"a workflow\""),
      objectMapper.nullNode()
    )
      .foreach { notAWorkflow =>
        refused(400)(post(request().copy(workflow = notAWorkflow))) shouldBe
          "The request has no workflow."
      }
  }

  it should "refuse a name longer than the row keeps" in {
    refused(400)(post(request().copy(executionName = "n" * 129))) shouldBe
      s"The execution's name is longer than ${ExecutionCreator.MaxColumnLength} characters."
    // The longest name the row keeps is taken.
    row(created(post(request().copy(executionName = "n" * 128))).eid).getName shouldBe "n" * 128
  }

  it should "refuse batches of fewer than one tuple, in the words of the editor's setting" in {
    refusedByCompiler(
      post(request(settings = sentSettings.copy(dataTransferBatchSize = 0)))
    ) shouldBe
      "The workflow's Data Transfer Batch Size is 0; set it to 1 or more."
  }

  it should "refuse before it reads anything when the request is malformed" in {
    val creator = new FixtureCreator(hints = new RecordingHints(None))

    refused(400)(post(request(wid = 0), creator = creator))

    creator.resolvedFor shouldBe empty
    creator.hints.asked shouldBe empty
  }

  it should "be served at POST /executions, to regular users and admins" in {
    val create = classOf[ExecutionResource].getMethods.find(_.getName == "create").get

    classOf[ExecutionResource].getAnnotation(classOf[javax.ws.rs.Path]).value() shouldBe
      "/executions"
    create.getAnnotation(classOf[javax.ws.rs.POST]) should not be null
    create.getAnnotation(classOf[javax.ws.rs.Path]) shouldBe null
    create.getAnnotation(classOf[javax.annotation.security.RolesAllowed]).value().toSet shouldBe
      Set("REGULAR", "ADMIN")
  }

  // --- the saved results that hold for a workflow ---

  "POST /executions/saved-results" should "answer what the lookup finds for the signed-in user, asked with the user's own token" in {
    val asked = mutable.ListBuffer.empty[(SavedResultsRequest, Integer, String)]
    val found =
      Seq(SavedOperatorResult("search", 0, 345L, Some(1794873600000L), "SET_SNAPSHOT", 5L, Some(2)))
    val lookup = new SavedResultLookup(new FixtureCompilingService(), warehousesEnabled = false) {
      override def find(
          request: SavedResultsRequest,
          user: User,
          authorization: String
      ): Seq[SavedOperatorResult] = {
        asked += ((request, user.getUid, authorization))
        found
      }
    }
    val sent = SavedResultsRequest(testWid, TestUtils.sentWorkflow(searchPlan()), None)
    val authorization = FixtureCompilingService.authorizationOf(readerUid)

    resource(savedResults = lookup)
      .findSavedResults(sent, sessionUser(readerUid), authorization) shouldBe found.toList

    asked.toList shouldBe List((sent, Integer.valueOf(readerUid), authorization))
  }

  it should "be served at POST /executions/saved-results, to regular users and admins" in {
    val find = classOf[ExecutionResource].getMethods.find(_.getName == "findSavedResults").get

    find.getAnnotation(classOf[javax.ws.rs.POST]) should not be null
    find.getAnnotation(classOf[javax.ws.rs.Path]).value() shouldBe "/saved-results"
    find.getAnnotation(classOf[javax.annotation.security.RolesAllowed]).value().toSet shouldBe
      Set("REGULAR", "ADMIN")
  }

  // --- what an execution recorded: its state and its log ---

  /** The resource, reading what executions recorded through `records`. */
  private def recorded(
      records: ExecutionRecordReader = new ExecutionRecordReader(warehousesEnabled = false)
  ): ExecutionResource = resource(records = records)

  /** When execution `eid` was created, as its row says. */
  private def createdAt(eid: Long): Long = row(eid).getStartingTime.getTime

  /** Where the log of execution `eid` of workflow `wid` is. */
  private def logOfUri(eid: Long, warehouse: Option[String] = None, wid: Long = testWid): URI =
    ExecutionLogStore.logUri(WorkflowIdentity(wid), ExecutionIdentity(eid), warehouse)

  /** Makes the log of execution `eid`, empty, as its unit does when it starts the run. */
  private def logOf(eid: Long, warehouse: Option[String] = None, wid: Long = testWid): URI = {
    val uri = logOfUri(eid, warehouse, wid)
    withNamespace(eid, warehouse)
    ExecutionLogStore.create(uri, createdAt(eid), 30000L)
    uri
  }

  /**
    * Appends row `seq` to the log at `log`: the run of execution `eid` changed to `state`,
    * `seq` seconds after the execution was created. Answers when.
    */
  private def record(
      log: URI,
      eid: Long,
      seq: Int,
      state: String,
      reason: Option[String] = None,
      errors: Seq[WorkflowFatalError] = Nil
  ): Long = {
    val atMs = createdAt(eid) + seq * 1000L
    ExecutionLogStore.append(
      log,
      Seq(ExecutionLogEntry.state(seq.toLong, atMs, state, reason, errors)),
      atMs
    )
    atMs
  }

  private val boom = WorkflowFatalError(
    EXECUTION_FAILURE,
    com.google.protobuf.timestamp.Timestamp(1794873600L, 500000000),
    "java.lang.RuntimeException: boom",
    "<trace>",
    "search",
    "Worker:WF9611-search-main-0"
  )

  private def lakeDown[T](uri: URI): T = throw new IllegalStateException(s"no answer for $uri")

  "ExecutionResource.getState" should "answer a closed execution from its closing record" in {
    val failure = compileFailure(post(request(plan = brokenPlan())))

    val state = recorded().getState(failure.eid, sessionUser(creatorUid))

    state shouldBe ExecutionStateResponse(
      eid = failure.eid,
      status = WorkflowExecutionStatus.Failed,
      open = false,
      reason = Some(s"compile error: ${failure.operatorErrors("scan").message}"),
      timeMs = row(failure.eid).getEndedAt.getTime
    )
  }

  it should "answer an open execution from the newest state in its log" in {
    val execution = created(post(request()))
    val log = logOf(execution.eid)
    val resource = recorded()
    def state = resource.getState(execution.eid, sessionUser(creatorUid))

    Seq("READY" -> 0, "RUNNING" -> 1, "PAUSED" -> 2, "RUNNING" -> 1).zipWithIndex.foreach {
      case ((recordedState, status), index) =>
        val atMs = record(log, execution.eid, index + 1, recordedState)
        withClue(s"$recordedState: ") {
          state shouldBe
            ExecutionStateResponse(execution.eid, status.toShort, open = true, None, atMs)
        }
    }
    // Ended, and not closed yet: the closing job has to tick first.
    val endedAtMs = record(log, execution.eid, 5, "FAILED", errors = Seq(boom))
    state shouldBe ExecutionStateResponse(
      execution.eid,
      WorkflowExecutionStatus.Failed,
      open = true,
      Some("java.lang.RuntimeException: boom"),
      endedAtMs
    )
    row(execution.eid).getEndedAt shouldBe null
  }

  it should "answer Created, as of the create, for an open execution no unit has written a state for" in {
    val execution = created(post(request()))
    val resource = recorded()
    val unstarted = ExecutionStateResponse(
      execution.eid,
      WorkflowExecutionStatus.Created,
      open = true,
      None,
      createdAt(execution.eid)
    )

    // No log at all, and then a log its unit has made and not written to.
    resource.getState(execution.eid, sessionUser(creatorUid)) shouldBe unstarted
    logOf(execution.eid)
    resource.getState(execution.eid, sessionUser(creatorUid)) shouldBe unstarted
  }

  it should "never answer a state's time before the execution was created" in {
    val execution = created(post(request()))
    val log = logOf(execution.eid)
    // A unit whose clock runs an hour behind.
    ExecutionLogStore.append(
      log,
      Seq(ExecutionLogEntry.state(1L, createdAt(execution.eid) - 3600000L, "RUNNING")),
      createdAt(execution.eid) - 3600000L
    )

    recorded().getState(execution.eid, sessionUser(creatorUid)) shouldBe ExecutionStateResponse(
      execution.eid,
      WorkflowExecutionStatus.Running,
      open = true,
      None,
      createdAt(execution.eid)
    )
  }

  it should "answer -1 for an open execution whose log cannot be read, and a closed one as ever" in {
    val open = created(post(request()))
    record(logOf(open.eid), open.eid, 1, "RUNNING")
    val closed = compileFailure(post(request(plan = brokenPlan())))
    val resource = recorded(new ExecutionRecordReader(label = lakeDown, warehousesEnabled = false))

    resource.getState(open.eid, sessionUser(creatorUid)) shouldBe ExecutionStateResponse(
      open.eid,
      WorkflowExecutionStatus.Unknown,
      open = true,
      None,
      createdAt(open.eid)
    )
    resource.getState(closed.eid, sessionUser(creatorUid)).status shouldBe
      WorkflowExecutionStatus.Failed
  }

  it should "answer -1, reading nothing, for an open execution in a warehouse that cannot be reached" in {
    val execution = created(
      post(
        request(warehouseId = Some(creatorWhid)),
        creator = new FixtureCreator(warehouses = true)
      )
    )
    val log = logOf(execution.eid, Some(creatorWarehouse))
    record(log, execution.eid, 1, "RUNNING")
    val read = mutable.ListBuffer.empty[URI]
    def reading(warehouses: Boolean) =
      recorded(
        new ExecutionRecordReader(
          label = uri => {
            read += uri
            ExecutionLogStore.label(uri)
          },
          warehousesEnabled = warehouses
        )
      )

    // Read while warehouses are off, its log would be looked for in the shared warehouse.
    reading(warehouses = false).getState(execution.eid, sessionUser(creatorUid)).status shouldBe
      WorkflowExecutionStatus.Unknown
    read shouldBe empty

    reading(warehouses = true).getState(execution.eid, sessionUser(creatorUid)).status shouldBe
      WorkflowExecutionStatus.Running
    read.toList shouldBe List(log)
  }

  it should "answer the ending the log gave in place of a verdict, once the verdict is revised" in {
    val execution = created(post(request()))
    val start = createdAt(execution.eid)
    val log = logOf(execution.eid)
    record(log, execution.eid, 1, "READY")
    record(log, execution.eid, 2, "RUNNING")
    val resource = recorded()
    def state = resource.getState(execution.eid, sessionUser(creatorUid))
    def closing = resource.getLog(execution.eid, sessionUser(creatorUid)).closing

    // The unit was cut off from the lake, and the closing job gave it up for lost.
    ExecutionRecords.close(
      execution.eid,
      WorkflowExecutionStatus.Failed,
      Some("unit lost"),
      start + 2000L,
      fromLog = false
    ) shouldBe true
    val lost = ExecutionStateResponse(
      execution.eid,
      WorkflowExecutionStatus.Failed,
      open = false,
      Some("unit lost"),
      start + 2000L
    )
    state shouldBe lost
    closing shouldBe Some(
      ExecutionClosingResponse(
        WorkflowExecutionStatus.Failed,
        Some("unit lost"),
        start + 2000L,
        false
      )
    )

    // It was not gone: the run ends. The verdict stands until the closing job reads the log.
    record(log, execution.eid, 9, "COMPLETED")
    state shouldBe lost
    new ExecutionCloser(now = () => start + 60000L)
      .reviseIfEnded(ExecutionRecords.find(execution.eid).get) shouldBe true

    state shouldBe ExecutionStateResponse(
      execution.eid,
      WorkflowExecutionStatus.Completed,
      open = false,
      None,
      start + 9000L
    )
    closing shouldBe
      Some(ExecutionClosingResponse(WorkflowExecutionStatus.Completed, None, start + 9000L, true))
    resource.getLog(execution.eid, sessionUser(creatorUid)).entries.map(_.state) shouldBe
      Seq(Some("READY"), Some("RUNNING"), Some("COMPLETED"))
  }

  "ExecutionResource.getLog" should "answer the rows of the log, oldest first, with why each state was taken, and no closing record while the execution is open" in {
    val execution = created(post(request()))
    val start = createdAt(execution.eid)
    val log = logOf(execution.eid)
    record(log, execution.eid, 1, "READY")
    record(log, execution.eid, 2, "RUNNING")
    record(log, execution.eid, 3, "PAUSED")
    record(log, execution.eid, 4, "FAILED", reason = Some("the run gave up"), errors = Seq(boom))

    val answered = recorded().getLog(execution.eid, sessionUser(creatorUid))

    answered.eid shouldBe execution.eid
    answered.closing shouldBe None
    answered.entries.take(3) shouldBe Seq(
      ExecutionLogEntryResponse(1L, start + 1000L, "state", Some("READY"), None, None),
      ExecutionLogEntryResponse(2L, start + 2000L, "state", Some("RUNNING"), None, None),
      ExecutionLogEntryResponse(3L, start + 3000L, "state", Some("PAUSED"), None, None)
    )
    val failed = answered.entries(3)
    failed.copy(errors = None) shouldBe ExecutionLogEntryResponse(
      4L,
      start + 4000L,
      "state",
      Some("FAILED"),
      Some("the run gave up"),
      None
    )
    failed.errors.map(objectMapper.writeValueAsString) shouldBe Some(
      """[{"type":"EXECUTION_FAILURE","timeMs":1794873600500,""" +
        """"message":"java.lang.RuntimeException: boom","details":"<trace>",""" +
        """"operatorId":"search","workerId":"Worker:WF9611-search-main-0"}]"""
    )
  }

  it should "answer a row that names only errors with its errors and no reason" in {
    val execution = created(post(request()))
    record(logOf(execution.eid), execution.eid, 1, "FAILED", errors = Seq(boom))

    val entries = recorded().getLog(execution.eid, sessionUser(creatorUid)).entries
    entries should have size 1
    val failed = entries.head

    failed.reason shouldBe None
    failed.errors.map(_.size()) shouldBe Some(1)
  }

  it should "answer the closing record beside the rows once the execution is closed" in {
    val execution = created(post(request()))
    val start = createdAt(execution.eid)
    val log = logOf(execution.eid)
    record(log, execution.eid, 1, "RUNNING")
    record(log, execution.eid, 2, "KILLED", reason = Some("killed by the user"))
    new OpenExecutionLook(
      ExecutionClosing.Settings.configured.copy(warehousesEnabled = false),
      new ExecutionCloser(now = () => start + 60000L),
      _ => (),
      () => start + 60000L
    ).closeIfEnded(ExecutionRecords.find(execution.eid).get) shouldBe true

    val answered = recorded().getLog(execution.eid, sessionUser(creatorUid))

    answered.entries.map(_.seq) shouldBe Seq(1L, 2L)
    answered.entries.last.reason shouldBe Some("killed by the user")
    answered.closing shouldBe Some(
      ExecutionClosingResponse(
        WorkflowExecutionStatus.Killed,
        Some("killed by the user"),
        start + 2000L,
        fromLog = true
      )
    )
  }

  it should "answer no rows for an execution with no log" in {
    val unstarted = created(post(request()))
    val notCompiled = compileFailure(post(request(plan = brokenPlan())))
    val resource = recorded()

    resource.getLog(unstarted.eid, sessionUser(creatorUid)) shouldBe
      ExecutionLogResponse(unstarted.eid, Nil, None)
    val closed = resource.getLog(notCompiled.eid, sessionUser(creatorUid))
    closed.entries shouldBe Nil
    closed.closing shouldBe Some(
      ExecutionClosingResponse(
        WorkflowExecutionStatus.Failed,
        Some(s"compile error: ${notCompiled.operatorErrors("scan").message}"),
        row(notCompiled.eid).getEndedAt.getTime,
        fromLog = false
      )
    )
  }

  it should "answer 500, not a log with no rows, when the lake cannot be read" in {
    val execution = created(post(request()))
    record(logOf(execution.eid), execution.eid, 1, "RUNNING")
    val resource = recorded(new ExecutionRecordReader(rows = lakeDown, warehousesEnabled = false))

    val failure = intercept[InternalServerErrorException] {
      resource.getLog(execution.eid, sessionUser(creatorUid))
    }

    failure.getResponse.getStatus shouldBe 500
    failure.getMessage shouldBe s"The log of execution ${execution.eid} could not be read."
    failure.getCause shouldBe an[IllegalStateException]
  }

  it should "answer 409, not a log with no rows, for a log in a warehouse that cannot be reached" in {
    val execution = created(
      post(
        request(warehouseId = Some(creatorWhid)),
        creator = new FixtureCreator(warehouses = true)
      )
    )
    record(logOf(execution.eid, Some(creatorWarehouse)), execution.eid, 1, "RUNNING")

    val refusal = intercept[WebApplicationException] {
      recorded().getLog(execution.eid, sessionUser(creatorUid))
    }

    refusal.getResponse.getStatus shouldBe 409
    refusal.getMessage shouldBe
      s"The log of execution ${execution.eid} is in a warehouse that is no longer available: " +
        s"per-user warehouses are disabled in this deployment, and it is in '$creatorWarehouse'."
    // With warehouses on, it is read where it is.
    recorded(new ExecutionRecordReader(warehousesEnabled = true))
      .getLog(execution.eid, sessionUser(creatorUid))
      .entries
      .map(_.state) shouldBe Seq(Some("RUNNING"))
  }

  // --- what an execution stored: its console output ---

  /** Makes the console table of execution `eid`, empty, as its unit does when it starts the run. */
  private def consoleOf(eid: Long, warehouse: Option[String] = None): URI = {
    val uri =
      ConsoleMessageStore.consoleUri(WorkflowIdentity(testWid), ExecutionIdentity(eid), warehouse)
    withNamespace(eid, warehouse)
    ConsoleMessageStore.create(uri)
    uri
  }

  /** Message `seq` of an execution's console, printed by a worker of `operator`. */
  private def printed(seq: Long, operator: String): ConsoleRow =
    ConsoleRow(
      seq = seq,
      timeMs = 1794873600000L + seq,
      operatorId = operator,
      workerId = s"Worker:WF$testWid-$operator-main-0",
      msgType = "PRINT",
      source = s"$operator.py:process_tuple:$seq",
      title = s"line $seq",
      message = s"line $seq of $operator, in full"
    )

  private def answered(row: ConsoleRow): ExecutionConsoleMessageResponse =
    ExecutionConsoleMessageResponse(
      row.seq,
      row.timeMs,
      row.operatorId,
      row.workerId,
      row.msgType,
      row.source,
      row.title,
      row.message
    )

  /** An execution whose console holds messages 1 to 6, of `udf-a` and `udf-b` in turn. */
  private def executionWithConsole(): (Long, Seq[ConsoleRow]) = {
    val execution = created(post(request()))
    val rows = (1L to 6L).map(seq => printed(seq, if (seq % 2 == 1) "udf-a" else "udf-b"))
    val console = consoleOf(execution.eid)
    // Two commits of the run's record.
    ConsoleMessageStore.append(console, rows.take(4))
    ConsoleMessageStore.append(console, rows.drop(4))
    (execution.eid, rows)
  }

  /** A reader that reads no console, and keeps what each read asked for. */
  private class AskedMessages {
    val asked = mutable.ListBuffer.empty[(URI, Option[String], Long, Int)]

    val read: (URI, Option[String], Long, Int) => (Seq[ConsoleRow], Boolean) =
      (uri, operatorId, afterSeq, limit) => {
        asked += ((uri, operatorId, afterSeq, limit))
        (Nil, false)
      }
  }

  "ExecutionResource.getConsole" should "answer the console output the execution stored, oldest first, each message whole" in {
    val (eid, rows) = executionWithConsole()

    recorded().getConsole(eid, null, 0L, 1000, sessionUser(creatorUid)) shouldBe
      ExecutionConsoleResponse(eid, rows.map(answered), lastSeq = 6L, more = false)
  }

  it should "answer one operator's messages when the request names one, and every operator's when it names none" in {
    val (eid, rows) = executionWithConsole()
    val resource = recorded()
    def of(operatorId: String) =
      resource.getConsole(eid, operatorId, 0L, 1000, sessionUser(creatorUid))

    of("udf-b") shouldBe ExecutionConsoleResponse(
      eid,
      rows.filter(_.operatorId == "udf-b").map(answered),
      lastSeq = 6L,
      more = false
    )
    of("udf-a").messages.map(_.seq) shouldBe Seq(1L, 3L, 5L)
    of("udf-a").lastSeq shouldBe 5L
    of("no-such-operator") shouldBe ExecutionConsoleResponse(eid, Nil, lastSeq = 0L, more = false)
    // `?operatorId=`, as a client that filters by none sends it.
    of("").messages.map(_.seq) shouldBe (1L to 6L)
  }

  it should "answer the messages after afterSeq, a page of limit at a time, and whether more follow" in {
    val (eid, rows) = executionWithConsole()
    val resource = recorded()
    def page(afterSeq: Long, limit: Int, operatorId: String = null) =
      resource.getConsole(eid, operatorId, afterSeq, limit, sessionUser(creatorUid))

    val first = page(afterSeq = 0L, limit = 4)
    first shouldBe ExecutionConsoleResponse(eid, rows.take(4).map(answered), 4L, more = true)
    // The next page is asked for with the last one's lastSeq.
    val second = page(afterSeq = first.lastSeq, limit = 4)
    second shouldBe ExecutionConsoleResponse(eid, rows.drop(4).map(answered), 6L, more = false)
    // Past the end: nothing, and the same place to ask from again once the run prints more.
    page(afterSeq = second.lastSeq, limit = 4) shouldBe
      ExecutionConsoleResponse(eid, Nil, lastSeq = 6L, more = false)

    // A page that ends at the last message says that none follow.
    page(afterSeq = 2L, limit = 4).more shouldBe false
    page(afterSeq = 2L, limit = 3) shouldBe
      ExecutionConsoleResponse(eid, rows.slice(2, 5).map(answered), 5L, more = true)
    // One operator's pages skip the other's messages, and count only its own.
    page(afterSeq = 1L, limit = 1, operatorId = "udf-a") shouldBe
      ExecutionConsoleResponse(eid, Seq(answered(rows(2))), 3L, more = true)
    // A page of none tells whether there is anything after afterSeq.
    page(afterSeq = 5L, limit = 0) shouldBe ExecutionConsoleResponse(eid, Nil, 5L, more = true)
    page(afterSeq = 6L, limit = 0) shouldBe ExecutionConsoleResponse(eid, Nil, 6L, more = false)
  }

  it should "hold a page to 5,000 messages, whatever the limit asks for, and refuse a negative limit with 400" in {
    val execution = created(post(request()))
    val console = ConsoleMessageStore.consoleUri(
      WorkflowIdentity(testWid),
      ExecutionIdentity(execution.eid),
      None
    )
    val messages = new AskedMessages
    val resource =
      recorded(new ExecutionRecordReader(messages = messages.read, warehousesEnabled = false))
    def ask(limit: Int) =
      resource.getConsole(execution.eid, "udf-a", 17L, limit, sessionUser(creatorUid))

    Seq(1000, 4999, 5000, 5001, Int.MaxValue).foreach(ask)
    messages.asked.toList shouldBe
      Seq(1000, 4999, 5000, 5000, 5000).map(limit => (console, Some("udf-a"), 17L, limit))

    messages.asked.clear()
    val refusal = intercept[BadRequestException](ask(-1))
    refusal.getResponse.getStatus shouldBe 400
    refusal.getMessage shouldBe "A page holds 0 or more messages, not -1."
    messages.asked shouldBe empty
  }

  it should "answer no messages for an execution that stored none" in {
    val unstarted = created(post(request()))
    val notCompiled = compileFailure(post(request(plan = brokenPlan())))
    val silent = created(post(request()))
    consoleOf(silent.eid)
    // The lake outlives this suite's database: nothing an earlier run left is theirs.
    Seq(unstarted.eid, notCompiled.eid).foreach { eid =>
      ConsoleMessageStore.drop(
        ConsoleMessageStore.consoleUri(WorkflowIdentity(testWid), ExecutionIdentity(eid), None)
      )
    }
    val resource = recorded()

    // No console table, as for a run that no unit started, and one its run printed nothing to.
    Seq(unstarted.eid, notCompiled.eid, silent.eid).foreach { eid =>
      withClue(s"execution $eid: ") {
        resource.getConsole(eid, null, 0L, 1000, sessionUser(creatorUid)) shouldBe
          ExecutionConsoleResponse(eid, Nil, lastSeq = 0L, more = false)
      }
    }
  }

  it should "answer no messages, and read nothing, for an execution whose results have expired" in {
    val (eid, rows) = executionWithConsole()
    val messages = new AskedMessages
    val counting = (uri: URI, operatorId: Option[String], afterSeq: Long, limit: Int) => {
      messages.read(uri, operatorId, afterSeq, limit)
      ConsoleMessageStore.read(uri, operatorId, afterSeq, limit)
    }
    val resource =
      recorded(new ExecutionRecordReader(messages = counting, warehousesEnabled = false))
    def console = resource.getConsole(eid, null, 3L, 1000, sessionUser(creatorUid))

    // Closed, and its results not expired yet: its console is read as while it ran.
    ExecutionRecords.close(eid, WorkflowExecutionStatus.Completed, None, createdAt(eid), true)
    console.messages shouldBe rows.drop(3).map(answered)
    messages.asked should have size 1

    // Its row says that its results are gone, its console output with them.
    getDSLContext
      .update(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.RESULTS_EXPIRED_AT, new Timestamp(createdAt(eid) + 86400000L))
      .where(WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(eid.toInt)))
      .execute()
    console shouldBe ExecutionConsoleResponse(eid, Nil, lastSeq = 3L, more = false)
    messages.asked should have size 1
  }

  it should "answer 500, not a console with no messages, when the lake cannot be read" in {
    val (eid, _) = executionWithConsole()
    val down =
      (uri: URI, _: Option[String], _: Long, _: Int) => lakeDown[(Seq[ConsoleRow], Boolean)](uri)
    val resource = recorded(new ExecutionRecordReader(messages = down, warehousesEnabled = false))

    val failure = intercept[InternalServerErrorException] {
      resource.getConsole(eid, null, 0L, 1000, sessionUser(creatorUid))
    }

    failure.getResponse.getStatus shouldBe 500
    failure.getMessage shouldBe s"The console output of execution $eid could not be read."
    failure.getCause shouldBe an[IllegalStateException]
  }

  it should "answer 409, not a console with no messages, for one in a warehouse that cannot be reached" in {
    val execution = created(
      post(
        request(warehouseId = Some(creatorWhid)),
        creator = new FixtureCreator(warehouses = true)
      )
    )
    val console = consoleOf(execution.eid, Some(creatorWarehouse))
    ConsoleMessageStore.append(console, Seq(printed(1L, "udf-a")))

    val refusal = intercept[WebApplicationException] {
      recorded().getConsole(execution.eid, null, 0L, 1000, sessionUser(creatorUid))
    }

    refusal.getResponse.getStatus shouldBe 409
    refusal.getMessage shouldBe
      s"The console output of execution ${execution.eid} is in a warehouse that is no longer " +
        "available: per-user warehouses are disabled in this deployment, and it is in " +
        s"'$creatorWarehouse'."
    // With warehouses on, it is read where it is.
    recorded(new ExecutionRecordReader(warehousesEnabled = true))
      .getConsole(execution.eid, null, 0L, 1000, sessionUser(creatorUid))
      .messages shouldBe Seq(answered(printed(1L, "udf-a")))
  }

  it should "be served at GET /executions/{eid}/console, a page of 1,000 from the start unless the request says otherwise" in {
    val route = classOf[ExecutionResource].getMethods.find(_.getName == "getConsole").get
    route.getAnnotation(classOf[javax.ws.rs.GET]) should not be null
    route.getAnnotation(classOf[javax.ws.rs.Path]).value() shouldBe "/{eid}/console"
    route.getAnnotation(classOf[javax.annotation.security.RolesAllowed]).value().toSet shouldBe
      Set("REGULAR", "ADMIN")

    // Each query parameter by its name, with what it is when the request leaves it out.
    val parameters = route.getParameterAnnotations.toSeq.flatMap { annotations =>
      annotations.collectFirst { case query: javax.ws.rs.QueryParam => query.value() }.map { name =>
        name -> annotations.collectFirst {
          case default: javax.ws.rs.DefaultValue => default.value()
        }
      }
    }
    parameters shouldBe
      Seq("operatorId" -> None, "afterSeq" -> Some("0"), "limit" -> Some("1000"))
  }

  // --- who may read what an execution recorded ---

  /** The status of each of the three routes for `uid` asking about execution `eid`. */
  private def answersTo(uid: Int, eid: Long): Seq[Int] = {
    val resource = recorded()
    Seq[() => Any](
      () => resource.getState(eid, sessionUser(uid)),
      () => resource.getLog(eid, sessionUser(uid)),
      () => resource.getConsole(eid, null, 0L, 1000, sessionUser(uid))
    ).map { ask =>
      try {
        ask()
        200
      } catch {
        case refusal: ForbiddenException =>
          refusal.getMessage shouldBe s"You may not read execution $eid."
          refusal.getResponse.getStatus
      }
    }
  }

  "The state, the log and the console output of an execution" should "be answered to its creator, to the owner of its workflow and to a user the workflow was granted to" in {
    val ofOwner = created(post(request()))
    val ofReader = created(post(request(cuid = readerCuid), uid = readerUid))

    // The owner of the workflow created one, and may read the other; the reader was granted
    // the workflow, and created the other.
    answersTo(creatorUid, ofOwner.eid) shouldBe Seq(200, 200, 200)
    answersTo(creatorUid, ofReader.eid) shouldBe Seq(200, 200, 200)
    answersTo(readerUid, ofOwner.eid) shouldBe Seq(200, 200, 200)
    answersTo(readerUid, ofReader.eid) shouldBe Seq(200, 200, 200)
  }

  it should "be refused with 403 to a user with no right to the workflow" in {
    val execution = created(post(request()))

    answersTo(strangerUid, execution.eid) shouldBe Seq(403, 403, 403)
  }

  it should "be refused with 403 to a user who only sees the workflow because it is public" in {
    val execution = created(post(request()))
    getDSLContext
      .update(RESOURCE)
      .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.TRUE)
      .where(RESOURCE.RID.eq(Integer.valueOf(testWid)))
      .execute()
    try {
      // A log, and a console, can quote what the run read from its creator's private datasets.
      answersTo(strangerUid, execution.eid) shouldBe Seq(403, 403, 403)
      // Who ran the public workflow reads their own execution of it.
      val own = created(post(request(cuid = strangerCuid), uid = strangerUid))
      answersTo(strangerUid, own.eid) shouldBe Seq(200, 200, 200)
    } finally {
      getDSLContext
        .update(RESOURCE)
        .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.FALSE)
        .where(RESOURCE.RID.eq(Integer.valueOf(testWid)))
        .execute()
    }
  }

  it should "be refused with 403 for an execution there is not, as for one the user may not read" in {
    Seq(0L, -1L, 969999L, Int.MaxValue.toLong + 1, Long.MaxValue).foreach { eid =>
      withClue(s"execution $eid: ") { answersTo(creatorUid, eid) shouldBe Seq(403, 403, 403) }
    }
  }

  it should "be served at GET /executions/{eid}/state and /log, to regular users and admins" in {
    Seq("getState" -> "/{eid}/state", "getLog" -> "/{eid}/log").foreach {
      case (name, path) =>
        val route = classOf[ExecutionResource].getMethods.find(_.getName == name).get
        route.getAnnotation(classOf[javax.ws.rs.GET]) should not be null
        route.getAnnotation(classOf[javax.ws.rs.Path]).value() shouldBe path
        route.getAnnotation(classOf[javax.annotation.security.RolesAllowed]).value().toSet shouldBe
          Set("REGULAR", "ADMIN")
    }
  }

  // --- approving and declining ---

  "Answering a run that waits" should "answer 200 with its id, started when it is approved and stopped when it is declined" in {
    val waiting = Some(AskingAgent("Texera Agent", awaitsApproval = true))
    val reader = sessionUser(readerUid)
    // The reader's own runs, which they may answer though they may not change the workflow.
    def asked(): Long =
      post(request(cuid = readerCuid).copy(agent = waiting), uid = readerUid).getEntity
        .asInstanceOf[CreateExecutionResponse]
        .eid
    def answer(eid: Long, approved: Boolean): Response =
      resource().answerApproval(eid, ExecutionApprovalRequest(approved), reader)

    val approved = asked()
    val started = answer(approved, approved = true)
    (started.getStatus, started.getEntity) shouldBe ((200, CreateExecutionResponse(approved)))
    handedOver.planOf(approved) should not be None

    val declined = asked()
    answer(declined, approved = false).getStatus shouldBe 200
    row(declined).getOutcome shouldBe WorkflowExecutionStatus.Killed

    intercept[BadRequestException](resource().answerApproval(declined, null, reader))
  }

  it should "answer with each operator's error when the workflow compiles no longer" in {
    val waiting = Some(AskingAgent("Texera Agent", awaitsApproval = true))
    val eid = post(request().copy(agent = waiting)).getEntity
      .asInstanceOf[CreateExecutionResponse]
      .eid
    val broken = new FixtureCreator(
      compiling = Some(new FixtureCompilingService() {
        override def planToRun(
            request: PlanRequest,
            authorization: String,
            deadline: FiniteDuration
        ): String = throw new CompileRefused(400, "It does not compile.", Map("scan" -> boom))
      })
    )

    val failure = compileFailure(
      resource(broken)
        .answerApproval(eid, ExecutionApprovalRequest(approved = true), sessionUser(creatorUid))
    )

    failure.eid shouldBe eid
    failure.operatorErrors.keySet shouldBe Set("scan")
    row(eid).getOutcome shouldBe WorkflowExecutionStatus.Failed
  }

  "A run an agent asks for" should "be read with the agent, the chat message and whether it waits, each left out or not" in {
    def agentIn(agent: String): Option[AskingAgent] =
      dashboardMapper
        .readValue(
          s"""{"wid": 12, "computingUnitId": 3, "workflow": {}, "agent": $agent}""",
          classOf[CreateExecutionRequest]
        )
        .agent

    agentIn("""{"name": "claude-code"}""") shouldBe Some(AskingAgent("claude-code"))
    agentIn(
      """{"name": "Texera Agent", "askedIn": {"conversation": 7, "seq": 3}, "awaitsApproval": true}"""
    ) shouldBe Some(AskingAgent("Texera Agent", Some(AskedIn(7, 3)), awaitsApproval = true))
    agentIn("null") shouldBe None
  }

  // --- as written ---

  "A state" should "be written as {eid, status, open, reason, timeMs}, the reason null when there is none" in {
    val open = ExecutionStateResponse(345L, 1, open = true, None, 1794873600000L)
    val closed = ExecutionStateResponse(345L, 4, open = false, Some("unit lost"), 1794873600000L)

    dashboardMapper.readTree(dashboardMapper.writeValueAsString(open)) shouldBe
      objectMapper.readTree(
        """{"eid": 345, "status": 1, "open": true, "reason": null, "timeMs": 1794873600000}"""
      )
    dashboardMapper.readTree(dashboardMapper.writeValueAsString(closed)) shouldBe
      objectMapper.readTree(
        """{"eid": 345, "status": 4, "open": false, "reason": "unit lost",
          | "timeMs": 1794873600000}""".stripMargin
      )
  }

  "A log" should "be written with each row's own fields only, and a null closing while the execution is open" in {
    val errors = objectMapper.readTree("""[{"type": "EXECUTION_FAILURE", "message": "boom"}]""")
    val log = ExecutionLogResponse(
      345L,
      Seq(
        ExecutionLogEntryResponse(1L, 1794873600000L, "state", Some("READY"), None, None),
        ExecutionLogEntryResponse(
          2L,
          1794873601000L,
          "state",
          Some("FAILED"),
          Some("why"),
          Some(errors)
        )
      ),
      None
    )

    dashboardMapper.readTree(dashboardMapper.writeValueAsString(log)) shouldBe
      objectMapper.readTree(
        """{"eid": 345,
          | "entries": [
          |   {"seq": 1, "timeMs": 1794873600000, "kind": "state", "state": "READY"},
          |   {"seq": 2, "timeMs": 1794873601000, "kind": "state", "state": "FAILED",
          |    "reason": "why", "errors": [{"type": "EXECUTION_FAILURE", "message": "boom"}]}],
          | "closing": null}""".stripMargin
      )
  }

  it should "be written with its closing record as {outcome, reason, endedAtMs, fromLog}" in {
    val log = ExecutionLogResponse(
      345L,
      Nil,
      Some(ExecutionClosingResponse(4, Some("unit lost"), 1794873600000L, fromLog = false))
    )
    val byItsLog = log.copy(closing = Some(ExecutionClosingResponse(3, None, 1794873600000L, true)))

    dashboardMapper.readTree(dashboardMapper.writeValueAsString(log)) shouldBe
      objectMapper.readTree(
        """{"eid": 345, "entries": [],
          | "closing": {"outcome": 4, "reason": "unit lost", "endedAtMs": 1794873600000,
          |             "fromLog": false}}""".stripMargin
      )
    dashboardMapper.readTree(dashboardMapper.writeValueAsString(byItsLog)).get("closing") shouldBe
      objectMapper.readTree(
        """{"outcome": 3, "reason": null, "endedAtMs": 1794873600000, "fromLog": true}"""
      )
  }

  "A page of console output" should "be written as {eid, messages, lastSeq, more}, each message with its eight fields" in {
    val page = ExecutionConsoleResponse(
      345L,
      Seq(
        ExecutionConsoleMessageResponse(
          17L,
          1794873600000L,
          "udf-a",
          "Worker:WF12-udf-a-main-0",
          "PRINT",
          "udf-a.py:process_tuple:9",
          "hello",
          "hello, in full"
        )
      ),
      lastSeq = 17L,
      more = false
    )

    dashboardMapper.readTree(dashboardMapper.writeValueAsString(page)) shouldBe
      objectMapper.readTree(
        """{"eid": 345,
          | "messages": [
          |   {"seq": 17, "timeMs": 1794873600000, "operatorId": "udf-a",
          |    "workerId": "Worker:WF12-udf-a-main-0", "msgType": "PRINT",
          |    "source": "udf-a.py:process_tuple:9", "title": "hello",
          |    "message": "hello, in full"}],
          | "lastSeq": 17, "more": false}""".stripMargin
      )
    dashboardMapper.readTree(
      dashboardMapper.writeValueAsString(ExecutionConsoleResponse(345L, Nil, 0L, more = false))
    ) shouldBe
      objectMapper.readTree("""{"eid": 345, "messages": [], "lastSeq": 0, "more": false}""")
  }

  "A saved result" should "be written as {operatorId, portIndex, executionId, endedAtMs, outputMode, rowCount, version}, and its request read with or without a warehouse" in {
    val saved =
      SavedOperatorResult("search", 0, 345L, Some(1794873600000L), "SET_SNAPSHOT", 5L, Some(2))

    dashboardMapper.readTree(
      dashboardMapper.writeValueAsString(List(saved, saved.copy(endedAtMs = None, version = None)))
    ) shouldBe
      objectMapper.readTree(
        """[{"operatorId": "search", "portIndex": 0, "executionId": 345,
          |  "endedAtMs": 1794873600000, "outputMode": "SET_SNAPSHOT", "rowCount": 5, "version": 2},
          | {"operatorId": "search", "portIndex": 0, "executionId": 345,
          |  "endedAtMs": null, "outputMode": "SET_SNAPSHOT", "rowCount": 5, "version": null}]""".stripMargin
      )

    val workflow = """{"operations": [], "settings": {"dataTransferBatchSize": 400}}"""
    dashboardMapper.readValue(
      s"""{"wid": 12, "workflow": $workflow, "warehouseId": 3}""",
      classOf[SavedResultsRequest]
    ) shouldBe SavedResultsRequest(12L, objectMapper.readTree(workflow), Some(3))
    dashboardMapper
      .readValue(s"""{"wid": 12, "workflow": $workflow}""", classOf[SavedResultsRequest])
      .warehouseId shouldBe None
  }
}
