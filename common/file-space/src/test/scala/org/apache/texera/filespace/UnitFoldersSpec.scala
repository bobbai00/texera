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
import java.nio.file.{FileAlreadyExistsException, Files, LinkOption, Path}

class UnitFoldersSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var root: Path = _
  private var space: FileSpace = _
  private var units: UnitFolders = _

  override def beforeEach(): Unit = {
    root = Files.createTempDirectory("unit-folders-")
    space = FileSpace.open(root)
    units = new UnitFolders(space)
  }

  override def afterEach(): Unit = Folders.remove(root)

  private def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS))

  "A unit's folder" should "be made in the space's mounts, empty, for all to read" in {
    units.make(42) shouldBe root.resolve("mounts/42")

    units.folderOf(42) shouldBe root.resolve("mounts/42")
    Folders.names(root.resolve("mounts/42")) shouldBe empty
    mode(root.resolve("mounts/42")) shouldBe "rwxr-xr-x"
    // As a mount names it, and takes it: a path in the space.
    units.pathOf(42) shouldBe "mounts/42"
    UnitMount(units.pathOf(42), "/var/lib/texera/mounts/42").folder shouldBe "mounts/42"
  }

  it should "be left as it is when it is there, with what the unit was given" in {
    units.make(42)
    Files.createDirectories(root.resolve("mounts/42/datasets/7/1"))
    Files.write(root.resolve("mounts/42/datasets/7/1/a.csv"), "a".getBytes(UTF_8))

    units.make(42) shouldBe root.resolve("mounts/42")

    new String(Files.readAllBytes(root.resolve("mounts/42/datasets/7/1/a.csv")), UTF_8) shouldBe "a"
  }

  it should "be refused when something else made it, and this service may not write it" in {
    // The owner of every file writes it: nothing is refused to the superuser.
    assume(!Posix.superuser)
    val made = Files.createDirectory(root.resolve("mounts/42"))
    Files.setPosixFilePermissions(made, PosixFilePermissions.fromString("r-xr-xr-x"))

    val refused = intercept[FileSpaceException](units.make(42))

    refused.getMessage should (include("computing unit 42") and include("mounts/42"))
  }

  it should "be refused when a file or a link is in its place" in {
    Files.write(root.resolve("mounts/42"), "a file".getBytes(UTF_8))
    val elsewhere = Files.createTempDirectory("unit-folders-elsewhere-")
    try {
      Files.createSymbolicLink(root.resolve("mounts/43"), elsewhere)

      a[FileAlreadyExistsException] should be thrownBy units.make(42)
      a[FileAlreadyExistsException] should be thrownBy units.make(43)

      Folders.names(elsewhere) shouldBe empty
    } finally Folders.remove(elsewhere)
  }

  it should "be a unit's whose id is from 1" in {
    for (wrong <- Seq(0, -1)) withClue(wrong) {
      an[IllegalArgumentException] should be thrownBy units.make(wrong)
      an[IllegalArgumentException] should be thrownBy units.folderOf(wrong)
      an[IllegalArgumentException] should be thrownBy units.pathOf(wrong)
      an[IllegalArgumentException] should be thrownBy units.remove(wrong)
    }
    Folders.names(root.resolve("mounts")) shouldBe empty
  }

  "Removing a unit's folder" should "remove what the unit was given, and leave the versions and the other units" in {
    val datasets = VersionedFolders.datasets(space)
    datasets.stage(7, "a.csv", Files.write(space.staging.resolve("received"), "a".getBytes(UTF_8)))
    datasets.publish(7, None, 1)
    datasets.settle(7, 1)
    units.make(42)
    units.make(43)
    val attacher = new HardLinks(space)
    attacher.attach(42, VersionPlace("datasets", 7, 1), None)
    attacher.attach(43, VersionPlace("datasets", 7, 1), None)

    units.remove(42)

    Files.exists(root.resolve("mounts/42")) shouldBe false
    new String(Files.readAllBytes(root.resolve("datasets/7/1/a.csv")), UTF_8) shouldBe "a"
    Files.isSameFile(
      root.resolve("mounts/43/datasets/7/1/a.csv"),
      root.resolve("datasets/7/1/a.csv")
    ) shouldBe true
    // The version's name of the file, and unit 43's.
    Files.getAttribute(root.resolve("datasets/7/1/a.csv"), "unix:nlink") shouldBe 2
  }

  it should "leave a unit that has no folder as it is" in {
    units.make(42)

    units.remove(43)

    units.all shouldBe Seq(42)
  }

  "The units that have a folder" should "be told in order, whatever else the mounts hold" in {
    units.all shouldBe empty
    Seq(42, 7, 1000).foreach(units.make)
    Files.write(root.resolve("mounts/9"), "a file".getBytes(UTF_8))
    Files.createDirectory(root.resolve("mounts/latest"))
    Files.createDirectory(root.resolve("mounts/007"))

    units.all shouldBe Seq(7, 42, 1000)
  }
}
