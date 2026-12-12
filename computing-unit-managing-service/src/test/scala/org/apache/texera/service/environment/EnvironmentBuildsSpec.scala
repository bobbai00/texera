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

import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{Failed, Made}
import org.apache.texera.common.python.{BuiltinEnvironment, PythonRuntime}
import org.apache.texera.dao.DatabaseFlatSpec
import org.apache.texera.dao.jooq.generated.Tables.{ENVIRONMENT_BUILD, USER}
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  EnvironmentHardwareEnum,
  UserRoleEnum
}
import org.apache.texera.dao.jooq.generated.tables.records.EnvironmentBuildRecord
import org.apache.texera.resource.Environments

import java.time.{Duration, Instant}
import scala.collection.mutable

class EnvironmentBuildsSpec extends DatabaseFlatSpec() {
  import EnvironmentBuildStatusEnum._
  import EnvironmentHardwareEnum._

  private val Default =
    BuiltinEnvironment("default", "Default", "", None, Some("3.12"), Nil, gpu = false)
  private val Plotting =
    BuiltinEnvironment(
      "plotting",
      "Plotting",
      "",
      Some("default"),
      None,
      Seq("plotly==5.24.1"),
      gpu = false
    )
  private val Torch =
    BuiltinEnvironment(
      "torch",
      "Torch",
      "",
      Some("default"),
      None,
      Seq("torch==2.13.0"),
      gpu = true
    )
  private val Runtime = Seq("numpy==2.1.0", "pandas==2.2.3")

  /** A builder that does what it is told: each build's state is set by the test. */
  private class FakeRunner extends BuildRunner {
    val started = mutable.ArrayBuffer.empty[BuildTask]
    val states = mutable.Map.empty[(Int, Int), RunState]
    val released = mutable.ArrayBuffer.empty[(Int, Int)]
    var reachable = true

    override def start(task: BuildTask): Unit = {
      if (!reachable) throw new IllegalStateException("Connection refused")
      started += task
      states((task.bid, task.attempt)) = RunState.Running
    }
    override def state(bid: Int, attempt: Int): RunState =
      states.getOrElse((bid, attempt), RunState.Absent)
    override def release(bid: Int, attempt: Int): Unit = {
      released += ((bid, attempt))
      states.remove((bid, attempt))
    }
  }

  private object Links extends BuildLinks {
    override def read(buildKey: String): String = s"https://store/read/$buildKey"
    override def write(buildKey: String): String = s"https://store/write/$buildKey"
  }

  /**
    * The bucket of builds, as the manager writes what came of each build in it: what is written,
    * with what the build's row said when it was. It cannot be reached while `reachable` is not.
    */
  private class FakeManifests extends BuildManifests {
    val written = mutable.LinkedHashMap.empty[String, EnvironmentBuildManifest]
    val rowWhenWritten = mutable.Map.empty[String, EnvironmentBuildStatusEnum]
    var reachable = true

    override def write(buildKey: String, manifest: EnvironmentBuildManifest): Unit = {
      if (!reachable) throw new IllegalStateException("Connection refused")
      rowWhenWritten(buildKey) = getDSLContext
        .selectFrom(ENVIRONMENT_BUILD)
        .where(ENVIRONMENT_BUILD.BUILD_KEY.eq(buildKey))
        .fetchOne()
        .getStatus
      written(buildKey) = manifest
    }
  }

  private var runner: FakeRunner = _
  private var manifests: FakeManifests = _
  private var now: Instant = _
  private var builds: EnvironmentBuilds = _
  private var owner: Integer = _

  private def buildsWith(maxRunning: Int) =
    new EnvironmentBuilds(
      runner,
      Links,
      manifests,
      EnvironmentBuilds.Settings(
        maxRunning = maxRunning,
        timeout = Duration.ofMinutes(30),
        attempts = 2,
        root = "/var/lib/texera/environments",
        gpuTorchBackend = "cu129",
        runtimeRequirements = Runtime
      ),
      context = () => getDSLContext,
      clock = () => now
    )

  override protected def onBeforeAll(): Unit =
    owner = getDSLContext
      .insertInto(USER)
      .set(USER.NAME, "builds-spec")
      .set(USER.EMAIL, "builds-spec@example.com")
      .set(USER.ROLE, UserRoleEnum.REGULAR)
      .returning(USER.UID)
      .fetchOne()
      .getUid

