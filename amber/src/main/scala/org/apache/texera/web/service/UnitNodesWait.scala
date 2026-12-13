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

import org.apache.pekko.cluster.{Cluster, MemberStatus}
import org.apache.texera.amber.engine.common.AmberRuntime

import java.lang.management.ManagementFactory
import java.util.concurrent.{CompletableFuture, Executors, ScheduledExecutorService, TimeUnit}
import scala.concurrent.duration._
import scala.util.Try

/**
  * Waits, as a run starts on a computing unit that is starting, for the unit's nodes that are not
  * up yet. A run's workers are placed on the nodes that are up when its engine starts
  * ([[org.apache.texera.amber.engine.architecture.deploysemantics.NodePlacement]]), and a worker
  * node joins its master's cluster seconds after its pod runs, so a run started as soon as the
  * unit says it runs would put every worker on the master.
  *
  * Only while the unit starts, as Spark waits for its executors only before its first job: past
  * `Limit` from the master's start, a node that is not up is not waited for, and runs place their
  * workers on the nodes that are.
  */
object UnitNodesWait {

  /** How long from its start a unit's master waits for its other nodes. */
  val Limit: FiniteDuration = 2.minutes

  private val Every: FiniteDuration = 250.millis

  private lazy val checks: ScheduledExecutorService =
    Executors.newSingleThreadScheduledExecutor { task =>
      val thread = new Thread(task, "unit-nodes-wait")
      thread.setDaemon(true)
      thread
    }

  /**
    * @param expected how many nodes the unit has, its master's included
    * @param nodesUp  how many of them are up now
    * @param uptime   how long the master has run
    * @return done once `expected` nodes are up or the master has run for `limit`, at once when
    *         either holds already
    */
  def await(
      expected: Int,
      nodesUp: () => Int,
      uptime: () => FiniteDuration,
      limit: FiniteDuration = Limit,
      every: FiniteDuration = Every,
      scheduler: => ScheduledExecutorService = checks
  ): CompletableFuture[Unit] = {
    val done = new CompletableFuture[Unit]()
    // A count that cannot be read waits no longer: the run then starts on the nodes it finds.
    def settled: Boolean = Try(nodesUp() >= expected || uptime() >= limit).getOrElse(true)
    if (expected <= 1 || settled) done.complete(())
    else {
      val check = scheduler.scheduleAtFixedRate(
        () => if (settled) done.complete(()),
        every.toMillis,
        every.toMillis,
        TimeUnit.MILLISECONDS
      )
      done.whenComplete((_, _) => check.cancel(false))
    }
    done
  }

  /**
    * For this unit: as many nodes as its master was told it has ([[AmberRuntime.nodeSettings]]),
    * up in its cluster, from the start of its master's process.
    */
  def forThisUnit(): CompletableFuture[Unit] =
    await(
      AmberRuntime.nodeSettings().nodes,
      () =>
        Option(AmberRuntime.actorSystem)
          .map(system => Cluster(system).state.members.count(_.status == MemberStatus.Up))
          .getOrElse(0),
      () => ManagementFactory.getRuntimeMXBean.getUptime.millis
    )
}
