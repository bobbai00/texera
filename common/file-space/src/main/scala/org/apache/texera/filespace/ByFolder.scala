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

import java.util.concurrent.atomic.{AtomicInteger, AtomicReference}
import java.util.concurrent.{Callable, CancellationException, Executors, ThreadFactory}
import scala.util.Try

/**
  * Work on many files of the space at once, by the rule the trial of the storages found
  * (design/file-space.md): the names of one folder are written by one thread, and several
  * threads write in several folders. On JuiceFS, threads that link in one folder were slower
  * than one thread, and sixteen threads with a folder each made 2,300 links a second where one
  * made 400.
  */
private[filespace] object ByFolder {

  /** As many threads as the trial measured with. */
  val Threads = 16

  private val made = new AtomicInteger(0)

  /** Makes the threads that write the space for a caller that waits for them. */
  val threadsOfTheSpace: ThreadFactory = (work: Runnable) => {
    val thread = new Thread(work, s"file-space-${made.incrementAndGet()}")
    // A service that stops does not wait for them.
    thread.setDaemon(true)
    thread
  }

  /**
    * Does `work` to each item: the items of one group by one thread, in their order, and up to
    * `threads` groups at once. One group, or one thread, is done by the thread that asks.
    *
    * When an item fails, no more items are begun, and what it threw is thrown once every
    * thread has stopped: what the others did is left as it is.
    *
    * @param groups the items, those of one folder together
    * @return what each item gave, group by group, in their order
    */
  def map[A, B](groups: Seq[Seq[A]], threads: Int = Threads)(work: A => B): Seq[Seq[B]] =
    if (threads <= 1 || groups.count(_.nonEmpty) <= 1) groups.map(_.map(work))
    else {
      val failed = new AtomicReference[Throwable](null)
      val pool = Executors.newFixedThreadPool(math.min(threads, groups.size), threadsOfTheSpace)
      try {
        val tasks = groups.map { group =>
          pool.submit(new Callable[Seq[B]] {
            override def call(): Seq[B] =
              group.map { item =>
                if (failed.get() != null) throw new CancellationException()
                try work(item)
                catch {
                  case failure: Throwable =>
                    failed.compareAndSet(null, failure)
                    throw failure
                }
              }
          })
        }
        // Each is waited for, the ones that failed too.
        val results = tasks.map(task => Try(task.get()))
        Option(failed.get()).foreach(failure => throw failure)
        results.map(_.get)
      } finally pool.shutdownNow()
    }
}
