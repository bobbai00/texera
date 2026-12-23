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

package org.apache.texera.web

import org.apache.pekko.actor.Cancellable
import com.typesafe.scalalogging.LazyLogging
import io.reactivex.rxjava3.disposables.Disposable
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState
import org.apache.texera.amber.engine.architecture.rpc.controlreturns.WorkflowAggregatedState.{
  READY,
  RUNNING
}
import org.apache.texera.amber.engine.common.AmberRuntime
import org.apache.texera.amber.engine.common.executionruntimestate.ExecutionMetadataStore
import org.apache.texera.web.storage.ExecutionStateStore

import java.time.{LocalDateTime, Duration => JDuration}
import scala.concurrent.duration.DurationInt

object WorkflowLifecycleManager {

  /**
    * Whether a run in `state` goes on by itself, so that it is left alone although nobody watches
    * it: one that runs, and one that is READY, which waits for its Python environments and then
    * runs. A paused run waits for a person, and one that has ended for nothing.
    */
  private def goesOn(state: WorkflowAggregatedState): Boolean = state == READY || state == RUNNING
}

class WorkflowLifecycleManager(id: String, cleanUpTimeout: Int, cleanUpCallback: () => Unit)
    extends LazyLogging {

  import WorkflowLifecycleManager.goesOn

  private var userCount = 0
  private var cleanUpExecution: Cancellable = Cancellable.alreadyCancelled

  private[this] def setCleanUpDeadline(status: WorkflowAggregatedState): Unit = {
    synchronized {
      if (userCount > 0 || goesOn(status)) {
        cleanUpExecution.cancel()
        logger.info(
          s"[$id] workflow state clean up postponed. current user count = $userCount, workflow status = $status"
        )
      } else {
        refreshDeadline()
      }
    }
  }

  private[this] def refreshDeadline(): Unit = {
    if (cleanUpExecution.isCancelled || cleanUpExecution.cancel()) {
      logger.info(
        s"[$id] workflow state clean up will start at ${LocalDateTime.now().plus(JDuration.ofSeconds(cleanUpTimeout))}"
      )
      cleanUpExecution = AmberRuntime.scheduleCallThroughActorSystem(cleanUpTimeout.seconds) {
        cleanUp()
      }
    }
  }

  private[this] def cleanUp(): Unit = {
    synchronized {
      if (userCount > 0) {
        // do nothing
        logger.info(s"[$id] workflow state clean up failed. current user count = $userCount")
      } else {
        cleanUpExecution.cancel()
        cleanUpCallback()
        logger.info(s"[$id] workflow state clean up completed.")
      }
    }
  }

  def increaseUserCount(): Unit = {
    synchronized {
      userCount += 1
      cleanUpExecution.cancel()
      logger.info(s"[$id] workflow state clean up postponed. current user count = $userCount")
    }
  }

  def decreaseUserCount(currentWorkflowState: Option[WorkflowAggregatedState]): Unit = {
    synchronized {
      userCount -= 1
      if (userCount == 0 && !currentWorkflowState.exists(goesOn)) {
        refreshDeadline()
      } else {
        logger.info(s"[$id] workflow state clean up postponed. current user count = $userCount")
      }
    }
  }

  /**
    * Arms or postpones the clean-up whenever the state of a run in `stateStore` changes, starting
    * with its current state.
    *
    * @return the subscription; once it is disposed, the run's state no longer reaches the clean-up
    */
  def registerCleanUpOnStateChange(stateStore: ExecutionStateStore): Disposable = {
    cleanUpExecution.cancel()
    stateStore.metadataStore.getStateObservable.subscribe { newState: ExecutionMetadataStore =>
      setCleanUpDeadline(newState.state)
    }
  }

}
