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
import org.apache.texera.amber.core.workflow.OutputPort.OutputMode
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.WORKFLOW_EXECUTIONS
import org.apache.texera.dao.jooq.generated.enums.OutputModeEnum
import org.apache.texera.web.model.http.request.execution.AskingAgent
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowVersionResource.keep

import java.net.URI
import java.sql.Timestamp

/**
  * Inserts the row of a new execution, at the Dashboard service. A computing unit writes no
  * row: what a run does is in its log, and the Dashboard closes the row from that. The rows of
  * the results the execution keeps are `KeptResults`'s.
  */
object ExecutionsMetadataPersistService {
  private def context =
    SqlServer
      .getInstance()
      .createDSLContext()

  /**
    * Inserts the row of a new execution of workflow `workflowId`, before the execution's plan is
    * made, naming the version of the workflow that holds `ran`, what the execution runs: the
    * newest, unless `ran` is more than it with its nodes moved, which is then kept as a new
    * version (design/workflow-graph.md, "Step 4"; [[keep]]).
    *
    * The row is open, starts now, and reads as Created until a unit has started the execution. An
    * empty `executionName` keeps the column's default name. With a `replayLogRoot` the execution
    * writes its replay log to `<root>/<wid>/<eid>/`, which is recorded in the transaction that
    * inserts the row: no row is left without the location its plan names.
    *
    * @param ran                the workflow the execution runs, as JSON text
    * @param uid                who asked for it
    * @param warehouseId        the user_warehouse the execution writes into; None for the shared
    *                           default warehouse
    * @param replayLogRoot      where runs keep their replay logs; None when they keep none
    * @param notification       where the email about how the run ended goes, as JSON
    *                           `{"email", "workflowName", "workflowUrl"}`; None sends none
    * @param target             the result the execution runs up to, by its id on the workflow; None
    *                           for the whole workflow
    * @param agent              the agent that asked for it for `uid`; None for one they asked for
    *                           themselves
    * @param approverUid        who approved it before it was asked for
    * @return the execution's id, and where it writes its replay log
    */
  def insertCreatedExecution(
      workflowId: WorkflowIdentity,
      ran: String,
      uid: Integer,
      executionName: String,
      computingUnitId: Integer,
      warehouseId: Option[Int],
      replayLogRoot: Option[URI],
      notification: Option[String] = None,
      target: Option[String] = None,
      agent: Option[AskingAgent] = None,
      approverUid: Option[Int] = None
  ): (ExecutionIdentity, Option[URI]) =
    withTransaction(context) { transaction =>
      val vid = keep(transaction, Math.toIntExact(workflowId.id), ran)
      val askedIn = agent.flatMap(_.askedIn)
      val insert = transaction
        .insertInto(WORKFLOW_EXECUTIONS)
        .set(WORKFLOW_EXECUTIONS.VID, vid)
        .set(WORKFLOW_EXECUTIONS.TARGET, target.orNull)
        .set(WORKFLOW_EXECUTIONS.UID, uid)
        .set(WORKFLOW_EXECUTIONS.AGENT, agent.map(_.name).orNull)
        .set(
          WORKFLOW_EXECUTIONS.CID,
          askedIn.map(asked => Integer.valueOf(asked.conversation)).orNull
        )
        .set(
          WORKFLOW_EXECUTIONS.MESSAGE_SEQ,
          askedIn.map(asked => Integer.valueOf(asked.seq)).orNull
        )
        .set(WORKFLOW_EXECUTIONS.APPROVER_UID, approverUid.map(Integer.valueOf).orNull)
        .set(WORKFLOW_EXECUTIONS.CUID, computingUnitId)
        .set(WORKFLOW_EXECUTIONS.STARTING_TIME, new Timestamp(System.currentTimeMillis()))
        .set(WORKFLOW_EXECUTIONS.WHID, warehouseId.map(Integer.valueOf).orNull)
        .set(WORKFLOW_EXECUTIONS.NOTIFICATION, notification.orNull)
      val named =
        if (executionName.nonEmpty) insert.set(WORKFLOW_EXECUTIONS.NAME, executionName) else insert
      val eid = named.returning(WORKFLOW_EXECUTIONS.EID).fetchOne().getEid
      val replayLog = replayLogRoot.map(_.resolve(s"${workflowId.id}/$eid/"))
      replayLog.foreach { location =>
        transaction
          .update(WORKFLOW_EXECUTIONS)
          .set(WORKFLOW_EXECUTIONS.LOG_LOCATION, location.toString)
          .where(WORKFLOW_EXECUTIONS.EID.eq(eid))
          .execute()
      }
      (ExecutionIdentity(eid.longValue()), replayLog)
    }

  /** The stored form of an output mode: `output_mode_enum` in sql/texera_ddl.sql mirrors it. */
  def outputModeEnumOf(mode: OutputMode): OutputModeEnum =
    mode match {
      case OutputMode.SET_SNAPSHOT    => OutputModeEnum.SET_SNAPSHOT
      case OutputMode.SET_DELTA       => OutputModeEnum.SET_DELTA
      case OutputMode.SINGLE_SNAPSHOT => OutputModeEnum.SINGLE_SNAPSHOT
      case OutputMode.Unrecognized(_) =>
        throw new IllegalArgumentException(s"Unrecognized output mode: $mode")
    }
}
