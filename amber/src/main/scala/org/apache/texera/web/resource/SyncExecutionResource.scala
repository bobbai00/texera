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

package org.apache.texera.web.resource

import com.fasterxml.jackson.databind.node.ObjectNode
import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.storage.{
  ConsoleMessageStore,
  DocumentFactory,
  WarehouseReadGuard,
  WarehouseUnavailableException
}
import org.apache.texera.amber.core.tuple.{Tuple, TupleUtils}
import org.apache.texera.amber.core.storage.model.VirtualDocument
import org.apache.texera.amber.core.virtualidentity.OperatorIdentity
import org.apache.texera.amber.core.workflow.{PhysicalPlan, PortIdentity}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.ConsoleMessageType
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState._
import org.apache.texera.amber.engine.common.executionruntimestate.{
  ExecutionConsoleStore,
  ExecutionMetadataStore,
  ExecutionStatsStore,
  OperatorMetrics
}
import io.reactivex.rxjava3.core.Observable
import org.apache.texera.web.service.{WorkflowExecutionService, WorkflowService}
import org.apache.texera.web.storage.ResultUris

import java.net.URI
import java.util.concurrent.TimeUnit
import javax.ws.rs._
import javax.ws.rs.core.{Context, HttpHeaders, MediaType}
import scala.collection.mutable
import scala.concurrent.duration.DurationInt
import scala.jdk.CollectionConverters._
import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.texera.observability.{SpanAttrs, TexeraTracer}
import io.opentelemetry.api.trace.StatusCode

/**
  * The body of `POST /api/execution/{eid}/wait`: wait for the run of an execution this computing
  * unit holds, and answer with what it produced.
  *
  * @param targetOperatorIds the operators whose results are answered; with exactly one, the
  *                          execution was created to run up to it
  */
case class SyncWaitRequest(
    targetOperatorIds: List[String],
    timeoutSeconds: Int,
    maxOperatorResultCharLimit: Int,
    maxOperatorResultCellCharLimit: Int
)

case class ConsoleMessageInfo(
    msgType: String,
    title: String,
    message: String
)

case class PortShape(
    portIndex: Int,
    rows: Long
)

case class OperatorInfo(
    state: String,
    inputTuples: Long,
    outputTuples: Long,
    inputPortShapes: Option[List[PortShape]],
    resultMode: String, // "table" or "visualization"
    result: Option[Any], // JSON array (List[ObjectNode])
    totalRowCount: Option[Int],
    displayedRows: Option[Int],
    truncated: Option[Boolean],
    consoleLogs: Option[List[ConsoleMessageInfo]],
    error: Option[String],
    warnings: Option[List[String]]
)

case class SyncExecutionResult(
    success: Boolean,
    state: String,
    operators: Map[String, OperatorInfo],
    errors: Option[List[String]]
)

sealed trait TerminationReason
case class TerminalStateReached(state: ExecutionMetadataStore) extends TerminationReason
case class ConsoleErrorDetected(consoleState: ExecutionConsoleStore) extends TerminationReason
case class TargetResultsReady(statsState: ExecutionStatsStore) extends TerminationReason

/**
  * Waits for the results of a run this computing unit holds: what the agent asks of a unit,
  * once the Dashboard service has started the execution it created for it.
  *
  * @param holding the run of an execution, with the service of its workflow, when this unit
  *                holds it
  */
