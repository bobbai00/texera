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

package org.apache.texera.amber.operator

import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.amber.core.executor.{ExecutorInputs, InputFile, OperatorInputs}
import org.apache.texera.amber.core.storage.{DatasetVersionLister, InputFileLocator, ListedFile}
import org.apache.texera.amber.operator.source.scan.ScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.filespace.{FileSpace, VersionPlace}

import java.net.URI
import java.nio.file.{Files, Path, Paths}
import java.time.Duration
import scala.jdk.CollectionConverters._

/**
  * What stands in, in tests, for the file space a plan's operators read their files in: a
  * folder that stands for a computing unit's, the locator that says where the fixture files of
  * the local disk are in it, and a dataset version of two of them with its lister.
  *
  * The fixture files stay where they are. The folder gives the whole local disk as one version
  * of one dataset: where that version's folder would be is a link to the disk's root. So a
  * fixture file is at its place without being copied there, a test that writes a file and then
  * reads it reads what it wrote, and every file of the disk has been "given to the unit": a
  * test of what a unit is given, and of what it is refused, is one of the service that gives.
  */
object FixtureInputs {

  // The version of the dataset that the local disk is taken for.
  private val disk = VersionPlace(FileSpace.Datasets, 1, 1)

  /**
    * The folder that stands for a computing unit's folder of the file space: an executor that
    * is given it reads the fixture files at the places [[locator]] and [[lister]] say.
    */
  lazy val unitFolder: Path = {
    val folder = Files.createTempDirectory("texera-fixture-unit-")
    val version = disk.in(folder)
    Files.createDirectories(version.getParent)
    Files.createSymbolicLink(version, folder.getRoot)
    // Removed when the JVM ends, the link first: what it leads to is left as it is.
    Iterator
      .iterate(version)(_.getParent)
      .takeWhile(_.startsWith(folder))
      .toSeq
      .reverse
      .foreach(_.toFile.deleteOnExit())
    folder
  }

  /** The place of the fixture file `file` in the file space, as [[unitFolder]] lays it out. */
  def placeOf(file: Path): String =
    disk.placeOf(file.toAbsolutePath.normalize.iterator().asScala.mkString("/"))

  /**
    * Says where the fixture files are, as a compile for a run asks where the file space keeps
    * a dataset's: a fixture file of the local disk is at the place [[placeOf]] gives it. Tests
    * hand this to the compiler in place of the deployment's locator, which reads the file space.
    */
  val locator: InputFileLocator = fileUri => {
    val file = Paths.get(fileUri)
    if (!Files.isRegularFile(file)) {
      throw new FileNotFoundException(s"Local file $file does not exist")
    }
    placeOf(file)
  }

  /** The dataset version [[lister]] lists. */
  val datasetVersionPath = "/dataset/owner@x.com/sales/v1"

  /**
    * The files of the fixture dataset version: by its path within the version, the fixture file
    * on the local disk whose bytes are the file's.
    */
  val datasetFiles: Seq[(String, String)] =
    Seq(
      "line_numbers.txt" -> TestOperators.TestTextFilePath,
      "reports/numbers.txt" -> TestOperators.TestNumbersFilePath
    )

  /**
    * Lists the fixture dataset version, as a user's lister lists the versions that user may
    * read; tests hand it to the compiler in place of one, which needs a database and the file
    * space. A file is where its fixture file is on the local disk, at the place [[placeOf]]
    * gives it. Any other version is refused, as one that does not exist or that the user may
    * not read is.
    */
  val lister: DatasetVersionLister = (versionPath, atMost) => {
    if (versionPath != datasetVersionPath) {
      throw new FileNotFoundException(s"Version $versionPath not found.")
    }
    datasetFiles.take(atMost).map {
      case (file, localPath) => ListedFile(s"$versionPath/$file", placeOf(Paths.get(localPath)))
    }
  }

  /**
    * What a plan made to run hands the executor of `scan`: its file, at the place [[locator]]
    * says, and for a CSV scan the default column limit. For a test that builds a scan's
    * executor from a descriptor it did not compile.
    */
  def inputsOf(scan: ScanSourceOpDesc): ExecutorInputs =
    inputsOf(
      scan,
      Option.when(scan.isInstanceOf[CSVScanSourceOpDesc])(CSVScanSourceOpDesc.DefaultMaxColumns)
    )

  /** As `inputsOf(scan)`, with the column limit a plan gives, or none. */
  def inputsOf(scan: ScanSourceOpDesc, csvParserMaxColumns: Option[Int]): ExecutorInputs = {
    val fileName = scan.fileName.get
    executorInputs(
      OperatorInputs(
        files = Seq(InputFile(fileName, locator.locate(new URI(fileName)))),
        csvParserMaxColumns = csvParserMaxColumns
      )
    )
  }

  /**
    * `inputs` as an executor on a unit whose folder is [[unitFolder]] is handed them. It waits
    * for no file: one that is not there when it is opened will not come.
    */
  def executorInputs(inputs: OperatorInputs): ExecutorInputs =
    new ExecutorInputs(inputs, Some(unitFolder), Duration.ZERO)
}
