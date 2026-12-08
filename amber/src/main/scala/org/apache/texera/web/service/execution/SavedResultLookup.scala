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

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import org.apache.texera.amber.core.workflow.{
  PhysicalPlan,
  PhysicalPlanCodec,
  WorkflowContext,
  WorkflowSettings
}
import org.apache.texera.common.config.{ApplicationConfig, StorageConfig}
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.AccessLevel
import org.apache.texera.web.model.http.request.execution.SavedResultsRequest
import org.apache.texera.web.model.http.response.execution.SavedOperatorResult
import org.apache.texera.web.resource.dashboard.user.workflow.Workflows
import org.apache.texera.web.service.ExecutionsMetadataPersistService
import org.apache.texera.web.service.execution.WorkflowCompilingService.{
  CompileRefused,
  CompileUnanswered,
  PlanRequest
}

import javax.ws.rs.core.Response
import javax.ws.rs.{BadRequestException, ForbiddenException, WebApplicationException}
import scala.annotation.tailrec
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._

object SavedResultLookup {

  /**
    * How long the compiling service may take to answer the plan a lookup reads the keys of. A
    * lookup is asked for while a workflow is edited, and its answer is of use only while the
    * workflow is still as it was sent.
    */
  val CompileDeadline: FiniteDuration = 20.seconds

  /**
    * The execution a lookup has its plan made for, which is none: the id a compile that is for
    * no execution is stamped with, as the editor's is. The compiling service makes a plan only
    * for an execution it is named, and the plan is neither kept nor run: only the keys of its
    * ports are read, and a key holds nothing of the execution a plan is made for
    * ([[org.apache.texera.amber.core.workflow.cache.CacheKeyUtil]]).
    */
  private val NoExecution = WorkflowContext.DEFAULT_EXECUTION_ID.id
}

/**
  * Finds the saved results that hold for a workflow as it is now: what `POST
  * /api/executions/saved-results` on the Dashboard service answers, for an editor to show them
  * on the operators they are of.
  *
  * The rule is the one a create reuses results by ([[ExecutionCreator]]): the workflow is
  * compiled as for an execution of the user's, each output port of the plan has its key
  * ([[KeptResults.keysOf]]), and the newest result one of the user's executions of the workflow
  * keeps under a port's key, in the warehouse the next execution would write into, is that
  * port's ([[KeptResults.find]]). So a result answered here is one the user's next execution
  * would read in place of computing it, and changing its operator, an operator upstream of it or
  * a file one of those reads leaves it out. Another user's results are never answered, whoever
  * may read the workflow.
  *
  * A workflow is asked about while it is edited, when an operator of it may not compile yet.
  * Such an operator has no key, and neither has one downstream of it: they are left out, and
  * the rest of the workflow is answered for ([[planOfWhatCompiles]]).
  *
  * It reads, and changes nothing: no execution is created or closed, and no result is let go
  * of. A result whose table is gone from the lake is answered all the same: reading it says so,
  * and the next create stops offering it.
  */
