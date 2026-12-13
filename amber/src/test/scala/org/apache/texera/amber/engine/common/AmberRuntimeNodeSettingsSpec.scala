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

package org.apache.texera.amber.engine.common

import org.apache.texera.amber.engine.common.AmberRuntime.NodeSettings
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import scala.jdk.CollectionConverters._

/** Where each node of a computing unit's cluster is reached, and its roles. */
class AmberRuntimeNodeSettingsSpec extends AnyFlatSpec with Matchers {

  private def settingsOf(env: (String, String)*): NodeSettings =
    AmberRuntime.nodeSettings(env.toMap.get)

  "AmberRuntime.nodeSettings" should "read where a node is reached and its roles, as a unit's pod is told" in {
    settingsOf(
      "TEXERA_UNIT_NODE_HOST" -> " 10.0.0.11 ",
      "TEXERA_UNIT_NODE_ROLES" -> "worker, gpu,"
    ) shouldBe NodeSettings(Some("10.0.0.11"), Seq("worker", "gpu"))
  }

  it should "know neither for a node that is told neither, or nothing" in {
    settingsOf() shouldBe NodeSettings(None, Nil)
    settingsOf("TEXERA_UNIT_NODE_HOST" -> " ", "TEXERA_UNIT_NODE_ROLES" -> " , ") shouldBe
      NodeSettings(None, Nil)
  }

  it should "read how many nodes the unit has, as its master is told, and one for any other" in {
    settingsOf("TEXERA_UNIT_NODE_COUNT" -> " 3 ").nodes shouldBe 3
    settingsOf().nodes shouldBe 1
    for (told <- Seq("1", "0", "-2", "three", " "))
      settingsOf("TEXERA_UNIT_NODE_COUNT" -> told).nodes shouldBe 1
  }

  private def hostOf(config: com.typesafe.config.Config): String =
    config.getString("pekko.remote.artery.canonical.hostname")
  private def portOf(config: com.typesafe.config.Config): Int =
    config.getInt("pekko.remote.artery.canonical.port")
  private def bindOf(config: com.typesafe.config.Config): String =
    config.getString("pekko.remote.artery.bind.hostname")
  private def seedsOf(config: com.typesafe.config.Config): Seq[String] =
    config.getStringList("pekko.cluster.seed-nodes").asScala.toSeq
  private def rolesOf(config: com.typesafe.config.Config): Seq[String] =
    config.getStringList("pekko.cluster.roles").asScala.toSeq
  private val strategy = "pekko.cluster.split-brain-resolver.active-strategy"

  /** Whether the node keeps the master when the unit's nodes are cut off, and ends its process. */
  private def keepsMaster(config: com.typesafe.config.Config): (Boolean, Boolean) = {
    config.getString(strategy) shouldBe "keep-oldest"
    (
      !config.getBoolean("pekko.cluster.split-brain-resolver.keep-oldest.down-if-alone"),
      config.getBoolean("pekko.coordinated-shutdown.exit-jvm")
    )
  }

  "AmberRuntime.masterConfig" should "run a master alone at localhost, on the cluster's port" in {
    val config = AmberRuntime.masterConfig(clusterMode = false, NodeSettings(None, Nil))

    hostOf(config) shouldBe "localhost"
    portOf(config) shouldBe 2552
    bindOf(config) shouldBe "localhost"
    seedsOf(config) shouldBe Seq("pekko://Amber@localhost:2552")
    rolesOf(config) shouldBe empty
    config.hasPath(strategy) shouldBe false
  }

  it should "run the master of a unit with worker nodes at the address it is told, listening on every interface, with its roles" in {
    val host = "computing-unit-7.workflow-computing-unit-svc.pool.svc.cluster.local"
    val config =
      AmberRuntime.masterConfig(clusterMode = true, NodeSettings(Some(host), Seq("master", "gpu")))

    hostOf(config) shouldBe host
    portOf(config) shouldBe 2552
    bindOf(config) shouldBe "0.0.0.0"
    seedsOf(config) shouldBe Seq(s"pekko://Amber@$host:2552")
    rolesOf(config) shouldBe Seq("master", "gpu")
    // Cut off from its workers, it goes on, alone if need be, and its process with it.
    keepsMaster(config) shouldBe ((true, false))
  }

  "AmberRuntime.workerConfig" should "have a unit's worker node join its master from its pod's address, on the cluster's port" in {
    val config = AmberRuntime.workerConfig(
      Some("computing-unit-7.svc"),
      NodeSettings(Some("10.0.0.11"), Seq("worker"))
    )

    hostOf(config) shouldBe "10.0.0.11"
    portOf(config) shouldBe 2552
    bindOf(config) shouldBe "0.0.0.0"
    seedsOf(config) shouldBe Seq("pekko://Amber@computing-unit-7.svc:2552")
    rolesOf(config) shouldBe Seq("worker")
    // Cut off from the master, it leaves and ends its process, which its pod starts again.
    keepsMaster(config) shouldBe ((true, true))
  }

  it should "run a worker of this machine's master at localhost, on a port of its own" in {
    val config = AmberRuntime.workerConfig(None, NodeSettings(None, Nil))

    hostOf(config) shouldBe "localhost"
    portOf(config) shouldBe 0
    seedsOf(config) shouldBe Seq("pekko://Amber@localhost:2552")
    rolesOf(config) shouldBe empty
    config.hasPath(strategy) shouldBe false
  }
}
