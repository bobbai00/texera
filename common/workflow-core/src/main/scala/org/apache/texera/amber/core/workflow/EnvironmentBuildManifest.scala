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

package org.apache.texera.amber.core.workflow

import com.fasterxml.jackson.databind.JsonNode
import org.apache.texera.amber.util.JSONUtils.objectMapper

import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * What came of a build, as the computing-unit manager writes it into the file space, beside the
  * build's folder ([[EnvironmentBuildManifest.fileOf]]), once the build is unpacked there or has
  * failed. It is written last and once, so a computing unit runs a build whose manifest says it
  * is made, and waits for one that has none: a unit reads no database, and mounts the folder of
  * environments read-only.
  */
sealed trait EnvironmentBuildManifest extends Product with Serializable

object EnvironmentBuildManifest {

  /**
    * The build is made: its archive's digest and size, its Python's full version, and every
    * package a worker on it imports, those of the builds under it included.
    */
  final case class Made(sha256: String, bytes: Long, python: String, packages: Seq[String])
      extends EnvironmentBuildManifest

  /** The build failed, or stacks on one that did, and will not be made: why, in the builder's words. */
  final case class Failed(error: String) extends EnvironmentBuildManifest

  private val Hex64 = "[0-9a-f]{64}".r

  /**
    * The file that holds what came of the build at `place`, under the folder of environments:
    * beside the build's folder, which holds what its archive held and nothing more.
    */
  def fileOf(place: String): String = s"$place.json"

  def toJson(manifest: EnvironmentBuildManifest): String = {
    val node = objectMapper.createObjectNode()
    manifest match {
      case Made(sha256, bytes, python, packages) =>
        node.put("status", "READY")
        node.put("sha256", sha256)
        node.put("bytes", bytes)
        node.put("python", python)
        val list = node.putArray("packages")
        packages.foreach(list.add)
      case Failed(error) =>
        node.put("status", "FAILED")
        node.put("error", error)
    }
    objectMapper.writeValueAsString(node)
  }

  /** The manifest `text` holds, or why it holds none. */
  def fromJson(text: String): Either[String, EnvironmentBuildManifest] =
    Try(objectMapper.readTree(text)).toOption
      .filter(_.isObject)
      .toRight("It is not a JSON object.")
      .flatMap { node =>
        def text(field: String): Option[String] =
          Option(node.get(field)).filter(_.isTextual).map(_.asText)
        text("status") match {
          case Some("READY") =>
            for {
              sha256 <-
                text("sha256").filter(Hex64.matches).toRight("Its sha256 is not 64 hex digits.")
              bytes <- Option(node.get("bytes"))
                .filter(value =>
                  value.canConvertToLong && value.isIntegralNumber && value.asLong >= 0
                )
                .map(_.asLong)
                .toRight("Its bytes are not a size.")
              python <- text("python").filter(_.nonEmpty).toRight("It names no Python.")
              packages <- Option(node.get("packages"))
                .filter(list => list.isArray && list.elements.asScala.forall(_.isTextual))
                .map(_.elements.asScala.map((_: JsonNode).asText).toSeq)
                .toRight("Its packages are not a list of lines.")
            } yield Made(sha256, bytes, python, packages)
          case Some("FAILED") => text("error").map(Failed).toRight("It says no error.")
          case _              => Left("Its status is neither READY nor FAILED.")
        }
      }
}
