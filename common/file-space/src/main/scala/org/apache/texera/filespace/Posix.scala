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

import java.io.{IOException, InputStream}
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardCopyOption.{ATOMIC_MOVE, REPLACE_EXISTING}
import java.nio.file.StandardOpenOption.{CREATE, READ, WRITE}
import java.nio.file.attribute.{FileTime, PosixFilePermissions}
import java.nio.file.{Files, Path}
import java.time.Instant
import java.util.concurrent.TimeUnit
import scala.annotation.tailrec
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * The calls the conformance check makes on a filesystem, each through `java.nio.file` as the
  * rest of the file space makes it. The check takes one of these so that a spec can stand in a
  * filesystem that gets one call wrong; everything else uses the [[Posix]] object.
  */
trait Posix {

  /** `mkdir`: one folder, in a folder that is there. */
  def makeFolder(folder: Path): Unit = Files.createDirectory(folder)

  def isFolder(path: Path): Boolean = Files.isDirectory(path, NOFOLLOW_LINKS)

  /** The names in a folder. */
  def names(folder: Path): Seq[String] =
    Using.resource(Files.newDirectoryStream(folder))(_.asScala.map(_.getFileName.toString).toList)

  /** Whether the name is there, a symbolic link counting as itself. */
  def exists(path: Path): Boolean = Files.exists(path, NOFOLLOW_LINKS)

  /** `unlink`, or `rmdir` for a folder. */
  def remove(path: Path): Unit = Files.delete(path)

  /** The whole file, made or replaced. */
  def write(file: Path, bytes: Array[Byte]): Unit = Files.write(file, bytes)

  /** `pwrite`: these bytes at this offset of a file, which is made when it is not there. */
  def writeAt(file: Path, offset: Long, bytes: Array[Byte]): Unit =
    Using.resource(FileChannel.open(file, CREATE, WRITE)) { channel =>
      val buffer = ByteBuffer.wrap(bytes)
      @tailrec def from(at: Long): Unit =
        if (buffer.hasRemaining) from(at + channel.write(buffer, at))
      from(offset)
    }

  def read(file: Path): Array[Byte] = Files.readAllBytes(file)

  /** `pread`: up to `length` bytes from this offset, fewer when the file ends first. */
  def readAt(file: Path, offset: Long, length: Int): Array[Byte] =
    Using.resource(FileChannel.open(file, READ)) { channel =>
      val buffer = ByteBuffer.allocate(length)
      @tailrec def from(at: Long): Unit =
        if (buffer.hasRemaining) {
          val read = channel.read(buffer, at)
          if (read > 0) from(at + read)
        }
      from(offset)
      java.util.Arrays.copyOf(buffer.array(), buffer.position())
    }

  /** The file, held open until the stream is closed. */
  def open(file: Path): InputStream = Files.newInputStream(file)

  def size(file: Path): Long = Files.size(file)

  /** `fsync` of a file or of a folder. */
  def sync(path: Path): Unit =
    Using.resource(FileChannel.open(path, if (isFolder(path)) READ else WRITE))(_.force(true))

  /** `link`: one more name for a file. */
  def link(name: Path, file: Path): Unit = Files.createLink(name, file)

  /** How many names the file has. */
  def links(file: Path): Int = Files.getAttribute(file, "unix:nlink").asInstanceOf[Int]

  def sameFile(one: Path, other: Path): Boolean = Files.isSameFile(one, other)

  /** `symlink`: the target is kept as it is written, whether or not it leads anywhere. */
  def symlink(name: Path, target: String): Unit =
    Files.createSymbolicLink(name, name.getFileSystem.getPath(target))

  /** `readlink` */
  def target(name: Path): String = Files.readSymbolicLink(name).toString

  /** The mode as `ls` writes it, such as `rw-r--r--`. */
  def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path, NOFOLLOW_LINKS))

  def setMode(path: Path, mode: String): Unit =
    Files.setPosixFilePermissions(path, PosixFilePermissions.fromString(mode))

  def modified(path: Path): Instant = Files.getLastModifiedTime(path, NOFOLLOW_LINKS).toInstant

  def setModified(path: Path, time: Instant): Unit =
    Files.setLastModifiedTime(path, FileTime.from(time))

  /** `rename`: `to` is replaced in one step, so a reader finds the old file or the new one. */
  def rename(from: Path, to: Path): Unit = Files.move(from, to, ATOMIC_MOVE, REPLACE_EXISTING)

  /** Runs a program with no arguments, and gives how it ended and what it wrote. */
  def run(program: Path): (Int, String) = {
    val process = new ProcessBuilder(program.toString).redirectErrorStream(true).start()
    try {
      process.getOutputStream.close()
      val output = new String(process.getInputStream.readAllBytes(), UTF_8)
      if (!process.waitFor(Posix.ProgramEndsWithinSeconds, TimeUnit.SECONDS))
        throw new IOException(s"$program did not end")
      (process.exitValue(), output)
    } finally process.destroyForcibly()
  }

  /** Whether this process is the superuser, whose writes no mode refuses. */
  def superuser: Boolean = System.getProperty("user.name") == "root"
}

/** The filesystem as it is. */
object Posix extends Posix {
  private val ProgramEndsWithinSeconds = 10L
}
