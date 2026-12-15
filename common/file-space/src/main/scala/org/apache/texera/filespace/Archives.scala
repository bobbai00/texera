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

import com.github.luben.zstd.ZstdInputStream
import org.apache.commons.compress.archivers.tar.{
  TarArchiveEntry,
  TarArchiveInputStream,
  TarConstants
}

import java.io.{IOException, InputStream, InterruptedIOException, OutputStream}
import java.nio.channels.Channels
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.StandardOpenOption.{CREATE_NEW, WRITE}
import java.nio.file.attribute.{FileTime, PosixFilePermission, PosixFilePermissions}
import java.nio.file.{Files, LinkOption, Path}
import java.util
import java.util.concurrent.atomic.{AtomicBoolean, AtomicReference}
import java.util.concurrent.{ExecutorService, Executors, Semaphore, TimeUnit}
import scala.collection.mutable
import scala.jdk.CollectionConverters._
import scala.util.Using
import scala.util.control.NonFatal

/**
  * Archives of one folder, as a builder packs a build: a tar archive compressed with zstd.
  *
  * What packs an archive runs code this Texera did not write, so an archive is unpacked as
  * something that may be made to harm: nothing of it lands outside its folder.
  */
object Archives {

  /** An archive that is not unpacked: why, in a sentence. */
  final class ArchiveException(message: String, cause: Throwable = null)
      extends IOException(message, cause)

  /** What was unpacked: how many files, and how many bytes they hold. */
  final case class Unpacked(files: Int, bytes: Long)

  /**
    * Unpacks `archive` as `folder`: the archive holds one folder, by the name `folder` has, and
    * `folder` is not there yet.
    *
    *  - It holds folders, files, symbolic links, and hard links to files it holds before them:
    *    anything else is refused, and so is a name outside its folder, a name it holds twice,
    *    and an entry under one of its symbolic links, which would be written where that leads.
    *  - A file keeps its time, to the second: Python checks a compiled module against the time
    *    of its source, and compiles it again on every start when they differ. A folder's time
    *    is the time it was unpacked.
    *  - A file keeps who may read and run it. Nothing unpacked can be written, and no file
    *    runs as its owner.
    *  - A symbolic link is kept as it is: a build's links name other builds by their whole path.
    *
    * An archive that is refused, or cannot be read, leaves nothing: `folder` is removed, and so
    * it is when the folder cannot be written or the unpacking is interrupted. `archive` is read
    * to its last byte, and closed.
    *
    * `writers` threads write what this one reads, the files of one folder by one of them: the
    * rule of [[ByFolder]]. On JuiceFS one writer took six minutes for a build of 16,000 files,
    * and sixteen took one (design/file-space.md). With one, this thread writes each file as it
    * reads it.
    *
    * @throws ArchiveException if the archive is refused or cannot be read
    * @throws java.nio.file.FileAlreadyExistsException if `folder` is there, which is left as it is
    * @throws IllegalArgumentException if `writers` is less than one
    */
  def unpack(archive: InputStream, folder: Path, writers: Int = ByFolder.Threads): Unpacked =
    unpack(archive, folder, writers, WholeFile, heldAtMost, _ => ())

  /**
    * [[unpack]], with what a spec sets.
    *
    * @param whole the most bytes of a file that is read whole and handed to a writer
    * @param held  the most bytes of files the writers hold at once, read and not yet written
    * @param wrote told each file and symbolic link, by the thread that made it
    */
  private[filespace] def unpack(
      archive: InputStream,
      folder: Path,
      writers: Int,
      whole: Int,
      held: Int,
      wrote: Path => Unit
  ): Unpacked =
    Using.resource(archive) { _ =>
      require(writers >= 1, s"An archive is unpacked by one writer or more: not by $writers.")
      // Made here, by a call that fails when it is there: only a folder of this call is removed.
      Files.createDirectory(folder)
      try new Unpacking(folder, writers, whole, held, wrote).unpack(archive)
      catch {
        case NonFatal(failure) =>
          Folders.remove(folder)
          throw failure
      }
    }

  // A file of up to this many bytes is read whole, for a writer to write while the next is
  // read. A larger one is written as it is read.
  private val WholeFile = 4 << 20

  // What a file handed to a writer counts for at the least, so that files of no bytes are not
  // held without end.
  private val HeldAtLeast = 1 << 10

  // The most bytes the writers of one unpacking hold: an eighth of what this JVM may use, and 64
  // MiB at the most.
  private def heldAtMost: Int =
    math.max(WholeFile.toLong, math.min(64L << 20, Runtime.getRuntime.maxMemory() / 8)).toInt

