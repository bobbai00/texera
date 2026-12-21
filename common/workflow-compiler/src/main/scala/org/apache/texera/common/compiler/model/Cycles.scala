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

package org.apache.texera.common.compiler.model

import scala.collection.mutable

/** Finds a cycle in a graph: the compiler reads none, in a workflow or in a plan. */
object Cycles {

  /**
    * A cycle of the graph of `nodes`, whose edges go from each node to its `successors`, if it
    * has one: the nodes along it, the first one repeated last. A depth-first search visits each
    * node once, and keeps its path in a buffer rather than on the thread's stack, so a long chain
    * of nodes cannot overflow it.
    */
  def find(nodes: Iterable[String], successors: Map[String, Seq[String]]): Option[List[String]] = {
    val finished = mutable.Set.empty[String]

    def cycleFrom(start: String): Option[List[String]] = {
      val path = mutable.ArrayBuffer(start)
      val onPath = mutable.Set(start)
      val unvisited = mutable.Stack(successors.getOrElse(start, Nil).iterator)
      var found: Option[List[String]] = None
      while (found.isEmpty && unvisited.nonEmpty) {
        val next = unvisited.top
        if (next.hasNext) {
          val to = next.next()
          if (onPath.contains(to)) {
            found = Some(path.drop(path.indexOf(to)).toList :+ to)
          } else if (!finished.contains(to)) {
            path += to
            onPath += to
            unvisited.push(successors.getOrElse(to, Nil).iterator)
          }
        } else {
          val done = path.remove(path.size - 1)
          onPath -= done
          finished += done
          unvisited.pop()
        }
      }
      found
    }

    nodes.iterator
      .filterNot(finished.contains)
      .map(cycleFrom)
      .collectFirst { case Some(found) => found }
  }
}
