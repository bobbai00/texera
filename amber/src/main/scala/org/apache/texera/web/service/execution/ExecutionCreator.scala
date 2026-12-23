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
import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.storage.ExecutionTables
import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.{
  CostHints,
  ExecutionPlan,
  GlobalPortIdentity,
  PhysicalPlanCodec,
  ReplaySource
}
import org.apache.texera.amber.engine.architecture.scheduling.ResultReuse
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.amber.core.workflowruntimestate.WorkflowFatalError
import org.apache.texera.common.config.{ApplicationConfig, StorageConfig}
import org.apache.texera.dao.{SqlServer, WorkflowExecutionStatus}
import org.apache.texera.dao.jooq.generated.Tables.{
  MESSAGE,
  WORKFLOW_COMPUTING_UNIT,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.{
  AccessLevel,
  ComputingUnitNodes,
  ComputingUnits,
  ResourceAccess,
  Results,
  WorkflowContents
}
import org.apache.texera.web.model.http.request.execution.{
  AskedIn,
  AskingAgent,
  CreateExecutionRequest,
  ReplayExecutionInfo
}
import org.apache.texera.web.model.http.response.execution.CreateExecutionResponse
import org.apache.texera.web.resource.dashboard.user.workflow.{WorkflowResource, Workflows}
import org.apache.texera.web.service.WorkflowEmailNotifier.Notification
import org.apache.texera.web.service.execution.ComputingUnitClient.{
  Refused,
  Taken,
  Unanswered,
  Unreached
}
import org.apache.texera.web.service.execution.FileServiceClient.{AttachRefused, AttachUnanswered}
import org.apache.texera.web.service.execution.WorkflowCompilingService.{
  CompileRefused,
  CompileUnanswered,
  PlanRequest
}
import org.apache.texera.web.service.{ExecutionsMetadataPersistService, WorkflowEmailNotifier}

import java.net.URI
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{
  BlockingQueue,
  CompletableFuture,
  Executor,
  LinkedBlockingQueue,
  ThreadPoolExecutor,
  TimeUnit,
  TimeoutException
}
import javax.ws.rs.core.Response
import javax.ws.rs.{
  BadRequestException,
  ForbiddenException,
  InternalServerErrorException,
  WebApplicationException
}
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.util.Try
import scala.util.control.NonFatal

object ExecutionCreator {

  /** The longest text the execution's row keeps as its name. */
  val MaxColumnLength = 128

  /** The longest name the execution's row keeps of the agent that asked for it. */
  val MaxAgentNameLength = 100

  /**
    * How long the compiling service may take to answer a workflow's plan: half of the 120
    * seconds each deployment's route gives a create. The cost hints come before it, and the
    * plan's write, its files' attach and its hand-over after it.
    */
  val CompileDeadline: FiniteDuration = 60.seconds

  /**
    * How long the file service may take to give a computing unit the files a plan reads. It is
    * longer than the 30 seconds the file service itself waits for a unit that is busy before
    * it answers that the unit is, so that this answer arrives; the rest is for the links, one
    * for each file, which are made in milliseconds each (design/file-space.md).
    */
  val AttachDeadline: FiniteDuration = 45.seconds

  /**
    * The statuses of a refusal by the file service that a create answers as its own, with the
    * service's reason, since its user can act on it: a version they may no longer read (403),
    * a file that is gone (404), a unit that has ended or has no folder in the file space
    * (409), a unit that stayed busy (503).
    */
  val AttachRefusals: Set[Int] = Set(
    Response.Status.FORBIDDEN,
    Response.Status.NOT_FOUND,
    Response.Status.CONFLICT,
    Response.Status.SERVICE_UNAVAILABLE
  ).map(_.getStatusCode)

  /**
    * How long a create waits for its looks at the user's earlier executions of the workflow,
    * counted from when they begin, before its plan is compiled. A look reads a log and counts
    * the execution's results, a few requests that a busy catalog answers in seconds, and what it
    * closes in time is reused, which saves the new execution more than the wait. A look still
    * under way then goes on without the create, which reuses none of that execution's results.
    */
  val LookLimit: FiniteDuration = 10.seconds

  /**
    * How often a create looks for saved results again when one it found is gone, or was let go
    * of before it could keep it. After that it computes every result itself.
    */
  val ReuseAttempts = 3

  /**
    * A pool of at most `threads` daemon threads named after `name`, which holds the work they
    * are all busy with in `waiting`, refuses work once that is full, and lets go of a thread
    * that has had none for a minute.
    */
  private def daemonThreads(
      name: String,
      threads: Int,
      waiting: BlockingQueue[Runnable]
  ): ThreadPoolExecutor = {
    val count = new AtomicInteger()
    val pool = new ThreadPoolExecutor(
      threads,
      threads,
      1,
      TimeUnit.MINUTES,
      waiting,
      (task: Runnable) => {
        val thread = new Thread(task, s"$name-${count.incrementAndGet()}")
        thread.setDaemon(true)
        thread
      }
    )
    pool.allowCoreThreadTimeOut(true)
    pool
  }

  /** What a create is made of, once its request is checked. */
  private case class CheckedRequest(
      wid: Long,
      computingUnitId: Int,
      executionName: String,
      workflow: JsonNode,
      target: Option[String],
      emailNotificationEnabled: Boolean,
      warehouseId: Option[Int],
      replay: Option[ReplayExecutionInfo],
      agent: Option[AskingAgent],
      approverUid: Option[Int]
  )

  /**
    * An execution whose row exists, and whose plan no computing unit has yet.
    *
    * @param uid       the user it is created for
    * @param cuid      the computing unit it is to run on
    * @param warehouse the warehouse it writes into; None for the shared one
    * @param replay    the replay log it replays
    * @param replayLog where it writes its own
    */
  private[execution] final case class Unstarted(
      eid: ExecutionIdentity,
      wid: WorkflowIdentity,
      uid: Int,
      cuid: Int,
      warehouse: Option[String],
      workflow: JsonNode,
      target: Option[String],
      replay: Option[ReplaySource],
      replayLog: Option[URI]
  )

  /**
    * Refuses a run of workflow `wid` on computing unit `cuid` by user `uid`: 403 without the right
    * to read the workflow or to run workflows on the unit, also for a unit that does not exist, and
    * 409 for a unit that is terminated.
    *
    * @param who the user, as whoever is told of the refusal knows them
    */
  private[execution] def requireAllowed(
      wid: Long,
      cuid: Int,
      uid: Integer,
      who: String = "You"
  ): Unit = {
    if (Workflows.levelOf(Integer.valueOf(wid.toInt), uid) < AccessLevel.Read) {
      throw new ForbiddenException(s"$who may not read workflow $wid.")
    }
    if (ComputingUnits.levelOf(Integer.valueOf(cuid), uid) < AccessLevel.Write) {
      throw new ForbiddenException(s"$who may not run workflows on computing unit $cuid.")
    }
    val terminated = SqlServer
      .getInstance()
      .createDSLContext()
      .fetchExists(
        WORKFLOW_COMPUTING_UNIT,
        WORKFLOW_COMPUTING_UNIT.CUID
          .eq(Integer.valueOf(cuid))
          .and(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNotNull)
      )
    if (terminated) {
      throw new WebApplicationException(
        s"Computing unit $cuid is terminated.",
        Response.Status.CONFLICT
      )
    }
  }

  /**
    * The plan of an execution as its computing unit is handed it, with the saved results it
    * reads, what its operators read of datasets and of models, each by its place in the file
    * space: the files its scans read
    * ([[org.apache.texera.amber.core.workflow.PhysicalPlan.inputPlaces]]), and the versions the
    * code of its operators reads as folders
    * ([[org.apache.texera.amber.core.workflow.PhysicalPlan.inputVersions]]); and the tables of the
    * versions of results its operators read
    * ([[org.apache.texera.amber.core.workflow.PhysicalPlan.inputResults]]).
    */
  private case class Planned(
      text: String,
      read: Seq[SavedResult],
      inputPlaces: Seq[String],
      inputVersions: Seq[String],
      inputResults: Seq[URI]
  )

  /**
    * What a create waits for before it looks for saved results: by each execution before it
    * that it looks at, what completes once the look is done, until `untilNanos` on the clock of
    * `System.nanoTime`.
    */
  private case class Looks(done: Seq[(Long, CompletableFuture[Void])], untilNanos: Long)

  /** A plan larger than a computing unit takes: the answer to its create, a 400. */
  private final class PlanTooLarge(message: String) extends BadRequestException(message)
}

/**
  * The workflow of a create does not compile (400): execution `eid` is recorded as failed.
  *
  * @param operatorErrors by the operator's id; see
  *                       [[org.apache.texera.common.compiler.WorkflowCompilationFailed]]
  */
final class WorkflowNotCompiled(
    val eid: Long,
    val operatorErrors: Map[String, WorkflowFatalError],
    message: String
) extends BadRequestException(message)

/**
  * Creates executions and starts them: what `POST /api/executions` on the Dashboard service
  * does. The execution's plan goes from here to the computing unit the execution is created
  * for, which starts it; no client carries it, and nothing of it is kept here.
  *
  * In this order, which decides what a refused request leaves behind:
  *  1. The request is checked: a workflow to run, and a computing unit. Otherwise 400. The
  *     workflow is not read here: what is wrong with it is the compiling service's to say.
  *  1. The user must be able to read the workflow and run workflows on the unit (403, also for a
  *     unit that does not exist), and the unit must not be terminated (409).
  *  1. A run an agent asks for names the agent, and the chat message it answers where it answers
  *     one, which must be the user's own in a chat they may write in; and whoever approved it,
  *     who must be able to write in that chat; a run asked for in no chat is approved by no one
  *     (400).
  *  1. The warehouse the run writes into and the replay log it replays, which is one of the
  *     user's own executions of the workflow, are checked (400).
  *  1. The execution's row is inserted, as Created, with where it writes its replay log when
  *     replay logs are kept, and where the email about how its run ended goes when the request
  *     asks for one. It names the version of the workflow that holds what the request sent, the
  *     newest unless that is more than the newest with its nodes moved, which is then kept as a
  *     new version (design/workflow-graph.md, "Step 4"), and the agent, the chat message and
  *     the approver the request names. No row is left by a request refused before this.
  *  1. A run an agent asks for that a person has to approve goes no further: its workflow is
  *     compiled, as the steps below have it, so that nobody is asked about one that does not
  *     compile, and it waits, with its id answered (201). It takes the place of what the agent
  *     asked for before, for the same user, of the same workflow, and that waits still, which is
  *     closed as stopped, "replaced by execution …". Once a person approves it, it goes through
  *     the steps below ([[ExecutionApprovals]]).
  *  1. Off the request's thread, the closing job's look is taken at each of the user's earlier
  *     executions of the workflow that is still open, on whatever unit, and one whose log shows
  *     how it ended is closed, without waiting for the job ([[OpenExecutionLook.closeIfEnded]]):
  *     an execution that ended seconds ago keeps results the new one may reuse, and they are
  *     counted at its close. Whatever else is decided about one is left to the job, and another
  *     user's executions are not looked at, as their results are never reused. Once its plan is
  *     compiled, the create waits for the looks until [[ExecutionCreator.LookLimit]] after they
  *     began, and goes on without those still under way. The results that give way to those of
  *     a closed execution are let go of after its close ([[ExecutionExpiry.releaseReplaced]]),
  *     which the create does not wait for.
  *  1. The workflow compiling service is asked for the plan of the user's run, with the user's
  *     own token ([[WorkflowCompilingService.planToRun]]): it compiles the workflow (with a
  *     target, the operation that makes the target and what is upstream of it) under the
  *     workflow's settings and the site's as they stand, and resolves what the workflow names as
  *     the user may read it ([[org.apache.texera.common.compiler.PlanToRun]]). A workflow that
  *     does not compile closes the row as failed, "compile error: …" with one operator's error,
  *     and is answered with each operator's error ([[WorkflowNotCompiled]], 400); so does a
  *     workflow the compiler cannot read, such as one whose reads form a cycle, whose settings
  *     allow no plan, or whose target it does not have, with why (400). A service that does not answer by the deadline closes the row as
  *     failed, "its plan could not be made" (504), and so does one that cannot be reached or
  *     has too many compiles waiting (503).
  *  1. What the plan needs that only this service has is added to it: the cost hints of the
  *     user's newest completed run of the workflow; the replay log it replays and the one it
  *     writes; and the saved results it reads in place of computing them. A plan that cannot
  *     be made for another reason, such as the storage not answering while the cost hints are
  *     read, closes the row as failed too (500).
  *  1. The environment version each Python operator of the plan runs in, and the build of it
  *     the unit runs, are recorded, a row each ([[ExecutionEnvironments.record]]), which the
  *     execution's history shows. A record that fails closes the row as failed, "its plan could
  *     not be made" (500).
  *  1. The saved results are those the user's earlier executions of the workflow keep for
  *     output ports of the plan whose key is unchanged ([[KeptResults.find]]): the key of a
  *     port is a hash of its operator and everything upstream of it, with the files they read
  *     ([[KeptResults.keysOf]]). Of those found, the plan holds the ones the execution reads
  *     ([[ResultReuse]]), each of which must still be in the lake. None is looked for in a
  *     plan with a loop, nor for an execution that replays or writes a replay log: such an
  *     execution computes every result itself.
  *  1. A plan larger than a computing unit takes ([[PhysicalPlanCodec.MaxPlanBytes]]) closes the
  *     row as failed, "its plan is too large" (400).
  *  1. The operations of the plan are recorded, a row each, with whether the execution reads
  *     saved results of it in place of executing it ([[OperatorExecutions.record]]), once the
  *     results it keeps are: the record of each operation of the run, which its close completes.
  *  1. The results the execution keeps are recorded, a row each ([[KeptResults.keep]]), with
  *     the key of its port: those its plan stores, and each saved result it reads. The result
  *     service lists and reads the execution's results by them, and a later execution finds
  *     them by the key. The row of a saved result names that result's table, so nothing is
  *     copied, and the table stays for as long as the execution may read it. A saved result
  *     that was let go of since it was found is not kept: the plan is made again without it. A
  *     record that fails closes the row as failed, "its plan could not be made" (500).
  *  1. The unit is given the files the plan's operators read: the file service is asked, with
  *     the user's own token, to attach them to the unit ([[FileServiceClient.attach]]), each
  *     by the place in the file space the plan holds for it. They are the files its scans
  *     read, and every file of each version of a dataset or of a model the code of an operator
  *     reads as a folder. The unit's workers then find them in the unit's folder of the file
  *     space (design/file-space.md). A plan that reads none asks nothing. A file service that
  *     refuses closes the row as failed, "its computing unit was not given its files: …" with
  *     the service's reason, and the create is answered with it: 403 for a version the user
  *     may no longer read, 404 for a file that is gone, 409 for a unit that has ended or has
  *     no folder in the file space, 503 for a unit that stayed busy. A service that cannot be
  *     reached closes the row too (503), and so does one that does not answer by
  *     [[ExecutionCreator.AttachDeadline]] (504), or that fails (500).
  *  1. The execution's namespace is made in the warehouse it writes into, and on a REST catalog
  *     the token its unit writes there with, which also reads the tables of the saved results
  *     in the plan ([[ExecutionCatalogAccess.open]]). A catalog that cannot do that closes the
  *     row as failed, "its plan could not be made" (500).
  *  1. The plan is handed to the computing unit, for the user, with the token
  *     ([[ComputingUnitClient.start]]), and the unit starts the execution: the execution's id is
  *     answered (201). A unit that refuses the start closes the row as failed, with the unit's
  *     reason (409), and so does a unit that cannot be reached (503). A unit that was sent the
  *     plan and does not answer may have started the execution: the row stays open (504), with
  *     its namespace and its token, and the closing job closes it by what its log shows.
  *
  * A create fails in one way: with the JAX-RS exception of its status, which the Dashboard answers
  * as `{"code", "message"}`. One that fails once its row exists and before a unit may have the
  * plan closes the row itself ([[ExecutionRecords.close]]): no engine and no log will ever say
  * how such an execution ended. It also lets go of the results it had recorded, drops the
  * execution's namespace, with any table a start the unit refused made in it, and ends what its
  * token can do ([[ExecutionCatalogAccess.drop]]). No email is sent about it: the user is
  * looking at the failure.
  *
  * @param units         hands the plan to the execution's computing unit
  * @param files         gives the execution's computing unit the files and the versions of
  *                      datasets and of models its plan reads
  * @param replayLogRoot where runs keep their replay logs; None when they keep none
  * @param background    looks at the user's earlier executions of the workflow, and lets go of
  *                      what gives way to those it closes, off the request's thread
  * @param access        makes the execution's namespace and token, and drops them
  * @param lookLimit     how long after its looks at the earlier executions began a create waits
  *                      for them
  */
class ExecutionCreator(
    compiling: WorkflowCompilingService = WorkflowCompilingService.forDeployment,
    units: ComputingUnitClient = ComputingUnitClient.forDeployment,
    files: FileServiceClient = FileServiceClient.forDeployment,
    replayLogRoot: Option[URI] = ApplicationConfig.faultToleranceLogRootFolder,
    warehousesEnabled: Boolean = StorageConfig.warehouseEnabled,
    costHints: CostHintsLoader = new CostHintsLoader(),
    background: Executor = ExecutionCreator.daemonThreads(
      "execution-closing-earlier",
      threads = 4,
      waiting = new LinkedBlockingQueue[Runnable]()
    ),
    closer: ExecutionCloser = new ExecutionCloser(),
    compileDeadline: FiniteDuration = ExecutionCreator.CompileDeadline,
    expiry: ExecutionExpiry = ExecutionExpiry.forDeployment,
    access: ExecutionCatalogAccess = ExecutionCatalogAccess.forDeployment,
    lookLimit: FiniteDuration = ExecutionCreator.LookLimit
) extends LazyLogging {
  import ExecutionCreator.{
    AttachDeadline,
    AttachRefusals,
    CheckedRequest,
    Looks,
    MaxAgentNameLength,
    MaxColumnLength,
    PlanTooLarge,
    Planned,
    ReuseAttempts,
    Unstarted,
    requireAllowed
  }
  import PhysicalPlanCodec.MaxPlanBytes

  // The closing job's settings, with this service's switch of per-user warehouses: a create acts
  // on a close with the ending a log shows alone, which no other setting changes.
  private val look = new OpenExecutionLook(
    ExecutionClosing.Settings.configured.copy(warehousesEnabled = warehousesEnabled),
    closer,
    releaseReplaced,
    () => System.currentTimeMillis()
  )

  /**
    * Creates the execution `request` asks for, for `user`, in the steps this class describes.
    *
    * @param requestUri    the URI the request came to: the email about the run links to the
    *                      workflow on its host
    * @param authorization the request's `Authorization` header: the user's own token, which the
    *                      compiling service is asked for the plan with, and the file service
    *                      for the plan's files
    * @throws WebApplicationException with the status of the step that refused the request or
    *                                 failed; a [[WorkflowNotCompiled]] when the workflow does not
    *                                 compile
    */
  def create(
      request: CreateExecutionRequest,
      user: User,
      requestUri: URI,
      authorization: String
  ): CreateExecutionResponse = {
    val uid = Option(user).flatMap(u => Option(u.getUid)).getOrElse {
      throw new ForbiddenException("An execution is created for a signed-in user.")
    }
    val checked = checkedRequest(request)
    val wid = WorkflowIdentity(checked.wid)
    requireAllowed(checked.wid, checked.computingUnitId, uid)
    requireAskedIn(checked, uid)
    val warehouse =
      try {
        ExecutionWarehouse.resolveLakekeeperWarehouseName(
          checked.warehouseId,
          uid,
          warehousesEnabled
        )
      } catch {
        case refused: IllegalArgumentException => throw new BadRequestException(refused.getMessage)
      }
    val replay = checked.replay.map(replaySourceOf(checked.wid, uid, _))
    // Kept in the row, which only this service reads: an address is no part of the plan a
    // computing unit is handed.
    val notification = notificationFor(checked, user, requestUri).map(Notification.toJson)

    val (eid, replayLog) = ExecutionsMetadataPersistService.insertCreatedExecution(
      wid,
      objectMapper.writeValueAsString(checked.workflow),
      uid,
      checked.executionName,
      checked.computingUnitId,
      checked.warehouseId,
      replayLogRoot,
      notification,
      checked.target,
      checked.agent,
      checked.approverUid
    )
    logger.info(
      s"Execution ${eid.id} of workflow ${checked.wid} is created for user $uid on computing " +
        s"unit ${checked.computingUnitId}."
    )
    // From here the row exists: whatever fails before a unit may have the plan closes it as
    // failed, with why, so it does not stay open although no unit can ever start it.
    val execution = Unstarted(
      eid,
      wid,
      uid,
      checked.computingUnitId,
      warehouse,
      checked.workflow,
      checked.target,
      replay,
      replayLog
    )
    checked.agent.filter(_.awaitsApproval) match {
      case Some(agent) => awaitApproval(execution, agent, authorization)
      case None        => start(execution, authorization)
    }
    CreateExecutionResponse(eid.id)
  }

  /**
    * Has `execution`, which `agent` asked for, wait for a person to approve it. What was compiled is
    * not kept: the plan is made when the execution is started, with what holds by then.
    */
  private def awaitApproval(
      execution: Unstarted,
      agent: AskingAgent,
      authorization: String
  ): Unit = {
    import execution.{eid, uid, warehouse, wid}
    closingOnFailure(eid, warehouse, planNotMade) {
      compiled(execution, authorization)
      ExecutionRecords.awaitApproval(eid.id)
    }
    ExecutionRecords.closeUnapprovedBefore(
      eid.id,
      wid.id,
      uid,
      agent.name,
      ExecutionClosing.replacedBy(eid.id),
      System.currentTimeMillis()
    )
    logger.info(
      s"Execution ${eid.id} of workflow ${wid.id} waits for a person to approve it: " +
        s"${agent.name} asked for it for user $uid."
    )
  }

  /** The plan the compiling service makes for `execution`, as the service writes it. */
  private def compiled(execution: Unstarted, authorization: String): String =
    compiling.planToRun(
      PlanRequest(
        execution.wid.id,
        execution.eid.id,
        execution.warehouse,
        execution.workflow,
        execution.target,
        gpu = ComputingUnitNodes.hasGpu(
          SqlServer.getInstance().createDSLContext(),
          Integer.valueOf(execution.cuid)
        )
      ),
      authorization,
      compileDeadline
    )

  /**
    * Starts `execution` on its computing unit: the steps this class describes from the looks at
    * the user's earlier executions on.
    *
    * @param authorization the `Authorization` header with a token of the user it is created for
    * @throws WebApplicationException as [[create]] does, with the status of the step that failed
    */
  private[execution] def start(execution: Unstarted, authorization: String): Unit = {
    import execution.{cuid, eid, replay, replayLog, uid, warehouse, wid}
    val earlierClosed = closingEarlier(eid, wid, uid)
    val planned = closingOnFailure(eid, warehouse, planNotMade) {
      val hints = costHints.load(wid.id, uid)
      val made = compiled(execution, authorization)
      awaitClosed(earlierClosed, eid)
      val graph = WorkflowContents.graphOf(execution.workflow)
      val keeps =
        Results.keptAs(
          SqlServer.getInstance().createDSLContext(),
          Integer.valueOf(Math.toIntExact(wid.id)),
          graph
        )
      val operations = graph.operations.map(_.id).toSet
      plannedFrom(made, wid, eid, uid, warehouse, hints, replay, replayLog, keeps, operations)
    }
    // Before the unit is handed the plan: a worker opens a file where the unit has its folder
    // of the file space mounted, and fails when the file is not there.
    if (planned.inputPlaces.nonEmpty || planned.inputVersions.nonEmpty) {
      closingOnFailure(eid, warehouse, filesNotAttached)(
        files.attach(
          cuid,
          planned.inputPlaces,
          planned.inputVersions,
          authorization,
          AttachDeadline
        )
      )
      logger.info(
        s"Computing unit $cuid has the ${planned.inputPlaces.size} files and the " +
          s"${planned.inputVersions.size} versions of datasets and of models execution " +
          s"${eid.id} reads."
      )
    }
    val catalogToken = closingOnFailure(eid, warehouse, planNotMade)(
      access.open(eid.id, warehouse, planned.read.map(_.uri) ++ planned.inputResults)
    )
    handOver(eid, cuid, planned.text, uid, warehouse, catalogToken)
  }

  /**
    * Hands `plan`, the plan of execution `eid`, to computing unit `cuid`, which starts the
    * execution, with the token its catalog requests carry. A unit that refuses it, or that
    * nothing reached, never has the plan: the row is closed as failed, with why. A unit that was
    * sent the plan and did not answer may run it: the row is left open.
    *
    * @param warehouse the warehouse the execution writes into
    * @throws WebApplicationException 409 with the unit's reason, 503, or 504
    */
  private def handOver(
      eid: ExecutionIdentity,
      cuid: Int,
      plan: String,
      uid: Int,
      warehouse: Option[String],
      catalogToken: Option[String]
  ): Unit =
    units.start(cuid, plan, uid, catalogToken) match {
      case Taken =>
        logger.info(s"Execution ${eid.id} is started on computing unit $cuid.")
      case Refused(why) =>
        logger.info(s"Computing unit $cuid did not start execution ${eid.id}: $why")
        closeUnstartable(eid, ExecutionClosing.notStartedByUnit(why), warehouse)
        throw new WebApplicationException(
          s"Execution ${eid.id} could not be started on computing unit $cuid. $why",
          Response.Status.CONFLICT
        )
      case Unreached(cause) =>
        logger.warn(
          s"Computing unit $cuid could not be reached to start execution ${eid.id}.",
          cause
        )
        closeUnstartable(eid, ExecutionClosing.UnitUnreachable, warehouse)
        throw new WebApplicationException(
          s"Execution ${eid.id} could not be started: computing unit $cuid could not be reached.",
          Response.Status.SERVICE_UNAVAILABLE
        )
      case Unanswered(cause) =>
        logger.warn(
          s"Computing unit $cuid did not answer whether it started execution ${eid.id}.",
          cause
        )
        throw new WebApplicationException(
          s"Computing unit $cuid did not answer whether it started execution ${eid.id}. " +
            "It may be running.",
          Response.Status.GATEWAY_TIMEOUT
        )
    }

  /**
    * `plan` written out as the computing unit of execution `eid` is handed it, refused when it
    * is larger than a unit takes ([[requireFits]]). A plan is written between the look for the
    * saved results it reads and their recording: the method is open to its package so that a
    * suite can let go of one there.
    */
  private[execution] def written(eid: ExecutionIdentity, plan: ExecutionPlan): String = {
    val text = PhysicalPlanCodec.toJson(PhysicalPlanCodec.encode(plan))
    requireFits(eid, text)
    text
  }

  /**
    * Refuses (400) the plan of execution `eid` when it is larger than a computing unit takes
    * ([[MaxPlanBytes]]): the workflow's doing, as the files it lists make the plan.
    */
  private def requireFits(eid: ExecutionIdentity, plan: String): Unit =
    PhysicalPlanCodec.oversizeMiB(plan).foreach { mib =>
      throw new PlanTooLarge(
        String.format(
          Locale.ROOT,
          "Execution %d could not be created. Its plan is %.1f MiB, and a plan may be at most " +
            "%d MiB. A plan names each file its operators read, so a workflow that lists " +
            "fewer files makes a smaller plan.",
          Long.box(eid.id),
          Double.box(mib),
          Int.box(MaxPlanBytes / (1024 * 1024))
        )
      )
    }

  /**
    * Has `background` take a look at each execution of workflow `wid` that user `uid` made
    * before execution `eid` and that is still open, which closes it if its log shows how it
    * ended ([[OpenExecutionLook.closeIfEnded]]). Executions that cannot be listed, and one that
    * cannot be handed over, are left to the closing job, which is logged.
    */
  private def closingEarlier(eid: ExecutionIdentity, wid: WorkflowIdentity, uid: Int): Looks = {
    val untilNanos = System.nanoTime() + lookLimit.toNanos
    val earlier =
      try ExecutionRecords.openBefore(wid.id, uid, eid.id)
      catch {
        case NonFatal(failure) =>
          logger.warn(
            s"The open executions of workflow ${wid.id} by user $uid could not be listed, so " +
              "they are left to the closing job.",
            failure
          )
          Nil
      }
    Looks(earlier.flatMap(lookAt(_, eid)), untilNanos)
  }

  /**
    * Has `background` look at `earlier`, an execution made before execution `eid`.
    *
    * @return the execution, with what completes once the look is done, failed or not; None when
    *         the look could not be handed over
    */
  private def lookAt(
      earlier: ExecutionRecord,
      eid: ExecutionIdentity
  ): Option[(Long, CompletableFuture[Void])] = {
    val looked = new CompletableFuture[Void]()
    try {
      background.execute { () =>
        try look.closeIfEnded(earlier)
        catch {
          case NonFatal(failure) =>
            logger.warn(
              s"Execution ${earlier.eid}, made before execution ${eid.id}, could not be " +
                s"looked at, so it is left to the closing job: $failure"
            )
        } finally looked.complete(null)
      }
      Some(earlier.eid -> looked)
    } catch {
      case NonFatal(refused) =>
        logger.warn(
          s"Execution ${earlier.eid}, made before execution ${eid.id}, was not handed over to " +
            s"be looked at, so it is left to the closing job: $refused"
        )
        None
    }
  }

  /**
    * Waits for `looks` until they are done or their time is up, whichever is first. A create
    * whose wait ended goes on, and the looks still under way go on without it: an execution
    * that is not closed yet has no results counted, and the create reuses none of them.
    */
  private def awaitClosed(looks: Looks, eid: ExecutionIdentity): Unit =
    try {
      CompletableFuture
        .allOf(looks.done.map(_._2): _*)
        .get(math.max(0L, looks.untilNanos - System.nanoTime()), TimeUnit.NANOSECONDS)
    } catch {
      case _: TimeoutException =>
        val late = looks.done.collect { case (earlier, looked) if !looked.isDone => earlier }
        if (late.nonEmpty) {
          logger.warn(
            s"The looks at executions ${late.mkString(", ")}, made before execution ${eid.id}, " +
              s"took longer than $lookLimit, so it reuses none of their results."
          )
        }
      case _: InterruptedException => Thread.currentThread().interrupt()
    }

  /**
    * Has `background` let go of the results that give way now that `execution` is closed
    * ([[ExecutionExpiry.releaseReplaced]]): a create waits for no table to be dropped.
    */
  private def releaseReplaced(execution: ExecutionRecord): Unit =
    try background.execute(() => expiry.releaseReplaced(execution))
    catch {
      case NonFatal(refused) =>
        logger.warn(
          s"The results that give way now that execution ${execution.eid} is closed were not " +
            s"handed over to be let go of: $refused"
        )
    }

  /**
    * `step`, a step of the create of execution `eid`, which writes into `warehouse`, after its
    * row exists and before its plan is handed to a unit. When it fails, the row is closed as
    * failed for `reason` of the failure ([[closeUnstartable]]), and the create fails with
    * [[answerTo]] the failure.
    */
  private def closingOnFailure[T](
      eid: ExecutionIdentity,
      warehouse: Option[String],
      reason: Throwable => String
  )(step: => T): T =
    try step
    catch {
      case NonFatal(failure) =>
        closeUnstartable(eid, reason(failure), warehouse)
        throw answerTo(eid, failure)
    }

  /**
    * Closes the row of execution `eid`, whose create failed, as failed for `reason`: as one no
    * unit ever started, which it is, so nothing looks for its results. The results it had
    * recorded are let go of first, so a saved result it meant to reuse is kept by its row no
    * longer. Then its namespace in `warehouse` is dropped, with any table a start its unit
    * refused made, and what its token can do ends ([[ExecutionCatalogAccess.drop]]): no unit
    * runs it. A step that fails is logged, not thrown, since the caller is owed the create's
    * own failure: the closing job then closes a row left open as never started.
    */
  private def closeUnstartable(
      eid: ExecutionIdentity,
      reason: String,
      warehouse: Option[String]
  ): Unit = {
    try {
      ExecutionRecords
        .find(eid.id)
        .foreach(execution => expiry.release(execution.wid, KeptResults.of(eid.id)))
    } catch {
      case NonFatal(kept) =>
        logger.warn(
          s"The results execution ${eid.id}, whose create failed, had recorded could not be " +
            "let go of.",
          kept
        )
    }
    try {
      ExecutionRecords.close(
        eid.id,
        WorkflowExecutionStatus.Failed,
        Some(reason),
        System.currentTimeMillis(),
        fromLog = false,
        unstartable = true
      )
    } catch {
      case NonFatal(unclosed) =>
        logger.warn(s"Execution ${eid.id}, whose create failed, could not be closed.", unclosed)
    }
    try access.drop(eid.id, warehouse)
    catch {
      case NonFatal(undropped) =>
        logger.warn(
          s"The namespace of execution ${eid.id}, whose create failed, could not be dropped.",
          undropped
        )
    }
  }

  /**
    * The plan the compiling service made for execution `eid` of workflow `wid`, `made`, as the
    * computing unit runs it: with the run's cost hints, the replay log it replays, the one it
    * writes and the saved results it reads added. The files its operators read stay as the
    * compiling service named them, each by its place in the file space. The environment
    * version and build each Python operator runs in ([[ExecutionEnvironments.record]]) and
    * the results the execution keeps ([[KeptResults.keep]]) are recorded with it.
    *
    * A saved result is found by the key of its port. A plan with a loop, and the plan of an
    * execution that replays or writes a replay log, reads none, and none of its results is
    * found later: its ports have no key.
    * A saved result whose table, or the state table of whose port, is not in the lake is not
    * read, and is offered to no execution from then on. When one of those the plan was to read
    * is such, or was let go of between being found and being kept, the plan is made again with
    * what is found then; the last of [[ReuseAttempts]] reads none.
    *
    * @param uid   the user the execution is created for, whose saved results alone are found,
    *              with the versions of the results the workflow keeps
    * @param keeps what each result the workflow keeps is to it, by the operation and the output
    *              port that make it ([[Results.keptAs]]): what the execution keeps of it is
    *              recorded as that
    * @param operations the ids of the workflow's operations, of which those the plan has are
    *                   recorded ([[OperatorExecutions.record]])
    * @throws PlanTooLarge if the plan is larger than a computing unit takes
    */
  private def plannedFrom(
      made: String,
      wid: WorkflowIdentity,
      eid: ExecutionIdentity,
      uid: Int,
      warehouse: Option[String],
      hints: Option[CostHints],
      replay: Option[ReplaySource],
      replayLog: Option[URI],
      keeps: Map[(String, Int), Results.KeptAs],
      operations: Set[String]
  ): Planned = {
    val compiled = PhysicalPlanCodec.decode(PhysicalPlanCodec.fromJson(made))
    val context = compiled.context
    if (context.workflowId != wid || context.executionId != eid || context.warehouse != warehouse) {
      throw new IllegalStateException(
        s"The compiling service answered the plan of execution ${context.executionId.id} of " +
          s"workflow ${context.workflowId.id}, asked for execution ${eid.id}'s."
      )
    }
    requireReadable(compiled.plan.inputResults, uid)
    ExecutionEnvironments.record(eid, compiled.plan)
    context.costHints = hints
    val keys: Map[GlobalPortIdentity, String] =
      if (replay.isDefined || replayLog.isDefined) Map.empty
      else KeptResults.keysOf(compiled.plan)

    // What the workflow keeps the result of `port` as, where it keeps it.
    def keptAs(port: GlobalPortIdentity): Option[Results.KeptAs] =
      if (port.portId.internal) None
      else keeps.get(port.opId.logicalOpId.id -> port.portId.id)

    // `missing`: the tables found missing by an earlier attempt, which this one does not read.
    def attempt(left: Int, missing: Set[URI]): Planned = {
      val found =
        if (left > 1)
          KeptResults
            .find(wid.id, uid, warehouse, Some(eid.id), keys)
            .filterNot { case (_, saved) => missing.contains(saved.uri) }
        else Map.empty[GlobalPortIdentity, SavedResult]
      val reuse = ResultReuse.of(
        context,
        compiled.plan,
        found.map { case (port, saved) => port -> saved.cached }
      )
      val read = reuse.read.keys.toSeq.map(found)
      val gone = read.filterNot(saved =>
        ExecutionTables.tablesOfResult(saved.uri).forall(ExecutionTables.exists)
      )
      if (gone.nonEmpty) {
        // A unit that read one would fail its execution, and so would the next: the rows that
        // offer them offer them no more.
        KeptResults.withdraw(wid.id, gone.map(_.offeredBy))
        logger.warn(
          s"Execution ${eid.id} of workflow ${wid.id} was to read saved results whose tables " +
            s"are not in the lake, which are offered no more: " +
            s"${gone.map(saved => s"${saved.uri} (execution ${saved.eid})").mkString(", ")}. " +
            "Its plan is made again."
        )
        attempt(left - 1, missing ++ gone.map(_.uri))
      } else {
        context.matchedResults = reuse.read
        val plan = ExecutionPlan(context, compiled.plan, replay, replayLog)
        val text = written(eid, plan)
        // A row for each saved result it reads, whether or not the plan stores that port, and
        // one for each result the plan stores that it computes.
        val kept = read.map { saved =>
          val port = compiled.plan.getOperator(saved.port.opId).outputPorts(saved.port.portId)._1
          ResultToKeep.reusing(saved, port.mode, keys.get(saved.port), keptAs(saved.port))
        } ++ plan.resultTables
          .filterNot(table => reuse.read.contains(table.port))
          .map(table => ResultToKeep(table, keys.get(table.port), keptAs = keptAs(table.port)))
        if (KeptResults.keep(wid.id, eid.id, kept)) {
          OperatorExecutions.record(
            eid.id,
            OperatorExecutions.inPlan(compiled.plan, operations, reuse.skipped)
          )
          if (read.nonEmpty) {
            logger.info(
              s"Execution ${eid.id} of workflow ${wid.id} reads the saved results of " +
                s"executions ${read.map(_.eid).distinct.sorted.mkString(", ")}, ${read.size} of " +
                s"them, and skips ${reuse.skipped.size} of its " +
                s"${compiled.plan.operators.size} operators."
            )
          }
          Planned(
            text,
            read,
            compiled.plan.inputPlaces,
            compiled.plan.inputVersions,
            compiled.plan.inputResults
          )
        } else {
          logger.info(
            s"A saved result execution ${eid.id} of workflow ${wid.id} was to read was let go " +
              "of meanwhile: its plan is made again."
          )
          attempt(left - 1, missing)
        }
      }
    }
    attempt(ReuseAttempts, Set.empty)
  }

  /**
    * Fails unless each of `tables`, which the operators of a plan made for `uid` read, is held by a
    * version of a result `uid` may read: the execution is let read each of them, so this service
    * checks what the compiling service found.
    */
  private def requireReadable(tables: Seq[URI], uid: Int): Unit = {
    val readable =
      Results.readableBy(SqlServer.getInstance().createDSLContext(), tables.toSet, uid)
    val unreadable = tables.filterNot(readable)
    if (unreadable.nonEmpty) {
      throw new IllegalStateException(
        s"The compiling service answered a plan that reads ${unreadable.mkString(", ")}, which " +
          s"no version of a result user $uid may read holds."
      )
    }
  }

  /** Why an execution whose plan could not be made is closed, given what failed. */
  private def planNotMade(failure: Throwable): String =
    failure match {
      case _: PlanTooLarge                                                                        => ExecutionClosing.PlanTooLarge
      case refused: CompileRefused if refused.status == Response.Status.BAD_REQUEST.getStatusCode =>
        // One operator's error, the same one whenever the workflow is compiled; of a workflow
        // the compiler cannot read, why.
        ExecutionClosing.compileError(
          if (refused.operatorErrors.isEmpty) refused.getMessage
          else refused.operatorErrors.minBy(_._1)._2.message
        )
      case _ => ExecutionClosing.PlanNotMade
    }

  /** Why an execution whose unit was not given the files its plan reads is closed. */
  private def filesNotAttached(failure: Throwable): String =
    failure match {
      case refused: AttachRefused if AttachRefusals(refused.status) =>
        ExecutionClosing.filesNotAttached(refused.getMessage)
      case _ => ExecutionClosing.FilesNotAttached
    }

  /**
    * What a create answers when `failure` stops it after execution `eid`'s row exists, with the
    * statuses the class comment lists: the answer a step chose for its own failure, and
    * otherwise 500, with the failure as its cause.
    */
  private def answerTo(eid: ExecutionIdentity, failure: Throwable): WebApplicationException = {
    def notCreated(why: String, status: Response.Status): WebApplicationException =
      new WebApplicationException(s"Execution ${eid.id} could not be created: $why", status)
    def tookTooLong: WebApplicationException =
      notCreated(
        s"compiling the workflow took longer than $compileDeadline.",
        Response.Status.GATEWAY_TIMEOUT
      )
    failure match {
      case refused: CompileRefused if refused.status == Response.Status.BAD_REQUEST.getStatusCode =>
        if (refused.operatorErrors.isEmpty) new BadRequestException(refused.getMessage)
        else {
          logger.info(
            s"Execution ${eid.id} failed: the workflow does not compile. ${refused.getMessage}"
          )
          new WorkflowNotCompiled(eid.id, refused.operatorErrors, refused.getMessage)
        }
      case refused: CompileRefused
          if refused.status == Response.Status.SERVICE_UNAVAILABLE.getStatusCode =>
        notCreated(
          "too many workflows are being compiled. Try again in a moment.",
          Response.Status.SERVICE_UNAVAILABLE
        )
      case refused: CompileRefused
          if refused.status == Response.Status.GATEWAY_TIMEOUT.getStatusCode =>
        tookTooLong
      case unanswered: CompileUnanswered if unanswered.timedOut => tookTooLong
      case unanswered: CompileUnanswered =>
        logger.warn(s"Execution ${eid.id} failed: ${unanswered.getMessage}", unanswered)
        notCreated(
          "the workflow compiling service could not be reached. Try again in a moment.",
          Response.Status.SERVICE_UNAVAILABLE
        )
      case refused: AttachRefused if AttachRefusals(refused.status) =>
        logger.info(s"Execution ${eid.id} failed: ${refused.getMessage}")
        new WebApplicationException(
          s"Execution ${eid.id} could not be created: its computing unit was not given the " +
            s"files it reads. ${refused.getMessage}",
          refused.status
        )
      case refused: AttachRefused =>
        logger.warn(
          s"Execution ${eid.id} failed: the file service answered ${refused.status} when " +
            s"asked to give its computing unit the files it reads. ${refused.getMessage}"
        )
        new InternalServerErrorException(
          s"Execution ${eid.id} could not be created: its computing unit could not be given " +
            "the files it reads.",
          refused
        )
      case unanswered: AttachUnanswered if unanswered.timedOut =>
        notCreated(
          s"giving its computing unit the files it reads took longer than $AttachDeadline.",
          Response.Status.GATEWAY_TIMEOUT
        )
      case unanswered: AttachUnanswered =>
        logger.warn(s"Execution ${eid.id} failed: ${unanswered.getMessage}", unanswered)
        notCreated(
          "the file service could not be reached. Try again in a moment.",
          Response.Status.SERVICE_UNAVAILABLE
        )
      case answer: WebApplicationException => answer
      case other =>
        new InternalServerErrorException(
          s"Execution ${eid.id} could not be created: its plan could not be made.",
          other
        )
    }
  }

  /**
    * The parts of `request` a create uses, with what it may leave out filled in, or 400 with what
    * is missing or wrong. The workflow is taken as it was sent.
    */
  private def checkedRequest(request: CreateExecutionRequest): CheckedRequest = {
    def refuse(message: String): Nothing = throw new BadRequestException(message)
    if (request == null) refuse("The request has no body.")
    if (request.wid < 1 || request.wid > Int.MaxValue) {
      refuse("The request names no workflow.")
    }
    if (request.computingUnitId < 1) {
      refuse("The request names no computing unit to run the workflow on.")
    }
    val executionName = Option(request.executionName).getOrElse("")
    if (executionName.length > MaxColumnLength) {
      refuse(s"The execution's name is longer than ${MaxColumnLength} characters.")
    }
    val workflow = Option(request.workflow)
      .filter(_.isObject)
      .getOrElse(refuse("The request has no workflow."))
    val replay = Option(request.replayFromExecution).flatten
    replay.foreach { info =>
      if (info.interaction == null || info.interaction.isBlank) {
        refuse(s"The replay of execution ${info.eid} names no interaction to replay up to.")
      }
    }
    val agent = Option(request.agent).flatten
    agent.foreach { asking =>
      if (asking.name == null || asking.name.isBlank) refuse("The agent has no name.")
      if (asking.name.length > MaxAgentNameLength) {
        refuse(s"The agent's name is longer than $MaxAgentNameLength characters.")
      }
      if (asking.awaitsApproval && replay.isDefined) {
        refuse("A run that replays an execution cannot wait for approval.")
      }
    }
    CheckedRequest(
      wid = request.wid,
      computingUnitId = request.computingUnitId,
      executionName = executionName,
      workflow = workflow,
      target = Option(request.target).flatten,
      emailNotificationEnabled = request.emailNotificationEnabled,
      warehouseId = Option(request.warehouseId).flatten,
      replay = replay,
      agent = agent,
      approverUid = Option(request.approverUid).flatten
    )
  }

  /**
    * Refuses (400) a chat message or an approver that `request` may not name. An agent asks for a
    * run for the person whose message it answers, so the message must be one user `uid` sent, in a
    * chat they may write in. Whoever approved the run must be able to write in that chat, as only
    * those may pick what the agent asks; and only a run asked for in a chat is approved by anyone.
    */
  private def requireAskedIn(request: CheckedRequest, uid: Integer): Unit = {
    def refuse(message: String): Nothing = throw new BadRequestException(message)
    val ctx = SqlServer.getInstance().createDSLContext()
    def writes(person: Integer, cid: Int): Boolean =
      ResourceAccess.levelOf(
        ctx,
        Integer.valueOf(cid),
        person,
        ResourceKindEnum.CONVERSATION
      ) >= AccessLevel.Write
    request.agent.flatMap(asking => Option(asking.askedIn).flatten) match {
      case None =>
        if (request.approverUid.nonEmpty) {
          refuse("Only a run an agent asks for in a chat is approved by someone.")
        }
      case Some(AskedIn(cid, seq)) =>
        if (!writes(uid, cid)) refuse(s"You may not write in chat $cid.")
        val theirs = ctx.fetchExists(
          MESSAGE,
          MESSAGE.CID
            .eq(Integer.valueOf(cid))
            .and(MESSAGE.SEQ.eq(Integer.valueOf(seq)))
            .and(MESSAGE.ROLE.eq("user"))
            .and(MESSAGE.SENDER_UID.eq(uid))
        )
        if (!theirs) refuse(s"Message $seq of chat $cid is not one you sent.")
        request.approverUid.foreach { approver =>
          if (!writes(Integer.valueOf(approver), cid)) {
            refuse(s"User $approver may not write in chat $cid, so they did not approve the run.")
          }
        }
    }
  }

  /**
    * The replay log that `info` names, or 400: an execution of workflow `wid` that user `uid`
    * ran themselves and that kept a replay log, at an absolute URI. A log holds what its run
    * read, so it is replayed only by the user who made it.
    */
  private def replaySourceOf(wid: Long, uid: Integer, info: ReplayExecutionInfo): ReplaySource = {
    def refuse(message: String): Nothing = throw new BadRequestException(message)
    val source =
      Option
        .when(info.eid >= 1 && info.eid <= Int.MaxValue)(info.eid)
        .flatMap { eid =>
          Option(
            SqlServer
              .getInstance()
              .createDSLContext()
              .select(
                WORKFLOW_VERSION.WID,
                WORKFLOW_EXECUTIONS.UID,
                WORKFLOW_EXECUTIONS.LOG_LOCATION
              )
              .from(WORKFLOW_EXECUTIONS)
              .join(WORKFLOW_VERSION)
              .on(WORKFLOW_VERSION.VID.eq(WORKFLOW_EXECUTIONS.VID))
              .where(WORKFLOW_EXECUTIONS.EID.eq(Integer.valueOf(eid.toInt)))
              .fetchOne()
          )
        }
        .filter(_.value1().longValue() == wid)
        .getOrElse(refuse(s"Workflow $wid has no execution ${info.eid} to replay."))
    if (source.value2() != uid) {
      refuse(s"Execution ${info.eid} is another user's: only your own executions can be replayed.")
    }
    val location = Option(source.value3()).filter(_.nonEmpty).getOrElse {
      refuse(s"Execution ${info.eid} kept no replay log to replay.")
    }
    val logUri = Try(new URI(location)).toOption.filter(_.isAbsolute).getOrElse {
      refuse(s"The replay log of execution ${info.eid} is not at an absolute URI.")
    }
    ReplaySource(ExecutionIdentity(info.eid), logUri, info.interaction)
  }

  /**
    * Where the email about how the run ended goes and what it names, when the request asks for
    * one and the user has an address: the workflow's name, and its page on the host the request
    * came to.
    */
  private def notificationFor(
      request: CheckedRequest,
      user: User,
      requestUri: URI
  ): Option[Notification] =
    Option(user.getEmail)
      .filter(email => request.emailNotificationEnabled && !email.isBlank)
      .map { email =>
        Notification(
          email,
          WorkflowResource.getWorkflowName(Integer.valueOf(request.wid.toInt)),
          WorkflowEmailNotifier.workflowUrl(requestUri, request.wid)
        )
      }
}
