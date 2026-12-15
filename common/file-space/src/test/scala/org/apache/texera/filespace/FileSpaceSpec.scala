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

import java.io.IOException
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.{FileTime, PosixFilePermissions}
import java.nio.file.{
  FileAlreadyExistsException,
  FileSystemException,
  Files,
  LinkOption,
  NoSuchFileException,
  Path
}
import java.time.Instant
import java.time.temporal.ChronoUnit

class FileSpaceSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var root: Path = _

  override def beforeEach(): Unit = root = Files.createTempDirectory("file-space-root-")

  override def afterEach(): Unit = Folders.remove(root)

  private val Layout = Seq("datasets", "models", "environments", "staging", "mounts")

  private def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS))

  private def text(path: Path): String = new String(Files.readAllBytes(path), UTF_8)

  private def refused(open: => Any): String = intercept[FileSpaceException](open).getMessage

  /** A database, as far as the file space asks it: the id of its file space, once it has one. */
  private class Database(var space: Option[String] = None) extends FileSpace.Database {
    var claims = 0
    override def claim(id: String): String = {
      claims += 1
      if (space.isEmpty) space = Some(id)
      space.get
    }
  }

  private val One = "5f0c2b0e-6f0b-4f0e-9d3a-0a8f1c2d3e4f"
  private val Other = "a1b2c3d4-0000-4000-8000-00000000beef"

  // ---- opening ----

  "Opening the file space" should "make its folders in an empty folder" in {
    val space = FileSpace.open(root)

    space.root shouldBe root
    Folders.names(root).sorted shouldBe Layout.sorted
    for (name <- Layout) withClue(name) {
      Files.isDirectory(root.resolve(name), LinkOption.NOFOLLOW_LINKS) shouldBe true
      // Whoever reads the space, as another user too, enters its folders.
      mode(root.resolve(name)) shouldBe "rwxr-xr-x"
    }
    space.datasets shouldBe root.resolve("datasets")
    space.models shouldBe root.resolve("models")
    space.environments shouldBe root.resolve("environments")
    space.staging shouldBe root.resolve("staging")
    space.mounts shouldBe root.resolve("mounts")
  }

  it should "leave what is there as it is" in {
    FileSpace.open(root)
    val build = Files.createDirectories(root.resolve("environments/1/1/cpu-x86_64-0d5296eb4f9a"))
    Files.write(build.resolve("file"), "kept\n".getBytes(UTF_8))

    FileSpace.open(root)

    text(build.resolve("file")) shouldBe "kept\n"
    Folders.names(root).sorted shouldBe Layout.sorted
  }

  it should "make the folders that are missing, beside those that are there" in {
    Files.createDirectory(root.resolve("environments"))

    FileSpace.open(root)

    Folders.names(root).sorted shouldBe Layout.sorted
  }

  it should "refuse a folder that is not there, and make nothing" in {
    val absent = root.resolve("absent")

    refused(FileSpace.open(absent)) shouldBe
      s"The file space's folder $absent is not there. It is the folder the deployment mounts " +
        "for the file space (file-space.root)."
    Files.exists(absent) shouldBe false
  }

  it should "refuse a file in place of the folder" in {
    val file = Files.write(root.resolve("file"), Array[Byte](1))

    refused(FileSpace.open(file)) shouldBe
      s"The file space's folder $file is not there. It is the folder the deployment mounts " +
        "for the file space (file-space.root)."
  }

  it should "refuse a folder that fails the check, and say which check" in {
    val copies = new Posix {
      override def link(name: Path, file: Path): Unit = Files.copy(file, name)
    }

    refused(FileSpace.open(root, copies)) should startWith(
      s"The folder $root cannot hold the file space: a hard link in another folder is the " +
        "same file (the link is another file); "
    )
    Folders.names(root) shouldBe empty
  }

  it should "refuse a folder this user may not write" in {
    assume(System.getProperty("user.name") != "root", "the superuser writes any folder")
    Files.setPosixFilePermissions(root, PosixFilePermissions.fromString("r-xr-xr-x"))

    try refused(FileSpace.open(root)) should startWith(
      s"The folder $root cannot hold the file space: a folder can be made in it ("
    )
    finally Files.setPosixFilePermissions(root, PosixFilePermissions.fromString("rwx------"))
  }

  it should "refuse a file where one of its folders goes" in {
    Files.write(root.resolve("staging"), Array[Byte](1))

    refused(FileSpace.open(root)) shouldBe
      s"${root.resolve("staging")} is not a folder: the file space keeps its folders there " +
        "(datasets, models, environments, staging, mounts)."
  }

  it should "refuse a symbolic link where one of its folders goes" in {
    val elsewhere = Files.createTempDirectory("file-space-elsewhere-")
    try {
      Files.createSymbolicLink(root.resolve("environments"), elsewhere)

      refused(FileSpace.open(root)) should startWith(
        s"${root.resolve("environments")} is not a folder"
      )
      Folders.names(elsewhere) shouldBe empty
    } finally Folders.remove(elsewhere)
  }

  it should "leave nothing of its check behind" in {
    FileSpace.open(root)

    Folders.names(root).filter(_.startsWith(".")) shouldBe empty
  }

  it should "clear what a write that was cut off left in staging, once it is old" in {
    val space = FileSpace.open(root)
    val old = Files.write(space.staging.resolve(".publish-old"), Array[Byte](1))
    Files.setLastModifiedTime(old, FileTime.from(Instant.now().minus(2, ChronoUnit.HOURS)))
    val fresh = Files.write(space.staging.resolve(".publish-fresh"), Array[Byte](1))
    val upload = Files.write(space.staging.resolve("upload-7"), Array[Byte](1))
    Files.setLastModifiedTime(upload, FileTime.from(Instant.now().minus(2, ChronoUnit.HOURS)))

    FileSpace.open(root)

    Files.exists(old) shouldBe false
    // Another service may be writing it now; and what is not a write of this kind is not its.
    Files.exists(fresh) shouldBe true
    Files.exists(upload) shouldBe true
  }

  // ---- a file written whole ----

  "Publishing a file" should "write it under its name, read-only" in {
    val space = FileSpace.open(root)
    val file = space.environments.resolve("build.json")

    space.publish(file, "{}\n".getBytes(UTF_8)) shouldBe true

    text(file) shouldBe "{}\n"
    mode(file) shouldBe "r--r--r--"
  }

  it should "leave nothing in staging" in {
    val space = FileSpace.open(root)

    space.publish(space.environments.resolve("build.json"), "{}\n".getBytes(UTF_8))

    Folders.names(space.staging) shouldBe empty
  }

  it should "keep the file that is there, and say so" in {
    val space = FileSpace.open(root)
    val file = space.environments.resolve("build.json")
    space.publish(file, "first\n".getBytes(UTF_8))

    space.publish(file, "second\n".getBytes(UTF_8)) shouldBe false

    text(file) shouldBe "first\n"
    Folders.names(space.staging) shouldBe empty
  }

  it should "be one file, not a link to what staging held" in {
    val space = FileSpace.open(root)
    val file = space.environments.resolve("build.json")

    space.publish(file, "{}\n".getBytes(UTF_8))

    Files.getAttribute(file, "unix:nlink") shouldBe 1
  }

  it should "refuse a name outside the space" in {
    val space = FileSpace.open(root)
    val outside = Files.createTempDirectory("file-space-outside-")
    try {
      an[IllegalArgumentException] should be thrownBy
        space.publish(outside.resolve("file"), Array[Byte](1))
      an[IllegalArgumentException] should be thrownBy
        space.publish(space.environments.resolve("../../file"), Array[Byte](1))
      Folders.names(outside) shouldBe empty
    } finally Folders.remove(outside)
  }

  it should "fail when the file's folder is not there, and leave nothing in staging" in {
    val space = FileSpace.open(root)

    a[java.nio.file.NoSuchFileException] should be thrownBy
      space.publish(space.environments.resolve("1/1/build.json"), Array[Byte](1))

    Folders.names(space.staging) shouldBe empty
  }

  it should "write what a stream gives, to its end, and leave the stream open" in {
    val space = FileSpace.open(root)
    val file = space.environments.resolve("large.bin")
    // More than is in memory at once, and no whole number of those.
    val bytes = Array.tabulate[Byte](200003)(at => (at % 251).toByte)
    var closed = false
    val stream = new java.io.ByteArrayInputStream(bytes) {
      override def close(): Unit = closed = true
    }

    space.publish(file, stream) shouldBe true

    Files.readAllBytes(file) shouldBe bytes
    mode(file) shouldBe "r--r--r--"
    closed shouldBe false
    Folders.names(space.staging) shouldBe empty
  }

  // ---- one more name for a file ----

  /** A filesystem on which `full` has as many names as a file may have. */
  private def refusing(full: Path, has: Int, reason: String = "Too many links"): Posix =
    new Posix {
      override def link(name: Path, file: Path): Unit =
        if (file == full) throw new FileSystemException(name.toString, file.toString, reason)
        else super.link(name, file)
      override def links(file: Path): Int = if (file == full) has else super.links(file)
    }

  "Linking a file of the space" should "give it one more name, and take no room" in {
    val space = FileSpace.open(root)
    val file = space.datasets.resolve("file.csv")
    space.publish(file, "a,b\n".getBytes(UTF_8))

    space.link(space.mounts.resolve("file.csv"), file) shouldBe true

    text(space.mounts.resolve("file.csv")) shouldBe "a,b\n"
    Files.isSameFile(space.mounts.resolve("file.csv"), file) shouldBe true
    Files.getAttribute(file, "unix:nlink") shouldBe 2
  }

  it should "copy a file that has as many names as its filesystem lets one have" in {
    val space = FileSpace.open(root)
    val file = space.datasets.resolve("file.csv")
    space.publish(file, "a,b\n".getBytes(UTF_8))
    val copy = space.mounts.resolve("file.csv")

    space.link(copy, file, refusing(file, has = 65000)) shouldBe false

    text(copy) shouldBe "a,b\n"
    mode(copy) shouldBe "r--r--r--"
    Files.isSameFile(copy, file) shouldBe false
    Files.getAttribute(file, "unix:nlink") shouldBe 1
    Folders.names(space.staging) shouldBe empty
  }

  it should "copy from the number of names a file space must let a file have" in {
    val space = FileSpace.open(root)
    val file = space.datasets.resolve("file.csv")
    space.publish(file, "a,b\n".getBytes(UTF_8))

    space.link(
      space.mounts.resolve("at"),
      file,
      refusing(file, has = Conformance.LinksNeeded)
    ) shouldBe false
    // One name fewer: the filesystem refused the file for another reason.
    a[FileSystemException] should be thrownBy
      space.link(
        space.mounts.resolve("below"),
        file,
        refusing(file, has = Conformance.LinksNeeded - 1)
      )

    Folders.names(space.mounts) shouldBe Seq("at")
  }

  it should "throw what the filesystem refused a file with few names for, and copy nothing" in {
    val space = FileSpace.open(root)
    val file = space.datasets.resolve("file.csv")
    space.publish(file, "a,b\n".getBytes(UTF_8))

    val refused = intercept[FileSystemException] {
      space.link(
        space.mounts.resolve("file.csv"),
        file,
        refusing(file, has = 1, "Invalid cross-device link")
      )
    }

    refused.getReason shouldBe "Invalid cross-device link"
    Folders.names(space.mounts) shouldBe empty
    Folders.names(space.staging) shouldBe empty
  }

  it should "refuse a name that is taken, for a link and for a copy" in {
    val space = FileSpace.open(root)
    val file = space.datasets.resolve("file.csv")
    space.publish(file, "a,b\n".getBytes(UTF_8))
    val taken = space.mounts.resolve("file.csv")
    space.publish(taken, "theirs\n".getBytes(UTF_8))

    a[FileAlreadyExistsException] should be thrownBy space.link(taken, file)
    a[FileAlreadyExistsException] should be thrownBy space.link(
      taken,
      file,
      refusing(file, has = 65000)
    )

    text(taken) shouldBe "theirs\n"
    Folders.names(space.staging) shouldBe empty
  }

  it should "refuse a file that is not there, a folder that is not, and a name outside the space" in {
    val space = FileSpace.open(root)
    val file = space.datasets.resolve("file.csv")
    space.publish(file, "a,b\n".getBytes(UTF_8))
    val outside = Files.createTempDirectory("file-space-outside-")
    try {
      a[NoSuchFileException] should be thrownBy
        space.link(space.mounts.resolve("file.csv"), space.datasets.resolve("never.csv"))
      a[NoSuchFileException] should be thrownBy space.link(space.mounts.resolve("7/file.csv"), file)
      an[IllegalArgumentException] should be thrownBy space.link(outside.resolve("file.csv"), file)
      an[IllegalArgumentException] should be thrownBy space.link(
        space.mounts.resolve("../../file.csv"),
        file
      )
      Folders.names(outside) shouldBe empty
      Folders.names(space.mounts) shouldBe empty
    } finally Folders.remove(outside)
  }

  // ---- a space and its database ----

  "Making a folder of the space" should "make it with the folders above it, for all to read" in {
    val space = FileSpace.open(root)
    val version = space.environments.resolve("7").resolve("2")

    space.make(version) shouldBe version

    mode(version) shouldBe "rwxr-xr-x"
    mode(version.getParent) shouldBe "rwxr-xr-x"
    Folders.names(space.environments) shouldBe Seq("7")
  }

  it should "leave a folder that is there as it is, and what it holds" in {
    val space = FileSpace.open(root)
    val version = space.make(space.environments.resolve("7").resolve("2"))
    Files.write(version.resolve("kept"), "kept".getBytes(UTF_8))
    Files.setPosixFilePermissions(version, PosixFilePermissions.fromString("r-xr-xr-x"))

    space.make(version)
    space.make(space.environments.resolve("7").resolve("3"))

    text(version.resolve("kept")) shouldBe "kept"
    mode(version) shouldBe "r-xr-xr-x"
    Folders.names(version.getParent).sorted shouldBe Seq("2", "3")
  }

  it should "refuse a folder outside the space, and the space itself" in {
    val space = FileSpace.open(root)

    an[IllegalArgumentException] should be thrownBy space.make(root.getParent.resolve("beside"))
    an[IllegalArgumentException] should be thrownBy
      space.make(space.environments.resolve("..").resolve("..").resolve(".."))
    an[IllegalArgumentException] should be thrownBy space.make(root)
    Files.exists(root.getParent.resolve("beside")) shouldBe false
  }

  it should "refuse a file or a link where a folder goes" in {
    val space = FileSpace.open(root)
    val elsewhere = Files.createTempDirectory("file-space-elsewhere-")
    try {
      Files.write(space.environments.resolve("7"), Array[Byte]())
      Files.createSymbolicLink(space.environments.resolve("8"), elsewhere)

      an[IOException] should be thrownBy space.make(space.environments.resolve("7").resolve("2"))
      // Through a link, the folder would be made outside the space.
      an[IOException] should be thrownBy space.make(space.environments.resolve("8").resolve("2"))
      Folders.names(elsewhere) shouldBe empty
    } finally Folders.remove(elsewhere)
  }

  "A new file space" should "belong to no database" in {
    FileSpace.open(root).database shouldBe None
  }

  it should "be tied to a new database, which names it" in {
    val space = FileSpace.open(root)
    val database = new Database()

    space.tie(database)

    database.space should not be empty
    space.database shouldBe database.space
    java.util.UUID.fromString(database.space.get).toString shouldBe database.space.get
    mode(root.resolve(".texera-file-space")) shouldBe "r--r--r--"
  }

  it should "take the name a database gave it, when a service stopped between the two" in {
    val space = FileSpace.open(root)
    val database = new Database(Some(One))

    space.tie(database)

    space.database shouldBe Some(One)
    database.claims shouldBe 0
  }

  it should "take the name another service's claim was given first" in {
    val space = FileSpace.open(root)
    // Two services start at once: the other's name is the one the database keeps.
    val database = new Database() {
      override def claim(id: String): String = {
        super.claim(Other)
        super.claim(id)
      }
    }

    space.tie(database)

    space.database shouldBe Some(Other)
  }

  "A file space that is tied" should "open again with its database" in {
    val database = new Database()
    FileSpace.open(root).tie(database)
    val id = database.space

    val again = FileSpace.open(root)
    again.tie(database)

    again.database shouldBe id
    database.space shouldBe id
    database.claims shouldBe 1
  }

  it should "refuse a database that was made anew without it" in {
    FileSpace.open(root).tie(new Database(Some(One)))
    val wiped = new Database()

    refused(FileSpace.open(root).tie(wiped)) shouldBe
      s"The file space at $root is another database's: this database has no file space yet " +
        "(it is new, or was wiped), and the folder holds one. A database and its file space " +
        "are wiped together: empty the folder, or bring back its database."
    wiped.space shouldBe None
  }

  it should "refuse another database" in {
    FileSpace.open(root).tie(new Database(Some(One)))

    refused(FileSpace.open(root).tie(new Database(Some(Other)))) shouldBe
      s"The file space at $root is another database's: the folder is marked $One, and this " +
        s"database's file space is $Other. Mount the folder that goes with this database."
  }

  "A folder that holds folders of the space and no mark" should "be refused by a new database" in {
    val space = FileSpace.open(root)
    Files.createDirectories(space.environments.resolve("1/1"))
    val database = new Database()

    refused(space.tie(database)) shouldBe
      s"The folder $root holds folders of a file space and does not say whose (it has no " +
        ".texera-file-space). Give Texera an empty folder, or the folder that goes with this " +
        "database."
    database.space shouldBe None
  }

  it should "be refused by a database that has a file space" in {
    val space = FileSpace.open(root)
    Files.write(space.datasets.resolve("file"), Array[Byte](1))

    refused(space.tie(new Database(Some(One)))) should startWith(
      s"The folder $root holds folders of a file space and does not say whose"
    )
    space.database shouldBe None
  }

  "A mark that is not a file space's" should "be refused" in {
    val space = FileSpace.open(root)
    Files.write(root.resolve(".texera-file-space"), "not an id\n".getBytes(UTF_8))

    refused(space.database) shouldBe
      s"${root.resolve(".texera-file-space")} does not hold the id of a file space."
  }
}
