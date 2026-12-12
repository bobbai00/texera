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
import io.fabric8.kubernetes.api.model._
import io.fabric8.kubernetes.api.model.batch.v1.{Job, JobBuilder}
import io.fabric8.kubernetes.client.{
  KubernetesClient,
  KubernetesClientBuilder,
  KubernetesClientException
}
import org.apache.texera.common.config.EnvironmentsConfig

import java.time.Duration
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * Runs each build as a Kubernetes Job of its own, the way image checks run
  * (ImageValidationClient). A build runs the code of the packages it installs, so its pod holds
  * no credentials: no service-account token, no service links, and only the presigned links of
  * its spec; the chart's network policy for `app: texera-environment-builder` lets it reach the
  * package index and the object store, and nothing else in the cluster.
  */
class KubernetesBuildRunner(
    timeout: Duration,
    client: => KubernetesClient = KubernetesBuildRunner.defaultClient
) extends BuildRunner
    with LazyLogging {
  import KubernetesBuildRunner._

  private lazy val kube = client
  private def namespace: String = EnvironmentsConfig.builderNamespace
  private def jobs = kube.batch().v1().jobs().inNamespace(namespace)

  override def start(task: BuildTask): Unit =
    try jobs.resource(jobOf(task, timeout)).create()
    catch {
      // Started already, by this manager or another: the Job is the build.
      case e: KubernetesClientException if e.getCode == 409 => ()
    }

  override def state(bid: Int, attempt: Int): RunState =
    Option(jobs.withName(BuildTask.nameOf(bid, attempt)).get()) match {
      case None => RunState.Absent
      case Some(job) =>
        val status = Option(job.getStatus)
        if (status.flatMap(s => Option(s.getSucceeded)).exists(_ > 0))
          outcome(bid, attempt).getOrElse(
            RunState.Failed("The build finished without saying what it holds.")
          )
        else if (status.flatMap(s => Option(s.getFailed)).exists(_ > 0))
          outcome(bid, attempt)
            .orElse(oomKilled(bid, attempt))
            .getOrElse(RunState.Failed(failureOf(job, timeout)))
        else RunState.Running
    }

  override def release(bid: Int, attempt: Int): Unit =
    jobs
      .withName(BuildTask.nameOf(bid, attempt))
      .withPropagationPolicy(DeletionPropagation.BACKGROUND)
      .delete()

  // What the build's last line says, from its pod's log.
  private def outcome(bid: Int, attempt: Int): Option[RunState] =
    podsOf(bid, attempt).headOption
      .flatMap(pod =>
        Try(kube.pods().inNamespace(namespace).withName(pod.getMetadata.getName).getLog).toOption
      )
      .flatMap(BuildResult.outcomeOf)
      .map(_.fold(RunState.Failed, RunState.Succeeded))

  private def oomKilled(bid: Int, attempt: Int): Option[RunState] =
    podsOf(bid, attempt)
      .flatMap(pod => Option(pod.getStatus).toSeq)
      .flatMap(status => Option(status.getContainerStatuses).map(_.asScala).getOrElse(Nil))
      .flatMap(container => Option(container.getState).flatMap(s => Option(s.getTerminated)))
      .find(_.getReason == "OOMKilled")
      .map(_ =>
        RunState.Failed(
          s"The build ran out of memory: a builder may use ${EnvironmentsConfig.builderMemoryLimit}."
        )
      )

  private def podsOf(bid: Int, attempt: Int): Seq[Pod] =
    kube
      .pods()
      .inNamespace(namespace)
      .withLabel("job-name", BuildTask.nameOf(bid, attempt))
      .list()
      .getItems
      .asScala
      .toSeq
}

object KubernetesBuildRunner {
  private def defaultClient: KubernetesClient = new KubernetesClientBuilder().build()

  // A Job whose outcome was never recorded goes after a day.
  private val KeptSeconds = 24 * 60 * 60

