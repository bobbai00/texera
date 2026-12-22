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

import org.apache.texera.amber.core.storage.VFSURIFactory
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.OutputPort.OutputMode
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  GlobalPortIdentity,
  PortIdentity,
  ResultTable
}
import org.apache.texera.amber.util.serde.GlobalPortIdentitySerde.SerdeOps
import org.apache.texera.dao.jooq.generated.Tables.{
  OPERATOR_PORT_EXECUTIONS,
  RESULT_VERSION,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, WorkflowExecutionStatus}
import org.apache.texera.resource.Results
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{CountDownLatch, Executors, TimeUnit}
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}

/**
  * [[KeptResults]] on real rows, in `MockTexeraDB`: which saved result a new execution finds,
  * what its rows record, that a result is kept by a new row only while it is still offered, and
  * the versions of the results a workflow keeps that its executions make. No table is made: a row
  * names one by its URI. [[ExecutionExpirySpec]] owns what lets go of rows and drops their tables.
  */
class KeptResultsSpec extends AnyFlatSpec with Matchers with BeforeAndAfterAll with MockTexeraDB {

  private val testUid = 9801
  private val otherUid = 9802
  private val otherWid = 9803
  private val nextWid = new AtomicInteger(980100)
  private val nextEid = new AtomicInteger(980500)

  private val warehouse = Some(s"user-$testUid-1")

  private val scanPort = port("scan")
  private val searchPort = port("search")

