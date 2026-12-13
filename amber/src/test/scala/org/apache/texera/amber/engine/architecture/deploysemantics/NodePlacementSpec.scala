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
import org.apache.texera.amber.clustering.ClusterListener
import org.apache.texera.amber.core.executor.OpExecInitInfo
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  OnRole,
  PhysicalOp,
  PreferCoordinator,
  RepositoryMounts,
  RoundRobinPreference
}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class NodePlacementSpec extends AnyFlatSpec with Matchers {

  private def node(host: String): Address = Address("pekko", "Amber", host, 2552)

  private val master = node("computing-unit-7")
  private val worker1 = node("10.0.0.11")
  private val worker2 = node("10.0.0.12")
  private val nodes = Seq(master, worker1, worker2)

  /** A master and two worker nodes, the second with a GPU. */
  private val roles =
    Map(master -> Set("master"), worker1 -> Set("worker"), worker2 -> Set("worker", "gpu"))

  private def placed(preference: Option[org.apache.texera.amber.core.workflow.LocationPreference])(
      workers: Int,
      known: Map[Address, Set[String]] = roles
  ): Seq[Address] =
    (0 until workers).map(NodePlacement.nodeOf(preference, _, nodes, master, known))

  "NodePlacement" should "run every worker of an operator that prefers the coordinator on the master" in {
    placed(Some(PreferCoordinator))(3) shouldBe Seq(master, master, master)
  }

  it should "spread the workers of any other operator across every node, in turn" in {
    placed(None)(4) shouldBe Seq(master, worker1, worker2, master)
    placed(Some(RoundRobinPreference))(2) shouldBe Seq(master, worker1)
  }

  "NodePlacement.preferenceOf" should "keep an operator that reads what the unit mounts on the master, however it prefers to run" in {
    val op = PhysicalOp.oneToOnePhysicalOp(
      WorkflowIdentity(1),
      ExecutionIdentity(1),
      OperatorIdentity("udf"),
      OpExecInitInfo.Empty
    )
    val reads = op.copy(repositoryMounts = Some(RepositoryMounts(Set("penguins:0123abcd"))))
    for (preference <- Seq(None, Some(RoundRobinPreference), Some(OnRole("gpu")))) {
      NodePlacement.preferenceOf(op.copy(locationPreference = preference)) shouldBe preference
      NodePlacement.preferenceOf(reads.copy(locationPreference = preference)) shouldBe
        Some(PreferCoordinator)
    }
  }

  "NodePlacement" should "spread the workers of an operator that prefers a role across the nodes with it" in {
    placed(Some(OnRole("worker")))(3) shouldBe Seq(worker1, worker2, worker1)
    placed(Some(OnRole("gpu")))(2) shouldBe Seq(worker2, worker2)
  }

  it should "ask the nodes' roles only for an operator that prefers a role" in {
    var asked = 0
    def counted: Map[Address, Set[String]] = { asked += 1; roles }

    NodePlacement.nodesFor(None, nodes, master, counted) shouldBe nodes
    NodePlacement.nodesFor(Some(PreferCoordinator), nodes, master, counted) shouldBe Seq(master)
    asked shouldBe 0
    NodePlacement.nodesFor(Some(OnRole("gpu")), nodes, master, counted) shouldBe Seq(worker2)
    asked shouldBe 1
  }

  it should "find no node for a role no node has, or that the cluster lists no roles for" in {
    NodePlacement.nodesFor(Some(OnRole("gpu")), nodes, master, roles - worker2) shouldBe empty
    NodePlacement.nodesFor(Some(OnRole("worker")), nodes, master, Map.empty) shouldBe empty
  }

  it should "refuse to place a worker where no node may run it, saying why" in {
    intercept[IllegalStateException](
      placed(Some(OnRole("gpu")))(1, roles - worker2)
    ).getMessage shouldBe
      "This operator runs on a GPU, and no node of this computing unit has one."
    intercept[IllegalStateException](placed(Some(OnRole("big")))(1)).getMessage shouldBe
      "This operator runs on the big nodes of a computing unit, and this one has none."
    intercept[IllegalStateException](
      NodePlacement.nodeOf(None, 0, Nil, master, Map.empty)
    ).getMessage shouldBe "Execution failed to start, no available computation nodes"
  }

  "ClusterListener.rolesOf" should "leave out the data center Pekko gives every node" in {
    ClusterListener.rolesOf(Set("worker", "gpu", "dc-default")) shouldBe Set("worker", "gpu")
  }
}
