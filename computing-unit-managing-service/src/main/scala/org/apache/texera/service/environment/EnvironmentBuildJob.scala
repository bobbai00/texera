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

import com.typesafe.scalalogging.LazyLogging
import io.dropwizard.core.setup.Environment
import io.dropwizard.lifecycle.Managed
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest
import org.apache.texera.common.config.{EnvironmentsConfig, KubernetesConfig, StorageConfig}
import org.apache.texera.service.util.{ObjectStorePresigner, S3StorageClient}

import java.net.URI
import java.nio.charset.StandardCharsets
import java.time.Duration
import java.util.concurrent.{Executors, ScheduledExecutorService, TimeUnit}

/** Links to builds' archives in the environments' bucket, signed with this service's keys. */
class PresignedBuildLinks(presigner: ObjectStorePresigner, bucket: String, lifetime: Duration)
    extends BuildLinks {
  override def read(buildKey: String): String =
    presigner.presignGet(bucket, EnvironmentsConfig.archiveKey(buildKey), lifetime).url
  override def write(buildKey: String): String =
    presigner.presignPut(bucket, EnvironmentsConfig.archiveKey(buildKey), lifetime)
}

/** What came of builds, kept in the environments' bucket beside their archives. */
class BucketBuildManifests(bucket: String) extends BuildManifests {
  override def write(buildKey: String, manifest: EnvironmentBuildManifest): Unit =
    S3StorageClient.putObject(
      bucket,
      EnvironmentsConfig.manifestKey(buildKey),
      EnvironmentBuildManifest.toJson(manifest).getBytes(StandardCharsets.UTF_8),
      "application/json"
    )
}

/** Takes a round of [[EnvironmentBuilds]] every `interval`, for as long as the service runs. */
class EnvironmentBuildJob(builds: EnvironmentBuilds, interval: Duration)
    extends Managed
    with LazyLogging {
  private var executor: ScheduledExecutorService = _

  override def start(): Unit = {
    executor = Executors.newSingleThreadScheduledExecutor((runnable: Runnable) => {
      val thread = new Thread(runnable, "environment-builds")
      thread.setDaemon(true)
      thread
    })
    executor.scheduleWithFixedDelay(
      () => tickSafely(),
      interval.toMillis,
      interval.toMillis,
      TimeUnit.MILLISECONDS
    )
  }

  override def stop(): Unit = Option(executor).foreach(_.shutdownNow())

  // A throwable that escaped would cancel the schedule, and no build would be made again.
  private[environment] def tickSafely(): Unit =
    try builds.tick()
    catch { case t: Throwable => logger.error("A round of environment builds failed", t) }
}

object EnvironmentBuildJob extends LazyLogging {

  /**
    * Starts making builds while the service runs, where there is a builder: the builder's
    * service when one is set (Docker), else a Job for each build (Kubernetes).
    */
  def register(environment: Environment): Unit =
    if (!EnvironmentsConfig.buildsEnabled)
      logger.info("Environment builds are off here: the builds that wait stay PENDING.")
    else
      runner match {
        case None =>
          logger.warn(
            "Environment builds wait: there is no builder. Set TEXERA_ENVIRONMENT_BUILDER_URL " +
              "to the environment builder's service, or run the computing units on Kubernetes."
          )
        case Some(chosen) =>
          val timeout = Duration.ofMinutes(EnvironmentsConfig.buildsTimeoutMinutes.toLong)
          val presigner = new ObjectStorePresigner(
            URI.create(EnvironmentsConfig.linkEndpoint.getOrElse(StorageConfig.s3Endpoint)),
            StorageConfig.s3Region,
            StorageConfig.s3Username,
            StorageConfig.s3Password
          )
          // The links last as long as a build may: it reads and writes with them till its end.
          val links =
            new PresignedBuildLinks(presigner, EnvironmentsConfig.bucket, timeout.plusMinutes(10))
          val builds = new EnvironmentBuilds(
            chosen,
            links,
            new BucketBuildManifests(EnvironmentsConfig.bucket),
            EnvironmentBuilds.Settings(
              maxRunning = EnvironmentsConfig.buildsMaxRunning,
              timeout = timeout,
              attempts = EnvironmentsConfig.buildsAttempts,
              root = EnvironmentsConfig.root,
              gpuTorchBackend = EnvironmentsConfig.gpuTorchBackend,
              indexUrl = EnvironmentsConfig.indexUrl,
              pythonMirror = EnvironmentsConfig.pythonMirror
            )
          )
          environment
            .lifecycle()
            .manage(
              new EnvironmentBuildJob(
                builds,
                Duration.ofSeconds(EnvironmentsConfig.buildsIntervalSeconds.toLong)
              )
            )
          logger.info(s"Making environment builds with ${chosen.getClass.getSimpleName}.")
      }

  private def runner: Option[BuildRunner] =
    EnvironmentsConfig.builderUrl
      .map(new DockerBuildRunner(_))
      .orElse(
        Option.when(KubernetesConfig.kubernetesComputingUnitEnabled)(
          new KubernetesBuildRunner(
            Duration.ofMinutes(EnvironmentsConfig.buildsTimeoutMinutes.toLong)
          )
        )
      )
}
