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

import org.apache.pekko.actor.{ActorSystem, Cancellable, DeadLetter, Props}
import org.apache.pekko.serialization.{Serialization, SerializationExtension}
import com.typesafe.config.{Config, ConfigFactory}
import org.apache.texera.amber.clustering.ClusterListener
import org.apache.texera.common.config.{EnvironmentalVariable, PekkoConfig}
import org.apache.texera.amber.engine.architecture.messaginglayer.DeadLetterMonitorActor
import org.apache.texera.amber.engine.architecture.pythonworker.environment.{
  EnvironmentAgent,
  PythonEnvironments
}

import java.io.{BufferedReader, InputStreamReader}
import com.typesafe.scalalogging.LazyLogging

import java.net.URL
import scala.concurrent.ExecutionContext.Implicits.global
import scala.concurrent.duration.FiniteDuration

object AmberRuntime extends LazyLogging {

  private var _serde: Serialization = _
  private var _actorSystem: ActorSystem = _

  def serde: Serialization = {
    if (_serde == null) {
      if (_actorSystem == null) {
        _serde = SerializationExtension(ActorSystem("Amber", pekkoConfig))
      } else {
        _serde = SerializationExtension(_actorSystem)
      }
    }
    _serde
  }

  def actorSystem: ActorSystem = {
    _actorSystem
  }

  def scheduleCallThroughActorSystem(delay: FiniteDuration)(call: => Unit): Cancellable = {
    if (_actorSystem == null) {
      // No started runtime to schedule on; skip rather than NPE on a null scheduler.
      logger.warn("scheduleCallThroughActorSystem called with no started AmberRuntime; skipping")
      Cancellable.alreadyCancelled
    } else {
      _actorSystem.scheduler.scheduleOnce(delay)(call)
    }
  }

  def scheduleRecurringCallThroughActorSystem(initialDelay: FiniteDuration, delay: FiniteDuration)(
      call: => Unit
  ): Cancellable = {
    if (_actorSystem == null) {
      logger.warn(
        "scheduleRecurringCallThroughActorSystem called with no started AmberRuntime; skipping"
      )
      Cancellable.alreadyCancelled
    } else {
      _actorSystem.scheduler.scheduleWithFixedDelay(initialDelay, delay)(() => call)
    }
  }

  private def getNodeIpAddress: String = {
    val query = new URL("http://checkip.amazonaws.com")
    val in = new BufferedReader(new InputStreamReader(query.openStream()))
    in.readLine()
  }

  /**
    * Where this node of a computing unit's cluster is reached, and its roles, as the computing
    * unit managing service tells the pods of a unit with worker nodes
    * (TEXERA_UNIT_NODE_HOST, TEXERA_UNIT_NODE_ROLES); and, on its master, how many nodes the unit
    * has, its own included (TEXERA_UNIT_NODE_COUNT): one, unless it is told more.
    */
  final case class NodeSettings(host: Option[String], roles: Seq[String], nodes: Int = 1)

  def nodeSettings(lookup: String => Option[String] = EnvironmentalVariable.get): NodeSettings =
    NodeSettings(
      lookup(EnvironmentalVariable.ENV_UNIT_NODE_HOST).map(_.trim).filter(_.nonEmpty),
      lookup(EnvironmentalVariable.ENV_UNIT_NODE_ROLES).toSeq
        .flatMap(_.split(","))
        .map(_.trim)
        .filter(_.nonEmpty),
      lookup(EnvironmentalVariable.ENV_UNIT_NODE_COUNT)
        .flatMap(_.trim.toIntOption)
        .filter(_ > 1)
        .getOrElse(1)
    )

  private def quoted(values: Seq[String]): String =
    values.map(value => "\"" + value.replace("\"", "") + "\"").mkString("[", ", ", "]")

