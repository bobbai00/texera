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
import org.apache.texera.amber.core.storage.{
  ExecutionLabel,
  ExecutionLogEntry,
  ExecutionLogStore,
  ExecutionTables,
  RuntimeStatisticsStore
}
import org.apache.texera.dao.WorkflowExecutionStatus
import org.apache.texera.resource.Results
import org.apache.texera.web.service.WorkflowEmailNotifier
import org.apache.texera.web.service.WorkflowEmailNotifier.{Corrected, Notification}
import org.apache.texera.web.service.execution.ExecutionClosing.{Ending, Read}

import java.net.URI
import java.util.concurrent.{Executor, Executors}
import scala.util.Try
import scala.util.control.NonFatal

object ExecutionCloser {

  /**
    * The one thread the service sends the emails about closed executions on, so a mail server
    * that is slow holds up no close. A daemon: an email not yet sent does not keep the service
    * from stopping.
    */
  private lazy val emailThread: Executor =
    Executors.newSingleThreadExecutor((task: Runnable) => {
      val thread = new Thread(task, "execution-closing-email")
      thread.setDaemon(true)
      thread
    })

  // The columns of the runtime statistics that say which operators completed.
  private val StatusColumns = Set("operatorId", "status")

  /**
    * The logical operators that the statistics at `uri` say completed: those whose newest row
    * holds that status. An operator of several physical operators completes with the last of
    * them (`WorkflowExecution.getAllRegionExecutionsStats`), and one whose results were reused
    * is completed too.
    */
  def completedOperatorsAt(uri: URI): Set[String] =
    RuntimeStatisticsStore
      .read(uri, StatusColumns)
      .foldLeft(Map.empty[String, Int])((newest, row) => newest.updated(row.operatorId, row.status))
      .collect {
        case (operatorId, status) if status == WorkflowExecutionStatus.Completed.toInt => operatorId
      }
      .toSet

  /**
    * The columns of the table at `uri`, as the result service names them; None when there is no
    * table there.
    */
  def columnsAt(uri: URI): Option[Seq[Results.Column]] =
    ExecutionTables
      .schemaOf(uri)
      .map(_.getAttributes.map(column => Results.Column(column.getName, column.getType.getName)))

  /**
    * The bytes of the tables `execution` keeps in the lake ([[ExecutionTables]]). A table that is
    * not there counts nothing.
    */
  def storedBytesOf(execution: ExecutionRecord): Long = {
    val (wid, eid, warehouse) = (execution.workflowId, execution.executionId, execution.warehouse)
    (ExecutionTables
      .ownTables(wid, eid, warehouse) ++ ExecutionTables.portTables(wid, eid, warehouse))
      .map(ExecutionTables.storedBytes)
      .sum
  }
}

/**
  * Closes executions: what the closing job does about one once [[ExecutionClosing]] decided it.
  *
  * Whoever closes an execution writes its closing record with one conditional UPDATE
  * ([[ExecutionRecords.close]]), so of several that try, one does. An execution its log ends is
  * closed with all that ending says of it, so that nothing reads it closed without it: the rows of
  * the results it keeps are counted, and those its workflow keeps made versions, before the UPDATE,
  * by each that tries, as neither is written twice; how each of its operations ended is written in
  * the UPDATE's transaction. The one that closed it then emails the execution's user, if the
  * execution asked for that, records what the execution's tables hold and logs a line. The time an
  * execution ended at comes from its unit's clock, so it is kept between the execution's creation
  * and now.
  *
  * A result is counted once its operator has completed: its table is whole then, whatever became
  * of the rest of the execution. In an execution that completed, every operator has. In one that
  * failed or was stopped, the operators its statistics say completed have, as in one that failed
  * further down or that was stopped once the operators it was asked for had finished. The
  * statistics of an execution that completed are not read: its unit can log the run's end before
  * an operator's last statistics, which are then not stored, and show the operator at work still.
  * The count makes the result one a later execution may reuse ([[KeptResults.find]]), and a
  * counted result that the workflow keeps a version of the workflow's result
  * ([[KeptResults.recordVersions]]). Only an execution closed with the ending its log holds is
  * counted: until its unit has written an ending, the unit may still be writing its statistics
  * and its tables.
  *
  * An execution is emailed about once, after the UPDATE that closed it and by the replica
  * that made it: a service that stops in between sends none, where the other order could send
  * two. No email is sent about an execution that no unit started in time, since nothing ran. An
  * execution whose verdict is replaced by the ending in its log ([[reviseIfEnded]]) is emailed
  * about once more, since the first email, if any, said it had failed. An email that cannot be
  * sent is logged, and changes nothing of the close.
  *
  * A lake call that throws is thrown on, never taken for "no log" or "no ending": whoever
  * looked logs it, and the job looks at the execution again on its next tick. The exceptions
  * are the counting of a closed execution's results and the measuring of its tables, whose
  * failures are logged here, since the execution is closed by then: a result that was not
  * counted is not reused.
  *
  * @param now         the Dashboard service's clock, in epoch milliseconds
  * @param emailThread runs each send, off the thread that closes
  * @param completed   the logical operators an execution's statistics, at a URI, say completed
  * @param rowCount    how many rows the table at a URI holds; None when there is none
  * @param columns     the columns of the table at a URI; None when there is none
  */
