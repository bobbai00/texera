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

import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{
  AccessDeniedException,
  FileSystemException,
  Files,
  LinkOption,
  NoSuchFileException,
  Path
}
import java.util.UUID
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}

class HardLinksSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var root: Path = _
  private var space: FileSpace = _
  private var datasets: VersionedFolders = _
  private var models: VersionedFolders = _
  private var units: UnitFolders = _
  private var attacher: HardLinks = _

  private val Dataset = VersionPlace("datasets", 7, 1)
  private val OldModel = VersionPlace("models", 3, 1)
  private val Model = VersionPlace("models", 3, 2)

  override def beforeEach(): Unit = {
    root = Files.createTempDirectory("hard-links-")
    space = FileSpace.open(root)
    datasets = VersionedFolders.datasets(space)
    models = VersionedFolders.models(space)
    units = new UnitFolders(space)
    attacher = new HardLinks(space)
    publish(datasets, 7, None, 1, "a.csv" -> "a", "raw/b.csv" -> "b", "raw/deep/c.csv" -> "c")
    publish(models, 3, None, 1, "weights.bin" -> "w")
    publish(models, 3, Some(1), 2, "config.json" -> "{}")
    units.make(42)
  }

  override def afterEach(): Unit = Folders.remove(root)

  private def publish(
      folders: VersionedFolders,
      id: Int,
      previous: Option[Int],
      version: Int,
      files: (String, String)*
  ): Unit = {
    for ((path, said) <- files) {
      val received = space.staging.resolve(s"received-${UUID.randomUUID()}")
      folders.stage(id, path, Files.write(received, said.getBytes(UTF_8)))
    }
    folders.publish(id, previous, version)
    folders.settle(id, version)
  }

  private def text(path: Path): String = new String(Files.readAllBytes(path), UTF_8)

  private def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS))

  private def names(path: Path): AnyRef = Files.getAttribute(path, "unix:nlink")

  /** A file as unit 42 has it, by its place in the space. */
  private def inUnit(place: String): Path = root.resolve("mounts/42").resolve(place)

  /** Whether unit 42 has the file, as one more name of the version's own. */
  private def linked(place: String): Boolean =
    Files.exists(inUnit(place)) && Files.isSameFile(inUnit(place), root.resolve(place))

  // ---- attaching ----

  "Attaching files of a version" should "give the unit those files, as the space has them, and no others" in {
    attacher.attach(42, Dataset, Some(Seq("raw/b.csv")))

    text(inUnit("datasets/7/1/raw/b.csv")) shouldBe "b"
    linked("datasets/7/1/raw/b.csv") shouldBe true
    Files.exists(inUnit("datasets/7/1/a.csv")) shouldBe false
    Files.exists(inUnit("datasets/7/1/raw/deep")) shouldBe false
    // Whoever reads the unit's folder, as another user too, enters its folders.
    for (folder <- Seq("datasets", "datasets/7", "datasets/7/1", "datasets/7/1/raw"))
      withClue(folder)(mode(inUnit(folder)) shouldBe "rwxr-xr-x")
    mode(inUnit("datasets/7/1/raw/b.csv")) shouldBe "r--r--r--"
    attacher.attached(42) shouldBe Seq(Dataset)
  }

  it should "give more of the version when more is asked, and leave what the unit has" in {
    attacher.attach(42, Dataset, Some(Seq("raw/b.csv")))

    attacher.attach(42, Dataset, Some(Seq("a.csv", "raw/b.csv", "a.csv")))

    linked("datasets/7/1/a.csv") shouldBe true
    linked("datasets/7/1/raw/b.csv") shouldBe true
    names(root.resolve("datasets/7/1/raw/b.csv")) shouldBe 2
    Files.exists(inUnit("datasets/7/1/raw/deep/c.csv")) shouldBe false
  }

  it should "refuse a path that is no path in a version, and give nothing" in {
    for (wrong <- Seq("../1.json", "/etc/passwd", "raw/../../../8/1/x", "")) withClue(s"'$wrong'") {
      an[IllegalArgumentException] should be thrownBy
        attacher.attach(42, Dataset, Some(Seq("a.csv", wrong)))
    }

    attacher.attached(42) shouldBe empty
    Folders.names(root.resolve("mounts/42")) shouldBe empty
  }

  it should "refuse a file the version does not have, and give nothing" in {
    for (missing <- Seq("never.csv", "raw", "raw/deep/c.csv/x")) withClue(s"'$missing'") {
      val refused = intercept[NoSuchFileException] {
        attacher.attach(42, Dataset, Some(Seq("a.csv", missing)))
      }
      refused.getMessage should include(s"'$missing'")
    }

    Folders.names(root.resolve("mounts/42")) shouldBe empty
  }

  "Attaching a version" should "give the unit all of its files" in {
    attacher.attach(42, Dataset, None)

    for (file <- Seq("a.csv", "raw/b.csv", "raw/deep/c.csv")) withClue(file) {
      linked(s"datasets/7/1/$file") shouldBe true
    }
    text(inUnit("datasets/7/1/raw/deep/c.csv")) shouldBe "c"
    Folders.names(inUnit("datasets/7/1")).sorted shouldBe Seq("a.csv", "raw")
  }

  it should "give all of it after some of it" in {
    attacher.attach(42, Dataset, Some(Seq("raw/b.csv")))

    attacher.attach(42, Dataset, None)

    for (file <- Seq("a.csv", "raw/b.csv", "raw/deep/c.csv")) withClue(file) {
      linked(s"datasets/7/1/$file") shouldBe true
      names(root.resolve(s"datasets/7/1/$file")) shouldBe 2
    }
  }

  it should "be done once, however often it is asked" in {
    attacher.attach(42, Dataset, None)
    attacher.attach(42, Dataset, None)
    attacher.attach(42, Dataset, Some(Seq("a.csv")))

    for (file <- Seq("a.csv", "raw/b.csv", "raw/deep/c.csv")) withClue(file) {
      names(root.resolve(s"datasets/7/1/$file")) shouldBe 2
    }
    attacher.attached(42) shouldBe Seq(Dataset)
  }

  it should "give a file that two versions hold to each of them" in {
    attacher.attach(42, OldModel, None)
    attacher.attach(42, Model, None)

    linked("models/3/1/weights.bin") shouldBe true
    linked("models/3/2/weights.bin") shouldBe true
    linked("models/3/2/config.json") shouldBe true
    Files.exists(inUnit("models/3/1/config.json")) shouldBe false
    // The two versions' name each, and the unit's two.
    names(root.resolve("models/3/1/weights.bin")) shouldBe 4
    attacher.attached(42) shouldBe Seq(OldModel, Model)
  }

  it should "give the folder of a version that has no files" in {
    models.remove(3, "weights.bin", Some(2))
    models.remove(3, "config.json", Some(2))
    publish(models, 3, Some(2), 3)

    attacher.attach(42, VersionPlace("models", 3, 3), None)

    Folders.names(inUnit("models/3/3")) shouldBe empty
    attacher.attached(42) shouldBe Seq(VersionPlace("models", 3, 3))
  }

  it should "link in many folders at once" in {
    val files = for (folder <- 1 to 12; file <- 1 to 6) yield s"part-$folder/file-$file.csv"
    publish(datasets, 9, None, 1, files.map(file => file -> file): _*)

    new HardLinks(space, threads = 4).attach(42, VersionPlace("datasets", 9, 1), None)

    for (file <- files) withClue(file) {
      linked(s"datasets/9/1/$file") shouldBe true
      text(inUnit(s"datasets/9/1/$file")) shouldBe file
    }
  }

  it should "refuse a version that was not published, and give nothing" in {
    // A publish that was cut off: the folder is there, and no manifest says it is whole.
    Files.createDirectories(root.resolve("datasets/7/2"))
    Files.write(root.resolve("datasets/7/2/half.csv"), "half".getBytes(UTF_8))

    for (files <- Seq(None, Some(Seq("half.csv")))) withClue(files) {
      val refused = intercept[NoSuchFileException] {
        attacher.attach(42, VersionPlace("datasets", 7, 2), files)
      }
      refused.getMessage should include("datasets/7/2")
    }
    a[NoSuchFileException] should be thrownBy attacher.attach(
      42,
      VersionPlace("datasets", 8, 1),
      None
    )

    Folders.names(root.resolve("mounts/42")) shouldBe empty
  }

  it should "refuse a unit that has no folder, and make none" in {
    val refused = intercept[NoSuchFileException](attacher.attach(43, Dataset, None))

    refused.getMessage should include("unit 43")
    Files.exists(root.resolve("mounts/43")) shouldBe false
  }

  it should "copy a file that its filesystem lets have no more names" in {
    val full = root.resolve("datasets/7/1/a.csv")
    val refusing = new Posix {
      override def link(name: Path, file: Path): Unit =
        if (file == full)
          throw new FileSystemException(name.toString, file.toString, "Too many links")
        else super.link(name, file)
      override def links(file: Path): Int = if (file == full) 65000 else super.links(file)
    }

    new HardLinks(space, posix = refusing).attach(42, Dataset, None)

    text(inUnit("datasets/7/1/a.csv")) shouldBe "a"
    mode(inUnit("datasets/7/1/a.csv")) shouldBe "r--r--r--"
    linked("datasets/7/1/a.csv") shouldBe false
    linked("datasets/7/1/raw/b.csv") shouldBe true
    // Asked again, the copy is the file the unit has.
    attacher.attach(42, Dataset, None)
    linked("datasets/7/1/a.csv") shouldBe false
    text(inUnit("datasets/7/1/a.csv")) shouldBe "a"
  }

  it should "go on where an attach that failed stopped" in {
    val failing = new Posix {
      override def link(name: Path, file: Path): Unit =
        if (file.endsWith("raw/deep/c.csv")) throw new AccessDeniedException(file.toString)
        else super.link(name, file)
    }

    an[AccessDeniedException] should be thrownBy
      new HardLinks(space, threads = 1, posix = failing).attach(42, Dataset, None)
    Files.exists(inUnit("datasets/7/1/raw/deep/c.csv")) shouldBe false

    attacher.attach(42, Dataset, None)

    for (file <- Seq("a.csv", "raw/b.csv", "raw/deep/c.csv")) withClue(file) {
      linked(s"datasets/7/1/$file") shouldBe true
      names(root.resolve(s"datasets/7/1/$file")) shouldBe 2
    }
  }

  // ---- what a unit has ----

  "A unit" should "have what was attached to it, and nothing of another unit's" in {
    units.make(43)
    attacher.attach(42, Dataset, None)
    attacher.attach(43, Model, Some(Seq("config.json")))

    attacher.attached(42) shouldBe Seq(Dataset)
    attacher.attached(43) shouldBe Seq(Model)
    Folders.names(root.resolve("mounts/43")) shouldBe Seq("models")
    Files.exists(root.resolve("mounts/43/datasets")) shouldBe false
  }

  it should "be told what it has by kind, resource and version, whatever else its folder holds" in {
    publish(datasets, 12, None, 1, "x" -> "x")
    attacher.attach(42, Model, None)
    attacher.attach(42, VersionPlace("datasets", 12, 1), None)
    attacher.attach(42, Dataset, None)
    attacher.attach(42, OldModel, None)
    // What no attach made is no version.
    Files.write(inUnit("notes.txt"), "stray".getBytes(UTF_8))
    Files.createDirectories(inUnit("datasets/x/1"))
    Files.createDirectories(inUnit("datasets/7/latest"))
    Files.createDirectories(inUnit("environments/1/1"))
    Files.write(inUnit("datasets/7/2"), "a file".getBytes(UTF_8))

    attacher.attached(42) shouldBe Seq(Dataset, VersionPlace("datasets", 12, 1), OldModel, Model)
  }

  it should "have nothing when it has no folder" in {
    attacher.attached(43) shouldBe empty
  }

  it should "keep reading a file it has open, and the files of a version that was deleted" in {
    attacher.attach(42, Dataset, None)
    val open = Files.newInputStream(inUnit("datasets/7/1/raw/b.csv"))
    try {
      datasets.delete(7)
      // The version is gone from the space: the unit's names of its files are files still.
      text(inUnit("datasets/7/1/a.csv")) shouldBe "a"

      attacher.detach(42, Dataset)

      Files.exists(inUnit("datasets/7/1")) shouldBe false
      new String(open.readAllBytes(), UTF_8) shouldBe "b"
    } finally open.close()
  }

  // ---- detaching ----

  "Detaching a version" should "take its files from the unit, and leave the version as it is" in {
    attacher.attach(42, Dataset, None)

    attacher.detach(42, Dataset)

    // With the folders it leaves empty, up to the unit's own.
    Folders.names(root.resolve("mounts/42")) shouldBe empty
    attacher.attached(42) shouldBe empty
    for ((file, said) <- Seq("a.csv" -> "a", "raw/b.csv" -> "b", "raw/deep/c.csv" -> "c"))
      withClue(file) {
        text(root.resolve(s"datasets/7/1/$file")) shouldBe said
        names(root.resolve(s"datasets/7/1/$file")) shouldBe 1
        mode(root.resolve(s"datasets/7/1/$file")) shouldBe "r--r--r--"
      }
    mode(root.resolve("datasets/7/1/raw")) shouldBe "rwxr-xr-x"
  }

  it should "leave the other versions the unit has" in {
    attacher.attach(42, Dataset, None)
    attacher.attach(42, OldModel, None)
    attacher.attach(42, Model, None)

    attacher.detach(42, Model)

    attacher.attached(42) shouldBe Seq(Dataset, OldModel)
    linked("models/3/1/weights.bin") shouldBe true
    linked("datasets/7/1/a.csv") shouldBe true
    Files.exists(inUnit("models/3/2")) shouldBe false
  }

  it should "leave as they are a unit that does not have the version, and one that has no folder" in {
    attacher.attach(42, Dataset, None)

    attacher.detach(42, Model)
    attacher.detach(43, Dataset)

    attacher.attached(42) shouldBe Seq(Dataset)
    Files.exists(root.resolve("mounts/43")) shouldBe false
  }

  it should "let the version be attached again" in {
    attacher.attach(42, Dataset, None)
    attacher.detach(42, Dataset)

    attacher.attach(42, Dataset, Some(Seq("a.csv")))

    linked("datasets/7/1/a.csv") shouldBe true
    Files.exists(inUnit("datasets/7/1/raw")) shouldBe false
  }

  // ---- the sweep ----

  "A sweep" should "take from the unit what it is not to keep, and say what it took" in {
    attacher.attach(42, Dataset, None)
    attacher.attach(42, OldModel, None)
    attacher.attach(42, Model, None)

    attacher.sweep(42, keep = Set(Dataset, VersionPlace("datasets", 99, 1))) shouldBe Seq(
      OldModel,
      Model
    )

    attacher.attached(42) shouldBe Seq(Dataset)
    Folders.names(root.resolve("mounts/42")) shouldBe Seq("datasets")
    linked("datasets/7/1/a.csv") shouldBe true
  }

  it should "take nothing where all is to be kept, and nothing from a unit that has no folder" in {
    attacher.attach(42, Dataset, None)

    attacher.sweep(42, keep = Set(Dataset)) shouldBe empty
    attacher.sweep(43, keep = Set.empty) shouldBe empty

    attacher.attached(42) shouldBe Seq(Dataset)
  }

  it should "take what a deleted version left with the unit" in {
    attacher.attach(42, Dataset, None)
    datasets.delete(7)

    attacher.sweep(42, keep = Set.empty) shouldBe Seq(Dataset)

    Folders.names(root.resolve("mounts/42")) shouldBe empty
  }

  // ---- attaching one version while another is detached ----

  "Attaching a version while others are detached" should "give the unit what was asked, each time" in {
    // What detaches a version takes with it the folders it leaves empty, its resource's and its
    // kind's: the very folders another attach may be making its version's folder under.
    publish(datasets, 9, None, 1, "x.csv" -> "x")
    val turns = Seq(
      Dataset -> "a.csv",
      VersionPlace("datasets", 9, 1) -> "x.csv",
      // Two versions of one resource share its folder too.
      OldModel -> "weights.bin",
      Model -> "config.json"
    )

    val turning = turns.map {
      case (version, file) =>
        Future {
          for (round <- 1 to 1500) {
            attacher.attach(42, version, Some(Seq(file)))
            withClue(s"$version, round $round: ")(linked(s"$version/$file") shouldBe true)
            attacher.detach(42, version)
          }
        }(ExecutionContext.global)
    }

    turning.foreach(Await.result(_, 5.minutes))
    attacher.attached(42) shouldBe empty
    Folders.names(root.resolve("mounts/42")) shouldBe empty
  }
}
