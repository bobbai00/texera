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

package org.apache.texera.amber.engine.architecture.pythonworker.environment

import org.apache.pekko.actor.{Actor, Props}
import org.apache.texera.amber.core.workflow.BoundEnvironment
import org.apache.texera.amber.engine.architecture.pythonworker.environment.EnvironmentAgent._
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments.{
  Fetched,
  NotReady,
  Present
}

import org.apache.texera.common.config.EnvironmentsConfig

import java.net.InetAddress
import java.util.concurrent.CompletionException
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.util.control.NonFatal

object EnvironmentAgent {

  /** Its name under /user on every node of a computing unit's cluster. */
  val Name = "environment-agent"

  /** Asks the node to make `environment` ready: its builds here, for its workers to run. */
  final case class Prepare(environment: BoundEnvironment)

  /**
    * `environment` is ready on the node named `node` (its host's name: a worker's pod): its
    * builds were fetched, `fetchedBytes` of them in `seconds`, or were there already (0).
    */
  final case class Prepared(node: String, fetchedBytes: Long, seconds: Double)

  /** `environment` cannot be ready on the node named `node`: why, in words that end a sentence. */
  final case class NotPrepared(node: String, reason: String)

  /** @param environments where this node has the Python of environments, made at the first ask */
  def props(environments: => PythonEnvironments): Props = Props(new EnvironmentAgent(environments))

  /**
    * How long a node may take to make an environment ready: as long as a build may be waited for,
    * and half an hour to fetch it.
    */
  val PrepareLimit: FiniteDuration = EnvironmentsConfig.unitWaitMinutes.minutes + 30.minutes

  /** What a failed future of [[PythonEnvironments.prepare]] says of why. */
  def reasonOf(failure: Throwable): String =
    failure match {
      case wrapped: CompletionException if wrapped.getCause != null => reasonOf(wrapped.getCause)
      case notReady: NotReady                                       => notReady.reason
      case other                                                    => s"${other.getClass.getSimpleName}: ${other.getMessage}"
    }
}

/**
  * Makes environments ready on its node of a computing unit's cluster when the master asks, as
  * the master makes them ready on its own before a run's engine starts: the master then knows,
  * before any worker starts, that every node that runs the workers of an operator has the builds
  * of its environment, or why one cannot. A fetch is the node's, shared by every ask that needs
  * the build ([[EnvironmentCache]]).
  */
class EnvironmentAgent(environments: => PythonEnvironments) extends Actor {
  private lazy val here: PythonEnvironments = environments
  private val node: String =
    try InetAddress.getLocalHost.getHostName
    catch { case NonFatal(_) => self.path.address.toString }

  override def receive: Receive = {
    case Prepare(environment) =>
      val asker = sender()
      try {
        here.prepare(environment, _ => ()).whenComplete { (ready, failure) =>
          asker ! (failure match {
            case null =>
              ready match {
                case Present                => Prepared(node, 0, 0)
                case Fetched(bytes, second) => Prepared(node, bytes, second)
              }
            case failed => NotPrepared(node, reasonOf(failed))
          })
        }
      } catch {
        case NonFatal(failure) => asker ! NotPrepared(node, reasonOf(failure))
      }
  }
}
