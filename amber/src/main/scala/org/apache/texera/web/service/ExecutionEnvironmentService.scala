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

import org.apache.texera.amber.core.virtualidentity.OperatorIdentity
import org.apache.texera.amber.core.workflow.{BoundEnvironment, PhysicalPlan, PythonEnvironmentRef}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments.{
  Building,
  Fetched,
  Fetching,
  NotReady,
  Present
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.ConsoleMessageType.PRINT
import org.apache.texera.web.service.ExecutionEnvironmentService.{
  EnvironmentNotReady,
  environmentsOf,
  sizeOf
}

import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{CompletableFuture, Executors, ScheduledExecutorService, TimeUnit}
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.util.control.NonFatal

object ExecutionEnvironmentService {

  /** How often a run that waits for an environment says that it still does. */
  val ReminderInterval: FiniteDuration = 30.seconds

  // Reminds waiting runs. One thread for every run: a reminder is a line added to a console.
  private lazy val reminders: ScheduledExecutorService =
    Executors.newSingleThreadScheduledExecutor { task =>
      val thread = new Thread(task, "python-environment-reminders")
      thread.setDaemon(true)
      thread
    }

  /**
    * The environment versions the operators of `plan` run in, each once, with the operators that
    * run in it, both in the order the plan reaches them.
    */
  def environmentsOf(plan: PhysicalPlan): Seq[(BoundEnvironment, Seq[OperatorIdentity])] = {
    val uses = plan
      .topologicalIterator()
      .map(plan.getOperator)
      .flatMap { op =>
        op.pythonEnvironment match {
          case PythonEnvironmentRef.Bound(environment, _) => Some(environment -> op.id.logicalOpId)
          case _                                          => None
        }
      }
      .toSeq
    uses.map(_._1).distinct.map { environment =>
      environment -> uses.collect { case (`environment`, operator) => operator }.distinct
    }
  }

  /**
    * An environment of a run's plan that this unit cannot run: why the run does not start.
    *
    * @param operators the operators that run in it, the first the plan reaches first
    */
  final class EnvironmentNotReady(
      val environment: BoundEnvironment,
      val operators: Seq[OperatorIdentity],
      failure: NotReady
  ) extends RuntimeException(failure.reason, failure)

  /** A size, as a console says it: "340 MB". */
  private[service] def sizeOf(bytes: Long): String =
    Seq("GB" -> 1e9, "MB" -> 1e6, "kB" -> 1e3)
      .collectFirst {
        case (unit, scale) if bytes >= scale =>
          String.format(Locale.ROOT, "%.1f %s", Double.box(bytes / scale), unit)
      }
      .getOrElse(s"$bytes bytes")
}

/**
  * Makes the environment versions of a run's plan ready on this computing unit, before the run's
  * engine starts, and tells the console of every operator that runs in one what becomes of it:
  * that the run waits for a build of it to be made, that its builds are being fetched, that it
  * still waits, every `reminderInterval`, and that it is ready. An environment that was here
  * already is ready at once, and nothing is said of it.
  *
  * A fetch is the unit's, shared by every run that needs the build: a run only waits for it. A
  * run that is no longer awaited is told nothing more, and its fetches go on.
  *
  * @param awaited whether the run still waits to start: false once it is killed, superseded or
  *                failed
  */
class ExecutionEnvironmentService(
    plan: PhysicalPlan,
    console: ExecutionConsoleService,
    environments: PythonEnvironments,
    awaited: () => Boolean,
    reminderInterval: FiniteDuration = ExecutionEnvironmentService.ReminderInterval
) {

  /**
    * Returns at once: the environments' threads do the work.
    *
    * @return done once every environment is ready, at once for a plan that runs no Python;
    *         failed with an [[EnvironmentNotReady]] as soon as one cannot be, while the others go
    *         on
    */
  def prepare(): CompletableFuture[Unit] = {
    val prepared = new CompletableFuture[Unit]()
    val used = environmentsOf(plan)
    val pending = new AtomicInteger(used.size)
    if (used.isEmpty) prepared.complete(())
    used.foreach {
      case (environment, operators) =>
        val asked = System.nanoTime()
        def waited: Double = (System.nanoTime() - asked) / 1e9
        def tell(title: String, message: String = ""): Unit =
          if (awaited()) {
            operators.foreach(operator =>
              console.addUnitMessage(operator.id, PRINT, title, message)
            )
          }

        val ready = environments.prepare(
          environment,
          {
            case Building => tell(s"Waiting for ${environment.title} to be built")
            case Fetching(bytes) =>
              tell(s"Fetching ${environment.title}${bytes.fold("")(size => s" (${sizeOf(size)})")}")
          }
        )
        val reminder = ExecutionEnvironmentService.reminders.scheduleAtFixedRate(
          () =>
            if (!ready.isDone) tell(s"Still waiting for ${environment.title} (${waited.round} s)"),
          reminderInterval.toMillis,
          reminderInterval.toMillis,
          TimeUnit.MILLISECONDS
        )
        ready.whenComplete { (environmentReady, failure) =>
          reminder.cancel(false)
          try {
            failure match {
              case null =>
              case notReady: NotReady =>
                throw new EnvironmentNotReady(environment, operators, notReady)
              case other => throw other
            }
            environmentReady match {
              case Present =>
              case Fetched(bytes, seconds) =>
                tell(
                  s"${environment.title} is ready (${String.format(Locale.ROOT, "%.1f", Double.box(seconds))} s)",
                  // None, when each build it lacked was being fetched for another run.
                  if (bytes == 0) "Another run fetched its builds to this computing unit."
                  else s"Its builds, ${sizeOf(bytes)}, were fetched to this computing unit."
                )
            }
            if (pending.decrementAndGet() == 0) prepared.complete(())
          } catch {
            case NonFatal(notPrepared) => prepared.completeExceptionally(notPrepared)
          }
        }
    }
    prepared
  }
}