  /** Every environment goes, each before the ones it is based on, and the built-ins come back. */
  override protected def onBeforeEach(): Unit = {
    val ctx = getDSLContext
    Iterator
      .continually(
        ctx.execute(
          """DELETE FROM texera_db.resource r
            |WHERE r.kind = 'ENVIRONMENT' AND NOT EXISTS (
            |  SELECT 1 FROM texera_db.environment_version v
            |  JOIN texera_db.environment_version b ON b.evid = v.base_evid
            |  WHERE b.envid = r.rid AND v.envid <> r.rid)""".stripMargin
        )
      )
      .takeWhile(_ > 0)
      .foreach(_ => ())
    Environments.syncBuiltins(ctx, Seq(Default, Plotting, Torch))
    runner = new FakeRunner
    manifests = new FakeManifests
    now = Instant.parse("2026-12-12T10:00:00Z")
    builds = buildsWith(maxRunning = 2)
  }

  private def buildOf(key: String, hardware: EnvironmentHardwareEnum): EnvironmentBuildRecord = {
    val ctx = getDSLContext
    val evid = Environments.newestOfBuiltin(ctx, key).get.getEvid
    Environments.findBuild(ctx, evid, hardware, PythonRuntime.digest, PythonRuntime.arch).get
  }

  private def buildOf(bid: Integer): EnvironmentBuildRecord =
    getDSLContext.selectFrom(ENVIRONMENT_BUILD).where(ENVIRONMENT_BUILD.BID.eq(bid)).fetchOne()

  private def bidOf(key: String, hardware: EnvironmentHardwareEnum): Int =
    buildOf(key, hardware).getBid.intValue

  private def succeed(key: String, hardware: EnvironmentHardwareEnum, packages: Seq[String]) = {
    val build = buildOf(key, hardware)
    runner.states((build.getBid.intValue, build.getAttempt.intValue)) = RunState.Succeeded(
      BuildResult("3.12.11", packages, "e" * 64, 1234L)
    )
  }

  private def building: Int =
    getDSLContext.fetchCount(ENVIRONMENT_BUILD, ENVIRONMENT_BUILD.STATUS.eq(BUILDING))

  "A round" should "start the builds of Default first, with Python and what pyamber runs with" in {
    builds.tick()

    runner.started.map(_.bid).toSet shouldBe Set(bidOf("default", CPU), bidOf("default", GPU))
    all(runner.started.map(_.python)) shouldBe Some("3.12")
    all(runner.started.map(_.requirements)) shouldBe Runtime
    all(runner.started.map(_.bases)) shouldBe empty
    all(runner.started.map(_.constraints)) shouldBe empty
    runner.started.map(t => t.bid -> t.torchBackend).toMap shouldBe Map(
      bidOf("default", CPU) -> "cpu",
      bidOf("default", GPU) -> "cu129"
    )
    val cpu = runner.started.find(_.bid == bidOf("default", CPU)).get
    cpu.uploadUrl shouldBe s"https://store/write/${cpu.buildKey}"
    cpu.attempt shouldBe 1
    buildOf("plotting", CPU).getStatus shouldBe PENDING
  }