class SavedResultLookup(
    compiling: WorkflowCompilingService = WorkflowCompilingService.forDeployment,
    warehousesEnabled: Boolean = StorageConfig.warehouseEnabled,
    compileDeadline: FiniteDuration = SavedResultLookup.CompileDeadline
) {
  import SavedResultLookup.NoExecution

  /**
    * The saved results that hold for the workflow `request` sends, for `user`: one for each
    * output port a result is found for, by the operator's id and the port's index.
    *
    * @param authorization the request's `Authorization` header: the user's own token, which the
    *                      compiling service is asked for the plan with
    * @throws WebApplicationException 400 for a request that names no workflow, has no logical
    *                                 plan or names a warehouse it may not, and for a workflow
    *                                 the compiler cannot read, with why; 403 without the right to
    *                                 read the workflow; 503 when the compiling service cannot be
    *                                 reached or has too many compiles waiting; 504 when it does
    *                                 not answer by the deadline
    */
  def find(
      request: SavedResultsRequest,
      user: User,
      authorization: String
  ): Seq[SavedOperatorResult] = {
    def refuse(message: String): Nothing = throw new BadRequestException(message)
    val uid = Option(user).flatMap(u => Option(u.getUid)).getOrElse {
      throw new ForbiddenException("Saved results are found for a signed-in user.")
    }
    if (request == null) refuse("The request has no body.")
    if (request.wid < 1 || request.wid > Int.MaxValue) refuse("The request names no workflow.")
    val logicalPlan = Option(request.logicalPlan)
      .filter(_.isObject)
      .getOrElse(refuse("The request has no logical plan."))
    if (Workflows.levelOf(Integer.valueOf(request.wid.toInt), uid) < AccessLevel.Read) {
      throw new ForbiddenException(s"You do not have access to workflow ${request.wid}.")
    }
    val warehouse =
      try {
        ExecutionWarehouse.resolveLakekeeperWarehouseName(
          Option(request.warehouseId).flatten,
          uid,
          warehousesEnabled
        )
      } catch {
        case refused: IllegalArgumentException => refuse(refused.getMessage)
      }

    val asked = PlanRequest(
      request.wid,
      NoExecution,
      warehouse,
      // A plan's keys hold nothing of its settings: any that a plan can be made under do.
      WorkflowSettings(dataTransferBatchSize = ApplicationConfig.defaultDataTransferBatchSize),
      logicalPlan,
      None
    )
    planOfWhatCompiles(asked, authorization).fold(Seq.empty[SavedOperatorResult]) { plan =>
      savedFor(request.wid, uid, warehouse, plan)
    }
  }

  /**
    * The plan of the part of the workflow `asked` sends that compiles. Each operator the
    * compiling service says does not compile is taken away, with every operator downstream of
    * it, and the rest is asked for again, until a plan is made.
    *
    * @return None when no operator of the workflow compiles
    */
  @tailrec
  private def planOfWhatCompiles(
      asked: PlanRequest,
      authorization: String
  ): Option[PhysicalPlan] = {
    val made =
      try Right(compiling.planToRun(asked, authorization, compileDeadline))
      catch {
        case refused: CompileRefused if refused.status == 400 && refused.operatorErrors.nonEmpty =>
          Left(refused.operatorErrors.keySet)
        case refused: CompileRefused => throw answerTo(refused)
        case unanswered: CompileUnanswered =>
          throw unavailable(
            if (unanswered.timedOut) Response.Status.GATEWAY_TIMEOUT
            else Response.Status.SERVICE_UNAVAILABLE
          )
      }
    made match {
      case Right(plan) =>
        Some(PhysicalPlanCodec.decodeUnlinked(PhysicalPlanCodec.fromJson(plan)).plan)
      case Left(notCompiling) =>
        without(asked.logicalPlan, notCompiling) match {
          case Some(rest) => planOfWhatCompiles(asked.copy(logicalPlan = rest), authorization)
          case None       => None
        }
    }
  }

  /**
    * The workflow `logicalPlan` without the operators `taken` and every operator downstream of
    * one, with the links to and from them, as a request sends a workflow.
    *
    * @return None when that leaves no operator, or takes none away
    */
  private def without(logicalPlan: JsonNode, taken: Set[String]): Option[JsonNode] = {
    def listed(field: String): Seq[JsonNode] =
      Option(logicalPlan.get(field)).filter(_.isArray).toSeq.flatMap(_.elements().asScala)
    // An operator is named by its id, which a link holds bare or, written by Jackson, in `id`.
    def named(node: JsonNode): Option[String] =
      Option(node)
        .map(name => if (name.isObject) name.get("id") else name)
        .filter(name => name != null && name.isTextual)
        .map(_.asText())
    val operators = listed("operators")
    val links =
      listed("links").map(link => (named(link.get("fromOpId")), named(link.get("toOpId")), link))
    @tailrec
    def withDownstream(of: Set[String]): Set[String] = {
      val further = of ++ links.collect { case (Some(from), Some(to), _) if of(from) => to }
      if (further.size == of.size) of else withDownstream(further)
    }
    val gone = withDownstream(taken)
    val left = operators.filterNot(operator => named(operator.get("operatorID")).exists(gone))
    if (left.isEmpty || left.size == operators.size) None
    else {
      val rest = logicalPlan.deepCopy[ObjectNode]()
      def list(nodes: Seq[JsonNode]): JsonNode = rest.arrayNode().addAll(nodes.asJava)
      rest.set[JsonNode]("operators", list(left))
      rest.set[JsonNode](
        "links",
        list(links.collect {
          case (from, to, link) if !from.exists(gone) && !to.exists(gone) => link
        })
      )
      Seq("opsToViewResult", "opsToReuseResult")
        .filter(rest.has)
        .foreach(field =>
          rest.set[JsonNode](field, list(listed(field).filterNot(named(_).exists(gone))))
        )
      Some(rest)
    }
  }

  /** The saved results the user's executions of workflow `wid` keep under the keys of `plan`. */
  private def savedFor(
      wid: Long,
      uid: Int,
      warehouse: Option[String],
      plan: PhysicalPlan
  ): Seq[SavedOperatorResult] = {
    val found = KeptResults
      .find(wid, uid, warehouse, None, KeptResults.keysOf(plan))
      .values
      .toSeq
      // An operator's own outputs: a port between the operators it compiles into is none.
      .filterNot(_.port.portId.internal)
    // When the execution that computed each ended: the one that keeps it, or one it reuses.
    val endedAt = found
      .map(_.offeredBy.writer)
      .distinct
      .map(writer => writer -> ExecutionRecords.find(writer).flatMap(_.closing).map(_.endedAtMs))
      .toMap
    found
      .map { saved =>
        val mode = plan.getOperator(saved.port.opId).outputPorts(saved.port.portId)._1.mode
        SavedOperatorResult(
          operatorId = saved.port.opId.logicalOpId.id,
          portIndex = saved.port.portId.id,
          executionId = saved.eid,
          endedAtMs = endedAt(saved.offeredBy.writer),
          outputMode = ExecutionsMetadataPersistService.outputModeEnumOf(mode).getLiteral,
          rowCount = saved.rowCount
        )
      }
      .sortBy(result => (result.operatorId, result.portIndex))
  }

  /** What a lookup answers when the compiling service refuses its plan. */
  private def answerTo(refused: CompileRefused): WebApplicationException =
    refused.status match {
      case 400 => new BadRequestException(refused.getMessage)
      case 503 => unavailable(Response.Status.SERVICE_UNAVAILABLE)
      case 504 => unavailable(Response.Status.GATEWAY_TIMEOUT)
      case _ =>
        new WebApplicationException(
          "The saved results could not be found: the workflow's plan could not be made.",
          Response.Status.INTERNAL_SERVER_ERROR
        )
    }

  private def unavailable(status: Response.Status): WebApplicationException =
    new WebApplicationException(
      "The saved results could not be found: the workflow compiling service " +
        (if (status == Response.Status.GATEWAY_TIMEOUT) s"took longer than $compileDeadline."
         else "cannot take the workflow now. Try again in a moment."),
      status
    )
}
