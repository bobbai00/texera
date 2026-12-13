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

import org.apache.pekko.actor.ActorSystem
import org.apache.pekko.testkit.{ImplicitSender, TestKit}
import org.apache.texera.amber.core.workflow.{BoundEnvironment, EnvironmentBuild}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.EnvironmentAgent.{
  NotPrepared,
  Prepare,
  Prepared
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments.{
  Fetched,
  NotReady
}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.concurrent.Eventually
import org.scalatest.flatspec.AnyFlatSpecLike
import org.scalatest.matchers.should.Matchers

import java.net.InetAddress
import java.util.concurrent.CompletionException
import scala.concurrent.duration.DurationInt

class EnvironmentAgentSpec
    extends TestKit(ActorSystem("EnvironmentAgentSpec"))
    with ImplicitSender
    with AnyFlatSpecLike
    with Matchers
    with BeforeAndAfterAll
    with Eventually {

  override def afterAll(): Unit = TestKit.shutdownActorSystem(system)

  private val nlp =
    BoundEnvironment("nlp", 12, 3, Seq(EnvironmentBuild("a" * 64, None, None)))
  private val thisNode = InetAddress.getLocalHost.getHostName

  "EnvironmentAgent" should "answer that an environment whose builds are here is ready, having fetched nothing" in {
    val agent = system.actorOf(EnvironmentAgent.props(new FakeEnvironments()))

    agent ! Prepare(nlp)

    expectMsg(10.seconds, Prepared(thisNode, 0, 0))
  }

  it should "answer once the builds it lacked are fetched, with how many bytes and how long" in {
    val environments = new FakeEnvironments()
    environments.hold(nlp)
    val agent = system.actorOf(EnvironmentAgent.props(environments))

    agent ! Prepare(nlp)
    expectNoMessage(200.millis)
    eventually(environments.preparing(nlp) should not be empty)
    environments.preparing(nlp).get.done(Fetched(2500000L, 2.5))

    expectMsg(10.seconds, Prepared(thisNode, 2500000L, 2.5))
  }

  it should "answer why an environment cannot be made ready on its node" in {
    val environments = new FakeEnvironments()
    environments.hold(nlp)
    val agent = system.actorOf(EnvironmentAgent.props(environments))

    agent ! Prepare(nlp)
    eventually(environments.preparing(nlp) should not be empty)
    environments.preparing(nlp).get.fails("nlp, version 3 could not be fetched: the disk is full.")

    expectMsg(
      10.seconds,
      NotPrepared(thisNode, "nlp, version 3 could not be fetched: the disk is full.")
    )
  }

  "EnvironmentAgent.reasonOf" should "say why, out of the CompletionException that wraps it" in {
    EnvironmentAgent.reasonOf(
      new CompletionException(new NotReady("nlp, version 3 was not built."))
    ) shouldBe "nlp, version 3 was not built."
    EnvironmentAgent.reasonOf(new IllegalStateException("no disk")) shouldBe
      "IllegalStateException: no disk"
  }
}
