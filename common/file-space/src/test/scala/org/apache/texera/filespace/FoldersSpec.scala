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
import java.nio.file.{Files, LinkOption, Path}

class FoldersSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var parent: Path = _

  override def beforeEach(): Unit = parent = Files.createTempDirectory("file-space-folders-")

  override def afterEach(): Unit = Folders.remove(parent)

  private def file(path: Path, text: String = "x"): Path = Files.write(path, text.getBytes(UTF_8))

  private def mode(path: Path, mode: String): Unit =
    Files.setPosixFilePermissions(path, PosixFilePermissions.fromString(mode))

  "Listing a folder" should "give its names, files, folders and links alike" in {
    file(parent.resolve("file"))
    Files.createDirectory(parent.resolve("folder"))
    Files.createSymbolicLink(parent.resolve("link"), parent.resolve("nowhere"))

    Folders.names(parent).sorted shouldBe Seq("file", "folder", "link")
  }

  it should "give nothing for a folder with nothing in it" in {
    Folders.names(parent) shouldBe empty
  }

  "Removing a folder" should "remove all that is under it" in {
    val top = Files.createDirectories(parent.resolve("top/deep/deeper")).getParent.getParent
    file(top.resolve("file"))
    file(top.resolve("deep/deeper/file"))

    Folders.remove(top)

    Folders.names(parent) shouldBe empty
  }

  it should "remove folders and files that cannot be written" in {
    val top = Files.createDirectories(parent.resolve("top/deep")).getParent
    mode(file(top.resolve("deep/file")), "r--r--r--")
    mode(top.resolve("deep"), "r-xr-xr-x")
    mode(top, "r-xr-xr-x")

    Folders.remove(top)

    Folders.names(parent) shouldBe empty
  }

  it should "remove a folder its owner may neither list nor enter" in {
    val top = Files.createDirectories(parent.resolve("top/closed")).getParent
    file(top.resolve("closed/file"))
    mode(top.resolve("closed"), "---------")

    Folders.remove(top)

    Folders.names(parent) shouldBe empty
  }

  it should "remove a link, and leave what it leads to" in {
    val kept = Files.createDirectory(parent.resolve("kept"))
    file(kept.resolve("file"), "kept")
    val top = Files.createDirectory(parent.resolve("top"))
    Files.createSymbolicLink(top.resolve("to-folder"), kept)
    Files.createSymbolicLink(top.resolve("to-file"), kept.resolve("file"))
    Files.createSymbolicLink(top.resolve("to-nothing"), parent.resolve("nowhere"))

    Folders.remove(top)

    Folders.names(parent) shouldBe Seq("kept")
    new String(Files.readAllBytes(kept.resolve("file")), UTF_8) shouldBe "kept"
  }

  it should "remove a link given as the folder, and leave the folder it leads to" in {
    val kept = Files.createDirectory(parent.resolve("kept"))
    file(kept.resolve("file"))
    val link = Files.createSymbolicLink(parent.resolve("link"), kept)

    Folders.remove(link)

    Files.exists(link, LinkOption.NOFOLLOW_LINKS) shouldBe false
    Folders.names(kept) shouldBe Seq("file")
  }

  it should "remove a file given as the folder" in {
    val alone = file(parent.resolve("alone"))

    Folders.remove(alone)

    Folders.names(parent) shouldBe empty
  }

  it should "leave a path that is not there as it is" in {
    Folders.remove(parent.resolve("nowhere"))

    Folders.names(parent) shouldBe empty
  }

  // A folder as an unpacked build is: files and folders nobody may write, and links.
  private def unpacked(): Path = {
    val top = Files.createDirectories(parent.resolve("top/deep")).getParent
    mode(file(top.resolve("deep/file"), "kept"), "r--r--r--")
    Files.createSymbolicLink(top.resolve("to-nothing"), parent.resolve("nowhere"))
    Files.createSymbolicLink(top.resolve("to-folder"), top.resolve("deep"))
    mode(top.resolve("deep"), "r-xr-xr-x")
    mode(top, "r-xr-xr-x")
    top
  }

  "Settling a folder" should "leave it as it is" in {
    val top = unpacked()

    Folders.settle(top)

    Folders.names(top).sorted shouldBe Seq("deep", "to-folder", "to-nothing")
    new String(Files.readAllBytes(top.resolve("deep/file")), UTF_8) shouldBe "kept"
    PosixFilePermissions.toString(Files.getPosixFilePermissions(top)) shouldBe "r-xr-xr-x"
  }

  it should "sync each file where the filesystem cannot be asked to write all it holds" in {
    val top = unpacked()

    // No such program on this machine: each file and folder is synced, and no link is followed.
    Folders.settle(top, Seq(parent.resolve("no-sync").toString))

    new String(Files.readAllBytes(top.resolve("deep/file")), UTF_8) shouldBe "kept"
  }

  it should "fail when the filesystem says it could not write what it holds" in {
    val top = unpacked()
    val failing = file(parent.resolve("failing-sync"), "#!/bin/sh\necho disk on fire >&2\nexit 5\n")
    mode(failing, "rwx------")

    val failure = intercept[java.io.IOException](Folders.settle(top, Seq(failing.toString)))

    failure.getMessage should include("disk on fire")
    failure.getMessage should include(top.toString)
  }

  it should "fail for a folder that is not there" in {
    an[java.io.IOException] should be thrownBy Folders.settle(parent.resolve("nowhere"))
    an[java.io.IOException] should be thrownBy
      Folders.settle(parent.resolve("nowhere"), Seq(parent.resolve("no-sync").toString))
  }
}
