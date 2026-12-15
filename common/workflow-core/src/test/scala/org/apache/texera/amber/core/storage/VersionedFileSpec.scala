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

import org.apache.texera.filespace.VersionPlace
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.nio.file.Paths

class VersionedFileSpec extends AnyFlatSpec with Matchers {

  private val visits = VersionedFile(ResourceType.Dataset, 7, 3, "raw/visits.csv")
  private val weights = VersionedFile(ResourceType.Model, 4, 12, "weights/model.pt")

  "A versioned file" should "say its place in the file space, and the file itself under a root" in {
    visits.versionPlace shouldBe VersionPlace("datasets", 7, 3)
    visits.place shouldBe "datasets/7/3/raw/visits.csv"
    visits.in(Paths.get("/var/lib/texera/file-space")) shouldBe
      Paths.get("/var/lib/texera/file-space/datasets/7/3/raw/visits.csv")

    weights.versionPlace shouldBe VersionPlace("models", 4, 12)
    weights.place shouldBe "models/4/12/weights/model.pt"
    // The folder a unit mounts is laid out as the space is.
    weights.in(Paths.get("/var/lib/texera/mounts/42")) shouldBe
      Paths.get("/var/lib/texera/mounts/42/models/4/12/weights/model.pt")
    VersionedFile.placeOf(ResourceType.Model, 4, 12) shouldBe VersionPlace("models", 4, 12)
  }

  it should "be named by a URI of its kind, its resource's id and its version's number" in {
    visits.uri shouldBe new URI("dataset:///7/3/raw/visits.csv")
    visits.uri.toString shouldBe "dataset:///7/3/raw/visits.csv"
    weights.uri.toString shouldBe "model:///4/12/weights/model.pt"
    // The scheme says the kind, so a dataset's file and a model's never share a URI.
    VersionedFile(ResourceType.Model, 7, 3, "raw/visits.csv").uri should not be visits.uri
  }

  it should "encode each name of its path in its URI, and be read back from the URI as it was" in {
    Seq(
      "a.csv",
      "raw/visits.csv",
      "my folder/100% a+b ü.csv",
      "a?b#c/d&e=f",
      "%2F/%2E%2E",
      "日本語/データ.csv",
      " leading and trailing ",
      "...",
      "a:b/c@d",
      "back\\slash",
      "+/%/%25/%252F"
    ).foreach { path =>
      withClue(s"'$path': ") {
        val file = VersionedFile(ResourceType.Dataset, 7, 3, path)
        val uri = file.uri

        VersionedFile.of(uri) shouldBe file
        // As text and back, which is how an operator's properties and a plan carry it.
        VersionedFile.of(new URI(uri.toString)) shouldBe file
        VersionedFile.of(new URI(uri.toASCIIString)) shouldBe file
        // A name of the path is one name of the URI's: none adds a "/", a "?" or a "#".
        uri.getRawPath.split("/", -1).length shouldBe 3 + path.split("/", -1).length
        uri.getRawQuery shouldBe null
        uri.getRawFragment shouldBe null
        uri.toString should fullyMatch regex "dataset:///7/3/[A-Za-z0-9.*_+%/-]+"
      }
    }
    VersionedFile(ResourceType.Dataset, 7, 3, "my folder/100% a+b ü.csv").uri.toString shouldBe
      "dataset:///7/3/my+folder/100%2525+a%252Bb+%25C3%25BC.csv"
  }

  it should "have no place and no URI at a path that is no path in a version, or under no version" in {
    Seq("", "/a", "a/", "a//b", "..", "a/../b", ".", "a/./b", "a\u0000b").foreach { path =>
      withClue(s"'$path': ") {
        val file = VersionedFile(ResourceType.Dataset, 7, 3, path)
        intercept[IllegalArgumentException](file.place)
        intercept[IllegalArgumentException](file.uri)
        intercept[IllegalArgumentException](file.in(Paths.get("/space")))
      }
    }
    Seq(0 -> 3, 7 -> 0, -1 -> 3, 7 -> -1).foreach {
      case (id, version) =>
        withClue(s"$id, $version: ") {
          val file = VersionedFile(ResourceType.Dataset, id, version, "a.csv")
          intercept[IllegalArgumentException](file.place)
          intercept[IllegalArgumentException](file.uri)
        }
    }
  }

  "VersionedFile.of" should "read the URI a file's name resolves to" in {
    VersionedFile.of(new URI("dataset:///7/3/raw/visits.csv")) shouldBe visits
    VersionedFile.of(new URI("model:///4/12/weights/model.pt")) shouldBe weights
    // The largest numbers a place has.
    VersionedFile.of(new URI(s"dataset:///${Int.MaxValue}/${Int.MaxValue}/a")) shouldBe
      VersionedFile(ResourceType.Dataset, Int.MaxValue, Int.MaxValue, "a")
  }

  it should "refuse what is not the URI of a file of a version" in {
    Seq(
      // The URIs of the storage this one replaced: a repository and a commit.
      "dataset:///repo/97fd4c2a755b69b7c66d322eab40b7e5c2ad5d10/file.txt",
      "model:///model-1/97fd4c2a755b69b7c66d322eab40b7e5c2ad5d10/weights/model.pt",
      // Another kind of thing.
      "file:///tmp/a.csv",
      "vfs:///wid/1/eid/2/result",
      "datasets:///7/3/a.csv",
      "DATASET:///7/3/a.csv",
      "/dataset/ada@texera.io/letters/v1/a.csv",
      "7/3/a.csv",
      // A version, a folder, or a way out of the version.
      "dataset:///7/3",
      "dataset:///7/3/",
      "dataset:///7/3//a.csv",
      "dataset:///7/3/a/",
      "dataset:///7/3/../3/a.csv",
      "dataset:///7/3/%2E%2E/3/a.csv",
      "dataset:///7/3/%252E%252E/3/a.csv",
      "dataset:///7/3/./a.csv",
      // Numbers that are none of a place's.
      "dataset:///0/3/a.csv",
      "dataset:///7/0/a.csv",
      "dataset:///-7/3/a.csv",
      "dataset:///07/3/a.csv",
      "dataset:///7/3.0/a.csv",
      "dataset:///2147483648/3/a.csv",
      "dataset:///seven/3/a.csv",
      // More than a path.
      "dataset://host/7/3/a.csv",
      "dataset://user@host:80/7/3/a.csv",
      "dataset:///7/3/a.csv?x=1",
      "dataset:///7/3/a.csv#x",
      "dataset:7/3/a.csv",
      // A name that does not decode.
      "dataset:///7/3/100%25zz"
    ).foreach { uri =>
      withClue(s"'$uri': ") {
        intercept[IllegalArgumentException](VersionedFile.of(new URI(uri))).getMessage shouldBe
          s"'$uri' is not the URI of a file of a dataset or of a model: " +
            "<dataset|model>:///<id>/<version>/<file>."
      }
    }
  }
}
