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

import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.storage.{
  DocumentFactory,
  ExecutionTables,
  RuntimeStatisticsRow,
  RuntimeStatisticsStore,
  VFSURIFactory
}
import org.apache.texera.amber.core.tuple.Tuple
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  CachedResult,
  GlobalPortIdentity,
  PhysicalPlanCodec,
  PortIdentity
}
import org.apache.texera.amber.operator.TestOperators
import org.apache.texera.amber.operator.filter.{
  ComparisonType,
  FilterPredicate,
  SpecializedFilterOpDesc
}
import org.apache.texera.dao.WorkflowExecutionStatus
import org.apache.texera.web.service.execution.{ExecutionRecords, KeptResult, KeptResults}

import scala.io.Source
import scala.util.Using

/**
  * Executions of one workflow, one after another, each created and started as a deployment does
  * ([[UnitStartReadsNoPostgresFixture]]): the Dashboard service's create closes the execution
  * that ended before it, which counts its results from the statistics and the tables its
  * computing unit left in the lake, finds the results the new execution may read, and hands
  * its unit a plan that reads them; the unit starts the plan, and its engine executes what is left
  * of the workflow.
  */
class SavedResultsAcrossExecutionsSpec
    extends UnitStartReadsNoPostgresFixture("SavedResultsAcrossExecutionsSpec") {

  override protected def firstCreatedEid: Int = 985000
  override protected def wid: Int = 9786

  private val asiaPort = port("asia")

  private def port(operator: String): GlobalPortIdentity =
    GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(operator), "main"), PortIdentity())

  private def filter(id: String, column: String, value: String): SpecializedFilterOpDesc = {
    val filter = named(new SpecializedFilterOpDesc(), id)
    filter.predicates = List(new FilterPredicate(column, ComparisonType.EQUAL_TO, value))
    filter
  }

  /** The sales of Asia. */
  private def asia(): Run =
    run(
      List(named(TestOperators.smallCsvScanOpDesc(), "scan"), filter("asia", "Region", "Asia")),
      List(link("scan", "asia"))
    )

  /** The sales of Asia that were made online. */
  private def asiaOnline(): Run =
    run(
      List(
        named(TestOperators.smallCsvScanOpDesc(), "scan"),
        filter("asia", "Region", "Asia"),
        filter("online", "Sales Channel", "Online")
      ),
      List(link("scan", "asia"), link("asia", "online"))
    )

  /** The rows of the small sales CSV, each by its columns' names, read without the engine. */
  private lazy val salesRows: List[Map[String, String]] =
    Using.resource(Source.fromFile(TestOperators.CountrySalesSmallCsvPath)) { source =>
      val lines = source.getLines().filter(_.nonEmpty).toList
      val header = lines.head.split(",", -1).map(_.trim).toList
      lines.tail.map(line => header.zip(line.split(",", -1).map(_.trim)).toMap)
    }

  private def ordersOf(rows: List[Tuple]): List[String] =
    rows.map(_.getField[Any]("Order ID").toString)

  /** The saved results the plan the unit of `executed` was handed has it read. */
  private def readBy(executed: Run): Map[GlobalPortIdentity, CachedResult] =
    PhysicalPlanCodec
      .decode(PhysicalPlanCodec.fromJson(executed.execution.plan))
      .context
      .matchedResults

  /** The rows of the result at `kept`, as whoever shows the execution's results reads them. */
  private def rowsOf(kept: KeptResult): List[Tuple] =
    DocumentFactory.openDocument(kept.uri)._1.asInstanceOf[VirtualDocument[Tuple]].get().toList

  /** What each operator of `executed` reported last, as the unit recorded it in the lake. */
  private def statisticsOf(executed: Run): Map[String, RuntimeStatisticsRow] =
    RuntimeStatisticsStore
      .read(
        RuntimeStatisticsStore
          .statisticsUri(
            WorkflowIdentity(wid.toLong),
            ExecutionIdentity(executed.execution.eid),
            None
          )
      )
      .map(row => row.operatorId -> row)
      .toMap

  /** The result tables the engine of `executed` wrote, in the execution's own namespace. */
  private def writtenBy(executed: Run): Set[GlobalPortIdentity] =
    ExecutionTables
      .portTables(WorkflowIdentity(wid.toLong), ExecutionIdentity(executed.execution.eid), None)
      .flatMap(VFSURIFactory.decodeURI(_).globalPortId)
      .toSet

  private def completed(row: RuntimeStatisticsRow): Boolean =
    row.status == WorkflowExecutionStatus.Completed.toInt

  "An execution of a workflow that was executed before" should "read what the earlier execution saved, execute no operator, and show the same result" in {
    val first = asia()
    assertRanWithoutPostgres(first)
    readBy(first) shouldBe empty
    val Seq(saved) = KeptResults.of(first.execution.eid)
    val asiaOrders = salesRows.filter(_("Region") == "Asia").map(_("Order ID"))
    ordersOf(rowsOf(saved)) should contain theSameElementsAs asiaOrders
    statisticsOf(first).values.map(_.numWorkers).foreach(_ should be > 0)

    val second = asia()

    // The create of the second closed the first with the ending its unit recorded, and counted
    // the result of the filter, which the unit's statistics say completed.
    ExecutionRecords
      .find(first.execution.eid)
      .flatMap(_.closing)
      .map(closing => (closing.outcome, closing.fromLog)) shouldBe
      Some((WorkflowExecutionStatus.Completed, true))
    // The plan the unit was handed reads that result.
    readBy(second) shouldBe Map(
      asiaPort -> CachedResult(VFSURIFactory.portBaseOf(saved.uri), Some(asiaOrders.size.toLong))
    )
    // The unit sent Postgres nothing, took the execution to its end, and told its session the
    // results: an execution that computes nothing ends like any other.
    second.statements shouldBe empty
    second.states.last shouldBe "Completed"
    second.recorded shouldBe true
    // No operator had a worker; each stands as completed, the filter with the rows saved.
    val statistics = statisticsOf(second)
    statistics.keySet shouldBe Set("scan", "asia")
    statistics.values.foreach { row =>
      withClue(s"${row.operatorId}: ") {
        completed(row) shouldBe true
        row.numWorkers shouldBe 0
        row.inputTupleCnt shouldBe 0L
      }
    }
    statistics("asia").outputTupleCnt shouldBe asiaOrders.size.toLong
    // It wrote no result of its own: the one it keeps is the table the first wrote.
    writtenBy(second) shouldBe empty
    val Seq(kept) = KeptResults.of(second.execution.eid)
    kept shouldBe KeptResult(
      second.execution.eid,
      asiaPort,
      saved.uri,
      Some(asiaOrders.size.toLong)
    )
    ordersOf(rowsOf(kept)) shouldBe ordersOf(rowsOf(saved))
  }

  it should "execute only the operator appended to it, on the rows that were saved" in {
    val onlinePort = port("online")
    val earlier = asia()

    val appended = asiaOnline()

    // Whichever execution of the workflow offers it by now, the result the filter of Asia
    // saved is read, and neither the scan nor that filter is executed.
    readBy(appended).keySet shouldBe Set(asiaPort)
    appended.statements shouldBe empty
    appended.states.last shouldBe "Completed"
    val statistics = statisticsOf(appended)
    statistics.keySet shouldBe Set("scan", "asia", "online")
    Seq("scan", "asia").foreach { operator =>
      withClue(s"$operator: ") {
        completed(statistics(operator)) shouldBe true
        statistics(operator).numWorkers shouldBe 0
      }
    }
    completed(statistics("online")) shouldBe true
    statistics("online").numWorkers should be > 0
    val asiaOrders = salesRows.filter(_("Region") == "Asia")
    statistics("online").inputTupleCnt shouldBe asiaOrders.size.toLong
    // It wrote the result of the new filter alone, and that result is right.
    writtenBy(appended) shouldBe Set(onlinePort)
    ordersOf(appended.resultOf("online")) should contain theSameElementsAs
      asiaOrders.filter(_("Sales Channel") == "Online").map(_("Order ID"))
    ordersOf(appended.resultOf("online")) should not be empty
    // It keeps its own result, and the one it read, in the table that was there.
    val Seq(read, own) = KeptResults.of(appended.execution.eid)
    (read.port, read.isReused, own.port, own.isReused) shouldBe
      ((asiaPort, true, onlinePort, false))
    read.writer should be <= earlier.execution.eid
  }
}
