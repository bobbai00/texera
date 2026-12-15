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
  * How a computing unit that runs is given a version of a dataset or of a model, and loses it
  * (design/file-space.md). One implementation for each way to attach.
  *
  * What a unit is given appears in the one folder it mounts, `mounts/<unit>`, laid out as the
  * space is: unit 42 reads version 3 of dataset 7 under `mounts/42/datasets/7/3`. The folder is
  * the unit's from the moment it starts, and read-only to it. Whoever makes the unit makes the
  * folder ([[UnitFolders]]), and it is removed once the unit has ended.
  *
  * A unit may be given one version while another is taken from it. A version is not attached
  * to a unit and detached from it at once, and a unit's folder is not removed while the unit
  * is given a version: the caller sees to both.
  */
trait Attacher {

  /**
    * Gives `unit` files of `version`: all of it, or the files at some of its paths. What the
    * unit has is left, so an attach that is asked again goes on where the one before stopped,
    * and one that asks for more adds to what is there.
    *
    * @param files the paths, in the version, of the files to give: None for all of the version
    * @throws java.nio.file.NoSuchFileException if the unit has no folder, the version was not
    *                                           published, or it has no file at one of the
    *                                           paths: the unit is given nothing then
    * @throws IllegalArgumentException if one of `files` is not a path in a version
    */
  def attach(unit: Int, version: VersionPlace, files: Option[Seq[String]]): Unit

  /**
    * Takes from `unit` all it was given of `version`. A file of it that the unit has open
    * stays readable until it is closed. A unit that has nothing of the version is left as it
    * is.
    */
  def detach(unit: Int, version: VersionPlace): Unit

  /** The versions `unit` was given files of, in order: none for a unit that has no folder. */
  def attached(unit: Int): Seq[VersionPlace]

  /**
    * Takes from `unit` every version that is not one of `keep`: what its user may no longer
    * read, what was deleted, and what an attach that was cut off left.
    *
    * @return the versions it took
    */
  def sweep(unit: Int, keep: Set[VersionPlace]): Seq[VersionPlace] = {
    val taken = attached(unit).filterNot(keep)
    taken.foreach(detach(unit, _))
    taken
  }
}
