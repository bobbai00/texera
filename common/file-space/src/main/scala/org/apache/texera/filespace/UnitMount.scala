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

/**
  * One folder of the file space as a computing unit sees it: on every machine of the unit, and
  * always read-only. What mounts it is the storage's own driver, never Texera's code, which
  * only says which folder and where.
  *
  * @param folder the folder, by its path in the space: `environments`, `mounts/42`
  * @param at     where the unit's machines see it: `/var/lib/texera/environments`
  * @throws IllegalArgumentException if `folder` is not a path in the space, or `at` is not a
  *                                  whole path
  */
final case class UnitMount(folder: String, at: String) {
  UnitMount.problemOf(folder, at).foreach(problem => throw new IllegalArgumentException(problem))
}

object UnitMount {
  // A name of a folder, which is no way out of the one it is in.
  private def plain(name: String): Boolean =
    name.nonEmpty && name != "." && name != ".." && name.indexOf(0) < 0

  private def problemOf(folder: String, at: String): Option[String] =
    if (folder == null || !folder.split("/", -1).forall(plain))
      Some(s"A unit mounts a folder of the file space, by its path in it: not '$folder'.")
    else if (at == null || !at.startsWith("/") || !at.drop(1).split("/", -1).forall(plain))
      Some(s"A unit sees a folder of the file space at a whole path: not '$at'.")
    else None
}
