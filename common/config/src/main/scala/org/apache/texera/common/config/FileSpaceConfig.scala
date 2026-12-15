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

package org.apache.texera.common.config

import com.typesafe.config.{Config, ConfigFactory}

/** Where the file space is, and what provides it (file-space.conf). */
object FileSpaceConfig {

  private val conf: Config = ConfigFactory.parseResources("file-space.conf").resolve()

  /** The profiles this Texera has: each a storage, as a deployment plugs it in. */
  val Profiles: Seq[String] = Seq("local")

  /**
    * The profile a deployment named, or None for "none": no file space.
    *
    * @throws IllegalStateException if this Texera has no profile of that name
    */
  def profileOf(named: String): Option[String] =
    Option(named).map(_.trim) match {
      case Some("none")                            => None
      case Some(known) if Profiles.contains(known) => Some(known)
      case _ =>
        throw new IllegalStateException(
          s"file-space.provider is one of none, ${Profiles.mkString(", ")}: not '$named'."
        )
    }

  /** The storage that provides the file space, by its profile's name; None, there is none. */
  val provider: Option[String] = profileOf(conf.getString("file-space.provider"))

  /** Where a service that writes the space has all of it mounted. */
  val root: String = conf.getString("file-space.root")

  /** On Kubernetes, the claim a unit's pods mount their folders from, read-only. */
  val unitsClaim: String = conf.getString("file-space.units.claim")

  /** Where a unit sees the folders of `mounts`: unit 42 reads its own under `<unitsMounts>/42`. */
  val unitsMounts: String = conf.getString("file-space.units.mounts")

  /**
    * Where unit `cuid` sees its own folder of `mounts`, on every one of its machines: what
    * mounts the folder and what reads files in it go by this one path.
    */
  def unitFolder(cuid: Int): String = s"$unitsMounts/$cuid"

  /** How long an operator waits, in seconds, for a file its unit was given to show there. */
  val unitsWaitSeconds: Long = conf.getLong("file-space.units.wait-seconds")
}
