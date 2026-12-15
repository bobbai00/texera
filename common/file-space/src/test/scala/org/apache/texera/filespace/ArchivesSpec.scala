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

import java.io.{ByteArrayInputStream, ByteArrayOutputStream, InputStream, InterruptedIOException}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.{BasicFileAttributes, FileTime, PosixFilePermissions}
import java.nio.file.{FileAlreadyExistsException, FileSystemException, Files, LinkOption, Path}
import java.time.Instant
import java.util.concurrent.atomic.{AtomicInteger, AtomicLong}
import java.util.concurrent.{ConcurrentHashMap, ConcurrentLinkedQueue, CountDownLatch, TimeUnit}
import scala.concurrent.duration._
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * What unpacking an archive does, whatever number of threads writes what is read:
  * [[ArchivesSpec]] runs it with one writer and [[ArchivesWithWritersSpec]] with several.
  */
abstract class UnpackingBehaviour(writers: Int)
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach {

  protected var parent: Path = _
  // A folder beside the one unpacked into, which nothing may reach.
  protected var outside: Path = _

  // The second a build's files were made in: before this spec runs, so that a time kept is told
  // from a time set by the unpacking.
  protected val Then: Instant = Instant.ofEpochSecond(1797191328L)

  override def beforeEach(): Unit = {
    parent = Files.createTempDirectory("file-space-archives-")
    outside = Files.createTempDirectory("file-space-outside-")
  }

  override def afterEach(): Unit = Seq(parent, outside).foreach(Folders.remove)

  // ---- archives, as a builder packs them and as nobody should ----

  /** One entry of an archive: what tar calls a member. */
  protected sealed trait Entry
  protected case class Folder(name: String, mode: Int = 0x1ed) extends Entry // 0755
  protected case class File(name: String, text: String, mode: Int = 0x1a4) extends Entry // 0644
  protected case class SymbolicLink(name: String, target: String) extends Entry
  protected case class HardLink(name: String, target: String) extends Entry
  protected case class Special(name: String, kind: Byte) extends Entry

  protected def tar(entries: Entry*): Array[Byte] = tarOf(entries, pax = false)

  /** A tar archive: `pax` writes each name that is not ASCII in a header of its own, whole. */
  protected def tarOf(entries: Seq[Entry], pax: Boolean): Array[Byte] = {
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

  protected def zstd(bytes: Array[Byte]): InputStream = {
    val packed = new ByteArrayOutputStream()
    val out = new ZstdOutputStream(packed)
    out.write(bytes)
    out.close()
    new ByteArrayInputStream(packed.toByteArray)
  }

  protected def archive(entries: Entry*): InputStream = zstd(tar(entries: _*))

  protected def build: Path = parent.resolve("build")

  /** Unpacks what `packed` holds as the folder `build`, with this spec's number of writers. */
  protected def unpackFrom(packed: InputStream): Unpacked = Archives.unpack(packed, build, writers)

  protected def unpack(entries: Entry*): Unpacked = unpackFrom(archive(entries: _*))

  /** Unpacks an archive that must be refused, and says why it was; nothing of it may be left. */
  protected def refused(entries: Entry*): String = {
    val why = intercept[ArchiveException](unpack(entries: _*)).getMessage
    Files.exists(build, LinkOption.NOFOLLOW_LINKS) shouldBe false
    Folders.names(parent) shouldBe empty
    Folders.names(outside) shouldBe empty
    why
  }

  protected def text(path: Path): String = new String(Files.readAllBytes(path), UTF_8)

  protected def mode(path: Path): String =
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

    unpackFrom(archive)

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

    intercept[ArchiveException](unpackFrom(archive)).getMessage should endWith(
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

    intercept[ArchiveException](unpackFrom(cut)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse an archive whose compressed bytes are cut short" in {
    val whole = new ByteArrayOutputStream()
    zstd(tar(Folder("build"), File("build/file", "0123456789" * 10000))).transferTo(whole)
    val cut = new ByteArrayInputStream(whole.toByteArray.take(whole.size / 2))

    intercept[ArchiveException](unpackFrom(cut)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse bytes that are no archive" in {
    val noise = new ByteArrayInputStream(Array.fill[Byte](4096)(7))

    intercept[ArchiveException](unpackFrom(noise)).getMessage should startWith(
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

    unpackFrom(counted)

    taken shouldBe packed.length
  }

  it should "unpack nothing of what follows the archive's end, as tar does not" in {
    val whole = tar(Folder("build"), File("build/file", "x"))
    val more = zstd(whole ++ tar(Folder("build"), File("build/more", "y")))

    unpackFrom(more) shouldBe Unpacked(1, 1)

    Folders.names(build) shouldBe Seq("file")
  }

  it should "refuse compressed bytes with something after their end" in {
    val packed = archive(Folder("build"), File("build/file", "x")).readAllBytes()
    val more = new ByteArrayInputStream(packed ++ "more".getBytes(UTF_8))

    intercept[ArchiveException](unpackFrom(more)).getMessage should startWith(
      "The archive cannot be read"
    )
    Folders.names(parent) shouldBe empty
  }

  it should "refuse an archive that holds nothing" in {
    intercept[ArchiveException](unpackFrom(zstd(tar()))).getMessage shouldBe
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

  it should "fail when the folder's filesystem does not take a file, and leave nothing" in {
    // A name of 300 characters, which tar holds and no filesystem a build is kept on takes.
    val files = (1 to 20).map(n => File(s"build/lib${n % 4}/file$n", "x"))
    val entries =
      Folder("build") +: files :+ File("build/lib1/" + "n" * 300, "x") :+ File("build/after", "x")

    a[FileSystemException] should be thrownBy unpack(entries: _*)

    Folders.names(parent) shouldBe empty
  }
}

/** Unpacking by one thread, which writes each file as it reads it. */
class ArchivesSpec extends UnpackingBehaviour(writers = 1)

/** Unpacking by several threads: all that one thread does, and what only several can get wrong. */
class ArchivesWithWritersSpec extends UnpackingBehaviour(writers = 4) {

  /**
    * Unpacks with what a spec sets: the most bytes of a file handed to a writer whole, the most
    * the writers hold at once, and what is told each file and symbolic link by the thread that
    * made it.
    */
  private def watched(entries: Seq[Entry], whole: Int = 1 << 20, held: Int = 8 << 20)(
      wrote: Path => Unit
  ): Unpacked =
    Archives.unpack(archive(entries: _*), build, writers = 4, whole, held, wrote)

  /** Fails, where it would wait for ever. */
  private def within[T](limit: FiniteDuration)(work: => T): T =
    Await.result(Future(work)(ExecutionContext.global), limit)

  /**
    * What is under `folder`, by name: each entry's kind, and for a file who may read and run
    * it, its time, its bytes, and the names that are the same file.
    */
  private def tree(folder: Path): Map[String, String] = {
    val paths = Using.resource(Files.walk(folder))(_.iterator().asScala.toList)
    def key(path: Path): AnyRef =
      Files
        .readAttributes(path, classOf[BasicFileAttributes], LinkOption.NOFOLLOW_LINKS)
        .fileKey()
    val sameFile =
      paths.filter(Files.isRegularFile(_, LinkOption.NOFOLLOW_LINKS)).groupBy(key)
    paths.map { path =>
      val said =
        if (Files.isSymbolicLink(path)) s"link to ${Files.readSymbolicLink(path)}"
        else if (Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)) s"folder ${mode(path)}"
        else
          s"file ${mode(path)} ${Files.getLastModifiedTime(path)} '${text(path)}' as " +
            sameFile(key(path)).map(folder.relativize(_).toString).sorted.mkString(", ")
      folder.relativize(path).toString -> said
    }.toMap
  }

  // Every kind of entry, in folders enough for several writers: files small and empty, files
  // that run, links of both kinds, in each folder a link to a link of another, folders the
  // archive does not name, and folders only their owner enters.
  private def everyKind: Seq[Entry] =
    Seq(Folder("build"), File("build/pyvenv.cfg", "home = /somewhere\n")) ++
      (1 to 12).flatMap { n =>
        Seq(
          Folder(s"build/lib$n", mode = if (n % 3 == 0) 0x1c0 else 0x1ed), // 0700, 0755
          File(s"build/lib$n/module.py", s"x = $n\n"),
          File(s"build/lib$n/empty", ""),
          File(s"build/lib$n/tool", "#!/bin/sh\n", mode = 0x1ed),
          SymbolicLink(s"build/lib$n/python", s"/var/lib/texera/environments/1/1/cpu/python$n"),
          File(s"build/lib$n/deep/deeper/data", "d" * (n * 7)),
          HardLink(s"build/lib$n/deep/same", s"build/lib$n/module.py")
        )
      } ++ (2 to 12).map(n => HardLink(s"build/lib$n/again", s"build/lib${n - 1}/deep/same")) ++
      Seq(SymbolicLink("build/to-lib", "lib1"))

  "Unpacking an archive with several writers" should
    "make what one writer makes: the names, the bytes, the modes, the times and the links" in {
    val one = Files.createDirectory(parent.resolve("one")).resolve("build")
    val several = Files.createDirectory(parent.resolve("several")).resolve("build")

    val byOne = Archives.unpack(archive(everyKind: _*), one, writers = 1)
    val bySeveral = Archives.unpack(archive(everyKind: _*), several, writers = 4)

    bySeveral shouldBe byOne
    tree(several) shouldBe tree(one)
    tree(several)("lib2/again") should endWith(
      "as lib1/deep/same, lib1/module.py, lib2/again"
    )
    tree(several)("lib3") shouldBe "folder r-x------"
  }

  it should "write the files of one folder by one thread, and of several folders by several" in {
    val by = new ConcurrentHashMap[Path, Thread]()
    val entries = Folder("build") +: (1 to 24).flatMap { n =>
      Seq(
        File(s"build/lib$n/a", "a"),
        File(s"build/lib$n/b", "b"),
        SymbolicLink(s"build/lib$n/c", "a")
      )
    }

    watched(entries)(path => by.put(path, Thread.currentThread()))

    val threadsOf = by.asScala.toSeq.groupMap(_._1.getParent)(_._2)
    threadsOf should have size 24
    threadsOf.values.foreach(threads => threads.toSet should have size 1)
    val threads = by.values.asScala.toSet
    threads.size should (be > 1 and be <= 4)
    threads should not contain Thread.currentThread()
  }

  it should "write a file too large to hold as it reads it, once the folder's writer is done" in {
    val order = new ConcurrentLinkedQueue[String]()
    val by = new ConcurrentHashMap[String, Thread]()
    val large = "L" * 100
    val entries = Seq(
      Folder("build"),
      File("build/lib/first", "1"),
      File("build/lib/second", "2"),
      File("build/lib/large", large),
      File("build/lib/exact", "e" * 16),
      File("build/lib/after", "a")
    )

    val unpacked = watched(entries, whole = 16) { path =>
      val name = path.getFileName.toString
      order.add(name)
      by.put(name, Thread.currentThread())
      // The second waits behind the first, and the large one must wait for both.
      if (name == "first") Thread.sleep(100)
    }

    text(build.resolve("lib/large")) shouldBe large
    mode(build.resolve("lib/large")) shouldBe "r--r--r--"
    Files.getLastModifiedTime(build.resolve("lib/large")) shouldBe FileTime.from(Then)
    unpacked shouldBe Unpacked(files = 5, bytes = 119)
    by.get("large") shouldBe Thread.currentThread()
    // A file of as many bytes as are held whole is handed over.
    Seq("first", "second", "exact", "after").foreach { name =>
      withClue(s"$name: ")(by.get(name) should not be Thread.currentThread())
    }
    order.asScala.toSeq.take(3) shouldBe Seq("first", "second", "large")
  }

  it should "wait for its writers when they hold all they may, and go on" in {
    val entries =
      Folder("build") +: (1 to 300).map(n => File(s"build/lib${n % 7}/file$n", "x" * 16))

    val unpacked = within(60.seconds)(watched(entries, whole = 16, held = 32)(_ => ()))

    unpacked shouldBe Unpacked(files = 300, bytes = 4800)
    Folders.names(build) should have size 7
    text(build.resolve("lib6/file300")) shouldBe "x" * 16
  }

  it should "hold no more of the archive than it may while its writers write" in {
    // Files that do not compress, so that what is read of the archive tells how far it is read.
    val random = new scala.util.Random(7)
    val files = (1 to 96).map(n =>
      File(s"build/lib${n % 8}/file$n", random.alphanumeric.take(65536).mkString)
    )
    val packed = archive(Folder("build") +: files: _*).readAllBytes()
    val taken = new AtomicLong(0)
    val counted = new ByteArrayInputStream(packed) {
      override def read(into: Array[Byte], from: Int, length: Int): Int = {
        val count = super.read(into, from, length)
        if (count > 0) taken.addAndGet(count)
        count
      }
    }
    val takenAtFirst = new AtomicLong(-1)

    // Two files are held at the most, and the writer of the first takes its time.
    Archives.unpack(
      counted,
      build,
      writers = 4,
      whole = 65536,
      held = 2 * 65536,
      _ => {
        if (takenAtFirst.get < 0) {
          Thread.sleep(300)
          takenAtFirst.compareAndSet(-1, taken.get)
        }
      }
    )

    takenAtFirst.get should (be > 0L and be < packed.length / 2L)
    taken.get shouldBe packed.length
    Folders.names(build) should have size 8
  }

  it should "make a link to a file its writer has yet to write, and close a folder after its files" in {
    val entries = Seq(
      Folder("build"),
      Folder("build/closed", mode = 0x16d), // 0555
      File("build/closed/first", "1"),
      File("build/closed/file", "shared\n"),
      Folder("build/other"),
      HardLink("build/other/second", "build/closed/file"),
      HardLink("build/other/third", "build/other/second")
    )

    // The file waits behind the first of its folder while the links to it are read.
    watched(entries)(path => if (path.endsWith("closed/first")) Thread.sleep(100))

    Files.isSameFile(build.resolve("closed/file"), build.resolve("other/second")) shouldBe true
    Files.isSameFile(build.resolve("closed/file"), build.resolve("other/third")) shouldBe true
    Files.getAttribute(build.resolve("closed/file"), "unix:nlink") shouldBe 3
    text(build.resolve("other/third")) shouldBe "shared\n"
    Files.getLastModifiedTime(build.resolve("closed/file")) shouldBe FileTime.from(Then)
    mode(build.resolve("closed")) shouldBe "r-xr-xr-x"
  }

  it should "leave nothing of an archive it refuses while files of it wait to be written" in {
    val wrote = new AtomicInteger()
    val atWork = new AtomicInteger()
    val files = (1 to 50).map(n => File(s"build/lib${n % 5}/file$n", "x"))
    val entries = Folder("build") +: files :+ File("other", "beside\n")

    val why = intercept[ArchiveException](watched(entries) { _ =>
      atWork.incrementAndGet()
      wrote.incrementAndGet()
      try Thread.sleep(20)
      finally atWork.decrementAndGet()
    }).getMessage

    // No writer is still at work when the unpacking has ended: the folder was removed whole.
    atWork.get shouldBe 0
    why shouldBe "The archive holds other, which is not in build."
    Folders.names(parent) shouldBe empty
    // Files waited, and none was written after.
    val written = wrote.get
    written should be < 50
    Thread.sleep(300)
    wrote.get shouldBe written
    Folders.names(parent) shouldBe empty
  }

  it should "stop when its thread is interrupted while it waits, and leave nothing" in {
    val entries =
      Folder("build") +: (1 to 200).map(n => File(s"build/lib${n % 5}/file$n", "x" * 16))
    val writing = new CountDownLatch(1)
    @volatile var failure: Option[Throwable] = None
    @volatile var stillInterrupted = false
    val unpacking = new Thread(() => {
      try watched(entries, whole = 16, held = 32) { _ =>
        writing.countDown()
        Thread.sleep(50)
      } catch { case thrown: Throwable => failure = Some(thrown) }
      stillInterrupted = Thread.currentThread().isInterrupted
    })

    unpacking.start()
    writing.await(30, TimeUnit.SECONDS) shouldBe true
    unpacking.interrupt()
    unpacking.join(30000)

    unpacking.isAlive shouldBe false
    failure.map(_.getClass) shouldBe Some(classOf[InterruptedIOException])
    stillInterrupted shouldBe true
    Folders.names(parent) shouldBe empty
  }

  it should "refuse to unpack with no writer, and make nothing" in {
    an[IllegalArgumentException] should be thrownBy
      Archives.unpack(archive(Folder("build")), build, writers = 0)

    Folders.names(parent) shouldBe empty
  }
}
