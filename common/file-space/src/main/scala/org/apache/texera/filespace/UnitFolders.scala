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

import java.nio.file.{Files, Path}

/**
  * The folders that computing units mount for the datasets and models they are given: one for
  * each unit, `mounts/<unit>` (design/file-space.md). Whoever makes a unit makes its folder
  * before the unit's machines mount it, and removes it after them.
  */
final class UnitFolders(space: FileSpace) {

  /** The folder of `unit`, as a service that writes the space has it. */
  def folderOf(unit: Int): Path = space.mounts.resolve(named(unit))

  /** The folder of `unit` by its path in the space, as a mount names it: `mounts/42`. */
  def pathOf(unit: Int): String = s"${FileSpace.Mounts}/${named(unit)}"

  /**
    * Makes the folder of `unit`: empty, for all to read. One that is there is left as it is.
    *
    * @return the folder
    * @throws FileSpaceException if the folder is there and is not this service's to write
    * @throws java.nio.file.FileAlreadyExistsException if a file or a link is in its place
    */
  def make(unit: Int): Path = {
    val folder = space.make(folderOf(unit))
    if (!Files.isWritable(folder))
      throw new FileSpaceException(
        s"The folder of computing unit $unit, $folder, is not this service's to write: " +
          "something else made it. A kubelet makes a folder that is missing when a pod mounts " +
          "it, as root. Remove the folder, and make the unit again."
      )
    folder
  }

  /**
    * Removes the folder of `unit` with all the unit was given. The versions it was given are
    * left as they are. A unit that has no folder is left as it is.
    */
  def remove(unit: Int): Unit = Folders.remove(folderOf(unit))

  /** The units that have a folder, in order. */
  def all: Seq[Int] = Folders.numbered(space.mounts)

  private def named(unit: Int): String = {
    if (unit < 1)
      throw new IllegalArgumentException(s"A computing unit's id is from 1: not $unit.")
    unit.toString
  }
}
