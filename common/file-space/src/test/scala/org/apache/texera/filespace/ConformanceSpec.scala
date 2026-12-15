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

import org.apache.texera.filespace.Conformance.Settings
import org.apache.texera.filespace.Result.{Failed, Passed, Skipped}
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayInputStream, IOException, InputStream}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.StandardOpenOption.{APPEND, CREATE}
import java.nio.file.{
  AccessDeniedException,
  AtomicMoveNotSupportedException,
  FileSystemException,
  Files,
  NoSuchFileException,
  Path
}
import java.text.Normalizer
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicInteger
import scala.concurrent.duration._
import scala.jdk.CollectionConverters._

class ConformanceSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var folder: Path = _
  // Holds the symbolic link that stands for the folder's second mount.
  private var elsewhere: Path = _

  override def beforeEach(): Unit = {
    folder = Files.createTempDirectory("file-space-")
    elsewhere = Files.createTempDirectory("file-space-mount-")
  }

  override def afterEach(): Unit = Seq(folder, elsewhere).foreach(Folders.remove)

  /** The folder under a second path, as a second mount gives it. */
  private def mountOf(folder: Path): Path =
    Files.createSymbolicLink(elsewhere.resolve("mount"), folder)

  private def whyFailed(report: Report, check: Check): String =
    report.of(check).result match {
      case Failed(why) => why
      case other       => fail(s"'${check.says}' was $other")
    }

  /** Runs the check on a filesystem that gets one thing wrong, and says why that check failed. */
  private def failureOf(check: Check, posix: Posix, settings: Settings = Settings()): String = {
    val report = Conformance.check(folder, None, settings, posix)
    report.conforms shouldBe !check.required
    whyFailed(report, check)
  }

  // ---- a filesystem that conforms ----

  "The conformance check" should "pass every check it can make on a local folder" in {
    val report = Conformance.check(folder)

    report.failed shouldBe empty
    report.conforms shouldBe true
    report.findings.map(_.check) shouldBe Check.all
    for (check <- Check.all) withClue(check.says) {
      val expected =
        if (Check.ofReadOnlyMount.contains(check)) Skipped("no read-only mount was given")
        else Passed
      report.of(check).result shouldBe expected
    }
    report.links shouldBe Some(Links(Conformance.LinksNeeded, refused = false))
    report.seenAfter shouldBe None
  }

  it should "leave nothing behind in the folder" in {
    Conformance.check(folder)

    Folders.names(folder) shouldBe empty
  }

  it should "check the read-only mount too when it is given one" in {
    val mount = mountOf(folder)

    val report = Conformance.check(folder, Some(mount), posix = new ReadOnlyMount(mount))

    report.failed shouldBe empty
    for (check <- Check.all) withClue(check.says)(report.of(check).result shouldBe Passed)
    report.seenAfter.get should be < 1.second
    Folders.names(folder) shouldBe empty
  }

  // ---- a folder that cannot be checked ----

  it should "fail a folder that is not there, make nothing, and skip the rest" in {
    val missing = folder.resolve("not-there")

    val report = Conformance.check(missing)

    report.conforms shouldBe false
    whyFailed(report, Check.Writable) should include("NoSuchFileException")
    for (check <- Check.all.filterNot(_ == Check.Writable)) withClue(check.says) {
      report.of(check).result shouldBe Skipped("nothing could be made in the folder")
    }
    Files.exists(missing) shouldBe false
  }

  it should "fail a folder that is a file" in {
    val file = Files.write(folder.resolve("a-file"), Array[Byte](1))

    val report = Conformance.check(file)

    report.conforms shouldBe false
    report.of(Check.Writable).result shouldBe a[Failed]
  }

  it should "fail a check that gets no answer, and go on to the next" in {
    val hangs = new Posix {
      override def sync(path: Path): Unit = if (!Files.isDirectory(path)) Thread.sleep(30000)
    }

    val report = Conformance.check(folder, None, Settings(answerWithin = 2.seconds), hangs)

    whyFailed(report, Check.Sync) shouldBe "no answer in 2 seconds"
    report.failed.map(_.check) shouldBe Seq(Check.Sync)
    report.of(Check.Removal).result shouldBe Passed
  }

  // ---- hard links ----

  it should "fail a filesystem that has no hard links" in {
    val report = Conformance.check(
      folder,
      posix = new Posix {
        override def link(name: Path, file: Path): Unit =
          throw new UnsupportedOperationException("link")
      }
    )

    report.conforms shouldBe false
    report.failed.map(_.check) shouldBe Seq(
      Check.HardLink,
      Check.HardLinkOfReadOnly,
      Check.HardLinkOutlives,
      Check.HardLinkTime,
      Check.HardLinkCount,
      Check.Listing
    )
    whyFailed(report, Check.HardLink) shouldBe "UnsupportedOperationException: link"
    report.links shouldBe Some(Links(1, refused = true))
  }

  it should "fail a filesystem whose hard link is a copy" in {
    val copies = new Posix {
      override def link(name: Path, file: Path): Unit = Files.copy(file, name)
    }

    failureOf(Check.HardLink, copies) shouldBe "the link is another file"
  }

  it should "fail a filesystem where a hard link moves the file's time" in {
    val touches = new Posix {
      override def link(name: Path, file: Path): Unit = {
        super.link(name, file)
        setModified(file, Instant.parse("2026-12-14T00:00:00Z"))
      }
    }

    failureOf(Check.HardLinkTime, touches) shouldBe
      "the time moved from 2001-09-09T01:46:41Z to 2026-12-14T00:00:00Z"
  }

  it should "fail a filesystem that will not link a read-only file" in {
    val refuses = new Posix {
      override def link(name: Path, file: Path): Unit =
        if (mode(file).contains("w")) super.link(name, file)
        else throw new AccessDeniedException(file.toString)
    }

    failureOf(Check.HardLinkOfReadOnly, refuses) should startWith("AccessDeniedException")
  }

  it should "fail a filesystem that stops at 177 hard links to a file" in {
    val report = Conformance.check(folder, posix = new LinksUpTo(177))

    report.conforms shouldBe false
    whyFailed(report, Check.HardLinkCount) shouldBe
      "the file had 177 hard links when one more was refused: FileSystemException: Too many links"
    report.links shouldBe Some(Links(177, refused = true))
  }

  it should "find where a filesystem stops when asked for more hard links than are needed" in {
    val report = Conformance.check(folder, None, Settings(links = 1500), new LinksUpTo(1200))

    report.conforms shouldBe true
    report.of(Check.HardLinkCount).result shouldBe Passed
    report.of(Check.HardLinkCount).measured.get should include("1,200 hard links")
    report.links shouldBe Some(Links(1200, refused = true))
  }

  it should "ask for the hard links that are needed even when asked for fewer" in {
    val report = Conformance.check(folder, None, Settings(links = 3), Posix)

    report.links shouldBe Some(Links(Conformance.LinksNeeded, refused = false))
  }

  // ---- symbolic links, modes, programs ----

  it should "fail a filesystem that makes a file of a symbolic link" in {
    val loses = new Posix {
      override def symlink(name: Path, target: String): Unit = write(name, Array.empty[Byte])
    }

    failureOf(Check.SymbolicLink, loses) should startWith("NotLinkException")
  }

  it should "fail a filesystem that changes a symbolic link's target" in {
    val resolves = new Posix {
      override def target(name: Path): String = name.resolveSibling(super.target(name)).toString
    }

    failureOf(Check.SymbolicLink, resolves) should startWith(
      "a symbolic link to file came back as one to /"
    )
  }

  it should "fail a filesystem that ignores a change of mode" in {
    val ignores = new Posix {
      override def setMode(path: Path, mode: String): Unit = ()
    }

    failureOf(Check.Mode, ignores) should startWith("a mode set to rw-r----- came back ")
  }

  it should "fail a filesystem whose read-only file takes its owner's write" in {
    val writes = new Posix {
      override def superuser: Boolean = false
      // A write to a read-only file is taken and dropped, where the real one is refused.
      override def writeAt(file: Path, offset: Long, bytes: Array[Byte]): Unit =
        if (!Files.exists(file) || mode(file).contains("w")) super.writeAt(file, offset, bytes)
    }

    failureOf(Check.Mode, writes) shouldBe "a read-only file took a write from its owner"
  }

  it should "pass that write when the check runs as the superuser, and say so" in {
    val asRoot = new Posix {
      override def superuser: Boolean = true
      // A write to a read-only file is taken and dropped, where the real one is refused.
      override def writeAt(file: Path, offset: Long, bytes: Array[Byte]): Unit =
        if (!Files.exists(file) || mode(file).contains("w")) super.writeAt(file, offset, bytes)
    }

    val finding = Conformance.check(folder, posix = asRoot).of(Check.Mode)

    finding.result shouldBe Passed
    finding.measured.get should include("superuser")
  }

  it should "fail a folder that programs cannot run from" in {
    val noexec = new Posix {
      override def run(program: Path): (Int, String) =
        throw new IOException(s"Cannot run program $program: error=13, Permission denied")
    }

    failureOf(Check.Program, noexec) should include("Permission denied")
  }

  it should "fail a folder whose program says something else" in {
    val other = new Posix {
      override def run(program: Path): (Int, String) = (127, "not found\n")
    }

    failureOf(Check.Program, other) shouldBe "it ended with 127 and said: not found"
  }

  // ---- renames, offsets, fsync ----

  it should "fail a filesystem that cannot rename in one step" in {
    val cannot = new Posix {
      override def rename(from: Path, to: Path): Unit =
        throw new AtomicMoveNotSupportedException(from.toString, to.toString, "not here")
    }

    val report = Conformance.check(folder, posix = cannot)

    report.conforms shouldBe false
    whyFailed(report, Check.RenameIntoPlace) should startWith("AtomicMoveNotSupportedException")
    whyFailed(report, Check.RenameOver) should startWith("AtomicMoveNotSupportedException")
  }

  it should "fail a filesystem where a reader finds a file half written at its new name" in {
    val copies = new Posix {
      override def rename(from: Path, to: Path): Unit = {
        val bytes = Files.readAllBytes(from)
        Files.write(to, bytes.take(bytes.length / 2))
        Thread.sleep(20)
        Files.write(to, bytes)
        Files.delete(from)
      }
    }

    failureOf(Check.RenameIntoPlace, copies, Settings(renames = 5)) should startWith(
      "a reader found a file that is not whole: "
    )
  }

  it should "fail a filesystem where a renamed file does not show at its new name" in {
    val elsewhere = new Posix {
      override def rename(from: Path, to: Path): Unit =
        Files.move(from, to.resolveSibling(s"${to.getFileName}.elsewhere"))
    }

    failureOf(
      Check.RenameIntoPlace,
      elsewhere,
      Settings(renames = 2, seenWithin = 300.millis)
    ) shouldBe
      "a reader found no file 300 milliseconds after one was renamed to the name"
  }

  it should "only report a filesystem where a reader finds no file while one is renamed over another" in {
    // To a new name this is one step, so the check the file space needs passes.
    val inTwoSteps = new Posix {
      override def rename(from: Path, to: Path): Unit = {
        Files.deleteIfExists(to)
        Thread.sleep(20)
        Files.move(from, to)
      }
    }

    failureOf(Check.RenameOver, inTwoSteps, Settings(renames = 5)) shouldBe
      "a reader found no file while another was renamed over it"
  }

  it should "fail a filesystem that writes at the end whatever the offset" in {
    val appends = new Posix {
      override def writeAt(file: Path, offset: Long, bytes: Array[Byte]): Unit =
        this.synchronized(Files.write(file, bytes, CREATE, APPEND))
    }

    failureOf(Check.Offset, appends) should startWith("after the last part alone the file is ")
  }

  it should "fail a filesystem that cannot write past 4 GiB" in {
    val small = new Posix {
      override def writeAt(file: Path, offset: Long, bytes: Array[Byte]): Unit =
        if (offset > Int.MaxValue)
          throw new FileSystemException(file.toString, null, "File too large")
        else super.writeAt(file, offset, bytes)
    }

    failureOf(Check.LargeOffset, small) shouldBe "FileSystemException: File too large"
  }

  it should "fail a filesystem that refuses fsync of a file" in {
    val refuses = new Posix {
      override def sync(path: Path): Unit = throw new IOException("Invalid argument")
    }

    failureOf(Check.Sync, refuses) shouldBe "IOException: Invalid argument"
  }

  it should "only report a filesystem that refuses fsync of a folder" in {
    val refuses = new Posix {
      override def sync(path: Path): Unit =
        if (Files.isDirectory(path)) throw new IOException("Invalid argument") else super.sync(path)
    }

    failureOf(Check.SyncFolder, refuses) shouldBe "IOException: Invalid argument"
  }

  // ---- names and listings ----

  it should "fail a filesystem that folds the case of names" in {
    val folds = new Posix {
      override def write(file: Path, bytes: Array[Byte]): Unit =
        super.write(file.resolveSibling(file.getFileName.toString.toLowerCase), bytes)
    }

    failureOf(Check.Names, folds) should include("Readme did not come back")
  }

  it should "fail a filesystem that normalizes Unicode names" in {
    val normalizes = new Posix {
      override def write(file: Path, bytes: Array[Byte]): Unit = {
        val name = Normalizer.normalize(file.getFileName.toString, Normalizer.Form.NFC)
        super.write(file.resolveSibling(name), bytes)
      }
    }

    // The name that is lost is the one written with a combining accent, shown by its code points.
    failureOf(Check.Names, normalizes) should include("cafe\\u0301 did not come back")
  }

  it should "fail a filesystem that refuses a name of 255 bytes" in {
    val short = new Posix {
      override def write(file: Path, bytes: Array[Byte]): Unit =
        if (file.getFileName.toString.getBytes(UTF_8).length > 143)
          throw new FileSystemException(file.getFileName.toString, null, "File name too long")
        else super.write(file, bytes)
    }

    failureOf(Check.Names, short) shouldBe "FileSystemException: File name too long"
  }

  it should "only report a filesystem that refuses a name with a new line" in {
    val refuses = new Posix {
      override def write(file: Path, bytes: Array[Byte]): Unit =
        if (file.getFileName.toString.contains("\n"))
          throw new FileSystemException("new line", null, "Invalid argument")
        else super.write(file, bytes)
    }

    failureOf(Check.ControlCharacterNames, refuses) shouldBe "FileSystemException: Invalid argument"
  }

  it should "fail a filesystem whose listing misses an entry" in {
    val misses = new Posix {
      override def names(folder: Path): Seq[String] =
        super.names(folder).filterNot(_ == "entry-000007")
    }

    failureOf(Check.Listing, misses) shouldBe
      "a folder of 1,000 entries listed 999: entry-000007 is missing"
  }

  it should "fail a filesystem whose listing gives an entry twice" in {
    val repeats = new Posix {
      override def names(folder: Path): Seq[String] = {
        val listed = super.names(folder)
        listed ++ listed.filter(_ == "entry-000007")
      }
    }

    failureOf(Check.Listing, repeats, Settings(entries = 20)) shouldBe
      "a folder of 20 entries listed 21: entry-000007 is there twice"
  }

  it should "only report a filesystem where an open file ends with its name" in {
    val ends = new Posix {
      override def open(file: Path): InputStream =
        new ByteArrayInputStream(Files.readAllBytes(file).take(1024))
    }

    failureOf(Check.OpenAfterRemoval, ends) shouldBe
      "the bytes read after the removal are not the file's"
  }

  // ---- the read-only mount ----

  it should "fail a read-only mount that takes a write" in {
    val report = Conformance.check(folder, Some(mountOf(folder)))

    report.conforms shouldBe false
    report.of(Check.ReadOnlySame).result shouldBe Passed
    whyFailed(report, Check.ReadOnlyRefuses) shouldBe
      "the mount took making a file, making a folder, making a hard link, making a symbolic " +
        "link, writing in a file, changing a mode, changing a time, renaming a file, removing a folder"
    report.of(Check.ReadOnlyProgram).result shouldBe Passed
  }

  it should "fail a read-only mount that takes one kind of write" in {
    val mount = mountOf(folder)
    val takesTimes = new ReadOnlyMount(mount) {
      override def setModified(path: Path, time: Instant): Unit =
        Files.setLastModifiedTime(path, java.nio.file.attribute.FileTime.from(time))
    }

    val report = Conformance.check(folder, Some(mount), posix = takesTimes)

    whyFailed(report, Check.ReadOnlyRefuses) shouldBe "the mount took changing a time"
  }

  it should "fail a read-only mount that shows another folder, and skip what leans on it" in {
    val report = Conformance.check(folder, Some(elsewhere), Settings(seenWithin = 200.millis))

    report.conforms shouldBe false
    whyFailed(report, Check.ReadOnlySame) shouldBe
      "a file made in the folder did not show in the mount in 200 milliseconds"
    for (check <- Seq(Check.ReadOnlyRefuses, Check.ReadOnlyProgram, Check.ReadOnlySees)) {
      report.of(check).result shouldBe Skipped("the read-only mount did not show the folder")
    }
    report.of(Check.Removal).result shouldBe Passed
  }

  it should "fail a read-only mount that programs cannot run from" in {
    val mount = mountOf(folder)
    val noexec = new ReadOnlyMount(mount) {
      override def run(program: Path): (Int, String) =
        if (program.startsWith(mount)) throw new IOException("error=13, Permission denied")
        else super.run(program)
    }

    val report = Conformance.check(folder, Some(mount), posix = noexec)

    report.of(Check.Program).result shouldBe Passed
    whyFailed(report, Check.ReadOnlyProgram) should include("Permission denied")
  }

  it should "say how late the read-only mount showed a new name" in {
    val mount = mountOf(folder)
    val late = new LateMount(mount, folder, 150.millis)

    val report = Conformance.check(folder, Some(mount), Settings(rounds = 2), late)

    report.failed shouldBe empty
    report.seenAfter.get should (be >= 150.millis and be < 2.seconds)
    report.of(Check.ReadOnlySees).measured.get should startWith("a new name showed after ")
  }

  it should "fail a read-only mount that shows a new name too late" in {
    val mount = mountOf(folder)
    val late = new LateMount(mount, folder, 2.seconds)

    val report =
      Conformance.check(folder, Some(mount), Settings(rounds = 1, seenWithin = 300.millis), late)

    report.failed.map(_.check) shouldBe Seq(Check.ReadOnlySees)
    whyFailed(report, Check.ReadOnlySees) shouldBe
      "a new name did not show in the mount in 300 milliseconds"
  }

  // ---- the short check a service makes when it starts ----

  "The check at a service's start" should "make the checks that are quick, and leave out the rest" in {
    val report = Conformance.check(folder, settings = Conformance.AtStart)

    report.conforms shouldBe true
    report.findings.map(_.check) shouldBe Check.all
    for (check <- Check.all) withClue(check.says) {
      val expected =
        if (Conformance.AtStart.only.get.contains(check)) Passed
        else Skipped("left out of this check")
      report.of(check).result shouldBe expected
    }
    report.links shouldBe None
  }

  it should "hold what a service leans on each time it writes" in {
    Conformance.AtStart.only.get shouldBe Set(
      Check.Writable,
      Check.HardLink,
      Check.HardLinkOfReadOnly,
      Check.HardLinkOutlives,
      Check.HardLinkTime,
      Check.SymbolicLink,
      Check.Mode,
      Check.RenameIntoPlace,
      Check.Sync,
      Check.Names,
      Check.Removal
    )
  }

  it should "leave nothing behind in the folder" in {
    Conformance.check(folder, settings = Conformance.AtStart)

    Folders.names(folder) shouldBe empty
  }

  it should "fail a filesystem where a hard link moves the file's time" in {
    val touches = new Posix {
      override def link(name: Path, file: Path): Unit = {
        super.link(name, file)
        setModified(file, Instant.parse("2026-12-14T00:00:00Z"))
      }
    }

    failureOf(Check.HardLinkTime, touches, Conformance.AtStart) shouldBe
      "the time moved from 2001-09-09T01:46:41Z to 2026-12-14T00:00:00Z"
  }

  it should "not fail for a check it leaves out" in {
    val report = Conformance.check(folder, None, Conformance.AtStart, new LinksUpTo(177))

    report.conforms shouldBe true
    report.of(Check.HardLinkCount).result shouldBe Skipped("left out of this check")
  }

  it should "always make the first check and the last, which make and remove its folder" in {
    val problem = intercept[IllegalArgumentException] {
      Settings(only = Some(Set(Check.HardLink)))
    }

    problem.getMessage should include("The first check and the last are part of every check.")
  }

  it should "skip the rest when nothing can be made in the folder" in {
    val report = Conformance.check(folder.resolve("absent"), settings = Conformance.AtStart)

    report.conforms shouldBe false
    report.failed.map(_.check) shouldBe Seq(Check.Writable)
    report.of(Check.HardLink).result shouldBe Skipped("nothing could be made in the folder")
  }

  // ---- filesystems that get one thing wrong ----

  /** A filesystem that gives one file `most` hard links and refuses the next, as EXT4 and EFS do. */
  private class LinksUpTo(most: Int) extends Posix {
    private val made = new AtomicInteger(1)
    override def link(name: Path, file: Path): Unit =
      // Only the file whose hard links are counted: the others have two.
      if (file.getParent.getFileName.toString != "count-from") super.link(name, file)
      else if (made.get() >= most) throw new FileSystemException("file", null, "Too many links")
      else {
        super.link(name, file)
        made.incrementAndGet()
      }
  }

  /** The folder under `mount`, a symbolic link to it, with every change refused there. */
  private class ReadOnlyMount(mount: Path) extends Posix {
    private def refuse(path: Path): Unit =
      if (path.startsWith(mount))
        throw new FileSystemException(path.toString, null, "Read-only file system")

    override def makeFolder(folder: Path): Unit = { refuse(folder); super.makeFolder(folder) }
    override def write(file: Path, bytes: Array[Byte]): Unit = {
      refuse(file); super.write(file, bytes)
    }
    override def writeAt(file: Path, offset: Long, bytes: Array[Byte]): Unit = {
      refuse(file); super.writeAt(file, offset, bytes)
    }
    override def remove(path: Path): Unit = { refuse(path); super.remove(path) }
    override def link(name: Path, file: Path): Unit = { refuse(name); super.link(name, file) }
    override def symlink(name: Path, target: String): Unit = {
      refuse(name); super.symlink(name, target)
    }
    override def setMode(path: Path, mode: String): Unit = {
      refuse(path); super.setMode(path, mode)
    }
    override def setModified(path: Path, time: Instant): Unit = {
      refuse(path); super.setModified(path, time)
    }
    override def rename(from: Path, to: Path): Unit = { refuse(from); super.rename(from, to) }
  }

  /**
    * A read-only mount that shows a new hard link, and loses a removed one, `lag` late: until
    * then a name reads through the mount as it was before the change.
    */
  private class LateMount(mount: Path, folder: Path, lag: FiniteDuration)
      extends ReadOnlyMount(mount) {
    private val changed = new ConcurrentHashMap[Path, java.lang.Long]()

    private def fresh(inFolder: Path): Boolean =
      Option(changed.get(inFolder)).exists(at => System.nanoTime() - at < lag.toNanos)
    private def inFolder(throughMount: Path): Path =
      folder.resolve(mount.relativize(throughMount))

    override def link(name: Path, file: Path): Unit = {
      super.link(name, file)
      changed.put(name, System.nanoTime())
    }
    override def remove(path: Path): Unit = {
      super.remove(path)
      changed.put(path, System.nanoTime())
    }
    override def exists(path: Path): Boolean =
      if (path.startsWith(mount) && fresh(inFolder(path))) !super.exists(path)
      else super.exists(path)
    override def read(file: Path): Array[Byte] =
      if (file.startsWith(mount) && fresh(inFolder(file)) && super.exists(file))
        throw new NoSuchFileException(file.toString)
      else super.read(file)
    override def names(listed: Path): Seq[String] =
      if (!listed.startsWith(mount)) super.names(listed)
      else {
        val real = inFolder(listed)
        val late = changed.keySet.asScala.filter(path => path.getParent == real && fresh(path))
        val (made, removed) = late.partition(Files.exists(_))
        super.names(listed).filterNot(made.map(_.getFileName.toString).contains) ++
          removed.map(_.getFileName.toString)
      }
  }
}