class ExecutionCloser(
    label: URI => Option[ExecutionLabel] = ExecutionLogStore.label,
    rows: URI => Seq[ExecutionLogEntry] = ExecutionLogStore.read,
    storedBytes: ExecutionRecord => Long = ExecutionCloser.storedBytesOf,
    now: () => Long = () => System.currentTimeMillis(),
    emails: WorkflowEmailNotifier = new WorkflowEmailNotifier(),
    emailThread: Executor = ExecutionCloser.emailThread,
    completed: URI => Set[String] = ExecutionCloser.completedOperatorsAt,
    rowCount: URI => Option[Long] = ExecutionTables.rowCount,
    columns: URI => Option[Seq[Results.Column]] = ExecutionCloser.columnsAt
) extends LazyLogging {

  /** What the lake holds of `execution`, for [[ExecutionClosing.decide]]. */
  def read(execution: ExecutionRecord): Read =
    label(execution.logUri).fold[Read](Read.NoLog)(Read.Log)

  /**
    * Closes `execution` with `ending`, unless it is closed already.
    *
    * @param fromLog whether `ending` is one its log holds
    * @return whether this call closed it
    */
  def close(execution: ExecutionRecord, ending: Ending, fromLog: Boolean): Boolean =
    closeRow(execution, ending, fromLog, emailed = true, measured = true)

  /**
    * Counts the rows of each result `execution` keeps, has not counted yet and wrote itself,
    * whose operator completed in it, as it ended with `outcome`, and keeps each counted result
    * that its workflow keeps as a version of the workflow's result. A result it reuses was
    * counted when it was created. A count is written only where there is none, and a version
    * only where none has the run's key, so a second call writes nothing.
    *
    * @param done the operators its statistics say completed
    * @return the versions that hold what it kept of the results its workflow keeps
    */
  private def count(
      execution: ExecutionRecord,
      outcome: Short,
      done: => Set[String]
  ): Seq[Results.Version] = {
    countRows(execution, outcome, done)
    recordVersions(execution)
  }

  /**
    * How each operation of `execution` ended, as it ended with `outcome`
    * ([[OperatorExecutions.endings]]); none where that cannot be read, which is logged.
    *
    * @param done the operators its statistics say completed
    */
  private def endingsOf(
      execution: ExecutionRecord,
      outcome: Short,
      done: => Set[String]
  ): Map[String, OperatorExecutions.Ended] =
    try {
      val operations = OperatorExecutions.of(execution.eid)
      if (operations.isEmpty) Map.empty
      else {
        // The errors of every row, the first of each operator's: a run that failed names in
        // them the operator each error came from.
        val errors =
          if (outcome != WorkflowExecutionStatus.Failed) Map.empty[String, String]
          else
            rows(execution.logUri)
              .map(_.operatorErrors)
              .foldLeft(Map.empty[String, String])((first, more) => more ++ first)
        OperatorExecutions.endings(operations, outcome, done, errors)
      }
    } catch {
      case NonFatal(failure) =>
        logger.warn(
          s"How the operations of execution ${execution.eid} ended could not be recorded.",
          failure
        )
        Map.empty
    }

  private def countRows(execution: ExecutionRecord, outcome: Short, done: => Set[String]): Unit =
    try {
      val uncounted =
        KeptResults.of(execution.eid).filter(result => result.rowCount.isEmpty && !result.isReused)
      if (uncounted.nonEmpty) {
        val whole =
          if (outcome == WorkflowExecutionStatus.Completed) uncounted
          else uncounted.filter(result => done.contains(result.port.opId.logicalOpId.id))
        val counts = whole.flatMap(result => rowCount(result.uri).map(result.port -> _)).toMap
        KeptResults.count(execution.eid, counts)
      }
    } catch {
      case NonFatal(failure) =>
        logger.warn(
          s"The results execution ${execution.eid} keeps could not be counted, so no later " +
            "execution reuses them.",
          failure
        )
    }

  private def recordVersions(execution: ExecutionRecord): Seq[Results.Version] =
    try KeptResults.recordVersions(execution, columns)
    catch {
      case NonFatal(failure) =>
        logger.warn(
          s"What execution ${execution.eid} computed of the results its workflow keeps could not " +
            "be kept as versions of them.",
          failure
        )
        Seq.empty
    }

  /** Logs the versions of the results its workflow keeps that hold what `execution` kept. */
  private def logVersions(execution: ExecutionRecord, versions: Seq[Results.Version]): Unit =
    if (versions.nonEmpty) {
      logger.info(
        s"Execution ${execution.eid} of workflow ${execution.wid} keeps " +
          versions
            .map(version => s"version ${version.vno} of result ${version.rid}")
            .mkString(", ") +
          "."
      )
    }

  /**
    * Closes `execution`, which no unit started in time, as failed: "never started". Nothing is
    * measured, as a run that never started made no table, and no email is sent. A unit that
    * starts it later all the same writes a log, whose ending takes the verdict's place
    * ([[reviseIfEnded]]).
    */
  def closeNeverStarted(execution: ExecutionRecord): Boolean =
    closeRow(
      execution,
      Ending(WorkflowExecutionStatus.Failed, Some(ExecutionClosing.NeverStarted), now()),
      fromLog = false,
      emailed = false,
      measured = false
    )

  /**
    * Closes `execution`, which waits for a person to approve it, as stopped for `reason`, unless
    * someone approved it since. No email is sent, as nothing ran.
    */
  def closeUnapproved(execution: ExecutionRecord, reason: String): Boolean = {
    val closed = ExecutionRecords.closeUnapproved(execution.eid, reason, now())
    if (closed) {
      logger.info(
        s"Execution ${execution.eid} of workflow ${execution.wid}, which waited for approval, is " +
          s"closed as ${describe(WorkflowExecutionStatus.Killed, Some(reason))}."
      )
    }
    closed
  }

  /**
    * Closes `execution`, whose unit is gone, as failed for `reason`, as of the unit's last
    * sign of life, unless the rows of its log hold an ending: a unit can write its last row and
    * be gone before the label is read.
    *
    * @param label the label this tick read; None when the execution has no log
    */
  def loseUnlessEnded(
      execution: ExecutionRecord,
      reason: String,
      label: Option[ExecutionLabel]
  ): Boolean =
    rows(execution.logUri).findLast(_.state.exists(ExecutionLogStore.EndStates.contains)) match {
      case Some(row) =>
        close(
          execution,
          Ending(ExecutionStatus.of(row.state.get), row.reason, row.timeMs),
          fromLog = true
        )
      case None =>
        close(
          execution,
          Ending(
            WorkflowExecutionStatus.Failed,
            Some(reason),
            label.map(_.beatMs).getOrElse(now())
          ),
          fromLog = false
        )
    }

  /**
    * Closes `execution`, whose warehouse cannot be reached
    * ([[ExecutionClosing.warehouseUnavailable]]), as failed. Nothing of it is read or measured.
    */
  def closeUnavailable(execution: ExecutionRecord): Boolean =
    closeRow(
      execution,
      Ending(WorkflowExecutionStatus.Failed, Some(ExecutionClosing.WarehouseUnavailable), now()),
      fromLog = false,
      emailed = true,
      measured = false
    )

  /**
    * Replaces the verdict `execution` was closed by with the ending its log's label shows, if
    * it shows one: the unit was cut off from the lake, not gone, and reported once it was back.
    * Its tables are measured again, since the run went on writing.
    *
    * @return whether this call replaced the verdict
    */
  def reviseIfEnded(execution: ExecutionRecord): Boolean =
    label(execution.logUri).flatMap(ExecutionClosing.endingIn).exists { ending =>
      val endedAtMs =
        ExecutionClosing.endedAtWithin(ending.endedAtMs, execution.startingTimeMs, now())
      // The operators its statistics say completed: read once, and only if a part asks.
      lazy val done = Try(completed(execution.statisticsUri))
      val versions = count(execution, ending.outcome, done.get)
      val revised = ExecutionRecords.revise(
        execution.eid,
        ending.outcome,
        ending.reason,
        endedAtMs,
        endingsOf(execution, ending.outcome, done.get)
      )
      if (revised) {
        logger.info(
          s"Execution ${execution.eid} of workflow ${execution.wid}, closed as " +
            s"${execution.closing.fold("open")(was => describe(was.outcome, was.reason))}, " +
            s"ended as ${describe(ending.outcome, ending.reason)} by its log, which is " +
            "recorded in the verdict's place."
        )
        logVersions(execution, versions)
        email(
          execution,
          ending.copy(endedAtMs = endedAtMs),
          corrects = execution.closing.map(was => Corrected(was.outcome, was.reason))
        )
        measure(execution)
      }
      revised
    }

  private def closeRow(
      execution: ExecutionRecord,
      ending: Ending,
      fromLog: Boolean,
      emailed: Boolean,
      measured: Boolean
  ): Boolean = {
    val endedAtMs =
      ExecutionClosing.endedAtWithin(ending.endedAtMs, execution.startingTimeMs, now())
    // The operators its statistics say completed: read once, and only if a part asks.
    lazy val done = Try(completed(execution.statisticsUri))
    val versions =
      if (fromLog) count(execution, ending.outcome, done.get) else Seq.empty[Results.Version]
    val closed = ExecutionRecords.close(
      execution.eid,
      ending.outcome,
      ending.reason,
      endedAtMs,
      fromLog,
      operations =
        if (fromLog) endingsOf(execution, ending.outcome, done.get)
        else Map.empty[String, OperatorExecutions.Ended]
    )
    if (closed) {
      logger.info(
        s"Execution ${execution.eid} of workflow ${execution.wid} is closed as " +
          describe(ending.outcome, ending.reason) + (if (fromLog) ", as its log says." else ".")
      )
      logVersions(execution, versions)
      if (emailed) email(execution, ending.copy(endedAtMs = endedAtMs), corrects = None)
      if (measured) measure(execution)
    }
    closed
  }

  /**
    * Hands the email that `execution` ended with `ending` to the email thread, if the execution
    * asked for one. A notification that cannot be read and an email that cannot be sent are
    * logged.
    *
    * @param corrects the verdict an earlier email reported, which `ending` replaced
    */
  private def email(
      execution: ExecutionRecord,
      ending: Ending,
      corrects: Option[Corrected]
  ): Unit =
    execution.notification.foreach { notification =>
      val send: Runnable = () =>
        try {
          emails.send(
            Notification.fromJson(notification),
            execution.wid,
            ending.outcome,
            ending.reason,
            ending.endedAtMs,
            corrects
          )
        } catch {
          case NonFatal(failure) =>
            logger.warn(
              s"The email that execution ${execution.eid} of workflow ${execution.wid} ended " +
                s"could not be sent: $failure"
            )
        }
      try emailThread.execute(send)
      catch {
        case NonFatal(refused) =>
          logger.warn(
            s"The email that execution ${execution.eid} of workflow ${execution.wid} ended " +
              s"was not handed over to be sent: $refused"
          )
      }
    }

  private def measure(execution: ExecutionRecord): Unit =
    try ExecutionRecords.setStoredBytes(execution.eid, storedBytes(execution))
    catch {
      case NonFatal(failure) =>
        logger.warn(
          s"What execution ${execution.eid} holds in the lake could not be measured, so its " +
            "stored bytes are not recorded.",
          failure
        )
    }

  private def describe(outcome: Short, reason: Option[String]): String =
    ExecutionClosing.nameOf(outcome) + reason.fold("")(why => s" ($why)")
}
