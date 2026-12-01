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

import ch.qos.logback.classic.spi.ILoggingEvent
import ch.qos.logback.classic.{Level, Logger => LogbackLogger}
import ch.qos.logback.core.read.ListAppender
import org.apache.iceberg.catalog.{Namespace, SupportsNamespaces, TableIdentifier}
import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.storage.{
  ConsoleMessageStore,
  ConsoleRow,
  DocumentFactory,
  ExecutionLogEntry,
  ExecutionLogStore,
  ExecutionNamespace,
  ExecutionTables,
  IcebergCatalogInstance,
  RuntimeStatisticsRow,
  RuntimeStatisticsStore,
  VFSURIFactory
}
import org.apache.texera.amber.core.tuple.{AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{OperatorIdentity, PhysicalOpIdentity}
import org.apache.texera.amber.core.workflow.OutputPort.OutputMode
import org.apache.texera.amber.core.workflow.{GlobalPortIdentity, PortIdentity, ResultTable}
import org.apache.texera.amber.engine.e2e.TestUtils
import org.apache.texera.amber.util.IcebergUtil
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde.SerdeOps
import org.apache.texera.dao.jooq.generated.Tables.{
  OPERATOR_PORT_EXECUTIONS,
  USER_WAREHOUSE,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{
  UserWarehouseFlavorEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.{
  UserDao,
  WorkflowComputingUnitDao,
  WorkflowDao,
  WorkflowExecutionsDao,
  WorkflowVersionDao
}
import org.apache.texera.dao.jooq.generated.tables.pojos.{
  User,
  Workflow,
  WorkflowComputingUnit,
  WorkflowExecutions,
  WorkflowVersion
}
import org.apache.texera.dao.{MockTexeraDB, WorkflowExecutionStatus}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.LoggerFactory

import java.net.URI
import java.nio.file.{Files, Path}
import java.sql.Timestamp
import java.util.UUID
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.atomic.{AtomicInteger, AtomicLong}
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * Specs for [[ExecutionExpiry]], on real rows and real tables: the rows are in `MockTexeraDB`,
  * and each execution's log, statistics, console, result and state tables are tables of the
  * catalog the build's tests use (the Postgres JDBC catalog in CI), in the execution's own
  * namespace, which the suite makes as the Dashboard service does and drops after it. What an
  * execution's token can do is ended at a Lakekeeper that keeps what it is asked
  * ([[RecordingLakekeeper]]).
  *
  * No large binary is deleted: the expiry under test notes the executions it would delete them
  * for. Replay logs are folders under a temporary directory.
  */
class ExecutionExpirySpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val testUid = 9871
  private val otherUid = 9874
  private val testWid = 9872
  private val otherWid = 9873
  private val warehouseName = s"user-$testUid-7"
  private var whid: Integer = _

  // Explicit ids, so every table's name is this suite's own.
  private val nextEid = new AtomicInteger(987100)
  private val madeEids = new ConcurrentLinkedQueue[Int]()
  private val nextCuid = new AtomicInteger(9880)
  private val nextWid = new AtomicInteger(987300)

  private val endedAtMs = 1794873600000L
  private val expiredAtMs = endedAtMs + 3600000L

  private val storedPort = port("scan", 0)

  private val completed = WorkflowExecutionStatus.Completed
  private val failed = WorkflowExecutionStatus.Failed

  private var replayLogRoot: Path = _

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val cfg = getDSLContext.configuration()

    Seq(testUid, otherUid).foreach { uid =>
      val user = new User
      user.setUid(uid)
      user.setName(s"execution-expiry-spec-user-$uid")
      user.setEmail(s"execution-expiry-${UUID.randomUUID()}@example.com")
      new UserDao(cfg).insert(user)
    }

    Seq(testWid, otherWid).foreach(workflow)

    val warehouse = getDSLContext.newRecord(USER_WAREHOUSE)
    warehouse.setUid(testUid)
    warehouse.setName("execution-expiry-warehouse")
    warehouse.setLakekeeperWarehouseName(warehouseName)
    warehouse.setLakekeeperWarehouseId(UUID.randomUUID())
    warehouse.setFlavor(UserWarehouseFlavorEnum.local)
    warehouse.store()
    whid = warehouse.getWhid

    replayLogRoot = Files.createTempDirectory("execution-expiry-spec")
  }

  override protected def afterAll(): Unit =
    try {
      // Whatever a case left, in the namespaces of this suite's executions.
      madeEids.asScala.foreach(eid => Try(TestUtils.dropExecutionNamespace(eid.toLong)))
    } finally {
      closeConnectionPool()
      super.afterAll()
    }

  // --- rows ---

  /** Makes workflow `wid`, with the one version its executions are of. */
  private def workflow(wid: Int): Unit = {
    val cfg = getDSLContext.configuration()
    val workflow = new Workflow
    workflow.setWid(wid)
    workflow.setName(s"execution-expiry-spec-$wid")
    workflow.setContent("{}")
    workflow.setCreationTime(new Timestamp(endedAtMs))
    workflow.setLastModifiedTime(new Timestamp(endedAtMs))
    new WorkflowDao(cfg).insert(workflow)
    val version = new WorkflowVersion
    version.setWid(wid)
    version.setContent("{}")
    version.setCreationTime(new Timestamp(endedAtMs))
    new WorkflowVersionDao(cfg).insert(version)
  }

  private def freshWorkflow(): Int = {
    val wid = nextWid.getAndIncrement()
    workflow(wid)
    wid
  }

  private def freshUnit(): Int = {
    val cuid = nextCuid.getAndIncrement()
    val unit = new WorkflowComputingUnit
    unit.setCuid(cuid)
    unit.setUid(testUid)
    unit.setName(s"execution-expiry-unit-$cuid")
    unit.setCreationTime(new Timestamp(endedAtMs))
    unit.setType(WorkflowComputingUnitTypeEnum.local)
    unit.setUri("local://test")
    unit.setResource("{}")
    new WorkflowComputingUnitDao(getDSLContext.configuration()).insert(unit)
    cuid
  }

  /** A unit of its own for a case that names none. */
  private lazy val someUnit = freshUnit()

  /**
    * An execution of `wid` on `cuid` by `uid`: open, unless `outcome` closes it, as of
    * `endedAtMs`. Its namespace is made, as the Dashboard service makes it at the create, empty:
    * what an earlier run of the suite left in it is dropped.
    *
    * @param fromLog whether the outcome is its log's ending, not a verdict
    */
  private def made(
      outcome: Option[Short] = Some(completed),
      cuid: Int = someUnit,
      wid: Int = testWid,
      uid: Int = testUid,
      fromLog: Boolean = true,
      endedAt: Long = endedAtMs,
      warehouse: Option[Integer] = None,
      replayLog: Option[String] = None,
      eid: Int = nextEid.getAndIncrement()
  ): ExecutionRecord = {
    val vid = getDSLContext
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(Integer.valueOf(wid)))
      .fetchOneInto(classOf[Integer])
    madeEids.add(eid)
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.EID, Integer.valueOf(eid))
      .set(WORKFLOW_EXECUTIONS.VID, vid)
      .set(WORKFLOW_EXECUTIONS.UID, Integer.valueOf(uid))
      .set(WORKFLOW_EXECUTIONS.CUID, Integer.valueOf(cuid))
      .set(WORKFLOW_EXECUTIONS.STARTING_TIME, new Timestamp(endedAt - 60000L))
      .set(WORKFLOW_EXECUTIONS.ENVIRONMENT_VERSION, "test")
      .set(WORKFLOW_EXECUTIONS.WHID, warehouse.orNull)
      .set(WORKFLOW_EXECUTIONS.LOG_LOCATION, replayLog.orNull)
      .execute()
    outcome.foreach { how =>
      ExecutionRecords.close(eid.toLong, how, None, endedAt, fromLog) shouldBe true
    }
    val execution = record(eid.toLong)
    TestUtils.dropExecutionNamespace(execution.eid, execution.warehouse)
    TestUtils.makeExecutionNamespace(execution.eid, execution.warehouse)
    execution
  }

  private def hasNamespace(execution: ExecutionRecord): Boolean =
    IcebergCatalogInstance
      .getInstance(execution.warehouse)
      .asInstanceOf[SupportsNamespaces]
      .namespaceExists(Namespace.of(ExecutionNamespace.of(execution.eid)))

  private def record(eid: Long): ExecutionRecord =
    ExecutionRecords.find(eid).getOrElse(fail(s"execution $eid has no row"))

  private def row(execution: ExecutionRecord): WorkflowExecutions =
    new WorkflowExecutionsDao(getDSLContext.configuration())
      .fetchOneByEid(Integer.valueOf(execution.eid.toInt))

  // --- what an execution keeps in the lake ---

  private def port(operator: String, number: Int): GlobalPortIdentity =
    GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(operator), "main"), PortIdentity(number))

  private def portBase(execution: ExecutionRecord, port: GlobalPortIdentity): URI =
    VFSURIFactory.createPortBaseURI(
      execution.workflowId,
      execution.executionId,
      port,
      execution.warehouse
    )

  private def resultOf(execution: ExecutionRecord, port: GlobalPortIdentity = storedPort): URI =
    VFSURIFactory.resultURI(portBase(execution, port))

  private def stateOf(execution: ExecutionRecord, port: GlobalPortIdentity = storedPort): URI =
    VFSURIFactory.stateURI(portBase(execution, port))

  private def consoleOf(execution: ExecutionRecord): URI =
    ConsoleMessageStore.consoleUri(execution.workflowId, execution.executionId, execution.warehouse)

  private def statisticsOf(execution: ExecutionRecord): URI =
    RuntimeStatisticsStore
      .statisticsUri(execution.workflowId, execution.executionId, execution.warehouse)

  /** A table of `execution` at a location no function of today's names. */
  private def oddTableOf(execution: ExecutionRecord, rest: String): URI =
    new URI(s"vfs:///wid/${execution.wid}/eid/${execution.eid}/$rest")

  /** Makes a table of lines at `uri`, as a run's writers do, with `rows` rows in it. */
  private def tableOfLines(uri: URI, rows: Int = 3): URI = {
    val schema = Schema().add("line", AttributeType.STRING)
    val document =
      DocumentFactory.createDocument(uri, schema).asInstanceOf[VirtualDocument[Tuple]]
    val writer = document.writer(UUID.randomUUID().toString)
    writer.open()
    (1 to rows).foreach(line => writer.putOne(Tuple(schema, Array[Any](s"line $line"))))
    writer.close()
    uri
  }

  /** Makes the log of `execution` and records `states` in it, a second apart. */
  private def withLog(execution: ExecutionRecord, states: String*): ExecutionRecord = {
    ExecutionLogStore.create(execution.logUri, execution.startingTimeMs + 1000L, 30000L)
    states.zipWithIndex.foreach {
      case (state, index) =>
        val atMs = execution.startingTimeMs + 2000L + index * 1000L
        ExecutionLogStore.append(
          execution.logUri,
          Seq(ExecutionLogEntry.state(index + 1L, atMs, state)),
          atMs
        )
    }
    execution
  }

  /**
    * Gives `execution` what a run leaves: its log, its statistics, its console, and the result
    * and the state of the one port the run stored.
    */
  private def ran(execution: ExecutionRecord): ExecutionRecord = {
    withLog(execution, "READY", "RUNNING", "COMPLETED")
    RuntimeStatisticsStore.create(statisticsOf(execution))
    RuntimeStatisticsStore.append(
      statisticsOf(execution),
      Seq(RuntimeStatisticsRow("scan", endedAtMs, 1, 2, 3, 4, 5, 6, 7, 1, 1))
    )
    ConsoleMessageStore.create(consoleOf(execution))
    ConsoleMessageStore.append(
      consoleOf(execution),
      Seq(ConsoleRow(1L, endedAtMs, "scan", "worker-0", "PRINT", "udf.py", "hello", "hello"))
    )
    tableOfLines(resultOf(execution))
    tableOfLines(stateOf(execution))
    execution
  }

  /**
    * Gives `execution` what one made before executions kept a log left: the result and the state
    * of a port, a console table for each of two operators, and a statistics table of another
    * shape under the name statistics have.
    *
    * @return its tables
    */
  private def ranBeforeLogs(execution: ExecutionRecord): Seq[URI] =
    Seq(
      resultOf(execution),
      stateOf(execution),
      oddTableOf(execution, "opid/scan/consolemessages"),
      oddTableOf(execution, "opid/search/consolemessages"),
      statisticsOf(execution)
    ).map(tableOfLines(_))

  private def has(uri: URI): Boolean = ExecutionTables.exists(uri)

  private def producedBy(execution: ExecutionRecord): Seq[URI] =
    Seq(resultOf(execution), stateOf(execution), consoleOf(execution))

  private def keptBy(execution: ExecutionRecord): Seq[URI] =
    Seq(execution.logUri, statisticsOf(execution))

  private def bytesOf(uris: Seq[URI]): Long = uris.map(ExecutionTables.storedBytes).sum

  /** A replay log of two files, where an execution's row says it keeps one. */
  private def replayLog(): Path = {
    val folder = Files.createDirectory(replayLogRoot.resolve(UUID.randomUUID().toString))
    Seq("coordinator", "worker-0").foreach(file =>
      Files.write(folder.resolve(file), Array[Byte](1))
    )
    folder
  }

  // --- the expiry ---

  /**
    * An expiry under test. It deletes no large binary: `binaries` notes the executions it would
    * delete them for, after `beforeBinaries` ran. Its lake calls are the stores', its clock
    * stands at `expiredAtMs`, and it deletes replay logs for real unless a case says otherwise.
    * What it ends of the executions' tokens, `lakekeeper` keeps.
    */
  private class Fixture(
      warehousesEnabled: Boolean = false,
      beforeBinaries: Long => Unit = _ => (),
      deleteReplayLog: String => Unit = ExecutionExpiry.deleteReplayLog,
      batchSize: Int = ExecutionExpiry.BatchSize,
      val lakekeeper: RecordingLakekeeper = new RecordingLakekeeper()
  ) {
    val binaries = new ConcurrentLinkedQueue[Long]()
    val clock = new AtomicLong(expiredAtMs)

    val expiry = new ExecutionExpiry(
      warehousesEnabled = warehousesEnabled,
      deleteBinaries = eid => {
        beforeBinaries(eid)
        binaries.add(eid)
      },
      deleteReplayLog = deleteReplayLog,
      now = () => clock.get(),
      batchSize = batchSize,
      access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    )

    def binariesDeleted: Seq[Long] = binaries.asScala.toSeq

    /** The executions whose catalog users it deleted, in the order it did. */
    def revoked: Seq[Long] = lakekeeper.deleted.map(_.stripPrefix("oidc~texera-execution-").toLong)
  }

  private class Outage extends RuntimeException("the lake is out of reach")

  /** Runs `body`, and answers the level and the message of every line the expiry logged. */
  private def logged(body: => Unit): Seq[(Level, String)] = {
    val logger = LoggerFactory.getLogger(classOf[ExecutionExpiry]).asInstanceOf[LogbackLogger]
    val appender = new ListAppender[ILoggingEvent]
    val level = logger.getLevel
    appender.start()
    logger.addAppender(appender)
    logger.setLevel(Level.ALL)
    try {
      body
      appender.list.asScala.toList.map(event => (event.getLevel, event.getFormattedMessage))
    } finally {
      logger.setLevel(level)
      logger.detachAppender(appender)
      appender.stop()
    }
  }

  // --- expire ---

  "ExecutionExpiry.expire" should "drop what the run produced, keep its log and statistics, end what its token can do, and mark the row" in {
    val fixture = new Fixture()
    val execution = ran(made())
    ExecutionRecords.setStoredBytes(execution.eid, ExecutionCloser.storedBytesOf(execution))
    val before = row(execution).getStoredBytes.longValue()
    before shouldBe bytesOf(keptBy(execution) ++ producedBy(execution))

    val lines = logged { fixture.expiry.expire(execution.eid) shouldBe true }

    producedBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    keptBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    fixture.binariesDeleted shouldBe Seq(execution.eid)
    // Its token can no longer write: nothing it may write is left. Its namespace stays, with
    // what is kept.
    fixture.revoked shouldBe Seq(execution.eid)
    hasNamespace(execution) shouldBe true
    // What is kept can still be read.
    ExecutionLogStore.label(execution.logUri).flatMap(_.state) shouldBe Some("COMPLETED")
    RuntimeStatisticsStore.read(statisticsOf(execution)) should have size 1

    val after = row(execution)
    after.getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
    after.getStoredBytes.longValue() shouldBe bytesOf(keptBy(execution))
    after.getStoredBytes.longValue() should (be > 0L and be < before)
    // How it ended is as it was.
    record(execution.eid).closing shouldBe execution.closing
    lines shouldBe Seq(
      (
        Level.INFO,
        s"The results of execution ${execution.eid} of workflow $testWid are expired; its " +
          s"log and statistics hold ${after.getStoredBytes} bytes."
      )
    )
  }

  it should "change nothing the second time" in {
    val fixture = new Fixture()
    val execution = ran(made())
    fixture.expiry.expire(execution.eid) shouldBe true
    val first = row(execution)
    fixture.clock.addAndGet(60000L)

    val lines = logged { fixture.expiry.expire(execution.eid) shouldBe false }

    row(execution) shouldBe first
    keptBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    fixture.binariesDeleted shouldBe Seq(execution.eid)
    fixture.revoked shouldBe Seq(execution.eid)
    lines shouldBe Nil
  }

  it should "leave another execution of the workflow untouched" in {
    val fixture = new Fixture()
    val expired = ran(made())
    val other = ran(made())

    fixture.expiry.expire(expired.eid) shouldBe true

    (producedBy(other) ++ keptBy(other)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe true }
    }
    row(other).getResultsExpiredAt shouldBe null
  }

  it should "leave an open execution, and one with no row, as they are" in {
    val fixture = new Fixture()
    val open = ran(made(outcome = None))

    fixture.expiry.expire(open.eid) shouldBe false
    fixture.expiry.expire(986999L) shouldBe false

    (producedBy(open) ++ keptBy(open)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe true }
    }
    row(open).getResultsExpiredAt shouldBe null
    fixture.binariesDeleted shouldBe Nil
    // An open execution may still run: its token still works.
    fixture.revoked shouldBe Nil
  }

  it should "drop the result and the state table of every port the run stored, found by their names" in {
    val fixture = new Fixture()
    val execution = ran(made())
    val second = port("join", 1)
    val secondTables =
      Seq(resultOf(execution, second), stateOf(execution, second)).map(tableOfLines(_))

    fixture.expiry.expire(execution.eid) shouldBe true

    (producedBy(execution) ++ secondTables).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe false }
    }
    keptBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
  }

  it should "drop what an execution made before executions kept a log left, and leave the tables of an execution whose id starts with its id" in {
    val fixture = new Fixture()
    // Two executions whose table names start alike, up to the end of the first one's id.
    val short = made()
    val long = made(eid = short.eid.toInt * 10 + 4)
    val shortTables = ranBeforeLogs(short)
    val longTables = ranBeforeLogs(long)

    fixture.expiry.expire(short.eid) shouldBe true

    // Its results, their states and its consoles go; the statistics stay.
    shortTables.init.foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    has(statisticsOf(short)) shouldBe true
    longTables.foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    val after = row(short)
    after.getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
    after.getStoredBytes.longValue() shouldBe ExecutionTables.storedBytes(statisticsOf(short))
    row(long).getResultsExpiredAt shouldBe null
  }

  it should "expire an execution that left nothing: no table, and no bytes" in {
    val fixture = new Fixture()
    val execution = made(outcome = Some(failed), fromLog = false)

    fixture.expiry.expire(execution.eid) shouldBe true

    row(execution).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
    row(execution).getStoredBytes shouldBe 0L
  }

  it should "leave the tables of an execution in a per-user warehouse alone while those are disabled, and not mark it, but end what its token can do" in {
    // Under any catalog but the REST one, a warehouse's URI names the same table as the default's.
    val execution = ran(made(warehouse = Some(whid)))
    execution.logUri.toString should include(s"/wh/$warehouseName/")
    val disabled = new Fixture(warehousesEnabled = false)

    val lines = logged { disabled.expiry.expire(execution.eid) shouldBe false }

    (producedBy(execution) ++ keptBy(execution)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe true }
    }
    row(execution).getResultsExpiredAt shouldBe null
    disabled.binariesDeleted shouldBe Nil
    // A revoke takes the catalog, not the warehouse.
    disabled.revoked shouldBe Seq(execution.eid)
    lines shouldBe Seq(
      (
        Level.INFO,
        s"Leaving the results of execution ${execution.eid} where they are: per-user " +
          "warehouses are disabled. Its token can no longer reach them."
      )
    )

    // With warehouses enabled it is expired like any other, in its warehouse.
    val enabled = new Fixture(warehousesEnabled = true)
    enabled.expiry.expire(execution.eid) shouldBe true
    producedBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    keptBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    enabled.revoked shouldBe Seq(execution.eid)
  }

  it should "leave the row unmarked when something fails, so that a later call finishes" in {
    val outage = new Outage
    val failing = new Fixture(beforeBinaries = _ => throw outage)
    val execution = ran(made())

    the[Outage] thrownBy failing.expiry.expire(execution.eid) shouldBe outage

    row(execution).getResultsExpiredAt shouldBe null
    ExecutionRecords.unexpired(execution.eid) shouldBe defined
    failing.revoked shouldBe Nil

    val fixture = new Fixture()
    fixture.expiry.expire(execution.eid) shouldBe true
    fixture.binariesDeleted shouldBe Seq(execution.eid)
    row(execution).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  it should "leave the row unmarked when what the execution's token can do cannot be ended" in {
    val outage = new Outage
    val failing = new Fixture(lakekeeper = new RecordingLakekeeper {
      override def deleteUser(id: String): Unit = throw outage
    })
    val execution = ran(made())

    the[Outage] thrownBy failing.expiry.expire(execution.eid) shouldBe outage

    row(execution).getResultsExpiredAt shouldBe null
    producedBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })

    // A later call ends it, and marks the row.
    val fixture = new Fixture()
    fixture.expiry.expire(execution.eid) shouldBe true
    fixture.revoked shouldBe Seq(execution.eid)
    row(execution).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  it should "let one of two that expire the same execution at once mark it" in {
    val execution = ran(made())
    val fixtures = Seq(new Fixture(), new Fixture())
    val marked = new ConcurrentLinkedQueue[Try[Boolean]]()

    val threads = fixtures.map { fixture =>
      new Thread(() => marked.add(Try(fixture.expiry.expire(execution.eid))))
    }
    threads.foreach(_.start())
    threads.foreach(_.join(60000L))

    marked.asScala.toSeq.map(_.get).sorted shouldBe Seq(false, true)
    producedBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    keptBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
  }

  // --- the replay log ---

  it should "leave the replay log where it is, unless told to delete it" in {
    val fixture = new Fixture()
    val folder = replayLog()
    val execution = ran(made(replayLog = Some(folder.toUri.toString)))

    fixture.expiry.expire(execution.eid) shouldBe true

    Files.list(folder).count() shouldBe 2L
    row(execution).getLogLocation shouldBe folder.toUri.toString
  }

  it should "delete the replay log with every file in it, and stop naming it, when told to" in {
    val fixture = new Fixture()
    val folder = replayLog()
    val execution = ran(made(replayLog = Some(folder.toUri.toString)))

    fixture.expiry.expire(execution.eid, withReplayLog = true) shouldBe true

    Files.exists(folder) shouldBe false
    row(execution).getLogLocation shouldBe null
    row(execution).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  it should "log a replay log that cannot be deleted, keep naming it, and expire the results all the same" in {
    val outage = new Outage
    val fixture = new Fixture(deleteReplayLog = _ => throw outage)
    val execution = ran(made(replayLog = Some("file:///replay/of/an/execution/")))

    val lines = logged { fixture.expiry.expire(execution.eid, withReplayLog = true) shouldBe true }

    row(execution).getLogLocation shouldBe "file:///replay/of/an/execution/"
    row(execution).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
    producedBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    lines.collect { case (Level.WARN, line) => line } shouldBe Seq(
      s"The replay log of execution ${execution.eid} at file:///replay/of/an/execution/ could " +
        "not be deleted, so it is left."
    )
  }

  it should "leave a location that names no storage as one that cannot be deleted" in {
    val fixture = new Fixture()
    // No scheme, and no URI at all.
    Seq("no-scheme/logs", "has space/logs").foreach { location =>
      val execution = made(replayLog = Some(location))

      withClue(s"'$location': ") {
        fixture.expiry.expire(execution.eid, withReplayLog = true) shouldBe true
        row(execution).getLogLocation shouldBe location
      }
    }
  }

  it should "ask for no replay log to be deleted for an execution that names none" in {
    val asked = new ConcurrentLinkedQueue[String]()
    val fixture = new Fixture(deleteReplayLog = location => asked.add(location))
    val none = made()
    val blank = made(replayLog = Some(""))

    fixture.expiry.expire(none.eid, withReplayLog = true) shouldBe true
    fixture.expiry.expire(blank.eid, withReplayLog = true) shouldBe true

    asked.asScala shouldBe empty
  }

  // --- expirePast ---

  /**
    * A time so many days before the other cases' executions ended. A pass by age looks at every
    * execution, so each of its cases looks further back than what the cases before it left.
    */
  private def daysBefore(days: Int): Long = endedAtMs - days * 86400000L

  /** The age of what ended by `ms`, when no verdict that old is replaced any more. */
  private def endedBy(ms: Long): PastAge = PastAge(ms, verdictsBeforeMs = ms + 1L)

  "ExecutionExpiry.expirePast" should "expire what ended by the time given, with its replay log, and nothing younger" in {
    val fixture = new Fixture()
    val byMs = daysBefore(10)
    val folder = replayLog()
    val youngFolder = replayLog()
    val old = ran(made(endedAt = byMs - 1000L, replayLog = Some(folder.toUri.toString)))
    val onTime = ran(made(endedAt = byMs))
    val young = ran(made(endedAt = byMs + 1L, replayLog = Some(youngFolder.toUri.toString)))
    val open = ran(made(outcome = None))

    val lines = logged { fixture.expiry.expirePast(endedBy(byMs)) shouldBe 2 }

    Seq(old, onTime).foreach { expired =>
      withClue(s"execution ${expired.eid}: ") {
        producedBy(expired).foreach(has(_) shouldBe false)
        keptBy(expired).foreach(has(_) shouldBe true)
        row(expired).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
      }
    }
    Files.exists(folder) shouldBe false
    row(old).getLogLocation shouldBe null
    Seq(young, open).foreach { left =>
      withClue(s"execution ${left.eid}: ") {
        producedBy(left).foreach(has(_) shouldBe true)
        row(left).getResultsExpiredAt shouldBe null
      }
    }
    Files.list(youngFolder).count() shouldBe 2L
    row(young).getLogLocation shouldBe youngFolder.toUri.toString
    lines.map(_._2) shouldBe Seq(old, onTime).map { expired =>
      s"The results of execution ${expired.eid} of workflow $testWid are expired by age; its " +
        s"log and statistics hold ${row(expired).getStoredBytes} bytes."
    }

    // Once more there is nothing left that old.
    fixture.expiry.expirePast(endedBy(byMs)) shouldBe 0
  }

  it should "go through every execution that old, a batch at a time, past one that cannot be expired" in {
    val outage = new Outage
    val longAgoMs = daysBefore(20)
    val executions = (1 to 5).map(_ => ran(made(endedAt = longAgoMs)))
    val stuck = executions(1)
    val failing = new Fixture(
      beforeBinaries = eid => if (eid == stuck.eid) throw outage,
      batchSize = 2
    )

    val lines = logged { failing.expiry.expirePast(endedBy(longAgoMs)) shouldBe 4 }

    executions.filterNot(_ == stuck).foreach { expired =>
      withClue(s"execution ${expired.eid}: ") {
        row(expired).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
      }
    }
    row(stuck).getResultsExpiredAt shouldBe null
    lines.collect { case (Level.WARN, line) => line } shouldBe Seq(
      s"The results of execution ${stuck.eid} could not be expired, so it keeps them."
    )

    // A later pass finds it again.
    new Fixture(batchSize = 2).expiry.expirePast(endedBy(longAgoMs)) shouldBe 1
    row(stuck).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  it should "never look for the tables of an execution whose create failed" in {
    val fixture = new Fixture()
    val longAgoMs = daysBefore(30)
    val unstartable = made(outcome = None)
    ExecutionRecords.close(
      unstartable.eid,
      failed,
      Some(ExecutionClosing.PlanNotMade),
      longAgoMs,
      fromLog = false,
      unstartable = true
    ) shouldBe true
    // A table at a name of its, which the expiry would drop if it looked.
    val console =
      ConsoleMessageStore.consoleUri(unstartable.workflowId, unstartable.executionId, None)
    ConsoleMessageStore.create(console)

    fixture.expiry.expirePast(endedBy(longAgoMs)) shouldBe 0

    has(console) shouldBe true
    row(unstartable).getResultsExpiredAt shouldBe new Timestamp(longAgoMs)
    fixture.binariesDeleted shouldBe Nil
  }

  it should "expire one closed as never started like any verdict, dropping what a late start made" in {
    val fixture = new Fixture()
    val byMs = daysBefore(35)
    // A unit started it after it was closed as never started.
    val late = ran(made(outcome = None, endedAt = byMs))
    ExecutionRecords.close(
      late.eid,
      failed,
      Some(ExecutionClosing.NeverStarted),
      byMs,
      fromLog = false
    ) shouldBe true
    row(late).getResultsExpiredAt shouldBe null

    fixture.expiry.expirePast(endedBy(byMs)) shouldBe 1

    producedBy(late).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    row(late).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  it should "pass over an execution in a per-user warehouse while those are disabled" in {
    val fixture = new Fixture()
    val longAgoMs = daysBefore(40)
    val execution = made(endedAt = longAgoMs, warehouse = Some(whid))

    logged { fixture.expiry.expirePast(endedBy(longAgoMs)) shouldBe 0 } shouldBe Nil

    row(execution).getResultsExpiredAt shouldBe null
    new Fixture(warehousesEnabled = true).expiry.expirePast(endedBy(longAgoMs)) shouldBe 1
  }

  it should "not mark an execution by an age it no longer has, when its log's ending took its verdict's place meanwhile" in {
    val byMs = daysBefore(50)
    val verdict = ran(
      made(
        outcome = Some(failed),
        fromLog = false,
        endedAt = byMs,
        replayLog = Some("file:///replay/of/a/verdict/")
      )
    )
    // Its unit was back: the closing job records the ending its log shows, later than the
    // verdict, while the expiry is at work on the execution.
    val fixture = new Fixture(deleteReplayLog = _ => {
      ExecutionRecords.revise(verdict.eid, completed, None, byMs + 5000L) shouldBe true
    })

    fixture.expiry.expirePast(endedBy(byMs)) shouldBe 0

    row(verdict).getResultsExpiredAt shouldBe null
    record(verdict.eid).closing shouldBe
      Some(ClosingRecord(completed, None, byMs + 5000L, fromLog = true))
    // The replay log it deleted is no longer named, whoever marks the row.
    row(verdict).getLogLocation shouldBe null

    // A pass that finds it that old marks it.
    fixture.expiry.expirePast(endedBy(byMs + 5000L)) shouldBe 1
    row(verdict).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  it should "keep the results of an execution closed by a verdict for as long as its log's ending may replace it" in {
    val fixture = new Fixture()
    val byMs = daysBefore(60)
    val verdict = ran(made(outcome = Some(failed), fromLog = false, endedAt = byMs))
    val fromLog = ran(made(endedAt = byMs))

    // Both are older than results are kept, and a verdict that old is still replaced.
    fixture.expiry.expirePast(PastAge(byMs, verdictsBeforeMs = byMs)) shouldBe 1

    producedBy(verdict).foreach(has(_) shouldBe true)
    row(verdict).getResultsExpiredAt shouldBe null
    row(fromLog).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)

    // Once it is not, its results go as any other's.
    fixture.expiry.expirePast(PastAge(byMs, verdictsBeforeMs = byMs + 1L)) shouldBe 1
    producedBy(verdict).foreach(has(_) shouldBe false)
    row(verdict).getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
  }

  // --- results shared between executions ---

  private val otherPort = port("search", 0)

  /** The key of a port, as a create records it: any 64 characters do here. */
  private val someKey = "a" * 64

  /**
    * Records that `execution` keeps the result of `port`, in the table it wrote, as its create
    * does; counted, as its close counts it, unless `rows` is None.
    */
  private def keeps(
      execution: ExecutionRecord,
      port: GlobalPortIdentity = storedPort,
      rows: Option[Long] = Some(3L)
  ): KeptResult = {
    KeptResults.keep(
      execution.wid,
      execution.eid,
      Seq(
        ResultToKeep(
          ResultTable(port, resultOf(execution, port), OutputMode.SET_SNAPSHOT),
          Some(someKey)
        )
      )
    ) shouldBe true
    rows.foreach(count => KeptResults.count(execution.eid, Map(port -> count)) shouldBe 1)
    resultKeptBy(execution, port)
  }

  /** `saved`, as an execution that reads it in place of computing its port records it. */
  private def reusing(saved: KeptResult): ResultToKeep =
    ResultToKeep.reusing(
      SavedResult(saved.eid, saved.port, saved.uri, saved.rowCount.get),
      OutputMode.SET_SNAPSHOT,
      Some(someKey)
    )

  /** Records that `execution` reuses `saved` for its port: its row names the same table. */
  private def reuses(execution: ExecutionRecord, saved: KeptResult): KeptResult = {
    KeptResults.keep(execution.wid, execution.eid, Seq(reusing(saved))) shouldBe true
    resultKeptBy(execution, saved.port)
  }

  private def resultKeptBy(execution: ExecutionRecord, port: GlobalPortIdentity): KeptResult =
    KeptResults
      .of(execution.eid)
      .find(_.port == port)
      .getOrElse(fail(s"execution ${execution.eid} keeps no result of $port"))

  /** The execution that the row `execution` keeps for the stored port says wrote its table. */
  private def reusedFromOf(execution: ExecutionRecord): Option[Long] =
    Option(
      getDSLContext
        .select(OPERATOR_PORT_EXECUTIONS.REUSED_FROM)
        .from(OPERATOR_PORT_EXECUTIONS)
        .where(
          OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID
            .eq(Integer.valueOf(execution.eid.toInt))
            .and(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.eq(storedPort.serializeAsString))
        )
        .fetchOne(OPERATOR_PORT_EXECUTIONS.REUSED_FROM)
    ).map(_.longValue())

  /** An execution a unit executed, which keeps the result of the one port it stored, counted. */
  private def kept(execution: ExecutionRecord): ExecutionRecord = {
    keeps(ran(execution))
    execution
  }

  private def portTablesOf(
      execution: ExecutionRecord,
      port: GlobalPortIdentity = storedPort
  ): Seq[URI] = Seq(resultOf(execution, port), stateOf(execution, port))

  /** The saved result a later execution of `wid` by the suite's user finds for the stored port. */
  private def offered(wid: Int): Option[SavedResult] =
    KeptResults
      .find(wid, testUid, None, before = Int.MaxValue, Map(storedPort -> someKey))
      .get(storedPort)

  // Each case below has a workflow of its own: the executions of another case are not among
  // the earlier ones of its executions.

  "ExecutionExpiry.releaseReplaced" should "let go of what the user's earlier closed executions of the workflow keep for the ports the closed one keeps, and of nothing else" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    // Closed before, keeping the results of two ports.
    val earlier = kept(made(wid = wid))
    portTablesOf(earlier, otherPort).foreach(tableOfLines(_))
    keeps(earlier, otherPort)
    // Still open, another user's, and another workflow's: each keeps the result of the port.
    val open = kept(made(wid = wid, outcome = None))
    val anothers = kept(made(wid = wid, uid = otherUid))
    val otherWorkflows = kept(made(wid = otherWid))
    // The one that closes, and one made after it, which is still open.
    val closed = kept(made(wid = wid))
    val later = kept(made(wid = wid, outcome = None))

    val lines = logged { fixture.expiry.releaseReplaced(closed) shouldBe true }

    // The earlier one's result of the port is gone, with the port's state, and its row.
    portTablesOf(earlier).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    KeptResults.of(earlier.eid).map(_.port) shouldBe Seq(otherPort)
    // What it keeps for the other port stays, with all else it left: it is not expired.
    (portTablesOf(earlier, otherPort) ++ keptBy(earlier) :+ consoleOf(earlier)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe true }
    }
    row(earlier).getResultsExpiredAt shouldBe null
    fixture.binariesDeleted shouldBe Nil
    fixture.revoked shouldBe Nil
    Seq(open, anothers, otherWorkflows, closed, later).foreach { left =>
      withClue(s"execution ${left.eid}: ") {
        KeptResults.of(left.eid).map(_.port) shouldBe Seq(storedPort)
        portTablesOf(left).foreach(has(_) shouldBe true)
      }
    }
    lines shouldBe Seq(
      (
        Level.INFO,
        s"Execution ${closed.eid} of workflow $wid is closed: let go of the results that a " +
          s"later execution keeps too, 1 of them, of executions ${earlier.eid}."
      )
    )
  }

  it should "let go of the closed execution's own results where a later execution was closed before it" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val earlier = kept(made(wid = wid))
    // Still open when the one made after it closes: it keeps what it keeps.
    val slow = kept(made(wid = wid, outcome = None))
    val fast = kept(made(wid = wid))

    fixture.expiry.releaseReplaced(fast) shouldBe true

    KeptResults.of(earlier.eid) shouldBe empty
    KeptResults.of(slow.eid).map(_.port) shouldBe Seq(storedPort)
    portTablesOf(slow).foreach(has(_) shouldBe true)

    // Now it closes: the newer one's result is the one that stays.
    ExecutionRecords.close(slow.eid, completed, None, endedAtMs, fromLog = true) shouldBe true
    fixture.expiry.releaseReplaced(record(slow.eid)) shouldBe true

    KeptResults.of(slow.eid) shouldBe empty
    portTablesOf(slow).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    KeptResults.of(fast.eid).map(_.port) shouldBe Seq(storedPort)
    portTablesOf(fast).foreach(has(_) shouldBe true)
    offered(wid).map(_.eid) shouldBe Some(fast.eid)
  }

  it should "keep the table of a result the closed execution reuses, and let go of the row that offered it" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    val closed = made(wid = wid)
    val reused = reuses(closed, saved)
    reused shouldBe KeptResult(closed.eid, storedPort, saved.uri, saved.rowCount)
    reused.isReused shouldBe true
    saved.isReused shouldBe false
    reusedFromOf(closed) shouldBe Some(source.eid)
    reusedFromOf(source) shouldBe None

    fixture.expiry.releaseReplaced(closed) shouldBe true

    KeptResults.of(source.eid) shouldBe empty
    KeptResults.of(closed.eid) shouldBe Seq(reused)
    // No row of the execution that wrote it names it any more, and it stays where it is.
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    // The next execution finds it in the row of the one that reused it.
    offered(wid) shouldBe Some(SavedResult(closed.eid, storedPort, saved.uri, 3L))
  }

  it should "keep a table that another execution still names, though the closed one computed the port itself" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    // Still open, and reading what the first one saved.
    val reader = made(wid = wid, outcome = None)
    reuses(reader, saved)
    val closed = kept(made(wid = wid))

    fixture.expiry.releaseReplaced(closed) shouldBe true

    KeptResults.of(source.eid) shouldBe empty
    KeptResults.of(reader.eid).map(_.uri) shouldBe Seq(saved.uri)
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
  }

  it should "let go of nothing for an execution that keeps no result, or none of a port an earlier one keeps" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val earlier = kept(made(wid = wid))
    val keepsNone = ran(made(wid = wid))
    val keepsAnother = made(wid = wid)
    portTablesOf(keepsAnother, otherPort).foreach(tableOfLines(_))
    keeps(keepsAnother, otherPort)

    logged {
      fixture.expiry.releaseReplaced(keepsNone) shouldBe true
      fixture.expiry.releaseReplaced(keepsAnother) shouldBe true
    } shouldBe Nil

    KeptResults.of(earlier.eid).map(_.port) shouldBe Seq(storedPort)
    portTablesOf(earlier).foreach(has(_) shouldBe true)
  }

  it should "take the place of a result that was never counted as well" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    // It failed before the port's operator completed: its result is not one to reuse.
    val failedBefore = ran(made(wid = wid, outcome = Some(failed)))
    keeps(failedBefore, rows = None)
    offered(wid) shouldBe None
    val closed = kept(made(wid = wid))

    fixture.expiry.releaseReplaced(closed) shouldBe true

    KeptResults.of(failedBefore.eid) shouldBe empty
    portTablesOf(failedBefore).foreach(has(_) shouldBe false)
  }

  it should "leave the results in a per-user warehouse where they are while those are disabled" in {
    val wid = freshWorkflow()
    val earlier = ran(made(wid = wid, warehouse = Some(whid)))
    val saved = keeps(earlier)
    saved.uri.toString should include(s"/wh/$warehouseName/")
    val closed = ran(made(wid = wid, warehouse = Some(whid)))
    keeps(closed)

    logged {
      new Fixture(warehousesEnabled = false).expiry.releaseReplaced(closed) shouldBe true
    } shouldBe Nil

    KeptResults.of(earlier.eid) shouldBe Seq(saved)
    portTablesOf(earlier).foreach(has(_) shouldBe true)

    new Fixture(warehousesEnabled = true).expiry.releaseReplaced(closed) shouldBe true

    KeptResults.of(earlier.eid) shouldBe empty
    portTablesOf(earlier).foreach(has(_) shouldBe false)
  }

  it should "say so and answer false when something fails, leaving the row offered to nobody, for the expiry of its execution to finish" in {
    val outage = new Outage
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    val reader = made(wid = wid)
    val reused = reuses(reader, saved)
    // The table outlives the results of the execution that wrote it, with its large binaries.
    new Fixture().expiry.expire(source.eid) shouldBe true
    val closed = kept(made(wid = wid))
    val failing = new Fixture(beforeBinaries = _ => throw outage)

    val lines = logged { failing.expiry.releaseReplaced(closed) shouldBe false }

    KeptResults.of(reader.eid) shouldBe Seq(reused.copy(rowCount = None))
    lines shouldBe Seq(
      (
        Level.WARN,
        s"The results that give way now that execution ${closed.eid} of workflow $wid is " +
          "closed could not all be let go of, so some are kept until they expire."
      )
    )

    val fixture = new Fixture()
    fixture.expiry.expire(reader.eid) shouldBe true

    KeptResults.of(reader.eid) shouldBe empty
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    fixture.binariesDeleted shouldBe Seq(source.eid, reader.eid)
  }

  "ExecutionExpiry.release" should "drop a table with the last row that names it, and not before" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    val (first, second) = (made(wid = wid), made(wid = wid))
    val firstRow = reuses(first, saved)
    // Found in the row of an execution that reuses it itself.
    val secondRow = reuses(second, firstRow)
    reusedFromOf(second) shouldBe Some(source.eid)

    fixture.expiry.release(wid, Seq(saved)) shouldBe Seq(saved)
    fixture.expiry.release(wid, Seq(firstRow)) shouldBe Seq(firstRow)

    KeptResults.of(source.eid) ++ KeptResults.of(first.eid) shouldBe empty
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })

    fixture.expiry.release(wid, Seq(secondRow)) shouldBe Seq(secondRow)

    KeptResults.of(second.eid) shouldBe empty
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    // The execution that wrote it is neither expired nor deleted: the rest of it stays.
    (keptBy(source) :+ consoleOf(source)).foreach(has(_) shouldBe true)
    fixture.binariesDeleted shouldBe Nil
  }

  it should "offer a result to no later execution from the moment it is let go of" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    offered(wid).map(_.uri) shouldBe Some(saved.uri)

    // Withdrawn, as a release withdraws it before it drops the table.
    KeptResults.withdraw(wid, Seq(saved)) shouldBe Set(saved.uri)

    offered(wid) shouldBe None
    // An execution that found it before keeps none of it: its create looks again.
    val late = made(wid = wid, outcome = None)
    val own = ResultToKeep(
      ResultTable(otherPort, resultOf(late, otherPort), OutputMode.SET_SNAPSHOT),
      Some(someKey)
    )
    KeptResults.keep(wid, late.eid, Seq(own, reusing(saved))) shouldBe false
    KeptResults.of(late.eid) shouldBe empty

    fixture.expiry.release(wid, Seq(saved))
    portTablesOf(source).foreach(has(_) shouldBe false)
  }

  // --- expiring and deleting an execution whose result another one reuses ---

  "An execution whose result a later one reuses" should "keep that result's table when its own results expire, with the large binaries its rows may point to" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    // A second port it stored, which it keeps too, and one it stored without keeping it.
    portTablesOf(source, otherPort).foreach(tableOfLines(_))
    keeps(source, otherPort)
    val unkept = portTablesOf(source, port("join", 1)).map(tableOfLines(_))
    val reader = made(wid = wid)
    val reused = reuses(reader, saved)

    val lines = logged { fixture.expiry.expire(source.eid) shouldBe true }

    // Its rows are gone, and every table it left that no row names.
    KeptResults.of(source.eid) shouldBe empty
    (portTablesOf(source, otherPort) ++ unkept :+ consoleOf(source)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe false }
    }
    // The result the reader names stays, with the port's state.
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    KeptResults.of(reader.eid) shouldBe Seq(reused)
    fixture.binariesDeleted shouldBe Nil
    fixture.revoked shouldBe Seq(source.eid)
    val after = row(source)
    after.getResultsExpiredAt shouldBe new Timestamp(expiredAtMs)
    after.getStoredBytes.longValue() shouldBe bytesOf(keptBy(source) ++ portTablesOf(source))
    lines shouldBe Seq(
      (
        Level.INFO,
        s"The results of execution ${source.eid} of workflow $wid are expired; its log, its " +
          s"statistics and the results that later executions reuse, 1 of them, hold " +
          s"${after.getStoredBytes} bytes."
      )
    )
    // Expired, it offers the result no more: the reader's row does.
    offered(wid).map(_.eid) shouldBe Some(reader.eid)

    // When the reader lets go of it, the table goes, and what was kept for it.
    fixture.expiry.expire(reader.eid) shouldBe true

    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    fixture.binariesDeleted shouldBe Seq(source.eid, reader.eid)
    keptBy(source).foreach(has(_) shouldBe true)
    hasNamespace(source) shouldBe true
    offered(wid) shouldBe None
  }

  it should "keep that table, alone in its namespace, when it is deleted, until the later one lets go of it" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    portTablesOf(source, otherPort).foreach(tableOfLines(_))
    val reader = made(wid = wid)
    val reused = reuses(reader, saved)

    val lines = logged { fixture.expiry.dropAll(source.eid) }

    (keptBy(source) ++ portTablesOf(source, otherPort) :+ consoleOf(source)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe false }
    }
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    hasNamespace(source) shouldBe true
    fixture.revoked shouldBe Seq(source.eid)
    fixture.binariesDeleted shouldBe Nil
    KeptResults.of(source.eid) shouldBe empty
    lines.map(_._2) shouldBe Seq(
      s"Dropped what execution ${source.eid} of workflow $wid kept: every table of its " +
        s"namespace execution-${source.eid} but those of the results that later executions " +
        "reuse, 1 of them."
    )

    // Its row goes, as whoever deletes an execution deletes it: the reader's row names the
    // table still, and no longer the execution that wrote it.
    getDSLContext
      .deleteFrom(WORKFLOW_EXECUTIONS)
      .where(WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(source.eid.toInt)))
      .execute() shouldBe 1
    KeptResults.of(reader.eid) shouldBe Seq(reused)
    reusedFromOf(reader) shouldBe None

    fixture.expiry.expire(reader.eid) shouldBe true

    // The last table of the deleted execution goes, and with it its namespace and its binaries.
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    hasNamespace(source) shouldBe false
    fixture.binariesDeleted shouldBe Seq(source.eid, reader.eid)
  }

  "An execution that reuses a result" should "leave the table to the execution that keeps it when it expires or is deleted itself" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    val (expiring, deleted) = (made(wid = wid), made(wid = wid))
    reuses(expiring, saved)
    reuses(deleted, saved)

    fixture.expiry.expire(expiring.eid) shouldBe true
    fixture.expiry.dropAll(deleted.eid)

    KeptResults.of(expiring.eid) ++ KeptResults.of(deleted.eid) shouldBe empty
    KeptResults.of(source.eid) shouldBe Seq(saved)
    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe true })
    hasNamespace(deleted) shouldBe false
    // Each lost its own large binaries, and the first one none.
    fixture.binariesDeleted shouldBe Seq(expiring.eid, deleted.eid)
    row(source).getResultsExpiredAt shouldBe null
    offered(wid).map(_.eid) shouldBe Some(source.eid)
  }

  it should "drop the table when it is the last to name it, as it is deleted" in {
    val fixture = new Fixture()
    val wid = freshWorkflow()
    val source = made(wid = wid)
    val saved = keeps(ran(source))
    val reader = made(wid = wid)
    reuses(reader, saved)
    // The first one's results expire: the table is the reader's alone from then on.
    fixture.expiry.expire(source.eid) shouldBe true
    portTablesOf(source).foreach(has(_) shouldBe true)
    fixture.binariesDeleted shouldBe Nil

    fixture.expiry.dropAll(reader.eid)

    portTablesOf(source).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
    fixture.binariesDeleted shouldBe Seq(source.eid, reader.eid)
    // The first one keeps its log and its statistics: it is expired, not deleted.
    keptBy(source).foreach(has(_) shouldBe true)
  }

  // --- dropAll ---

  "ExecutionExpiry.dropAll" should "leave no table of the execution, no namespace, no catalog user, no large binary and no replay log, and leave its row" in {
    val fixture = new Fixture()
    val folder = replayLog()
    val execution = ran(made(replayLog = Some(folder.toUri.toString)))
    val other = ran(made())
    // A table of a port of the execution's that only its name ties to it, and one in its
    // namespace that no name ties to it.
    val unnamed = tableOfLines(resultOf(execution, port("left-behind", 0)))
    val foreign = TableIdentifier.of(ExecutionNamespace.of(execution.eid), "made_by_no_store")
    IcebergUtil.createTable(
      IcebergCatalogInstance.getInstance(),
      ExecutionNamespace.of(execution.eid),
      foreign.name(),
      IcebergUtil.toIcebergSchema(Schema().add("line", AttributeType.STRING)),
      overrideIfExists = true
    )
    val before = row(execution)

    val logLines = logged { fixture.expiry.dropAll(execution.eid) }

    (producedBy(execution) ++ keptBy(execution) :+ unnamed).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe false }
    }
    IcebergCatalogInstance.getInstance().tableExists(foreign) shouldBe false
    hasNamespace(execution) shouldBe false
    fixture.revoked shouldBe Seq(execution.eid)
    fixture.binariesDeleted shouldBe Seq(execution.eid)
    Files.exists(folder) shouldBe false
    // The row is the caller's to delete; it no longer names the replay log, which is gone.
    val after = row(execution)
    after.getLogLocation shouldBe null
    after.setLogLocation(before.getLogLocation)
    after shouldBe before
    (producedBy(other) ++ keptBy(other)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe true }
    }
    hasNamespace(other) shouldBe true
    logLines shouldBe Seq(
      (
        Level.INFO,
        s"Dropped what execution ${execution.eid} of workflow $testWid kept: its namespace " +
          s"execution-${execution.eid}, with every table in it."
      )
    )
  }

  it should "drop what an execution made before executions kept a log left, statistics included" in {
    val fixture = new Fixture()
    val execution = made()
    val tables = ranBeforeLogs(execution)

    fixture.expiry.dropAll(execution.eid)

    tables.foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
  }

  it should "drop what an expired execution still keeps" in {
    val fixture = new Fixture()
    val execution = ran(made())
    fixture.expiry.expire(execution.eid) shouldBe true

    fixture.expiry.dropAll(execution.eid)

    keptBy(execution).foreach(uri => withClue(s"$uri: ") { has(uri) shouldBe false })
  }

  it should "drop the tables of an open execution as well" in {
    val fixture = new Fixture()
    val open = ran(made(outcome = None))

    fixture.expiry.dropAll(open.eid)

    (producedBy(open) ++ keptBy(open)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe false }
    }
  }

  it should "leave the tables of an execution in a per-user warehouse where they are while those are disabled, and end what its token can do" in {
    val fixture = new Fixture(warehousesEnabled = false)
    val folder = replayLog()
    val execution =
      ran(made(warehouse = Some(whid), replayLog = Some(folder.toUri.toString)))

    val logLines = logged { fixture.expiry.dropAll(execution.eid) }

    (producedBy(execution) ++ keptBy(execution)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe true }
    }
    // A revoke takes the catalog, not the warehouse.
    fixture.revoked shouldBe Seq(execution.eid)
    // What it keeps outside its warehouse goes with it.
    fixture.binariesDeleted shouldBe Seq(execution.eid)
    Files.exists(folder) shouldBe false
    logLines.map(_._2) shouldBe Seq(
      s"Dropped what execution ${execution.eid} of workflow $testWid kept: its tables are " +
        "left where they are, as per-user warehouses are disabled."
    )

    val enabled = new Fixture(warehousesEnabled = true)
    enabled.expiry.dropAll(execution.eid)
    (producedBy(execution) ++ keptBy(execution)).foreach { uri =>
      withClue(s"$uri: ") { has(uri) shouldBe false }
    }
    hasNamespace(execution) shouldBe false
    enabled.revoked shouldBe Seq(execution.eid)
  }

  it should "do nothing for an execution with no row" in {
    val fixture = new Fixture()

    logged { fixture.expiry.dropAll(986999L) } shouldBe Nil

    fixture.binariesDeleted shouldBe Nil
    fixture.revoked shouldBe Nil
  }

  it should "throw what fails, for the caller to keep the row" in {
    val outage = new Outage
    val failing = new Fixture(beforeBinaries = _ => throw outage)
    val execution = ran(made())

    the[Outage] thrownBy failing.expiry.dropAll(execution.eid) shouldBe outage
  }

  "ExecutionExpiry.deleteReplayLog" should "delete the folder a location names, with its files" in {
    val folder = replayLog()

    ExecutionExpiry.deleteReplayLog(folder.toUri.toString)

    Files.exists(folder) shouldBe false
  }
}
