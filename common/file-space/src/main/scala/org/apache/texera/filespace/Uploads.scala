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

import org.apache.texera.filespace.Conformance.count

import java.io.{IOException, InputStream}
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardOpenOption.{CREATE_NEW, WRITE}
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{Files, Path}
import java.security.MessageDigest
import java.time.Instant
import java.util
import scala.util.{Try, Using}

/** A part of an upload as it was written: how many bytes, and their SHA-256 in hexadecimal. */
final case class UploadedPart(size: Long, sha256: String)

/** An upload that is neither finished nor aborted: its name, and when it was last written. */
final case class UnfinishedUpload(upload: String, written: Instant)

/** Why what was sent is not the upload it was said to be, in a sentence. */
final class UploadException(message: String) extends IOException(message)

/**
  * The uploads of files into the staging of a dataset or of a model (design/file-space.md).
  *
  * An upload is one file in staging, which its parts are written into at their offsets: in
  * whatever order they come, and several at once. A file that is whole is staged at its path,
  * to be in the next version.
  *
  * {{{
  * staging/datasets/<id>/uploads/<upload>   an upload on its way
  * }}}
  *
  * Which parts an upload has is the caller's to know, as its rows say: the file tells how long
  * it is, and not which of its bytes were written. One part is written by one caller at a time.
  *
  * @param folders the datasets of a file space, or its models
  */
final class Uploads(folders: VersionedFolders) {
  import Uploads._

  /**
    * Begins an upload: a file of no bytes, under a name no upload of `id` has.
    *
    * @param upload the upload's name, which the caller makes: the name of one file
    * @throws java.nio.file.FileAlreadyExistsException if `id` has an upload by that name
    * @throws IllegalArgumentException if `upload` is not the name of one file
    */
  def init(id: Int, upload: String): Unit = {
    val file = fileOf(id, upload)
    folders.make(file.getParent)
    // Its owner alone reads what is not published.
    FileChannel.open(file, util.Set.of(CREATE_NEW, WRITE), OwnerOnly).close()
    // Whatever rights this process makes its files with.
    Files.setPosixFilePermissions(file, Owner)
  }

  /**
    * Writes a part of an upload at its offset, and returns once it is on the disk: a part that
    * was written is not lost with the machine. A part that is written again replaces the one
    * that was there. The stream is left open.
    *
    * @param offset where in the file the part begins
    * @param bytes  the part
    * @param size   how many bytes the part has: None for a part that goes to the end of `bytes`
    * @return what was written
    * @throws UploadException if `bytes` ends before `size`, or goes on after it: the part is
    *                         to be sent again
    * @throws java.nio.file.NoSuchFileException if `id` has no upload by that name
    * @throws IllegalArgumentException if `upload` is not the name of one file, or `offset` or
    *                                  `size` is below zero
    */
  def writePart(
      id: Int,
      upload: String,
      offset: Long,
      bytes: InputStream,
      size: Option[Long] = None
  ): UploadedPart = {
    if (offset < 0 || size.exists(_ < 0))
      throw new IllegalArgumentException(
        s"A part has an offset and a size from 0: not $offset and ${size.getOrElse(0L)}."
      )
    val digest = MessageDigest.getInstance("SHA-256")
    // Without making the file: a part that comes after its upload was aborted is refused.
    val written = Using.resource(FileChannel.open(fileOf(id, upload), WRITE)) { channel =>
      val chunk = new Array[Byte](WrittenAtOnce)
      var written = 0L
      var ended = false
      while (!ended && size.forall(written < _)) {
        val wanted = size.map(all => math.min(chunk.length.toLong, all - written).toInt)
        val read = bytes.read(chunk, 0, wanted.getOrElse(chunk.length))
        if (read < 0) ended = true
        else {
          val buffer = ByteBuffer.wrap(chunk, 0, read)
          while (buffer.hasRemaining) channel.write(buffer, offset + written + buffer.position())
          digest.update(chunk, 0, read)
          written += read
        }
      }
      size.foreach { all =>
        if (written < all)
          throw new UploadException(
            s"The part ended after ${count(written)} of its ${count(all)} bytes."
          )
        if (bytes.read() >= 0)
          throw new UploadException(s"The part goes on after its ${count(all)} bytes.")
      }
      channel.force(false)
      written
    }
    UploadedPart(written, VersionManifest.hex(digest.digest()))
  }

  /**
    * How many bytes the upload's file holds: up to the end of the part that was written
    * furthest in it.
    *
    * @throws java.nio.file.NoSuchFileException if `id` has no upload by that name
    */
  def size(id: Int, upload: String): Long = Files.size(fileOf(id, upload))

  /**
    * Ends an upload whose parts were all written: its file is staged at `path`, to be in the
    * next version of `id`, in place of a file staged there before. An upload that is refused
    * is left as it was.
    *
    * As what else changes the staging of `id`, this holds the resource's row meanwhile.
    *
    * @param size how many bytes the file was said to hold
    * @throws UploadException if the file does not hold `size` bytes: a part at its end is
    *                         missing, or one was written past it
    * @throws PathConflictException if a staged file is where `path` needs a folder, or files
    *                               are staged in a folder of that name
    * @throws java.nio.file.NoSuchFileException if `id` has no upload by that name
    * @throws IllegalArgumentException if `path` is not a path in a version, or `upload` is
    *                                  not the name of one file
    */
  def finish(id: Int, upload: String, path: String, size: Long): Unit = {
    val file = fileOf(id, upload)
    val holds = Files.size(file)
    if (holds != size)
      throw new UploadException(
        s"The upload holds ${count(holds)} bytes, and the file was said to hold ${count(size)}."
      )
    folders.stage(id, path, file)
  }

  /**
    * Gives up an upload: what it wrote is removed.
    *
    * @return false when `id` has no upload by that name
    */
  def abort(id: Int, upload: String): Boolean = Files.deleteIfExists(fileOf(id, upload))

  /** The uploads of `id` that are neither finished nor aborted, by name. */
  def list(id: Int): Seq[UnfinishedUpload] = {
    val folder = folders.uploadsOf(id)
    if (!Files.isDirectory(folder, NOFOLLOW_LINKS)) Seq.empty
    else
      Folders
        .names(folder)
        .sorted
        // One that is finished or aborted meanwhile is none.
        .flatMap { upload =>
          Try(Files.getLastModifiedTime(folder.resolve(upload), NOFOLLOW_LINKS).toInstant).toOption
            .map(UnfinishedUpload(upload, _))
        }
  }

  private def fileOf(id: Int, upload: String): Path = {
    if (!Folders.plain(upload))
      throw new IllegalArgumentException(s"An upload has the name of one file: not '$upload'.")
    folders.uploadsOf(id).resolve(upload)
  }
}

object Uploads {

  // How many bytes of a part are in memory at once.
  private val WrittenAtOnce = 1 << 16

  private val Owner = PosixFilePermissions.fromString("rw-------")
  private val OwnerOnly = PosixFilePermissions.asFileAttribute(Owner)
}
