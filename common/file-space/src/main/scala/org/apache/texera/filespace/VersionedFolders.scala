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

import org.apache.texera.filespace.StagedChange.{Added, Changed, Removed}

import java.io.IOException
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption.{ATOMIC_MOVE, REPLACE_EXISTING}
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{
  DirectoryNotEmptyException,
  FileAlreadyExistsException,
  Files,
  NoSuchFileException,
  NotDirectoryException,
  Path
}
import java.time.Instant
import java.util.UUID
import scala.util.Try

/**
  * A change that waits to be part of the next version of a dataset or of a model.
  *
  * @param path   the file's path in the version
  * @param change whether the next version adds the file, changes it, or leaves it out
  * @param size   the bytes of the file as staged, or of the file that is left out
  */
final case class StagedChange(path: String, change: StagedChange.Kind, size: Option[Long])

object StagedChange {

  /** What a staged change does to a file, with the word an API says it by. */
  sealed abstract class Kind(val name: String)

  /** The latest version has no file at the path. */
  case object Added extends Kind("added")

  /** The latest version has another file at the path. */
  case object Changed extends Kind("changed")

  /** The latest version has the file, and the next one does not. */
  case object Removed extends Kind("removed")
}

/** A file where a version needs a folder, or a folder where it needs a file: which, in a sentence. */
final class PathConflictException(message: String) extends IOException(message)

/**
  * The datasets of a file space, or its models: each a resource whose versions are folders
  * (design/file-space.md).
  *
  * {{{
  * datasets/<id>/<version>/...          a published version, which never changes
  * datasets/<id>/<version>.json         its manifest, written last
  * staging/datasets/<id>/files/...      the files staged for the next version
  * staging/datasets/<id>/removed/...    one mark for each file the next version leaves out
  * staging/datasets/<id>/uploads/...    the uploads on their way ([[Uploads]])
  * }}}
  *
  * A version is built from the one before it and from what is staged: a hard link for each
  * file it keeps, so a file that does not change is stored once, and a hard link for each
  * staged file. No folder is renamed into place: what makes a version exist is its row in the
  * catalog, which the caller writes once [[publish]] has returned. Until then no reader is
  * told of the folder.
  *
  * What changes a resource's staging, and what publishes it, must not run at once for one
  * resource: the caller holds the resource's row meanwhile. What only reads may run beside
  * them ([[staged]], [[manifest]]).
  *
  * @param kind    `datasets` or `models`
  * @param threads how many threads write a version's files at once, one to a folder
  */
