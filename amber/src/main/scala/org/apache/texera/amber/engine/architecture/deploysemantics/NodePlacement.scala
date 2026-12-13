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

package org.apache.texera.amber.engine.architecture.deploysemantics

import org.apache.pekko.actor.Address
import org.apache.texera.amber.core.workflow.{
  LocationPreference,
  OnRole,
  PhysicalOp,
  PreferCoordinator,
  RoundRobinPreference
}

/**
  * Which nodes of a computing unit the workers of an operator go to. A unit is its master alone,
  * or its master and its worker nodes (on Kubernetes), each a member of the master's cluster with
  * its roles: "master", "worker", and "gpu" for a node with GPUs.
  *
  *  - An operator that prefers the coordinator runs on the master, where the coordinator is, and
  *    so does one that reads datasets or models the unit mounts: only the master's machine mounts
  *    them.
  *  - An operator that prefers a role runs on the nodes that have it, in turn.
  *  - Any other runs on every node, in turn: the master's too.
  *
  * The workers of an operator take the nodes in turn: worker i goes to node i modulo how many
  * there are.
  */
object NodePlacement {

  /**
    * Where `op` runs on a unit: on the master when it reads datasets or models the unit mounts,
    * which only the master's machine mounts, however it prefers to run; otherwise as it prefers.
    */
  def preferenceOf(op: PhysicalOp): Option[LocationPreference] =
    if (op.repositoryMounts.isDefined) Some(PreferCoordinator)
    else op.locationPreference

  /**
    * The nodes the workers of an operator that prefers `preference` go to, in turn; empty when no
    * node of the unit may run them.
    *
    * @param nodes       every node of the unit's cluster, in the order the cluster lists them
    * @param coordinator the node of the coordinator
    * @param roles       each node's roles; read only for an operator that prefers a role
    */
  def nodesFor(
      preference: Option[LocationPreference],
      nodes: Seq[Address],
      coordinator: Address,
      roles: => Map[Address, Set[String]]
  ): Seq[Address] =
    preference.getOrElse(RoundRobinPreference) match {
      case PreferCoordinator    => Seq(coordinator)
      case RoundRobinPreference => nodes
      case OnRole(role) =>
        val known = roles
        nodes.filter(node => known.getOrElse(node, Set.empty).contains(role))
    }

  /**
    * The node worker `workerIndex` of an operator that prefers `preference` goes to.
    *
    * @throws IllegalStateException when no node of the unit may run it
    */
  def nodeOf(
      preference: Option[LocationPreference],
      workerIndex: Int,
      nodes: Seq[Address],
      coordinator: Address,
      roles: => Map[Address, Set[String]]
  ): Address = {
    val candidates = nodesFor(preference, nodes, coordinator, roles)
    if (candidates.isEmpty) {
      throw new IllegalStateException(preference match {
        case Some(OnRole("gpu")) =>
          "This operator runs on a GPU, and no node of this computing unit has one."
        case Some(OnRole(role)) =>
          s"This operator runs on the $role nodes of a computing unit, and this one has none."
        case _ => "Execution failed to start, no available computation nodes"
      })
    }
    candidates(workerIndex % candidates.length)
  }
}
