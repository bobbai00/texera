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

import io.fabric8.kubernetes.api.model.batch.v1.{JobBuilder, JobConditionBuilder}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.time.Duration
import scala.jdk.CollectionConverters._

class BuildRunnersSpec extends AnyFlatSpec with Matchers {

  private val task = BuildTask(
    bid = 7,
    attempt = 2,
    buildKey = "a" * 64,
    place = "12/3/cpu-x86_64-aaaaaaaaaaaa",
    root = "/var/lib/texera/environments",
    arch = "x86_64",
    python = None,
    requirements = Seq("nltk==3.9.1", "regex"),
    constraints = Seq("numpy==2.1.0"),
    bases =
      Seq(BaseBuild("b" * 64, "1/1/cpu-x86_64-bbbbbbbbbbbb", "https://store/read/b", "c" * 64)),
    uploadUrl = "https://store/write/a",
    torchBackend = "cpu",
    indexUrl = Some("https://mirror/simple"),
    pythonMirror = None
  )

  "A build task" should "be named by its build and attempt" in {
    task.name shouldBe "environment-build-7-2"
  }

  it should "give the builder every field of its spec, and no Python for a build on a base" in {
    val spec = task.spec
    spec.get("buildKey").asText shouldBe "a" * 64
    // Where it makes the build, and where it finds the build under it: each holds its own path.
    spec.get("place").asText shouldBe "12/3/cpu-x86_64-aaaaaaaaaaaa"
    spec.get("root").asText shouldBe "/var/lib/texera/environments"
    spec.get("bases").get(0).get("place").asText shouldBe "1/1/cpu-x86_64-bbbbbbbbbbbb"
    spec.get("requirements").elements().asScala.map(_.asText).toSeq shouldBe
      Seq("nltk==3.9.1", "regex")
    spec.get("constraints").elements().asScala.map(_.asText).toSeq shouldBe Seq("numpy==2.1.0")
    spec.get("bases").get(0).get("sha256").asText shouldBe "c" * 64
    spec.get("upload").get("url").asText shouldBe "https://store/write/a"
    spec.get("indexUrl").asText shouldBe "https://mirror/simple"
    spec.has("python") shouldBe false
    spec.has("pythonMirror") shouldBe false
  }

  "A build's output" should "say how it went by its last marker line" in {
    val log =
      """+ uv pip compile
        |TEXERA_BUILD_RESULT={"python": "1.0.0"}
        |TEXERA_BUILD_RESULT={"python": "3.12.11", "packages": ["nltk==3.9.1"], "sha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd", "bytes": 42}
        |""".stripMargin
    BuildResult.outcomeOf(log) shouldBe Some(
      Right(BuildResult("3.12.11", Seq("nltk==3.9.1"), "d" * 64, 42L))
    )
  }

  it should "carry why a build failed" in {
    BuildResult.outcomeOf(
      """TEXERA_BUILD_ERROR="Resolving the packages failed:\nno numpy""""
    ) shouldBe
      Some(Left("Resolving the packages failed:\nno numpy"))
  }

  it should "refuse a result that does not say what a READY build must" in {
    BuildResult.outcomeOf("""TEXERA_BUILD_RESULT={"python": "3.12.11", "packages": []}""") shouldBe
      Some(Left("The builder's result has no SHA-256 digest."))
  }

  it should "say nothing while it says neither" in {
    BuildResult.outcomeOf("+ uv venv\nUsing CPython 3.12.11") shouldBe None
  }

  "The builder's service" should "be read as running, succeeded or failed" in {
    DockerBuildRunner.stateOf("""{"state": "QUEUED", "log": ""}""") shouldBe RunState.Running
    DockerBuildRunner.stateOf("""{"state": "RUNNING", "log": ""}""") shouldBe RunState.Running
    DockerBuildRunner.stateOf(
      """{"state": "FAILED", "error": "Installing the packages failed:\nboom"}"""
    ) shouldBe RunState.Failed("Installing the packages failed:\nboom")
    DockerBuildRunner.stateOf(
      s"""{"state": "SUCCEEDED", "result": {"python": "3.12.11", "packages": [], "sha256": "${"d" * 64}", "bytes": 1}}"""
    ) shouldBe RunState.Succeeded(BuildResult("3.12.11", Nil, "d" * 64, 1L))
  }

  "A build's Job" should "hold no credentials and run as no root" in {
    val job = KubernetesBuildRunner.jobOf(task, Duration.ofMinutes(60))
    val pod = job.getSpec.getTemplate.getSpec
    job.getMetadata.getName shouldBe "environment-build-7-2"
    job.getSpec.getBackoffLimit shouldBe 0
    job.getSpec.getActiveDeadlineSeconds shouldBe 3600L
    pod.getAutomountServiceAccountToken shouldBe false
    pod.getEnableServiceLinks shouldBe false
    pod.getSecurityContext.getRunAsNonRoot shouldBe true
    job.getSpec.getTemplate.getMetadata.getLabels.get("app") shouldBe "texera-environment-builder"
    job.getSpec.getTemplate.getMetadata.getAnnotations.get("linkerd.io/inject") shouldBe "disabled"
    val container = pod.getContainers.get(0)
    container.getCommand.asScala shouldBe Seq("python3", "build.py")
    container.getEnv.asScala.map(_.getName) shouldBe Seq("TEXERA_BUILD_SPEC", "HOME")
    container.getSecurityContext.getReadOnlyRootFilesystem shouldBe true
    container.getSecurityContext.getAllowPrivilegeEscalation shouldBe false
    container.getSecurityContext.getCapabilities.getDrop.asScala shouldBe Seq("ALL")
    pod.getSecurityContext.getSeccompProfile.getType shouldBe "RuntimeDefault"
    container.getVolumeMounts.asScala.map(_.getMountPath) should contain(
      "/var/lib/texera/environments"
    )
  }

  it should "say a deadline in words" in {
    val job = new JobBuilder()
      .withNewStatus()
      .withConditions(
        new JobConditionBuilder().withType("Failed").withReason("DeadlineExceeded").build()
      )
      .endStatus()
      .build()
    KubernetesBuildRunner.failureOf(job, Duration.ofMinutes(60)) shouldBe
      EnvironmentBuilds.tookTooLong(Duration.ofMinutes(60))
  }
}
