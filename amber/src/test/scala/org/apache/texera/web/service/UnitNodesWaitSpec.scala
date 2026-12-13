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

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.concurrent.atomic.{AtomicInteger, AtomicLong}
import java.util.concurrent.{Executors, ScheduledExecutorService, TimeUnit}
import scala.concurrent.duration._

/** A run started as its computing unit starts waits for the unit's nodes, and no other does. */
class UnitNodesWaitSpec extends AnyFlatSpec with Matchers {

  private val scheduler: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor()

  private def waitFor(
      expected: Int,
      up: AtomicInteger,
      uptime: AtomicLong,
      nodesUp: () => Int = null
  ) =
    UnitNodesWait.await(
      expected,
      Option(nodesUp).getOrElse(() => up.get()),
      () => uptime.get().seconds,
      limit = 120.seconds,
      every = 5.millis,
      scheduler = scheduler
    )

  "UnitNodesWait.await" should "not wait on a unit of one node, nor ask how many are up" in {
    val asked = new AtomicInteger()
    val waited = UnitNodesWait.await(
      1,
      () => asked.incrementAndGet(),
      () => 0.seconds,
      scheduler = fail("A unit of one node waits for nothing.")
    )
    waited.isDone shouldBe true
    asked.get() shouldBe 0
  }

  it should "not wait once every node of the unit is up" in {
    waitFor(3, new AtomicInteger(3), new AtomicLong(5)).isDone shouldBe true
  }

  it should "wait for the nodes that are still starting, and no longer once they are up" in {
    val up = new AtomicInteger(1)
    val waited = waitFor(3, up, new AtomicLong(5))
    Thread.sleep(50)
    waited.isDone shouldBe false
    up.set(2)
    Thread.sleep(50)
    waited.isDone shouldBe false
    up.set(3)
    waited.get(5, TimeUnit.SECONDS)
    waited.isDone shouldBe true
  }

  it should "not wait for a node that is not up once the unit has run for the limit" in {
    val uptime = new AtomicLong(119)
    val waited = waitFor(3, new AtomicInteger(1), uptime)
    Thread.sleep(50)
    waited.isDone shouldBe false
    uptime.set(120)
    waited.get(5, TimeUnit.SECONDS)
    waitFor(3, new AtomicInteger(1), new AtomicLong(600)).isDone shouldBe true
  }

  it should "not wait when how many nodes are up cannot be read" in {
    waitFor(
      3,
      null,
      new AtomicLong(5),
      () => throw new IllegalStateException("no cluster")
    ).isDone shouldBe true
  }
}
