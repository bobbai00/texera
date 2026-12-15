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

import org.apache.texera.filespace.Result.{Failed, Passed, Skipped}

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{FileSystemException, InvalidPathException, NoSuchFileException, Path}
import java.time.Instant
import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}
import java.util.concurrent.{
  Callable,
  ExecutionException,
  Executors,
  ThreadFactory,
  ThreadLocalRandom,
  TimeUnit,
  TimeoutException
}
import java.util.{Locale, UUID}
import scala.annotation.tailrec
import scala.collection.mutable
import scala.concurrent.duration._
import scala.util.control.NonFatal
import scala.util.{Failure, Success, Try}

/**
  * Checks that a folder can hold the file space, by doing in it what the file space does: see
  * [[Check]] for each need. "A filesystem is supported" means this check passes on it.
  *
  * Everything the check makes is in one folder of its own inside the folder, removed at the end.
  */
object Conformance {

  /**
    * How many hard links the file space needs one file to take. A file has one in each version
    * that keeps it and one more in each unit a version of it is attached to; where a filesystem
    * refuses the next one the file is copied, so the limit costs space, not correctness, but a
    * limit below this would make copies the rule.
    */
  final val LinksNeeded = 1000

  /**
    * @param links        how many hard links one file is asked to take. More than
    *                     [[LinksNeeded]] finds where the filesystem stops.
    * @param entries      how many files the listed folder holds
    * @param renames      how many times a file is renamed while a reader looks for it
    * @param rounds       how many times each wait on the read-only mount is measured
    * @param seenWithin   how late the read-only mount may show a change
    * @param answerWithin how long one check may take: a filesystem that hangs fails it
    * @param only         the checks to make, the others being left out: None makes them all
    */
  final case class Settings(
      links: Int = LinksNeeded,
      entries: Int = 1000,
      renames: Int = 200,
      rounds: Int = 3,
      seenWithin: FiniteDuration = 90.seconds,
      answerWithin: FiniteDuration = 5.minutes,
      only: Option[Set[Check]] = None
  ) {
    // Every check works in a folder the first one makes and the last one removes.
    require(
      only.forall(checks => checks.contains(Check.Writable) && checks.contains(Check.Removal)),
      "The first check and the last are part of every check."
    )
  }