final class VersionedFolders(
    space: FileSpace,
    val kind: String,
    posix: Posix = Posix,
    threads: Int = ByFolder.Threads
) {
  import VersionedFolders._

  if (!VersionPlace.Kinds.contains(kind))
    throw new IllegalArgumentException(
      s"Versions are folders of ${VersionPlace.Kinds.toSeq.sorted.mkString(" or of ")}: not of '$kind'."
    )

  private val versions = space.root.resolve(kind)
  private val staging = space.staging.resolve(kind)

  // ---- reading ----

  /**
    * The resources that have a folder here, of versions or of staging, in order: one that has
    * no row is what a deleted resource left.
    */
  def all: Seq[Int] = (Folders.numbered(versions) ++ Folders.numbered(staging)).distinct.sorted

  /** The folder of a version. */
  def folderOf(id: Int, version: Int): Path = VersionPlace(kind, id, version).in(space.root)

  /**
    * The manifest of a version: beside its folder, so that the folder holds the version's files
    * and nothing else.
    */
  def manifestOf(id: Int, version: Int): Path =
    folderOf(id, version).resolveSibling(s"$version.json")

  /**
    * What a version holds, as its manifest says: None for a version that was not published.
    *
    * @throws IOException if what is there is not a manifest
    */
  def manifest(id: Int, version: Int): Option[VersionManifest] =
    try Some(VersionManifest.parse(Files.readAllBytes(manifestOf(id, version))))
    catch { case _: NoSuchFileException => None }

  /**
    * A file of a version, by its path in it.
    *
    * @throws IllegalArgumentException if `path` is not a path in the version
    */
  def fileOf(id: Int, version: Int, path: String): Path =
    VersionPlace(kind, id, version).file(space.root, path)

  // ---- staging ----

  /**
    * Stages `file` as `path` of the next version of `id`. The file is moved: it is in the space
    * already, whole, as an upload leaves it. A file staged at that path before is replaced, and
    * a removal of that path is lifted.
    *
    * @throws IllegalArgumentException if `path` is not a path in a version
    * @throws PathConflictException if a staged file is where `path` needs a folder, or files
    *                               are staged in a folder of that name
    */
  def stage(id: Int, path: String, file: Path): Unit = {
    val names = VersionPlace.names(path)
    val folder = names.init.foldLeft(filesOf(id))(_.resolve(_))
    val staged = folder.resolve(names.last)
    try space.make(folder)
    catch {
      case _: FileAlreadyExistsException =>
        val above =
          names.inits.map(_.mkString("/")).find(taken => taken.nonEmpty && isFile(under(id, taken)))
        throw new PathConflictException(
          s"'${above.getOrElse(names.init.mkString("/"))}' is staged as a file, and '$path' needs " +
            "a folder of that name. Take one of them back."
        )
    }
    if (Files.isDirectory(staged, NOFOLLOW_LINKS))
      throw new PathConflictException(
        s"Files are staged in the folder '$path', so no file can be '$path'. Take one of them back."
      )
    // Staging is read by the service that writes it and by nothing else: the file that was
    // there is replaced in one step, and nothing has it open that could not open it again.
    Files.move(file, staged, ATOMIC_MOVE, REPLACE_EXISTING)
    Files.deleteIfExists(markOf(id, path))
  }

  /**
    * Leaves `path` out of the next version of `id`: a file staged there is taken out of
    * staging, and a file the latest version has there is marked as removed.
    *
    * @param latest the latest version of `id`, if it has one
    * @return false when neither was there, and nothing was done
    * @throws IllegalArgumentException if `path` is not a path in a version
    */
  def remove(id: Int, path: String, latest: Option[Int]): Boolean = {
    VersionPlace.names(path)
    val staged = takeBack(id, path)
    val published = latest.exists(version => isFile(fileOf(id, version, path)))
    if (published) {
      // Under another name first: a mark that is there holds its path.
      val folder = space.make(removalsOf(id))
      val written = folder.resolve(s".${UUID.randomUUID()}")
      Files.write(written, path.getBytes(UTF_8))
      Files.move(written, markOf(id, path), ATOMIC_MOVE, REPLACE_EXISTING)
    }
    staged || published
  }

  /**
    * Takes back what is staged for `path`: the file staged there, and the removal of the
    * latest version's file. The next version then has what the latest one has there.
    *
    * @return false when nothing was staged for `path`
    * @throws IllegalArgumentException if `path` is not a path in a version
    */
  def unstage(id: Int, path: String): Boolean = {
    VersionPlace.names(path)
    val staged = takeBack(id, path)
    val removal = Files.deleteIfExists(markOf(id, path))
    staged || removal
  }

  /**
    * What the next version of `id` would change of the latest one, by path.
    *
    * A staged file that is the latest version's own file is no change, and neither is a
    * removal of a file the latest version does not have: both are what [[settle]] had yet to
    * clear when the service stopped.
    *
    * This only reads, and may run while the staging changes: a change that comes or goes
    * meanwhile is in the answer, or is not.
    *
    * @param latest the latest version of `id`, if it has one
    */
  def staged(id: Int, latest: Option[Int]): Seq[StagedChange] = {
    val files = paths(filesOf(id))
    val waiting = files.flatMap { path =>
      val staged = under(id, path)
      val change = latest.map(fileOf(id, _, path)).filter(isFile) match {
        case Some(published) if same(staged, published) => None
        case Some(_)                                    => Some(Changed)
        case None                                       => Some(Added)
      }
      // A file that was taken back meanwhile is no longer staged.
      change.flatMap(kind => sizeOf(staged).map(size => StagedChange(path, kind, Some(size))))
    }
    val removed = (marks(id).map(_._2).toSet -- files).toSeq.flatMap { path =>
      latest
        .map(fileOf(id, _, path))
        .flatMap(sizeOf)
        .map(size => StagedChange(path, Removed, Some(size)))
    }
    (waiting ++ removed).sortBy(_.path)
  }

  /** When what is staged for `path` was written: None when nothing is staged for it. */
  def stagedAt(id: Int, path: String): Option[Instant] = {
    VersionPlace.names(path)
    Seq(under(id, path), markOf(id, path))
      .find(isFile)
      .map(Files.getLastModifiedTime(_, NOFOLLOW_LINKS).toInstant)
  }

  // ---- publishing ----

  /**
    * Builds the folder of `version` of `id`, and writes its manifest: the files of the version
    * before it that were neither removed nor staged again, and the staged files, each a hard
    * link. Its new files are read-only from here on.
    *
    * The version exists once the caller has written its row. Staging is left as it is until
    * then: [[settle]] clears it after. A folder or a manifest that is there under this number
    * is what a publish that was cut off left, as no row names it, and is cleared first. When
    * this fails, nothing of the version is left.
    *
    * @param previous the version before, which the new one is built on: None for the first
    * @param version  the new version's number, which no row has yet
    * @return what the version holds
    * @throws PathConflictException if a file is where the version needs a folder
    * @throws NoSuchFileException if `previous` has no manifest
    */
  def publish(id: Int, previous: Option[Int], version: Int): VersionManifest = {
    val target = folderOf(id, version)
    val before = previous
      .map(number =>
        manifest(id, number).getOrElse(
          throw new NoSuchFileException(manifestOf(id, number).toString)
        )
      )
      .map(_.files.map(file => file.path -> file).toMap)
      .getOrElse(Map.empty)
    val staged = paths(filesOf(id))
    val removed = marks(id).map(_._2).toSet
    val kept = (before -- removed -- staged).values.toSeq
    refuseAFileWhereAFolderGoes(kept.map(_.path) ++ staged)

    clear(id, version)
    try {
      space.make(target)
      val entries =
        kept.map { file =>
          val from = fileOf(id, previous.get, file.path)
          Entry(file.path, VersionPlace.under(target, file.path), from, Some(file))
        } ++ staged.map { path =>
          val file = under(id, path)
          // The file of the version before, which a publish that was not settled left staged.
          val known = before.get(path).filter(_ => same(file, fileOf(id, previous.get, path)))
          Entry(path, VersionPlace.under(target, path), file, known)
        }
      entries.map(_.name.getParent).distinct.foreach(space.make(_))
      ByFolder.map(entries.groupBy(_.name.getParent).values.toSeq, threads) { entry =>
        // A copy, where the file has as many names as its filesystem lets one have.
        space.link(entry.name, entry.file, posix)
        if (entry.known.isEmpty) Files.setPosixFilePermissions(entry.name, ReadOnly)
      }
      // A new file is read once, for its digest: each on its own, as reading is not writing.
      val added = ByFolder
        .map(entries.filter(_.known.isEmpty).map(Seq(_)), threads) { entry =>
          VersionFile(entry.path, Files.size(entry.name), VersionManifest.sha256(entry.name))
        }
        .flatten
      // On the disk before the manifest says the version is whole.
      Folders.settle(target)
      val manifest = VersionManifest(entries.flatMap(_.known) ++ added)
      if (!space.publish(manifestOf(id, version), manifest.bytes))
        throw new FileAlreadyExistsException(manifestOf(id, version).toString)
      manifest
    } catch {
      case failure: Throwable =>
        Try(clear(id, version))
        throw failure
    }
  }

  /**
    * Clears from the staging of `id` what `version` took, once the version's row is written:
    * the staged files that are the version's own, and the removals of files it does not have.
    * What was staged after the version was built is left. As what stages a file, this holds the
    * resource's row meanwhile: a folder it leaves empty is removed.
    */
  def settle(id: Int, version: Int): Unit = {
    val staged = paths(filesOf(id)).groupBy(path => under(id, path).getParent).values.toSeq
    ByFolder.map(staged, threads) { path =>
      if (same(under(id, path), fileOf(id, version, path))) takeBack(id, path)
    }
    marks(id).foreach {
      case (mark, path) => if (!isFile(fileOf(id, version, path))) Files.deleteIfExists(mark)
    }
  }

  /** Removes every version of `id`, and what is staged for it. One that has none is left as it is. */
  def delete(id: Int): Unit = {
    Folders.remove(versions.resolve(positive(id)))
    Folders.remove(stagingOf(id))
  }

  // ---- where things are ----

  private def stagingOf(id: Int): Path = staging.resolve(positive(id))
  private def filesOf(id: Int): Path = stagingOf(id).resolve(StagedFiles)
  private def removalsOf(id: Int): Path = stagingOf(id).resolve(Removals)

  /** Where the uploads of `id` are written, before a file is staged ([[Uploads]]). */
  private[filespace] def uploadsOf(id: Int): Path = stagingOf(id).resolve(UploadsFolder)

  /** Makes a folder of the space, with those above it. */
  private[filespace] def make(folder: Path): Path = space.make(folder)

  // The staged file at a path.
  private def under(id: Int, path: String): Path = VersionPlace.under(filesOf(id), path)

  // The mark of a path's removal. Marks are one flat folder, named by a digest of the path:
  // a path that was a file in one version may be a folder in the next, and a mark of each
  // must be able to wait.
  private def markOf(id: Int, path: String): Path =
    removalsOf(id).resolve(VersionManifest.sha256(path.getBytes(UTF_8)))

  // The marks of `id`: each with the path it leaves out.
  private def marks(id: Int): Seq[(Path, String)] = {
    val folder = removalsOf(id)
    namesIn(folder).filter(_.matches(MarkName)).flatMap { name =>
      val mark = folder.resolve(name)
      Try(new String(Files.readAllBytes(mark), UTF_8)).toOption
        .filter(path => Try(VersionPlace.names(path)).isSuccess)
        .map(mark -> _)
    }
  }

  // Takes the file staged at a path out of staging, and the folders it leaves empty with it.
  private def takeBack(id: Int, path: String): Boolean = {
    val top = filesOf(id)
    val staged = under(id, path)
    val there = isFile(staged) && Files.deleteIfExists(staged)
    if (there)
      Iterator
        .iterate(staged.getParent)(_.getParent)
        .takeWhile(_ != top)
        .takeWhile(folder =>
          try { Files.delete(folder); true }
          catch { case _: DirectoryNotEmptyException | _: NoSuchFileException => false }
        )
        .foreach(_ => ())
    there
  }

  // Removes what is under a version's number: its folder and its manifest.
  private def clear(id: Int, version: Int): Unit = {
    Folders.remove(folderOf(id, version))
    Files.deleteIfExists(manifestOf(id, version))
  }

  private def refuseAFileWhereAFolderGoes(files: Seq[String]): Unit = {
    val folders = files.flatMap { path =>
      val names = path.split("/")
      (1 until names.length).map(names.take(_).mkString("/"))
    }.toSet
    files.find(folders).foreach { file =>
      val needs = files.find(_.startsWith(s"$file/")).getOrElse(s"$file/")
      throw new PathConflictException(
        s"'$file' is a file, and '$needs' needs a folder of that name. Remove one of them."
      )
    }
  }

  private def same(one: Path, other: Path): Boolean =
    try posix.sameFile(one, other)
    catch { case _: IOException => false }
}