  private val Write =
    Set(
      PosixFilePermission.OWNER_WRITE,
      PosixFilePermission.GROUP_WRITE,
      PosixFilePermission.OTHERS_WRITE
    )

  // The nine bits of a mode, from the lowest: others may run, write, read; the group; the owner.
  private val ModeBits = PosixFilePermission.values().reverse

  /** Who may read and run what an archive's entry of `mode` holds: no one may write it. */
  private def readOnly(mode: Int): util.Set[PosixFilePermission] =
    ModeBits.indices
      .filter(bit => (mode & (1 << bit)) != 0)
      .map(bit => ModeBits(bit))
      .filterNot(Write)
      .toSet
      .asJava

  private val DefaultFolderMode = 0x1ed // rwxr-xr-x

  // What an entry of an archive became in the folder.
  private sealed trait Made
  private final case class MadeFolder(mode: Int) extends Made
  private case object MadeFile extends Made
  private case object MadeLink extends Made

  /**
    * The threads that write what one unpacking reads. What is in one folder is written by one
    * of them, in the order it was handed over, and several write in several folders: the rule
    * of [[ByFolder]], for work that is handed over as it is read.
    *
    * @param held the most bytes of files they hold at once, handed over and not yet written
    */
  private final class Writers(count: Int, held: Int) {
    private val threads: IndexedSeq[ExecutorService] =
      IndexedSeq.fill(count)(Executors.newSingleThreadExecutor(ByFolder.threadsOfTheSpace))
    private val room = new Semaphore(held)
    private val failed = new AtomicReference[Throwable](null)
    private val stopped = new AtomicBoolean(false)

    private def writerOf(folder: Seq[String]): ExecutorService =
      threads(Math.floorMod(folder.hashCode, count))

    /** Throws what a writer failed with, if one has: after it, nothing more is written. */
    private def check(): Unit = Option(failed.get).foreach(failure => throw failure)

    /**
      * Hands `work`, which holds `bytes` bytes of a file, to the writer of `folder`. It waits
      * while the writers hold all they may.
      */
    def hand(folder: Seq[String], bytes: Int)(work: => Unit): Unit = {
      val holds = math.min(held, math.max(bytes, HeldAtLeast))
      waiting(room.acquire(holds))
      writerOf(folder).execute { () =>
        try if (!stopped.get && failed.get == null) work
        catch { case failure: Throwable => failed.compareAndSet(null, failure) }
        finally room.release(holds)
      }
      check()
    }

    /** Waits until the writer of `folder` has written all it was handed. */
    def idle(folder: Seq[String]): Unit = {
      waiting(writerOf(folder).submit((() => ()): Runnable).get())
      check()
    }

    /** Waits until all that was handed over is written. */
    def finish(): Unit = {
      threads.foreach(_.shutdown())
      threads.foreach(thread => waiting(while (!thread.awaitTermination(1, TimeUnit.MINUTES)) {}))
      check()
    }

    /**
      * Has nothing more written, and waits until no writer writes: whoever removes the folder
      * after this removes all of it. After [[finish]] there is nothing to wait for.
      */
    def stop(): Unit = {
      stopped.set(true)
      threads.foreach(_.shutdown())
      var interrupted = false
      threads.foreach { thread =>
        var ended = false
        while (!ended)
          try ended = thread.awaitTermination(1, TimeUnit.MINUTES)
          catch { case _: InterruptedException => interrupted = true }
      }
      if (interrupted) Thread.currentThread().interrupt()
    }

    /** Waits as a thread that may be interrupted: the unpacking then fails as one that was. */
    private def waiting[T](wait: => T): T =
      try wait
      catch {
        case _: InterruptedException =>
          Thread.currentThread().interrupt()
          throw new InterruptedIOException("The unpacking of the archive was interrupted.")
      }
  }

