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

package org.apache.texera.service.environment

import com.github.luben.zstd.ZstdOutputStream
import org.apache.commons.compress.archivers.tar.{TarArchiveEntry, TarArchiveOutputStream}
import org.apache.texera.common.python.BuildPlace

import java.io.ByteArrayOutputStream
import java.nio.charset.StandardCharsets.UTF_8
import java.security.MessageDigest
import java.util.{Date, HexFormat}

/** Archives of builds as a builder packs them, for specs: one folder, in tar, in zstd. */
object BuildArchiveFixture {

  /** When each file of a fixture's archive was last written. */
  val Written: Date = Date.from(java.time.Instant.parse("2026-11-03T09:15:30Z"))

  /** What a build holds, by its path in the build's folder: its Python, which may be run. */
  def filesOf(place: String): Seq[(String, String)] =
    Seq(
      "venv/pyvenv.cfg" -> s"made at $place\n",
      "venv/bin/python" -> "#!/bin/sh\nexit 0\n"
    )

  /**
    * The archive of the build at `place`, as its builder packs it: its own folder, the last
    * part of its place, with `files` in it. A file under `bin` may be run.
    */
  def archiveOf(place: String, files: Seq[(String, String)]): Array[Byte] =
    packed(BuildPlace.folderOf(place), files)

  /** An archive of one folder `top`, whatever a build's is called. */
  def packed(top: String, files: Seq[(String, String)]): Array[Byte] = {
    val bytes = new ByteArrayOutputStream()
    val tar = new TarArchiveOutputStream(new ZstdOutputStream(bytes), UTF_8.name)
    tar.setLongFileMode(TarArchiveOutputStream.LONGFILE_POSIX)
    def folder(name: String): Unit = {
      val entry = new TarArchiveEntry(s"$name/")
      entry.setMode(0x1ed) // rwxr-xr-x
      entry.setModTime(Written)
      tar.putArchiveEntry(entry)
      tar.closeArchiveEntry()
    }
    folder(top)
    files
      .flatMap(_._1.split('/').inits.toSeq.drop(1).filter(_.nonEmpty).map(_.mkString("/")))
      .distinct
      .sortBy(_.length)
      .foreach(above => folder(s"$top/$above"))
    files.foreach {
      case (path, text) =>
        val entry = new TarArchiveEntry(s"$top/$path")
        val content = text.getBytes(UTF_8)
        entry.setSize(content.length.toLong)
        entry.setMode(if (path.contains("bin/")) 0x1ed else 0x1a4) // rwxr-xr-x, rw-r--r--
        entry.setModTime(Written)
        tar.putArchiveEntry(entry)
        tar.write(content)
        tar.closeArchiveEntry()
    }
    tar.close()
    bytes.toByteArray
  }

  def sha256Of(bytes: Array[Byte]): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

  /** What the builder says of `archive`, once it uploaded it. */
  def resultOf(archive: Array[Byte], packages: Seq[String] = Seq("numpy==2.1.0")): BuildResult =
    BuildResult("3.12.11", packages, sha256Of(archive), archive.length.toLong)
}
