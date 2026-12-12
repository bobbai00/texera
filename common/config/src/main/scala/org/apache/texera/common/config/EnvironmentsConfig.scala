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

/** How the builds of Python environments' versions are made and kept (environments.conf). */
object EnvironmentsConfig {

  private val conf: Config = ConfigFactory.parseResources("environments.conf").resolve()

  private def optional(path: String): Option[String] =
    Option(conf.getString(path)).map(_.trim).filter(_.nonEmpty)

  val buildsEnabled: Boolean = conf.getBoolean("environments.builds.enabled")
  val buildsIntervalSeconds: Int = conf.getInt("environments.builds.interval-seconds")
  val buildsMaxRunning: Int = conf.getInt("environments.builds.max-running")
  val buildsTimeoutMinutes: Int = conf.getInt("environments.builds.timeout-minutes")
  val buildsAttempts: Int = conf.getInt("environments.builds.attempts")

  val bucket: String = conf.getString("environments.builds.bucket")
  val root: String = conf.getString("environments.builds.root")

  /** The object store as builders reach it; None, as this service does. */
  val linkEndpoint: Option[String] = optional("environments.builds.link-endpoint")
  val gpuTorchBackend: String = conf.getString("environments.builds.gpu-torch-backend")
  val indexUrl: Option[String] = optional("environments.builds.index-url")
  val pythonMirror: Option[String] = optional("environments.builds.python-mirror")

  /** The builder's service on Docker; None, a Kubernetes Job for each build. */
  val builderUrl: Option[String] = optional("environments.builds.builder.url")
  val builderImage: String = conf.getString("environments.builds.builder.image")
  val builderImagePullPolicy: String =
    conf.getString("environments.builds.builder.image-pull-policy")
  val builderNamespace: String = conf.getString("environments.builds.builder.namespace")
  val builderCpuRequest: String = conf.getString("environments.builds.builder.cpu-request")
  val builderCpuLimit: String = conf.getString("environments.builds.builder.cpu-limit")
  val builderMemoryRequest: String = conf.getString("environments.builds.builder.memory-request")
  val builderMemoryLimit: String = conf.getString("environments.builds.builder.memory-limit")
  val builderEphemeralStorage: String =
    conf.getString("environments.builds.builder.ephemeral-storage")

  /**
    * Whether a computing unit runs the Python of environments' builds (true), or its own Python
    * for every environment (false).
    */
  val unitRunsBuilds: Boolean = conf.getString("environments.unit.python").trim match {
    case "builds" => true
    case "local"  => false
    case other =>
      throw new IllegalStateException(
        s"environments.unit.python is 'builds' or 'local', not '$other'."
      )
  }
  val unitWaitMinutes: Int = conf.getInt("environments.unit.wait-minutes")

  /** Where a build's archive is kept in [[bucket]]. */
  def archiveKey(buildKey: String): String = s"builds/${buildKey.trim}.tar.zst"

  /**
    * Where the manager keeps, beside a build's archive, what came of the build: its digest once
    * it is made, or why it failed.
    */
  def manifestKey(buildKey: String): String = s"builds/${buildKey.trim}.json"
}
