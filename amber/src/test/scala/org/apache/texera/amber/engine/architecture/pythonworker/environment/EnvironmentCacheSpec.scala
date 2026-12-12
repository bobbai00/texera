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

package org.apache.texera.amber.engine.architecture.pythonworker.environment

import com.github.luben.zstd.ZstdOutputStream
import org.apache.commons.lang3.SystemUtils
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{Failed, Made}
import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  EnvironmentBuildManifest
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments._
import org.scalatest.concurrent.Eventually
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.time.{Millis, Seconds, Span}
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.io.{ByteArrayInputStream, ByteArrayOutputStream, InputStream}
import java.nio.charset.StandardCharsets
import java.nio.file.{AccessDeniedException, Files, Path}
import java.security.MessageDigest
import java.util.HexFormat
import java.util.concurrent._
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * The builds of environment versions on a computing unit: fetched from a bucket of this suite's,
  * which holds real archives, packed as the builder packs them (`<key>/` in a tar compressed with
  * zstd), and unpacked under a directory of this suite's with the unit's tar. No Python runs: a
  * build's interpreter is a shell script that says its key.
  */
class EnvironmentCacheSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach
    with BeforeAndAfterAll
    with Eventually {

  implicit override val patienceConfig: PatienceConfig =
    PatienceConfig(timeout = Span(10, Seconds), interval = Span(10, Millis))

  private val threads: ExecutorService = Executors.newCachedThreadPool()
  private var root: Path = _

  override def beforeEach(): Unit = {
    assume(!SystemUtils.IS_OS_WINDOWS, "a build is unpacked with tar, and runs a shell script")
    root = Files.createTempDirectory("environment-cache-spec")
  }

  override def afterEach(): Unit = Option(root).foreach(EnvironmentCache.deleteTree)

  override def afterAll(): Unit = threads.shutdownNow()

  private def sha256(bytes: Array[Byte]): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes))

  private def keyOf(label: String): String = sha256(label.getBytes(StandardCharsets.UTF_8))

  /** Where a module of the build at `build` is: its virtual environment's site-packages. */
  private def sitePackagesOf(build: Path): Path =
    build.resolve("venv").resolve("lib").resolve("python3.12").resolve("site-packages")

  /**
    * Build `key`'s archive, as the builder packs it: `<key>/venv/`, a virtual environment whose
    * interpreter says the key and whose site-packages hold a module, and `strays` beside
    * `<key>/`, which no archive of the builder's holds.
    */
  private def archiveOf(key: String, strays: Seq[String] = Nil): Array[Byte] = {
    val work = Files.createTempDirectory("environment-cache-spec-build")
    try {
      val python = work.resolve(key).resolve("venv").resolve("bin").resolve("python")
      Files.createDirectories(python.getParent)
      Files.writeString(python, s"#!/bin/sh\necho $key\n")
      python.toFile.setExecutable(true)
      val module = sitePackagesOf(work.resolve(key)).resolve("module.py")
      Files.createDirectories(module.getParent)
      Files.writeString(module, "ANSWER = 42\n")
      strays.foreach(stray => Files.writeString(work.resolve(stray), "not of the build"))
      val tar = new ProcessBuilder(
        (Seq("tar", "-C", work.toString, "-cf", "-", key) ++ strays): _*
      ).redirectError(ProcessBuilder.Redirect.DISCARD).start()
      val packed = new ByteArrayOutputStream()
      Using.resource(new ZstdOutputStream(packed))(out => tar.getInputStream.transferTo(out))
      tar.waitFor(30, TimeUnit.SECONDS) shouldBe true
      tar.exitValue() shouldBe 0
      packed.toByteArray
    } finally EnvironmentCache.deleteTree(work)
  }

  /**
    * A bucket of builds, as the builder and the manager fill it: each build's archive, and what
    * came of it. A read of an archive waits while the bucket is `held`; every read is recorded.
    */
  private final class Bucket extends BuildStore {
    val archives = new ConcurrentHashMap[String, Array[Byte]]()
    val manifests = new ConcurrentHashMap[String, EnvironmentBuildManifest]()
    val read = new ConcurrentLinkedQueue[String]()
    @volatile var held: Option[CountDownLatch] = None

    override def manifest(key: String): Option[EnvironmentBuildManifest] =
      Option(manifests.get(key))

    override def archive(key: String): InputStream = {
      read.add(key)
      held.foreach(_.await(30, TimeUnit.SECONDS))
      Option(archives.get(key))
        .map(new ByteArrayInputStream(_))
        .getOrElse(throw new NoSuchElementException(s"This bucket holds no archive of $key."))
    }

    /** Build `label`, made and in the bucket, as a plan compiled after it was made names it. */
    def made(label: String): EnvironmentBuild = {
      val key = keyOf(label)
      val archive = archiveOf(key)
      archives.put(key, archive)
      manifests.put(key, Made(sha256(archive), archive.length, "3.12.11", Seq("tabulate==0.9.0")))
      EnvironmentBuild(key, Some(sha256(archive)), Some(archive.length.toLong))
    }

    def reads: Seq[String] = read.asScala.toList
  }

  private def cacheOn(bucket: BuildStore, waitLimit: FiniteDuration = 10.seconds) =
    new EnvironmentCache(root, bucket, threads, waitLimit, pollInterval = 10.millis)

  private def nlp(builds: EnvironmentBuild*): BoundEnvironment =
    BoundEnvironment("nlp", 12, 3, builds)

  /** What `wait`s a prepare told, in order. */
  private final class Waits extends (Wait => Unit) {
    private val told = new CopyOnWriteArrayList[Wait]()
    override def apply(wait: Wait): Unit = told.add(wait)
    def all: Seq[Wait] = told.asScala.toList
  }

  private def ready(prepare: CompletableFuture[Ready]): Ready = prepare.get(30, TimeUnit.SECONDS)

  private def refusal(prepare: CompletableFuture[Ready]): String =
    intercept[ExecutionException](prepare.get(30, TimeUnit.SECONDS)).getCause match {
      case notReady: NotReady => notReady.reason
      case other              => fail(s"not a NotReady: $other")
    }

  /** What is under the root: the builds there, and nothing else, once a prepare ended. */
  private def underRoot: Set[String] =
    Using.resource(Files.list(root))(_.iterator().asScala.map(_.getFileName.toString).toSet)

  private def run(python: String): String = {
    val process = new ProcessBuilder(python).redirectErrorStream(true).start()
    val said = new String(process.getInputStream.readAllBytes(), StandardCharsets.UTF_8).trim
    process.waitFor(30, TimeUnit.SECONDS) shouldBe true
    said
  }

  "EnvironmentCache" should "fetch each build of a version, Default's first, and run the Python of its top build" in {
    val bucket = new Bucket
    val (default, own) = (bucket.made("default"), bucket.made("nlp"))
    val environment = nlp(own, default)
    val cache = cacheOn(bucket)
    val waits = new Waits

    val fetched = ready(cache.prepare(environment, waits))

    val size = default.bytes.get + own.bytes.get
    fetched shouldBe a[Fetched]
    fetched.asInstanceOf[Fetched].bytes shouldBe size
    // Each build stacks on those under it, so they are fetched from the bottom up.
    bucket.reads shouldBe Seq(default.key, own.key)
    waits.all shouldBe Seq(Fetching(Some(size)))
    underRoot shouldBe Set(default.key, own.key)
    val python = cache.interpreterFor(Some(environment))
    python shouldBe root.resolve(own.key).resolve("venv").resolve("bin").resolve("python").toString
    run(python) shouldBe own.key
  }

  it should "fetch nothing for a version whose builds are here, and only its own for one that shares Default's" in {
    val bucket = new Bucket
    val (default, own, plots) = (bucket.made("default"), bucket.made("nlp"), bucket.made("plots"))
    val cache = cacheOn(bucket)
    ready(cache.prepare(nlp(own, default), _ => ()))
    val waits = new Waits

    ready(cache.prepare(nlp(own, default), waits)) shouldBe Present
    val charts = BoundEnvironment("charts", 13, 1, Seq(plots, default))
    ready(cache.prepare(charts, waits)).asInstanceOf[Fetched].bytes shouldBe plots.bytes.get

    bucket.reads shouldBe Seq(default.key, own.key, plots.key)
    waits.all shouldBe Seq(Fetching(plots.bytes))
  }

  it should "fetch a build once for runs that need it at once: the others wait for that fetch" in {
    val bucket = new Bucket
    val default = bucket.made("default")
    val environment = nlp(default)
    val cache = cacheOn(bucket)
    val letGo = new CountDownLatch(1)
    bucket.held = Some(letGo)
    val (firstWaits, secondWaits) = (new Waits, new Waits)

    val first = cache.prepare(environment, firstWaits)
    eventually(bucket.reads shouldBe Seq(default.key))
    val second = cache.prepare(environment, secondWaits)
    // The second joins the first's fetch, and waits for it.
    eventually(secondWaits.all shouldBe Seq(Fetching(default.bytes)))
    second.isDone shouldBe false
    letGo.countDown()

    ready(first).asInstanceOf[Fetched].bytes shouldBe default.bytes.get
    // It fetched nothing itself.
    ready(second).asInstanceOf[Fetched].bytes shouldBe 0L
    bucket.reads shouldBe Seq(default.key)
    firstWaits.all shouldBe Seq(Fetching(default.bytes))
  }

  it should "wait for a build that is being made, then fetch it, as a plan compiled before it was made names it" in {
    val bucket = new Bucket
    val made = bucket.made("default")
    val manifest = bucket.manifests.remove(made.key)
    val environment = nlp(EnvironmentBuild(made.key, None, None))
    val waits = new Waits

    val prepare = cacheOn(bucket).prepare(environment, waits)
    eventually(waits.all shouldBe Seq(Building))
    prepare.isDone shouldBe false
    // The manager writes what came of it.
    bucket.manifests.put(made.key, manifest)

    ready(prepare).asInstanceOf[Fetched].bytes shouldBe made.bytes.get
    // How big it is was not known when the run began to wait.
    waits.all shouldBe Seq(Building, Fetching(None))
    underRoot shouldBe Set(made.key)
  }

  it should "refuse a version a build of which failed, in the builder's words" in {
    val bucket = new Bucket
    val key = keyOf("default")
    bucket.manifests.put(key, Failed("Because nosuchpackage was not found, it cannot be built."))

    refusal(cacheOn(bucket).prepare(nlp(EnvironmentBuild(key, None, None)), _ => ())) shouldBe
      "nlp, version 3 could not be built: Because nosuchpackage was not found, it cannot be built."
    bucket.reads shouldBe empty
  }

  it should "refuse a version a build of which is not made in time" in {
    val bucket = new Bucket
    val build = EnvironmentBuild(keyOf("default"), None, None)

    refusal(cacheOn(bucket, waitLimit = 300.millis).prepare(nlp(build), _ => ())) shouldBe
      "nlp, version 3 was not built within 300 milliseconds."
  }

  it should "refuse an archive that is not what was built, and keep nothing of it" in {
    val bucket = new Bucket
    val default = bucket.made("default")
    // Changed in the bucket since it was built: as long, and not the same.
    val archive = bucket.archives.get(default.key)
    bucket.archives.put(default.key, archive.map(byte => (byte ^ 1).toByte))
    // Cut short there.
    val cut = bucket.made("cut")
    bucket.archives.put(cut.key, bucket.archives.get(cut.key).dropRight(1))

    Seq(default, cut).foreach { build =>
      refusal(cacheOn(bucket).prepare(nlp(build), _ => ())) shouldBe
        "A build of nlp, version 3 in the bucket of builds is not what was built: it was changed " +
          "or cut short there."
    }
    underRoot shouldBe empty
  }

  it should "refuse an archive that holds more than its build, and keep nothing of it" in {
    val bucket = new Bucket
    val key = keyOf("default")
    val archive = archiveOf(key, strays = Seq("stray.txt"))
    bucket.archives.put(key, archive)
    val build = EnvironmentBuild(key, Some(sha256(archive)), Some(archive.length.toLong))

    refusal(cacheOn(bucket).prepare(nlp(build), _ => ())) shouldBe
      s"nlp, version 3 could not be fetched to this computing unit: Its archive holds $key, " +
        s"stray.txt, not the build $key alone."
    underRoot shouldBe empty
  }

  it should "refuse a build whose archive the bucket does not hold, in the bucket's words" in {
    val bucket = new Bucket
    val build = EnvironmentBuild(keyOf("default"), Some("ab" * 32), Some(10L))

    refusal(cacheOn(bucket).prepare(nlp(build), _ => ())) shouldBe
      "nlp, version 3 could not be fetched to this computing unit: This bucket holds no archive " +
        s"of ${build.key}."
  }

  it should "make what it fetched unwritable, so a UDF cannot change it for the runs after it" in {
    assume(System.getProperty("user.name") != "root", "root writes where it likes")
    val bucket = new Bucket
    val default = bucket.made("default")

    ready(cacheOn(bucket).prepare(nlp(default), _ => ()))

    val build = root.resolve(default.key)
    val module = sitePackagesOf(build).resolve("module.py")
    Seq(build, sitePackagesOf(build), module).foreach { path =>
      withClue(s"$path: ")(Files.isWritable(path) shouldBe false)
    }
    an[AccessDeniedException] should be thrownBy Files.writeString(build.resolve("new.py"), "")
    an[AccessDeniedException] should be thrownBy Files.writeString(module, "ANSWER = 0\n")
    // The unit itself may still remove it: as the spec does after each case.
    EnvironmentCache.deleteTree(build)
    underRoot shouldBe empty
  }

  it should "refuse a worker whose version is not here, or whose operator names none" in {
    val cache = cacheOn(new Bucket)

    the[IllegalStateException] thrownBy cache.interpreterFor(
      Some(nlp(EnvironmentBuild(keyOf("default"), None, None)))
    ) should have message "nlp, version 3 is not on this computing unit."
    the[IllegalStateException] thrownBy cache.interpreterFor(None) should have message
      "The worker's operator names no environment version to run its Python in."
  }

  "EnvironmentCache.inWords" should "say a limit as a console does" in {
    EnvironmentCache.inWords(60.minutes) shouldBe "60 minutes"
    EnvironmentCache.inWords(1.minute) shouldBe "1 minute"
    EnvironmentCache.inWords(90.seconds) shouldBe "90 seconds"
    EnvironmentCache.inWords(1.second) shouldBe "1 second"
    EnvironmentCache.inWords(300.millis) shouldBe "300 milliseconds"
  }
}