  /**
    * One unpacking of an archive as `folder`, which is there, empty, and named as its one
    * folder. The thread that asks for it reads the archive, checks each entry against what the
    * archive has held so far, and makes each folder; `writers` threads write the files.
    */
  private final class Unpacking(
      folder: Path,
      writers: Int,
      whole: Int,
      held: Int,
      wrote: Path => Unit
  ) {
    private val top = folder.getFileName.toString

    // What the archive has made so far, by its names under the folder: the folder itself is Nil.
    private val made =
      mutable.LinkedHashMap[Seq[String], Made](Nil -> MadeFolder(DefaultFolderMode))
    // The hard links of the archive, each with the file it is one more name of. They are made
    // once every file is written: the file may be one a writer has yet to write.
    private val links = mutable.ArrayBuffer[(Seq[String], Seq[String])]()
    private val fileOf = mutable.Map[Seq[String], Seq[String]]()
    private var files = 0
    private var bytes = 0L
    private val buffer = new Array[Byte](1 << 16)

    // The threads that write what this one reads: none where this one writes as it reads.
    private val threads: Option[Writers] =
      Option.when(writers > 1)(new Writers(writers, held))

    // Whether a file made with a mode comes out with that mode: it does unless this process
    // makes its files with fewer rights than it asks for. Asked once, as a file is not looked at
    // again after it is made.
    private val modeKept: Boolean = {
      val probe = folder.resolve(".mode")
      val asked = readOnly(DefaultFolderMode)
      Files.createFile(probe, PosixFilePermissions.asFileAttribute(asked))
      try Files.getPosixFilePermissions(probe, LinkOption.NOFOLLOW_LINKS) == asked
      finally Files.delete(probe)
    }

    def unpack(archive: InputStream): Unpacked =
      try {
        val unpacked = new ZstdInputStream(archive)
        // Names are read as UTF-8, as the tar of a builder writes them, whatever this JVM's own
        // is.
        val tar = new TarArchiveInputStream(unpacked, UTF_8.name)
        var entries = 0
        Iterator
          .continually(reading(tar.getNextEntry))
          .takeWhile(_ != null)
          .foreach { entry =>
            entries += 1
            place(tar, entry)
          }
        if (entries == 0) refuse("The archive holds nothing.")
        // To its last byte: whoever gave the archive may check all of it against a digest, and
        // tar ends an archive with blocks of zeros, which the reader of its entries may leave
        // unread. What follows the archive's end is not unpacked, as tar does not unpack it.
        while (reading(unpacked.read(buffer)) >= 0) {}

        threads.foreach(_.finish())
        ByFolder.map(links.toSeq.groupBy(_._1.init).values.toSeq, writers) {
          case (link, file) => Files.createLink(pathOf(link), pathOf(file))
        }
        // Last, as a folder that cannot be written takes nothing more; and from the deepest, as
        // a folder its owner may not enter hides what is in it.
        made.toSeq.reverse.foreach {
          case (names, MadeFolder(mode)) =>
            Files.setPosixFilePermissions(pathOf(names), readOnly(mode))
          case _ => ()
        }
        Unpacked(files, bytes)
      } finally {
        // However it ends, no writer writes on: what failed is removed whole.
        threads.foreach(_.stop())
      }

    private def place(tar: TarArchiveInputStream, entry: TarArchiveEntry): Unit = {
      val shown = shownAs(entry.getName)
      val names = namesOf(entry.getName, s"The archive holds $shown")
      underFolders(names, shown)
      val path = pathOf(names)

      if (entry.isDirectory) {
        made.get(names) match {
          // The folder itself, a folder made for a file before it, or a folder named again.
          case Some(_: MadeFolder) => ()
          case Some(_)             => refuse(s"The archive holds $shown twice.")
          case None                => Files.createDirectory(path)
        }
        made(names) = MadeFolder(entry.getMode)
      } else if (names.isEmpty) {
        refuse(s"The archive holds $shown, which is not a folder.")
      } else if (made.contains(names)) {
        refuse(s"The archive holds $shown twice.")
      } else {
        // By the entry's kind as the archive records it: the library calls a link a file too.
        entry.getLinkFlag match {
          case TarConstants.LF_NORMAL | TarConstants.LF_OLDNORM | TarConstants.LF_CONTIG =>
            write(tar, entry, names, path)
            made(names) = MadeFile
          case TarConstants.LF_SYMLINK =>
            val target = path.getFileSystem.getPath(entry.getLinkName)
            inFolder(names.init, bytes = 0) {
              Files.createSymbolicLink(path, target)
              wrote(path)
            }
            made(names) = MadeLink
          case TarConstants.LF_LINK =>
            // A link to a link is one more name of the file the first is a name of.
            val named = linked(entry.getLinkName, shown)
            val file = fileOf.getOrElse(named, named)
            fileOf(names) = file
            links += names -> file
            made(names) = MadeFile
          case _ =>
            refuse(s"The archive holds $shown, which is neither a file, a folder nor a link.")
        }
      }
    }

    /** Has `work` done in the folder of these names: by its writer, or at once by this thread. */
    private def inFolder(folder: Seq[String], bytes: Int)(work: => Unit): Unit =
      threads match {
        case Some(writing) => writing.hand(folder, bytes)(work)
        case None          => work
      }

    private def write(
        tar: TarArchiveInputStream,
        entry: TarArchiveEntry,
        names: Seq[String],
        path: Path
    ): Unit = {
      val mode = readOnly(entry.getMode)
      val time = entry.getLastModifiedTime
      // Where writers write, what the file starts with: all of it, unless it is too large to
      // hold. By what is read, not by the size the archive gives for it.
      val start = threads.map(_ => reading(tar.readNBytes(whole + 1)))
      (threads, start) match {
        case (Some(writing), Some(all)) if all.length <= whole =>
          bytes += all.length
          writing.hand(names.init, all.length)(create(path, mode, time)(_.write(all)))
        case _ =>
          // By this thread, as it reads it, once the folder's writer has written what it was
          // handed: one thread writes in a folder at a time.
          threads.foreach(_.idle(names.init))
          create(path, mode, time) { out =>
            start.foreach { read =>
              out.write(read)
              bytes += read.length
            }
            Iterator
              .continually(reading(tar.read(buffer)))
              .takeWhile(_ >= 0)
              .foreach { read =>
                out.write(buffer, 0, read)
                bytes += read
              }
          }
      }
      files += 1
    }

    /** Makes the file `path` of what `fill` writes, with the mode and the time it keeps. */
    private def create(path: Path, mode: util.Set[PosixFilePermission], time: FileTime)(
        fill: OutputStream => Unit
    ): Unit = {
      // Made with the mode it keeps: the one who makes a file writes it whatever its mode.
      val channel = Files.newByteChannel(
        path,
        util.Set.of(CREATE_NEW, WRITE),
        PosixFilePermissions.asFileAttribute(mode)
      )
      Using.resource(Channels.newOutputStream(channel))(fill)
      if (!modeKept) Files.setPosixFilePermissions(path, mode)
      Files.setLastModifiedTime(path, time)
      wrote(path)
    }

    /** The names of the file a hard link of the archive is a second name of. */
    private def linked(target: String, shown: String): Seq[String] = {
      val notBefore =
        s"The archive holds $shown, which links to a file that is not in the archive before it."
      val names =
        try namesOf(target, "")
        catch { case _: ArchiveException => refuse(notBefore) }
      if (!made.get(names).contains(MadeFile)) refuse(notBefore)
      names
    }

    /**
      * Makes sure each name above the last of `names` is a folder of this unpacking, making
      * those the archive does not name: none may be a link, which would lead out of the folder.
      */
    private def underFolders(names: Seq[String], shown: String): Unit =
      names.inits.toSeq.reverse.drop(1).dropRight(1).foreach { above =>
        def said = (top +: above).mkString("/")
        made.get(above) match {
          case Some(_: MadeFolder) => ()
          case Some(MadeLink) =>
            refuse(s"The archive holds $shown, which is under the link $said.")
          case Some(MadeFile) =>
            refuse(s"The archive holds $shown, which is under the file $said.")
          case None =>
            Files.createDirectory(pathOf(above))
            made(above) = MadeFolder(DefaultFolderMode)
        }
      }

    private def pathOf(names: Seq[String]): Path = names.foldLeft(folder)(_.resolve(_))

    /** An entry's name without the ./ tar may start it with, and without the / of a folder. */
    private def plain(entry: String): String = {
      val started =
        Iterator.iterate(entry)(_.stripPrefix("./")).dropWhile(_.startsWith("./")).next()
      started.reverse.dropWhile(_ == '/').reverse
    }

    /** An entry's name as a message shows it. */
    private def shownAs(entry: String): String =
      Some(plain(entry)).filter(_.nonEmpty).getOrElse(entry)

    /** The names of `entry` under the archive's folder, each a plain name: Nil is the folder. */
    private def namesOf(entry: String, saying: String): Seq[String] = {
      val name = plain(entry)
      val names = name.split("/", -1).toSeq
      // No character 0, which no file's name holds.
      val named = name.nonEmpty && name.indexOf(0) < 0 &&
        names.forall(part => part.nonEmpty && part != "." && part != "..")
      if (!named) refuse(s"$saying, which is not a name in $top.")
      if (names.head != top) refuse(s"$saying, which is not in $top.")
      names.tail
    }

    /** Reads from the archive: what goes wrong there is the archive's, not the folder's. */
    private def reading[T](read: => T): T =
      try read
      catch {
        case failure: IOException =>
          val why = Option(failure.getMessage).filter(_.nonEmpty).getOrElse(failure.toString)
          throw new ArchiveException(s"The archive cannot be read: $why", failure)
      }

    private def refuse(why: String): Nothing = throw new ArchiveException(why)
  }
}
