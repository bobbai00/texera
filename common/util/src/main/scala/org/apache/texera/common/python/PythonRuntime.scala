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

import scala.io.Source
import scala.util.Using

/**
  * pyamber's own packages: what Texera's Python code imports, from amber/requirements.txt, which
  * the build puts on the classpath (common/util/build.sbt). Every build of the Default
  * environment installs them, and every other build stacks on one of Default's, so a computing
  * unit's Python workers run pyamber with them whatever environment an operator runs in.
  */
object PythonRuntime {

  /** Where on the classpath the build puts the lists of amber's environments. */
  private[python] val ResourceFolder = "python-environments"

  /** pyamber's packages, as canonical requirement lines, sorted. */
  lazy val requirements: Seq[String] =
    PythonRequirements
      .canonicalLines(requirementLines(resource("runtime.txt")))
      .fold(
        problem => throw new IllegalStateException(s"amber/requirements.txt: $problem"),
        identity
      )

  /**
    * The runtime's name: the digest of its packages. A build is made for one runtime, and a
    * release that changes pyamber's packages changes it, so every version is built again.
    */
  lazy val digest: String = PythonRequirements.digest(requirements)

  /**
    * The processor environments are built for, as a build names it: `x86_64` or `aarch64`. It is
    * this machine's, since the services run on the cluster whose units run the builds;
    * `TEXERA_ENVIRONMENT_ARCH` names another, for a cluster whose units run on other machines.
    */
  lazy val arch: String =
    archOf(sys.env.getOrElse("TEXERA_ENVIRONMENT_ARCH", System.getProperty("os.arch")))

  /** A processor's name, as Java or uname spells it, as a build names it. */
  def archOf(name: String): String =
    Option(name).map(_.trim.toLowerCase(java.util.Locale.ROOT)).getOrElse("") match {
      case "amd64" | "x86_64" | "x86-64" | "x64" => "x86_64"
      case "aarch64" | "arm64"                   => "aarch64"
      case other =>
        throw new IllegalStateException(
          s"Environments are built for x86_64 and aarch64, not for '$other'."
        )
    }

  /** The lines of a list that are requirements: not blank, not a comment, not an option. */
  private[python] def requirementLines(text: String): Seq[String] =
    text.linesIterator
      .map(_.trim)
      .filter(line => line.nonEmpty && !line.startsWith("#"))
      .toSeq

  /** A text file the build put under [[ResourceFolder]]. */
  private[python] def resource(path: String): String = {
    val name = s"$ResourceFolder/$path"
    val stream = Option(getClass.getClassLoader.getResourceAsStream(name))
      .getOrElse(throw new IllegalStateException(s"The classpath has no $name."))
    Using.resource(Source.fromInputStream(stream, "UTF-8"))(_.mkString)
  }
}
