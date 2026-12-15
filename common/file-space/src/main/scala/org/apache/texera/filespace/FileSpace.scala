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

import java.io.{ByteArrayInputStream, IOException, InputStream}
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardOpenOption.{CREATE_NEW, WRITE}
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{
  FileAlreadyExistsException,
  FileSystemException,
  Files,
  NoSuchFileException,
  Path
}
import java.time.{Duration, Instant}
import java.util
import java.util.UUID
import scala.util.{Try, Using}

/** Why a folder is not taken as the file space, in words for whoever runs the deployment. */
final class FileSpaceException(message: String, cause: Throwable = null)
    extends IOException(message, cause)

/**
  * The file space: one folder tree, which the deployment provides, where datasets, models and
  * the builds of environments are folders (design/file-space.md). This is the space as a
  * service that writes it has it: all of it, as one mount. A computing unit has two of its
  * folders, read-only, and reads them as plain paths.
  *
  * {{{
  * datasets/<id>/<version>/...               a published version: never changes
  * models/<id>/<version>/...
  * environments/<id>/<version>/<build>/...   a version's build, unpacked
  * staging/...                               what is on its way to becoming one of those
  * mounts/<unit>/...                         the folder a unit mounts: links to what it was given
  * }}}
  */
final class FileSpace private (val root: Path) {
  import FileSpace._

  val datasets: Path = root.resolve(Datasets)
  val models: Path = root.resolve(Models)
  val environments: Path = root.resolve(Environments)
  val staging: Path = root.resolve(Staging)
  val mounts: Path = root.resolve(Mounts)

  private val mark = root.resolve(Mark)

  /**
    * The database this space is tied to, by the id the two share: None for a space no database
    * has taken yet.
    *
    * @throws FileSpaceException if the space's mark holds something else
    */
  def database: Option[String] =
    try {
      val id = new String(Files.readAllBytes(mark), UTF_8).trim
      if (Try(UUID.fromString(id).toString).toOption.contains(id)) Some(id)
      else throw new FileSpaceException(s"$mark does not hold the id of a file space.")
    } catch { case _: NoSuchFileException => None }

  /**
    * Ties the space to `database`, or checks that it is: the rows of a database say which
    * folders the space holds, so a space goes with one database for as long as it lives.
    *
    *  - A new space and a new database are given one id, which each keeps.
    *  - A new space takes the id of a database that has one: a service stopped between the two.
    *  - A space that holds folders is refused by a database that is not its own. So a database
    *    that was wiped never meets the folders of the one before it: its ids start again from
    *    1, and would name them.
    *
    * @throws FileSpaceException if the space is another database's, or nobody's and not empty
    */
  def tie(database: Database): Unit =
    (this.database, database.space) match {
      case (Some(here), Some(theirs)) if here == theirs => ()
      case (Some(here), Some(theirs)) =>
        throw new FileSpaceException(
          s"The file space at $root is another database's: the folder is marked $here, and " +
            s"this database's file space is $theirs. Mount the folder that goes with this " +
            "database."
        )
      case (Some(_), None) =>
        throw new FileSpaceException(
          s"The file space at $root is another database's: this database has no file space " +
            "yet (it is new, or was wiped), and the folder holds one. A database and its file " +
            "space are wiped together: empty the folder, or bring back its database."
        )
      case (None, theirs) =>
        if (!holdsNothing)
          throw new FileSpaceException(
            s"The folder $root holds folders of a file space and does not say whose (it has " +
              s"no $Mark). Give Texera an empty folder, or the folder that goes with this " +
              "database."
          )
        // The database first: of two services that start at once, both take the id it keeps.
        val id = theirs.getOrElse(database.claim(UUID.randomUUID().toString))
        publish(mark, s"$id\n".getBytes(UTF_8))
        val here = this.database
        if (!here.contains(id))
          throw new FileSpaceException(
            s"The file space at $root was marked ${here.orNull} while this database took it " +
              s"as $id: two databases were given one folder."
          )
    }