@Path("/execution")
@Consumes(Array(MediaType.APPLICATION_JSON))
@Produces(Array(MediaType.APPLICATION_JSON))
class SyncExecutionResource(
    holding: Long => Option[(WorkflowService, WorkflowExecutionService)]
) extends LazyLogging {

  // No-arg constructor for Jersey reflection. Tests use the param-ful form.
  def this() = this(WorkflowService.holding)

  // Hard caps applied regardless of request — guard against runaway payloads.
  private val MAX_OPERATOR_RESULT_CHARS = 100000
  private val MAX_OPERATOR_RESULT_CELL_CHARS = 20000

  // Why a run is killed at its caller's timeout, or when one of its operators logs an error.
  private val StoppedByCaller = "stopped by its caller"

  // How long an answer waits for the run's record to reach the lake, where the console is read
  // from, and how many of an operator's console messages it carries at most.
  private val RecordPatience = 5.seconds
  private val MaxConsoleMessages = 5000

  /**
    * Waits for the run of execution `eid`, which the caller started and this computing unit
    * holds, and answers once it ends, once its targets complete, or once an operator logs an
    * error.
    *
    * A wait for an execution this unit holds no run of, or that another user started, is
    * answered at once, as an error that names why, and leaves the run as it is. The caller is
    * the user the request names ([[UnitCaller]]): one that names none is answered 401.
    */
  @POST
  @Path("/{eid}/wait")
  def awaitExecution(
      @PathParam("eid") eid: Long,
      request: SyncWaitRequest,
      @Context headers: HttpHeaders
  ): SyncExecutionResult = {
    val uid = Some(UnitCaller.required(headers).getUid.intValue())
    if (request == null) return errorResult("The request has no body.")
    logger.info(s"Asked to wait for execution $eid.")
    val targetOperatorIds = Option(request.targetOperatorIds).getOrElse(Nil)
    val span = TexeraTracer.tracer
      .spanBuilder("SyncExecutionResource.awaitExecution")
      .setAttribute(SpanAttrs.ExecutionId, Long.box(eid))
      .startSpan()
    val scope = span.makeCurrent()
    try {
      // A wait that ends unsuccessfully, refused, failed or thrown, marks the span ERROR, or
      // Jaeger's error filter skips it; set it once from the single result.
      val result =
        try {
          holding(eid) match {
            case None => refused(s"Execution $eid is not running here.")
            case Some((_, execution))
                if execution.startedBy.isEmpty || execution.startedBy != uid =>
              refused(s"Only the user who started execution $eid may wait for it.")
            case Some((workflow, execution)) =>
              span.setAttribute(SpanAttrs.WorkflowId, Long.box(workflow.workflowId.id))
              span.setAttribute(
                SpanAttrs.ComputingUnitId,
                Long.box(workflow.computingUnitId.toLong)
              )
              execution.services.foreach { services =>
                val operators = services.workflow.physicalPlan.operators.map(_.id.logicalOpId)
                span.setAttribute(SpanAttrs.OperatorCount, Long.box(operators.size.toLong))
              }
              // A run nobody watches is cleaned up; this request watches it, until it is answered.
              workflow.watching {
                awaitResults(
                  execution,
                  targetOperatorIds,
                  // A run that could not be set up has ended already, and waits for no input.
                  execution.services.fold(Map.empty[String, Int])(services =>
                    expectedExternalInputsOf(services.workflow.physicalPlan, targetOperatorIds)
                  ),
                  request.timeoutSeconds,
                  Math.min(request.maxOperatorResultCharLimit, MAX_OPERATOR_RESULT_CHARS),
                  Math.min(request.maxOperatorResultCellCharLimit, MAX_OPERATOR_RESULT_CELL_CHARS)
                )
              }
          }
        } catch {
          case e: Exception =>
            logger.error(s"Sync execution error: ${e.getMessage}", e)
            span.recordException(e)
            errorResult(Option(e.getMessage).getOrElse("Unknown error"))
        }
      if (!result.success) span.setStatus(StatusCode.ERROR)
      result
    } catch {
      case t: Throwable =>
        span.recordException(t)
        span.setStatus(StatusCode.ERROR)
        throw t
    } finally {
      scope.close()
      span.end()
    }
  }

  private def refused(message: String): SyncExecutionResult = {
    logger.info(s"Refused to wait for an execution: $message")
    errorResult(message)
  }

  /** The answer for a wait this unit refused, or failed on: an error, saying why. */
  private def errorResult(message: String): SyncExecutionResult =
    SyncExecutionResult(
      success = false,
      state = "Error",
      operators = Map.empty,
      errors = Some(List(message))
    )

  /**
    * How many external input ports each of `targets`, a logical operator, has in `plan`, the plan
    * a run runs: the distinct port ids over its physical operators, which the unit has in place
    * of the logical operator. A HashJoin's two layers have two external input ports between
    * them, the build layer's port 0 and the probe layer's port 1.
    */
  private def expectedExternalInputsOf(
      plan: PhysicalPlan,
      targets: List[String]
  ): Map[String, Int] =
    targets.map { target =>
      target -> plan
        .getPhysicalOpsOfLogicalOp(OperatorIdentity(target))
        .flatMap(_.inputPorts.keys)
        .filterNot(_.internal)
        .map(_.id)
        .distinct
        .size
    }.toMap

  /**
    * Waits for `executionService`'s run to end, for every one of `targetOperatorIds` to complete
    * with each of its external input ports reporting (`targetExpectedExternalInputs`), or for an
    * operator to log an error, at most `timeoutSeconds`; then answers what the run produced.
    */
  private def awaitResults(
      executionService: WorkflowExecutionService,
      targetOperatorIds: List[String],
      targetExpectedExternalInputs: Map[String, Int],
      timeoutSeconds: Int,
      maxOperatorResultCharLimit: Int,
      maxOperatorResultCellCharLimit: Int
  ): SyncExecutionResult = {
    // Snapshot before subscribing — handles the race where a fast execution finishes
    // before the Observable below sees any state change.
    val currentState = executionService.executionStateStore.metadataStore.getState
    val currentConsoleState = executionService.executionStateStore.consoleStore.getState
    val currentStatsState = executionService.executionStateStore.statsStore.getState

    def allTargetsCompleted(stats: ExecutionStatsStore): Boolean = {
      targetOperatorIds.nonEmpty && targetOperatorIds.forall { opId =>
        stats.operatorInfo
          .get(opId)
          .exists(isTargetFinished(_, targetExpectedExternalInputs.getOrElse(opId, 0)))
      }
    }

    val terminationReason: TerminationReason =
      if (isTerminalState(currentState.state)) {
        TerminalStateReached(currentState)
      } else if (hasConsoleError(currentConsoleState)) {
        ConsoleErrorDetected(currentConsoleState)
      } else if (allTargetsCompleted(currentStatsState)) {
        TargetResultsReady(currentStatsState)
      } else {
        val terminalStateObservable: Observable[TerminationReason] =
          executionService.executionStateStore.metadataStore.getStateObservable
            .filter((state: ExecutionMetadataStore) => isTerminalState(state.state))
            .map[TerminationReason](state => TerminalStateReached(state))

        val consoleErrorObservable: Observable[TerminationReason] =
          executionService.executionStateStore.consoleStore.getStateObservable
            .filter((consoleState: ExecutionConsoleStore) => hasConsoleError(consoleState))
            .map[TerminationReason](consoleState => ConsoleErrorDetected(consoleState))

        val targetResultsObservable: Observable[TerminationReason] =
          executionService.executionStateStore.statsStore.getStateObservable
            .filter((stats: ExecutionStatsStore) => allTargetsCompleted(stats))
            .map[TerminationReason](stats => TargetResultsReady(stats))

        try {
          Observable
            .amb(
              java.util.Arrays.asList(
                terminalStateObservable,
                consoleErrorObservable,
                targetResultsObservable
              )
            )
            .firstOrError()
            .timeout(timeoutSeconds.toLong, TimeUnit.SECONDS)
            .blockingGet()
        } catch {
          case e: Exception if isCausedByTimeout(e) =>
            executionService.end(KILLED, reason = Some(StoppedByCaller))
            return SyncExecutionResult(
              success = false,
              state = "Killed",
              operators = Map.empty,
              errors = Some(List(s"Timeout after $timeoutSeconds seconds"))
            )
          case e: Exception =>
            logger.error(s"Error waiting for execution: ${e.getMessage}", e)
            return errorResult(e.getMessage)
        }
      }

    val (finalState, terminatedByConsoleError, terminatedByTargetResults) =
      terminationReason match {
        case TerminalStateReached(state) =>
          (state, false, false)
        case ConsoleErrorDetected(_) =>
          executionService.end(KILLED, reason = Some(StoppedByCaller))
          (executionService.executionStateStore.metadataStore.getState, true, false)
        case TargetResultsReady(_) =>
          // RegionExecutionManager caches upstream results asynchronously after operators
          // complete; sleep gives that caching a chance to finish before we shut down the client.
          // TODO: replace with a synchronous signal from the engine.
          Thread.sleep(500)
          // The run ends COMPLETED — we have everything we asked for, even though the engine
          // is stopped short of its end.
          executionService.end(
            COMPLETED,
            reason = Some("stopped once its target operators finished")
          )
          (executionService.executionStateStore.metadataStore.getState, false, true)
      }

    // Let the result writer flush before we read storage.
    Thread.sleep(500)

    // The console in the lake lags the in-memory store; pass the latter so error extraction
    // can fall back when the messages have not landed yet.
    val inMemoryConsoleState = terminationReason match {
      case ConsoleErrorDetected(consoleState) => Some(consoleState)
      case _                                  => None
    }

    val operatorInfos = collectOperatorInfos(
      executionService,
      targetOperatorIds,
      maxOperatorResultCharLimit,
      maxOperatorResultCellCharLimit,
      inMemoryConsoleState
    )

    val fatalErrors = finalState.fatalErrors
      .map(err => s"${err.`type`}: ${err.message}")
      .toList

    val hasOperatorConsoleError = operatorInfos.values.exists(_.error.isDefined)

    val stateString =
      if (terminatedByConsoleError) "Failed"
      else if (terminatedByTargetResults) "Completed"
      else stateToString(finalState.state)

    val isSuccess = (finalState.state == COMPLETED || terminatedByTargetResults) &&
      !hasOperatorConsoleError && !terminatedByConsoleError

    SyncExecutionResult(
      success = isSuccess,
      state = stateString,
      operators = operatorInfos,
      errors = if (fatalErrors.nonEmpty) Some(fatalErrors) else None
    )
  }

  private def collectOperatorInfos(
      executionService: WorkflowExecutionService,
      targetOperatorIds: List[String],
      maxOperatorResultCharLimit: Int,
      maxOperatorResultCellCharLimit: Int,
      inMemoryConsoleState: Option[ExecutionConsoleStore] = None
  ): Map[String, OperatorInfo] = {
    val operatorInfos = mutable.Map[String, OperatorInfo]()

    // The console is read from the lake, where the run's record stores it: the run has ended,
    // so its record is written out, and this waits a moment for that.
    executionService.executionStateStore.recorder.awaitIdle(RecordPatience)
    val context = executionService.workflowContext
    val consoleUri =
      ConsoleMessageStore.consoleUri(context.workflowId, context.executionId, context.warehouse)

    val statsState = executionService.executionStateStore.statsStore.getState
    val operatorStats = statsState.operatorInfo

    val baseTargetOps = if (targetOperatorIds.nonEmpty) {
      targetOperatorIds
    } else {
      operatorStats.keys.toList
    }

    // Pull in any operator that logged a console error even if it isn't a target —
    // otherwise the caller can't see why an upstream op failed.
    val consoleErrorOps = inMemoryConsoleState
      .map { consoleState =>
        consoleState.operatorConsole.keys.toList
      }
      .getOrElse(List.empty)

    val targetOps = (baseTargetOps ++ consoleErrorOps).distinct

    for (opId <- targetOps) {
      val stats = operatorStats.get(opId)
      val (state, inputTuples, outputTuples): (String, Long, Long) = stats match {
        case Some(s) =>
          val inputCount = s.operatorStatistics.inputMetrics.map(_.tupleMetrics.count).sum
          val outputCount = s.operatorStatistics.outputMetrics.map(_.tupleMetrics.count).sum
          (stateToString(s.operatorState), inputCount, outputCount)
        case None => ("Unknown", 0L, 0L)
      }

      val inputPortShapes: Option[List[PortShape]] = stats
        .map { s =>
          s.operatorStatistics.inputMetrics.map { pm =>
            PortShape(pm.portId.id, pm.tupleMetrics.count)
          }.toList
        }
        .filter(_.nonEmpty)

      val (resultMode, result, totalRowCount, displayedRows, truncated) =
        collectOperatorResult(
          executionService.executionStateStore.resultUris,
          opId,
          maxOperatorResultCharLimit,
          maxOperatorResultCellCharLimit
        )

      // The lake is authoritative once written; fall back to in-memory state for runs whose
      // console has not been stored yet.
      val storedConsoleLogs = collectConsoleLogs(consoleUri, opId)
      val consoleLogs = storedConsoleLogs.orElse {
        inMemoryConsoleState.flatMap { consoleState =>
          consoleState.operatorConsole
            .get(opId)
            .map { opConsole =>
              opConsole.consoleMessages.map { msg =>
                ConsoleMessageInfo(
                  msgType = msg.msgType.name,
                  title = msg.title,
                  message = msg.message
                )
              }.toList
            }
            .filter(_.nonEmpty)
        }
      }

      // Python writes the full error text to `message`; Scala writes it to `title`
      // (with a stack trace in `message`). Pick whichever is longer to avoid losing detail.
      val errorMsg = consoleLogs.flatMap(
        _.find(_.msgType == "ERROR").map { e =>
          if (e.message.nonEmpty && e.message.length > e.title.length) e.message
          else e.title
        }
      )

      // Convention: PRINT messages prefixed with "WARNING: " surface as warnings.
      val warningMsgs = consoleLogs
        .map(_.filter(_.title.startsWith("WARNING: ")).map(_.title))
        .filter(_.nonEmpty)

      operatorInfos(opId) = OperatorInfo(
        state = state,
        inputTuples = inputTuples,
        outputTuples = outputTuples,
        inputPortShapes = inputPortShapes,
        resultMode = resultMode,
        result = result,
        totalRowCount = totalRowCount,
        displayedRows = displayedRows,
        truncated = truncated,
        consoleLogs = consoleLogs,
        error = errorMsg,
        warnings = warningMsgs
      )
    }

    operatorInfos.toMap
  }

  /**
    * Symmetric truncation: fill half the char budget from the front of the result, keep a
    * sliding-window of the most recent tuples for the back half. Returns a JSON array;
    * serialization to table/toon format happens in agent-service.
    *
    * @param resultUris where the results of the run are, as its engine reported them
    */
  private def collectOperatorResult(
      resultUris: ResultUris,
      opId: String,
      maxOperatorResultCharLimit: Int,
      maxOperatorResultCellCharLimit: Int
  ): (String, Option[Any], Option[Int], Option[Int], Option[Boolean]) = {
    import com.fasterxml.jackson.databind.node.ObjectNode

    try {
      resultUris.of(OperatorIdentity(opId), PortIdentity()) match {
        case Some(storageUri) =>
          // Refuse to read a per-user-warehouse result while the feature is off (#6930).
          WarehouseReadGuard.assertReadable(storageUri)
          val document = DocumentFactory
            .openDocument(storageUri)
            ._1
            .asInstanceOf[VirtualDocument[Tuple]]

          val totalCount = document.getCount.toInt
          val mapper = new ObjectMapper()
          val tupleIterator = document.get()

          if (totalCount == 0 || !tupleIterator.hasNext) {
            return (
              "table",
              Some(List.empty[ObjectNode].asJava),
              Some(0),
              Some(0),
              Some(false)
            )
          }

          // A single tuple with html-content / json-content is a visualization payload —
          // the frontend renders it as an iframe rather than a table.
          val firstTuple = tupleIterator.next()
          if (totalCount == 1 && isVisualizationTuple(firstTuple)) {
            val jsonResults =
              TupleUtils.convertTuplesToJson(List(firstTuple), isVisualization = true)
            jsonResults.foreach(
              _.asInstanceOf[ObjectNode].put("__is_visualization__", true)
            )
            return (
              "visualization",
              Some(jsonResults),
              Some(totalCount),
              Some(1),
              Some(false)
            )
          }

          // __row_index__ preserves the original position so the frontend can show
          // "row N" correctly after symmetric truncation drops the middle.
          var rowIndex = 0
          val firstJson = TupleUtils.convertTuplesToJson(List(firstTuple)).head
          val truncatedFirst = truncateSingleTuple(firstJson, maxOperatorResultCellCharLimit)
          truncatedFirst.put("__row_index__", rowIndex)
          val firstSize = estimateTupleSize(truncatedFirst, mapper)

          if (firstSize >= maxOperatorResultCharLimit) {
            return (
              "table",
              Some(List(truncatedFirst).asJava),
              Some(totalCount),
              Some(1),
              Some(true)
            )
          }

          val halfLimit = maxOperatorResultCharLimit / 2
          val truncationNoticeSize = 50 // reserved for the "...skipped..." marker

          val frontTuples = mutable.ListBuffer[ObjectNode](truncatedFirst)
          var frontSize = firstSize
          var processedCount = 1

          while (tupleIterator.hasNext && frontSize < halfLimit) {
            val tuple = tupleIterator.next()
            rowIndex += 1
            processedCount += 1
            val jsonTuple = TupleUtils.convertTuplesToJson(List(tuple)).head
            val truncatedTuple = truncateSingleTuple(jsonTuple, maxOperatorResultCellCharLimit)
            truncatedTuple.put("__row_index__", rowIndex)
            val tupleSize = estimateTupleSize(truncatedTuple, mapper)

            if (frontSize + tupleSize <= halfLimit) {
              frontTuples += truncatedTuple
              frontSize += tupleSize
            } else {
              // Front is full — switch to a sliding window for the back half.
              val backBuffer = mutable.ArrayBuffer[(ObjectNode, Int)]()
              backBuffer += ((truncatedTuple, tupleSize))
              var backSize = tupleSize

              while (tupleIterator.hasNext) {
                val t = tupleIterator.next()
                rowIndex += 1
                processedCount += 1
                val jt = TupleUtils.convertTuplesToJson(List(t)).head
                val tt = truncateSingleTuple(jt, maxOperatorResultCellCharLimit)
                tt.put("__row_index__", rowIndex)
                val ts = estimateTupleSize(tt, mapper)

                backBuffer += ((tt, ts))
                backSize += ts

                while (backSize > halfLimit - truncationNoticeSize && backBuffer.size > 1) {
                  val (_, removedSize) = backBuffer.remove(0)
                  backSize -= removedSize
                }
              }

              val backTuples = backBuffer.map(_._1).toList
              val allTuples = frontTuples.toList ++ backTuples
              val skippedRows = totalCount - allTuples.size

              return (
                "table",
                Some(allTuples.asJava),
                Some(totalCount),
                Some(allTuples.size),
                Some(skippedRows > 0)
              )
            }
          }

          if (tupleIterator.hasNext) {
            val backBuffer = mutable.ArrayBuffer[(ObjectNode, Int)]()
            var backSize = 0

            while (tupleIterator.hasNext) {
              val t = tupleIterator.next()
              rowIndex += 1
              processedCount += 1
              val jt = TupleUtils.convertTuplesToJson(List(t)).head
              val tt = truncateSingleTuple(jt, maxOperatorResultCellCharLimit)
              tt.put("__row_index__", rowIndex)
              val ts = estimateTupleSize(tt, mapper)

              backBuffer += ((tt, ts))
              backSize += ts

              while (backSize > halfLimit - truncationNoticeSize && backBuffer.size > 1) {
                val (_, removedSize) = backBuffer.remove(0)
                backSize -= removedSize
              }
            }

            val backTuples = backBuffer.map(_._1).toList
            val allTuples = frontTuples.toList ++ backTuples
            val skippedRows = totalCount - allTuples.size

            (
              "table",
              Some(allTuples.asJava),
              Some(totalCount),
              Some(allTuples.size),
              Some(skippedRows > 0)
            )
          } else {
            (
              "table",
              Some(frontTuples.toList.asJava),
              Some(totalCount),
              Some(frontTuples.size),
              Some(false)
            )
          }

        case None =>
          ("table", None, None, None, None)
      }
    } catch {
      // A kill-switch refusal must reach the caller instead of degrading into an
      // empty result (#6930); every other failure keeps the existing behavior.
      case e: WarehouseUnavailableException => throw e
      case e: Exception =>
        logger.warn(s"Error collecting result for operator $opId: ${e.getMessage}", e)
        ("table", None, None, None, None)
    }
  }

  private def truncateSingleTuple(
      tuple: ObjectNode,
      maxCellChars: Int
  ): ObjectNode = {
    import com.fasterxml.jackson.databind.ObjectMapper
    import com.fasterxml.jackson.databind.node.TextNode

    val mapper = new ObjectMapper()
    val truncatedTuple = mapper.createObjectNode()
    val fieldNames = tuple.fieldNames()

    while (fieldNames.hasNext) {
      val fieldName = fieldNames.next()
      val fieldValue = tuple.get(fieldName)
      if (fieldValue.isTextual) {
        val text = fieldValue.asText()
        if (text.length > maxCellChars) {
          val truncatedText = symmetricTruncateCellValue(text, maxCellChars)
          truncatedTuple.set(fieldName, new TextNode(truncatedText))
        } else {
          truncatedTuple.set(fieldName, fieldValue)
        }
      } else {
        truncatedTuple.set(fieldName, fieldValue)
      }
    }
    truncatedTuple
  }

  private def estimateTupleSize(
      tuple: ObjectNode,
      mapper: ObjectMapper
  ): Int = {
    mapper.writeValueAsString(tuple).length + 1 // +1 for the array separator
  }

  private def symmetricTruncateCellValue(text: String, maxChars: Int): String = {
    if (text.length <= maxChars) {
      text
    } else {
      val notice = "...[truncated]..."
      val availableChars = maxChars - notice.length
      if (availableChars <= 0) {
        text.substring(0, maxChars)
      } else {
        val halfChars = availableChars / 2
        text.substring(0, halfChars) + notice + text.substring(text.length - halfChars)
      }
    }
  }

  private def isVisualizationTuple(tuple: Tuple): Boolean = {
    try {
      val schema = tuple.getSchema
      val fieldNames = schema.getAttributes.map(_.getName)
      fieldNames.exists(name => name == "html-content" || name == "json-content")
    } catch {
      case _: Exception => false
    }
  }

  /**
    * The console messages of operator `opId` in the console table at `consoleUri`, oldest
    * first, at most [[MaxConsoleMessages]]; None when the table holds none of the operator's,
    * or cannot be read.
    */
  private def collectConsoleLogs(
      consoleUri: URI,
      opId: String
  ): Option[List[ConsoleMessageInfo]] = {
    try {
      // Refuse to read per-user-warehouse console messages while the feature is off (#6930).
      WarehouseReadGuard.assertReadable(consoleUri)
      val (rows, _) = ConsoleMessageStore.read(consoleUri, Some(opId), 0, MaxConsoleMessages)
      val messages = rows.map(row => ConsoleMessageInfo(row.msgType, row.title, row.message))
      if (messages.nonEmpty) Some(messages.toList) else None
    } catch {
      // A kill-switch refusal must reach the caller instead of degrading into an
      // empty result (#6930); every other failure keeps the existing behavior.
      case e: WarehouseUnavailableException => throw e
      case _: Exception                     => None
    }
  }

  /**
    * Whether a target operator that reports `metrics` has finished, given how many external
    * input ports it has in the plan.
    *
    * COMPLETED is required, not just "has output", so upstream operators finish flushing their
    * data downstream before the execution is torn down. Multi-region operators (e.g., HashJoin:
    * build region then probe region) report their aggregated logical state as COMPLETED for a
    * brief window after the first region terminates and before the second region's workers are
    * added to regionExecutions. That window is guarded against by also requiring every external
    * input port of the target to be present in the operator's input metrics: port-1 stats only
    * appear once probe actually starts consuming, which closes the race.
    *
    * A target the execution reuses has finished as it is: it had no worker and read no input,
    * and its result is the one an earlier execution saved.
    */
  private def isTargetFinished(metrics: OperatorMetrics, expectedExternalInputs: Int): Boolean = {
    val externalInputPortsReporting =
      metrics.operatorStatistics.inputMetrics.count(!_.portId.internal)
    metrics.operatorState == COMPLETED &&
    (metrics.reusedFromCache || externalInputPortsReporting >= expectedExternalInputs)
  }

  private def isTerminalState(state: WorkflowAggregatedState): Boolean = {
    state match {
      case COMPLETED | FAILED | KILLED | TERMINATED => true
      case _                                        => false
    }
  }

  private def isCausedByTimeout(error: Throwable): Boolean = {
    val visited = new java.util.IdentityHashMap[Throwable, java.lang.Boolean]()

    @scala.annotation.tailrec
    def loop(current: Throwable): Boolean =
      current match {
        case null                                                                => false
        case _: java.util.concurrent.TimeoutException                            => true
        case throwable if visited.put(throwable, java.lang.Boolean.TRUE) != null => false
        case throwable                                                           => loop(throwable.getCause)
      }

    loop(error)
  }

  private def hasConsoleError(consoleState: ExecutionConsoleStore): Boolean = {
    consoleState.operatorConsole.values.exists { opConsole =>
      opConsole.consoleMessages.exists(_.msgType == ConsoleMessageType.ERROR)
    }
  }

  private def stateToString(state: WorkflowAggregatedState): String = {
    state match {
      case UNINITIALIZED => "Uninitialized"
      case READY         => "Ready"
      case RUNNING       => "Running"
      case PAUSING       => "Pausing"
      case PAUSED        => "Paused"
      case RESUMING      => "Resuming"
      case COMPLETED     => "Completed"
      case FAILED        => "Failed"
      case KILLED        => "Killed"
      case TERMINATED    => "Terminated"
      case _             => "Unknown"
    }
  }

  @GET
  @Path("/health")
  def healthCheck: Map[String, String] = Map("status" -> "ok")
}
