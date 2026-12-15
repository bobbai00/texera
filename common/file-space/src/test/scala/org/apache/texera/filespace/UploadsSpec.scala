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

import org.apache.texera.filespace.StagedChange.Added
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayInputStream, InputStream}
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{FileAlreadyExistsException, Files, LinkOption, NoSuchFileException, Path}
import java.security.MessageDigest
import java.time.Instant
import java.util.concurrent.{Callable, Executors}

class UploadsSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var root: Path = _
  private var space: FileSpace = _
  private var datasets: VersionedFolders = _
  private var uploads: Uploads = _

  override def beforeEach(): Unit = {
    root = Files.createTempDirectory("uploads-")
    space = FileSpace.open(root)
    datasets = VersionedFolders.datasets(space)
    uploads = new Uploads(datasets)
  }

  override def afterEach(): Unit = Folders.remove(root)

  /** The bytes of one part: its own, whichever part it is. */
  private def part(number: Int, size: Int): Array[Byte] =
    Array.tabulate[Byte](size)(at => ((at * 31 + number * 7) % 251).toByte)

  private def stream(bytes: Array[Byte]): InputStream = new ByteArrayInputStream(bytes)

  private def sha256(bytes: Array[Byte]): String =
    MessageDigest.getInstance("SHA-256").digest(bytes).map("%02x".format(_)).mkString

  /** What the staged file at `path` holds, as version 1 has it. */
  private def published(id: Int, path: String): Array[Byte] = {
    datasets.publish(id, None, 1)
    Files.readAllBytes(datasets.fileOf(id, 1, path))
  }

  private val Upload = "0b8d6a54-2f0c-4d55-9a53-0f3f1c1f6f0a"
  private val Other = "5f0c2b0e-6f0b-4f0e-9d3a-0a8f1c2d3e4f"

  // ---- parts ----

  "An upload" should "be one file its parts are written into, in whatever order they come" in {
    val (first, second, last) = (part(1, 1000), part(2, 1000), part(3, 500))
    uploads.init(7, Upload)

    uploads.writePart(7, Upload, 2000, stream(last), Some(500)) shouldBe UploadedPart(
      500,
      sha256(last)
    )
    uploads.writePart(7, Upload, 0, stream(first), Some(1000)) shouldBe UploadedPart(
      1000,
      sha256(first)
    )
    uploads.writePart(7, Upload, 1000, stream(second), Some(1000)) shouldBe UploadedPart(
      1000,
      sha256(second)
    )
    uploads.finish(7, Upload, "raw/data.bin", 2500)

    datasets.staged(7, None) shouldBe Seq(StagedChange("raw/data.bin", Added, Some(2500L)))
    published(7, "raw/data.bin") shouldBe first ++ second ++ last
    uploads.list(7) shouldBe empty
  }

  it should "take parts that are written at once" in {
    val parts = (1 to 8).map(number => part(number, 70000))
    uploads.init(7, Upload)
    val pool = Executors.newFixedThreadPool(8)

    try {
      val writes = parts.zipWithIndex.map {
        case (bytes, at) =>
          pool.submit(new Callable[UploadedPart] {
            override def call(): UploadedPart =
              uploads.writePart(7, Upload, at * 70000L, stream(bytes), Some(70000L))
          })
      }
      writes.map(_.get()) shouldBe parts.map(bytes => UploadedPart(70000, sha256(bytes)))
    } finally pool.shutdownNow()

    uploads.finish(7, Upload, "data.bin", 8 * 70000L)
    published(7, "data.bin") shouldBe parts.flatten.toArray
  }

  it should "take a part again, over the one it has" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 300)), Some(300))
    uploads.writePart(7, Upload, 300, stream(part(9, 300)), Some(300))

    // The request that brought the second part was cut off, and the browser sends it again.
    uploads.writePart(7, Upload, 300, stream(part(2, 300)), Some(300)) shouldBe UploadedPart(
      300,
      sha256(part(2, 300))
    )

    uploads.finish(7, Upload, "data.bin", 600)
    published(7, "data.bin") shouldBe part(1, 300) ++ part(2, 300)
  }

  it should "refuse a part that ends before the size it was said to have" in {
    uploads.init(7, Upload)

    val refused = intercept[UploadException] {
      uploads.writePart(7, Upload, 0, stream(part(1, 999)), Some(1000))
    }

    refused.getMessage should (include("999") and include("1,000"))
    // The part is sent again, whole.
    uploads.writePart(7, Upload, 0, stream(part(1, 1000)), Some(1000))
    uploads.finish(7, Upload, "data.bin", 1000)
    published(7, "data.bin") shouldBe part(1, 1000)
  }

  it should "refuse a part that goes on after the size it was said to have" in {
    uploads.init(7, Upload)

    val refused = intercept[UploadException] {
      uploads.writePart(7, Upload, 0, stream(part(1, 1001)), Some(1000))
    }

    refused.getMessage should include("1,000")
    // Nothing of it is past the part's end, where the next part goes.
    uploads.size(7, Upload) shouldBe 1000
  }

  it should "write a file whose size nobody said, to the end of what is sent" in {
    val bytes = part(1, 200003)
    uploads.init(7, Upload)

    val written = uploads.writePart(7, Upload, 0, stream(bytes))

    written shouldBe UploadedPart(200003, sha256(bytes))
    uploads.finish(7, Upload, "data.bin", written.size)
    published(7, "data.bin") shouldBe bytes
  }

  it should "be a file of no bytes, when the file has none" in {
    uploads.init(7, Upload)

    uploads.writePart(7, Upload, 0, stream(Array.emptyByteArray), Some(0)) shouldBe
      UploadedPart(0, sha256(Array.emptyByteArray))
    uploads.finish(7, Upload, "empty.txt", 0)

    published(7, "empty.txt") shouldBe empty
  }

  it should "leave the stream it reads open" in {
    var closed = false
    val bytes = new ByteArrayInputStream(part(1, 10)) {
      override def close(): Unit = closed = true
    }
    uploads.init(7, Upload)

    uploads.writePart(7, Upload, 0, bytes, Some(10))

    closed shouldBe false
  }

  it should "refuse an offset or a size below zero" in {
    uploads.init(7, Upload)

    an[IllegalArgumentException] should be thrownBy uploads.writePart(
      7,
      Upload,
      -1,
      stream(part(1, 10))
    )
    an[IllegalArgumentException] should be thrownBy
      uploads.writePart(7, Upload, 0, stream(part(1, 10)), Some(-1))
    uploads.size(7, Upload) shouldBe 0
  }

  // ---- finishing ----

  "Finishing an upload" should "be refused while the file is shorter than it was said to be" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 1000)), Some(1000))
    uploads.writePart(7, Upload, 1000, stream(part(2, 1000)), Some(1000))

    // The last of three parts was not written.
    val refused = intercept[UploadException](uploads.finish(7, Upload, "data.bin", 2500))

    refused.getMessage should (include("2,000") and include("2,500"))
    datasets.staged(7, None) shouldBe empty
    // The upload is as it was: the part comes, and the file is whole.
    uploads.writePart(7, Upload, 2000, stream(part(3, 500)), Some(500))
    uploads.finish(7, Upload, "data.bin", 2500)
    published(7, "data.bin") shouldBe part(1, 1000) ++ part(2, 1000) ++ part(3, 500)
  }

  it should "be refused when the file is longer than it was said to be" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 1000)), Some(1000))

    an[UploadException] should be thrownBy uploads.finish(7, Upload, "data.bin", 999)

    datasets.staged(7, None) shouldBe empty
    uploads.list(7).map(_.upload) shouldBe Seq(Upload)
  }

  it should "leave the upload as it is when its path is refused" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 10)), Some(10))
    datasets.stage(7, "a", Files.write(space.staging.resolve("received"), part(2, 10)))

    an[IllegalArgumentException] should be thrownBy uploads.finish(7, Upload, "../out", 10)
    a[PathConflictException] should be thrownBy uploads.finish(7, Upload, "a/b", 10)

    uploads.list(7).map(_.upload) shouldBe Seq(Upload)
    uploads.finish(7, Upload, "b", 10)
    datasets.staged(7, None).map(_.path) shouldBe Seq("a", "b")
  }

  it should "take the place of the file staged at its path" in {
    datasets.stage(7, "data.bin", Files.write(space.staging.resolve("received"), part(1, 10)))
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(2, 20)), Some(20))

    uploads.finish(7, Upload, "data.bin", 20)

    datasets.staged(7, None) shouldBe Seq(StagedChange("data.bin", Added, Some(20L)))
    published(7, "data.bin") shouldBe part(2, 20)
  }

  it should "stage a file only its owner reads, until it is published for all" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 10)), Some(10))
    def mode(path: Path) =
      PosixFilePermissions.toString(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS))

    mode(root.resolve(s"staging/datasets/7/uploads/$Upload")) shouldBe "rw-------"
    uploads.finish(7, Upload, "data.bin", 10)
    mode(root.resolve("staging/datasets/7/files/data.bin")) shouldBe "rw-------"
    datasets.publish(7, None, 1)
    mode(datasets.fileOf(7, 1, "data.bin")) shouldBe "r--r--r--"
  }

  // ---- going on, and giving up ----

  "An upload that was cut off" should "go on where it stopped, in a service that started again" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 2000, stream(part(3, 500)), Some(500))
    uploads.writePart(7, Upload, 0, stream(part(1, 1000)), Some(1000))

    // The service stopped. The one that starts opens the space, and has the upload's rows.
    val again = new Uploads(VersionedFolders.datasets(FileSpace.open(root)))
    again.list(7).map(_.upload) shouldBe Seq(Upload)
    again.size(7, Upload) shouldBe 2500
    again.writePart(7, Upload, 1000, stream(part(2, 1000)), Some(1000))
    again.finish(7, Upload, "data.bin", 2500)

    published(7, "data.bin") shouldBe part(1, 1000) ++ part(2, 1000) ++ part(3, 500)
  }

  "Aborting an upload" should "remove what it wrote, and say whether there was an upload" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 1000)), Some(1000))

    uploads.abort(7, Upload) shouldBe true
    uploads.abort(7, Upload) shouldBe false
    uploads.abort(8, Other) shouldBe false

    uploads.list(7) shouldBe empty
    Files.exists(root.resolve(s"staging/datasets/7/uploads/$Upload")) shouldBe false
    // A part that comes late makes no file, and neither does a finish.
    a[NoSuchFileException] should be thrownBy uploads.writePart(
      7,
      Upload,
      0,
      stream(part(1, 10)),
      Some(10)
    )
    a[NoSuchFileException] should be thrownBy uploads.finish(7, Upload, "data.bin", 1000)
    a[NoSuchFileException] should be thrownBy uploads.size(7, Upload)
    datasets.staged(7, None) shouldBe empty
  }

  "An upload that was not begun" should "take no part" in {
    a[NoSuchFileException] should be thrownBy uploads.writePart(
      7,
      Upload,
      0,
      stream(part(1, 10)),
      Some(10)
    )

    Files.exists(root.resolve("staging/datasets/7")) shouldBe false
  }

  // ---- which uploads there are ----

  "The uploads of a resource" should "be told by name, with the time each was last written" in {
    val before = Instant.now().minusSeconds(5)
    uploads.init(7, Upload)
    uploads.init(7, Other)
    uploads.writePart(7, Other, 0, stream(part(1, 10)), Some(10))

    val listed = uploads.list(7)

    listed.map(_.upload) shouldBe Seq(Upload, Other).sorted
    all(listed.map(_.written)) should be > before
    uploads.list(8) shouldBe empty
  }

  it should "be its own, and its kind's" in {
    val models = new Uploads(VersionedFolders.models(space))
    uploads.init(7, Upload)
    uploads.init(8, Upload)
    models.init(7, Upload)
    uploads.writePart(8, Upload, 0, stream(part(8, 10)), Some(10))
    models.writePart(7, Upload, 0, stream(part(5, 10)), Some(10))

    uploads.size(7, Upload) shouldBe 0
    uploads.size(8, Upload) shouldBe 10
    models.size(7, Upload) shouldBe 10
    uploads.abort(7, Upload) shouldBe true
    uploads.list(8).map(_.upload) shouldBe Seq(Upload)
    models.list(7).map(_.upload) shouldBe Seq(Upload)
  }

  it should "go with the resource when it is deleted" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 10)), Some(10))

    datasets.delete(7)

    uploads.list(7) shouldBe empty
    a[NoSuchFileException] should be thrownBy uploads.size(7, Upload)
  }

  "An upload's name" should "be taken once" in {
    uploads.init(7, Upload)
    uploads.writePart(7, Upload, 0, stream(part(1, 10)), Some(10))

    a[FileAlreadyExistsException] should be thrownBy uploads.init(7, Upload)

    uploads.size(7, Upload) shouldBe 10
  }

  it should "be the name of one file, which is no way out of the uploads' folder" in {
    for (wrong <- Seq("", ".", "..", "../files/a", "a/b", null)) withClue(s"'$wrong'") {
      an[IllegalArgumentException] should be thrownBy uploads.init(7, wrong)
      an[IllegalArgumentException] should be thrownBy uploads.writePart(
        7,
        wrong,
        0,
        stream(part(1, 1))
      )
      an[IllegalArgumentException] should be thrownBy uploads.finish(7, wrong, "data.bin", 1)
      an[IllegalArgumentException] should be thrownBy uploads.abort(7, wrong)
      an[IllegalArgumentException] should be thrownBy uploads.size(7, wrong)
    }
    Files.exists(root.resolve("staging/datasets/7/files")) shouldBe false
  }
}