  /**
    * Writes `bytes` as `file`, a new name in a folder of the space that is there: read-only,
    * and whole from the moment a reader finds it, on every machine that mounts the space. It is
    * written in staging and given its name by a hard link, which a filesystem makes in one step
    * and refuses when the name is taken.
    *
    * @return false when `file` is there already: it is left as it is
    * @throws IllegalArgumentException if `file` is not in the space
    */
  def publish(file: Path, bytes: Array[Byte]): Boolean =
    publish(file, new ByteArrayInputStream(bytes))

  /**
    * Writes what `bytes` gives, to its end, as `file`: as publishing an array of bytes does.
    * The stream is left open.
    *
    * @return false when `file` is there already: it is left as it is
    * @throws IllegalArgumentException if `file` is not in the space
    */
  def publish(file: Path, bytes: InputStream): Boolean = {
    val named = file.normalize()
    require(named.startsWith(root) && named != root, s"$file is not in the file space at $root.")
    val written = staging.resolve(s"$PublishPrefix${UUID.randomUUID()}")
    try {
      // Made with the mode it keeps: the one who makes a file writes it whatever its mode.
      Using.resource(
        FileChannel.open(written, util.Set.of(CREATE_NEW, WRITE), ReadOnlyFile)
      ) { channel =>
        val chunk = new Array[Byte](CopiedAtOnce)
        Iterator.continually(bytes.read(chunk)).takeWhile(_ != -1).foreach { read =>
          val buffer = ByteBuffer.wrap(chunk, 0, read)
          while (buffer.hasRemaining) channel.write(buffer)
        }
        // On disk before it has its name: a reader that finds the name finds all of it.
        channel.force(true)
      }
      // Whatever rights this process makes its files with.
      Files.setPosixFilePermissions(written, ReadOnly)
      try {
        Files.createLink(named, written)
        // The name too, where the filesystem takes an fsync of a folder: not every one does,
        // and one that keeps its names in a database of its own needs none.
        Try(Posix.sync(named.getParent))
        true
      } catch { case _: FileAlreadyExistsException => false }
    } finally Files.deleteIfExists(written)
  }

  /**
    * Gives `file`, a file of the space, one more name: a hard link, which takes no room, and
    * is the same file under both names.
    *
    * A filesystem lets one file have only so many names. Where it refuses a file that has as
    * many as a file space must let one have ([[Conformance.LinksNeeded]]), `name` is a copy of
    * the file: read-only, and whole from the moment a reader finds it. A file with fewer names
    * was refused for another reason, which is thrown.
    *
    * @return whether `name` is a link: false for a copy
    * @throws java.nio.file.FileAlreadyExistsException if `name` is taken
    * @throws java.nio.file.NoSuchFileException if `file` is not there, or the folder of `name`
    * @throws IllegalArgumentException if `name` is not in the space
    */
  def link(name: Path, file: Path, posix: Posix = Posix): Boolean = {
    val named = name.normalize()
    require(named.startsWith(root) && named != root, s"$name is not in the file space at $root.")
    try {
      posix.link(named, file)
      true
    } catch {
      case refused: FileSystemException
          if refused.getClass == classOf[FileSystemException] &&
            posix.links(file) >= Conformance.LinksNeeded =>
        if (!Using.resource(Files.newInputStream(file))(publish(named, _)))
          throw new FileAlreadyExistsException(named.toString)
        false
    }
  }

  /**
    * Makes `folder`, a folder in the space, with each folder above it that is not there: all may
    * read and enter them, and this user alone writes them. One that is there is left as it is.
    *
    * @param in the folder of the space that `folder` is made in, which is not made: the space
    *           itself, or a folder that someone else makes and removes, as a computing unit's
    * @return `folder`
    * @throws IllegalArgumentException if `in` is not in the space, or `folder` is not in `in`
    * @throws java.nio.file.NoSuchFileException if `in` is not there
    * @throws java.nio.file.FileAlreadyExistsException if a file or a link is where a folder goes:
    *                                                  through a link, it would be made elsewhere
    */
  def make(folder: Path, in: Path = root): Path = {
    val made = folder.normalize()
    val top = in.normalize()
    require(top.startsWith(root), s"$in is not in the file space at $root.")
    require(made.startsWith(top) && made != top, s"$folder is not in the file space at $top.")
    Iterator.iterate(made)(_.getParent).takeWhile(_ != top).toSeq.reverse.foreach(makeFolder)
    made
  }

