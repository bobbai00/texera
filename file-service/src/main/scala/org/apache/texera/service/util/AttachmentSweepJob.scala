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

package org.apache.texera.service.util

import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.lifecycle.Managed

import java.util.concurrent.{Executors, ScheduledExecutorService, TimeUnit}

object AttachmentSweepJob {

  /** How long after a round the next begins: what a unit may no longer read goes within it. */
  val IntervalSeconds: Int = 60
}

/**
  * Takes from computing units, round after round, what they were given of datasets and of
  * models and may no longer read, and removes the folders of the units that have ended
  * ([[UnitAttachments.sweep]]). Each replica of the service runs it: a unit is swept by one
  * at a time.
  *
  * @param intervalSeconds how long after a round the next begins
  * @param attachments     what sweeps: asked for each round, so a round uses the file space the
  *                        service has then
  */
class AttachmentSweepJob(
    intervalSeconds: Int = AttachmentSweepJob.IntervalSeconds,
    attachments: () => UnitAttachments = () => new UnitAttachments(FileSpaceInstance.getInstance())
) extends Managed
    with LazyLogging {

  require(intervalSeconds > 0, s"intervalSeconds must be > 0 (got $intervalSeconds)")

  private var executor: ScheduledExecutorService = _

  override def start(): Unit = {
    executor = Executors.newSingleThreadScheduledExecutor((runnable: Runnable) => {
      val thread = new Thread(runnable, "attachment-sweep")
      thread.setDaemon(true)
      thread
    })
    executor.scheduleWithFixedDelay(
      () => runScheduledTick(),
      intervalSeconds.toLong,
      intervalSeconds.toLong,
      TimeUnit.SECONDS
    )
  }

  /**
    * Runs one round for the scheduler. Visible for testing. Catches every Throwable, because
    * an exception that escapes a scheduled task cancels the schedule, and every later round
    * with it.
    */
  private[util] def runScheduledTick(): Unit =
    try {
      val swept = attachments().sweep()
      if (swept != UnitAttachments.Swept())
        logger.info(
          s"Swept what computing units were given: ${swept.unitsRemoved} folders of ended " +
            s"units removed, ${swept.versionsTaken} versions taken, ${swept.rowsDeleted} rows " +
            s"deleted, ${swept.errors} units to sweep again."
        )
    } catch {
      case failure: Throwable =>
        logger.error("A sweep of what computing units were given failed.", failure)
    }

  override def stop(): Unit =
    if (executor != null) executor.shutdown()
}
