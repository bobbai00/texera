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

import org.apache.texera.amber.core.workflow.PhysicalPlan
import org.apache.texera.amber.core.virtualidentity.PhysicalOpIdentity
import org.apache.texera.dao.{SqlServer, WorkflowExecutionStatus}
import org.apache.texera.dao.jooq.generated.Tables.OPERATOR_EXECUTIONS
import org.jooq.DSLContext

import scala.jdk.CollectionConverters._

/**
  * The record of each operation a run had (design/workflow-graph.md, "Step 4"): a row of
  * `operator_executions` for each operation of an execution's plan. The Dashboard service writes
  * the rows when it creates the execution ([[record]]), as a unit writes no row, and how each
  * operation ended when it closes the execution from what its log shows, in the transaction that
  * closes it ([[end]]).
  */
object OperatorExecutions {

  /**
    * How an operation of a run ended.
    *
    * @param outcome in the codes of an execution's outcome: completed, failed or killed (stopped)
    * @param error   why it failed, in the engine's words
    */
  final case class Ended(outcome: Short, error: Option[String])

  private def context = SqlServer.getInstance().createDSLContext()

  /**
    * The operations of `plan` that are operations of the workflow, of the ids `operations`, each
    * with whether the run reads saved results of it in place of executing it: whether it skips
    * every physical operator of it, `skipped`. The plan's other operators, such as one that reads
    * a version of a kept result, are no operation of the workflow.
    */
  def inPlan(
      plan: PhysicalPlan,
      operations: Set[String],
      skipped: Set[PhysicalOpIdentity]
  ): Map[String, Boolean] =
    plan.operators.toSeq
      .groupBy(_.id.logicalOpId.id)
      .collect {
        case (id, physical) if operations.contains(id) =>
          id -> physical.forall(op => skipped.contains(op.id))
      }

  /**
    * Records the operations of execution `eid`'s plan, each with whether the run reuses it
    * ([[inPlan]]).
    */
  def record(eid: Long, operations: Map[String, Boolean]): Unit =
    if (operations.nonEmpty) {
      val rows = operations.toSeq.sortBy(_._1).map {
        case (id, reused) =>
          val row = context.newRecord(OPERATOR_EXECUTIONS)
          row.setWorkflowExecutionId(Integer.valueOf(Math.toIntExact(eid)))
          row.setOperatorId(id)
          row.setReused(reused)
          row
      }
      context.batchInsert(rows.asJava).execute()
    }

  /** The operations execution `eid` had, each with whether it reused them, by id. */
  def of(eid: Long): Map[String, Boolean] =
    context
      .select(OPERATOR_EXECUTIONS.OPERATOR_ID, OPERATOR_EXECUTIONS.REUSED)
      .from(OPERATOR_EXECUTIONS)
      .where(OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID.eq(Integer.valueOf(Math.toIntExact(eid))))
      .fetch()
      .asScala
      .map(row => row.value1() -> row.value2().booleanValue())
      .toMap

  /**
    * How each of `operations`, the operations of a run with whether it reused them, ended in a
    * run that ended with `outcome`. An operation it reused holds its results from the start, and
    * so completed. In a run that completed, every operation did. In one that failed or was
    * stopped, those `completed` names completed, which it is asked only then; one `errors` names
    * failed, with its error; any other was stopped before it ended.
    *
    * @param completed the operations the run's statistics say completed
    * @param errors    the operations the run's errors name, each with the message of its first
    */
  def endings(
      operations: Map[String, Boolean],
      outcome: Short,
      completed: => Set[String],
      errors: Map[String, String]
  ): Map[String, Ended] = {
    lazy val done = completed
    operations.map {
      case (id, reused) =>
        val ended =
          if (reused || outcome == WorkflowExecutionStatus.Completed || done.contains(id))
            Ended(WorkflowExecutionStatus.Completed, None)
          else
            errors.get(id) match {
              case Some(error) => Ended(WorkflowExecutionStatus.Failed, Some(error))
              case None        => Ended(WorkflowExecutionStatus.Killed, None)
            }
        id -> ended
    }
  }

  /** Writes, in `ctx`, how each operation of execution `eid` that `ended` names ended. */
  def end(ctx: DSLContext, eid: Long, ended: Map[String, Ended]): Unit =
    if (ended.nonEmpty) {
      val updates = ended.toSeq.sortBy(_._1).map {
        case (id, Ended(outcome, error)) =>
          ctx
            .update(OPERATOR_EXECUTIONS)
            .set(OPERATOR_EXECUTIONS.OUTCOME, java.lang.Short.valueOf(outcome))
            .set(OPERATOR_EXECUTIONS.ERROR, error.orNull)
            .where(
              OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID
                .eq(Integer.valueOf(Math.toIntExact(eid)))
                .and(OPERATOR_EXECUTIONS.OPERATOR_ID.eq(id))
            )
      }
      ctx.batch(updates.asJava).execute()
    }
}
