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

import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{Failed, Made}
import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  EnvironmentBuildManifest
}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments.NotReady
import org.scalatest.BeforeAndAfterEach
import org.scalatest.concurrent.Eventually
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.time.{Millis, Seconds, Span}

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{Files, Path}
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.{CompletableFuture, ExecutionException, Executors, TimeUnit}
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._

/**
  * A computing unit's environments as it has them mounted: a folder of builds that something else
  * fills, as the computing-unit manager fills the file space's. Here the spec does.
  */
class MountedEnvironmentsSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterEach
    with Eventually {

  implicit override val patienceConfig: PatienceConfig =
    PatienceConfig(timeout = Span(10, Seconds), interval = Span(20, Millis))

  private val defaultBuild = EnvironmentBuild("d" * 64, "1/1/cpu-x86_64-dddddddddddd")
  private val nlpBuild = EnvironmentBuild("a" * 64, "12/3/cpu-x86_64-aaaaaaaaaaaa")

  /** A version of `nlp`, on its own build and Default's. */
  private val nlp = BoundEnvironment("nlp", 12, 3, Seq(nlpBuild, defaultBuild))
  private val default = BoundEnvironment("Default", 1, 1, Seq(defaultBuild))

  private val threads = Executors.newCachedThreadPool()
  private var root: Path = _

  override def beforeEach(): Unit = root = Files.createTempDirectory("mounted-environments-")

  override def afterEach(): Unit = {
    // Whatever a test made read-only is given back, to be removed.
    Files.walk(root).iterator().asScala.toSeq.foreach { path =>
      if (Files.isDirectory(path))
        Files.setPosixFilePermissions(path, PosixFilePermissions.fromString("rwxr-xr-x"))
    }
    Files.walk(root).iterator().asScala.toSeq.reverse.foreach(Files.delete)
  }

  private def environments(waitLimit: FiniteDuration = 30.seconds, at: Path = root) =
    new MountedEnvironments(at, threads, waitLimit, pollInterval = 20.millis)

  private def manifestOf(build: EnvironmentBuild): Path = root.resolve(s"${build.place}.json")

  /** Puts `build` in the folder as the manager does: its folder, then what came of it. */
  private def make(build: EnvironmentBuild): Unit = {
    val bin = Files.createDirectories(root.resolve(build.place).resolve("venv").resolve("bin"))
    val python = Files.write(bin.resolve("python"), "#!/bin/sh\nexit 0\n".getBytes(UTF_8))
    Files.setPosixFilePermissions(python, PosixFilePermissions.fromString("r-xr-xr-x"))
    say(build, EnvironmentBuildManifest.toJson(Made("e" * 64, 1234L, "3.12.11", Nil)))
  }

  /** Says what came of `build`, as the manager does: under its name whole, never half. */
  private def say(build: EnvironmentBuild, text: String): Unit = {
    Files.createDirectories(manifestOf(build).getParent)
    val written = Files.write(Files.createTempFile(root, ".said-", ".json"), text.getBytes(UTF_8))
    Files.createLink(manifestOf(build), written)
    Files.delete(written)
  }

  private def fail(build: EnvironmentBuild, error: String): Unit =
    say(build, EnvironmentBuildManifest.toJson(Failed(error)))

  private def await(prepared: CompletableFuture[Unit]): Unit = prepared.get(30, TimeUnit.SECONDS)

  private def reasonOf(prepared: CompletableFuture[Unit]): String = {
    val failure = intercept[ExecutionException](await(prepared)).getCause
    failure shouldBe a[NotReady]
    failure.asInstanceOf[NotReady].reason
  }

  private val neverWaits: () => Unit = () => fail("The run was told that it waits.")

  "MountedEnvironments" should "find an environment whose builds are made ready, and run the Python of its top build" in {
    make(defaultBuild)
    make(nlpBuild)
    val mounted = environments()

    await(mounted.prepare(nlp, neverWaits))

    mounted.interpreterFor(Some(nlp)) shouldBe
      root.resolve("12/3/cpu-x86_64-aaaaaaaaaaaa/venv/bin/python").toString
    mounted.interpreterFor(Some(default)) shouldBe
      root.resolve("1/1/cpu-x86_64-dddddddddddd/venv/bin/python").toString
  }

  it should "write nothing: a unit has the folder read-only" in {
    make(defaultBuild)
    make(nlpBuild)
    val before = Files.walk(root).iterator().asScala.map(root.relativize(_).toString).toSet
    Files.walk(root).iterator().asScala.toSeq.filter(Files.isDirectory(_)).foreach { folder =>
      Files.setPosixFilePermissions(folder, PosixFilePermissions.fromString("r-xr-xr-x"))
    }
    val mounted = environments()

    await(mounted.prepare(nlp, neverWaits))
    mounted.interpreterFor(Some(nlp))

    Files.walk(root).iterator().asScala.map(root.relativize(_).toString).toSet shouldBe before
  }

  it should "wait for a build that is being made, say so once, and be ready once it is said to be made" in {
    make(defaultBuild)
    val waits = new AtomicInteger()
    val prepared = environments().prepare(nlp, () => waits.incrementAndGet())

    eventually(waits.get() shouldBe 1)
    // Its folder is there before it is whole: nothing runs it until it is said to be made.
    Files.createDirectories(root.resolve(nlpBuild.place).resolve("venv"))
    Thread.sleep(150)
    prepared.isDone shouldBe false

    make(nlpBuild)

    await(prepared)
    waits.get() shouldBe 1
  }

  it should "wait for every build of a version, Default's too, and say once that it waits" in {
    val waits = new AtomicInteger()
    val prepared = environments().prepare(nlp, () => waits.incrementAndGet())

    eventually(waits.get() shouldBe 1)
    make(nlpBuild)
    Thread.sleep(150)
    prepared.isDone shouldBe false
    make(defaultBuild)

    await(prepared)
    waits.get() shouldBe 1
  }

  it should "refuse a version a build of which failed, in the builder's words, without a wait" in {
    make(defaultBuild)
    fail(nlpBuild, "No solution found: nosuchpackage was not found in the package registry.")

    reasonOf(environments().prepare(nlp, neverWaits)) shouldBe
      "nlp, version 3 could not be built: No solution found: nosuchpackage was not found in " +
        "the package registry."
  }

  it should "refuse a version whose build fails while a run waits for it" in {
    make(defaultBuild)
    val waits = new AtomicInteger()
    val prepared = environments().prepare(nlp, () => waits.incrementAndGet())
    eventually(waits.get() shouldBe 1)

    fail(nlpBuild, "The build took longer than 60 minutes, so it was stopped.")

    reasonOf(prepared) shouldBe
      "nlp, version 3 could not be built: The build took longer than 60 minutes, so it was " +
        "stopped."
  }

  it should "refuse a version a build of which is not made in time" in {
    make(defaultBuild)

    reasonOf(environments(waitLimit = 100.millis).prepare(nlp, () => ())) shouldBe
      "nlp, version 3 was not built within 100 milliseconds."
  }

  it should "refuse at once on a unit that has no folder of environments" in {
    val missing = root.resolve("not-mounted")

    // Not after the wait for a build: no build can appear where there is no folder.
    val prepared = environments(waitLimit = 1.hour, at = missing).prepare(nlp, neverWaits)

    reasonOf(prepared) shouldBe
      s"nlp, version 3 cannot run on this computing unit: it has no folder of environments at " +
        s"$missing."
  }

  it should "refuse a build of which the folder says something it cannot read" in {
    make(defaultBuild)
    say(nlpBuild, """{"status":"BUILDING"}""")

    reasonOf(environments().prepare(nlp, neverWaits)) shouldBe
      s"nlp, version 3 cannot run on this computing unit: ${manifestOf(nlpBuild)} does not say " +
        "what came of its build. Its status is neither READY nor FAILED."
  }

  it should "refuse a build that is said to be made and is not there" in {
    make(defaultBuild)
    say(nlpBuild, EnvironmentBuildManifest.toJson(Made("e" * 64, 1234L, "3.12.11", Nil)))

    reasonOf(environments().prepare(nlp, neverWaits)) shouldBe
      s"nlp, version 3 cannot run on this computing unit: its build is said to be made, and " +
        s"is not at ${root.resolve(nlpBuild.place)}."
  }

  it should "refuse a worker whose version is not here, or whose operator names none" in {
    make(defaultBuild)
    val mounted = environments()

    the[IllegalStateException] thrownBy mounted.interpreterFor(Some(nlp)) should have message
      s"nlp, version 3 is not on this computing unit: there is no Python at " +
        s"${root.resolve("12/3/cpu-x86_64-aaaaaaaaaaaa/venv/bin/python")}."
    the[IllegalStateException] thrownBy mounted.interpreterFor(None) should have message
      "The worker's operator names no environment version to run its Python in."
  }

  "MountedEnvironments.inWords" should "say a limit as a console does" in {
    MountedEnvironments.inWords(60.minutes) shouldBe "60 minutes"
    MountedEnvironments.inWords(1.minute) shouldBe "1 minute"
    MountedEnvironments.inWords(45.seconds) shouldBe "45 seconds"
    MountedEnvironments.inWords(90.seconds) shouldBe "90 seconds"
    MountedEnvironments.inWords(100.millis) shouldBe "100 milliseconds"
  }
}