  /**
    * The check a service that writes the file space makes each time it starts: what it leans
    * on each time it writes, and what answers in a moment. It finds a folder the service may
    * not write, a filesystem that is not the one that passed the whole check, and a JVM whose
    * locale cannot name a file. The whole check is made once for a storage, when a deployment
    * takes it (the `file-space` program).
    */
  val AtStart: Settings = Settings(
    renames = 20,
    answerWithin = 30.seconds,
    only = Some(
      Set(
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
    )
  )

  /** Why a check a caller left out was skipped. */
  private val LeftOut = "left out of this check"

  /**
    * @param folder   the folder to check, which is there and takes writes
    * @param readOnly the same folder as a unit sees it: mounted a second time, read-only
    */
  def check(
      folder: Path,
      readOnly: Option[Path] = None,
      settings: Settings = Settings(),
      posix: Posix = Posix
  ): Report = new Conformance(folder, readOnly, settings, posix).report()

  /** A count as a report writes it: 1,000. */
  private[filespace] def count(number: Long): String =
    String.format(Locale.ROOT, "%,d", Long.box(number))

  /** A time as a report writes it: 12 ms, 1.5 s. */
  private[filespace] def time(taken: FiniteDuration): String =
    if (taken < 1.millisecond) "under 1 ms"
    else if (taken < 1.second) s"${taken.toMillis} ms"
    else String.format(Locale.ROOT, "%.1f s", Double.box(taken.toMillis / 1000.0))

  /** A name as a report writes it: what is not plain ASCII by its code, and no more than 40. */
  private[filespace] def shown(name: String): String = {
    val plain = name.flatMap { char =>
      if (char >= ' ' && char <= '~') char.toString else f"\\u${char.toInt}%04x"
    }
    if (plain.length <= 40) plain
    else s"${plain.take(40)}... (${name.getBytes(UTF_8).length} bytes)"
  }

  /** What a check found wrong: the reason of its finding. */
  private final class ConformanceException(why: String) extends RuntimeException(why)

  /** A file's time that no clock gives now, on an odd second so that a coarse one shows. */
  private val Then = Instant.ofEpochSecond(1000000001L)

  private val ReadOnly = "r--r--r--"
  private val Executable = "rwxr-xr-x"

  private val Says = "file-space"
  private val Program = s"#!/bin/sh\necho $Says\n".getBytes(UTF_8)

  /**
    * Names people give files and filesystems have lost: one as long as a name may be, in ASCII
    * and in three-byte characters; one written with an accent and again with the letter and a
    * combining accent; one outside the basic plane; two that differ in case; and those with
    * characters that a filesystem made for another system refuses.
    */
  private val Names = Seq(
    "a" * 255,
    "\u6578" * 85,
    "caf\u00e9",
    "cafe\u0301",
    "data-\uD83D\uDCCA",
    "Readme",
    "readme",
    " space first",
    "space last ",
    "dot last.",
    "back\\slash",
    "quote\"and'",
    "100% #1 & (2) [3] {4} +,;=@~!$^`",
    "star*?<>|:"
  )

  private val ControlCharacterNames = Seq("tab\there", "new\nline")

  /** One part of the file written at offsets: its end falls inside a block of 4 MiB. */
  private val PartBytes = 1536 * 1024
  private val Parts = 8
}

final class Conformance private (
    folder: Path,
    readOnly: Option[Path],
    settings: Conformance.Settings,
    posix: Posix
) {
  import Check._
  import Conformance.{
    ConformanceException,
    Executable,
    LeftOut,
    LinksNeeded,
    PartBytes,
    Parts,
    Program => ProgramText,
    ReadOnly,
    Says,
    Then,
    count,
    shown,
    time
  }

  /** The check's own folder, by its name and by its path. */
  private val own = s".conformance-${UUID.randomUUID()}"
  private val work = folder.resolve(own)

  private val findings = mutable.Map[Check, Finding]()
  @volatile private var links: Option[Links] = None
  @volatile private var seenAfter: Option[FiniteDuration] = None

  private val threads = Executors.newCachedThreadPool(new ThreadFactory {
    override def newThread(task: Runnable): Thread = {
      val thread = new Thread(task, "file-space-conformance")
      thread.setDaemon(true)
      thread
    }
  })

  def report(): Report =
    try {
      if (check(Writable) { posix.makeFolder(work); None }) {
        hardLinks()
        symbolicLinks()
        modes()
        programs()
        renames()
        offsets()
        syncs()
        names()
        listing()
        openFiles()
        readOnly match {
          case Some(mount) => readOnlyMount(mount)
          case None =>
            ofReadOnlyMount.foreach { check =>
              skip(check, if (leftOut(check)) LeftOut else "no read-only mount was given")
            }
        }
        check(Removal) {
          removeAll(work)
          must(!posix.exists(work), "its folder is still there")
          None
        }
      } else all.filterNot(_ == Writable).foreach(skip(_, "nothing could be made in the folder"))
      Report(all.map(findings), links, seenAfter)
    } finally threads.shutdownNow()

  // ---- one check ----

  /**
    * Makes one check and keeps its finding: passed when `body` returns, with what it measured,
    * and failed when it throws. The body runs on a thread of its own, so that a filesystem that
    * never answers fails the check and the next one is made.
    */
  private def check(check: Check)(body: => Option[String]): Boolean =
    if (leftOut(check)) {
      skip(check, LeftOut)
      false
    } else {
      val task = threads.submit(new Callable[Option[String]] {
        override def call(): Option[String] = body
      })
      val finding =
        try Finding(check, Passed, task.get(settings.answerWithin.toMillis, TimeUnit.MILLISECONDS))
        catch {
          case _: TimeoutException =>
            task.cancel(true)
            Finding(check, Failed(s"no answer in ${settings.answerWithin}"))
          case failed: ExecutionException if NonFatal(failed.getCause) =>
            Finding(check, Failed(reasonOf(failed.getCause)))
        }
      findings(check) = finding
      finding.result == Passed
    }

  /** Whether the caller asked for some checks, and not this one. */
  private def leftOut(check: Check): Boolean = settings.only.exists(!_.contains(check))

  private def skip(check: Check, why: String): Unit = findings(check) = Finding(check, Skipped(why))

  private def fail(why: String): Nothing = throw new ConformanceException(why)

  private def must(holds: Boolean, otherwise: => String): Unit = if (!holds) fail(otherwise)

  private def reasonOf(thrown: Throwable): String =
    thrown match {
      case found: ConformanceException => found.getMessage
      case name: InvalidPathException  =>
        // Java names files in the encoding of its locale, and a container often has none.
        val encoding = System.getProperty("sun.jnu.encoding")
        s"this JVM cannot write the name (it names files in $encoding): ${name.getMessage}"
      // The system's own words, such as "Too many links", without the check's paths before them.
      case refused: FileSystemException if refused.getReason != null =>
        s"${refused.getClass.getSimpleName}: ${refused.getReason}"
      case other => s"${other.getClass.getSimpleName}: ${other.getMessage}"
    }

  /**
    * Starts `work` on another thread, beside the check that asks for it. The function it
    * returns waits for the work and gives what it made, or throws what it threw.
    */
  private def aside[A](work: => A): () => A = {
    val task = threads.submit(new Callable[A] { override def call(): A = work })
    () =>
      try task.get()
      catch { case failed: ExecutionException => throw failed.getCause }
  }

  private def made(folder: Path): Path = {
    posix.makeFolder(folder)
    folder
  }

  private def random(length: Int): Array[Byte] = {
    val bytes = new Array[Byte](length)
    ThreadLocalRandom.current().nextBytes(bytes)
    bytes
  }

  private def removeAll(path: Path): Unit = {
    if (posix.isFolder(path)) posix.names(path).foreach(name => removeAll(path.resolve(name)))
    posix.remove(path)
  }

  // ---- hard links ----

  private def hardLinks(): Unit = {
    val bytes = random(64 * 1024)

    /** A file in one folder, and the folder its hard links go to. */
    def fileAndFolder(of: String): (Path, Path) = {
      val file = made(work.resolve(s"$of-from")).resolve("file")
      posix.write(file, bytes)
      (file, made(work.resolve(s"$of-to")))
    }

    check(HardLink) {
      val (file, to) = fileAndFolder("link")
      val link = to.resolve("link")
      posix.link(link, file)
      must(posix.sameFile(file, link), "the link is another file")
      must(posix.links(file) == 2, s"the file counts ${posix.links(file)} hard links, not 2")
      must(posix.read(link).sameElements(bytes), "the link reads other bytes")
      None
    }

    check(HardLinkOfReadOnly) {
      val (file, to) = fileAndFolder("read-only")
      val link = to.resolve("link")
      posix.setMode(file, ReadOnly)
      posix.link(link, file)
      must(posix.sameFile(file, link), "the link is another file")
      must(posix.mode(link) == ReadOnly, s"the link came out ${posix.mode(link)}")
      None
    }

    check(HardLinkOutlives) {
      val (file, to) = fileAndFolder("outlives")
      val link = to.resolve("link")
      posix.link(link, file)
      posix.remove(file)
      must(posix.read(link).sameElements(bytes), "the link reads other bytes without the file")
      must(posix.links(link) == 1, s"the link counts ${posix.links(link)} hard links, not 1")
      None
    }

    check(HardLinkTime) {
      val (file, to) = fileAndFolder("time")
      val link = to.resolve("link")
      posix.setModified(file, Then)
      posix.link(link, file)
      val moved = Seq(posix.modified(file), posix.modified(link)).find(_ != Then)
      must(moved.isEmpty, s"the time moved from $Then to ${moved.get}")
      None
    }

    check(HardLinkCount) {
      val (file, to) = fileAndFolder("count")
      val asked = settings.links.max(LinksNeeded)
      val started = System.nanoTime()

      /** How many hard links the file has in the end, and why it took no more. */
      @tailrec def more(has: Int): (Int, Option[String]) =
        if (has == asked) (has, None)
        else
          Try(posix.link(to.resolve(s"link-$has"), file)) match {
            case Success(_)       => more(has + 1)
            case Failure(refused) => (has, Some(reasonOf(refused)))
          }
      val (has, refused) = more(1)
      val took = (System.nanoTime() - started).nanos
      links = Some(Links(has, refused.isDefined))

      val hardLinks = s"${count(has)} hard links"
      must(
        has >= LinksNeeded,
        s"the file had $hardLinks when one more was refused: ${refused.getOrElse("")}"
      )
      must(posix.links(file) == has, s"the file counts ${posix.links(file)} hard links, not $has")
      Some(s"$hardLinks in ${time(took)}" + refused.map(why => s", then $why").getOrElse(""))
    }
  }

  // ---- symbolic links, modes, programs ----

  private def symbolicLinks(): Unit =
    check(SymbolicLink) {
      val in = made(work.resolve("symbolic"))
      val bytes = random(1024)
      posix.write(in.resolve("file"), bytes)
      posix.write(made(in.resolve("folder")).resolve("inner"), bytes)

      def link(name: String, target: String): Path = {
        val link = in.resolve(name)
        posix.symlink(link, target)
        val kept = posix.target(link)
        must(kept == target, s"a symbolic link to $target came back as one to $kept")
        link
      }

      val toFile = link("to-file", "file")
      must(posix.read(toFile).sameElements(bytes), "a symbolic link to a file reads other bytes")
      val toFolder = link("to-folder", "folder")
      must(
        posix.read(toFolder.resolve("inner")).sameElements(bytes),
        "a symbolic link to a folder does not lead into it"
      )
      // A build's links name the build by its whole path, and it is not at that path while it
      // is being made.
      val toNowhere = link("to-nowhere", "/var/lib/texera/environments/none/bin/python")
      must(posix.exists(toNowhere), "a symbolic link to a path that is not there is not there")

      posix.remove(toFolder)
      must(
        posix.read(in.resolve("folder").resolve("inner")).sameElements(bytes),
        "removing a symbolic link removed what it led to"
      )
      None
    }

  private def modes(): Unit =
    check(Mode) {
      val in = made(work.resolve("mode"))
      val file = in.resolve("file")
      posix.write(file, random(16))

      def kept(path: Path, mode: String): Unit = {
        posix.setMode(path, mode)
        val now = posix.mode(path)
        must(now == mode, s"a mode set to $mode came back $now")
      }
      Seq("rw-r-----", Executable, "rw-------", ReadOnly).foreach(kept(file, _))

      val wrote = Try(posix.writeAt(file, 0, Array[Byte](1))).isSuccess
      must(!wrote || posix.superuser, "a read-only file took a write from its owner")

      val sub = made(in.resolve("folder"))
      try kept(sub, "r-xr-xr-x")
      finally posix.setMode(sub, Executable)

      if (wrote) Some("made as the superuser, whose write a read-only file takes") else None
    }

  private def programs(): Unit =
    check(Program) {
      runs(program(made(work.resolve("program"))))
      None
    }

  /** A program in `in` that says one word. */
  private def program(in: Path): Path = {
    val program = in.resolve("run.sh")
    posix.write(program, ProgramText)
    posix.setMode(program, Executable)
    program
  }

  private def runs(program: Path): Unit = {
    val (ended, said) = posix.run(program)
    must(ended == 0 && said.trim == Says, s"it ended with $ended and said: ${said.trim}")
  }

  // ---- renames, offsets, fsync ----

  /**
    * A reader on another thread that reads `file()` over and over until it is stopped, or until
    * it finds something wrong: a file that is none of `whole`, or no file where `missing` is
    * false.
    */
  private final class Reading(file: () => Path, whole: Seq[Array[Byte]], missing: Boolean) {
    private val reading = new AtomicBoolean(true)

    /** The last file it found whole. */
    val found = new AtomicReference[Option[Path]](None)
    @volatile var ended = false

    private val result = aside {
      try read()
      finally ended = true
    }

    @tailrec private def read(): Option[String] =
      if (!reading.get()) None
      else {
        val path = file()
        Try(posix.read(path)) match {
          case Failure(_: NoSuchFileException) if missing => read()
          case Failure(_: NoSuchFileException) =>
            Some("a reader found no file while another was renamed over it")
          case Failure(other) =>
            Some(s"a reader could not read the file during a rename: ${reasonOf(other)}")
          case Success(bytes) if !whole.exists(_.sameElements(bytes)) =>
            Some(s"a reader found a file that is not whole: ${count(bytes.length)} bytes")
          case Success(_) =>
            found.set(Some(path))
            read()
        }
      }

    def stop(): Unit = reading.set(false)

    /** What it found wrong, if anything, once it has ended. */
    def wrong: Option[String] = result()
  }

  private def renames(): Unit = {
    // Two files that no mix of them could pass for: other bytes, and other lengths.
    val old = Array.fill[Byte](64 * 1024)('o')
    val replacement = Array.fill[Byte](96 * 1024)('n')

    check(RenameIntoPlace) {
      val in = made(work.resolve("rename-into-place"))
      val next = in.resolve("next")
      val name = new AtomicReference[Path](in.resolve("file-0"))
      // It asks for each name before the file is there, as a unit that waits for a manifest does.
      val reading = new Reading(() => name.get(), Seq(replacement), missing = true)
      try for (round <- 1 to settings.renames) {
        val file = in.resolve(s"file-$round")
        name.set(file)
        posix.write(next, replacement)
        posix.rename(next, file)
        must(!posix.exists(next), "the name it was renamed from is still there")
        must(
          waited(reading.found.get().contains(file) || reading.ended).isDefined,
          s"a reader found no file ${settings.seenWithin} after one was renamed to the name"
        )
      } finally reading.stop()
      reading.wrong.foreach(fail)
      None
    }

    check(RenameOver) {
      val in = made(work.resolve("rename-over"))
      val file = in.resolve("file")
      val next = in.resolve("next")
      posix.write(file, old)
      posix.write(next, replacement)
      posix.rename(next, file)
      must(!posix.exists(next), "the name it was renamed from is still there")
      must(posix.read(file).sameElements(replacement), "the file is not the one renamed over it")

      val reading = new Reading(() => file, Seq(old, replacement), missing = false)
      try for (round <- 1 to settings.renames) {
        posix.write(next, if (round % 2 == 0) replacement else old)
        posix.rename(next, file)
      } finally reading.stop()
      reading.wrong.foreach(fail)
      None
    }
  }

  private def offsets(): Unit = {
    check(Offset) {
      val file = made(work.resolve("offset")).resolve("file")
      def part(index: Int): Array[Byte] = {
        val bytes = new Array[Byte](PartBytes)
        new java.util.Random(index).nextBytes(bytes)
        bytes
      }
      def write(index: Int): Unit = posix.writeAt(file, index.toLong * PartBytes, part(index))

      // The last part first: the file is as long as it will be, and the rest of it is a hole.
      write(Parts - 1)
      val whole = Parts.toLong * PartBytes
      must(
        posix.size(file) == whole,
        s"after the last part alone the file is ${count(posix.size(file))} bytes, " +
          s"not ${count(whole)}"
      )
      val hole = posix.readAt(file, 0, 4096)
      must(
        hole.length == 4096 && hole.forall(_ == 0),
        "a part that is not written yet does not read as zeros"
      )

      // The others from two writers at once, neither in order.
      val writers = Seq(Seq(2, 5, 0), Seq(6, 1, 4, 3)).map(indexes => aside(indexes.foreach(write)))
      writers.foreach(done => done())

      val bytes = posix.read(file)
      must(bytes.length == whole, s"the file is ${count(bytes.length)} bytes, not ${count(whole)}")
      for (index <- 0 until Parts) {
        val from = index * PartBytes
        must(
          java.util.Arrays.equals(bytes, from, from + PartBytes, part(index), 0, PartBytes),
          s"part ${index + 1} of $Parts came back changed"
        )
      }
      None
    }

    check(LargeOffset) {
      val file = made(work.resolve("large-offset")).resolve("file")
      val offset = (1L << 32) + 4096
      val bytes = random(1024)
      posix.writeAt(file, offset, bytes)
      must(
        posix.size(file) == offset + bytes.length,
        s"the file is ${count(posix.size(file))} bytes, not ${count(offset + bytes.length)}"
      )
      must(
        posix.readAt(file, offset, bytes.length).sameElements(bytes),
        "the bytes past 4 GiB came back changed"
      )
      val hole = posix.readAt(file, 1L << 31, 4096)
      must(hole.length == 4096 && hole.forall(_ == 0), "the hole before them is not zeros")
      posix.remove(file)
      None
    }
  }

  private def syncs(): Unit = {
    // Made by the first check that uses it: what is made outside a check is not caught by one.
    lazy val in = made(work.resolve("sync"))

    check(Sync) {
      val file = in.resolve("file")
      val bytes = random(64 * 1024)
      posix.write(file, bytes)
      posix.sync(file)
      must(posix.read(file).sameElements(bytes), "the file reads other bytes after fsync")
      None
    }

    check(SyncFolder) {
      posix.sync(in)
      None
    }
  }

  // ---- names and listings ----

  private def names(): Unit = {

    /** Writes a file under each name, holding the name, and reads the folder and each back. */
    def comeBack(in: Path, written: Seq[String]): Unit = {
      written.foreach(name => posix.write(in.resolve(name), name.getBytes(UTF_8)))
      val listed = posix.names(in)
      val lost = written.filterNot(listed.contains)
      val strange = listed.filterNot(written.contains)
      must(
        lost.isEmpty && strange.isEmpty,
        s"${lost.map(shown).mkString(", ")} did not come back" +
          (if (strange.isEmpty) "" else s"; ${strange.map(shown).mkString(", ")} came instead")
      )
      written.foreach { name =>
        val holds = new String(posix.read(in.resolve(name)), UTF_8)
        must(holds == name, s"${shown(name)} is the file written as ${shown(holds)}")
      }
    }

    check(Names) {
      val in = made(work.resolve("names"))
      comeBack(in, Conformance.Names)

      // A path of some 3,000 bytes, under the 4,096 a system call takes.
      @tailrec def deep(at: Path): Path =
        if (at.toString.getBytes(UTF_8).length >= 3000) at else deep(made(at.resolve("d" * 100)))
      val file = deep(made(in.resolve("deep"))).resolve("file")
      posix.write(file, Says.getBytes(UTF_8))
      must(new String(posix.read(file), UTF_8) == Says, "a file at a long path reads other bytes")
      None
    }

    check(ControlCharacterNames) {
      comeBack(made(work.resolve("control-character-names")), Conformance.ControlCharacterNames)
      None
    }
  }

  private def listing(): Unit =
    check(Listing) {
      val from = made(work.resolve("listed-from"))
      val to = made(work.resolve("listed-to"))
      val entries = (0 until settings.entries).map(index => f"entry-$index%06d")
      entries.foreach(name => posix.write(from.resolve(name), name.getBytes(UTF_8)))
      val started = System.nanoTime()
      entries.foreach(name => posix.link(to.resolve(name), from.resolve(name)))
      val took = (System.nanoTime() - started).nanos

      for (folder <- Seq(from, to)) {
        val listed = posix.names(folder)
        val missing = entries.diff(listed).map(name => s"$name is missing")
        val twice = listed.diff(listed.distinct).distinct.map(name => s"$name is there twice")
        val strange = listed.distinct.diff(entries).map(name => s"${shown(name)} is not one")
        val wrong = missing ++ twice ++ strange
        must(
          wrong.isEmpty,
          s"a folder of ${count(entries.size)} entries listed ${count(listed.size)}: " +
            wrong.take(3).mkString(", ")
        )
      }
      Some(s"${count(entries.size)} hard links in ${time(took)}")
    }

  private def openFiles(): Unit =
    check(OpenAfterRemoval) {
      val file = made(work.resolve("open")).resolve("file")
      val bytes = random(256 * 1024)
      posix.write(file, bytes)
      val open = posix.open(file)
      try {
        val start = open.readNBytes(1024)
        posix.remove(file)
        val rest = open.readAllBytes()
        must(
          (start ++ rest).sameElements(bytes),
          "the bytes read after the removal are not the file's"
        )
      } finally open.close()
      None
    }

  // ---- the read-only mount ----

  /**
    * How long until `holds`, asked every few milliseconds as a unit that waits for a file asks;
    * None when it did not hold in time. A question the filesystem refuses counts as "not yet".
    */
  private def waited(holds: => Boolean): Option[FiniteDuration] = {
    val started = System.nanoTime()
    @tailrec def ask(): Option[FiniteDuration] = {
      val does = Try(holds).getOrElse(false)
      val after = (System.nanoTime() - started).nanos
      if (does) Some(after)
      else if (after >= settings.seenWithin) None
      else {
        Thread.sleep(5)
        ask()
      }
    }
    ask()
  }

  private def readOnlyMount(mount: Path): Unit = {
    // One folder by its two paths: `in` takes writes, `through` is the mount's view of it.
    lazy val in = made(work.resolve("read-only"))
    val through = mount.resolve(own).resolve("read-only")
    val bytes = random(1024)

    /** Waits until the mount shows these names of the folder, which a check is about to use. */
    def shows(names: String*): Unit =
      names.foreach { name =>
        must(
          waited(posix.exists(through.resolve(name))).isDefined,
          s"$name did not show in the mount in ${settings.seenWithin}"
        )
      }

    val same = check(ReadOnlySame) {
      posix.write(in.resolve("marker"), bytes)
      waited(posix.read(through.resolve("marker")).sameElements(bytes)) match {
        case Some(after) => Some(s"a new file showed after ${time(after)}")
        case None =>
          fail(s"a file made in the folder did not show in the mount in ${settings.seenWithin}")
      }
    }

    if (!same)
      Seq(ReadOnlyRefuses, ReadOnlyProgram, ReadOnlySees)
        .foreach(skip(_, "the read-only mount did not show the folder"))
    else {
      check(ReadOnlyRefuses) {
        posix.write(in.resolve("kept"), bytes)
        posix.setModified(in.resolve("kept"), Then)
        posix.makeFolder(in.resolve("kept-folder"))
        shows("kept", "kept-folder")

        val kept = through.resolve("kept")
        val changes = Seq[(String, () => Unit)](
          "making a file" -> (() => posix.write(through.resolve("made"), bytes)),
          "making a folder" -> (() => posix.makeFolder(through.resolve("made-folder"))),
          "making a hard link" -> (() => posix.link(through.resolve("made-link"), kept)),
          "making a symbolic link" ->
            (() => posix.symlink(through.resolve("made-symbolic-link"), "kept")),
          "writing in a file" -> (() => posix.writeAt(kept, 0, Array[Byte](1))),
          "changing a mode" -> (() => posix.setMode(kept, "rwxrwxrwx")),
          "changing a time" -> (() => posix.setModified(kept, Instant.EPOCH)),
          "renaming a file" -> (() => posix.rename(kept, through.resolve("renamed"))),
          "removing a folder" -> (() => posix.remove(through.resolve("kept-folder"))),
          "removing a file" -> (() => posix.remove(kept))
        )
        val taken = changes.collect { case (change, make) if Try(make()).isSuccess => change }
        must(taken.isEmpty, s"the mount took ${taken.mkString(", ")}")

        // Each change was refused; and the folder itself shows none.
        must(
          posix.names(in).sorted == Seq("kept", "kept-folder", "marker"),
          s"the folder holds ${posix.names(in).sorted.mkString(", ")} after the refusals"
        )
        must(
          posix.read(in.resolve("kept")).sameElements(bytes) &&
            posix.modified(in.resolve("kept")) == Then,
          "the file changed though every change was refused"
        )
        None
      }

      check(ReadOnlyProgram) {
        val name = program(in).getFileName.toString
        shows(name)
        runs(through.resolve(name))
        None
      }

      check(ReadOnlySees) {
        val file = made(in.resolve("seen-from")).resolve("file")
        posix.write(file, bytes)
        val to = made(in.resolve("seen"))
        shows("seen")
        val seen = through.resolve("seen")

        def after(what: String)(holds: => Boolean): FiniteDuration =
          waited(holds).getOrElse(fail(s"$what in the mount in ${settings.seenWithin}"))

        var showed = Duration.Zero
        var went = Duration.Zero
        for (round <- 1 to settings.rounds) {
          // A name the mount was asked for before it was there, as a unit that waits asks.
          val asked = s"asked-$round"
          must(!posix.exists(seen.resolve(asked)), "a name that is not made yet is there")
          posix.link(to.resolve(asked), file)
          showed = showed.max(after("a new name did not show")(posix.exists(seen.resolve(asked))))
          must(
            posix.read(seen.resolve(asked)).sameElements(bytes),
            "a new name reads other bytes through the mount"
          )

          // A name in a folder the mount listed before it was there.
          val listed = s"listed-$round"
          posix.names(seen)
          posix.link(to.resolve(listed), file)
          showed = showed.max(
            after("a new name did not show in its folder's listing")(
              posix.names(seen).contains(listed)
            )
          )

          posix.remove(to.resolve(asked))
          went = went.max(after("a removed name stayed")(!posix.exists(seen.resolve(asked))))
        }
        seenAfter = Some(showed)
        Some(
          s"a new name showed after ${time(showed)} at most, a removed one went after ${time(went)}"
        )
      }
    }
  }
}
