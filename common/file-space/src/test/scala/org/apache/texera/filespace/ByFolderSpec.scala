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

package org.apache.texera.filespace

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{ConcurrentLinkedQueue, CountDownLatch, TimeUnit}
import scala.jdk.CollectionConverters._

class ByFolderSpec extends AnyFlatSpec with Matchers {

  "Work by folder" should "give what each item gave, group by group, in their order" in {
    val groups = Seq(Seq(1, 2, 3), Seq.empty[Int], Seq(4), Seq(5, 6))

    ByFolder.map(groups, threads = 4)(_ * 10) shouldBe Seq(
      Seq(10, 20, 30),
      Seq.empty,
      Seq(40),
      Seq(50, 60)
    )
    ByFolder.map(Seq.empty[Seq[Int]], threads = 4)(_ * 10) shouldBe empty
  }

  it should "do the items of one group on one thread, in their order" in {
    val done = new ConcurrentLinkedQueue[(Int, Int, Long)]()
    val groups = (0 until 8).map(group => (0 until 50).map(group -> _))

    ByFolder.map(groups, threads = 4) {
      case (group, item) => done.add((group, item, Thread.currentThread().getId))
    }

    val byGroup = done.asScala.toSeq.groupBy(_._1)
    byGroup should have size 8
    for ((group, items) <- byGroup) withClue(s"group $group") {
      items.map(_._2) shouldBe (0 until 50)
      items.map(_._3).distinct should have size 1
    }
  }

  it should "do several groups at once" in {
    // Each of four groups waits for the three others to have begun: one thread would wait for ever.
    val begun = new CountDownLatch(4)
    val groups = (0 until 4).map(Seq(_))

    val met = ByFolder.map(groups, threads = 4) { _ =>
      begun.countDown()
      begun.await(30, TimeUnit.SECONDS)
    }

    met.flatten shouldBe Seq(true, true, true, true)
  }

  it should "use no more threads than it is given" in {
    val threads = new ConcurrentLinkedQueue[Long]()
    val groups = (0 until 40).map(Seq(_))

    ByFolder.map(groups, threads = 3) { _ =>
      threads.add(Thread.currentThread().getId)
      Thread.sleep(2)
    }

    threads.asScala.toSet.size should be <= 3
  }

  it should "do one group, or with one thread, on the thread that asks" in {
    val here = Thread.currentThread().getId

    ByFolder.map(Seq(Seq(1, 2)), threads = 8)(_ => Thread.currentThread().getId) shouldBe Seq(
      Seq(here, here)
    )
    ByFolder.map(Seq(Seq(1), Seq(2)), threads = 1)(_ => Thread.currentThread().getId) shouldBe Seq(
      Seq(here),
      Seq(here)
    )
  }

  it should "throw what an item threw, once every thread has stopped, and begin no more items" in {
    val begun = new AtomicInteger(0)
    val groups = Seq(0) +: (1 until 8).map(group => (0 until 200).map(_ => group))

    val thrown = intercept[IOException] {
      ByFolder.map(groups, threads = 4) { group =>
        begun.incrementAndGet()
        if (group == 0) throw new IOException("the disk is full")
        Thread.sleep(1)
      }
    }

    thrown.getMessage shouldBe "the disk is full"
    val after = begun.get()
    // Not every item of the seven other groups was begun.
    after should be < 1 + 7 * 200
    // And none is begun once the failure is thrown.
    Thread.sleep(50)
    begun.get() shouldBe after
  }
}
