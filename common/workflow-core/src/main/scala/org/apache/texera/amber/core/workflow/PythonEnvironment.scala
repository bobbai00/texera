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

/**
  * A build of an environment version, as a plan made to run names it. A computing unit unpacks
  * the build's archive, from the bucket of builds, into a directory named by the build's key
  * under the root every machine shares, the path the build was made at.
  *
  * @param key    what names the build, its directory and its archive: 64 lowercase hex digits
  * @param sha256 the archive's SHA-256, once the build is made; None for a build that was being
  *               made when the plan was compiled, which the unit waits for
  * @param bytes  the archive's size, once the build is made
  * @throws IllegalArgumentException if a part is not in that form
  */
final case class EnvironmentBuild(key: String, sha256: Option[String], bytes: Option[Long]) {
  EnvironmentBuild
    .problemOf(key, sha256, bytes)
    .foreach(problem => throw new IllegalArgumentException(problem))
}

object EnvironmentBuild {
  private val Hex64 = "[0-9a-f]{64}".r

  private def problemOf(key: String, sha256: Option[String], bytes: Option[Long]): Option[String] =
    if (key == null || !Hex64.matches(key))
      Some(s"The key of a build is 64 lowercase hex digits, not '$key'.")
    else if (sha256.exists(digest => digest == null || !Hex64.matches(digest)))
      Some(s"The SHA-256 of build $key is 64 lowercase hex digits, not '${sha256.orNull}'.")
    else if (sha256.isDefined != bytes.isDefined)
      Some(s"Build $key has an archive's SHA-256 and its size together, or neither.")
    else if (bytes.exists(_ < 0)) Some(s"The archive of build $key has no negative size.")
    else None
}

/**
  * The environment version the workers of a Python operator run in, as a plan made to run
  * carries it: which version of which environment, and its builds, the version's own first and
  * Default's last. A worker runs the interpreter of the first, which imports the packages of every
  * build under it.
  *
  * @param name    what the plan's user calls the environment, which a console names it by
  * @param rid     the environment's id in the catalog
  * @param version the version's number
  * @throws IllegalArgumentException if a part is not in that form
  */
final case class BoundEnvironment(
    name: String,
    rid: Int,
    version: Int,
    builds: Seq[EnvironmentBuild]
) {
  BoundEnvironment
    .problemOf(name, rid, version, builds)
    .foreach(problem => throw new IllegalArgumentException(problem))

  /** The build a worker runs: the version's own. */
  def top: EnvironmentBuild = builds.head

  /** How a console names it: "nlp, version 3". */
  def title: String = s"$name, version $version"
}

object BoundEnvironment {
  private def problemOf(
      name: String,
      rid: Int,
      version: Int,
      builds: Seq[EnvironmentBuild]
  ): Option[String] =
    if (name == null || name.trim.isEmpty) Some("A bound environment needs a name.")
    else if (rid <= 0) Some(s"The environment '$name' has no id $rid.")
    else if (version <= 0) Some(s"The environment '$name' has no version $version.")
    else if (builds == null || builds.isEmpty)
      Some(s"Version $version of '$name' is bound to no build.")
    else if (builds.map(_.key).distinct.size != builds.size)
      Some(s"Version $version of '$name' is bound to a build twice.")
    else None
}

/** The Python environment the workers of an operator run in. */
sealed trait PythonEnvironmentRef extends Product with Serializable

object PythonEnvironmentRef {

  /**
    * The environment a Python operator asks for, before a compile for a run binds it: the one its
    * user picked, by its id in the catalog, if one was, and the one that comes with Texera that
    * the operator needs, by its key, if it needs one. A picked environment must be based on the
    * one needed. With neither, Default's newest version.
    */
  final case class Requested(picked: Option[Int] = None, required: Option[String] = None)
      extends PythonEnvironmentRef {
    picked
      .filter(_ <= 0)
      .foreach(rid => throw new IllegalArgumentException(s"No environment has the id $rid."))
    required
      .filterNot(key => key != null && BuiltinKey.matches(key))
      .foreach(key =>
        throw new IllegalArgumentException(
          s"'$key' is not the key of an environment that comes with Texera."
        )
      )
  }

  // The keys of the environments that come with Texera: amber/environments/<key>.txt.
  private val BuiltinKey = "[a-z0-9]+(-[a-z0-9]+)*".r

  /** What an operator asks for that asks for nothing: Default. */
  val Default: Requested = Requested()

  /**
    * The version and builds a compile for a run bound an operator to, and what the operator asked
    * for: a change to the operator while its run is paused may not ask for another, as its
    * workers keep the interpreter they run.
    */
  final case class Bound(environment: BoundEnvironment, requested: Requested = Default)
      extends PythonEnvironmentRef
}
