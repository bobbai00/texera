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
  * version's builds, in the folder of environments the unit mounts ([[MountedEnvironments]]),
  * or, outside the unit's image, one Python for every version ([[LocalPython]]).
  */
trait PythonEnvironments {

  /**
    * Sees that `environment` is ready on this unit, waiting for the builds of it that are still
    * being made, and returns at once.
    *
    * @param onBuilding told, at most once, when the run has to wait for a build of
    *                   `environment` to be made
    * @return done once a worker can run the environment's Python here; failed with a
    *         [[PythonEnvironments.NotReady]] when it cannot
    */
  def prepare(environment: BoundEnvironment, onBuilding: () => Unit): CompletableFuture[Unit]

  /**
    * The Python a worker of an operator in `environment` runs, on this unit.
    *
    * @throws IllegalStateException if this unit cannot run that environment's Python: a worker
    *                               runs in its operator's environment or not at all
    */
  def interpreterFor(environment: Option[BoundEnvironment]): String
}

object PythonEnvironments {

  /** An environment a unit cannot run: why, in words that end a sentence. */
  final class NotReady(val reason: String, cause: Throwable = null)
      extends RuntimeException(reason, cause)

  /**
    * This computing unit's: the builds of environments, in the folder it mounts at the root the
    * builder makes them at, when environments.unit.python is "builds"; else its own Python.
    */
  lazy val forThisUnit: PythonEnvironments =
    if (EnvironmentsConfig.unitRunsBuilds) {
      val threads = new AtomicInteger()
      new MountedEnvironments(
        Paths.get(EnvironmentsConfig.root),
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
      onBuilding: () => Unit
  ): CompletableFuture[Unit] = CompletableFuture.completedFuture(())

  override def interpreterFor(environment: Option[BoundEnvironment]): String = executable
}
