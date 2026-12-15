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

package org.apache.texera.amber.core.executor

import org.apache.texera.amber.core.storage.model.{
  ReadonlyLocalFileDocument,
  ReadonlyVirtualDocument
}
import org.apache.texera.common.config.FileSpaceConfig
import org.apache.texera.filespace.VersionPlace

import java.io.FileNotFoundException
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.{Files, Path, Paths}
import java.time.Duration

/**
  * What an operator reads from outside the run: what its plan states ([[OperatorInputs]]), handed
  * to its executor beside its descriptor. An executor reads nothing from outside the run but
  * through this, so it reads only what its plan was made with.
  *
  * A file is read in the computing unit's own folder of the file space (design/file-space.md),
  * which every machine of the unit has mounted read-only. The plan says where in it: the file's
  * place in the space. The unit was given the file before it was handed the plan.
  *
  * @param folder   the unit's folder, as this machine has it mounted; None on a unit that has none
  * @param waitsFor how long a file may take to show in the folder: on a network filesystem a
  *                 machine may see a new file a moment late
  */
final class ExecutorInputs(
    inputs: OperatorInputs,
    folder: Option[Path],
    waitsFor: Duration = Duration.ofSeconds(FileSpaceConfig.unitsWaitSeconds)
) {

  private lazy val files: Map[String, InputFile] =
    inputs.files.map(file => file.name -> file).toMap

  /** Whether the plan gives the operator a file under `name`. */
  def hasFile(name: String): Boolean = files.contains(name)

  /**
    * Opens the file the executor knows as `name`, where the plan says it is in the unit's folder.
    * It is the file itself, read-only: nothing is copied, and nothing is to be closed.
    *
    * @throws IllegalStateException    if the plan gives the operator no file under that name, or
    *                                  the unit has no folder
    * @throws IllegalArgumentException if what the plan gives as the file's place is not one
    * @throws FileNotFoundException    if the file does not show in the unit's folder in time: the
    *                                  unit was not given it, or it was taken back
    */
  def open(name: String): ReadonlyVirtualDocument[_] = {
    val file = files.getOrElse(
      name,
      throw new IllegalStateException(
        s"The operator's plan gives it no file $name: the plan was not made to run."
      )
    )
    val mounted = folder.getOrElse(
      throw new IllegalStateException(
        s"This computing unit has no folder of the file space, so it cannot read $name."
      )
    )
    // Read as a place, so that a plan names only files inside the unit's folder.
    val (version, path) = VersionPlace
      .fileAt(file.place)
      .getOrElse(
        throw new IllegalArgumentException(
          s"Refusing to read $name: '${file.place}' is not the place of a file of a dataset or " +
            "of a model in the file space."
        )
      )
    val at = version.file(mounted, path)
    if (!shows(at)) {
      throw new FileNotFoundException(
        if (Files.isDirectory(mounted))
          s"$name is not in this computing unit's folder of the file space (${file.place}): " +
            "the unit was not given it, or what gave it was taken back. Run the workflow again."
        else
          s"This computing unit's folder of the file space is not at $mounted, so it cannot " +
            s"read $name."
      )
    }
    new ReadonlyLocalFileDocument(at.toUri)
  }

  // Whether `file` is there, by the time a file may take to show.
  private def shows(file: Path): Boolean = {
    val until = System.nanoTime() + waitsFor.toNanos
    var there = Files.isRegularFile(file, NOFOLLOW_LINKS)
    while (!there && System.nanoTime() - until < 0) {
      Thread.sleep(ExecutorInputs.LooksAgainAfterMillis)
      there = Files.isRegularFile(file, NOFOLLOW_LINKS)
    }
    there
  }

  /** The files the operator lists; None when its plan gives it no listing. */
  def listing: Option[Seq[String]] = inputs.listing.map(_.files)

  /** The most columns a row of a CSV file may have; None when its plan gives no limit. */
  def csvParserMaxColumns: Option[Int] = inputs.csvParserMaxColumns
}

object ExecutorInputs {

  // How long after a file was not there it is looked for again.
  private val LooksAgainAfterMillis = 50L

  /** The inputs of an operator that reads nothing from outside the run. */
  val none: ExecutorInputs = new ExecutorInputs(OperatorInputs.defaultInstance, None)

  /**
    * `inputs` for an executor on a machine of a unit that has its folder of the file space
    * mounted at `folder`, as a worker is told it: empty on a unit that has none.
    */
  def mountedAt(inputs: OperatorInputs, folder: String): ExecutorInputs =
    new ExecutorInputs(inputs, Option(folder).filter(_.nonEmpty).map(Paths.get(_)))
}