  // Removes what a publish that was cut off left in staging, once no publish could still be
  // writing it. Another service may be opening the space too: a file that is gone is left.
  private def clearCutOffWrites(): Unit = {
    val before = Instant.now().minus(LeftAfter)
    Folders
      .names(staging)
      .filter(_.startsWith(PublishPrefix))
      .map(staging.resolve)
      .foreach { left =>
        Try {
          if (Files.getLastModifiedTime(left, NOFOLLOW_LINKS).toInstant.isBefore(before))
            Files.deleteIfExists(left)
        }
      }
  }

  // Whether none of the space's folders holds anything a database's rows could name. What a
  // write that was cut off left in staging is nobody's.
  private def holdsNothing: Boolean =
    Seq(datasets, models, environments, mounts).forall(Folders.names(_).isEmpty) &&
      Folders.names(staging).forall(_.startsWith(PublishPrefix))
}

object FileSpace {
  val Datasets = "datasets"
  val Models = "models"
  val Environments = "environments"
  val Staging = "staging"
  val Mounts = "mounts"

  /** The folders of the space, each made when the space is opened. */
  val Layout: Seq[String] = Seq(Datasets, Models, Environments, Staging, Mounts)

  /** The file at the root that holds the id the space shares with its database. */
  val Mark = ".texera-file-space"

  // What a file being published is named in staging.
  private val PublishPrefix = ".publish-"

  // How old a file a cut-off publish left must be before it is cleared: no publish takes this.
  private val LeftAfter = Duration.ofHours(1)

  // How many bytes of a stream are in memory at once while it is written.
  private val CopiedAtOnce = 1 << 16

  private val ReadOnly = PosixFilePermissions.fromString("r--r--r--")
  private val ReadOnlyFile = PosixFilePermissions.asFileAttribute(ReadOnly)
  private val Folder = PosixFilePermissions.fromString("rwxr-xr-x")

  // Makes one folder, unless it is there. Not through a link: what a folder of the space holds
  // is in the space. Another service may be making it too.
  private def makeFolder(folder: Path): Unit =
    if (!Files.isDirectory(folder, NOFOLLOW_LINKS)) {
      try {
        Files.createDirectory(folder)
        // Whatever rights this process makes its folders with.
        Files.setPosixFilePermissions(folder, Folder)
      } catch {
        case _: FileAlreadyExistsException if Files.isDirectory(folder, NOFOLLOW_LINKS) => ()
      }
    }

  /** What a database says of its file space: the other side of [[FileSpace.tie]]. */
  trait Database {

    /** The id of this database's file space: None for a database that has none yet. */
    def space: Option[String]

    /** Keeps `id` as its file space's unless it has one, and returns the one it has. */
    def claim(id: String): String
  }

  /**
    * The file space in `root`, a folder the deployment mounts for it, with its folders made:
    * the layout is there before anything mounts a folder of it.
    *
    * The folder is checked first, with the short form of the conformance check
    * ([[Conformance.AtStart]]): a service that writes the space refuses to start on a folder it
    * may not write, or on a filesystem that would break what it writes.
    *
    * @throws FileSpaceException if the folder is not there, fails the check, or holds something
    *                            else where a folder of the space goes
    */
  def open(root: Path, posix: Posix = Posix): FileSpace = {
    if (!Files.isDirectory(root))
      throw new FileSpaceException(
        s"The file space's folder $root is not there. It is the folder the deployment mounts " +
          "for the file space (file-space.root)."
      )
    val failed = Conformance.check(root, None, Conformance.AtStart, posix).failed
    if (failed.nonEmpty)
      throw new FileSpaceException(
        s"The folder $root cannot hold the file space: " + failed
          .map { finding =>
            val why = finding.result match {
              case Result.Failed(reason) => s" ($reason)"
              case _                     => ""
            }
            s"${finding.check.says}$why"
          }
          .mkString("; ")
      )
    Layout.foreach { name =>
      val folder = root.resolve(name)
      try makeFolder(folder)
      catch {
        case _: FileAlreadyExistsException =>
          throw new FileSpaceException(
            s"$folder is not a folder: the file space keeps its folders there " +
              s"(${Layout.mkString(", ")})."
          )
      }
    }
    val space = new FileSpace(root)
    space.clearCutOffWrites()
    space
  }
}
