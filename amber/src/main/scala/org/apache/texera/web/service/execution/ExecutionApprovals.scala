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

import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.auth.JwtAuth
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{WORKFLOW_EXECUTIONS, WORKFLOW_VERSION}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.AccessLevel
import org.apache.texera.web.resource.dashboard.user.workflow.Workflows
import org.apache.texera.web.service.execution.ExecutionCreator.Unstarted
import org.jooq.DSLContext

import java.net.URI
import javax.ws.rs.core.Response
import javax.ws.rs.{ForbiddenException, WebApplicationException}

object ExecutionApprovals {

  /**
    * How long the token works that an approved execution is started with: longer than a start may
    * take, and no longer than it has to.
    */
  val TokenLifetimeMinutes = 15
}

/**
  * The answers people give to the executions that agents ask for and that wait for one
  * (design/workflow-graph.md, "Step 5"): what `POST /api/executions/{eid}/approval` on the
  * Dashboard service does.
  *
  * Whoever an execution is asked for may answer, and so may whoever may change its workflow. The
  * first answer counts: an execution that no longer waits is refused (409).
  *
  * An execution that is approved is started as its create would have started it
  * ([[ExecutionCreator.start]]): for the user it was asked for, with the workflow it was asked for
  * with, which the version it names holds, whatever became of the workflow since. That user must
  * still be able to run it, whoever approves it; the services its start asks are shown a token of
  * that user's, made for it. One that is declined is closed as stopped, "declined by …".
  */
class ExecutionApprovals(
    creator: ExecutionCreator,
    now: () => Long = () => System.currentTimeMillis()
) extends LazyLogging {

  import ExecutionApprovals.TokenLifetimeMinutes

  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  /**
    * Approves execution `eid` for `user`, and starts it.
    *
    * @throws WebApplicationException 403 unless `user` may answer it, also for an execution there
    *                                 is not, and unless the user it is asked for may still run it;
    *                                 409 when it does not wait, or its unit is terminated; and what
    *                                 a start fails with, the execution then closed as failed
    */
  def approve(eid: Long, user: User): Unit = {
    val execution = answerable(eid, user)
    val asker = new UserDao(context.configuration()).fetchOneByUid(Integer.valueOf(execution.uid))
    val cuid = execution.cuid.getOrElse(throw notWaiting(eid))
    ExecutionCreator.requireAllowed(
      execution.wid,
      cuid,
      asker.getUid,
      who = if (asker.getUid == user.getUid) "You" else asker.getName
    )
    if (!ExecutionRecords.approve(eid, user.getUid, now())) throw notWaiting(eid)
    logger.info(s"Execution $eid of workflow ${execution.wid} is approved by user ${user.getUid}.")
    creator.start(unstarted(execution, cuid), s"Bearer ${tokenOf(asker)}")
  }

  /**
    * Declines execution `eid` for `user`.
    *
    * @throws WebApplicationException 403 unless `user` may answer it, also for an execution there
    *                                 is not; 409 when it does not wait
    */
  def decline(eid: Long, user: User): Unit = {
    val execution = answerable(eid, user)
    val reason = ExecutionClosing.declinedBy(user.getName)
    if (!ExecutionRecords.closeUnapproved(eid, reason, now())) throw notWaiting(eid)
    logger.info(s"Execution $eid of workflow ${execution.wid} is $reason.")
  }

  /** Execution `eid`, which waits for an answer that `user` may give. */
  private def answerable(eid: Long, user: User): ExecutionRecord = {
    val execution = ExecutionRecords
      .find(eid)
      .filter(found => found.uid == user.getUid.intValue() || changes(user, found.wid))
      .getOrElse(throw new ForbiddenException(s"You may not approve or decline execution $eid."))
    if (!execution.awaitsApproval || execution.closing.isDefined) throw notWaiting(eid)
    execution
  }

  private def changes(user: User, wid: Long): Boolean =
    Workflows.levelOf(Integer.valueOf(Math.toIntExact(wid)), user.getUid) >= AccessLevel.Write

  private def notWaiting(eid: Long): WebApplicationException =
    new WebApplicationException(
      s"Execution $eid does not wait for approval.",
      Response.Status.CONFLICT
    )

  /** `execution` as its create would have started it, on computing unit `cuid`. */
  private def unstarted(execution: ExecutionRecord, cuid: Int): Unstarted = {
    val asked = context
      .select(
        WORKFLOW_VERSION.CONTENT,
        WORKFLOW_EXECUTIONS.TARGET,
        WORKFLOW_EXECUTIONS.LOG_LOCATION
      )
      .from(WORKFLOW_EXECUTIONS)
      .join(WORKFLOW_VERSION)
      .on(WORKFLOW_VERSION.VID.eq(WORKFLOW_EXECUTIONS.VID))
      .where(WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(Math.toIntExact(execution.eid))))
      .fetchOne()
    Unstarted(
      execution.executionId,
      execution.workflowId,
      execution.uid,
      cuid,
      execution.warehouse,
      objectMapper.readTree(asked.value1()),
      Option(asked.value2()),
      byAgent = true,
      replay = None,
      replayLog = Option(asked.value3()).map(new URI(_))
    )
  }

  private def tokenOf(user: User): String = {
    val claims = JwtAuth.jwtClaims(user)
    claims.setExpirationTimeMinutesInTheFuture(TokenLifetimeMinutes.toFloat)
    JwtAuth.jwtToken(claims)
  }
}
