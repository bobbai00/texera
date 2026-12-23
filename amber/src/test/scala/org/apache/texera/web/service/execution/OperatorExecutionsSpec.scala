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

import org.apache.texera.amber.core.executor.OpExecInitInfo
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{PhysicalOp, PhysicalPlan}
import org.apache.texera.dao.jooq.generated.Tables.{OPERATOR_EXECUTIONS, WORKFLOW_EXECUTIONS}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, WorkflowExecutionStatus}
import org.apache.texera.web.service.execution.OperatorExecutions.Ended
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.UUID
import scala.jdk.CollectionConverters._

/**
  * [[OperatorExecutions]]: which operations of a plan a run records and whether it reuses each,
  * how each ended in a run that ended so, and the rows, on real rows in `MockTexeraDB`.
  */
class OperatorExecutionsSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val uid = 9921
  private val wid = 992100
  private var vid: Integer = _

  import WorkflowExecutionStatus.{Completed, Failed, Killed}

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val user = new User
    user.setUid(uid)
    user.setName("operator-executions-spec")
    user.setEmail(s"operator-executions-${UUID.randomUUID()}@example.com")
    new UserDao(getDSLContext.configuration()).insert(user)
    ResourceFixtures.workflow(getDSLContext, uid, "operator-executions-spec", wid = wid)
    vid = ResourceFixtures.workflowVersion(getDSLContext, wid, "{}").getVid
  }

  override protected def afterAll(): Unit =
    try closeConnectionPool()
    finally super.afterAll()

  /** A new execution of the spec's workflow, by its eid. */
  private def execution(): Long =
    getDSLContext
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.VID, vid)
      .set(WORKFLOW_EXECUTIONS.UID, Integer.valueOf(uid))
      .returning(WORKFLOW_EXECUTIONS.EID)
      .fetchOne()
      .getEid
      .longValue()

  private def physical(operator: String, layer: String): PhysicalOp =
    PhysicalOp.oneToOnePhysicalOp(
      PhysicalOpIdentity(OperatorIdentity(operator), layer),
      WorkflowIdentity(wid.toLong),
      ExecutionIdentity(1),
      OpExecInitInfo.Empty
    )

  /** The rows of execution `eid`, as they are kept: reused, outcome and error by operation. */
  private def rows(eid: Long): Map[String, (Boolean, Option[Short], Option[String])] =
    getDSLContext
      .selectFrom(OPERATOR_EXECUTIONS)
      .where(OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID.eq(Integer.valueOf(eid.toInt)))
      .fetch()
      .asScala
      .map(row =>
        row.getOperatorId -> (
          (
            row.getReused.booleanValue(),
            Option(row.getOutcome).map(_.shortValue()),
            Option(row.getError)
          )
        )
      )
      .toMap

  "inPlan" should "be the workflow's operations the plan has, reused where every physical operator of one is skipped" in {
    // The search has two layers, of which the run skips one; the plan's read of a kept result
    // is no operation of the workflow.
    val scan = physical("scan", "main")
    val (partial, global) = (physical("search", "partial"), physical("search", "global"))
    val stored = physical("result-version-1", "main")
    val plan = PhysicalPlan(Set(scan, partial, global, stored), Set.empty)

    OperatorExecutions.inPlan(
      plan,
      Set("scan", "search", "unplanned"),
      Set(scan.id, partial.id)
    ) shouldBe
      Map("scan" -> true, "search" -> false)
  }

  "record" should "keep a row for each operation of a run, with whether it reuses it, and nothing of how it ended" in {
    val eid = execution()

    OperatorExecutions.record(eid, Map("scan" -> true, "search" -> false))

    OperatorExecutions.of(eid) shouldBe Map("scan" -> true, "search" -> false)
    rows(eid) shouldBe Map("scan" -> ((true, None, None)), "search" -> ((false, None, None)))
  }

  "endings" should "complete every operation of a run that completed" in {
    OperatorExecutions.endings(
      Map("scan" -> true, "search" -> false),
      Completed,
      fail("A run that completed reads no statistics."),
      Map.empty
    ) shouldBe Map("scan" -> Ended(Completed, None), "search" -> Ended(Completed, None))
  }

  it should "complete what completed and what was reused, fail what an error names, and stop the rest" in {
    val operations = Map("scan" -> true, "search" -> false, "limit" -> false, "sink" -> false)

    OperatorExecutions.endings(
      operations,
      Failed,
      Set("search"),
      Map("limit" -> "too few rows")
    ) shouldBe
      Map(
        "scan" -> Ended(Completed, None),
        "search" -> Ended(Completed, None),
        "limit" -> Ended(Failed, Some("too few rows")),
        "sink" -> Ended(Killed, None)
      )
    OperatorExecutions.endings(operations, Killed, Set("search"), Map.empty) shouldBe
      Map(
        "scan" -> Ended(Completed, None),
        "search" -> Ended(Completed, None),
        "limit" -> Ended(Killed, None),
        "sink" -> Ended(Killed, None)
      )
  }

  "end" should "write how each operation ended, and leave the others as they are" in {
    val eid = execution()
    OperatorExecutions.record(eid, Map("scan" -> false, "search" -> false, "sink" -> false))

    OperatorExecutions.end(
      getDSLContext,
      eid,
      Map("scan" -> Ended(Completed, None), "search" -> Ended(Failed, Some("no such column")))
    )

    rows(eid) shouldBe Map(
      "scan" -> ((false, Some(Completed), None)),
      "search" -> ((false, Some(Failed), Some("no such column"))),
      "sink" -> ((false, None, None))
    )
  }

  "A deleted execution" should "take the record of its operations with it" in {
    val eid = execution()
    OperatorExecutions.record(eid, Map("scan" -> false))

    getDSLContext
      .deleteFrom(WORKFLOW_EXECUTIONS)
      .where(WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(eid.toInt)))
      .execute()

    OperatorExecutions.of(eid) shouldBe empty
  }
}
