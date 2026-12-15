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

import com.github.luben.zstd.ZstdOutputStream
import org.apache.commons.compress.archivers.tar.{
  TarArchiveEntry,
  TarArchiveOutputStream,
  TarConstants
}
import org.apache.texera.filespace.Archives.{ArchiveException, Unpacked}
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayInputStream, ByteArrayOutputStream, InputStream}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.{FileTime, PosixFilePermissions}
import java.nio.file.{FileAlreadyExistsException, Files, LinkOption, Path}
import java.time.Instant

class ArchivesSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var parent: Path = _
  // A folder beside the one unpacked into, which nothing may reach.
  private var outside: Path = _

  // The second a build's files were made in: before this spec runs, so that a time kept is told
  // from a time set by the unpacking.
  private val Then = Instant.ofEpochSecond(1797191328L)

  override def beforeEach(): Unit = {
    parent = Files.createTempDirectory("file-space-archives-")
    outside = Files.createTempDirectory("file-space-outside-")
  }

  override def afterEach(): Unit = Seq(parent, outside).foreach(Folders.remove)

  // ---- archives, as a builder packs them and as nobody should ----

  /** One entry of an archive: what tar calls a member. */
  private sealed trait Entry
  private case class Folder(name: String, mode: Int = 0x1ed) extends Entry // 0755
  private case class File(name: String, text: String, mode: Int = 0x1a4) extends Entry // 0644
  private case class SymbolicLink(name: String, target: String) extends Entry
  private case class HardLink(name: String, target: String) extends Entry
  private case class Special(name: String, kind: Byte) extends Entry

  private def tar(entries: Entry*): Array[Byte] = tarOf(entries, pax = false)

  /** A tar archive: `pax` writes each name that is not ASCII in a header of its own, whole. */
  private def tarOf(entries: Seq[Entry], pax: Boolean): Array[Byte] = {
    val bytes = new ByteArrayOutputStream()
    val out = new TarArchiveOutputStream(bytes, UTF_8.name)
    out.setLongFileMode(TarArchiveOutputStream.LONGFILE_POSIX)
    out.setAddPaxHeadersForNonAsciiNames(pax)
    entries.foreach { entry =>
      val member = entry match {
        case Folder(name, mode) =>
          val member = new TarArchiveEntry(name.stripSuffix("/") + "/")
          member.setMode(mode)
          member
        case File(name, text, mode) =>
          // A name that starts at the root is kept as it is, as a tar made to harm has it.
          val member = new TarArchiveEntry(name, name.startsWith("/"))
          member.setMode(mode)
          member.setSize(text.getBytes(UTF_8).length.toLong)
          member
        case SymbolicLink(name, target) =>
          val member = new TarArchiveEntry(name, TarConstants.LF_SYMLINK)
          member.setLinkName(target)
          member
        case HardLink(name, target) =>
          val member = new TarArchiveEntry(name, TarConstants.LF_LINK)
          member.setLinkName(target)
          member
        case Special(name, kind) => new TarArchiveEntry(name, kind)
      }
      member.setModTime(Then.toEpochMilli)
      out.putArchiveEntry(member)
      entry match {
        case File(_, text, _) => out.write(text.getBytes(UTF_8))
        case _                => ()
      }
      out.closeArchiveEntry()
    }
    out.close()
    bytes.toByteArray
  }

  private def zstd(bytes: Array[Byte]): InputStream = {
    val packed = new ByteArrayOutputStream()
    val out = new ZstdOutputStream(packed)
    out.write(bytes)
    out.close()
    new ByteArrayInputStream(packed.toByteArray)
  }

  private def archive(entries: Entry*): InputStream = zstd(tar(entries: _*))

  private def build: Path = parent.resolve("build")

  private def unpack(entries: Entry*): Unpacked = Archives.unpack(archive(entries: _*), build)

  /** Unpacks an archive that must be refused, and says why it was; nothing of it may be left. */
  private def refused(entries: Entry*): String = {
    val why = intercept[ArchiveException](unpack(entries: _*)).getMessage
    Files.exists(build, LinkOption.NOFOLLOW_LINKS) shouldBe false
    Folders.names(parent) shouldBe empty
    Folders.names(outside) shouldBe empty
    why
  }

  private def text(path: Path): String = new String(Files.readAllBytes(path), UTF_8)

  private def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path, LinkOption.NOFOLLOW_LINKS))

  // ---- what it unpacks ----

  "Unpacking an archive" should "make its one folder, with its files and folders" in {
    val unpacked = unpack(
      Folder("build"),
      Folder("build/venv"),
      File("build/venv/pyvenv.cfg", "home = /somewhere\n"),
      Folder("build/venv/lib"),
      File("build/venv/lib/module.py", "print('here')\n"),
      File("build/empty", "")
    )

    text(build.resolve("venv/pyvenv.cfg")) shouldBe "home = /somewhere\n"
    text(build.resolve("venv/lib/module.py")) shouldBe "print('here')\n"
    text(build.resolve("empty")) shouldBe ""
    unpacked shouldBe Unpacked(files = 3, bytes = 32)
  }

  it should "keep each file's time, which Python checks its compiled modules against" in {
    unpack(Folder("build"), File("build/module.py", "x = 1\n"))

    Files.getLastModifiedTime(build.resolve("module.py")) shouldBe FileTime.from(Then)
  }

  it should "keep which files run, and leave nothing that can be written" in {
    unpack(
      Folder("build"),
      Folder("build/bin"),
      File("build/bin/tool", "#!/bin/sh\n", mode = 0x1ed), // 0755
      File("build/notes", "notes\n", mode = 0x1b6), // 0666
      File("build/private", "private\n", mode = 0x180) // 0600
    )

    mode(build.resolve("bin/tool")) shouldBe "r-xr-xr-x"
    mode(build.resolve("notes")) shouldBe "r--r--r--"
    mode(build.resolve("private")) shouldBe "r--------"
    mode(build.resolve("bin")) shouldBe "r-xr-xr-x"
    mode(build) shouldBe "r-xr-xr-x"
  }

  it should "drop the bits that would run a file as its owner" in {
    unpack(Folder("build"), File("build/tool", "#!/bin/sh\n", mode = 0x9ed)) // 04755

    mode(build.resolve("tool")) shouldBe "r-xr-xr-x"
    Files.getAttribute(build.resolve("tool"), "unix:mode").asInstanceOf[Int] & 0xe00 shouldBe 0
  }

  it should "keep a symbolic link as it is, wherever it leads" in {
    // A build's python is a link to the one Default's build holds, by its whole path.
    unpack(
      Folder("build"),
      File("build/file", "bytes\n"),
      SymbolicLink("build/to-file", "file"),
      SymbolicLink("build/python", "/var/lib/texera/environments/1/1/cpu-x86_64-0d52/python")
    )

    Files.readSymbolicLink(build.resolve("to-file")).toString shouldBe "file"
    text(build.resolve("to-file")) shouldBe "bytes\n"
    Files.readSymbolicLink(build.resolve("python")).toString shouldBe
      "/var/lib/texera/environments/1/1/cpu-x86_64-0d52/python"
  }

  it should "make a hard link of the archive one file under two names" in {
    unpack(
      Folder("build"),
      File("build/first", "shared\n"),
      Folder("build/other"),
      HardLink("build/other/second", "build/first")
    )

    Files.isSameFile(build.resolve("first"), build.resolve("other/second")) shouldBe true
    Files.getAttribute(build.resolve("first"), "unix:nlink") shouldBe 2
  }

  it should "make the folders of a file whose folder the archive does not name" in {
    unpack(File("build/deep/deeper/file", "found\n"))

    text(build.resolve("deep/deeper/file")) shouldBe "found\n"
    mode(build.resolve("deep/deeper")) shouldBe "r-xr-xr-x"
  }

  it should "take names as tar writes them: with ./ in front, long, and not ASCII" in {
    val long = "d" * 120 + "/" + "f" * 120
    val named = "caf\u00e9 \u6578 data"
    unpack(Folder("./build"), File(s"./build/$long", "long\n"), File(s"build/$named", "named\n"))

    text(build.resolve(long)) shouldBe "long\n"
    text(build.resolve(named)) shouldBe "named\n"
  }

  it should "take a name written whole in a header of its own, as other tars write them" in {
    val named = "caf" + 233.toChar + " data"
    val archive = zstd(tarOf(Seq(Folder("build"), File(s"build/$named", "named\n")), pax = true))

    Archives.unpack(archive, build)

    text(build.resolve(named)) shouldBe "named\n"
  }

  it should "take a folder the archive names after a file in it, or names twice" in {
    unpack(
      File("build/lib/module.py", "x = 1\n"),
      Folder("build/lib", mode = 0x1c0), // 0700
      Folder("build"),
      Folder("build")
    )

    text(build.resolve("lib/module.py")) shouldBe "x = 1\n"
    mode(build.resolve("lib")) shouldBe "r-x------"
  }

  it should "unpack an archive that holds a folder with nothing in it" in {
    unpack(Folder("build")) shouldBe Unpacked(files = 0, bytes = 0)

    Folders.names(build) shouldBe empty
  }

  // ---- what it refuses ----

  it should "refuse an archive that holds something beside its folder" in {
    refused(Folder("build"), File("other", "beside\n")) shouldBe
      "The archive holds other, which is not in build."
  }

  it should "refuse an archive whose folder has another name" in {
    refused(Folder("another"), File("another/file", "x\n")) shouldBe
      "The archive holds another, which is not in build."
  }

  it should "refuse a name that climbs out of the folder" in {
    refused(Folder("build"), File("build/../escaped", "out\n")) shouldBe
      "The archive holds build/../escaped, which is not a name in build."
    refused(Folder("build"), File("build/sub/../../../escaped", "out\n")) should include(
      "which is not a name in build"
    )
  }

  it should "refuse a name that starts at the root" in {
    val target = outside.resolve("planted")

    refused(Folder("build"), File(target.toString, "out\n")) should include(
      "which is not a name in build"
    )
    // A long name is kept in a header of its own, where the library drops the / it starts with.
    val long = outside.resolve("d" * 120).resolve("planted")
    refused(Folder("build"), File(long.toString, "out\n")) should include("which is not ")
  }

  it should "refuse a file written through a symbolic link" in {
    // The link alone is harmless; the file after it would land outside the build.
    refused(
      Folder("build"),
      SymbolicLink("build/out", outside.toString),
      File("build/out/planted", "out\n")
    ) shouldBe "The archive holds build/out/planted, which is under the link build/out."
  }

  it should "refuse a folder made through a symbolic link" in {
    refused(
      Folder("build"),
      SymbolicLink("build/out", outside.toString),
      Folder("build/out/planted")
    ) shouldBe "The archive holds build/out/planted, which is under the link build/out."
  }

  it should "refuse a symbolic link put where a folder of the archive is" in {
    refused(
      Folder("build"),
      Folder("build/lib"),
      File("build/lib/module.py", "x = 1\n"),
      SymbolicLink("build/lib", outside.toString)
    ) shouldBe "The archive holds build/lib twice."
  }

  it should "refuse a file put under a file of the archive" in {
    refused(Folder("build"), File("build/file", "x\n"), File("build/file/under", "y\n")) shouldBe
      "The archive holds build/file/under, which is under the file build/file."
  }

  it should "refuse an archive whose one name is a file, not a folder" in {
    refused(File("build", "a file\n")) shouldBe "The archive holds build, which is not a folder."
    refused(SymbolicLink("build", outside.toString)) shouldBe
      "The archive holds build, which is not a folder."
  }

  it should "refuse a name that holds the character 0" in {
    // Only a header of its own can hold such a name: the usual one ends at that character.
    val name = "build/caf" + 233.toChar + 0.toChar + "x"
    val archive = zstd(tarOf(Seq(Folder("build"), File(name, "x\n")), pax = true))

    intercept[ArchiveException](Archives.unpack(archive, build)).getMessage should endWith(
      ", which is not a name in build."
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse a name the archive holds twice" in {
    refused(Folder("build"), File("build/file", "one\n"), File("build/file", "two\n")) shouldBe
      "The archive holds build/file twice."
  }

  it should "refuse a hard link to a file that is not in the archive before it" in {
    Files.write(outside.resolve("secret"), "secret\n".getBytes(UTF_8))

    val why = intercept[ArchiveException](
      unpack(Folder("build"), HardLink("build/stolen", outside.resolve("secret").toString))
    ).getMessage

    why should include("which links to a file that is not in the archive before it")
    Files.exists(build, LinkOption.NOFOLLOW_LINKS) shouldBe false
    Files.getAttribute(outside.resolve("secret"), "unix:nlink") shouldBe 1
  }

  it should "refuse a hard link to a symbolic link of the archive" in {
    refused(
      Folder("build"),
      SymbolicLink("build/out", "/etc/hostname"),
      HardLink("build/copy", "build/out")
    ) should include("which links to a file that is not in the archive before it")
  }

  it should "refuse a device, and a pipe" in {
    refused(Folder("build"), Special("build/disk", TarConstants.LF_BLK)) shouldBe
      "The archive holds build/disk, which is neither a file, a folder nor a link."
    refused(Folder("build"), Special("build/pipe", TarConstants.LF_FIFO)) shouldBe
      "The archive holds build/pipe, which is neither a file, a folder nor a link."
  }

  it should "refuse an archive that is cut short, and leave nothing of it" in {
    val whole = tar(Folder("build"), File("build/file", "x" * 100000))
    val cut = zstd(whole.take(whole.length / 2))

    intercept[ArchiveException](Archives.unpack(cut, build)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse an archive whose compressed bytes are cut short" in {
    val whole = new ByteArrayOutputStream()
    zstd(tar(Folder("build"), File("build/file", "0123456789" * 10000))).transferTo(whole)
    val cut = new ByteArrayInputStream(whole.toByteArray.take(whole.size / 2))

    intercept[ArchiveException](Archives.unpack(cut, build)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse bytes that are no archive" in {
    val noise = new ByteArrayInputStream(Array.fill[Byte](4096)(7))

    intercept[ArchiveException](Archives.unpack(noise, build)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "read the archive to its last byte, so that whoever gave it can check all of it" in {
    // tar ends an archive with blocks of zeros, which nothing in it names: they are read too.
    val packed = archive(Folder("build"), File("build/file", "x")).readAllBytes()
    var taken = 0L
    val counted = new ByteArrayInputStream(packed) {
      override def read(into: Array[Byte], from: Int, length: Int): Int = {
        val count = super.read(into, from, length)
        if (count > 0) taken += count
        count
      }
    }

    Archives.unpack(counted, build)

    taken shouldBe packed.length
  }

  it should "unpack nothing of what follows the archive's end, as tar does not" in {
    val whole = tar(Folder("build"), File("build/file", "x"))
    val more = zstd(whole ++ tar(Folder("build"), File("build/more", "y")))

    Archives.unpack(more, build) shouldBe Unpacked(1, 1)

    Folders.names(build) shouldBe Seq("file")
  }

  it should "refuse compressed bytes with something after their end" in {
    val packed = archive(Folder("build"), File("build/file", "x")).readAllBytes()
    val more = new ByteArrayInputStream(packed ++ "more".getBytes(UTF_8))

    intercept[ArchiveException](Archives.unpack(more, build)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse an archive that holds nothing" in {
    intercept[ArchiveException](Archives.unpack(zstd(tar()), build)).getMessage shouldBe
      "The archive holds nothing."
    Folders.names(parent) shouldBe empty
  }

  it should "leave a folder that is there already as it is" in {
    Files.createDirectory(build)
    Files.write(build.resolve("kept"), "kept\n".getBytes(UTF_8))

    a[FileAlreadyExistsException] should be thrownBy unpack(Folder("build"), File("build/x", "x"))

    text(build.resolve("kept")) shouldBe "kept\n"
    Folders.names(build) shouldBe Seq("kept")
  }
}
