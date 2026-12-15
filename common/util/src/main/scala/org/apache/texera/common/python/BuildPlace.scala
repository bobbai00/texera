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

package org.apache.texera.common.python

import java.util.Locale

/**
  * Where a build of an environment version is, under the folder of environments: under its
  * environment and its version, as a version of a dataset is under its dataset, and named by
  * what it is built for.
  *
  * {{{
  * <environment>/<version>/<hardware>-<processor>-<start of its key>     1/3/gpu-x86_64-47459ad3b1d7
  * }}}
  *
  * A version has one build for each kind of hardware and each processor it runs on, under each
  * release of Texera's Python runtime, and the key tells the releases apart. A build holds its
  * own place, written into it as it is made (its Python is run by its whole path), so the place
  * is known before the build is: the builder makes it there, the catalog's services unpack it
  * there, and a computing unit runs it there.
  */
object BuildPlace {

  /** How much of a build's key its place holds: enough to tell the builds of one version apart. */
  val KeyDigits = 12

  private val Key = "[0-9a-f]{64}".r
  private val Hardware = Seq("cpu", "gpu")
  private val Processors = Seq("x86_64", "aarch64")

  // An id or a version's number, as the catalog counts them: from 1, in an INT.
  private val Number = "[1-9][0-9]{0,9}"
  private val Place =
    s"($Number)/($Number)/((?:${Hardware.mkString("|")})-(?:${Processors.mkString("|")})-[0-9a-f]{$KeyDigits})".r

  /**
    * @param environment the environment's id in the catalog
    * @param version     the version's number in its environment
    * @param hardware    `cpu` or `gpu`, in either case
    * @param arch        the processor: `x86_64` or `aarch64`
    * @param key         the build's key: 64 lowercase hex digits
    * @throws IllegalArgumentException if a part is not in that form
    */
  def of(environment: Int, version: Int, hardware: String, arch: String, key: String): String = {
    if (environment <= 0)
      throw new IllegalArgumentException(s"No environment has the id $environment.")
    if (version <= 0)
      throw new IllegalArgumentException(s"No version of an environment has the number $version.")
    val made = Option(hardware).map(_.toLowerCase(Locale.ROOT)).filter(Hardware.contains)
    if (made.isEmpty)
      throw new IllegalArgumentException(s"A build is for cpu or gpu, not '$hardware'.")
    if (!Processors.contains(arch))
      throw new IllegalArgumentException(s"A build is for x86_64 or aarch64, not '$arch'.")
    if (key == null || !Key.matches(key))
      throw new IllegalArgumentException(
        s"The key of a build is 64 lowercase hex digits, not '$key'."
      )
    s"$environment/$version/${made.get}-$arch-${key.take(KeyDigits)}"
  }

  /** Whether `place` is a build's place: three plain names, and no way out of the folder. */
  def isOne(place: String): Boolean =
    place != null && (place match {
      case Place(environment, version, _) =>
        // In an INT, as the catalog keeps them.
        BigInt(environment).isValidInt && BigInt(version).isValidInt
      case _ => false
    })

  /** The name of the build's own folder: the last part of its place. */
  def folderOf(place: String): String = parts(place)._2

  /** The folder of the build's version, which holds its builds: `<environment>/<version>`. */
  def versionOf(place: String): String = parts(place)._1

  private def parts(place: String): (String, String) =
    place match {
      case Place(environment, version, folder) if isOne(place) => (s"$environment/$version", folder)
      case _                                                   => throw new IllegalArgumentException(s"'$place' is not the place of a build.")
    }
}
