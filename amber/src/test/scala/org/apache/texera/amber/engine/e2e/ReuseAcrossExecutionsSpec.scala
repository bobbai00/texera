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

package org.apache.texera.amber.engine.e2e

import com.twitter.util.{Await, Duration, Promise, Return, Throw}
import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.storage.{DocumentFactory, ExecutionTables, VFSURIFactory}
import org.apache.texera.amber.core.tuple.Tuple
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.cache.CacheKeyUtil
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  ExecutionPlan,
  GlobalPortIdentity,
  PhysicalPlanCodec,
  PortIdentity,
  WorkflowContext
}
import org.apache.texera.amber.engine.architecture.coordinator.{
  ExecutionStateUpdate,
  ExecutionStatsUpdate,
  FatalError,
  OperatorPortResultUriAvailable,
  WorkerAssignmentUpdate,
  Workflow
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.EmptyRequest
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState.COMPLETED
import org.apache.texera.amber.engine.architecture.scheduling.ResultReuse
import org.apache.texera.amber.engine.common.client.AmberClient
import org.apache.texera.amber.engine.common.executionruntimestate.OperatorMetrics
import org.apache.texera.amber.operator.{FixtureInputs, LogicalOp, TestOperators}
import org.apache.texera.common.compiler.PlanToRun
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.web.service.WorkflowExecutionService
import org.apache.texera.web.service.execution.ExecutionStart
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * Executions of one workflow, one after another, on the engine alone: each is planned as the
  * Dashboard service plans it, with the saved results of the executions before it found by the
  * keys of its ports ([[CacheKeyUtil]]) and those it reads written into its plan
  * ([[ResultReuse]]), and its plan's text is read and executed as a computing unit reads and
  * executes it. What an execution saved is what its engine stored for the ports the workflow
  * keeps, counted as the Dashboard service counts it when the execution closes.
  *
  * The executions have ids of their own, in the order they are made, and no database.
  */
class ReuseAcrossExecutionsSpec
    extends RetryingE2ESpec("ReuseAcrossExecutionsSpec", specId = 9)
    with Matchers {

  private val workflowId = WorkflowIdentity(specId.toLong)
  private val nextEid = new AtomicLong(9100L)
  private val madeEids = ConcurrentHashMap.newKeySet[Long]()

  private val scanPort = port("scan")
  private val searchPort = port("search")

  override def afterAll(): Unit =
    try madeEids.asScala.foreach(eid => Try(TestUtils.dropExecutionNamespace(eid)))
    finally super.afterAll()

  private def port(operator: String): GlobalPortIdentity =
    GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(operator), "main"), PortIdentity())

  // --- workflows ---

  private def named[T <: LogicalOp](op: T, id: String): T = {
    op.setOperatorId(id)
    op
  }

  /** `ops`, each sending what it makes to the next. */
  private def chain(ops: LogicalOp*): LogicalPlanPojo = {
    val ids = ops.map(_.operatorIdentifier).toList
    LogicalPlanPojo(
      ops.toList,
      ids.zip(ids.drop(1)).map {
        case (from, to) => LogicalLink(from, PortIdentity(), to, PortIdentity())
      },
      List.empty,
      List.empty
    )
  }

  /** A scan of a fixture file, then a search of its regions for `keyword`. */
  private def searched(keyword: String = "Asia"): LogicalPlanPojo =
    chain(
      named(TestOperators.smallCsvScanOpDesc(), "scan"),
      named(TestOperators.keywordSearchOpDesc("Region", keyword), "search")
    )

  /** [[searched]], then a search of what it finds for the sales made online. */
  private def searchedThenOnline(): LogicalPlanPojo =
    chain(
      named(TestOperators.smallCsvScanOpDesc(), "scan"),
      named(TestOperators.keywordSearchOpDesc("Region", "Asia"), "search"),
      named(TestOperators.keywordSearchOpDesc("Sales Channel", "Online"), "online")
    )

  // --- executions ---

  /**
    * An execution, as its engine told the client of it.
    *
    * @param keys    the key of each output port of its plan
    * @param read    the saved results its plan had it read
    * @param workers the workers the engine started, by logical operator
    * @param stats   what each logical operator reported last
    * @param results where the result of each port the workflow keeps is
    * @param saved   those results as a later execution finds them: by port, with the rows
    *                counted
    */
  private case class Executed(
      eid: Long,
      keys: Map[GlobalPortIdentity, String],
      read: Map[GlobalPortIdentity, CachedResult],
      workers: Map[String, Seq[String]],
      stats: Map[String, OperatorMetrics],
      results: Map[GlobalPortIdentity, URI],
      saved: Map[GlobalPortIdentity, CachedResult]
  ) {

    /** The rows of the result of `port`, in the order its table holds them. */
    def rows(port: GlobalPortIdentity): List[Tuple] =
      DocumentFactory
        .openDocument(results(port))
        ._1
        .asInstanceOf[VirtualDocument[Tuple]]
        .get()
        .toList
  }

  /**
    * Executes `logicalPlan` as the next execution of the workflow, after `earlier`, whose saved
    * results it may read: the newest one of each port whose key is the port's in this plan.
    */
  private def executed(logicalPlan: LogicalPlanPojo, earlier: Seq[Executed] = Nil): Executed = {
    val eid = nextEid.incrementAndGet()
    val context = new WorkflowContext(workflowId, ExecutionIdentity(eid))

    // The Dashboard service's side: the plan, its keys, and the saved results it reads.
    val unlinked = PhysicalPlanCodec.decodeUnlinked(
      PhysicalPlanCodec.fromJson(PlanToRun.make(context, TestUtils.fixtureBindings, logicalPlan))
    )
    val keys = CacheKeyUtil.computeCacheKeys(unlinked.plan).map {
      case (port, key) => port -> key.hash
    }
    val found = keys.flatMap {
      case (port, key) =>
        earlier.reverseIterator
          .find(before => before.saved.contains(port) && before.keys.get(port).contains(key))
          .map(before => port -> before.saved(port))
    }
    val reuse = ResultReuse.of(unlinked.context, unlinked.plan, found)
    unlinked.context.matchedResults = reuse.read
    val text = PhysicalPlanCodec.toJson(
      PhysicalPlanCodec.encode(
        ExecutionPlan(unlinked.context, unlinked.plan.linkedBy(FixtureInputs.linker))
      )
    )

    // The computing unit's side: it checks the plan's text, and executes what it reads.
    val plan = ExecutionStart
      .check(text, uid = 1, System.currentTimeMillis(), warehousesEnabled = false, None)
      .fold(refusal => fail(s"the unit refuses the plan of execution $eid: $refusal"), identity)
    val workflow = Workflow(
      plan.context,
      WorkflowExecutionService.mountedUnder(plan.plan, Some(TestUtils.fixtureUnitMountRoot))
    )
    TestUtils.makeExecutionNamespace(eid)
    madeEids.add(eid)

    val completion = Promise[Unit]()
    val workers = new ConcurrentHashMap[String, Seq[String]]()
    val stats = new ConcurrentHashMap[String, OperatorMetrics]()
    val results = new ConcurrentHashMap[GlobalPortIdentity, URI]()
    val client = new AmberClient(
      system,
      workflow.context,
      workflow.physicalPlan,
      TestUtils.readingFixtureLinks(),
      failure => completion.updateIfEmpty(Throw(failure))
    )
    try {
      client.registerCallback[FatalError](event => completion.updateIfEmpty(Throw(event.e)))
      client.registerCallback[WorkerAssignmentUpdate](
        _.workerMapping.foreach { case (operator, ids) => workers.put(operator, ids) }
      )
      client.registerCallback[ExecutionStatsUpdate](
        _.operatorMetrics.foreach { case (operator, metrics) => stats.put(operator, metrics) }
      )
      client.registerCallback[OperatorPortResultUriAvailable](event =>
        results.put(event.globalPortId, event.uri)
      )
      client.registerCallback[ExecutionStateUpdate](event =>
        if (event.state == COMPLETED) completion.updateIfEmpty(Return(()))
      )
      Await.result(client.coordinatorInterface.startWorkflow(EmptyRequest(), ()))
      Await.result(completion, Duration.fromMinutes(1))
    } finally client.shutdown()

    // What the Dashboard service records when the execution closes: the rows of each result
    // the workflow keeps. One the execution read is the saved one it was handed.
    val kept = plan.context.workflowSettings.outputPortsNeedingStorage
      .map(port => port -> results.asScala.getOrElse(port, fail(s"no result of $port was told")))
      .toMap
    val saved = kept.map {
      case (port, uri) =>
        port -> reuse.read.getOrElse(
          port,
          CachedResult(VFSURIFactory.portBaseOf(uri), ExecutionTables.rowCount(uri))
        )
    }
    Executed(eid, keys, reuse.read, workers.asScala.toMap, stats.asScala.toMap, kept, saved)
  }

  private def asMultiset(rows: List[Tuple]): List[String] = rows.map(_.toString).sorted

  // --- the cases ---

  "An execution of an unchanged workflow" should "start no worker, and answer the rows the execution before it saved" in {
    val first = executed(searched())
    // Nothing is saved before it: it executes both operators, and stores what the search finds.
    first.read shouldBe empty
    first.workers.keySet shouldBe Set("scan", "search")
    first.stats.values.map(_.reusedFromCache).toSet shouldBe Set(false)
    first.results.keySet shouldBe Set(searchPort)
    val rows = first.rows(searchPort)
    rows should not be empty
    first.saved shouldBe Map(
      searchPort -> CachedResult(
        VFSURIFactory.createPortBaseURI(workflowId, ExecutionIdentity(first.eid), searchPort),
        Some(rows.size.toLong)
      )
    )

    val second = executed(searched(), earlier = Seq(first))

    // Another execution, in another namespace, with links of its own: the keys are the same.
    second.eid should be > first.eid
    second.keys shouldBe first.keys
    second.keys.keySet shouldBe Set(scanPort, searchPort)
    second.read shouldBe first.saved
    // No operator was executed: none was given a worker, and each stands as completed, reused, with
    // the rows that were saved.
    second.workers shouldBe empty
    second.stats.keySet shouldBe Set("scan", "search")
    second.stats.foreach {
      case (operator, metrics) =>
        withClue(s"$operator: ") {
          metrics.operatorState shouldBe COMPLETED
          metrics.reusedFromCache shouldBe true
          metrics.operatorStatistics.numWorkers shouldBe 0
          metrics.operatorStatistics.inputMetrics shouldBe empty
        }
    }
    second.stats("search").operatorStatistics.outputMetrics.map(_.tupleMetrics.count) shouldBe
      Seq(rows.size.toLong)
    second.stats("scan").operatorStatistics.outputMetrics shouldBe empty
    // Its result is the table the first wrote: the same rows, and none written again.
    second.results shouldBe first.results
    second.rows(searchPort) shouldBe rows
    ExecutionTables.portTables(workflowId, ExecutionIdentity(second.eid), None) shouldBe empty
    second.saved shouldBe first.saved
  }

  "An execution of a workflow with one operator appended" should "execute that operator alone, on the rows the execution before it saved" in {
    val first = executed(searched())
    val onlinePort = port("online")

    val appended = executed(searchedThenOnline(), earlier = Seq(first))

    // What is upstream of the new operator is unchanged, and so are its keys.
    appended.keys(scanPort) shouldBe first.keys(scanPort)
    appended.keys(searchPort) shouldBe first.keys(searchPort)
    appended.read shouldBe first.saved
    // The new operator alone was given a worker; the two before it stand as reused.
    appended.workers.keySet shouldBe Set("online")
    Seq("scan", "search").foreach { operator =>
      withClue(s"$operator: ") {
        appended.stats(operator).operatorState shouldBe COMPLETED
        appended.stats(operator).reusedFromCache shouldBe true
        appended.stats(operator).operatorStatistics.numWorkers shouldBe 0
      }
    }
    appended.stats("online").reusedFromCache shouldBe false
    // Only its own result was written, in its own namespace.
    appended.results.keySet shouldBe Set(onlinePort)
    ExecutionTables
      .portTables(workflowId, ExecutionIdentity(appended.eid), None)
      .map(ExecutionTables.resultOf)
      .toSet shouldBe Set(appended.results(onlinePort))

    // The same rows as an execution that computes everything.
    val computed = executed(searchedThenOnline())
    computed.read shouldBe empty
    computed.workers.keySet shouldBe Set("scan", "search", "online")
    val rows = appended.rows(onlinePort)
    rows should not be empty
    rows.size should be < first.rows(searchPort).size
    asMultiset(rows) shouldBe asMultiset(computed.rows(onlinePort))
    // And the same keys, whether or not what is upstream was executed.
    computed.keys shouldBe appended.keys

    // Executed again, the appended workflow reads its own last result, and executes nothing.
    val again = executed(searchedThenOnline(), earlier = Seq(first, appended))
    again.read.keySet shouldBe Set(onlinePort)
    again.workers shouldBe empty
    again.rows(onlinePort) shouldBe rows
  }

  "An execution of a workflow whose upstream changed" should "read no saved result of what is downstream of the change, and compute it" in {
    val first = executed(searched())

    val changed = executed(searched(keyword = "Europe"), earlier = Seq(first))

    // The scan is as it was, and the search is another: so is its key.
    changed.keys(scanPort) shouldBe first.keys(scanPort)
    changed.keys(searchPort) should not be first.keys(searchPort)
    changed.read shouldBe empty
    changed.workers.keySet shouldBe Set("scan", "search")
    changed.stats.values.map(_.reusedFromCache).toSet shouldBe Set(false)
    changed.results(searchPort) should not be first.results(searchPort)
    asMultiset(changed.rows(searchPort)) should not be asMultiset(first.rows(searchPort))
  }
}
