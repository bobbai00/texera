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
import org.apache.texera.amber.core.storage.ExecutionLabel
import org.apache.texera.web.service.execution.ExecutionClosing.{
  CheckRowsThenLose,
  CloseEnded,
  CloseNeverStarted,
  CloseUnapproved,
  CloseUnavailable,
  Decision,
  Read,
  Wait,
  Watch
}

import scala.util.control.NonFatal

object OpenExecutionLook {

  /**
    * What a look decided about an open execution.
    *
    * @param watch what is remembered of the execution for the next look at it
    * @param label the label of its log, when the look read one
    */
  final case class Decided(decision: Decision, watch: Option[Watch], label: Option[ExecutionLabel])
}

/**
  * The look at an open execution: what is decided about it ([[ExecutionClosing]]), from what its
  * lake holds unless the decision needs none of it, and the act on that decision
  * ([[ExecutionCloser]]). The closing job takes it at every open execution on each tick, and
  * acts on whatever it decides ([[ExecutionClosingJob]]). A create takes it at the executions of
  * its workflow that its user made before it, and acts on a close with the ending a log shows
  * alone ([[closeIfEnded]]).
  *
  * When an act closes an execution that a unit may have run, `release` is handed it, to have the
  * results that give way to its own let go of ([[ExecutionExpiry.releaseReplaced]]) off the
  * thread that looks.
  *
  * @param release lets go of what gives way to a closed execution's results; it throws nothing
  * @param now     the Dashboard service's clock, in epoch milliseconds
  */
final class OpenExecutionLook(
    settings: ExecutionClosing.Settings,
    closer: ExecutionCloser,
    release: ExecutionRecord => Unit,
    now: () => Long
) extends LazyLogging {
  import OpenExecutionLook.Decided

  /**
    * What is decided about the open `execution`, which the last look at it remembered as `watch`.
    * A read of its lake that fails is logged, and decides nothing.
    */
  def decide(execution: ExecutionRecord, watch: Option[Watch]): Decided =
    ExecutionClosing.withoutReading(execution, settings, now()) match {
      case Some(decision) => Decided(decision, watch, label = None)
      case None =>
        val read =
          try closer.read(execution)
          catch {
            case NonFatal(failure) =>
              // Without the trace: a lake that is down says so for every execution.
              logger.warn(
                s"The log of execution ${execution.eid} could not be read, so nothing is " +
                  s"decided about it for now: $failure"
              )
              Read.Failed
          }
        val (decision, next) = ExecutionClosing.decide(execution, read, watch, settings, now())
        val label = read match {
          case Read.Log(label) => Some(label)
          case _               => None
        }
        Decided(decision, next, label)
    }

  /**
    * Acts on what was `decided` about the open `execution`.
    *
    * @return whether this call closed it
    */
  def act(execution: ExecutionRecord, decided: Decided): Boolean = {
    val closed = decided.decision match {
      case Wait                      => false
      case CloseEnded(ending)        => closer.close(execution, ending, fromLog = true)
      case CloseNeverStarted         => closer.closeNeverStarted(execution)
      case CloseUnapproved(reason)   => closer.closeUnapproved(execution, reason)
      case CheckRowsThenLose(reason) => closer.loseUnlessEnded(execution, reason, decided.label)
      case CloseUnavailable          => closer.closeUnavailable(execution)
    }
    decided.decision match {
      // One no unit started wrote no result that another could give way to.
      case _: CloseEnded | _: CheckRowsThenLose if closed => release(execution)
      case _                                              => ()
    }
    closed
  }

  /**
    * Closes the open `execution` with the ending its log shows, when a look decides that
    * ([[ExecutionClosing.CloseEnded]]), as [[act]] does. Whatever else a look decides about it is
    * left to the closing job, which remembers what it saw of the execution on its earlier ticks.
    *
    * @return whether this call closed it
    */
  def closeIfEnded(execution: ExecutionRecord): Boolean = {
    val decided = decide(execution, watch = None)
    decided.decision match {
      case _: CloseEnded => act(execution, decided)
      case _             => false
    }
  }
}
