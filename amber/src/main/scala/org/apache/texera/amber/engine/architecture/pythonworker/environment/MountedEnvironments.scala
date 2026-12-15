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

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, NoSuchFileException, Path}
import java.util.concurrent.{CompletableFuture, Executor}
import scala.annotation.tailrec
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.util.control.NonFatal

/**
  * The builds of environment versions on a computing unit that has the file space's folder of
  * environments mounted at `root`, read-only (design/file-space.md). Each build is a folder at
  * its place under `root`, the root its builder made it at, as a build holds its own path.
  *
  * Nothing is fetched and nothing is written here. The computing-unit manager puts each build
  * into the file space once, for every unit, and writes what came of it beside its folder,
  * last ([[EnvironmentBuildManifest]]). So an environment is ready once each build of its
  * chain is said to be made. A build that was still being made when the plan was compiled is
  * waited for, up to `waitLimit`; one that failed is refused with why it did.
  *
  * @param executor runs what [[prepare]] is asked for, off the caller's thread. A wait for a
  *                 build to be made holds one of its threads until it ends.
  */
final class MountedEnvironments(
    val root: Path,
    executor: Executor,
    waitLimit: FiniteDuration,
    pollInterval: FiniteDuration = MountedEnvironments.PollInterval
) extends PythonEnvironments {

  override def prepare(
      environment: BoundEnvironment,
      onBuilding: () => Unit
  ): CompletableFuture[Unit] = {
    val ready = new CompletableFuture[Unit]()
    executor.execute(() =>
      try {
        // No build appears where nothing is mounted: said now, not after a wait for one.
        if (!Files.isDirectory(root)) {
          throw new NotReady(
            s"${environment.title} cannot run on this computing unit: it has no folder of " +
              s"environments at $root."
          )
        }
        val deadline = System.nanoTime() + waitLimit.toNanos
        var told = false
        @tailrec def awaitMade(build: EnvironmentBuild): Unit =
          cameOf(environment, build) match {
            case Some(_: Made) =>
              if (!Files.isDirectory(root.resolve(build.place))) {
                throw new NotReady(
                  s"${environment.title} cannot run on this computing unit: its build is said " +
                    s"to be made, and is not at ${root.resolve(build.place)}."
                )
              }
            case Some(Failed(error)) =>
              throw new NotReady(s"${environment.title} could not be built: $error")
            case None if System.nanoTime() < deadline =>
              if (!told) {
                told = true
                onBuilding()
              }
              Thread.sleep(pollInterval.toMillis)
              awaitMade(build)
            case None =>
              throw new NotReady(
                s"${environment.title} was not built within " +
                  s"${MountedEnvironments.inWords(waitLimit)}."
              )
          }
        // From Default's up, as each stacks on those under it.
        environment.builds.reverse.foreach(awaitMade)
        ready.complete(())
      } catch {
        case NonFatal(failure) => ready.completeExceptionally(notReady(environment, failure))
      }
    )
    ready
  }

  override def interpreterFor(environment: Option[BoundEnvironment]): String = {
    val bound = environment.getOrElse(
      throw new IllegalStateException(
        "The worker's operator names no environment version to run its Python in."
      )
    )
    // A build is a virtual environment at <place>/venv, as the builder makes each one
    // (environment-builder/build.py), whose python links to the one Default's build holds.
    val python = root.resolve(bound.top.place).resolve("venv").resolve("bin").resolve("python")
    if (!Files.isExecutable(python)) {
      throw new IllegalStateException(
        s"${bound.title} is not on this computing unit: there is no Python at $python."
      )
    }
    python.toString
  }

  /** What the folder says came of `build`: None while it says nothing, as it is being made. */
  private def cameOf(
      environment: BoundEnvironment,
      build: EnvironmentBuild
  ): Option[EnvironmentBuildManifest] = {
    val file = root.resolve(EnvironmentBuildManifest.fileOf(build.place))
    val text =
      try Some(new String(Files.readAllBytes(file), UTF_8))
      catch { case _: NoSuchFileException => None }
    text.map(
      EnvironmentBuildManifest
        .fromJson(_)
        .fold(
          why =>
            throw new NotReady(
              s"${environment.title} cannot run on this computing unit: $file does not say " +
                s"what came of its build. $why"
            ),
          identity
        )
    )
  }

  private def notReady(environment: BoundEnvironment, failure: Throwable): NotReady =
    failure match {
      case notReady: NotReady => notReady
      case other =>
        val why = Option(other.getMessage).filter(_.nonEmpty).getOrElse(other.toString)
        new NotReady(
          s"${environment.title} cannot run on this computing unit: its builds could not be " +
            s"read from $root ($why).",
          other
        )
    }
}

object MountedEnvironments {

  /**
    * How often a run that waits for a build to be made looks whether it is: a look reads one
    * small file of the mounted folder.
    */
  val PollInterval: FiniteDuration = 1.second

  /** A limit, as a console says it: "60 minutes", "1 minute", "45 seconds". */
  private[environment] def inWords(limit: FiniteDuration): String = {
    def counted(count: Long, unit: String): String = s"$count $unit${if (count == 1) "" else "s"}"
    if (limit.toMinutes >= 1 && limit.toSeconds % 60 == 0) counted(limit.toMinutes, "minute")
    else if (limit.toSeconds >= 1) counted(limit.toSeconds, "second")
    else counted(limit.toMillis, "millisecond")
  }
}
