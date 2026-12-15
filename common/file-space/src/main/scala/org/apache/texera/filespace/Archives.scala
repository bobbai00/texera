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

import java.io.{IOException, InputStream}
import java.nio.channels.Channels
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.StandardOpenOption.{CREATE_NEW, WRITE}
import java.nio.file.attribute.{PosixFilePermission, PosixFilePermissions}
import java.nio.file.{Files, LinkOption, Path}
import java.util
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
    * An archive that is refused, or cannot be read, leaves nothing: `folder` is removed.
    * `archive` is read to its last byte, and closed.
    *
    * @throws ArchiveException if the archive is refused or cannot be read
    * @throws java.nio.file.FileAlreadyExistsException if `folder` is there, which is left as it is
    */
  def unpack(archive: InputStream, folder: Path): Unpacked =
    Using.resource(archive) { _ =>
      // Made here, by a call that fails when it is there: only a folder of this call is removed.
      Files.createDirectory(folder)
      try new Unpacking(folder).unpack(archive)
      catch {
        case NonFatal(failure) =>
          Folders.remove(folder)
          throw failure
      }
    }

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

  /** One unpacking of an archive as `folder`, which is there, empty, and named as its one folder. */
  private final class Unpacking(folder: Path) {
    private val top = folder.getFileName.toString

    // What the archive has made so far, by its names under the folder: the folder itself is Nil.
    private val made =
      mutable.LinkedHashMap[Seq[String], Made](Nil -> MadeFolder(DefaultFolderMode))
    private var files = 0
    private var bytes = 0L
    private val buffer = new Array[Byte](1 << 16)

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

    def unpack(archive: InputStream): Unpacked = {
      val unpacked = new ZstdInputStream(archive)
      // Names are read as UTF-8, as the tar of a builder writes them, whatever this JVM's own is.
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
      // To its last byte: whoever gave the archive may check all of it against a digest, and tar
      // ends an archive with blocks of zeros, which the reader of its entries may leave unread.
      // What follows the archive's end is not unpacked, as tar does not unpack it.
      while (reading(unpacked.read(buffer)) >= 0) {}

      // Last, as a folder that cannot be written takes nothing more; and from the deepest, as a
      // folder its owner may not enter hides what is in it.
      made.toSeq.reverse.foreach {
        case (names, MadeFolder(mode)) =>
          Files.setPosixFilePermissions(pathOf(names), readOnly(mode))
        case _ => ()
      }
      Unpacked(files, bytes)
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
            write(tar, entry, path)
            made(names) = MadeFile
          case TarConstants.LF_SYMLINK =>
            Files.createSymbolicLink(path, path.getFileSystem.getPath(entry.getLinkName))
            made(names) = MadeLink
          case TarConstants.LF_LINK =>
            Files.createLink(path, pathOf(linked(entry.getLinkName, shown)))
            made(names) = MadeFile
          case _ =>
            refuse(s"The archive holds $shown, which is neither a file, a folder nor a link.")
        }
      }
    }

    private def write(tar: TarArchiveInputStream, entry: TarArchiveEntry, path: Path): Unit = {
      val mode = readOnly(entry.getMode)
      // Made with the mode it keeps: the one who makes a file writes it whatever its mode.
      val channel = Files.newByteChannel(
        path,
        util.Set.of(CREATE_NEW, WRITE),
        PosixFilePermissions.asFileAttribute(mode)
      )
      Using.resource(Channels.newOutputStream(channel)) { out =>
        Iterator
          .continually(reading(tar.read(buffer)))
          .takeWhile(_ >= 0)
          .foreach { read =>
            out.write(buffer, 0, read)
            bytes += read
          }
      }
      if (!modeKept) Files.setPosixFilePermissions(path, mode)
      Files.setLastModifiedTime(path, entry.getLastModifiedTime)
      files += 1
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
