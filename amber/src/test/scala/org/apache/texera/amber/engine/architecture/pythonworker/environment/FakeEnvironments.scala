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
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments._

import java.util.concurrent.{
  CompletableFuture,
  ConcurrentHashMap,
  CopyOnWriteArrayList,
  Executor,
  Executors
}
import scala.jdk.CollectionConverters._

/**
  * A computing unit's environments for specs, made ready as a spec says: an environment the spec
  * holds waits until the spec ends its prepare; any other is ready at once, as one whose builds
  * are here. Like a unit's, a prepare ends on a thread of its own, never the caller's. Each
  * prepare is recorded, with the thread that asked for it. No build is fetched, and every worker
  * runs `python`.
  */
final class FakeEnvironments(
    python: String = "python3",
    threads: Executor = Executors.newCachedThreadPool { task =>
      val thread = new Thread(task, "fake-environments")
      thread.setDaemon(true)
      thread
    }
) extends PythonEnvironments {

  /** A prepare of `environment`, asked for on `askedOn`, which the spec ends if it holds it. */
  final class Preparing private[FakeEnvironments] (
      val environment: BoundEnvironment,
      onWait: Wait => Unit,
      val askedOn: Thread
  ) {
    val ready = new CompletableFuture[Ready]()

    /** Tells the run that it waits, as a unit's environments would. */
    def waits(wait: Wait): Unit = onWait(wait)

    /** Ends it, `how`, on a thread of the unit's. */
    def done(how: Ready = Present): Unit = threads.execute(() => ready.complete(how))

    /** Ends it, as the environment cannot be made ready, on a thread of the unit's. */
    def fails(reason: String): Unit =
      threads.execute(() => ready.completeExceptionally(new NotReady(reason)))
  }

  private val held = ConcurrentHashMap.newKeySet[BoundEnvironment]()
  private val asked = new CopyOnWriteArrayList[Preparing]()

  /** Makes each prepare of `environment` from now on wait for the spec. */
  def hold(environment: BoundEnvironment): Unit = held.add(environment)

  /** Every prepare asked for, in order. */
  def prepared: Seq[Preparing] = asked.asScala.toList

  /** The latest prepare of `environment`, if one was asked for. */
  def preparing(environment: BoundEnvironment): Option[Preparing] =
    asked.asScala.findLast(_.environment == environment)

  override def prepare(
      environment: BoundEnvironment,
      onWait: Wait => Unit
  ): CompletableFuture[Ready] = {
    val preparing = new Preparing(environment, onWait, Thread.currentThread())
    asked.add(preparing)
    if (!held.contains(environment)) preparing.done()
    preparing.ready
  }

  override def interpreterFor(environment: Option[BoundEnvironment]): String = python
}
