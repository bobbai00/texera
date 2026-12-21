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

import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.serialization.SerializationExtension
import org.apache.pekko.testkit.TestKit
import org.apache.iceberg.catalog.{Namespace, SupportsNamespaces}
import org.apache.texera.amber.core.storage.model.BufferedItemWriter
import org.apache.texera.amber.core.storage.{
  ConsoleMessageStore,
  DocumentFactory,
  ExecutionLabel,
  ExecutionLogEntry,
  ExecutionLogStore,
  ExecutionNamespace,
  ExecutionTables,
  IcebergCatalogInstance,
  RuntimeStatisticsRow,
  RuntimeStatisticsStore,
  VFSURIFactory,
  WarehouseUnavailableException
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{
  EmbeddedControlMessageIdentity,
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{GlobalPortIdentity, PortIdentity}
import org.apache.texera.auth.{JwtAuth, SessionUser}
import org.apache.texera.dao.{
  MockTexeraDB,
  ResourceFixtures,
  StatementRecorder,
  WorkflowExecutionStatus
}
import org.apache.texera.dao.jooq.generated.enums.UserWarehouseFlavorEnum
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.{
  UserDao,
  WorkflowDao,
  WorkflowExecutionsDao
}
import org.apache.texera.dao.jooq.generated.tables.pojos.{
  User,
  Workflow,
  WorkflowExecutions,
  WorkflowVersion
}
import org.apache.texera.amber.engine.architecture.logreplay.{ReplayDestination, ReplayLogRecord}
import org.apache.texera.amber.engine.common.AmberRuntime
import org.apache.texera.amber.engine.common.storage.VFSRecordStorage
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.web.model.http.request.result.{OperatorExportInfo, ResultExportRequest}
import org.apache.texera.web.model.http.response.result.ResultExportResponse
import org.apache.texera.web.service.execution.ExecutionEnvironments.OperatorEnvironment
import org.apache.texera.web.service.execution.{
  ExecutionCatalogAccess,
  ExecutionExpiry,
  OpenExecutionStatuses,
  RecordingCatalogAccess
}
import org.jose4j.jwt.JwtClaims
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach, PrivateMethodTester}
import play.api.libs.json.Json

import javax.ws.rs.{
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  WebApplicationException
}
import javax.ws.rs.core.Response
import java.io.File
import java.net.URI
import java.nio.file.Files
import java.sql.Timestamp
import java.util.UUID
import java.util.concurrent.{ConcurrentHashMap, ConcurrentLinkedQueue, TimeUnit}
import scala.collection.mutable.ArrayBuffer
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.jdk.CollectionConverters._
import scala.util.Try

class WorkflowExecutionsResourceSpec
    extends AnyFlatSpec
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with MockTexeraDB
    with PrivateMethodTester {

  private val testWorkflowWid = 3000 + scala.util.Random.nextInt(1000)
  private val testUserId = 1000 + scala.util.Random.nextInt(1000)
  // A second workflow, so a test can hand an endpoint an execution id that is real
  // but belongs to a workflow other than the one in the request.
  private val foreignWid = 20000 + scala.util.Random.nextInt(1000)
  // Who owns the two workflows: not the test user, who reads and changes them only as far as a
  // case shares them with him.
  private val workflowOwnerUid = testUserId + 200000

  /** The test workflow's own row: its content, as the cases change it. */
  private var testWorkflow: Workflow = _
  private var testVersion: WorkflowVersion = _
  private var testUser: User = _
  private var userDao: UserDao = _
  private var workflowDao: WorkflowDao = _
  private var workflowExecutionsDao: WorkflowExecutionsDao = _
  private var recorder: StatementRecorder = _

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    recorder = StatementRecorder.installOn(getDSLContext)
  }

  override protected def beforeEach(): Unit = {
    testUser = new User
    testUser.setUid(testUserId)
    testUser.setName("test_user")
    testUser.setEmail("test@example.com")
    testUser.setAvatar("avatar_url")

    val workflowOwner = new User
    workflowOwner.setUid(workflowOwnerUid)
    workflowOwner.setName("workflow_owner")
    workflowOwner.setEmail("workflow-owner@example.com")

    workflowDao = new WorkflowDao(getDSLContext.configuration())
    userDao = new UserDao(getDSLContext.configuration())
    workflowExecutionsDao = new WorkflowExecutionsDao(getDSLContext.configuration())

    cleanupTestData()

    userDao.insert(testUser)
    userDao.insert(workflowOwner)
    ResourceFixtures.workflow(
      getDSLContext,
      workflowOwnerUid,
      name = "test_workflow_" + UUID.randomUUID().toString.substring(0, 8),
      description = "test description",
      wid = testWorkflowWid
    )
    testWorkflow = workflowDao.fetchOneByWid(testWorkflowWid)
    testVersion = ResourceFixtures.workflowVersion(
      getDSLContext,
      testWorkflowWid,
      "{}",
      new Timestamp(System.currentTimeMillis())
    )
  }

  override protected def afterEach(): Unit = {
    cleanupTestData()
  }

  private def purgeWorkflow(wid: Int): Unit = {
    val vidSubquery = getDSLContext
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))

    getDSLContext
      .deleteFrom(WORKFLOW_EXECUTIONS)
      .where(WORKFLOW_EXECUTIONS.VID.in(vidSubquery))
      .execute()

    getDSLContext
      .deleteFrom(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .execute()

    // The workflow's own row and the access list the endpoint tests seeded go with its
    // resource row.
    getDSLContext
      .deleteFrom(RESOURCE)
      .where(RESOURCE.RID.eq(wid))
      .execute()
  }

  private def cleanupTestData(): Unit = {
    purgeWorkflow(testWorkflowWid)
    purgeWorkflow(foreignWid)

    // Datasets / computing units / extra users may be seeded by individual cases. A dataset
    // and a unit go with their resource rows.
    getDSLContext
      .deleteFrom(RESOURCE)
      .where(RESOURCE.KIND.eq(ResourceKindEnum.DATASET))
      .execute()

    getDSLContext
      .deleteFrom(RESOURCE)
      .where(
        RESOURCE.KIND
          .eq(ResourceKindEnum.COMPUTING_UNIT)
          .and(RESOURCE.OWNER_UID.eq(testUserId))
      )
      .execute()

    getDSLContext
      .deleteFrom(USER)
      .where(USER.UID.in(Integer.valueOf(testUserId), Integer.valueOf(workflowOwnerUid)))
      .execute()
  }

  override protected def afterAll(): Unit =
    try madeNamespaces.asScala.foreach(eid => Try(TestUtils.dropExecutionNamespace(eid)))
    finally closeConnectionPool()

  // ─── helpers ──────────────────────────────────────────────────────────────

  /** A local unit of the test user's. @return its cuid */
  private def insertComputingUnit(): Integer =
    ResourceFixtures.computingUnit(
      getDSLContext,
      testUser.getUid,
      "test-unit-" + UUID.randomUUID().toString.substring(0, 8),
      uri = "local://test",
      resourceJson = "{}",
      creationTime = new Timestamp(System.currentTimeMillis())
    )

  /**
    * An execution of the test workflow, open unless `endedOffsetMillis` says how long ago it
    * was closed, as `outcome` for `outcomeReason`.
    */
  private def insertExecution(
      name: String = s"Execution-${UUID.randomUUID().toString.substring(0, 8)}",
      logLocation: String = "",
      startOffsetMillis: Long = 0L,
      endedOffsetMillis: Option[Long] = None,
      outcome: Short = WorkflowExecutionStatus.Completed,
      outcomeReason: String = null,
      cuid: Integer = null,
      whid: Integer = null,
      uid: Integer = testUser.getUid
  ): WorkflowExecutions = {
    val execution = new WorkflowExecutions
    execution.setVid(testVersion.getVid)
    execution.setUid(uid)
    execution.setLogLocation(logLocation)
    val now = System.currentTimeMillis()
    execution.setStartingTime(new Timestamp(now - startOffsetMillis))
    endedOffsetMillis.foreach { off =>
      execution.setOutcome(outcome)
      execution.setOutcomeReason(outcomeReason)
      execution.setEndedAt(new Timestamp(now - off))
    }
    execution.setBookmarked(false)
    execution.setName(name)
    execution.setCuid(cuid)
    execution.setWhid(whid)
    workflowExecutionsDao.insert(execution)
    withNamespace(execution)
    // As stored: a time written through the DAO keeps whole seconds.
    workflowExecutionsDao.fetchOneByEid(execution.getEid)
  }

  /**
    * The namespace of every execution the suite inserted, as the Dashboard service makes it at
    * the create: the tables a case gives the execution are in it. Each is dropped after the
    * suite, with what is left in it.
    */
  private val madeNamespaces = new ConcurrentLinkedQueue[Long]()

  private def withNamespace(execution: WorkflowExecutions): Unit = {
    TestUtils.makeExecutionNamespace(execution.getEid.longValue())
    madeNamespaces.add(execution.getEid.longValue())
  }

  // An execution that is real, readable by testUser's session, and belongs to a
  // *different* workflow than `testWorkflowWid` — the shape an endpoint that
  // forgets to join execution -> version -> workflow would happily serve.
  private def insertForeignExecution(logLocation: String = ""): WorkflowExecutions = {
    ResourceFixtures.workflow(
      getDSLContext,
      workflowOwnerUid,
      name = "foreign_workflow_" + UUID.randomUUID().toString.substring(0, 8),
      description = "",
      wid = foreignWid
    )
    val version = ResourceFixtures.workflowVersion(
      getDSLContext,
      foreignWid,
      "{}",
      new Timestamp(System.currentTimeMillis())
    )

    val execution = new WorkflowExecutions
    execution.setVid(version.getVid)
    execution.setUid(testUser.getUid)
    execution.setLogLocation(logLocation)
    execution.setStartingTime(new Timestamp(System.currentTimeMillis()))
    execution.setBookmarked(false)
    execution.setName("foreign-execution")
    workflowExecutionsDao.insert(execution)
    withNamespace(execution)
    execution
  }

  // `SequentialRecordWriter`/`Reader` hard-code `AmberRuntime.serde`, so the one case
  // that round-trips real replay records needs AmberRuntime initialized. Same
  // reflection-injection pattern as ReplayLogGeneratorSpec / ClientEventSpec, with two
  // narrowings, because amber runs every suite in one JVM: it is scoped to the single
  // case rather than beforeAll (the other DB-only cases pay nothing), and an
  // AmberRuntime another suite already initialized is reused as-is rather than swapped
  // out underneath it. Reading `AmberRuntime.serde` instead would lazily build an
  // ActorSystem nothing ever shuts down.
  private def withAmberSerde[T](body: => T): T = {
    def field(name: String) = {
      val f = AmberRuntime.getClass.getDeclaredField(name)
      f.setAccessible(true)
      f
    }
    val systemField = field("_actorSystem")
    val serdeField = field("_serde")
    val previousSystem = systemField.get(AmberRuntime)
    val previousSerde = serdeField.get(AmberRuntime)
    if (previousSerde != null) {
      body
    } else {
      val system = ActorSystem("WorkflowExecutionsResourceSpec-replay", AmberRuntime.pekkoConfig)
      systemField.set(AmberRuntime, system)
      serdeField.set(AmberRuntime, SerializationExtension(system))
      try body
      finally {
        serdeField.set(AmberRuntime, previousSerde)
        systemField.set(AmberRuntime, previousSystem)
        TestKit.shutdownActorSystem(system)
      }
    }
  }

  // Best-effort: on Windows a handle the reader failed to release would block the
  // delete, and leaving a temp file behind must not fail an otherwise green case.
  private def deleteRecursively(file: File): Unit = {
    if (file.isDirectory) Option(file.listFiles()).foreach(_.foreach(deleteRecursively))
    file.delete()
    ()
  }

  // ─── existing tests (preserved) ───────────────────────────────────────────

  "WorkflowExecutionsResource.getWorkflowExecutions" should "return executions with EIDs in descending order" in {
    val numExecutions = 10
    val executionIds = ArrayBuffer.empty[Integer]

    for (i <- 1 to numExecutions) {
      val execution = insertExecution(
        name = s"Execution ${i}",
        startOffsetMillis = TimeUnit.DAYS.toMillis(numExecutions - i)
      )
      executionIds.append(execution.getEid)
    }

    val result = WorkflowExecutionsResource.getWorkflowExecutions(
      testWorkflowWid,
      getDSLContext,
      testUserId,
      statuses = statuses
    )

    assert(result.nonEmpty, "Result should not be empty")
    assert(
      result.size == numExecutions,
      s"Expected $numExecutions executions, but got ${result.size}"
    )

    for (i <- 0 until result.size - 1) {
      assert(
        result(i).eId > result(i + 1).eId,
        s"Executions are not in descending order: ${result(i).eId} should be > ${result(i + 1).eId}"
      )
    }

    val returnedIds = result.map(_.eId).toSet
    assert(
      executionIds.toSet.subsetOf(returnedIds),
      "All inserted execution IDs should be returned"
    )
  }

  // ─── removeAllExecutionFiles ──────────────────────────────────────────────

  /** The executions whose large binaries a delete would have deleted: none is, in this suite. */
  private val binariesDeletedFor = new ConcurrentLinkedQueue[Long]()

  /**
    * What a delete drops of the executions' namespaces, in the catalog the build's tests use,
    * with what it ends of their tokens kept, as on a REST catalog.
    */
  private val catalogAccess = new RecordingCatalogAccess()

  /** An expiry whose lake calls are the stores', and which deletes no large binary. */
  private val expiry = new ExecutionExpiry(
    warehousesEnabled = false,
    deleteBinaries = eid => binariesDeletedFor.add(eid),
    access = catalogAccess
  )

  private def hasNamespace(execution: WorkflowExecutions): Boolean =
    IcebergCatalogInstance
      .getInstance()
      .asInstanceOf[SupportsNamespaces]
      .namespaceExists(Namespace.of(ExecutionNamespace.of(execution.getEid.longValue())))

  /** Whether what the token of `execution` can do was ended. */
  private def revoked(execution: WorkflowExecutions): Boolean =
    catalogAccess.management.deleted
      .contains(ExecutionCatalogAccess.userOf(execution.getEid.longValue()))

  /** An execution that is closed, as one that a delete takes is. */
  private def closedExecution(whid: Integer = null): WorkflowExecutions =
    insertExecution(endedOffsetMillis = Some(0L), whid = whid)

  /** Makes the log table of `execution`, in `warehouse`, and returns its URI. */
  private def storeLogOf(execution: WorkflowExecutions, warehouse: Option[String] = None): URI = {
    val uri = ExecutionLogStore.logUri(
      WorkflowIdentity(testWorkflowWid.toLong),
      ExecutionIdentity(execution.getEid.longValue()),
      warehouse
    )
    ExecutionLogStore.create(uri, System.currentTimeMillis(), 30000L)
    uri
  }

  /**
    * Gives `execution` a table of each kind a run leaves: its log, its statistics, its console,
    * and the result and the state of a port. Returns them.
    */
  private def storeTablesOf(execution: WorkflowExecutions): Seq[URI] = {
    val (wid, eid) =
      (WorkflowIdentity(testWorkflowWid.toLong), ExecutionIdentity(execution.getEid.longValue()))
    val port = VFSURIFactory.createPortBaseURI(
      wid,
      eid,
      GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity("scan"), "main"), PortIdentity())
    )
    val log = storeLogOf(execution)
    val statistics = RuntimeStatisticsStore.statisticsUri(wid, eid, None)
    RuntimeStatisticsStore.create(statistics)
    val console = ConsoleMessageStore.consoleUri(wid, eid, None)
    ConsoleMessageStore.create(console)
    val ofPort = Seq(VFSURIFactory.resultURI(port), VFSURIFactory.stateURI(port))
    ofPort.foreach(DocumentFactory.createDocument(_, Schema().add("line", AttributeType.STRING)))
    Seq(log, statistics, console) ++ ofPort
  }

  private def hasTable(uri: URI): Boolean = ExecutionTables.exists(uri)

  private def hasRow(execution: WorkflowExecutions): Boolean =
    workflowExecutionsDao.fetchOneByEid(execution.getEid) != null

  "removeAllExecutionFiles" should "delete the listed executions from WORKFLOW_EXECUTIONS" in {
    val a = closedExecution()
    val b = closedExecution()
    // Distractor that should survive.
    val survivor = closedExecution()

    WorkflowExecutionsResource.removeAllExecutionFiles(Array(a.getEid, b.getEid, a.getEid), expiry)

    assert(!hasRow(a))
    assert(!hasRow(b))
    assert(hasRow(survivor))
  }

  it should "drop every table of the executions it removes, with their large binaries, and no other's" in {
    val removed = closedExecution()
    val alsoRemoved = closedExecution()
    val kept = closedExecution()
    val removedTables = storeTablesOf(removed) ++ storeTablesOf(alsoRemoved)
    val keptTables = storeTablesOf(kept)
    binariesDeletedFor.clear()
    try {
      WorkflowExecutionsResource.removeAllExecutionFiles(
        Array(removed.getEid, alsoRemoved.getEid),
        expiry
      )

      removedTables.foreach(uri => assert(!hasTable(uri), uri))
      keptTables.foreach(uri => assert(hasTable(uri), uri))
      // Their namespaces go with them, and so does what their tokens could do.
      Seq(removed, alsoRemoved).foreach { execution =>
        assert(!hasNamespace(execution) && revoked(execution), execution.getEid)
      }
      assert(hasNamespace(kept) && !revoked(kept))
      assert(
        binariesDeletedFor.asScala.toSeq ==
          Seq(removed.getEid.longValue(), alsoRemoved.getEid.longValue())
      )
    } finally expiry.dropAll(kept.getEid.longValue())
  }

  it should "refuse to delete an execution that is still open, with 409, and delete nothing" in {
    val closed = closedExecution()
    val open = insertExecution()
    val tables = storeTablesOf(closed) ++ storeTablesOf(open)
    binariesDeletedFor.clear()
    try {
      val refused = intercept[WebApplicationException] {
        WorkflowExecutionsResource.removeAllExecutionFiles(
          Array(closed.getEid, open.getEid),
          expiry
        )
      }

      assert(refused.getResponse.getStatus == 409)
      assert(refused.getMessage == s"execution ${open.getEid} is still open; kill it first")
      tables.foreach(uri => assert(hasTable(uri), uri))
      assert(!revoked(closed) && !revoked(open))
      assert(hasRow(closed))
      assert(hasRow(open))
      assert(binariesDeletedFor.isEmpty)
    } finally Seq(closed, open).foreach(execution => expiry.dropAll(execution.getEid.longValue()))
  }

  it should "keep the row of an execution whose tables could not be dropped, to find them by" in {
    val lakeDown = new IllegalStateException("the lake is out of reach")
    val failing = new ExecutionExpiry(
      warehousesEnabled = false,
      deleteBinaries = _ => throw lakeDown,
      access = catalogAccess
    )
    val first = closedExecution()
    val second = closedExecution()

    val failure = intercept[IllegalStateException] {
      WorkflowExecutionsResource.removeAllExecutionFiles(
        Array(first.getEid, second.getEid),
        failing
      )
    }

    assert(failure eq lakeDown)
    assert(hasRow(first))
    assert(hasRow(second))
  }

  it should "pass over an id that names no execution" in {
    val execution = closedExecution()

    WorkflowExecutionsResource.removeAllExecutionFiles(Array(execution.getEid, 987654321), expiry)

    assert(!hasRow(execution))
  }

  it should "leave the tables of an execution in a per-user warehouse alone while those are disabled" in {
    val warehouse = getDSLContext.newRecord(USER_WAREHOUSE)
    warehouse.setUid(testUser.getUid)
    warehouse.setName("log-drop-warehouse")
    warehouse.setLakekeeperWarehouseName(s"user-${testUser.getUid}-log-drop-warehouse")
    warehouse.setLakekeeperWarehouseId(UUID.randomUUID())
    warehouse.setFlavor(UserWarehouseFlavorEnum.local)
    warehouse.store()
    val execution = closedExecution(whid = warehouse.getWhid)
    // Under any catalog but the REST one, a warehouse's URI names the same table as the default's.
    val logUri = storeLogOf(execution, Some(warehouse.getLakekeeperWarehouseName))
    try {
      WorkflowExecutionsResource.removeAllExecutionFiles(Array(execution.getEid), expiry)

      assert(!hasRow(execution))
      assert(hasTable(logUri))
    } finally ExecutionLogStore.drop(logUri)
  }

  private def grantAccess(uid: Integer, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, testWorkflowWid, uid, privilege)

  "validateUserCanAccessExecutions" should "authorize by the execution's workflow" in {
    grantAccess(testUserId, PrivilegeEnum.WRITE)
    val execution = insertExecution()
    val eid = execution.getEid
    val otherUserUid = testUserId + 100000

    WorkflowExecutionsResource.validateUserCanAccessExecutions(
      testUserId,
      Seq(eid),
      requireWrite = true
    )

    intercept[ForbiddenException] {
      WorkflowExecutionsResource.validateUserCanAccessExecutions(
        otherUserUid,
        Seq(eid),
        requireWrite = true
      )
    }

    assert(
      !WorkflowExecutionsResource.userCanAccessExecution(
        testUserId,
        eid + 999999,
        requireWrite = false
      )
    )
  }

  it should "handle read" in {
    val readUid = testUserId + 1
    val readUser = new User
    readUser.setUid(readUid)
    readUser.setName("read_only_user")
    readUser.setEmail("readonly-" + UUID.randomUUID().toString.substring(0, 8) + "@example.com")
    userDao.insert(readUser)
    grantAccess(readUid, PrivilegeEnum.READ)
    val execution = insertExecution()
    val eid = execution.getEid

    try {
      assert(WorkflowExecutionsResource.userCanAccessExecution(readUid, eid, requireWrite = false))
      assert(!WorkflowExecutionsResource.userCanAccessExecution(readUid, eid, requireWrite = true))
    } finally {
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.UID.eq(readUid))
        .execute()
      getDSLContext.deleteFrom(USER).where(USER.UID.eq(readUid)).execute()
    }
  }

  // ─── new: getNonDownloadableOperatorMap (private — via PrivateMethodTester) ─

  /**
    * A workflow's content as the app saves it: its operations, each scan reading a file of the
    * version it names, and each other operation the results the reads say.
    *
    * @param scans the scans, each by its id, with the version it reads, by its ids
    * @param reads the results read, each as the operation that reads it and the one that makes it
    */
  private def readingContent(
      scans: Seq[(String, (Int, Int))],
      reads: Seq[(String, String)] = Nil
  ): String = {
    val place = """{"x":0,"y":0}"""
    val versions = scans.map(_._2).distinct.map {
      case (rid, vno) => s"""{"id":"version-$rid-$vno","rid":$rid,"vno":$vno,"position":$place}"""
    }
    val ids = (scans.map(_._1) ++ reads.map(_._1)).distinct
    val operations = ids.map { id =>
      s"""{"id":"$id","operatorType":"CSVFileScan","operatorVersion":"1","settings":{},""" +
        s""""inputPorts":[],"outputPorts":[{"portID":"output-0"}],"position":$place}"""
    }
    val results = ids.map { id =>
      s"""{"id":"$id:output-0","operation":"$id","port":"output-0","kept":false,""" +
        s""""position":$place}"""
    }
    val edges = scans.map {
      case (id, (rid, vno)) =>
        s"""{"id":"read-version-$id","resource":"version-$rid-$vno","operation":"$id",""" +
          """"port":"setting:fileName","file":"data.csv"}"""
    } ++ reads.map {
      case (id, from) =>
        s"""{"id":"read-$from-$id","resource":"$from:output-0","operation":"$id",""" +
          """"port":"input-0"}"""
    }
    s"""{"versions":[${versions.mkString(",")}],"externalResources":[],""" +
      s""""results":[${results.mkString(",")}],"operations":[${operations.mkString(",")}],""" +
      s""""reads":[${edges.mkString(",")}],"notes":[],""" +
      """"settings":{"dataTransferBatchSize":400}}"""
  }

  "getNonDownloadableOperatorMap" should "flag operations reading non-downloadable datasets they don't own, and those after them" in {
    // Owner of the non-downloadable dataset is a *different* user than testUser.
    val otherUser = new User
    val otherUid = testUserId + 1
    otherUser.setUid(otherUid)
    otherUser.setName("dataset-owner")
    otherUser.setEmail("owner@example.com")
    userDao.insert(otherUser)

    val locked = ResourceFixtures.dataset(
      getDSLContext,
      Integer.valueOf(otherUid),
      "LockedDS",
      isDownloadable = false
    )
    val open = ResourceFixtures.dataset(getDSLContext, Integer.valueOf(otherUid), "OpenDS")

    // Scan A reads the locked dataset and B reads A's result; scan C reads the open one.
    testWorkflow.setContent(
      readingContent(
        Seq("scanA" -> (locked.intValue, 1), "scanC" -> (open.intValue, 1)),
        Seq("downstreamB" -> "scanA")
      )
    )
    workflowDao.update(testWorkflow)

    val privateMethod =
      PrivateMethod[Map[String, Set[(String, String)]]](Symbol("getNonDownloadableOperatorMap"))
    val result = WorkflowExecutionsResource invokePrivate privateMethod(testWorkflowWid, testUser)

    // BFS propagates the restriction to the operation after it.
    assert(
      result == Map(
        "scanA" -> Set(("owner@example.com", "LockedDS")),
        "downstreamB" -> Set(("owner@example.com", "LockedDS"))
      )
    )
  }

  it should "return an empty map when the workflow content is unparseable" in {
    testWorkflow.setContent("not-json")
    workflowDao.update(testWorkflow)

    val privateMethod =
      PrivateMethod[Map[String, Set[(String, String)]]](Symbol("getNonDownloadableOperatorMap"))
    val result = WorkflowExecutionsResource invokePrivate privateMethod(testWorkflowWid, testUser)
    assert(result.isEmpty)
  }

  it should "return an empty map when the workflow has no operations reading datasets" in {
    testWorkflow.setContent(readingContent(Nil, Seq("x" -> "nothing")))
    workflowDao.update(testWorkflow)

    val privateMethod =
      PrivateMethod[Map[String, Set[(String, String)]]](Symbol("getNonDownloadableOperatorMap"))
    val result = WorkflowExecutionsResource invokePrivate privateMethod(testWorkflowWid, testUser)
    assert(result.isEmpty)
  }

  it should "skip restriction when the current user is the dataset owner" in {
    // The dataset is owned by testUser, so the scan of it is not restricted even though
    // is_downloadable=false.
    val mine = ResourceFixtures.dataset(
      getDSLContext,
      Integer.valueOf(testUserId),
      "MyDS",
      isDownloadable = false
    )

    testWorkflow.setContent(readingContent(Seq("scan" -> (mine.intValue, 1))))
    workflowDao.update(testWorkflow)

    val privateMethod =
      PrivateMethod[Map[String, Set[(String, String)]]](Symbol("getNonDownloadableOperatorMap"))
    val result = WorkflowExecutionsResource invokePrivate privateMethod(testWorkflowWid, testUser)
    assert(result.isEmpty)
  }

  it should "return an empty map when no workflow row matches the id" in {
    // The content lookup returns no record, which the method must treat as
    // "nothing to restrict" rather than dereferencing the missing record.
    val privateMethod =
      PrivateMethod[Map[String, Set[(String, String)]]](Symbol("getNonDownloadableOperatorMap"))
    val result =
      WorkflowExecutionsResource invokePrivate privateMethod(testWorkflowWid + 999999, testUser)
    assert(result.isEmpty)
  }

  // ─── new: endpoint auth-annotation audit (#6977) ──────────────────────────

  "WorkflowExecutionsResource endpoints" should "all declare @RolesAllowed and take an @Auth user" in {
    val httpAnnotations: Seq[Class[_ <: java.lang.annotation.Annotation]] =
      Seq(
        classOf[javax.ws.rs.GET],
        classOf[javax.ws.rs.PUT],
        classOf[javax.ws.rs.POST],
        classOf[javax.ws.rs.DELETE]
      )
    val handlers = classOf[WorkflowExecutionsResource].getDeclaredMethods.toSeq
      .filter(m => httpAnnotations.exists(a => m.getAnnotation(a) != null))
    assert(handlers.nonEmpty)

    // exportResultToLocal authenticates manually: it serves a browser form-submit
    // download, which cannot carry an Authorization header, so the JWT arrives as
    // a form field and is verified in-method via JwtParser.parseToken (including
    // the role check). Any other handler must use the declarative annotations.
    val manuallyAuthenticated = Set("exportResultToLocal")

    val offenders = handlers.filterNot(m => manuallyAuthenticated.contains(m.getName)).filter { m =>
      val hasRoles =
        m.getAnnotation(classOf[javax.annotation.security.RolesAllowed]) != null
      val hasAuthParam = m.getParameterAnnotations.exists(
        _.exists(_.annotationType() == classOf[io.dropwizard.auth.Auth])
      )
      !(hasRoles && hasAuthParam)
    }
    assert(
      offenders.isEmpty,
      s"endpoints missing @RolesAllowed/@Auth: ${offenders.map(_.getName).sorted.mkString(", ")}"
    )
  }

  // The whitelist above exempts exportResultToLocal from the declarative-auth check, so
  // its transport contract is pinned here instead. The browser posts a hidden form
  // (frontend download.service.ts) with enctype application/x-www-form-urlencoded and
  // inputs named exactly "request" and "token"; renaming either parameter or dropping
  // @Consumes still compiles and still passes every direct-call case in this file, while
  // in production the handler stops receiving a body at all.
  it should "read exportResultToLocal's payload from the form fields the frontend posts" in {
    val exportToLocal = classOf[WorkflowExecutionsResource].getDeclaredMethods.toSeq
      .find(_.getName == "exportResultToLocal")
      .getOrElse(fail("exportResultToLocal handler not found"))

    val consumes = exportToLocal.getAnnotation(classOf[javax.ws.rs.Consumes])
    assert(consumes != null, "exportResultToLocal must declare @Consumes")
    assert(
      consumes.value().toSeq == Seq(javax.ws.rs.core.MediaType.APPLICATION_FORM_URLENCODED)
    )

    val formParamNames = exportToLocal.getParameterAnnotations.toSeq.map(
      _.collectFirst { case formParam: javax.ws.rs.FormParam => formParam.value() }
    )
    assert(formParamNames == Seq(Some("request"), Some("token")))
  }

  // ─── access-controlled instance endpoints (jOOQ metadata only) ─────────────
  // The result/log-URI and replay paths (DocumentFactory / ReplayLogRecord) are
  // out of scope; these cover the DB-metadata portion of each endpoint.

  // What the lake holds of the open executions, for the lists: the label of each log, by the
  // log's URI. A log that is not here does not exist, and one in `unreadable` cannot be read.
  private val labels = new ConcurrentHashMap[URI, ExecutionLabel]()
  private val unreadable = ConcurrentHashMap.newKeySet[URI]()
  private val labelsRead = new ConcurrentLinkedQueue[URI]()
  private val statuses = new OpenExecutionStatuses(
    label = uri => {
      labelsRead.add(uri)
      if (unreadable.contains(uri)) throw new IllegalStateException("the lake is out of reach")
      Option(labels.get(uri))
    },
    warehousesEnabled = false
  )

  private val resource = new WorkflowExecutionsResource(statuses)

  private def session(user: User): SessionUser = new SessionUser(user)

  private def logUriOf(execution: WorkflowExecutions): URI =
    ExecutionLogStore.logUri(
      WorkflowIdentity(testWorkflowWid),
      ExecutionIdentity(execution.getEid.longValue()),
      None
    )

  /** Gives the log of `execution` a label: its newest state, and when it took it. */
  private def label(
      execution: WorkflowExecutions,
      state: Option[String],
      stateTimeMs: Long = 0L
  ): Unit =
    labels.put(
      logUriOf(execution),
      ExecutionLabel(
        state,
        stateSeq = state.size,
        stateTimeMs,
        reason = None,
        beatMs = stateTimeMs,
        beatEveryMs = 30000L
      )
    )

  private def entries(status: String = null, user: User = testUser) =
    resource.retrieveExecutionsOfWorkflow(testWorkflowWid, session(user), status)

  private def entryOf(execution: WorkflowExecutions, user: User = testUser) =
    entries(user = user)
      .find(_.eId == execution.getEid)
      .getOrElse(fail(s"execution ${execution.getEid} is not listed"))

  private def grantReadAccess(uid: Integer = testUserId): Unit =
    grantAccess(uid, PrivilegeEnum.READ)

  private def grantWriteAccess(uid: Integer = testUserId): Unit =
    grantAccess(uid, PrivilegeEnum.WRITE)

  private def userWithoutAccess(): User = {
    val u = new User
    u.setUid(testUserId + 5000)
    u.setName("no_access_user")
    u.setEmail("noaccess@example.com")
    u
  }

  "retrieveExecutionsOfWorkflow" should "return an empty list when the user lacks read access" in {
    val result =
      resource.retrieveExecutionsOfWorkflow(testWorkflowWid, session(userWithoutAccess()), null)
    assert(result.isEmpty)
  }

  it should "return the workflow's executions for an authorized user" in {
    grantReadAccess()
    insertExecution()
    insertExecution()
    val result = resource.retrieveExecutionsOfWorkflow(testWorkflowWid, session(testUser), null)
    assert(result.size == 2)
  }

  it should "name the user who created each execution, with their avatar" in {
    grantReadAccess()
    val entry = entryOf(insertExecution(name = "named", cuid = insertComputingUnit()))
    assert(entry.userName == testUser.getName)
    assert(entry.avatar == "avatar_url")
    assert(entry.name == "named")
    assert(entry.vId == testVersion.getVid)
    assert(entry.cuId != null)
    assert(!entry.bookmarked)
  }

  it should "answer a closed execution's status, reason and end from its closing record, without reading the lake" in {
    grantReadAccess()
    val before = labelsRead.size
    val closed = Seq[(Short, String)](
      WorkflowExecutionStatus.Completed -> null,
      WorkflowExecutionStatus.Failed -> "unit lost",
      WorkflowExecutionStatus.Killed -> "killed by the user"
    ).map {
      case (outcome, reason) =>
        val execution = insertExecution(
          startOffsetMillis = 90000L,
          endedOffsetMillis = Some(30000L),
          outcome = outcome,
          outcomeReason = reason
        )
        // Its log, if anything read it, would say otherwise.
        label(execution, Some("PAUSED"), System.currentTimeMillis())
        (execution, outcome, reason)
    }

    closed.foreach {
      case (execution, outcome, reason) =>
        val entry = entryOf(execution)
        assert(entry.status == outcome.toByte)
        assert(entry.reason == reason)
        assert(entry.completionTime == execution.getEndedAt)
        assert(entry.startingTime == execution.getStartingTime)
    }
    assert(labelsRead.size == before)
  }

  it should "answer an open execution's status from the label of its log" in {
    grantReadAccess()
    val stateTime = System.currentTimeMillis() + 5000L
    def open() = insertExecution()
    val expected = Seq(
      "READY" -> WorkflowExecutionStatus.Initializing,
      "RUNNING" -> WorkflowExecutionStatus.Running,
      "PAUSED" -> WorkflowExecutionStatus.Paused,
      // Over, and not closed yet: the closing job records the ending on its next tick.
      "COMPLETED" -> WorkflowExecutionStatus.Completed,
      "FAILED" -> WorkflowExecutionStatus.Failed,
      "KILLED" -> WorkflowExecutionStatus.Killed
    ).map {
      case (state, status) =>
        val execution = open()
        label(execution, Some(state), stateTime)
        execution -> status
    }

    expected.foreach {
      case (execution, status) =>
        val entry = entryOf(execution)
        assert(entry.status == status.toByte)
        assert(entry.completionTime == new Timestamp(stateTime))
        // The reason is the closing record's, which an open execution does not have.
        assert(entry.reason == null)
    }
  }

  it should "answer an open execution that no unit has started as created, as of its creation" in {
    grantReadAccess()
    val noLog = insertExecution()
    // A unit made the log and has not written a state to it.
    val noState = insertExecution()
    label(noState, None, System.currentTimeMillis() + 5000L)

    Seq(noLog, noState).foreach { execution =>
      val entry = entryOf(execution)
      assert(entry.status == WorkflowExecutionStatus.Created.toByte)
      assert(entry.completionTime == execution.getStartingTime)
    }
  }

  // A state's time is from its unit's clock, and the history subtracts the start from it.
  it should "never answer a completion time before the execution was created" in {
    grantReadAccess()
    val execution = insertExecution()
    label(execution, Some("RUNNING"), execution.getStartingTime.getTime - 60000L)

    assert(entryOf(execution).completionTime == execution.getStartingTime)
  }

  it should "answer -1 for an open execution whose log cannot be read, and list the others as they are" in {
    grantReadAccess()
    val unread = insertExecution()
    unreadable.add(logUriOf(unread))
    val running = insertExecution()
    label(running, Some("RUNNING"), System.currentTimeMillis())
    val closed = insertExecution(endedOffsetMillis = Some(0L))

    try {
      val entry = entryOf(unread)
      assert(entry.status == WorkflowExecutionStatus.Unknown.toByte)
      assert(entry.completionTime == unread.getStartingTime)
      assert(entryOf(running).status == WorkflowExecutionStatus.Running.toByte)
      assert(entryOf(closed).status == WorkflowExecutionStatus.Completed.toByte)
    } finally unreadable.remove(logUriOf(unread))
  }

  it should "answer -1, without reading it, for an open execution in a warehouse the deployment cannot reach" in {
    grantReadAccess()
    val warehouse = getDSLContext.newRecord(USER_WAREHOUSE)
    warehouse.setUid(testUser.getUid)
    warehouse.setName("history-warehouse")
    warehouse.setLakekeeperWarehouseName(s"user-${testUser.getUid}-history-warehouse")
    warehouse.setLakekeeperWarehouseId(UUID.randomUUID())
    warehouse.setFlavor(UserWarehouseFlavorEnum.local)
    warehouse.store()
    val execution = insertExecution(whid = warehouse.getWhid)
    val before = labelsRead.size

    assert(entryOf(execution).status == WorkflowExecutionStatus.Unknown.toByte)
    assert(labelsRead.size == before)
  }

  it should "answer -1 for an open execution whose log takes longer to read than a list waits" in {
    grantReadAccess()
    val execution = insertExecution()
    val slow = new WorkflowExecutionsResource(
      new OpenExecutionStatuses(
        label = _ => {
          Thread.sleep(30000L)
          None
        },
        warehousesEnabled = false,
        readLimit = 200.millis
      )
    )

    val started = System.nanoTime()
    val entry = slow
      .retrieveExecutionsOfWorkflow(testWorkflowWid, session(testUser), null)
      .find(_.eId == execution.getEid)
      .get
    assert(entry.status == WorkflowExecutionStatus.Unknown.toByte)
    assert(entry.completionTime == execution.getStartingTime)
    assert((System.nanoTime() - started) / 1000000L < 10000L)
  }

  it should "read the logs of more open executions than it reads at once" in {
    grantReadAccess()
    val open = (1 to 2 * OpenExecutionStatuses.Concurrency + 3).map { _ =>
      val execution = insertExecution()
      label(execution, Some("RUNNING"), System.currentTimeMillis())
      execution
    }

    val listed = entries()
    assert(listed.map(_.eId) == open.map(_.getEid).reverse)
    assert(listed.forall(_.status == WorkflowExecutionStatus.Running.toByte))
  }

  it should "read an open execution's status from its log in the lake" in {
    grantReadAccess()
    val execution = insertExecution()
    val uri = logUriOf(execution)
    val startedAt = execution.getStartingTime.getTime
    ExecutionLogStore.create(uri, startedAt + 1000L, 30000L)
    try {
      ExecutionLogStore.append(
        uri,
        Seq(
          ExecutionLogEntry.state(1L, startedAt + 2000L, "READY"),
          ExecutionLogEntry.state(2L, startedAt + 3000L, "RUNNING")
        ),
        startedAt + 3000L
      )

      val entry = new WorkflowExecutionsResource()
        .retrieveExecutionsOfWorkflow(testWorkflowWid, session(testUser), null)
        .head
      assert(entry.eId == execution.getEid)
      assert(entry.status == WorkflowExecutionStatus.Running.toByte)
      assert(entry.completionTime == new Timestamp(startedAt + 3000L))
    } finally ExecutionLogStore.drop(uri)
  }

  // A reason can quote an error, which can quote what the run read.
  it should "answer the reason only to a user who may read what the execution recorded" in {
    val other = userWithoutAccess()
    userDao.insert(other)
    try {
      val mine = insertExecution(endedOffsetMillis = Some(0L), outcomeReason = "mine failed")
      val theirs = insertExecution(
        endedOffsetMillis = Some(0L),
        outcomeReason = "theirs failed",
        uid = other.getUid
      )
      // The workflow is public: both users may list its executions, and neither was granted it.
      getDSLContext
        .update(RESOURCE)
        .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.TRUE)
        .where(RESOURCE.RID.eq(Integer.valueOf(testWorkflowWid)))
        .execute()

      assert(entryOf(mine).reason == "mine failed")
      assert(entryOf(theirs).reason == null)
      assert(entryOf(theirs, other).reason == "theirs failed")
      assert(entryOf(mine, other).reason == null)

      // Granted the workflow, a user reads the reason of every execution of it.
      grantReadAccess()
      assert(entryOf(theirs).reason == "theirs failed")
      assert(entryOf(mine, other).reason == null)
    } finally {
      getDSLContext
        .deleteFrom(WORKFLOW_EXECUTIONS)
        .where(WORKFLOW_EXECUTIONS.UID.eq(other.getUid))
        .execute()
      userDao.deleteById(other.getUid)
    }
  }

  // Time Travel lists the executions that have a replay log location, and a replay log is
  // replayed only by the user who made it.
  it should "answer where a replay log is only to the user who created the execution" in {
    grantReadAccess()
    val other = userWithoutAccess()
    userDao.insert(other)
    try {
      val mine = insertExecution(logLocation = "file:///tmp/replay/mine")
      val theirs = insertExecution(logLocation = "file:///tmp/replay/theirs", uid = other.getUid)

      assert(entryOf(mine).logLocation == "file:///tmp/replay/mine")
      assert(entryOf(theirs).logLocation == null)
    } finally {
      getDSLContext
        .deleteFrom(WORKFLOW_EXECUTIONS)
        .where(WORKFLOW_EXECUTIONS.UID.eq(other.getUid))
        .execute()
      userDao.deleteById(other.getUid)
    }
  }

  /**
    * One execution in each status a list can answer: closed as each ending, open in each state
    * a log records, open with an ending in its log that is not recorded yet, created, and
    * unreadable. By the status each is answered with.
    */
  private def oneOfEachStatus(): Map[String, WorkflowExecutions] = {
    val closed = Seq[(String, Short)](
      "completed" -> WorkflowExecutionStatus.Completed,
      "failed" -> WorkflowExecutionStatus.Failed,
      "killed" -> WorkflowExecutionStatus.Killed
    ).map {
      case (name, outcome) =>
        name -> insertExecution(endedOffsetMillis = Some(0L), outcome = outcome)
    }
    val open = Seq(
      "initializing" -> Some("READY"),
      "running" -> Some("RUNNING"),
      "paused" -> Some("PAUSED"),
      "completed, not closed" -> Some("COMPLETED"),
      "created" -> None
    ).map {
      case (name, state) =>
        val execution = insertExecution()
        state.foreach(_ => label(execution, state, System.currentTimeMillis()))
        name -> execution
    }
    val unread = insertExecution()
    unreadable.add(logUriOf(unread))
    (closed ++ open :+ ("unknown" -> unread)).toMap
  }

  it should "narrow the list to each status asked for" in {
    grantReadAccess()
    val executions = oneOfEachStatus()
    def listed(status: String) = entries(status).map(_.eId).toSet
    def eids(names: String*) = names.map(executions(_).getEid).toSet

    try {
      assert(listed("completed") == eids("completed"))
      assert(listed("failed") == eids("failed"))
      assert(listed("killed") == eids("killed"))
      assert(listed("initializing") == eids("initializing"))
      assert(listed("ready") == eids("initializing"))
      assert(listed("running") == eids("running"))
      assert(listed("paused") == eids("paused"))
      // The states with no code of their own are asked for as what cannot be read.
      assert(listed("unknown") == eids("unknown"))
      assert(listed("failed,killed") == eids("failed", "killed"))
      // An ending that is in the log and not yet in the row is answered as that ending, so it
      // is among the ended ones when the logs are read anyway.
      assert(
        listed("completed,paused") == eids("completed", "paused", "completed, not closed")
      )
      assert(entries().size == executions.size)
    } finally unreadable.clear()
  }

  it should "read no log for a filter that asks for endings only" in {
    grantReadAccess()
    oneOfEachStatus()
    val before = labelsRead.size

    try {
      entries("completed,failed,killed")
      assert(labelsRead.size == before)
    } finally unreadable.clear()
  }

  // The editor asks for these two states to decide whether to lock a workflow that is opened.
  it should "leave a created execution, and one that is over, out of the running and initializing ones" in {
    grantReadAccess()
    val executions = oneOfEachStatus()

    try {
      val inProgress = entries("running,initializing")
      assert(
        inProgress.map(_.eId).toSet ==
          Set(executions("initializing").getEid, executions("running").getEid)
      )
      // They are still part of the workflow's history.
      assert(entries().size == executions.size)
    } finally unreadable.clear()
  }

  it should "reject an invalid status filter with a BadRequestException" in {
    grantReadAccess()
    assertThrows[BadRequestException](
      resource.retrieveExecutionsOfWorkflow(
        testWorkflowWid,
        session(testUser),
        "definitely-not-a-status"
      )
    )
  }

  "retrieveLatestExecutionEntry" should "throw ForbiddenException when the workflow has no executions" in {
    grantReadAccess()
    assertThrows[ForbiddenException](
      resource.retrieveLatestExecutionEntry(testWorkflowWid, session(testUser))
    )
  }

  it should "return the most recently created execution entry" in {
    grantReadAccess()
    insertExecution(name = "first")
    val latest = insertExecution(name = "second")
    val entry = resource.retrieveLatestExecutionEntry(testWorkflowWid, session(testUser))
    // same VID, so the highest EID is the latest
    assert(entry.eId == latest.getEid)
    assert(entry.name == "second")
  }

  it should "answer the latest execution's status as the history does" in {
    grantReadAccess()
    def latest() = resource.retrieveLatestExecutionEntry(testWorkflowWid, session(testUser))

    val closed = insertExecution(
      startOffsetMillis = 60000L,
      endedOffsetMillis = Some(30000L),
      outcome = WorkflowExecutionStatus.Failed,
      outcomeReason = "unit lost"
    )
    assert(latest().eId == closed.getEid)
    assert(latest().status == WorkflowExecutionStatus.Failed.toByte)
    assert(latest().reason == "unit lost")
    assert(latest().completionTime == closed.getEndedAt)

    // Created, and then run by a unit.
    val open = insertExecution()
    assert(latest().eId == open.getEid)
    assert(latest().status == WorkflowExecutionStatus.Created.toByte)
    assert(latest().completionTime == open.getStartingTime)
    val pausedAt = open.getStartingTime.getTime + 4000L
    label(open, Some("PAUSED"), pausedAt)
    assert(latest().status == WorkflowExecutionStatus.Paused.toByte)
    assert(latest().completionTime == new Timestamp(pausedAt))

    unreadable.add(logUriOf(open))
    try assert(latest().status == WorkflowExecutionStatus.Unknown.toByte)
    finally unreadable.clear()
  }

  it should "expose the execution's warehouse (whId) for last-used preselection" in {
    grantReadAccess()
    val warehouse = getDSLContext.newRecord(USER_WAREHOUSE)
    warehouse.setUid(testUser.getUid)
    warehouse.setName("latest-entry-warehouse")
    warehouse.setLakekeeperWarehouseName(s"user-${testUser.getUid}-latest-entry-warehouse")
    warehouse.setLakekeeperWarehouseId(UUID.randomUUID())
    warehouse.setFlavor(UserWarehouseFlavorEnum.local)
    warehouse.store()

    insertExecution(name = "warehouse-run", whid = warehouse.getWhid)
    val entry = resource.retrieveLatestExecutionEntry(testWorkflowWid, session(testUser))
    assert(entry.whId == warehouse.getWhid)

    insertExecution(name = "default-run")
    val defaultEntry = resource.retrieveLatestExecutionEntry(testWorkflowWid, session(testUser))
    assert(defaultEntry.whId == null)
  }

  // The execution this case points at DOES have a replay log, and that log's scheme is
  // one the storage layer rejects. An empty list is therefore only reachable by
  // refusing before the lookup: drop the access check and the unauthorized caller
  // reaches SequentialRecordStorage and throws instead of returning nothing.
  "retrieveInteractionHistory" should "return an empty list when the user lacks read access" in {
    val exec = insertExecution(logLocation = "mock:///replay")
    val result =
      resource.retrieveInteractionHistory(
        testWorkflowWid,
        exec.getEid,
        session(userWithoutAccess())
      )
    assert(result.isEmpty)
  }

  it should "return an empty list when the requested execution does not exist" in {
    grantReadAccess()
    val result = resource.retrieveInteractionHistory(
      testWorkflowWid,
      Integer.valueOf(Int.MaxValue),
      session(testUser)
    )
    assert(result.isEmpty)
  }

  it should "return an empty list when the execution belongs to a different workflow" in {
    grantReadAccess()
    // Without the execution-to-workflow check, the endpoint tries to open this invalid
    // log URI. An empty result therefore proves it refused the foreign execution first.
    val foreign = insertForeignExecution(logLocation = "mock:///foreign-replay")
    val result =
      resource.retrieveInteractionHistory(testWorkflowWid, foreign.getEid, session(testUser))
    assert(result.isEmpty)
  }

  it should "return an empty list when the execution stored no replay log" in {
    // log_location is empty, so the replay-log storage must not be opened at all:
    // handing "" to SequentialRecordStorage would fail rather than yield nothing.
    grantReadAccess()
    val exec = insertExecution(logLocation = "")
    val result =
      resource.retrieveInteractionHistory(testWorkflowWid, exec.getEid, session(testUser))
    assert(result.isEmpty)
  }

  it should "return an empty list when log_location is NULL" in {
    // `log_location` is nullable with no default (sql/texera_ddl.sql), so jOOQ can hand
    // back null here. The null half of the guard is what keeps `null.nonEmpty` — an NPE
    // via augmentString — from reaching the caller; the empty-string case above cannot
    // observe it.
    grantReadAccess()
    val exec = insertExecution(logLocation = null)
    val result =
      resource.retrieveInteractionHistory(testWorkflowWid, exec.getEid, session(testUser))
    assert(result.isEmpty)
  }

  // The endpoint's only real product is the list of ECM ids read out of the replay log,
  // and nothing in the repo observed it — so a body that always answered `List()` was
  // indistinguishable from a working one. Write a real two-record log and read it back.
  it should "return the replay destinations recorded in the execution's log, in order" in {
    grantReadAccess()
    val root = Files.createTempDirectory("workflow-executions-resource-spec-replay-")
    try {
      val logUri = root.resolve("logs").toUri
      withAmberSerde {
        val storage = new VFSRecordStorage[ReplayLogRecord](logUri)
        // The endpoint reads the reserved "COORDINATOR" file out of the log folder.
        val writer = storage.getWriter("COORDINATOR")
        try {
          writer.writeRecord(ReplayDestination(EmbeddedControlMessageIdentity("ecm-1")))
          writer.writeRecord(ReplayDestination(EmbeddedControlMessageIdentity("ecm-2")))
          writer.flush()
        } finally {
          writer.close()
        }

        val exec = insertExecution(logLocation = logUri.toString)
        val result =
          resource.retrieveInteractionHistory(testWorkflowWid, exec.getEid, session(testUser))
        assert(result == List("ecm-1", "ecm-2"))
      }
    } finally {
      deleteRecursively(root.toFile)
    }
  }

  "setExecutionAreBookmarked" should "reject a user without access" in {
    val exec = insertExecution()
    assertThrows[ForbiddenException](
      resource.setExecutionAreBookmarked(
        ExecutionGroupBookmarkRequest(testWorkflowWid, Array(exec.getEid), isBookmarked = false),
        session(userWithoutAccess())
      )
    )
  }

  it should "refuse a read-only user with 403, since the frontend logs out on 401" in {
    grantReadAccess()
    val exec = insertExecution()
    assertThrows[ForbiddenException](
      resource.setExecutionAreBookmarked(
        ExecutionGroupBookmarkRequest(testWorkflowWid, Array(exec.getEid), isBookmarked = false),
        session(testUser)
      )
    )
    assert(workflowExecutionsDao.fetchOneByEid(exec.getEid).getBookmarked == false)
  }

  it should "bookmark executions that are currently un-bookmarked" in {
    grantWriteAccess()
    val exec = insertExecution() // bookmarked = false
    resource.setExecutionAreBookmarked(
      ExecutionGroupBookmarkRequest(testWorkflowWid, Array(exec.getEid), isBookmarked = false),
      session(testUser)
    )
    assert(workflowExecutionsDao.fetchOneByEid(exec.getEid).getBookmarked == true)
  }

  it should "un-bookmark executions that are currently bookmarked" in {
    grantWriteAccess()
    val exec = insertExecution()
    resource.setExecutionAreBookmarked(
      ExecutionGroupBookmarkRequest(testWorkflowWid, Array(exec.getEid), isBookmarked = true),
      session(testUser)
    )
    assert(workflowExecutionsDao.fetchOneByEid(exec.getEid).getBookmarked == false)
  }

  "updateWorkflowExecutionsName" should "rename the execution" in {
    grantWriteAccess()
    val exec = insertExecution(name = "old-name")
    resource.updateWorkflowExecutionsName(
      ExecutionRenameRequest(testWorkflowWid, exec.getEid, "new-name"),
      session(testUser)
    )
    assert(workflowExecutionsDao.fetchOneByEid(exec.getEid).getName == "new-name")
  }

  // Deleting is `removeAllExecutionFiles`, whose cases are above; the route is asked for an
  // execution it refuses, so that nothing is dropped through the service's own expiry.
  "groupDeleteExecutionsOfWorkflow" should "refuse an execution that is still open with 409, deleting none of those listed" in {
    grantWriteAccess()
    val closed = insertExecution(endedOffsetMillis = Some(0L))
    val open = insertExecution()

    val refused = intercept[WebApplicationException] {
      resource.groupDeleteExecutionsOfWorkflow(
        ExecutionGroupDeleteRequest(testWorkflowWid, Array(closed.getEid, open.getEid)),
        session(testUser)
      )
    }

    assert(refused.getResponse.getStatus == 409)
    assert(refused.getMessage == s"execution ${open.getEid} is still open; kill it first")
    assert(workflowExecutionsDao.fetchOneByEid(closed.getEid) != null)
    assert(workflowExecutionsDao.fetchOneByEid(open.getEid) != null)
  }

  // The statistics of an execution are where its ids and its warehouse say, in the lake: the
  // row names no location, and the route asks no computing unit.

  /** Where the statistics of `execution`, an execution of workflow `wid`, are. */
  private def statisticsUriOf(execution: WorkflowExecutions, wid: Int = testWorkflowWid): URI =
    RuntimeStatisticsStore.statisticsUri(
      WorkflowIdentity(wid.longValue()),
      ExecutionIdentity(execution.getEid.longValue()),
      None
    )

  /** An execution of the test workflow, and where its statistics are. */
  private def executionWithStatistics(): (WorkflowExecutions, URI) = {
    val exec = insertExecution()
    (exec, statisticsUriOf(exec))
  }

  private val scanSample =
    RuntimeStatisticsRow("scan", 1794873600123L, 0, 0, 10, 100, 5, 6, 7, 2, 3)

  "retrieveWorkflowRuntimeStatistics" should "reject a user with no read access on the workflow" in {
    // The stored row is load-bearing: without the access check the call answers it.
    val (exec, uri) = executionWithStatistics()
    RuntimeStatisticsStore.create(uri)
    try {
      RuntimeStatisticsStore.append(uri, Seq(scanSample))

      val refusal = intercept[WebApplicationException](
        resource.retrieveWorkflowRuntimeStatistics(
          testWorkflowWid,
          exec.getEid,
          session(userWithoutAccess())
        )
      )
      assert(refusal.getResponse.getStatus == Response.Status.UNAUTHORIZED.getStatusCode)
    } finally RuntimeStatisticsStore.drop(uri)
  }

  // The read path must refuse an execution of another workflow, or read access on any
  // workflow would expose every other workflow's operator ids, tuple counts and timings
  // by execution id alone.
  it should "refuse an execution that is another workflow's, as one there is not" in {
    grantReadAccess()
    val foreign = insertForeignExecution()
    // Its statistics are there to be read, wherever a lookup that forgot the workflow looks.
    val uris = Seq(statisticsUriOf(foreign, foreignWid), statisticsUriOf(foreign))
    uris.foreach(RuntimeStatisticsStore.create)
    try {
      uris.foreach(RuntimeStatisticsStore.append(_, Seq(scanSample)))

      Seq(foreign.getEid.intValue(), foreign.getEid + 100000).foreach { eid =>
        val refusal = intercept[NotFoundException](
          resource.retrieveWorkflowRuntimeStatistics(testWorkflowWid, eid, session(testUser))
        )
        assert(refusal.getMessage == s"Workflow $testWorkflowWid has no execution $eid.")
        assert(refusal.getResponse.getStatus == 404)
      }
    } finally uris.foreach(RuntimeStatisticsStore.drop)
  }

  // Per-user warehouses are off in this deployment (#6930): a read of statistics
  // that live in one must fail loudly and name the warehouse, because opening it
  // anyway resolves to the shared default and looks like data loss.
  it should "refuse to read statistics stored in a per-user warehouse while the feature is off" in {
    grantReadAccess()
    val warehouse = getDSLContext.newRecord(USER_WAREHOUSE)
    warehouse.setUid(testUser.getUid)
    warehouse.setName("statistics-warehouse")
    warehouse.setLakekeeperWarehouseName("byo")
    warehouse.setLakekeeperWarehouseId(UUID.randomUUID())
    warehouse.setFlavor(UserWarehouseFlavorEnum.local)
    warehouse.store()
    val exec = insertExecution(whid = warehouse.getWhid)

    val ex = intercept[WarehouseUnavailableException](
      resource.retrieveWorkflowRuntimeStatistics(testWorkflowWid, exec.getEid, session(testUser))
    )
    assert(
      ex.getMessage ==
        "this result is stored in warehouse 'byo'; " +
          "per-user warehouses are disabled in this deployment"
    )
  }

  it should "find the execution in one read of its row" in {
    grantReadAccess()
    val (exec, _) = executionWithStatistics()

    val statements = recorder.record {
      resource.retrieveWorkflowRuntimeStatistics(testWorkflowWid, exec.getEid, session(testUser))
    }

    assert(statements.forall(_.verb == "SELECT"))
    assert(statements.count(_.tables.contains("workflow_executions")) == 1)
  }

  it should "return the rows a run's record stored, oldest first, each with its time to the millisecond" in {
    grantReadAccess()
    val (exec, uri) = executionWithStatistics()
    // Two commits of a run: the scan's numbers moved between them, the filter's state alone.
    val firstCommitMs = 1794873600123L
    val stored = Seq(
      RuntimeStatisticsRow("scan", firstCommitMs, 0, 0, 10, 100, 5000, 600, 70, 2, 1),
      RuntimeStatisticsRow("filter", firstCommitMs, 10, 100, 4, 40, 3000, 200, 10, 1, 1),
      RuntimeStatisticsRow("scan", firstCommitMs + 30456, 0, 0, 25, 250, 9000, 800, 90, 2, 3),
      RuntimeStatisticsRow("filter", firstCommitMs + 30456, 10, 100, 4, 40, 3000, 200, 10, 1, 3)
    )
    RuntimeStatisticsStore.create(uri)
    try {
      RuntimeStatisticsStore.append(uri, stored.take(2))
      RuntimeStatisticsStore.append(uri, stored.drop(2))

      val rows =
        resource.retrieveWorkflowRuntimeStatistics(testWorkflowWid, exec.getEid, session(testUser))

      assert(
        rows == stored.map(row =>
          WorkflowExecutionsResource.WorkflowRuntimeStatistics(
            operatorId = row.operatorId,
            timestamp = new Timestamp(row.timeMs),
            inputTupleCount = row.inputTupleCnt,
            inputTupleSize = row.inputTupleSize,
            outputTupleCount = row.outputTupleCnt,
            outputTupleSize = row.outputTupleSize,
            dataProcessingTime = row.dataProcessingTime,
            controlProcessingTime = row.controlProcessingTime,
            idleTime = row.idleTime,
            numWorkers = row.numWorkers,
            status = row.status
          )
        )
      )
      // Epoch milliseconds, as the browser is sent them: not rounded to the second.
      assert(rows.map(_.timestamp.getTime).distinct == Seq(firstCommitMs, firstCommitMs + 30456))
    } finally RuntimeStatisticsStore.drop(uri)
  }

  it should "return no rows for an execution whose statistics were stored before a run's record stored them" in {
    // An execution made before the upgrade: its table is where the store reads, with its time
    // a timestamp in a column of another name. It has no chart, and the request does not fail.
    grantReadAccess()
    val (exec, uri) = executionWithStatistics()
    val earlierSchema = new Schema(
      new Attribute("operatorId", AttributeType.STRING),
      new Attribute("time", AttributeType.TIMESTAMP),
      new Attribute("inputTupleCnt", AttributeType.LONG),
      new Attribute("inputTupleSize", AttributeType.LONG),
      new Attribute("outputTupleCnt", AttributeType.LONG),
      new Attribute("outputTupleSize", AttributeType.LONG),
      new Attribute("dataProcessingTime", AttributeType.LONG),
      new Attribute("controlProcessingTime", AttributeType.LONG),
      new Attribute("idleTime", AttributeType.LONG),
      new Attribute("numWorkers", AttributeType.INTEGER),
      new Attribute("status", AttributeType.INTEGER)
    )
    val writer = DocumentFactory
      .createDocument(uri, earlierSchema)
      .writer("an-earlier-version")
      .asInstanceOf[BufferedItemWriter[Tuple]]
    try {
      writer.open()
      writer.putOne(
        new Tuple(
          earlierSchema,
          Array("scan", new Timestamp(1794873600000L), 0L, 0L, 10L, 100L, 5000L, 600L, 70L, 2, 3)
        )
      )
      writer.close()

      assert(
        resource
          .retrieveWorkflowRuntimeStatistics(testWorkflowWid, exec.getEid, session(testUser))
          .isEmpty
      )
    } finally RuntimeStatisticsStore.drop(uri)
  }

  it should "return no rows for an execution whose statistics table is not there" in {
    // A run that has not made its tables yet, or whose tables were dropped.
    grantReadAccess()
    val (exec, uri) = executionWithStatistics()
    RuntimeStatisticsStore.drop(uri)

    assert(
      resource
        .retrieveWorkflowRuntimeStatistics(testWorkflowWid, exec.getEid, session(testUser))
        .isEmpty
    )
  }

  // ─── retrieveExecutionEnvironments ────────────────────────────────────────

  /** What `execution` recorded its operator `operatorId` ran in, of no environment the catalog has. */
  private def recordEnvironment(
      execution: WorkflowExecutions,
      operatorId: String,
      name: String,
      version: Int
  ): Unit =
    getDSLContext
      .insertInto(EXECUTION_ENVIRONMENT)
      .set(EXECUTION_ENVIRONMENT.EID, execution.getEid)
      .set(EXECUTION_ENVIRONMENT.OPERATOR_ID, operatorId)
      .set(EXECUTION_ENVIRONMENT.ENVIRONMENT_NAME, name)
      .set(EXECUTION_ENVIRONMENT.VNO, Integer.valueOf(version))
      .execute()

  private def environmentsOf(execution: WorkflowExecutions, user: User = testUser) =
    resource.retrieveExecutionEnvironments(testWorkflowWid, execution.getEid, session(user))

  "retrieveExecutionEnvironments" should "answer what each Python operator of the execution ran in" in {
    grantReadAccess()
    val execution = insertExecution()
    recordEnvironment(execution, "udf", "nlp", 2)
    recordEnvironment(execution, "chart", "Plotting", 1)
    // Another execution's rows are not its.
    recordEnvironment(insertExecution(), "udf", "nlp", 3)

    assert(
      environmentsOf(execution) == List(
        OperatorEnvironment("chart", None, "Plotting", 1, None, None, None),
        OperatorEnvironment("udf", None, "nlp", 2, None, None, None)
      )
    )
    assert(environmentsOf(insertExecution()).isEmpty)
  }

  it should "reject a user with no read access on the workflow" in {
    val execution = insertExecution()
    recordEnvironment(execution, "udf", "nlp", 2)
    val refusal = intercept[WebApplicationException](
      environmentsOf(execution, userWithoutAccess())
    )
    assert(refusal.getResponse.getStatus == Response.Status.UNAUTHORIZED.getStatusCode)
  }

  it should "refuse an execution that is another workflow's, as one there is not" in {
    grantReadAccess()
    val foreign = insertForeignExecution()
    recordEnvironment(foreign, "udf", "nlp", 2)
    val refusal = intercept[NotFoundException](environmentsOf(foreign))
    assert(refusal.getMessage == s"Workflow $testWorkflowWid has no execution ${foreign.getEid}.")
  }

  // An environment named there can be one the user may not read.
  it should "answer only a user who may read what the execution recorded" in {
    val other = userWithoutAccess()
    userDao.insert(other)
    try {
      val theirs = insertExecution(uid = other.getUid)
      recordEnvironment(theirs, "udf", "private-nlp", 1)
      // The workflow is public: both users may see its executions, and neither was granted it.
      getDSLContext
        .update(RESOURCE)
        .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.TRUE)
        .where(RESOURCE.RID.eq(Integer.valueOf(testWorkflowWid)))
        .execute()

      assert(environmentsOf(theirs).isEmpty)
      assert(environmentsOf(theirs, other).map(_.environmentName) == List("private-nlp"))
      // Granted the workflow, a user reads what every execution of it ran in.
      grantReadAccess()
      assert(environmentsOf(theirs).map(_.environmentName) == List("private-nlp"))
    } finally {
      getDSLContext
        .deleteFrom(WORKFLOW_EXECUTIONS)
        .where(WORKFLOW_EXECUTIONS.UID.eq(other.getUid))
        .execute()
      userDao.deleteById(other.getUid)
    }
  }

  // ─── new: getWorkflowResultDownloadability ────────────────────────────────

  private val foreignOwnerEmail = "owner2@example.com"

  private def seedForeignDatasetOwner(): Integer = {
    val ownerUid = Integer.valueOf(testUserId + 2)
    getDSLContext.deleteFrom(USER).where(USER.UID.eq(ownerUid)).execute()
    val owner = new User
    owner.setUid(ownerUid)
    owner.setName("restricted_ds_owner")
    owner.setEmail(foreignOwnerEmail)
    userDao.insert(owner)
    ownerUid
  }

  /** A dataset of `ownerUid`'s. @return its rid */
  private def seedForeignDataset(ownerUid: Integer, name: String, downloadable: Boolean): Int =
    ResourceFixtures
      .dataset(
        getDSLContext,
        ownerUid,
        name,
        isDownloadable = downloadable
      )
      .intValue

  // Seeds three datasets owned by somebody other than testUser and wires the workflow as
  //
  //   scanA -> LockedDS  (foreign, NOT downloadable) --\
  //                                                     >-- downstreamB
  //   scanC -> LockedDS2 (foreign, NOT downloadable) --/
  //   scanD -> OpenDS    (foreign, downloadable)         (unrestricted, its result read by none)
  //
  // scanD is what makes the is_downloadable predicate observable — every other dataset
  // fixture in this file is non-downloadable, so without it "restricted" and "foreign"
  // are the same set. The two restricted scans meeting at downstreamB are what make the
  // per-operator union observable, since one restricted source cannot tell a merge from
  // an overwrite.
  private def seedRestrictedWorkflow(): Unit = {
    val ownerUid = seedForeignDatasetOwner()
    val locked = seedForeignDataset(ownerUid, "LockedDS", downloadable = false)
    val lockedToo = seedForeignDataset(ownerUid, "LockedDS2", downloadable = false)
    val open = seedForeignDataset(ownerUid, "OpenDS", downloadable = true)

    testWorkflow.setContent(
      readingContent(
        Seq("scanA" -> (locked, 1), "scanC" -> (lockedToo, 1), "scanD" -> (open, 1)),
        Seq("downstreamB" -> "scanA", "downstreamB" -> "scanC")
      )
    )
    workflowDao.update(testWorkflow)
  }

  "getWorkflowResultDownloadability" should "reject a user without read access" in {
    assertThrows[WebApplicationException](
      resource.getWorkflowResultDownloadability(testWorkflowWid, session(userWithoutAccess()))
    )
  }

  // The label format is a contract with the frontend, which renders the strings
  // verbatim, so it is pinned here rather than left to the caller to reconstruct.
  it should "label every restricted operator with 'datasetName (ownerEmail)'" in {
    grantReadAccess()
    seedRestrictedWorkflow()

    val response = resource.getWorkflowResultDownloadability(testWorkflowWid, session(testUser))
    assert(response.getStatus == 200)

    val body = response.getEntity.asInstanceOf[java.util.Map[String, Array[String]]]
    assert(body.get("scanA").toSeq == Seq(s"LockedDS ($foreignOwnerEmail)"))
    assert(body.get("scanC").toSeq == Seq(s"LockedDS2 ($foreignOwnerEmail)"))
    // Two restricted scans feed downstreamB, so its entry is the union of both; an
    // implementation that overwrote instead of merging would list whichever arrived
    // last, which is why the value type is a Set.
    assert(
      body.get("downstreamB").toSet ==
        Set(s"LockedDS ($foreignOwnerEmail)", s"LockedDS2 ($foreignOwnerEmail)")
    )
    // OpenDS is foreign too, but downloadable — so scanD is not restricted at all.
    assert(!body.containsKey("scanD"))
  }

  // A saved content is not checked as the compiler checks a workflow, so its reads may form a
  // cycle. Propagation stops once an operation's restriction set stops growing; without that
  // check the queue cycles forever and the request thread wedges, so the call is made
  // off-thread and the case fails on timeout instead of hanging the suite.
  it should "terminate on a workflow whose reads form a cycle" in {
    grantReadAccess()
    val ownerUid = seedForeignDatasetOwner()
    val cycled = seedForeignDataset(ownerUid, "CycleDS", downloadable = false)
    testWorkflow.setContent(
      readingContent(
        Seq("scanA" -> (cycled, 1)),
        Seq("b" -> "scanA", "c" -> "b", "scanA" -> "c")
      )
    )
    workflowDao.update(testWorkflow)

    val call = Future(
      resource.getWorkflowResultDownloadability(testWorkflowWid, session(testUser))
    )(ExecutionContext.global)
    val response = Await.result(call, 30.seconds)

    val body = response.getEntity.asInstanceOf[java.util.Map[String, Array[String]]]
    assert(body.size() == 3)
    assert(body.containsKey("scanA") && body.containsKey("b") && body.containsKey("c"))
  }

  // ─── new: result-export endpoints ─────────────────────────────────────────

  private def exportRequest(
      operators: List[OperatorExportInfo],
      executionId: Long
  ): ResultExportRequest =
    ResultExportRequest(
      exportType = "csv",
      workflowId = testWorkflowWid,
      workflowName = "export-spec-workflow",
      operators = operators,
      datasetIds = List.empty,
      rowIndex = 0,
      columnIndex = 0,
      filename = "",
      executionId = executionId
    )

  private val oneOperator = List(OperatorExportInfo("op-1", "csv"))
  private val twoOperators =
    List(OperatorExportInfo("op-1", "csv"), OperatorExportInfo("op-2", "csv"))

  // Mirrors what JwtAuth.jwtClaims writes at issue time, so the token below is
  // one the production consumer accepts.
  private def tokenFor(role: UserRoleEnum): String = {
    val claims = new JwtClaims
    claims.setSubject(testUser.getName)
    claims.setClaim("userId", testUser.getUid)
    claims.setClaim("email", testUser.getEmail)
    claims.setClaim("role", role.name)
    claims.setClaim("avatar", testUser.getAvatar)
    claims.setExpirationTimeMinutesInTheFuture(10f)
    JwtAuth.jwtToken(claims)
  }

  private def errorOf(response: Response): String =
    response.getEntity.asInstanceOf[java.util.Map[String, String]].get("error")

  /** The form a browser posts to download `request`, as a regular user. */
  private def exportToLocal(request: ResultExportRequest): Response =
    resource.exportResultToLocal(
      Json.stringify(Json.toJson(request)),
      tokenFor(UserRoleEnum.REGULAR)
    )

  private def exportToDataset(request: ResultExportRequest): Response =
    resource.exportResultToDataset(
      request,
      s"Bearer ${tokenFor(UserRoleEnum.REGULAR)}",
      session(testUser)
    )

  /** Marks the results of `execution` expired, as the Dashboard's expiry does. */
  private def expireResultsOf(execution: WorkflowExecutions): Unit =
    getDSLContext
      .update(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.ENDED_AT, new Timestamp(System.currentTimeMillis() - 86400000L))
      .set(WORKFLOW_EXECUTIONS.OUTCOME, Short.box(WorkflowExecutionStatus.Completed))
      .set(WORKFLOW_EXECUTIONS.RESULTS_EXPIRED_AT, new Timestamp(System.currentTimeMillis()))
      .where(WORKFLOW_EXECUTIONS.EID.eq(execution.getEid))
      .execute()

  // This endpoint is reached by a browser form submit, which cannot carry an
  // Authorization header, so the JWT arrives as a form field and every failure
  // has to come back as a JSON body rather than as an escaping exception.
  "exportResultToLocal" should "answer an unverifiable token with a 500 JSON error" in {
    val response =
      resource.exportResultToLocal(Json.stringify(Json.toJson(exportRequest(Nil, 0))), "not-a-jwt")
    assert(response.getStatus == 500)
    assert(errorOf(response) == "Invalid or expired token")
  }

  it should "answer a verified token whose role is below REGULAR with a 500 JSON error" in {
    Seq(UserRoleEnum.RESTRICTED, UserRoleEnum.INACTIVE).foreach { role =>
      val response = resource.exportResultToLocal(
        Json.stringify(Json.toJson(exportRequest(Nil, 0))),
        tokenFor(role)
      )
      assert(response.getStatus == 500, s"role $role")
      assert(
        errorOf(response) == "User role is not allowed to perform this download",
        s"role $role"
      )
    }
  }

  // Both allowed roles, not just REGULAR: shrinking the allow-list locks admins out of
  // every result download, and a one-sided test cannot see a removal.
  it should "let every allowed role past the role gate" in {
    grantReadAccess()
    Seq(UserRoleEnum.REGULAR, UserRoleEnum.ADMIN).foreach { role =>
      val response = resource.exportResultToLocal(
        Json.stringify(Json.toJson(exportRequest(oneOperator, 0))),
        tokenFor(role)
      )
      assert(
        errorOf(response) != "User role is not allowed to perform this download",
        s"role $role was rejected by the role gate"
      )
    }
  }

  it should "parse the form-encoded request and export the execution it names once the token checks out" in {
    grantReadAccess()
    val execution = insertExecution()

    // Two operators, so the request takes the zip branch, which only reaches a 200 once
    // the workflow id and the execution id off the parsed body find an execution of the
    // workflow.
    val response = exportToLocal(exportRequest(twoOperators, execution.getEid.longValue()))
    assert(response.getStatus == 200)
    val disposition = response.getHeaderString("Content-Disposition")
    // The name is built from the request's own workflowName, so a body the endpoint
    // ignored in favour of a hard-coded request would not produce it.
    assert(disposition.startsWith("attachment; filename=\"export-spec-workflow-"))
    assert(disposition.endsWith(".zip\""))
  }

  it should "refuse a request that names no execution" in {
    grantReadAccess()
    val unnamed = Json.toJson(exportRequest(twoOperators, 1)).as[play.api.libs.json.JsObject] -
      "executionId"

    val response =
      resource.exportResultToLocal(Json.stringify(unnamed), tokenFor(UserRoleEnum.REGULAR))
    assert(response.getStatus == 500)
    assert(errorOf(response).contains("executionId"))
  }

  it should "deny a valid download request from a user without workflow read access" in {
    val execution = insertExecution()

    val response = exportToLocal(exportRequest(twoOperators, execution.getEid.longValue()))
    assert(response.getStatus == Response.Status.UNAUTHORIZED.getStatusCode)
  }

  // The execution is named by the request, so read access to one workflow must not reach
  // the results of another's execution, and an id that names none is answered the same.
  it should "answer 404 for an execution that is not the workflow's, in one file or in an archive" in {
    grantReadAccess()
    val foreign = insertForeignExecution().getEid.longValue()

    for (eid <- Seq(foreign, foreign + 100000L, 0L); operators <- Seq(oneOperator, twoOperators)) {
      val response = exportToLocal(exportRequest(operators, eid))
      assert(response.getStatus == 404, s"execution $eid, ${operators.size} operator(s)")
      assert(errorOf(response) == s"Workflow $testWorkflowWid has no execution $eid.")
    }
  }

  it should "answer 410 for an execution whose results have expired, in one file or in an archive" in {
    grantReadAccess()
    val execution = insertExecution()
    val eid = execution.getEid.longValue()
    // Not expired yet: an operator that stored nothing is the single-file branch's 500.
    assert(exportToLocal(exportRequest(oneOperator, eid)).getStatus == 500)
    assert(exportToLocal(exportRequest(twoOperators, eid)).getStatus == 200)

    expireResultsOf(execution)

    Seq(oneOperator, twoOperators).foreach { operators =>
      val response = exportToLocal(exportRequest(operators, eid))
      assert(response.getStatus == 410, s"${operators.size} operator(s)")
      assert(errorOf(response) == s"the results of execution $eid have expired")
    }
  }

  it should "report an operator that stored no result as a 500 JSON error" in {
    // One operator takes the streaming branch, whose "nothing stored" outcome is reported
    // through the JSON error body rather than as an escaping exception.
    grantReadAccess()
    val execution = insertExecution()

    val response = exportToLocal(exportRequest(oneOperator, execution.getEid.longValue()))
    assert(response.getStatus == 500)
    assert(errorOf(response) == "Failed to export operator")
  }

  "exportResultToDataset" should "report a per-operator failure inside a 200 response" in {
    grantReadAccess()
    val execution = insertExecution()

    val response = exportToDataset(exportRequest(oneOperator, execution.getEid.longValue()))
    assert(response.getStatus == 200)

    val body = response.getEntity.asInstanceOf[ResultExportResponse]
    assert(body.status == "error")
    // The execution was found — i.e. the workflow id and the execution id the request
    // named both reached the lookup — it just holds no result for op-1.
    assert(body.message.contains("No results to export"))
  }

  it should "deny an export request from a user without workflow read access" in {
    // No operators are needed: before the fix this returns a spurious 200 success
    // without consulting workflow access at all.
    val response = exportToDataset(exportRequest(Nil, 0))
    assert(response.getStatus == Response.Status.UNAUTHORIZED.getStatusCode)
  }

  it should "answer 404 for an execution that is not the workflow's, not a 200 that lists failures" in {
    grantReadAccess()
    val foreign = insertForeignExecution().getEid.longValue()

    Seq(foreign, foreign + 100000L, 0L).foreach { eid =>
      val response = exportToDataset(exportRequest(oneOperator, eid))
      assert(response.getStatus == 404, s"execution $eid")
      assert(errorOf(response) == s"Workflow $testWorkflowWid has no execution $eid.")
    }
  }

  it should "answer 410 for an execution whose results have expired, also with no operator to export" in {
    grantReadAccess()
    val execution = insertExecution()
    expireResultsOf(execution)

    Seq(oneOperator, Nil).foreach { operators =>
      val response = exportToDataset(exportRequest(operators, execution.getEid.longValue()))
      assert(response.getStatus == 410, s"${operators.size} operator(s)")
      assert(
        errorOf(response) == s"the results of execution ${execution.getEid} have expired"
      )
    }
  }

  // The file service decides an upload by the token it comes with, so the route has to
  // hand on the caller's own: the header's, whatever the scheme's case.
  it should "take the caller's token from the Authorization header" in {
    val bearerTokenOf = PrivateMethod[String](Symbol("bearerTokenOf"))

    assert((resource invokePrivate bearerTokenOf("Bearer abc.def.ghi")) == "abc.def.ghi")
    assert((resource invokePrivate bearerTokenOf("  bearer   abc.def.ghi ")) == "abc.def.ghi")
    assert((resource invokePrivate bearerTokenOf("Basic dXNlcjpwYXNz")) == "")
    assert((resource invokePrivate bearerTokenOf("abc.def.ghi")) == "")
    assert((resource invokePrivate bearerTokenOf(null)) == "")

    val exportToDataset = classOf[WorkflowExecutionsResource].getDeclaredMethods.toSeq
      .find(_.getName == "exportResultToDataset")
      .getOrElse(fail("exportResultToDataset handler not found"))
    val headerNames = exportToDataset.getParameterAnnotations.toSeq.flatMap(
      _.collectFirst { case header: javax.ws.rs.HeaderParam => header.value() }
    )
    assert(headerNames == Seq("Authorization"))
  }

}
