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

import java.io.IOException
import java.nio.channels.FileChannel
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.StandardOpenOption.READ
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{AccessDeniedException, Files, LinkOption, NoSuchFileException, Path}
import java.util.concurrent.TimeUnit
import scala.jdk.CollectionConverters._
import scala.util.{Try, Using}

/** Folders of the file space, handled without following a link out of them. */
object Folders {

  private val Writable = PosixFilePermissions.fromString("rwx------")

  // How the filesystem that holds a path is asked to write all it holds: syncfs.
  private val Sync = Seq("sync", "-f")

  // More than a filesystem takes to write the largest build: one that takes longer is stuck.
  private val SyncEndsWithinMinutes = 30L

  /** Whether `name` is the name of one file or folder, which is no way out of the folder it is in. */
  def plain(name: String): Boolean =
    name != null && name.nonEmpty && name != "." && name != ".." &&
      name.indexOf(0) < 0 && name.indexOf('/') < 0

  /** The names in `folder`. */
  def names(folder: Path): Seq[String] =
    Using.resource(Files.newDirectoryStream(folder))(_.asScala.map(_.getFileName.toString).toList)

  /**
    * The folders in `folder` that a number from 1 names, as the space names the folders of
    * resources, versions and units: in order. None where `folder` is not there.
    */
  def numbered(folder: Path): Seq[Int] =
    Try(names(folder))
      .getOrElse(Seq.empty)
      .filter(_.matches("[1-9][0-9]{0,9}"))
      .flatMap(name => name.toLongOption.filter(_ <= Int.MaxValue).map(_.toInt))
      .filter(number =>
        Files.isDirectory(folder.resolve(number.toString), LinkOption.NOFOLLOW_LINKS)
      )
      .sorted

  /**
    * Removes `top` and all under it, the folders that cannot be written or listed too. No link
    * is followed: a link is removed, and what it leads to is left. A path that is not there is
    * left as it is.
    *
    * Nothing else may write under `top` meanwhile: a folder changed for a link between the
    * look and the listing would be followed.
    */
  def remove(top: Path): Unit =
    if (Files.isDirectory(top, LinkOption.NOFOLLOW_LINKS)) {
      // What is in a folder is listed, and removed, by the rights of the folder.
      Files.setPosixFilePermissions(top, Writable)
      names(top).foreach(name => remove(top.resolve(name)))
      Files.delete(top)
    } else {
      Files.deleteIfExists(top)
    }

  /**
    * Returns once what is under `folder` is on the disk, where a loss of power leaves it whole.
    * The filesystem that holds the folder is asked to write all it holds, once: for the 16,000
    * files of a build that took 0.15 s on a disk, where an `fsync` of each file took 34 s. On a
    * machine that has no program to ask with, each file and folder under `folder` is synced,
    * and no link is followed.
    *
    * @param sync the program that asks, which is given the folder: `sync -f`
    * @throws IOException if the filesystem could not write what it holds, or `folder` is not there
    */
  def settle(folder: Path, sync: Seq[String] = Sync): Unit = {
    if (!Files.isDirectory(folder, LinkOption.NOFOLLOW_LINKS))
      throw new NoSuchFileException(folder.toString)
    val said = Files.createTempFile("file-space-sync-", ".txt")
    try {
      val asking =
        try Some(
          new ProcessBuilder((sync :+ folder.toString).asJava)
            .redirectErrorStream(true)
            .redirectOutput(said.toFile)
            .start()
        )
        catch { case _: IOException => None }
      asking match {
        case None => syncEach(folder)
        case Some(process) =>
          try {
            process.getOutputStream.close()
            if (!process.waitFor(SyncEndsWithinMinutes, TimeUnit.MINUTES))
              throw new IOException(
                s"The filesystem that holds $folder did not write what it holds within " +
                  s"$SyncEndsWithinMinutes minutes."
              )
            if (process.exitValue() != 0)
              throw new IOException(
                s"The filesystem that holds $folder could not write what it holds: " +
                  new String(Files.readAllBytes(said), UTF_8).trim
              )
          } finally process.destroyForcibly()
      }
    } finally Files.deleteIfExists(said)
  }

  // An fsync of each file and folder under `path`, itself included. What its owner may not
  // open is left: nothing reads it either.
  private def syncEach(path: Path): Unit =
    if (!Files.isSymbolicLink(path)) {
      val folder = Files.isDirectory(path, LinkOption.NOFOLLOW_LINKS)
      try {
        if (folder) names(path).foreach(name => syncEach(path.resolve(name)))
        if (folder || Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS))
          Using.resource(FileChannel.open(path, READ))(_.force(true))
      } catch { case _: AccessDeniedException => () }
    }
}
