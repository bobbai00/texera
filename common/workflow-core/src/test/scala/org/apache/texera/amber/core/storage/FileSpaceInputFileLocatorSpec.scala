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

package org.apache.texera.amber.core.storage

import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.common.config.FileSpaceConfig
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.nio.file.{Files, Paths}

class FileSpaceInputFileLocatorSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var space: FileSpaceFixture = _
  private var locator: FileSpaceInputFileLocator = _

  override protected def beforeEach(): Unit = {
    space = new FileSpaceFixture
    locator = new FileSpaceInputFileLocator(space.root)
    space.publish(
      ResourceType.Dataset,
      7,
      3,
      "a.csv" -> "id\n1\n",
      "raw/visits.csv" -> "id,name\n",
      "my folder/100% a+b ü.csv" -> "odd"
    )
    space.publish(ResourceType.Model, 4, 12, "weights/model.pt" -> "w")
  }

  override protected def afterEach(): Unit = space.close()

  "FileSpaceInputFileLocator" should "say a file's place in the file space, where its version has it" in {
    locator.locate(new URI("dataset:///7/3/a.csv")) shouldBe "datasets/7/3/a.csv"
    // By its whole path within the version.
    locator.locate(new URI("dataset:///7/3/raw/visits.csv")) shouldBe "datasets/7/3/raw/visits.csv"
  }

  it should "locate a model's file as a dataset's, and a file whose names its URI encodes" in {
    locator.locate(new URI("model:///4/12/weights/model.pt")) shouldBe
      "models/4/12/weights/model.pt"
    val odd = VersionedFile(ResourceType.Dataset, 7, 3, "my folder/100% a+b ü.csv")
    // A place writes a file's names as they are: it is a path, not a URI.
    locator.locate(odd.uri) shouldBe "datasets/7/3/my folder/100% a+b ü.csv"
    locator.locate(odd.uri) shouldBe odd.place
  }

  it should "report a file its version does not hold as not found" in {
    Seq(
      // No such file, or a file of that name in a folder the version has not.
      "dataset:///7/3/b.csv",
      "dataset:///7/3/raw/a.csv",
      "dataset:///7/3/a.csv/more",
      // A folder of the version is no file.
      "dataset:///7/3/raw",
      // The same path in a model of the same numbers, were there one.
      "model:///4/12/a.csv"
    ).foreach { uri =>
      withClue(s"$uri: ") {
        val notFound = intercept[FileNotFoundException](locator.locate(new URI(uri)))
        notFound.getMessage should include(uri)
      }
    }
  }

  it should "not take a link in a version's folder for a file of the version" in {
    // Nothing the file service publishes is a link; one that is there leads who knows where.
    val outside = Files.createTempFile("texera-outside-", ".txt")
    try {
      val folder = space.root.resolve("datasets/7/3")
      val mode = Files.getPosixFilePermissions(folder)
      Files.setPosixFilePermissions(
        folder,
        java.nio.file.attribute.PosixFilePermissions.fromString("rwxr-xr-x")
      )
      try Files.createSymbolicLink(folder.resolve("link.csv"), outside)
      finally Files.setPosixFilePermissions(folder, mode)

      intercept[FileNotFoundException](locator.locate(new URI("dataset:///7/3/link.csv")))
    } finally Files.delete(outside)
  }

  it should "say that the file space is not there, for a version that has no folder in it" in {
    // Whoever asks has resolved the file's name, so the version has its row: the folder that
    // was looked in is not the file space, or not all of it.
    Seq("dataset:///7/4/a.csv" -> "datasets/7/4", "model:///9/1/a.pt" -> "models/9/1").foreach {
      case (uri, version) =>
        intercept[IllegalStateException](locator.locate(new URI(uri))).getMessage shouldBe
          s"$version is not in the file space at ${space.root}: is the file space mounted there?"
    }
    val nowhere = new FileSpaceInputFileLocator(space.root.resolve("not-mounted"))
    intercept[IllegalStateException](
      nowhere.locate(new URI("dataset:///7/3/a.csv"))
    ).getMessage should include("is the file space mounted there?")
  }

  it should "refuse what is not the URI of a file of a version, looking for nothing" in {
    Seq(
      "file:///tmp/a.csv",
      "vfs:///wid/1/eid/2/result",
      "dataset:///repo/97fd4c2a755b69b7c66d322eab40b7e5c2ad5d10/a.csv",
      "dataset:///7/3",
      "dataset:///7/3/../3/a.csv",
      "dataset://host/7/3/a.csv"
    ).foreach { uri =>
      withClue(s"$uri: ") {
        intercept[UnsupportedOperationException](locator.locate(new URI(uri))).getMessage shouldBe
          s"Unsupported URI: $uri for locating an input file"
      }
    }
  }

  "The deployment's locator" should "read the file space where file-space.root says it is" in {
    FileSpaceInputFileLocator.forDeployment.root shouldBe Paths.get(FileSpaceConfig.root)
  }
}