  it should "record a build that succeeded as READY, and start a build on it with its packages" in {
    builds.tick()
    succeed("default", CPU, Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2"))

    builds.tick()

    val default = buildOf("default", CPU)
    default.getStatus shouldBe READY
    default.getPythonFull shouldBe "3.12.11"
    default.getPackages.toSeq shouldBe Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2")
    default.getArchiveSha256 shouldBe "e" * 64
    default.getArchiveBytes shouldBe 1234L
    runner.released should contain((default.getBid.intValue, 1))
    // What came of it is written beside its archive, for the units that wait for it, before
    // its row says so.
    manifests.written.toMap shouldBe Map(
      default.getBuildKey -> Made(
        "e" * 64,
        1234L,
        "3.12.11",
        Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2")
      )
    )
    manifests.rowWhenWritten(default.getBuildKey) shouldBe BUILDING
    // Default's GPU build still runs, so one more starts: the oldest that waits on Default's CPU one.
    val next = runner.started.last
    Set(bidOf("plotting", CPU), bidOf("torch", CPU)) should contain(next.bid)
    next.python shouldBe None
    next.constraints shouldBe Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2")
    next.bases shouldBe Seq(
      BaseBuild(default.getBuildKey, s"https://store/read/${default.getBuildKey}", "e" * 64)
    )
    building shouldBe 2
  }

  it should "start a build on a build on Default with both under it, nearest first" in {
    val ctx = getDSLContext
    builds.tick()
    succeed("default", CPU, Runtime)
    succeed("default", GPU, Runtime)
    builds.tick()
    succeed("plotting", CPU, Runtime :+ "plotly==5.24.1")
    succeed("torch", CPU, Runtime :+ "torch==2.13.0+cpu")
    builds.tick()
    val nlp = Environments
      .create(
        ctx,
        owner,
        "nlp",
        None,
        Some(Environments.Base(Environments.builtin(ctx, "plotting").get.getEnvid, None)),
        Seq("nltk==3.9.1"),
        gpu = false
      )
      .toOption
      .get
    succeed("torch", GPU, Runtime :+ "torch==2.13.0+cu129")
    builds.tick()
    builds.tick()

    val task = runner.started.find(_.requirements == Seq("nltk==3.9.1")).get
    task.bases.map(_.buildKey) shouldBe Seq(
      buildOf("plotting", CPU).getBuildKey,
      buildOf("default", CPU).getBuildKey
    )
    task.constraints shouldBe Runtime :+ "plotly==5.24.1"
    Environments.newest(ctx, nlp).get.getRequirements.toSeq shouldBe Seq("nltk==3.9.1")
  }

  it should "fail a build that failed, and every build that stacks on it" in {
    builds.tick()
    runner.states((bidOf("default", GPU), 1)) =
      RunState.Failed("Installing Python failed:\nno network")

    builds.tick()

    buildOf("default", GPU).getStatus shouldBe FAILED
    buildOf("default", GPU).getError shouldBe "Installing Python failed:\nno network"
    buildOf("torch", GPU).getStatus shouldBe FAILED
    buildOf("torch", GPU).getError shouldBe EnvironmentBuilds.StacksOnFailed
    buildOf("torch", CPU).getStatus shouldBe PENDING
    runner.released should contain((bidOf("default", GPU), 1))
    // Units are told of the build that failed, which they stop at: one stacked on it they never
    // reach is told of nothing.
    manifests.written.toMap shouldBe Map(
      buildOf("default", GPU).getBuildKey -> Failed("Installing Python failed:\nno network")
    )
    manifests.rowWhenWritten(buildOf("default", GPU).getBuildKey) shouldBe BUILDING
  }

  it should "leave a build being made while what came of it cannot be written, and record it once it can be" in {
    builds.tick()
    succeed("default", CPU, Runtime)
    runner.states((bidOf("default", GPU), 1)) = RunState.Failed("no network")
    manifests.reachable = false

    builds.tick()

    // A unit that waits for them would never hear of them: their rows wait too, and they stay
    // where they ran.
    for (hardware <- Seq(CPU, GPU)) {
      buildOf("default", hardware).getStatus shouldBe BUILDING
      buildOf("default", hardware).getFinishedAt shouldBe null
    }
    buildOf("default", CPU).getArchiveSha256 shouldBe null
    runner.released shouldBe empty
    manifests.written shouldBe empty
    building shouldBe 2

    manifests.reachable = true
    builds.tick()

    buildOf("default", CPU).getStatus shouldBe READY
    buildOf("default", GPU).getStatus shouldBe FAILED
    buildOf("default", GPU).getError shouldBe "no network"
    manifests.written.toMap shouldBe Map(
      buildOf("default", CPU).getBuildKey -> Made("e" * 64, 1234L, "3.12.11", Runtime),
      buildOf("default", GPU).getBuildKey -> Failed("no network")
    )
    runner.released.toSet shouldBe Set((bidOf("default", CPU), 1), (bidOf("default", GPU), 1))
  }

  it should "start again a build its builder lost, after a grace, and give it up after its attempts" in {
    builds.tick()
    val bid = bidOf("default", CPU)
    runner.states.remove((bid, 1))

    builds.tick()
    buildOf("default", CPU).getStatus shouldBe BUILDING

    now = now.plusSeconds(61)
    builds.tick()
    runner.started.count(_.bid == bid) shouldBe 2
    buildOf("default", CPU).getAttempt shouldBe 2

    runner.states.remove((bid, 2))
    now = now.plusSeconds(61)
    builds.tick()
    buildOf("default", CPU).getStatus shouldBe FAILED
    buildOf("default", CPU).getError shouldBe EnvironmentBuilds.lost(2)
    manifests.written.get(buildOf("default", CPU).getBuildKey) shouldBe
      Some(Failed(EnvironmentBuilds.lost(2)))
  }

  it should "stop and fail a build that takes longer than its timeout" in {
    builds.tick()
    now = now.plus(Duration.ofMinutes(31))

    builds.tick()

    buildOf("default", CPU).getStatus shouldBe FAILED
    buildOf("default", CPU).getError shouldBe EnvironmentBuilds.tookTooLong(Duration.ofMinutes(30))
    runner.released should contain((bidOf("default", CPU), 1))
    manifests.written.get(buildOf("default", CPU).getBuildKey) shouldBe
      Some(Failed(EnvironmentBuilds.tookTooLong(Duration.ofMinutes(30))))
  }

  it should "put back what it could not start, try no more, and start nothing for a while after" in {
    var tried = 0
    runner = new FakeRunner {
      override def start(task: BuildTask): Unit = {
        tried += 1
        super.start(task)
      }
    }
    builds = buildsWith(maxRunning = 2)
    runner.reachable = false
    builds.tick()

    tried shouldBe 1
    for (hardware <- Seq(CPU, GPU)) {
      buildOf("default", hardware).getStatus shouldBe PENDING
      buildOf("default", hardware).getAttempt shouldBe 0
      buildOf("default", hardware).getStartedAt shouldBe null
    }

    runner.reachable = true
    now = now.plusSeconds(30)
    builds.tick()
    runner.started shouldBe empty

    now = now.plusSeconds(31)
    builds.tick()
    runner.started.map(_.bid).toSet shouldBe Set(bidOf("default", CPU), bidOf("default", GPU))
  }

  it should "never make more builds at once than it may" in {
    builds.tick()
    succeed("default", CPU, Runtime)
    succeed("default", GPU, Runtime)

    // Three now wait on a READY build: Plotting's, and Torch's for each processor.
    builds.tick()
    building shouldBe 2
    runner.started should have size 4
    builds.tick()
    building shouldBe 2
    runner.started should have size 4
  }

  it should "wait for an answer when it cannot ask how a build is going, up to its timeout" in {
    builds.tick()
    val silent = new FakeRunner {
      override def state(bid: Int, attempt: Int): RunState =
        throw new IllegalStateException("Connection refused")
    }
    val asking = new EnvironmentBuilds(
      silent,
      Links,
      manifests,
      EnvironmentBuilds.Settings(
        maxRunning = 2,
        timeout = Duration.ofMinutes(30),
        attempts = 2,
        root = "/var/lib/texera/environments",
        gpuTorchBackend = "cu129",
        runtimeRequirements = Runtime
      ),
      context = () => getDSLContext,
      clock = () => now
    )

    now = now.plus(Duration.ofMinutes(5))
    asking.tick()
    buildOf("default", CPU).getStatus shouldBe BUILDING
    buildOf("default", CPU).getAttempt shouldBe 1

    now = now.plus(Duration.ofMinutes(26))
    asking.tick()
    buildOf("default", CPU).getStatus shouldBe FAILED
  }

  it should "leave alone the builds of another runtime or processor" in {
    val ctx = getDSLContext
    val evid = Environments.newestOfBuiltin(ctx, "default").get.getEvid
    val other = Environments.build(ctx, evid, CPU, "f" * 64, PythonRuntime.arch)
    val elsewhere = Environments.build(
      ctx,
      evid,
      CPU,
      PythonRuntime.digest,
      if (PythonRuntime.arch == "x86_64") "aarch64" else "x86_64"
    )
    // Both stack on nothing, so with room for all, only what they are made for holds them back.
    buildsWith(maxRunning = 10).tick()

    runner.started.map(_.bid).toSet shouldBe Set(bidOf("default", CPU), bidOf("default", GPU))
    Seq(other, elsewhere).map(b => buildOf(b.getBid).getStatus) shouldBe Seq(PENDING, PENDING)
  }
}