object VersionedFolders {

  /** The datasets of `space`. */
  def datasets(space: FileSpace): VersionedFolders = new VersionedFolders(space, FileSpace.Datasets)

  /** The models of `space`. */
  def models(space: FileSpace): VersionedFolders = new VersionedFolders(space, FileSpace.Models)

  // One file of a version that is being built: its path, its name in the version's folder, the
  // file it is one more name of, and what is known of it when it is the file of the version
  // before.
  private final case class Entry(path: String, name: Path, file: Path, known: Option[VersionFile])

  private val StagedFiles = "files"
  private val Removals = "removed"
  private val UploadsFolder = "uploads"

  // The name of a mark: the SHA-256 of its path.
  private val MarkName = "[0-9a-f]{64}"

  private val ReadOnly = PosixFilePermissions.fromString("r--r--r--")

  private def isFile(path: Path): Boolean = Files.isRegularFile(path, NOFOLLOW_LINKS)

  // How many bytes a file holds: None for what is no file, or is one no longer.
  private def sizeOf(path: Path): Option[Long] =
    if (isFile(path)) Try(Files.size(path)).toOption else None

  // The names in a folder: none for one that is not there, or is there no longer.
  private def namesIn(folder: Path): Seq[String] =
    if (!Files.isDirectory(folder, NOFOLLOW_LINKS)) Seq.empty
    else
      try Folders.names(folder)
      catch { case _: NoSuchFileException | _: NotDirectoryException => Seq.empty }

  private def positive(id: Int): String = {
    if (id < 1)
      throw new IllegalArgumentException(s"A dataset's or a model's id is from 1: not $id.")
    id.toString
  }

  // The paths of the files under a folder, each from the folder. No link is followed.
  private def paths(folder: Path): Seq[String] = {
    def under(folder: Path, prefix: String): Seq[String] =
      namesIn(folder).flatMap { name =>
        val path = folder.resolve(name)
        if (Files.isDirectory(path, NOFOLLOW_LINKS)) under(path, s"$prefix$name/")
        else if (isFile(path)) Seq(s"$prefix$name")
        else Seq.empty
      }
    under(folder, "")
  }
}