  /**
    * What the nodes of a unit with worker nodes do when they cannot reach one another: the master
    * is the unit, so it goes on with the nodes that reach it, however few, and the nodes cut off
    * from it leave the cluster. A worker that leaves ends its process, and its pod starts it again,
    * to join the master anew. The default, the larger part going on, would end the master when its
    * only worker is lost, as a tie keeps the node of the lowest address, and a worker's pod
    * address sorts before the master's name.
    */
  private def unitDowning(worker: Boolean): String =
    s"""
        pekko.cluster.split-brain-resolver.active-strategy = keep-oldest
        pekko.cluster.split-brain-resolver.keep-oldest.down-if-alone = off
        pekko.coordinated-shutdown.exit-jvm = ${if (worker) "on" else "off"}
        """

  /**
    * The master's settings of its cluster. Alone, it is "localhost". In cluster mode it is the
    * cluster's first node, at the address it is told (its pod's name in the cluster's DNS), or else
    * at the address the internet sees, and listens on every interface: the name may not resolve
    * before its pod is ready.
    */
  private[common] def masterConfig(clusterMode: Boolean, node: NodeSettings): Config = {
    val host = if (clusterMode) node.host.getOrElse(getNodeIpAddress) else "localhost"
    val bind = if (clusterMode) "0.0.0.0" else host
    val downing = if (clusterMode && node.host.isDefined) unitDowning(worker = false) else ""
    ConfigFactory.parseString(s"""
        pekko.remote.artery.canonical.port = ${PekkoConfig.ClusterPort}
        pekko.remote.artery.canonical.hostname = "$host"
        pekko.remote.artery.bind.hostname = "$bind"
        pekko.cluster.seed-nodes = [ "pekko://Amber@$host:${PekkoConfig.ClusterPort}" ]
        pekko.cluster.roles = ${quoted(node.roles)}
        $downing
        """)
  }

  /**
    * A worker node's settings of the cluster it joins at `mainNodeAddress`. A node of a unit on
    * Kubernetes is at the address it is told (its pod's) and on the cluster's port, which the
    * unit's network policy opens between its own pods; any other on a port of its own.
    */
  private[common] def workerConfig(mainNodeAddress: Option[String], node: NodeSettings): Config = {
    val master = mainNodeAddress.getOrElse("localhost")
    val (host, port, bind) = node.host match {
      case Some(told)                        => (told, PekkoConfig.ClusterPort, "0.0.0.0")
      case None if mainNodeAddress.isDefined => (getNodeIpAddress, 0, "")
      case None                              => ("localhost", 0, "")
    }
    val downing = if (node.host.isDefined) unitDowning(worker = true) else ""
    ConfigFactory.parseString(s"""
        pekko.remote.artery.canonical.hostname = "$host"
        pekko.remote.artery.canonical.port = $port
        pekko.remote.artery.bind.hostname = "$bind"
        pekko.cluster.seed-nodes = [ "pekko://Amber@$master:${PekkoConfig.ClusterPort}" ]
        pekko.cluster.roles = ${quoted(node.roles)}
        $downing
        """)
  }

  def startActorMaster(clusterMode: Boolean): Unit =
    createAmberSystem(
      masterConfig(clusterMode, nodeSettings()).withFallback(pekkoConfig).resolve()
    )

  def pekkoConfig: Config = PekkoConfig.pekkoConfig

  def startActorWorker(mainNodeAddress: Option[String]): Unit =
    createAmberSystem(
      workerConfig(mainNodeAddress, nodeSettings()).withFallback(pekkoConfig).resolve()
    )

  private def createAmberSystem(actorSystemConf: Config): Unit = {
    _actorSystem = ActorSystem("Amber", actorSystemConf)
    _actorSystem.actorOf(Props[ClusterListener](), "cluster-info")
    // Makes environments ready on this node when the master asks, before a run's workers start.
    _actorSystem.actorOf(
      EnvironmentAgent.props(PythonEnvironments.forThisUnit),
      EnvironmentAgent.Name
    )
    val deadLetterMonitorActor =
      _actorSystem.actorOf(Props[DeadLetterMonitorActor](), name = "dead-letter-monitor-actor")
    _actorSystem.eventStream.subscribe(deadLetterMonitorActor, classOf[DeadLetter])
    _serde = SerializationExtension(_actorSystem)
  }
}