  /** The Job that makes one attempt at one build. */
  private[environment] def jobOf(task: BuildTask, timeout: Duration): Job = {
    val labels = Map(
      "app" -> "texera-environment-builder",
      "texera-environment-build" -> task.bid.toString,
      "texera-environment-build-attempt" -> task.attempt.toString
    ).asJava
    val storage = new Quantity(EnvironmentsConfig.builderEphemeralStorage)
    val resources = new ResourceRequirementsBuilder()
      .addToRequests("cpu", new Quantity(EnvironmentsConfig.builderCpuRequest))
      .addToRequests("memory", new Quantity(EnvironmentsConfig.builderMemoryRequest))
      .addToRequests("ephemeral-storage", storage)
      .addToLimits("cpu", new Quantity(EnvironmentsConfig.builderCpuLimit))
      .addToLimits("memory", new Quantity(EnvironmentsConfig.builderMemoryLimit))
      .addToLimits("ephemeral-storage", storage)
      .build()
    new JobBuilder()
      .withNewMetadata()
      .withName(task.name)
      .withNamespace(EnvironmentsConfig.builderNamespace)
      .withLabels(labels)
      .endMetadata()
      .withNewSpec()
      // A build that failed fails the same way again; one its node lost, the manager restarts.
      .withBackoffLimit(0)
      .withActiveDeadlineSeconds(java.lang.Long.valueOf(timeout.getSeconds))
      .withTtlSecondsAfterFinished(KeptSeconds)
      .withNewTemplate()
      .withNewMetadata()
      .withLabels(labels)
      // Out of the service mesh, whose identity would let package code call the mesh's services.
      .withAnnotations(Map("linkerd.io/inject" -> "disabled").asJava)
      .endMetadata()
      .withNewSpec()
      .withRestartPolicy("Never")
      .withAutomountServiceAccountToken(false)
      .withEnableServiceLinks(false)
      .withNewSecurityContext()
      .withRunAsNonRoot(true)
      .withRunAsUser(1000L)
      .withNewSeccompProfile()
      .withType("RuntimeDefault")
      .endSeccompProfile()
      .endSecurityContext()
      .addNewContainer()
      .withName("builder")
      .withImage(EnvironmentsConfig.builderImage)
      .withImagePullPolicy(EnvironmentsConfig.builderImagePullPolicy)
      .withCommand("python3", "build.py")
      // A value, never part of a command: what it says is read as JSON, not run.
      .addNewEnv()
      .withName("TEXERA_BUILD_SPEC")
      .withValue(task.specJson)
      .endEnv()
      // The root filesystem is read-only: a build writes only in /tmp and the folder it builds in.
      .addNewEnv()
      .withName("HOME")
      .withValue("/tmp")
      .endEnv()
      .withNewSecurityContext()
      .withAllowPrivilegeEscalation(false)
      .withReadOnlyRootFilesystem(true)
      .withNewCapabilities()
      .withDrop("ALL")
      .endCapabilities()
      .endSecurityContext()
      .withResources(resources)
      .addNewVolumeMount()
      .withName("environments")
      .withMountPath(task.root)
      .endVolumeMount()
      .addNewVolumeMount()
      .withName("work")
      .withMountPath("/tmp")
      .endVolumeMount()
      .endContainer()
      .addNewVolume()
      .withName("environments")
      .withNewEmptyDir()
      .endEmptyDir()
      .endVolume()
      .addNewVolume()
      .withName("work")
      .withNewEmptyDir()
      .endEmptyDir()
      .endVolume()
      .endSpec()
      .endTemplate()
      .endSpec()
      .build()
  }

  /** Why a Job says it failed, its deadline spelled out. */
  private[environment] def failureOf(job: Job, timeout: Duration): String =
    Option(job.getStatus)
      .flatMap(s => Option(s.getConditions))
      .map(_.asScala.toSeq)
      .getOrElse(Nil)
      .find(_.getType == "Failed")
      .map { condition =>
        if (condition.getReason == "DeadlineExceeded") EnvironmentBuilds.tookTooLong(timeout)
        else
          Option(condition.getMessage)
            .filter(_.nonEmpty)
            .orElse(Option(condition.getReason))
            .getOrElse("The build failed, and its Job does not say why.")
      }
      .getOrElse("The build failed, and its Job does not say why.")
}
