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

import org.apache.texera.filespace.StagedChange.{Added, Changed, Removed}
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.{FileTime, PosixFilePermissions}
import java.nio.file.{FileSystemException, Files, LinkOption, NoSuchFileException, Path}
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID

class VersionedFoldersSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var root: Path = _
  private var space: FileSpace = _
  private var datasets: VersionedFolders = _

  override def beforeEach(): Unit = {
    root = Files.createTempDirectory("versioned-folders-")
    space = FileSpace.open(root)
    datasets = VersionedFolders.datasets(space)
  }

  override def afterEach(): Unit = Folders.remove(root)

  private def text(path: Path): String = new String(Files.readAllBytes(path), UTF_8)

  private def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS))

  private def inode(path: Path): AnyRef = Files.getAttribute(path, "unix:ino")

  private def sha256(said: String): String =
    MessageDigest.getInstance("SHA-256").digest(said.getBytes(UTF_8)).map("%02x".format(_)).mkString

  /** A file that was received whole, as an upload leaves one: in staging, not yet at a path. */
  private def received(said: String): Path = {
    val file = space.staging.resolve(s"received-${UUID.randomUUID()}")
    Files.write(file, said.getBytes(UTF_8))
    file
  }

  /** Stages `said` as `path` of the next version of `id`. */
  private def stage(id: Int, path: String, said: String, in: VersionedFolders = null): Unit =
    Option(in).getOrElse(datasets).stage(id, path, received(said))

  /** Publishes what is staged as `version`, as the file service does: the row, then the tidying. */
  private def publish(id: Int, previous: Option[Int], version: Int): VersionManifest = {
    val manifest = datasets.publish(id, previous, version)
    datasets.settle(id, version)
    manifest
  }

  // ---- a version's place ----

  "A version's place" should "be its kind, its resource and its number" in {
    val place = VersionPlace("datasets", 7, 3)

    place.toString shouldBe "datasets/7/3"
    place.in(root) shouldBe root.resolve("datasets/7/3")
    place.file(root, "raw/a b.csv") shouldBe root.resolve("datasets/7/3/raw/a b.csv")
    VersionPlace("models", 1, 1).in(root) shouldBe root.resolve("models/1/1")
    VersionPlace.parse("models/12/4") shouldBe Some(VersionPlace("models", 12, 4))
  }

  it should "be of a dataset or of a model, with numbers from 1" in {
    for (wrong <- Seq(() => VersionPlace("environments", 1, 1), () => VersionPlace("../x", 1, 1)))
      intercept[IllegalArgumentException](wrong()).getMessage should include("datasets")
    intercept[IllegalArgumentException](VersionPlace("datasets", 0, 1))
    intercept[IllegalArgumentException](VersionPlace("datasets", 1, 0))
    for (wrong <- Seq("", "datasets", "datasets/7", "datasets/7/x", "datasets/7/3/4", "tables/7/3"))
      withClue(wrong)(VersionPlace.parse(wrong) shouldBe None)
  }

  it should "name each of its files by a place, and be read back from one" in {
    val place = VersionPlace("datasets", 7, 3)

    place.placeOf("raw/a b.csv") shouldBe "datasets/7/3/raw/a b.csv"
    VersionPlace.fileAt("datasets/7/3/raw/a b.csv") shouldBe Some((place, "raw/a b.csv"))
    VersionPlace.fileAt("models/12/4/weights.pt") shouldBe
      Some((VersionPlace("models", 12, 4), "weights.pt"))
    intercept[IllegalArgumentException](place.placeOf("../a"))
    intercept[IllegalArgumentException](place.placeOf(""))
  }

  it should "read no file from a place that names none" in {
    for (
      wrong <- Seq(
        null,
        "",
        "datasets/7/3",
        "datasets/7/3/",
        "datasets/7/x/a",
        "tables/7/3/a",
        "datasets/0/3/a",
        "datasets/7/3/a/../b",
        "datasets/7/3//a",
        "datasets/7/3/a/",
        "/datasets/7/3/a",
        "datasets//7/3/a"
      )
    )
      withClue(s"'$wrong'")(VersionPlace.fileAt(wrong) shouldBe None)
  }

  it should "refuse a path that is not a path in the version" in {
    val place = VersionPlace("datasets", 7, 3)
    for (
      wrong <- Seq(
        "",
        "/etc/passwd",
        "../3/a",
        "a/../../b",
        "a//b",
        "a/",
        ".",
        "a/./b",
        "a" + 0.toChar + "b"
      )
    )
      withClue(s"'$wrong'") {
        intercept[IllegalArgumentException](place.file(root, wrong))
      }
    intercept[IllegalArgumentException](place.file(root, null))
  }

  // ---- staging ----

  "A staged file" should "be a file the next version adds, where no version has it" in {
    stage(7, "raw/visits.csv", "a,b\n1,2\n")

    datasets.staged(7, None) shouldBe Seq(StagedChange("raw/visits.csv", Added, Some(8L)))
    // What was received is at its path now, and nowhere else.
    Folders.names(space.staging).filter(_.startsWith("received-")) shouldBe empty
  }

  it should "be a change where the latest version has a file at that path" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)

    stage(7, "notes.txt", "second, and longer")
    stage(7, "more.txt", "new")

    datasets.staged(7, Some(1)) shouldBe Seq(
      StagedChange("more.txt", Added, Some(3L)),
      StagedChange("notes.txt", Changed, Some(18L))
    )
  }

  it should "take the place of the one staged at that path before it" in {
    stage(7, "notes.txt", "first")
    stage(7, "notes.txt", "second")

    datasets.staged(7, None) shouldBe Seq(StagedChange("notes.txt", Added, Some(6L)))
    text(
      datasets.publish(7, None, 1).files.map(file => datasets.fileOf(7, 1, file.path)).head
    ) shouldBe "second"
  }

  it should "keep its name whatever characters the name has" in {
    val names = Seq("données/été 2026.csv", "数据/文件.txt", "a b/c'd\"e.txt", "-dash", ".hidden/.also")
    names.foreach(name => stage(7, name, name))

    datasets.staged(7, None).map(_.path) shouldBe names.sorted
    val manifest = publish(7, None, 1)
    manifest.files.map(_.path) shouldBe names.sorted
    for (name <- names) text(datasets.fileOf(7, 1, name)) shouldBe name
  }

  it should "be refused at a path that is not a path in a version" in {
    for (wrong <- Seq("", "/abs", "../up", "a/../b", "a//b")) withClue(s"'$wrong'") {
      val file = received("x")
      intercept[IllegalArgumentException](datasets.stage(7, wrong, file))
      // What was refused is left where it was.
      Files.exists(file) shouldBe true
    }
    datasets.staged(7, None) shouldBe empty
  }

  it should "be refused where a staged file would have to be a folder, or a folder a file" in {
    stage(7, "a", "a file")
    val under = intercept[PathConflictException](datasets.stage(7, "a/b", received("under it")))
    under.getMessage should (include("'a'") and include("'a/b'"))

    stage(7, "c/d", "in a folder")
    val over = intercept[PathConflictException](datasets.stage(7, "c", received("over it")))
    over.getMessage should (include("'c'") and include("folder"))

    datasets.staged(7, None).map(_.path) shouldBe Seq("a", "c/d")
  }

  "Removing a file" should "leave it out of the next version, where the latest version has it" in {
    stage(7, "keep.txt", "kept")
    stage(7, "drop.txt", "dropped")
    publish(7, None, 1)

    datasets.remove(7, "drop.txt", Some(1)) shouldBe true

    datasets.staged(7, Some(1)) shouldBe Seq(StagedChange("drop.txt", Removed, Some(7L)))
    // The version that has it keeps it.
    text(datasets.fileOf(7, 1, "drop.txt")) shouldBe "dropped"
  }

  it should "take a staged file out of staging, where no version has it" in {
    stage(7, "new.txt", "new")

    datasets.remove(7, "new.txt", None) shouldBe true

    datasets.staged(7, None) shouldBe empty
  }

  it should "take out the staged change and the latest version's file at once" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    stage(7, "notes.txt", "second")

    datasets.remove(7, "notes.txt", Some(1)) shouldBe true

    datasets.staged(7, Some(1)) shouldBe Seq(StagedChange("notes.txt", Removed, Some(5L)))
  }

  it should "say that there was nothing to remove" in {
    stage(7, "keep.txt", "kept")
    publish(7, None, 1)

    datasets.remove(7, "never.txt", Some(1)) shouldBe false
    datasets.remove(8, "never.txt", None) shouldBe false

    datasets.staged(7, Some(1)) shouldBe empty
  }

  it should "be lifted by staging a file at that path" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    datasets.remove(7, "notes.txt", Some(1))

    stage(7, "notes.txt", "back")

    datasets.staged(7, Some(1)) shouldBe Seq(StagedChange("notes.txt", Changed, Some(4L)))
  }

  it should "work where the file was in a folder that an earlier version had as a file" in {
    stage(7, "a", "a file")
    publish(7, None, 1)
    datasets.remove(7, "a", Some(1))
    stage(7, "a/b", "now a folder")
    publish(7, Some(1), 2)

    datasets.remove(7, "a/b", Some(2)) shouldBe true
    stage(7, "a", "a file again")

    datasets.staged(7, Some(2)).map(c => c.path -> c.change) shouldBe Seq(
      "a" -> Added,
      "a/b" -> Removed
    )
    publish(7, Some(2), 3).files.map(_.path) shouldBe Seq("a")
  }

  "Unstaging a path" should "give back what the latest version has there" in {
    stage(7, "notes.txt", "first")
    stage(7, "gone.txt", "to go")
    publish(7, None, 1)
    stage(7, "notes.txt", "second")
    stage(7, "new.txt", "new")
    datasets.remove(7, "gone.txt", Some(1))

    datasets.unstage(7, "notes.txt") shouldBe true
    datasets.unstage(7, "gone.txt") shouldBe true
    datasets.unstage(7, "never.txt") shouldBe false

    datasets.staged(7, Some(1)) shouldBe Seq(StagedChange("new.txt", Added, Some(3L)))
  }

  it should "leave no empty folder in staging" in {
    stage(7, "a/b/c.txt", "deep")

    datasets.unstage(7, "a/b/c.txt") shouldBe true

    // A file may be staged where the folders were.
    stage(7, "a", "a file")
    datasets.staged(7, None).map(_.path) shouldBe Seq("a")
  }

  "What is staged" should "be told with the time it was staged" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    val before = Instant.now().minusSeconds(5)
    stage(7, "new.txt", "new")
    datasets.remove(7, "notes.txt", Some(1))

    datasets.stagedAt(7, "new.txt").get should be > before
    datasets.stagedAt(7, "notes.txt").get should be > before
    datasets.stagedAt(7, "never.txt") shouldBe None
  }

  it should "be each resource's own, and each kind's" in {
    val models = VersionedFolders.models(space)
    stage(7, "a.txt", "of dataset 7")
    stage(8, "b.txt", "of dataset 8")
    stage(7, "c.txt", "of model 7", in = models)

    datasets.staged(7, None).map(_.path) shouldBe Seq("a.txt")
    datasets.staged(8, None).map(_.path) shouldBe Seq("b.txt")
    models.staged(7, None).map(_.path) shouldBe Seq("c.txt")

    models.publish(7, None, 1)
    Files.isRegularFile(root.resolve("models/7/1/c.txt")) shouldBe true
    Files.exists(root.resolve("datasets/7/1")) shouldBe false
  }

  it should "be read while it changes: a file taken back meanwhile is no longer staged" in {
    for (path <- Seq("kept.txt", "gone.txt", "folder/gone.txt")) stage(7, path, "first")
    publish(7, None, 1)
    stage(7, "kept.txt", "changed")
    stage(7, "gone.txt", "taken back while the changes are read")
    stage(7, "folder/gone.txt", "and its folder with it")
    // Another request takes two of the files back between the listing and the look at each:
    // at the first look, whichever file it is at.
    val whileRead = new Posix {
      override def sameFile(one: Path, other: Path): Boolean = {
        datasets.unstage(7, "gone.txt")
        datasets.unstage(7, "folder/gone.txt")
        super.sameFile(one, other)
      }
    }

    val read = new VersionedFolders(space, FileSpace.Datasets, whileRead).staged(7, Some(1))

    read shouldBe Seq(StagedChange("kept.txt", Changed, Some(7)))
  }

  it should "be nothing for a resource that was deleted meanwhile" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    datasets.remove(7, "notes.txt", Some(1))
    datasets.delete(7)

    datasets.staged(7, Some(1)) shouldBe empty
  }

  // ---- publishing ----

  "Publishing a version" should "make its folder of the staged files, read-only, with a manifest beside it" in {
    stage(7, "raw/visits.csv", "a,b\n1,2\n")
    stage(7, "README", "hello")

    val manifest = datasets.publish(7, None, 1)

    manifest.files shouldBe Seq(
      VersionFile("README", 5L, sha256("hello")),
      VersionFile("raw/visits.csv", 8L, sha256("a,b\n1,2\n"))
    )
    manifest.size shouldBe 13L
    datasets.folderOf(7, 1) shouldBe root.resolve("datasets/7/1")
    text(root.resolve("datasets/7/1/raw/visits.csv")) shouldBe "a,b\n1,2\n"
    text(root.resolve("datasets/7/1/README")) shouldBe "hello"
    mode(root.resolve("datasets/7/1/README")) shouldBe "r--r--r--"
    mode(root.resolve("datasets/7/1/raw/visits.csv")) shouldBe "r--r--r--"
    // Whoever reads the space, as another user too, enters its folders.
    mode(root.resolve("datasets/7/1")) shouldBe "rwxr-xr-x"
    mode(root.resolve("datasets/7/1/raw")) shouldBe "rwxr-xr-x"

    // Beside the folder, not in it: a unit that is given the version is given its files.
    datasets.manifestOf(7, 1) shouldBe root.resolve("datasets/7/1.json")
    mode(datasets.manifestOf(7, 1)) shouldBe "r--r--r--"
    datasets.manifest(7, 1) shouldBe Some(manifest)
    Folders.names(root.resolve("datasets/7/1")).sorted shouldBe Seq("README", "raw")
  }

  it should "give a version a digest that says what it holds" in {
    stage(7, "b.txt", "b")
    stage(7, "a.txt", "a")
    val one = publish(7, None, 1)
    // The same files, staged in another order, for another dataset.
    stage(8, "a.txt", "a")
    stage(8, "b.txt", "b")
    val same = publish(8, None, 1)
    stage(9, "a.txt", "a")
    stage(9, "b.txt", "B")
    val other = publish(9, None, 1)

    one.digest should fullyMatch regex "[0-9a-f]{64}"
    same.digest shouldBe one.digest
    other.digest should not be one.digest
    // The digest is of the manifest as it is on the disk.
    one.digest shouldBe MessageDigest
      .getInstance("SHA-256")
      .digest(Files.readAllBytes(datasets.manifestOf(7, 1)))
      .map("%02x".format(_))
      .mkString
  }

  it should "keep an unchanged file as one file in both versions" in {
    stage(7, "big.bin", "many bytes")
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    stage(7, "notes.txt", "second")

    val manifest = publish(7, Some(1), 2)

    manifest.files.map(_.path) shouldBe Seq("big.bin", "notes.txt")
    inode(datasets.fileOf(7, 2, "big.bin")) shouldBe inode(datasets.fileOf(7, 1, "big.bin"))
    Files.getAttribute(datasets.fileOf(7, 1, "big.bin"), "unix:nlink") shouldBe 2
    // What it said of the file before, it says again: the file was not read a second time.
    manifest.files.head shouldBe datasets.manifest(7, 1).get.files.head
  }

  it should "leave the bytes and the time of a changed file's old version alone" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    val old = datasets.fileOf(7, 1, "notes.txt")
    // A time in the past: only its owner sets a file's time, whatever the file's mode.
    val past = FileTime.from(Instant.parse("2026-01-02T03:04:05Z"))
    Files.setLastModifiedTime(old, past)

    stage(7, "notes.txt", "second")
    publish(7, Some(1), 2)

    text(old) shouldBe "first"
    Files.getLastModifiedTime(old) shouldBe past
    mode(old) shouldBe "r--r--r--"
    text(datasets.fileOf(7, 2, "notes.txt")) shouldBe "second"
    inode(datasets.fileOf(7, 2, "notes.txt")) should not be inode(old)
    Files.getAttribute(old, "unix:nlink") shouldBe 1
  }

  it should "leave a removed file out of the new version, and in the old one" in {
    stage(7, "keep.txt", "kept")
    stage(7, "dir/drop.txt", "dropped")
    publish(7, None, 1)
    datasets.remove(7, "dir/drop.txt", Some(1))

    val manifest = publish(7, Some(1), 2)

    manifest.files.map(_.path) shouldBe Seq("keep.txt")
    Files.exists(root.resolve("datasets/7/2/dir")) shouldBe false
    text(datasets.fileOf(7, 1, "dir/drop.txt")) shouldBe "dropped"
    datasets.staged(7, Some(2)) shouldBe empty
  }

  it should "leave what is staged as it is until the version is settled, and count none of it as a change" in {
    stage(7, "notes.txt", "first")
    stage(7, "gone.txt", "to go")
    publish(7, None, 1)
    stage(7, "notes.txt", "second")
    datasets.remove(7, "gone.txt", Some(1))

    datasets.publish(7, Some(1), 2)

    // The row was not written: the version before is still the latest, and the changes still wait.
    datasets.staged(7, Some(1)).map(c => c.path -> c.change) shouldBe Seq(
      "gone.txt" -> Removed,
      "notes.txt" -> Changed
    )
    // The row was written, and the service stopped before it tidied: nothing waits.
    datasets.staged(7, Some(2)) shouldBe empty

    datasets.settle(7, 2)
    datasets.staged(7, Some(2)) shouldBe empty
    Files.exists(root.resolve("staging/datasets/7/files/notes.txt")) shouldBe false
  }

  it should "leave alone, when it settles, what was staged after it" in {
    stage(7, "notes.txt", "first")
    stage(7, "other.txt", "other")
    datasets.publish(7, None, 1)
    // Staged between the version's row and its tidying.
    stage(7, "notes.txt", "second")
    datasets.remove(7, "other.txt", Some(1))

    datasets.settle(7, 1)

    datasets.staged(7, Some(1)).map(c => c.path -> c.change) shouldBe Seq(
      "notes.txt" -> Changed,
      "other.txt" -> Removed
    )
  }

  it should "clear what a publish that was cut off left under its number" in {
    stage(7, "notes.txt", "first")
    // No row names version 1, so nothing reads this folder.
    Files.createDirectories(root.resolve("datasets/7/1/left"))
    Files.write(root.resolve("datasets/7/1/left/over.txt"), "half".getBytes(UTF_8))
    Files.write(root.resolve("datasets/7/1.json"), "{".getBytes(UTF_8))

    val manifest = publish(7, None, 1)

    manifest.files.map(_.path) shouldBe Seq("notes.txt")
    Folders.names(root.resolve("datasets/7/1")) shouldBe Seq("notes.txt")
    datasets.manifest(7, 1) shouldBe Some(manifest)
  }

  it should "refuse a file where the version needs a folder, and leave no version" in {
    stage(7, "a", "a file")
    publish(7, None, 1)
    stage(7, "a/b", "needs a folder")

    val refused = intercept[PathConflictException](datasets.publish(7, Some(1), 2))

    refused.getMessage should (include("'a'") and include("'a/b'"))
    datasets.manifest(7, 2) shouldBe None
    Files.exists(datasets.folderOf(7, 2)) shouldBe false
    // What was staged still waits: removing the file, or the one under it, lets the version be made.
    datasets.staged(7, Some(1)).map(_.path) shouldBe Seq("a/b")
    datasets.remove(7, "a", Some(1))
    publish(7, Some(1), 2).files.map(_.path) shouldBe Seq("a/b")
  }

  it should "leave no version when it fails on the way" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    stage(7, "new.txt", "new")
    // The filesystem refuses the link of the file the new version keeps.
    val failing = new Posix {
      override def link(name: Path, file: Path): Unit =
        throw new FileSystemException(name.toString, file.toString, "Input/output error")
    }

    val refused = intercept[FileSystemException](
      new VersionedFolders(space, FileSpace.Datasets, failing).publish(7, Some(1), 2)
    )

    // The file has one name: it was not refused for having too many, so nothing was copied.
    refused.getReason shouldBe "Input/output error"

    datasets.manifest(7, 2) shouldBe None
    Files.exists(datasets.folderOf(7, 2)) shouldBe false
    datasets.staged(7, Some(1)).map(_.path) shouldBe Seq("new.txt")
    publish(7, Some(1), 2).files.map(_.path) shouldBe Seq("new.txt", "notes.txt")
  }

  it should "copy a file that the filesystem lets have no more names" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    stage(7, "new.txt", "new")
    // A file that has as many names as its filesystem lets one have.
    val full = new Posix {
      override def link(name: Path, file: Path): Unit =
        if (file.endsWith("datasets/7/1/notes.txt"))
          throw new FileSystemException(name.toString, file.toString, "Too many links")
        else super.link(name, file)
      override def links(file: Path): Int =
        if (file.endsWith("datasets/7/1/notes.txt")) 65000 else super.links(file)
    }

    val manifest = new VersionedFolders(space, FileSpace.Datasets, full).publish(7, Some(1), 2)

    manifest.files.map(_.path) shouldBe Seq("new.txt", "notes.txt")
    val copied = datasets.fileOf(7, 2, "notes.txt")
    text(copied) shouldBe "first"
    mode(copied) shouldBe "r--r--r--"
    inode(copied) should not be inode(datasets.fileOf(7, 1, "notes.txt"))
    // What the manifest says of the file is what it said before: the bytes are the same.
    manifest.files.last shouldBe datasets.manifest(7, 1).get.files.head
  }

  it should "refuse a version before it that has no manifest" in {
    stage(7, "notes.txt", "first")

    intercept[NoSuchFileException](datasets.publish(7, Some(1), 2))

    Files.exists(datasets.folderOf(7, 2)) shouldBe false
  }

  it should "make a version of no files where everything was removed" in {
    stage(7, "only.txt", "one")
    publish(7, None, 1)
    datasets.remove(7, "only.txt", Some(1))

    val manifest = publish(7, Some(1), 2)

    manifest.files shouldBe empty
    manifest.size shouldBe 0L
    Folders.names(datasets.folderOf(7, 2)) shouldBe empty
    datasets.manifest(7, 2) shouldBe Some(manifest)
  }

  // ---- reading ----

  "A version's manifest" should "be none for a version that was not published" in {
    datasets.manifest(7, 1) shouldBe None
    stage(7, "notes.txt", "first")
    datasets.manifest(7, 1) shouldBe None
  }

  it should "be read back as it was written, and refused when it is not one" in {
    val manifest =
      VersionManifest(Seq(VersionFile("b/ü.txt", 3L, "0" * 64), VersionFile("a", 0L, "f" * 64)))

    // By path, whatever order it was made in.
    manifest.files.map(_.path) shouldBe Seq("a", "b/ü.txt")
    VersionManifest.parse(manifest.bytes) shouldBe manifest
    new String(manifest.bytes, UTF_8) should startWith(
      """{"format":1,"files":[{"path":"a","size":0,"""
    )

    for (
      wrong <- Seq(
        "",
        "{",
        "[]",
        """{"format":2,"files":[]}""",
        """{"format":1}""",
        """{"format":1,"files":[{"path":"../a","size":1,"sha256":"00"}]}"""
      )
    )
      withClue(wrong)(intercept[java.io.IOException](VersionManifest.parse(wrong.getBytes(UTF_8))))
  }

  it should "be read by whoever has the space, by the version's place alone" in {
    val place = VersionPlace("datasets", 7, 1)
    place.manifestIn(root) shouldBe root.resolve("datasets/7/1.json")
    place.manifestIn(root) shouldBe datasets.manifestOf(7, 1)
    VersionPlace("models", 4, 12).manifestIn(root) shouldBe root.resolve("models/4/12.json")

    // Not published: no manifest, whether or not the resource has a folder.
    place.manifest(root) shouldBe None
    stage(7, "raw/visits.csv", "a,b")
    place.manifest(root) shouldBe None

    val manifest = datasets.publish(7, None, 1)
    place.manifest(root) shouldBe Some(manifest)
    place.manifest(root).get.files.map(_.path) shouldBe Seq("raw/visits.csv")
    // The next version is not there, and neither is another resource's.
    VersionPlace("datasets", 7, 2).manifest(root) shouldBe None
    VersionPlace("datasets", 8, 1).manifest(root) shouldBe None
    VersionPlace("models", 7, 1).manifest(root) shouldBe None

    // What is there and is no manifest is refused, not taken for a version with no files.
    val other = VersionPlace("datasets", 9, 1)
    Files.createDirectories(other.in(root))
    Files.write(other.manifestIn(root), "{".getBytes(UTF_8))
    intercept[java.io.IOException](other.manifest(root))
  }

  "A file of a version" should "be refused at a path out of the version" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)

    datasets.fileOf(7, 1, "notes.txt") shouldBe root.resolve("datasets/7/1/notes.txt")
    for (wrong <- Seq("../1.json", "/etc/passwd", "a/../../2/x", ""))
      withClue(s"'$wrong'")(intercept[IllegalArgumentException](datasets.fileOf(7, 1, wrong)))
  }

  // ---- deleting ----

  "Deleting a resource" should "remove its versions and what was staged for it, and no other's" in {
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    stage(7, "new.txt", "new")
    stage(8, "theirs.txt", "of another")
    publish(8, None, 1)

    datasets.delete(7)

    Files.exists(root.resolve("datasets/7")) shouldBe false
    Files.exists(root.resolve("staging/datasets/7")) shouldBe false
    datasets.manifest(7, 1) shouldBe None
    datasets.staged(7, None) shouldBe empty
    text(datasets.fileOf(8, 1, "theirs.txt")) shouldBe "of another"
    // A resource that has nothing is deleted too.
    datasets.delete(99)
  }

  "The resources that have a folder" should "be those with a version or with something staged, of this kind" in {
    datasets.all shouldBe empty

    stage(12, "staged.txt", "only staged")
    stage(7, "notes.txt", "first")
    publish(7, None, 1)
    stage(3, "weights.bin", "of a model", in = VersionedFolders.models(space))

    datasets.all shouldBe Seq(7, 12)
    VersionedFolders.models(space).all shouldBe Seq(3)

    datasets.delete(7)
    datasets.all shouldBe Seq(12)
  }

  it should "leave out what no resource's id names" in {
    Files.createDirectories(root.resolve("datasets/lost+found"))
    Files.write(root.resolve("staging/datasets-notes.txt"), Array.emptyByteArray)
    stage(7, "notes.txt", "first")

    datasets.all shouldBe Seq(7)
  }
}
