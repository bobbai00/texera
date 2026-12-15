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
import org.apache.texera.filespace.{FileSpace, Folders}
import org.apache.texera.resource.Environments
import org.apache.texera.service.environment.BuildArchiveFixture._

import java.io.{ByteArrayInputStream, IOException, InputStream}
import java.nio.file.{Files, Path}
import java.time.{Duration, Instant}
import java.util.concurrent.{CountDownLatch, Executor, Executors, TimeUnit}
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
    * The bucket of builds: the archive each builder uploaded, by its build's key, how often each
    * was opened, and what the build's row said when it was. It cannot be reached while
    * `reachable` is not.
    */
  private class FakeBucket extends BuildArchives {
    val archives = mutable.Map.empty[String, Array[Byte]]
    val opened = mutable.ArrayBuffer.empty[String]
    val rowWhenOpened = mutable.Map.empty[String, EnvironmentBuildStatusEnum]
    var reachable = true

    override def open(buildKey: String): InputStream = {
      opened += buildKey
      if (!reachable) throw new IOException("Connection refused")
      rowWhenOpened(buildKey) = getDSLContext
        .selectFrom(ENVIRONMENT_BUILD)
        .where(ENVIRONMENT_BUILD.BUILD_KEY.eq(buildKey))
        .fetchOne()
        .getStatus
      new ByteArrayInputStream(archives(buildKey))
    }
  }

  /** Runs what it is given when the test says so: an import that takes a while. */
  private class Later extends Executor {
    val waiting = mutable.Queue.empty[Runnable]
    override def execute(task: Runnable): Unit = waiting.enqueue(task)
    def runAll(): Unit = while (waiting.nonEmpty) waiting.dequeue().run()
  }

  // An import that is over by the time the round goes on.
  private val AtOnce: Executor = (task: Runnable) => task.run()

  private var runner: FakeRunner = _
  private var bucket: FakeBucket = _
  private var root: Path = _
  private var space: FileSpace = _
  private var importer: BuildImporter = _
  // Read by the thread of an import too.
  @volatile private var now: Instant = _
  private var builds: EnvironmentBuilds = _
  private var owner: Integer = _

  private def buildsWith(
      maxRunning: Int,
      imports: Executor = AtOnce,
      asking: BuildRunner = runner,
      putting: BuildImporter = importer
  ) =
    new EnvironmentBuilds(
      asking,
      Links,
      putting,
      EnvironmentBuilds.Settings(
        maxRunning = maxRunning,
        timeout = Duration.ofMinutes(30),
        attempts = 2,
        root = "/var/lib/texera/environments",
        gpuTorchBackend = "cu129",
        runtimeRequirements = Runtime
      ),
      imports,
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
    bucket = new FakeBucket
    root = Files.createTempDirectory("environment-builds-")
    space = FileSpace.open(root)
    importer = new BuildImporter(space, bucket)
    now = Instant.parse("2026-12-12T10:00:00Z")
    builds = buildsWith(maxRunning = 2)
  }

  override protected def afterEach(): Unit =
    try Folders.remove(root)
    finally super.afterEach()

  private def buildOf(key: String, hardware: EnvironmentHardwareEnum): EnvironmentBuildRecord = {
    val ctx = getDSLContext
    val evid = Environments.newestOfBuiltin(ctx, key).get.getEvid
    Environments.findBuild(ctx, evid, hardware, PythonRuntime.digest, PythonRuntime.arch).get
  }

  private def buildOf(bid: Integer): EnvironmentBuildRecord =
    getDSLContext.selectFrom(ENVIRONMENT_BUILD).where(ENVIRONMENT_BUILD.BID.eq(bid)).fetchOne()

  private def bidOf(key: String, hardware: EnvironmentHardwareEnum): Int =
    buildOf(key, hardware).getBid.intValue

  private def placeOf(build: EnvironmentBuildRecord): String =
    Environments.placeOf(getDSLContext, build)

  private def placeOf(key: String, hardware: EnvironmentHardwareEnum): String =
    placeOf(buildOf(key, hardware))

  /** The folder of a build in the file space, where a unit runs it. */
  private def folderOf(key: String, hardware: EnvironmentHardwareEnum): Path =
    space.environments.resolve(placeOf(key, hardware))

  /** What the file space says came of a build: what a unit that waits for it reads. */
  private def cameOf(key: String, hardware: EnvironmentHardwareEnum) =
    importer.manifestAt(placeOf(key, hardware))

  /**
    * The builder of a build finishes: its archive is in the bucket, and it says what it made.
    *
    * @return what it says
    */
  private def succeed(
      key: String,
      hardware: EnvironmentHardwareEnum,
      packages: Seq[String]
  ): BuildResult = {
    val build = buildOf(key, hardware)
    val archive = archiveOf(placeOf(build), filesOf(placeOf(build)))
    bucket.archives(build.getBuildKey) = archive
    val made = resultOf(archive, packages)
    runner.states((build.getBid.intValue, build.getAttempt.intValue)) = RunState.Succeeded(made)
    made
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
    // It makes the build where a unit will have it: at its place, under the units' root.
    cpu.place shouldBe placeOf("default", CPU)
    cpu.root shouldBe "/var/lib/texera/environments"
    buildOf("plotting", CPU).getStatus shouldBe PENDING
  }

  it should "put a build its builder made into the file space, record it as READY, and start a build on it with its packages" in {
    builds.tick()
    val made = succeed("default", CPU, Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2"))

    builds.tick()

    val default = buildOf("default", CPU)
    default.getStatus shouldBe READY
    default.getPythonFull shouldBe "3.12.11"
    default.getPackages.toSeq shouldBe Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2")
    default.getArchiveSha256 shouldBe made.sha256
    default.getArchiveBytes shouldBe made.bytes
    runner.released should contain((default.getBid.intValue, 1))
    // It is at its place, where a unit runs it, and the file space says so, for the units that
    // wait for it, before its row does.
    Files.isRegularFile(folderOf("default", CPU).resolve("venv/bin/python")) shouldBe true
    cameOf("default", CPU) shouldBe Some(
      Made(
        made.sha256,
        made.bytes,
        "3.12.11",
        Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2")
      )
    )
    bucket.rowWhenOpened(default.getBuildKey) shouldBe BUILDING
    // Nothing came of Default's GPU build yet.
    cameOf("default", GPU) shouldBe None
    Files.exists(folderOf("default", GPU)) shouldBe false
    // Default's GPU build still runs, so one more starts: the oldest that waits on Default's CPU one.
    val next = runner.started.last
    Set(bidOf("plotting", CPU), bidOf("torch", CPU)) should contain(next.bid)
    next.python shouldBe None
    next.constraints shouldBe Seq("numpy==2.1.0", "pandas==2.2.3", "pytz==2025.2")
    next.bases shouldBe Seq(
      BaseBuild(
        default.getBuildKey,
        placeOf("default", CPU),
        s"https://store/read/${default.getBuildKey}",
        made.sha256
      )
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
    task.bases.map(_.place) shouldBe Seq(placeOf("plotting", CPU), placeOf("default", CPU))
    // Its own version of its own environment: no build of another is at its place.
    task.place shouldBe placeOf(
      Environments
        .findBuild(
          ctx,
          Environments.newest(ctx, nlp).get.getEvid,
          CPU,
          PythonRuntime.digest,
          PythonRuntime.arch
        )
        .get
    )
    task.place should startWith(s"$nlp/1/cpu-")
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
    cameOf("default", GPU) shouldBe Some(Failed("Installing Python failed:\nno network"))
    cameOf("torch", GPU) shouldBe None
    Files.exists(folderOf("default", GPU)) shouldBe false
  }

  it should "fail a build whose archive is not the one its builder made, and leave nothing to run" in {
    builds.tick()
    val made = succeed("default", GPU, Runtime)
    val key = buildOf("default", GPU).getBuildKey
    // Replaced in the bucket after its builder said what it made.
    bucket.archives(key) = archiveOf(
      placeOf("default", GPU),
      filesOf(placeOf("default", GPU)) :+ ("venv/extra.py" -> "import os\n")
    )

    builds.tick()

    val failed = buildOf("default", GPU)
    failed.getStatus shouldBe FAILED
    failed.getError should startWith("The build's archive is not the one its builder made")
    failed.getError should include(made.sha256)
    failed.getArchiveSha256 shouldBe null
    cameOf("default", GPU) shouldBe Some(Failed(failed.getError))
    Files.exists(folderOf("default", GPU)) shouldBe false
    runner.released should contain((bidOf("default", GPU), 1))
    buildOf("torch", GPU).getStatus shouldBe FAILED
    buildOf("torch", GPU).getError shouldBe EnvironmentBuilds.StacksOnFailed
  }

  it should "leave a build being made while its archive cannot be read, and try again after a while, however long it takes" in {
    builds.tick()
    val made = succeed("default", CPU, Runtime)
    val key = buildOf("default", CPU).getBuildKey
    bucket.reachable = false

    builds.tick()

    // Nothing is wrong with the build: it stays as its builder left it, and where it ran.
    buildOf("default", CPU).getStatus shouldBe BUILDING
    buildOf("default", CPU).getFinishedAt shouldBe null
    buildOf("default", CPU).getArchiveSha256 shouldBe null
    cameOf("default", CPU) shouldBe None
    Files.exists(folderOf("default", CPU)) shouldBe false
    runner.released shouldBe empty
    bucket.opened.count(_ == key) shouldBe 1

    // Not at every round.
    now = now.plusSeconds(30)
    builds.tick()
    bucket.opened.count(_ == key) shouldBe 1

    // And its builder's time is over: it is not failed for taking long.
    now = now.plus(Duration.ofMinutes(45))
    builds.tick()
    bucket.opened.count(_ == key) shouldBe 2
    buildOf("default", CPU).getStatus shouldBe BUILDING
    buildOf("default", CPU).getAttempt shouldBe 1

    bucket.reachable = true
    now = now.plusSeconds(61)
    builds.tick()

    buildOf("default", CPU).getStatus shouldBe READY
    cameOf("default", CPU) shouldBe Some(Made(made.sha256, made.bytes, "3.12.11", Runtime))
    runner.released should contain((bidOf("default", CPU), 1))
  }

  it should "leave a build being made while the file space cannot be written, and record it once it can be" in {
    builds.tick()
    val made = succeed("default", CPU, Runtime)
    runner.states((bidOf("default", GPU), 1)) = RunState.Failed("no network")
    // As a file space that went away: nothing can be written whole in it.
    Files.delete(space.staging)

    builds.tick()

    // A unit that waits for them would never hear of them: their rows wait too, and they stay
    // where they ran.
    for (hardware <- Seq(CPU, GPU)) {
      buildOf("default", hardware).getStatus shouldBe BUILDING
      buildOf("default", hardware).getFinishedAt shouldBe null
      cameOf("default", hardware) shouldBe None
    }
    runner.released shouldBe empty
    building shouldBe 2

    Files.createDirectory(space.staging)
    now = now.plusSeconds(61)
    builds.tick()

    buildOf("default", CPU).getStatus shouldBe READY
    buildOf("default", GPU).getStatus shouldBe FAILED
    buildOf("default", GPU).getError shouldBe "no network"
    cameOf("default", CPU) shouldBe Some(Made(made.sha256, made.bytes, "3.12.11", Runtime))
    cameOf("default", GPU) shouldBe Some(Failed("no network"))
    runner.released.toSet shouldBe Set((bidOf("default", CPU), 1), (bidOf("default", GPU), 1))
  }

  it should "record what the file space says came of a build, whatever its builder says by then" in {
    builds.tick()
    // Another manager put Default's CPU build into the file space, and stopped before it wrote
    // its row; and said that the GPU build failed. Their builders are gone.
    val made = succeed("default", CPU, Runtime)
    importer.importBuild(buildOf("default", CPU).getBuildKey, placeOf("default", CPU), made)
    importer.fail(placeOf("default", GPU), "no network")
    runner.states.clear()
    bucket.opened.clear()

    builds.tick()

    val ready = buildOf("default", CPU)
    ready.getStatus shouldBe READY
    ready.getPythonFull shouldBe "3.12.11"
    ready.getPackages.toSeq shouldBe Runtime
    ready.getArchiveSha256 shouldBe made.sha256
    ready.getArchiveBytes shouldBe made.bytes
    buildOf("default", GPU).getStatus shouldBe FAILED
    buildOf("default", GPU).getError shouldBe "no network"
    // Nothing is read or made again.
    bucket.opened shouldBe empty
    buildOf("default", CPU).getAttempt shouldBe 1
  }

  it should "leave a build to the manager that is putting it into the file space" in {
    builds.tick()
    succeed("default", CPU, Runtime)
    val bid = bidOf("default", CPU)
    val key = buildOf("default", CPU).getBuildKey
    // Another manager holds the build, on a connection of its own, as one that unpacks it does.
    val other = getDSLContext.configuration().connectionProvider().acquire()
    try {
      val lock = other.prepareStatement("SELECT pg_advisory_lock(?, ?)")
      lock.setInt(1, EnvironmentBuilds.BuildLock)
      lock.setInt(2, bid)
      lock.execute()
      lock.close()

      // However long it takes it: this manager neither unpacks it, fails it nor starts it again.
      now = now.plus(Duration.ofMinutes(45))
      builds.tick()

      buildOf("default", CPU).getStatus shouldBe BUILDING
      buildOf("default", CPU).getAttempt shouldBe 1
      bucket.opened should not contain key
      cameOf("default", CPU) shouldBe None

      val unlock = other.prepareStatement("SELECT pg_advisory_unlock(?, ?)")
      unlock.setInt(1, EnvironmentBuilds.BuildLock)
      unlock.setInt(2, bid)
      unlock.execute()
      unlock.close()
    } finally getDSLContext.configuration().connectionProvider().release(other)

    // It stopped before it was done: the build is this manager's to put there.
    builds.tick()

    buildOf("default", CPU).getStatus shouldBe READY
    bucket.opened should contain(key)
  }

  it should "hold a build for as long as it puts it into the file space, so that no other manager touches it" in {
    builds.tick()
    val made = succeed("default", CPU, Runtime)
    val key = buildOf("default", CPU).getBuildKey
    // One manager reads the archive from a store that takes its time, on a thread of its own.
    val reading = new CountDownLatch(1)
    val goOn = new CountDownLatch(1)
    val slow = new BuildArchives {
      override def open(buildKey: String): InputStream = {
        reading.countDown()
        goOn.await(30, TimeUnit.SECONDS)
        bucket.open(buildKey)
      }
    }
    val thread = Executors.newSingleThreadExecutor()
    val first =
      buildsWith(maxRunning = 2, imports = thread, putting = new BuildImporter(space, slow))
    try {
      first.tick()
      reading.await(30, TimeUnit.SECONDS) shouldBe true

      // Another manager takes its rounds meanwhile, long after the builder's time was over.
      now = now.plus(Duration.ofMinutes(45))
      builds.tick()
      builds.tick()

      bucket.opened should not contain key
      buildOf("default", CPU).getStatus shouldBe BUILDING
      buildOf("default", CPU).getAttempt shouldBe 1

      goOn.countDown()
      thread.shutdown()
      thread.awaitTermination(30, TimeUnit.SECONDS) shouldBe true
    } finally thread.shutdownNow()

    // The one that held it recorded it, and once.
    buildOf("default", CPU).getStatus shouldBe READY
    buildOf("default", CPU).getArchiveSha256 shouldBe made.sha256
    bucket.opened.count(_ == key) shouldBe 1
    runner.released.count(_ == ((bidOf("default", CPU), 1))) shouldBe 1
  }

  it should "put a build into the file space once, while the rounds go on, and record it as soon as it is there" in {
    val later = new Later
    builds = buildsWith(maxRunning = 2, imports = later)
    builds.tick()
    val made = succeed("default", CPU, Runtime)
    val key = buildOf("default", CPU).getBuildKey

    builds.tick()
    builds.tick()
    // Unpacking takes as long as the archive is large: longer than its builder had.
    now = now.plus(Duration.ofMinutes(45))
    builds.tick()

    later.waiting should have size 1
    buildOf("default", CPU).getStatus shouldBe BUILDING
    buildOf("default", CPU).getAttempt shouldBe 1
    cameOf("default", CPU) shouldBe None
    // Default's GPU build had no such luck: its builder took too long.
    buildOf("default", GPU).getStatus shouldBe FAILED

    later.runAll()

    // No round is waited for.
    buildOf("default", CPU).getStatus shouldBe READY
    buildOf("default", CPU).getArchiveSha256 shouldBe made.sha256
    bucket.opened.count(_ == key) shouldBe 1
    runner.released should contain((bidOf("default", CPU), 1))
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
    cameOf("default", CPU) shouldBe Some(Failed(EnvironmentBuilds.lost(2)))
  }

  it should "stop and fail a build that takes longer than its timeout" in {
    builds.tick()
    now = now.plus(Duration.ofMinutes(31))

    builds.tick()

    buildOf("default", CPU).getStatus shouldBe FAILED
    buildOf("default", CPU).getError shouldBe EnvironmentBuilds.tookTooLong(Duration.ofMinutes(30))
    runner.released should contain((bidOf("default", CPU), 1))
    cameOf("default", CPU) shouldBe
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
    val asking = buildsWith(maxRunning = 2, asking = silent)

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
