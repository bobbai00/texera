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

import org.apache.pekko.actor.{Address, RootActorPath}
import org.apache.pekko.cluster.Cluster
import org.apache.pekko.pattern.ask
import org.apache.pekko.util.Timeout
import org.apache.texera.amber.clustering.ClusterListener
import org.apache.texera.amber.core.virtualidentity.OperatorIdentity
import org.apache.texera.amber.core.workflow.{BoundEnvironment, PhysicalPlan, PythonEnvironmentRef}
import org.apache.texera.amber.engine.architecture.deploysemantics.NodePlacement
import org.apache.texera.amber.engine.architecture.pythonworker.environment.{
  EnvironmentAgent,
  PythonEnvironments
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments.{
  Building,
  Fetched,
  Fetching,
  NotReady,
  Present
}
import org.apache.texera.amber.engine.architecture.rpc.controlcommands.ConsoleMessageType.PRINT
import org.apache.texera.amber.engine.common.AmberRuntime
import org.apache.texera.web.service.ExecutionEnvironmentService.{
  EnvironmentNotReady,
  UnitNodes,
  environmentsOf,
  sizeOf,
  unwrapped
}

import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{
  CompletableFuture,
  CompletionException,
  Executors,
  ScheduledExecutorService,
  TimeUnit
}
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.FutureConverters._
import scala.util.Try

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

  /**
    * The nodes of the computing unit's cluster, as its master sees them: its own, every node in
    * the order the cluster lists them, and each node's roles.
    */
  final case class UnitNodes(self: Address, nodes: Seq[Address], roles: Map[Address, Set[String]])

  /** This unit's nodes now; None when it runs no engine of its own, or no cluster, as in a test. */
  def nodesOfThisUnit(): Option[UnitNodes] =
    Option(AmberRuntime.actorSystem).flatMap(system => Try(Cluster(system)).toOption).map {
      cluster =>
        val members = cluster.state.members.toSeq
        UnitNodes(
          cluster.selfAddress,
          // The master before its cluster lists it: itself.
          if (members.isEmpty) Seq(cluster.selfAddress) else members.map(_.address),
          members.map(member => member.address -> ClusterListener.rolesOf(member.roles)).toMap
        )
    }

  /** Asks the environment agent of `node` to make `environment` ready there. */
  def askNode(node: Address, environment: BoundEnvironment): CompletableFuture[Any] = {
    val agent = AmberRuntime.actorSystem.actorSelection(
      RootActorPath(node) / "user" / EnvironmentAgent.Name
    )
    implicit val timeout: Timeout = Timeout(EnvironmentAgent.PrepareLimit)
    (agent ? EnvironmentAgent.Prepare(environment)).asJava.toCompletableFuture
  }

  /** What a failed stage failed with, out of the CompletionException a later stage wraps it in. */
  private[service] def unwrapped(failure: Throwable): Throwable =
    failure match {
      case wrapped: CompletionException if wrapped.getCause != null => unwrapped(wrapped.getCause)
      case other                                                    => other
    }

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
  * On a unit with worker nodes, an environment is made ready on every node that may run workers
  * of an operator in it ([[NodePlacement]]): here, and on each other node by its
  * [[EnvironmentAgent]], which answers once it is ready there, or why it cannot be. The console
  * says which node fetched builds, once they are there.
  *
  * A fetch is the node's, shared by every run that needs the build: a run only waits for it. A
  * run that is no longer awaited is told nothing more, and its fetches go on.
  *
  * @param awaited   whether the run still waits to start: false once it is killed, superseded or
  *                  failed
  * @param unitNodes the nodes of the unit now
  * @param askNode   asks another node of the unit to make an environment ready, which answers
  *                  [[EnvironmentAgent.Prepared]] or [[EnvironmentAgent.NotPrepared]]
  */
class ExecutionEnvironmentService(
    plan: PhysicalPlan,
    console: ExecutionConsoleService,
    environments: PythonEnvironments,
    awaited: () => Boolean,
    reminderInterval: FiniteDuration = ExecutionEnvironmentService.ReminderInterval,
    unitNodes: () => Option[UnitNodes] = () => ExecutionEnvironmentService.nodesOfThisUnit(),
    askNode: (Address, BoundEnvironment) => CompletableFuture[Any] =
      ExecutionEnvironmentService.askNode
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
    val unit = unitNodes()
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

        val (onThisNode, onOtherNodes) = nodesOf(environment, unit)
        val ready = CompletableFuture.allOf(
          (Option.when(onThisNode)(prepareHere(environment, operators, tell)).toSeq ++
            onOtherNodes.map(prepareOn(_, environment, operators, tell))): _*
        )
        val reminder = ExecutionEnvironmentService.reminders.scheduleAtFixedRate(
          () =>
            if (!ready.isDone) tell(s"Still waiting for ${environment.title} (${waited.round} s)"),
          reminderInterval.toMillis,
          reminderInterval.toMillis,
          TimeUnit.MILLISECONDS
        )
        ready.whenComplete { (_, failure) =>
          reminder.cancel(false)
          if (failure == null) {
            if (pending.decrementAndGet() == 0) prepared.complete(())
          } else prepared.completeExceptionally(unwrapped(failure))
        }
    }
    prepared
  }

  /**
    * Whether workers of the operators that run in `environment` may run on this node, and the
    * other nodes of the unit they may run on.
    */
  private def nodesOf(
      environment: BoundEnvironment,
      unit: Option[UnitNodes]
  ): (Boolean, Seq[Address]) =
    unit match {
      case None => (true, Nil)
      case Some(UnitNodes(self, nodes, roles)) =>
        val places = plan.operators.toSeq
          .filter(_.pythonEnvironment match {
            case PythonEnvironmentRef.Bound(`environment`, _) => true
            case _                                            => false
          })
          .flatMap(op => NodePlacement.nodesFor(NodePlacement.preferenceOf(op), nodes, self, roles))
          .distinct
        (places.contains(self), places.filterNot(_ == self))
    }

  /** Makes `environment` ready on this node: done, or failed with an [[EnvironmentNotReady]]. */
  private def prepareHere(
      environment: BoundEnvironment,
      operators: Seq[OperatorIdentity],
      tell: (String, String) => Unit
  ): CompletableFuture[Unit] =
    environments
      .prepare(
        environment,
        {
          case Building => tell(s"Waiting for ${environment.title} to be built", "")
          case Fetching(bytes) =>
            tell(
              s"Fetching ${environment.title}${bytes.fold("")(size => s" (${sizeOf(size)})")}",
              ""
            )
        }
      )
      .handle[Unit] { (environmentReady, failure) =>
        Option(failure).map(unwrapped) match {
          case Some(notReady: NotReady) =>
            throw new EnvironmentNotReady(environment, operators, notReady)
          case Some(other) => throw other
          case None =>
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
        }
      }

  /**
    * Asks `node`, another node of the unit, to make `environment` ready: done, or failed with an
    * [[EnvironmentNotReady]].
    */
  private def prepareOn(
      node: Address,
      environment: BoundEnvironment,
      operators: Seq[OperatorIdentity],
      tell: (String, String) => Unit
  ): CompletableFuture[Unit] =
    askNode(node, environment).handle[Unit] { (answer, failure) =>
      def notReady(reason: String): Nothing =
        throw new EnvironmentNotReady(environment, operators, new NotReady(reason))
      Option(failure).map(unwrapped) match {
        case Some(failed) =>
          notReady(
            s"The node at ${node.host.getOrElse(node.toString)} did not say whether it has " +
              s"${environment.title}: ${failed.getMessage}"
          )
        case None =>
          answer match {
            case EnvironmentAgent.Prepared(name, bytes, seconds) =>
              if (bytes > 0) {
                tell(
                  s"${environment.title} is ready on $name (${String
                    .format(Locale.ROOT, "%.1f", Double.box(seconds))} s)",
                  s"Its builds, ${sizeOf(bytes)}, were fetched to that node."
                )
              }
            case EnvironmentAgent.NotPrepared(name, reason) => notReady(s"On $name: $reason")
            case other =>
              notReady(s"The node at ${node.host.getOrElse(node.toString)} answered $other.")
          }
      }
    }
}
