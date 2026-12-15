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

import com.fasterxml.jackson.core.JsonProcessingException
import com.fasterxml.jackson.databind.node.JsonNodeFactory
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}

import java.io.IOException
import java.nio.file.{Files, Path}
import java.security.MessageDigest
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * One file of a version.
  *
  * @param path   its path in the version, such as `raw/visits.csv`
  * @param size   how many bytes it holds
  * @param sha256 the SHA-256 of its bytes, in hexadecimal
  */
final case class VersionFile(path: String, size: Long, sha256: String)

/**
  * What a version of a dataset or of a model holds: its files, by path. It is written beside
  * the version's folder once the folder is whole, so a version that has one is whole.
  */
final class VersionManifest private (val files: Seq[VersionFile]) {

  /** How many bytes the version's files hold together. */
  def size: Long = files.map(_.size).sum

  /** The manifest as it is written: the same bytes for the same files. */
  lazy val bytes: Array[Byte] = {
    val nodes = JsonNodeFactory.instance
    val listed = nodes.arrayNode()
    files.foreach { file =>
      listed.add(
        nodes.objectNode().put("path", file.path).put("size", file.size).put("sha256", file.sha256)
      )
    }
    val manifest = nodes.objectNode().put("format", VersionManifest.Format)
    manifest.set[JsonNode]("files", listed)
    VersionManifest.mapper.writeValueAsBytes(manifest)
  }

  /** What says which version this is by what it holds: the SHA-256 of [[bytes]]. */
  lazy val digest: String = VersionManifest.sha256(bytes)

  override def equals(other: Any): Boolean =
    other match {
      case manifest: VersionManifest => manifest.files == files
      case _                         => false
    }

  override def hashCode(): Int = files.hashCode()

  override def toString: String = s"VersionManifest(${files.mkString(", ")})"
}

object VersionManifest {

  /** The format of a manifest, which a reader checks: one it does not know is refused. */
  val Format = 1

  private val mapper = new ObjectMapper()

  private val Sha256 = "[0-9a-f]{64}"

  /**
    * The manifest of these files, which it keeps by path.
    *
    * @throws IllegalArgumentException if a path is not a path in a version, or is there twice,
    *                                  or a size or a digest is not one
    */
  def apply(files: Seq[VersionFile]): VersionManifest = {
    files.foreach { file =>
      VersionPlace.names(file.path)
      if (file.size < 0 || file.sha256 == null || !file.sha256.matches(Sha256))
        throw new IllegalArgumentException(
          s"'${file.path}' has a size from 0 and a SHA-256 of 64 hexadecimal digits: not " +
            s"${file.size} and '${file.sha256}'."
        )
    }
    val twice =
      files.groupBy(_.path).collectFirst { case (path, several) if several.size > 1 => path }
    twice.foreach(path =>
      throw new IllegalArgumentException(s"A version has '$path' once: not twice.")
    )
    new VersionManifest(files.sortBy(_.path))
  }

  /**
    * Reads a manifest as [[VersionManifest.bytes]] wrote it.
    *
    * @throws IOException if the bytes are not a manifest of this format
    */
  def parse(bytes: Array[Byte]): VersionManifest =
    try {
      val manifest = mapper.readTree(bytes)
      if (manifest == null || !manifest.isObject)
        throw new IOException("A version's manifest is an object.")
      if (!manifest.path("format").isInt || manifest.path("format").asInt() != Format)
        throw new IOException(
          s"A version's manifest is of format $Format: not ${manifest.path("format")}."
        )
      if (!manifest.path("files").isArray)
        throw new IOException("A version's manifest lists the version's files.")
      apply(
        manifest
          .path("files")
          .elements()
          .asScala
          .toSeq
          .map { file =>
            if (
              !file.path("path").isTextual || !file.path("size").isIntegralNumber || !file
                .path("sha256")
                .isTextual
            )
              throw new IOException(
                s"A version's manifest says a file's path, size and SHA-256: not $file."
              )
            VersionFile(
              file.path("path").asText(),
              file.path("size").asLong(),
              file.path("sha256").asText()
            )
          }
      )
    } catch {
      case notJson: JsonProcessingException =>
        throw new IOException(
          s"A version's manifest could not be read: ${notJson.getOriginalMessage}",
          notJson
        )
      case wrong: IllegalArgumentException =>
        throw new IOException(s"A version's manifest could not be read: ${wrong.getMessage}", wrong)
    }

  /** The SHA-256 of `bytes`, in hexadecimal. */
  def sha256(bytes: Array[Byte]): String = hex(MessageDigest.getInstance("SHA-256").digest(bytes))

  /** The SHA-256 of what `file` holds, in hexadecimal. */
  def sha256(file: Path): String = {
    val digest = MessageDigest.getInstance("SHA-256")
    Using.resource(Files.newInputStream(file)) { in =>
      val buffer = new Array[Byte](1 << 16)
      Iterator.continually(in.read(buffer)).takeWhile(_ != -1).foreach(digest.update(buffer, 0, _))
    }
    hex(digest.digest())
  }

  /** Bytes in hexadecimal, two lower-case digits for each. */
  def hex(bytes: Array[Byte]): String = bytes.map(byte => f"${byte & 0xff}%02x").mkString
}
