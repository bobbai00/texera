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

package org.apache.texera.amber.engine.architecture.common

import org.apache.pekko
import pekko.actor.{ActorContext, ActorRef, Address, Cancellable, Props}
import org.apache.texera.amber.core.virtualidentity.ActorVirtualIdentity

import scala.concurrent.ExecutionContext
import scala.concurrent.duration.FiniteDuration

class PekkoActorService(val id: ActorVirtualIdentity, actorContext: ActorContext) {

  implicit def ec: ExecutionContext = actorContext.dispatcher

  implicit val self: ActorRef = actorContext.self

  def parent: ActorRef = actorContext.parent

  var getAvailableNodeAddressesFunc: () => Array[Address] = () => Array.empty

  def getClusterNodeAddresses: Array[Address] = {
    getAvailableNodeAddressesFunc()
  }

  // The roles of each node of the cluster: asked only to place an operator that prefers a role.
  var getNodeRolesFunc: () => Map[Address, Set[String]] = () => Map.empty

  def getClusterNodeRoles: Map[Address, Set[String]] = getNodeRolesFunc()

  def actorOf(props: Props): ActorRef = {
    actorContext.actorOf(props)
  }

  def scheduleOnce(delay: FiniteDuration, callable: () => Unit): Cancellable = {
    actorContext.system.scheduler.scheduleOnce(delay) {
      callable()
    }
  }

  def scheduleWithFixedDelay(
      initialDelay: FiniteDuration,
      delay: FiniteDuration,
      callable: () => Unit
  ): Cancellable = {
    actorContext.system.scheduler.scheduleWithFixedDelay(initialDelay, delay)(() => callable())
  }

  def sendToSelfWithFixedDelay(
      initialDelay: FiniteDuration,
      delay: FiniteDuration,
      msg: Any
  ): Cancellable = {
    actorContext.system.scheduler.scheduleWithFixedDelay(
      initialDelay,
      delay,
      actorContext.self,
      msg
    )
  }

}
