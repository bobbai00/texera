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

import com.fasterxml.jackson.databind.node.ObjectNode
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}

import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * A build this one stacks on: its key, its place under the builder's root, a link to read its
  * archive, and the archive's digest.
  */
final case class BaseBuild(buildKey: String, place: String, url: String, sha256: String)

/**
  * One attempt at one build, as the environment builder reads it (environment-builder/build.py).
  *
  * @param place        where the build is under `root`, and under the file space's folder of
  *                     environments, which a computing unit has at `root`: a build holds its
  *                     own path, so it is made at it
  * @param bases        the builds under this one, nearest first, down to Default's
  * @param constraints  every package the nearest of them runs with: what this one must keep
  * @param python       the Python a build of Default installs; None for every other build
  * @param requirements what this build installs, resolved against `constraints`
  */
final case class BuildTask(
    bid: Int,
    attempt: Int,
    buildKey: String,
    place: String,
    root: String,
    arch: String,
    python: Option[String],
    requirements: Seq[String],
    constraints: Seq[String],
    bases: Seq[BaseBuild],
    uploadUrl: String,
    torchBackend: String,
    indexUrl: Option[String],
    pythonMirror: Option[String]
) {

  /** What names this attempt where it runs: its Job, or its entry in the builder's service. */
  def name: String = BuildTask.nameOf(bid, attempt)

  /** The spec the builder reads, which holds links that let it read and write objects. */
  def spec: ObjectNode = {
    val node = BuildTask.Json.createObjectNode()
    node.put("buildKey", buildKey)
    node.put("place", place)
    node.put("root", root)
    node.put("arch", arch)
    node.putObject("upload").put("url", uploadUrl)
    val wanted = node.putArray("requirements")
    requirements.foreach(wanted.add(_))
    val pinned = node.putArray("constraints")
    constraints.foreach(pinned.add(_))
    val under = node.putArray("bases")
    bases.foreach { base =>
      under
        .addObject()
        .put("buildKey", base.buildKey)
        .put("place", base.place)
        .put("url", base.url)
        .put("sha256", base.sha256)
    }
    python.foreach(node.put("python", _))
    node.put("torchBackend", torchBackend)
    indexUrl.foreach(node.put("indexUrl", _))
    pythonMirror.foreach(node.put("pythonMirror", _))
    node
  }

  def specJson: String = BuildTask.Json.writeValueAsString(spec)
}

object BuildTask {
  private[environment] val Json = new ObjectMapper()

  def nameOf(bid: Int, attempt: Int): String = s"environment-build-$bid-$attempt"
}

/** What a build holds, as its builder says once it uploaded it. */
final case class BuildResult(python: String, packages: Seq[String], sha256: String, bytes: Long)

object BuildResult {
  val ResultMarker = "TEXERA_BUILD_RESULT="
  val ErrorMarker = "TEXERA_BUILD_ERROR="

  private val Digest = "[0-9a-f]{64}".r
  private val Version = "[0-9]{1,2}\\.[0-9]{1,3}\\.[0-9]{1,3}[0-9A-Za-z.+]*".r

  /** The result a builder wrote, refused when it does not say what a READY build must. */
  def of(node: JsonNode): Either[String, BuildResult] =
    for {
      python <- text(node, "python").filter(Version.matches).toRight("no Python version")
      sha256 <- text(node, "sha256").filter(Digest.matches).toRight("no SHA-256 digest")
      bytes <- Option(node.get("bytes")).filter(_.canConvertToLong).map(_.asLong).toRight("no size")
      packages <- Option(node.get("packages"))
        .filter(_.isArray)
        .map(_.elements().asScala.map(_.asText).toSeq)
        .toRight("no packages")
    } yield BuildResult(python, packages, sha256, bytes)

  /**
    * How a build went, by the last line of its output that says: its result, or why it failed.
    * None while it says neither.
    */
  def outcomeOf(log: String): Option[Either[String, BuildResult]] =
    log.linesIterator
      .map(_.trim)
      .filter(line => line.startsWith(ResultMarker) || line.startsWith(ErrorMarker))
      .toSeq
      .lastOption
      .map { line =>
        if (line.startsWith(ErrorMarker))
          Left(
            Try(BuildTask.Json.readTree(line.drop(ErrorMarker.length)).asText)
              .getOrElse(line.drop(ErrorMarker.length))
          )
        else
          Try(BuildTask.Json.readTree(line.drop(ResultMarker.length))).toEither.left
            .map(_ => "The builder's result is not JSON.")
            .flatMap(of(_).left.map(missing => s"The builder's result has $missing."))
      }

  private def text(node: JsonNode, field: String): Option[String] =
    Option(node.get(field)).filter(_.isTextual).map(_.asText.trim).filter(_.nonEmpty)
}

/** How a build is going, as the place it runs in tells it. */
sealed trait RunState

object RunState {
  case object Running extends RunState
  final case class Succeeded(result: BuildResult) extends RunState
  final case class Failed(reason: String) extends RunState

  /** It does not know the build: it was never started there, or it lost it. */
  case object Absent extends RunState
}

/** Where builds run: a Kubernetes Job each, or the builder's service on Docker. */
trait BuildRunner {

  /** Starts `task`; one of the same name that runs already is left as it is. */
  def start(task: BuildTask): Unit

  def state(bid: Int, attempt: Int): RunState

  /** Lets go of what is kept of an attempt, stopping it if it runs. */
  def release(bid: Int, attempt: Int): Unit
}
