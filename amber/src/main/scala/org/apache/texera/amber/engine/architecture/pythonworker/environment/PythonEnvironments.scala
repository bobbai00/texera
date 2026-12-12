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

import org.apache.texera.amber.core.workflow.BoundEnvironment
import org.apache.texera.common.config.{EnvironmentsConfig, PythonUtils}

import java.nio.file.Paths
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{CompletableFuture, Executors}
import scala.concurrent.duration.DurationInt

/**
  * Where a computing unit gets the Python each operator's environment version runs: the
  * version's builds ([[EnvironmentCache]]), or, outside the unit's image, one Python for every
  * version ([[LocalPython]]).
  */
trait PythonEnvironments {

  /**
    * Makes `environment` ready on this unit, and returns at once.
    *
    * @param onWait told when the run has to wait for `environment`, at most once of each [[Wait]]
    * @return done once a worker can run the environment's Python here; failed with a
    *         [[PythonEnvironments.NotReady]] when it cannot be
    */
  def prepare(
      environment: BoundEnvironment,
      onWait: PythonEnvironments.Wait => Unit
  ): CompletableFuture[PythonEnvironments.Ready]

  /**
    * The Python a worker of an operator in `environment` runs, on this unit.
    *
    * @throws IllegalStateException if this unit cannot run that environment's Python: a worker
    *                               runs in its operator's environment or not at all
    */
  def interpreterFor(environment: Option[BoundEnvironment]): String
}

object PythonEnvironments {

  /** Why a run waits for an environment. */
  sealed trait Wait

  /** A build of it is still being made, which the run waits for. */
  case object Building extends Wait

  /** Its builds are being fetched to this unit: `bytes` of them, where known. */
  final case class Fetching(bytes: Option[Long]) extends Wait

  /** How an environment became ready. */
  sealed trait Ready

  /** Every build of it was here already, or the unit needs none. */
  case object Present extends Ready

  /** Its builds were fetched, `bytes` of them, after `seconds`. */
  final case class Fetched(bytes: Long, seconds: Double) extends Ready

  /** An environment a unit cannot run: why, in words that end a sentence. */
  final class NotReady(val reason: String, cause: Throwable = null)
      extends RuntimeException(reason, cause)

  /**
    * This computing unit's: the builds of environments, under the root the builder makes them at,
    * when environments.unit.python is "builds"; else its own Python.
    */
  lazy val forThisUnit: PythonEnvironments =
    if (EnvironmentsConfig.unitRunsBuilds) {
      val threads = new AtomicInteger()
      new EnvironmentCache(
        Paths.get(EnvironmentsConfig.root),
        new S3BuildStore(EnvironmentsConfig.bucket),
        Executors.newCachedThreadPool { task =>
          val thread = new Thread(task, s"python-environment-${threads.incrementAndGet()}")
          thread.setDaemon(true)
          thread
        },
        EnvironmentsConfig.unitWaitMinutes.minutes
      )
    } else new LocalPython(PythonUtils.getPythonExecutable)
}

/**
  * One Python for every environment version, which this unit has: for a unit run outside its
  * image, as tests and development do. It must have pyamber's packages, and every package the
  * operators of a run import.
  *
  * @param executable a path, or a name on the PATH
  */
final class LocalPython(val executable: String) extends PythonEnvironments {

  override def prepare(
      environment: BoundEnvironment,
      onWait: PythonEnvironments.Wait => Unit
  ): CompletableFuture[PythonEnvironments.Ready] =
    CompletableFuture.completedFuture(PythonEnvironments.Present)

  override def interpreterFor(environment: Option[BoundEnvironment]): String = executable
}
