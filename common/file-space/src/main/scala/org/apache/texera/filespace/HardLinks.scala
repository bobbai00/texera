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

import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.{
  DirectoryNotEmptyException,
  FileAlreadyExistsException,
  Files,
  NoSuchFileException,
  Path
}
import scala.annotation.tailrec

/**
  * Attaches by hard links: a file that a unit is given is one more name, in the unit's folder,
  * of the file in the version's folder. No byte is copied, so giving a unit a version costs
  * time for each file and none for their size, and the unit reads the version's own files.
  *
  * A filesystem lets one file have only so many names: a file that has them all is given as a
  * copy ([[FileSpace.link]]).
  *
  * @param threads how many threads link at once, one to a folder
  */
final class HardLinks(space: FileSpace, threads: Int = ByFolder.Threads, posix: Posix = Posix)
    extends Attacher {

  private val units = new UnitFolders(space)

  override def attach(unit: Int, version: VersionPlace, files: Option[Seq[String]]): Unit = {
    val folder = units.folderOf(unit)
    if (!Files.isDirectory(folder, NOFOLLOW_LINKS))
      throw new NoSuchFileException(
        folder.toString,
        null,
        s"computing unit $unit has no folder in the file space"
      )
    val versions = new VersionedFolders(space, version.kind)
    def notPublished =
      new NoSuchFileException(version.in(space.root).toString, null, s"$version was not published")
    val paths = files match {
      case None =>
        versions
          .manifest(version.id, version.version)
          .getOrElse(throw notPublished)
          .files
          .map(_.path)
      case Some(asked) =>
        val manifest = versions.manifestOf(version.id, version.version)
        if (!Files.isRegularFile(manifest, NOFOLLOW_LINKS)) throw notPublished
        asked.distinct.map { path =>
          val file = version.file(space.root, path)
          if (!Files.isRegularFile(file, NOFOLLOW_LINKS))
            throw new NoSuchFileException(file.toString, null, s"$version has no file '$path'")
          path
        }
    }

    val to = madeIn(folder, version.in(folder))
    val names = paths.map(path => VersionPlace.under(to, path) -> version.file(space.root, path))
    names.map(_._1.getParent).distinct.foreach(space.make(_, in = folder))
    ByFolder.map(names.groupBy(_._1.getParent).values.toSeq, threads) {
      case (name, file) =>
        // A name that is taken is the file: a version never changes.
        try space.link(name, file, posix)
        catch { case _: FileAlreadyExistsException => false }
    }
  }

  // Makes the folder of a version in a unit's folder, which is not made here: a unit that
  // ended has none. A detach of another version takes the folders it leaves empty, its
  // resource's and its kind's, and may take one as this makes the folder under it: then it is
  // made again. Once the version's folder is there, none above it is empty.
  @tailrec
  private def madeIn(folder: Path, made: Path, tries: Int = HardLinks.MakeTries): Path = {
    val there =
      try Some(space.make(made, in = folder))
      catch {
        // What still stands in the way after so many tries is no detach: it is thrown. So is
        // what a unit that has no folder is refused with.
        case _: NoSuchFileException | _: FileAlreadyExistsException
            if tries > 1 && Files.isDirectory(folder, NOFOLLOW_LINKS) =>
          None
      }
    there match {
      case Some(path) => path
      case None       => madeIn(folder, made, tries - 1)
    }
  }

  override def detach(unit: Int, version: VersionPlace): Unit = {
    val from = version.in(units.folderOf(unit))
    Folders.remove(from)
    // With the folders it leaves empty: its resource's, then its kind's.
    Seq(from.getParent, from.getParent.getParent).takeWhile { left =>
      try {
        Files.delete(left)
        true
      } catch { case _: DirectoryNotEmptyException | _: NoSuchFileException => false }
    }
  }

  override def attached(unit: Int): Seq[VersionPlace] = {
    val folder = units.folderOf(unit)
    for {
      kind <- VersionPlace.Kinds.toSeq.sorted
      id <- Folders.numbered(folder.resolve(kind))
      version <- Folders.numbered(folder.resolve(kind).resolve(id.toString))
    } yield VersionPlace(kind, id, version)
  }
}

object HardLinks {

  // How often the folder of a version is made in a unit's folder before what stands in the way
  // is taken for more than a detach of another version.
  private val MakeTries = 100
}