  /** The keys of the two ports, as a create computes them: 64 characters each. */
  private val scanKey = "5" * 64
  private val searchKey = "e" * 64
  private val keys = Map(scanPort -> scanKey, searchPort -> searchKey)

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    Seq(testUid, otherUid).foreach { uid =>
      val user = new User
      user.setUid(uid)
      user.setName(s"kept-results-spec-user-$uid")
      user.setEmail(s"kept-results-${UUID.randomUUID()}@example.com")
      new UserDao(getDSLContext.configuration()).insert(user)
    }
    workflow(otherWid)
  }

  override protected def afterAll(): Unit =
    try closeConnectionPool()
    finally super.afterAll()

  // --- rows ---

  private def port(operator: String, number: Int = 0): GlobalPortIdentity =
    GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(operator), "main"), PortIdentity(number))

  private def workflow(wid: Int): Int = {
    ResourceFixtures.workflow(getDSLContext, testUid, s"kept-results-spec-$wid", wid = wid)
    ResourceFixtures.workflowVersion(getDSLContext, wid, "{}")
    wid
  }

  /** A workflow of its own for a case: no other case's executions are among its executions. */
  private def freshWorkflow(): Int = workflow(nextWid.getAndIncrement())

  /** An execution of `wid` by `uid`, closed as completed unless it is to be `open`. */
  private def execution(wid: Int, uid: Int = testUid, open: Boolean = false): Long = {
    val eid = nextEid.getAndIncrement()
    val vid = getDSLContext
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(Integer.valueOf(wid)))
      .fetchOneInto(classOf[Integer])
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.EID, Integer.valueOf(eid))
      .set(WORKFLOW_EXECUTIONS.VID, vid)
      .set(WORKFLOW_EXECUTIONS.UID, Integer.valueOf(uid))
      .execute()
    if (!open) {
      ExecutionRecords.close(
        eid.toLong,
        WorkflowExecutionStatus.Completed,
        None,
        System.currentTimeMillis(),
        fromLog = true
      ) shouldBe true
    }
    eid.toLong
  }

  /** The table execution `eid` of `wid` writes the result of `port` into, in `in`. */
  private def tableOf(
      wid: Int,
      eid: Long,
      port: GlobalPortIdentity,
      in: Option[String] = None
  ): URI =
    VFSURIFactory.resultURI(
      VFSURIFactory.createPortBaseURI(WorkflowIdentity(wid), ExecutionIdentity(eid), port, in)
    )

  /** A result execution `eid` computes itself, as its create records it. */
  private def computed(
      wid: Int,
      eid: Long,
      port: GlobalPortIdentity,
      key: Option[String],
      in: Option[String] = None
  ): ResultToKeep =
    ResultToKeep(ResultTable(port, tableOf(wid, eid, port, in), OutputMode.SET_SNAPSHOT), key)

  /**
    * Records that execution `eid` of `wid` keeps a result of `port` it computed, under the
    * port's key in `keys`, with `rows` rows, or uncounted.
    */
  private def saved(
      wid: Int,
      eid: Long,
      port: GlobalPortIdentity = searchPort,
      rows: Option[Long] = Some(7L),
      key: Option[String] = None,
      in: Option[String] = None
  ): KeptResult = {
    KeptResults.keep(
      wid,
      eid,
      Seq(computed(wid, eid, port, key.orElse(keys.get(port)), in))
    ) shouldBe true
    rows.foreach(count => KeptResults.count(eid, Map(port -> count)) shouldBe 1)
    KeptResults.of(eid).find(_.port == port).get
  }

  private def found(saved: KeptResult): SavedResult =
    SavedResult(saved.eid, saved.port, saved.uri, saved.rowCount.get)

  /** What a row holds beside what a [[KeptResult]] shows: its key, its mode, and its writer. */
  private def columnsOf(eid: Long, port: GlobalPortIdentity): (String, String, Option[Long]) = {
    val row = getDSLContext
      .select(
        OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH,
        OPERATOR_PORT_EXECUTIONS.OUTPUT_MODE,
        OPERATOR_PORT_EXECUTIONS.REUSED_FROM
      )
      .from(OPERATOR_PORT_EXECUTIONS)
      .where(
        OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID
          .eq(Integer.valueOf(eid.toInt))
          .and(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID.eq(port.serializeAsString))
      )
      .fetchOne()
    (row.value1(), row.value2().getLiteral, Option(row.value3()).map(_.longValue()))
  }

  private def find(
      wid: Int,
      uid: Int = testUid,
      in: Option[String] = None,
      before: Option[Long] = None,
      keys: Map[GlobalPortIdentity, String] = keys
  ): Map[GlobalPortIdentity, SavedResult] = KeptResults.find(wid, uid, in, before, keys)

  // --- find ---

  "KeptResults.find" should "find, for each port, the newest counted result of the port's key that an earlier execution of the workflow by the user keeps" in {
    val wid = freshWorkflow()
    val Seq(first, second, third) = (1 to 3).map(_ => execution(wid))
    val firstSearch = saved(wid, first)
    val secondSearch = saved(wid, second, rows = Some(0L))
    saved(wid, third)
    val firstScan = saved(wid, first, scanPort, rows = Some(40L))

    // The newest before the third: the second's search, though it holds no row, and the scan
    // only the first keeps.
    find(wid, before = Some(third)) shouldBe Map(
      searchPort -> SavedResult(second, searchPort, secondSearch.uri, 0L),
      scanPort -> SavedResult(first, scanPort, firstScan.uri, 40L)
    )
    find(wid, before = Some(second)) shouldBe Map(
      searchPort -> found(firstSearch),
      scanPort -> found(firstScan)
    )
    // An execution reuses nothing of itself, nor of a later one.
    find(wid, before = Some(first)) shouldBe empty
    // A port the plan has no key of is not looked for.
    find(wid, before = Some(third), keys = Map(scanPort -> scanKey)).keySet shouldBe Set(scanPort)
    find(wid, keys = Map.empty) shouldBe empty
  }

  it should "name the result as a plan reads it: by the location its result and state hang off" in {
    val wid = freshWorkflow()
    val eid = execution(wid)
    val result = saved(wid, eid)

    find(wid)(searchPort).cached shouldBe CachedResult(
      VFSURIFactory.createPortBaseURI(WorkflowIdentity(wid), ExecutionIdentity(eid), searchPort),
      Some(7L)
    )
    VFSURIFactory.resultURI(find(wid)(searchPort).cached.storageUri) shouldBe result.uri
  }

  it should "find no result under another key, nor the key of another port" in {
    val wid = freshWorkflow()
    val eid = execution(wid)
    saved(wid, eid)

    find(wid, keys = Map(searchPort -> scanKey)) shouldBe empty
    find(wid, keys = Map(scanPort -> searchKey)) shouldBe empty
    find(wid, keys = Map(port("search", 1) -> searchKey)) shouldBe empty
    find(wid, keys = Map(searchPort -> searchKey)).keySet shouldBe Set(searchPort)
  }

  it should "find no result that was never counted, and none that has no key" in {
    val wid = freshWorkflow()
    val counted = execution(wid)
    val kept = saved(wid, counted)
    // Newer: one whose operator never completed, and one of a plan whose results are not reused.
    saved(wid, execution(wid), rows = None)
    val keyless = execution(wid)
    KeptResults.keep(wid, keyless, Seq(computed(wid, keyless, searchPort, None))) shouldBe true
    KeptResults.count(keyless, Map(searchPort -> 3L)) shouldBe 1

    find(wid) shouldBe Map(searchPort -> found(kept))
  }

  it should "find no result of an execution whose results are expired" in {
    val wid = freshWorkflow()
    val older = execution(wid)
    val kept = saved(wid, older)
    val expired = execution(wid)
    saved(wid, expired)
    ExecutionRecords.expire(expired, System.currentTimeMillis(), 0L, None) shouldBe true

    find(wid) shouldBe Map(searchPort -> found(kept))
  }

  it should "find another user's results for nobody, whoever may read the workflow" in {
    val wid = freshWorkflow()
    val others = execution(wid, uid = otherUid)
    val othersResult = saved(wid, others)

    find(wid) shouldBe empty
    find(wid, uid = otherUid) shouldBe Map(searchPort -> found(othersResult))

    // The user's own older result is found past the other user's newer one.
    val wid2 = freshWorkflow()
    val own = saved(wid2, execution(wid2))
    saved(wid2, execution(wid2, uid = otherUid))
    find(wid2) shouldBe Map(searchPort -> found(own))
  }

  it should "find no result of another workflow, though its key is the same" in {
    val wid = freshWorkflow()
    saved(otherWid, execution(otherWid))

    find(wid) shouldBe empty
    find(otherWid).keySet shouldBe Set(searchPort)
  }

  it should "find only a result stored in the warehouse the execution writes into" in {
    val wid = freshWorkflow()
    val inDefault = saved(wid, execution(wid))
    val inWarehouse = saved(wid, execution(wid), in = warehouse)
    inWarehouse.uri.toString should include(s"/wh/${warehouse.get}/")

    find(wid, in = None) shouldBe Map(searchPort -> found(inDefault))
    find(wid, in = warehouse) shouldBe Map(searchPort -> found(inWarehouse))
    find(wid, in = Some("user-9801-2")) shouldBe empty
  }

  it should "pass over a row that names no result table of the port" in {
    val wid = freshWorkflow()
    val kept = saved(wid, execution(wid))
    // Newer rows of the key: the state of the port, another port's result, another workflow's
    // table, and no table of the lake at all.
    val odd = Seq(
      VFSURIFactory.stateURI(VFSURIFactory.portBaseOf(kept.uri)).toString,
      tableOf(wid, kept.eid, scanPort).toString,
      tableOf(otherWid, kept.eid, searchPort).toString,
      "s3://elsewhere/results/search",
      "not a uri"
    )
    odd.foreach { uri =>
      getDSLContext
        .insertInto(OPERATOR_PORT_EXECUTIONS)
        .set(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID, Integer.valueOf(execution(wid).toInt))
        .set(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID, searchPort.serializeAsString)
        .set(OPERATOR_PORT_EXECUTIONS.RESULT_URI, uri)
        .set(OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH, searchKey)
        .set(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT, java.lang.Long.valueOf(1L))
        .execute() shouldBe 1
    }

    find(wid) shouldBe Map(searchPort -> found(kept))
  }

  // --- keep ---

  "KeptResults.keep" should "record a result the execution computes with its key and its output mode, uncounted" in {
    val wid = freshWorkflow()
    val eid = execution(wid, open = true)

    KeptResults.keep(
      wid,
      eid,
      Seq(
        computed(wid, eid, searchPort, Some(searchKey)),
        ResultToKeep(
          ResultTable(scanPort, tableOf(wid, eid, scanPort), OutputMode.SINGLE_SNAPSHOT),
          keyHash = None
        )
      )
    ) shouldBe true

    KeptResults.of(eid) shouldBe Seq(
      KeptResult(eid, scanPort, tableOf(wid, eid, scanPort), None),
      KeptResult(eid, searchPort, tableOf(wid, eid, searchPort), None)
    )
    KeptResults.of(eid).map(_.isReused) shouldBe Seq(false, false)
    columnsOf(eid, searchPort) shouldBe ((searchKey, "SET_SNAPSHOT", None))
    columnsOf(eid, scanPort) shouldBe ((null, "SINGLE_SNAPSHOT", None))
    // Nothing of it is offered until it is counted.
    find(wid) shouldBe empty
  }

  it should "record a result the execution reuses by the saved one's table, with its count and the execution that wrote it" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    val written = saved(wid, writer)
    val (reader, next) = (execution(wid), execution(wid, open = true))

    KeptResults.keep(
      wid,
      reader,
      Seq(ResultToKeep.reusing(found(written), OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true

    val reused = KeptResult(reader, searchPort, written.uri, Some(7L))
    KeptResults.of(reader) shouldBe Seq(reused)
    reused.isReused shouldBe true
    reused.writer shouldBe writer
    columnsOf(reader, searchPort) shouldBe ((searchKey, "SET_SNAPSHOT", Some(writer)))
    // The newest row that offers the result is the reader's, and a later execution that finds it
    // there still records the execution that wrote the table.
    find(wid) shouldBe Map(searchPort -> SavedResult(reader, searchPort, written.uri, 7L))
    KeptResults.keep(
      wid,
      next,
      Seq(ResultToKeep.reusing(find(wid)(searchPort), OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true
    columnsOf(next, searchPort)._3 shouldBe Some(writer)
  }

  it should "name no writer for a table whose execution has no row any more" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    val written = saved(wid, writer)
    val reader = execution(wid)
    KeptResults.keep(
      wid,
      reader,
      Seq(ResultToKeep.reusing(found(written), OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true
    columnsOf(reader, searchPort)._3 shouldBe Some(writer)

    // The writer is deleted: its rows go with it, and the reader's row names the table still.
    getDSLContext
      .deleteFrom(WORKFLOW_EXECUTIONS)
      .where(WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(writer.toInt)))
      .execute() shouldBe 1
    KeptResults.of(writer) shouldBe empty
    KeptResults.of(reader).map(_.uri) shouldBe Seq(written.uri)
    columnsOf(reader, searchPort)._3 shouldBe None

    val later = execution(wid, open = true)
    KeptResults.keep(
      wid,
      later,
      Seq(ResultToKeep.reusing(find(wid)(searchPort), OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true
    KeptResults.of(later).map(_.uri) shouldBe Seq(written.uri)
    columnsOf(later, searchPort)._3 shouldBe None
  }

  it should "record nothing, and say so, when a saved result is offered no more" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    val written = saved(wid, writer)
    val reusing = ResultToKeep.reusing(found(written), OutputMode.SET_SNAPSHOT, Some(searchKey))
    def recordedBy(reader: Long): Boolean = {
      val own = computed(wid, reader, scanPort, Some(scanKey))
      val recorded = KeptResults.keep(wid, reader, Seq(own, reusing))
      if (!recorded) KeptResults.of(reader) shouldBe empty
      recorded
    }

    // Withdrawn: whoever let go of it is about to drop its table.
    KeptResults.withdraw(wid, Seq(written)) shouldBe Set(written.uri)
    recordedBy(execution(wid, open = true)) shouldBe false

    // Its row gone.
    KeptResults.delete(Seq(written))
    recordedBy(execution(wid, open = true)) shouldBe false

    // Its row naming another table than the one that was found.
    val again = saved(wid, writer, in = warehouse)
    again.uri should not be written.uri
    recordedBy(execution(wid, open = true)) shouldBe false
  }

  it should "refuse a result that reuses a saved one and names another table, or another port" in {
    val wid = freshWorkflow()
    val written = saved(wid, execution(wid))
    val reader = execution(wid, open = true)

    an[IllegalArgumentException] should be thrownBy
      ResultToKeep(
        ResultTable(searchPort, tableOf(wid, reader, searchPort), OutputMode.SET_SNAPSHOT),
        Some(searchKey),
        reused = Some(found(written))
      )
    an[IllegalArgumentException] should be thrownBy
      ResultToKeep(
        ResultTable(scanPort, written.uri, OutputMode.SET_SNAPSHOT),
        Some(scanKey),
        reused = Some(found(written))
      )
  }

  // --- count ---

  "KeptResults.count" should "count a result once, and from then on offer it" in {
    val wid = freshWorkflow()
    val eid = execution(wid)
    saved(wid, eid, rows = None)
    saved(wid, eid, scanPort, rows = None)
    find(wid) shouldBe empty

    KeptResults.count(eid, Map(searchPort -> 12L)) shouldBe 1

    KeptResults.of(eid).map(kept => kept.port -> kept.rowCount) shouldBe
      Seq(scanPort -> None, searchPort -> Some(12L))
    find(wid).view.mapValues(_.rowCount).toMap shouldBe Map(searchPort -> 12L)

    // A result that has a count keeps it; a port the execution keeps no result of has none.
    KeptResults.count(eid, Map(searchPort -> 99L, port("join") -> 1L)) shouldBe 0
    KeptResults.count(eid, Map(searchPort -> 99L, scanPort -> 0L)) shouldBe 1
    KeptResults.of(eid).map(_.rowCount) shouldBe Seq(Some(0L), Some(12L))
    KeptResults.count(eid, Map.empty) shouldBe 0
  }

  // --- withdraw, delete, named ---

  "KeptResults.withdraw" should "stop offering the results, and say which of their tables no other row names" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    val (search, scan) = (saved(wid, writer), saved(wid, writer, scanPort))
    val reader = execution(wid)
    KeptResults.keep(
      wid,
      reader,
      Seq(ResultToKeep.reusing(found(search), OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true
    KeptResults.named(Set(search.uri, scan.uri, tableOf(wid, reader, searchPort))) shouldBe
      Set(search.uri, scan.uri)

    // The search table is the reader's too: only the scan's is named by nothing else.
    KeptResults.withdraw(wid, Seq(search, scan)) shouldBe Set(scan.uri)

    KeptResults.of(writer).map(_.rowCount) shouldBe Seq(None, None)
    find(wid) shouldBe Map(searchPort -> SavedResult(reader, searchPort, search.uri, 7L))

    KeptResults.delete(Seq(search, scan))

    KeptResults.of(writer) shouldBe empty
    KeptResults.named(Set(search.uri, scan.uri)) shouldBe Set(search.uri)
    // The last row that names it.
    val readers = KeptResults.of(reader)
    KeptResults.withdraw(wid, readers) shouldBe Set(search.uri)
    KeptResults.delete(readers)
    KeptResults.named(Set(search.uri, scan.uri)) shouldBe empty
    KeptResults.withdraw(wid, Nil) shouldBe empty
    KeptResults.named(Set.empty) shouldBe empty
  }

  it should "never find a table unnamed that an execution has just recorded, however the two race" in {
    val wid = freshWorkflow()
    val pool = Executors.newFixedThreadPool(8)
    implicit val threads: ExecutionContext = ExecutionContext.fromExecutor(pool)
    try {
      val races = (1 to 24).map { _ =>
        val written = saved(wid, execution(wid))
        val reader = execution(wid, open = true)
        val go = new CountDownLatch(1)
        val kept = Future {
          go.await(30, TimeUnit.SECONDS)
          KeptResults.keep(
            wid,
            reader,
            Seq(ResultToKeep.reusing(found(written), OutputMode.SET_SNAPSHOT, Some(searchKey)))
          )
        }
        val unnamed = Future {
          go.await(30, TimeUnit.SECONDS)
          KeptResults.withdraw(wid, Seq(written))
        }
        go.countDown()
        (written, reader, Await.result(kept, 60.seconds), Await.result(unnamed, 60.seconds))
      }

      races.foreach {
        case (written, reader, kept, unnamed) =>
          withClue(s"the result of execution ${written.eid}, read by execution $reader: ") {
            // Either the reader's row names the table, which then stays, or the table is
            // unnamed, to be dropped, and the reader records nothing.
            kept shouldBe !unnamed.contains(written.uri)
            KeptResults.of(reader).map(_.uri) shouldBe (if (kept) Seq(written.uri) else Nil)
          }
      }
    } finally pool.shutdownNow()
  }

  // --- versions of the results a workflow keeps ---

  private val columns = Seq(Results.Column("region", "string"), Results.Column("spots", "long"))

  private def keptSearch(wid: Int): Results.KeptAs =
    Results.KeptAs("search:output-0", "Search", Set(Integer.valueOf(wid)))

  /** Keeps what `eid` computed of the search, which its workflow keeps, under `key`, counted. */
  private def computedKept(wid: Int, eid: Long, key: String = searchKey, rows: Long = 7L): Unit = {
    KeptResults.keep(
      wid,
      eid,
      Seq(computed(wid, eid, searchPort, Some(key)).copy(keptAs = Some(keptSearch(wid))))
    ) shouldBe true
    KeptResults.count(eid, Map(searchPort -> rows)) shouldBe 1
  }

  private def versionsOf(eid: Long): Seq[Results.Version] =
    KeptResults.recordVersions(ExecutionRecords.find(eid).get, _ => Some(columns))

  "KeptResults.recordVersions" should "keep a counted result its workflow keeps as a version, once for each key" in {
    val wid = freshWorkflow()
    val first = execution(wid)
    computedKept(wid, first)
    val Seq(version) = versionsOf(first)
    (version.vno, version.uri, version.rowCount, version.columns) shouldBe
      ((1, tableOf(wid, first, searchPort), 7L, columns))
    (version.eid, version.creator, version.keyHash) shouldBe
      ((Some(Integer.valueOf(first.toInt)), Integer.valueOf(testUid), Some(searchKey)))
    Results.find(getDSLContext, Integer.valueOf(wid), "search:output-0") shouldBe Some(version.rid)

    // Another user's run that reuses it keeps the same version; a new key makes the next one.
    val reader = execution(wid, otherUid)
    KeptResults.keep(
      wid,
      reader,
      Seq(
        ResultToKeep.reusing(
          find(wid, otherUid)(searchPort),
          OutputMode.SET_SNAPSHOT,
          Some(searchKey),
          Some(keptSearch(wid))
        )
      )
    ) shouldBe true
    versionsOf(reader) shouldBe Seq(version)
    val changed = execution(wid)
    computedKept(wid, changed, key = "f" * 64, rows = 3L)
    versionsOf(changed).map(version => (version.vno, version.rowCount)) shouldBe Seq((2, 3L))
  }

  it should "keep nothing of a result that is not counted, that the workflow does not keep, or that has no table" in {
    val wid = freshWorkflow()
    val uncounted = execution(wid)
    KeptResults.keep(
      wid,
      uncounted,
      Seq(
        computed(wid, uncounted, searchPort, Some(searchKey)).copy(keptAs = Some(keptSearch(wid)))
      )
    ) shouldBe true
    versionsOf(uncounted) shouldBe empty
    val notKept = execution(wid)
    saved(wid, notKept)
    versionsOf(notKept) shouldBe empty
    val noTable = execution(wid)
    computedKept(wid, noTable)
    KeptResults.recordVersions(ExecutionRecords.find(noTable).get, _ => None) shouldBe empty
    Results.find(getDSLContext, Integer.valueOf(wid), "search:output-0") shouldBe None
  }

  "KeptResults.find" should "find a version of a result the workflow keeps for whoever runs it, where no row of theirs has the key" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    computedKept(wid, writer)
    val Seq(version) = versionsOf(writer)
    val ofVersion = SavedResult(writer, searchPort, version.uri, 7L, Some(version))

    find(wid, otherUid) shouldBe Map(searchPort -> ofVersion)
    // Not for an execution created before the one that wrote it.
    find(wid, otherUid, before = Some(writer)) shouldBe empty
    // Whatever warehouse the execution writes into: the version's table stays where its run
    // wrote it, and the execution is let read it there. Not under another key.
    find(wid, otherUid, in = warehouse) shouldBe Map(searchPort -> ofVersion)
    find(wid, otherUid, keys = Map(searchPort -> scanKey)) shouldBe empty
    // A row of the user's own with the key comes first.
    val own = execution(wid, otherUid)
    val ownSearch = saved(wid, own, key = Some(searchKey))
    find(wid, otherUid) shouldBe Map(searchPort -> found(ownSearch))
    // The result of the version is the one the workflow keeps, not the writer's row: once that
    // row is let go of, the version still offers it.
    KeptResults.withdraw(wid, KeptResults.of(writer)) shouldBe empty
    find(wid) shouldBe Map(searchPort -> ofVersion)
  }

  it should "find a row of the user's own that read a version, wherever the version's table is" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    computedKept(wid, writer)
    val Seq(version) = versionsOf(writer)
    val reader = execution(wid, otherUid)
    val ofVersion = find(wid, otherUid)(searchPort)
    KeptResults.keep(
      wid,
      reader,
      Seq(ResultToKeep.reusing(ofVersion, OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true

    // The version's table is not in the warehouse the reader's next execution writes into, and
    // that execution reads it as the reader's own, as it would read the version.
    find(wid, otherUid, in = warehouse) shouldBe
      Map(searchPort -> SavedResult(reader, searchPort, version.uri, 7L))
  }

  "KeptResults.versionsWith" should "find, for each port, the newest version of a result the workflow keeps that has the port's key" in {
    val wid = freshWorkflow()
    val first = execution(wid)
    computedKept(wid, first)
    val Seq(older) = versionsOf(first)
    val changed = execution(wid)
    computedKept(wid, changed, key = "f" * 64, rows = 3L)
    val Seq(newer) = versionsOf(changed)

    KeptResults.versionsWith(wid, Map(searchPort -> searchKey)) shouldBe Map(searchPort -> older)
    KeptResults.versionsWith(wid, Map(searchPort -> "f" * 64)) shouldBe Map(searchPort -> newer)
    // None under a key no version has, nor for another port with the key, nor in another workflow.
    KeptResults.versionsWith(wid, Map(searchPort -> scanKey)) shouldBe empty
    KeptResults.versionsWith(wid, Map(scanPort -> searchKey)) shouldBe empty
    KeptResults.versionsWith(freshWorkflow(), Map(searchPort -> searchKey)) shouldBe empty
    KeptResults.versionsWith(wid, Map.empty) shouldBe empty
  }

  "KeptResults.keep" should "record a result that reuses a version while the version is there" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    computedKept(wid, writer)
    versionsOf(writer)
    val ofVersion = find(wid, otherUid)(searchPort)
    KeptResults.keep(
      wid,
      execution(wid, otherUid),
      Seq(ResultToKeep.reusing(ofVersion, OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe true
    getDSLContext
      .deleteFrom(RESULT_VERSION)
      .where(RESULT_VERSION.RID.eq(ofVersion.version.get.rid))
      .execute()
    KeptResults.keep(
      wid,
      execution(wid, otherUid),
      Seq(ResultToKeep.reusing(ofVersion, OutputMode.SET_SNAPSHOT, Some(searchKey)))
    ) shouldBe false
  }

  "KeptResults.withdraw" should "never find unnamed a table that a version names" in {
    val wid = freshWorkflow()
    val writer = execution(wid)
    computedKept(wid, writer)
    val Seq(version) = versionsOf(writer)
    val rows = KeptResults.of(writer)
    KeptResults.withdraw(wid, rows) shouldBe empty
    KeptResults.delete(rows)
    KeptResults.named(Set(version.uri, tableOf(wid, writer, scanPort))) shouldBe Set(version.uri)
  }
}
