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

import org.apache.texera.common.python.BuildPlace

/**
  * A build of an environment version, as a plan made to run names it. A computing unit runs it
  * where it is: in the file space's folder of environments, which every machine of the unit
  * has mounted read-only at the path builds are made for.
  *
  * @param key   what names the build and its archive: 64 lowercase hex digits
  * @param place where the build is under the folder of environments, which ends with the start
  *              of its key ([[BuildPlace]]): `1/3/gpu-x86_64-47459ad3b1d7`
  * @throws IllegalArgumentException if a part is not in that form
  */
final case class EnvironmentBuild(key: String, place: String) {
  EnvironmentBuild
    .problemOf(key, place)
    .foreach(problem => throw new IllegalArgumentException(problem))
}

object EnvironmentBuild {
  private val Hex64 = "[0-9a-f]{64}".r

  private def problemOf(key: String, place: String): Option[String] =
    if (key == null || !Hex64.matches(key))
      Some(s"The key of a build is 64 lowercase hex digits, not '$key'.")
    // A place is three plain names: a plan cannot send a unit to run what is anywhere else.
    else if (!BuildPlace.isOne(place))
      Some(s"Build $key is at no place a build has: '$place'.")
    else if (!place.endsWith(s"-${key.take(BuildPlace.KeyDigits)}"))
      Some(s"Build $key is not the build at '$place'.")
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
    else if (
      builds.map(_.key).distinct.size != builds.size ||
      builds.map(_.place).distinct.size != builds.size
    ) Some(s"Version $version of '$name' is bound to a build twice.")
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
