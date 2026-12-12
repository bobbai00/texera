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

import com.github.luben.zstd.ZstdInputStream
import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{Failed, Made}
import org.apache.texera.amber.core.workflow.{BoundEnvironment, EnvironmentBuild}
import org.apache.texera.amber.engine.architecture.pythonworker.environment.PythonEnvironments._

import java.io.IOException
import java.nio.charset.StandardCharsets
import java.nio.file._
import java.nio.file.attribute.BasicFileAttributes
import java.security.{DigestInputStream, MessageDigest}
import java.util.HexFormat
import java.util.concurrent.{
  CompletableFuture,
  ConcurrentHashMap,
  Executor,
  ExecutionException,
  TimeUnit
}
import scala.annotation.tailrec
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._
import scala.util.control.NonFatal
import scala.util.{Try, Using}

/**
  * The builds of environment versions on this computing unit, each unpacked under `root` in a
  * directory named by its key, from its archive in the bucket of builds. A build holds paths
  * under the root the builder made it at, so `root` is that one.
  *
  * An environment is ready once every build of its chain is here: they are fetched from
  * Default's up, as each stacks on those under it. A build is fetched once, however many runs ask
  * for it at once; the others wait for that fetch. Its archive is checked against the digest
  * the plan names or, for a build that was still being made when the plan was compiled, the one
  * the manager wrote once it was made, which the fetch waits for, up to `waitLimit`, and fails
  * on when the build failed. It is unpacked beside its place and moved there, so a build that is
  * there is whole, and another process that unpacks it at once spoils nothing. Nothing in it can
  * be written, so a UDF cannot change it for the runs after it.
  *
  * Builds stay for as long as the unit's disk does: the pod's on Kubernetes, the volume's on
  * Docker.
  *
  * @param executor runs what [[prepare]] is asked for, off the caller's thread. A fetch, and a
  *                 wait for a build to be made, holds one of its threads until it ends.
  */
final class EnvironmentCache(
    val root: Path,
    store: BuildStore,
    executor: Executor,
    waitLimit: FiniteDuration,
    pollInterval: FiniteDuration = EnvironmentCache.PollInterval,
    unpackLimit: FiniteDuration = EnvironmentCache.UnpackLimit
) extends PythonEnvironments
    with LazyLogging {

  // The fetches under way, by build key.
  private val underWay = new ConcurrentHashMap[String, CompletableFuture[Unit]]()

  override def prepare(
      environment: BoundEnvironment,
      onWait: Wait => Unit
  ): CompletableFuture[Ready] = {
    val ready = new CompletableFuture[Ready]()
    executor.execute(() =>
      try {
        val missing = environment.builds.reverse.filterNot(isHere)
        if (missing.isEmpty) ready.complete(Present)
        else {
          val started = System.nanoTime()
          val told = new Told(
            onWait,
            Option.when(missing.forall(_.bytes.isDefined))(missing.flatMap(_.bytes).sum)
          )
          val bytes = missing.map(fetch(environment, _, told)).sum
          ready.complete(Fetched(bytes, (System.nanoTime() - started) / 1e9))
        }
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
    // A build is a virtual environment at <key>/venv, as the builder makes each one
    // (environment-builder/build.py), whose python links to the one Default's build holds.
    val python = root.resolve(bound.top.key).resolve("venv").resolve("bin").resolve("python")
    if (!Files.isExecutable(python)) {
      throw new IllegalStateException(s"${bound.title} is not on this computing unit.")
    }
    python.toString
  }

  private def isHere(build: EnvironmentBuild): Boolean = Files.isDirectory(root.resolve(build.key))

  /**
    * Makes `build` here: fetches it, or waits for the fetch of it that is under way.
    *
    * @return how many bytes this call fetched
    */
  private def fetch(environment: BoundEnvironment, build: EnvironmentBuild, told: Told): Long = {
    val mine = new CompletableFuture[Unit]()
    Option(underWay.putIfAbsent(build.key, mine)) match {
      case Some(theirs) =>
        told.fetching()
        try theirs.get()
        catch { case failed: ExecutionException => throw failed.getCause }
        0L
      case None =>
        try {
          val bytes = if (isHere(build)) 0L else fetchNow(environment, build, told)
          mine.complete(())
          bytes
        } catch {
          case NonFatal(failure) =>
            mine.completeExceptionally(failure)
            throw failure
        } finally underWay.remove(build.key, mine)
    }
  }

  private def fetchNow(environment: BoundEnvironment, build: EnvironmentBuild, told: Told): Long = {
    val (sha256, bytes) = (build.sha256, build.bytes) match {
      case (Some(digest), Some(size)) => (digest, size)
      case _                          => made(environment, build, told)
    }
    told.fetching()
    val started = System.nanoTime()
    Files.createDirectories(root)
    val archive = Files.createTempFile(root, ".fetching-", ".tar.zst")
    try {
      val digest = MessageDigest.getInstance("SHA-256")
      val written = Using.resource(new DigestInputStream(store.archive(build.key), digest)) {
        stream => Files.copy(stream, archive, StandardCopyOption.REPLACE_EXISTING)
      }
      if (written != bytes || HexFormat.of().formatHex(digest.digest()) != sha256) {
        throw new NotReady(
          s"A build of ${environment.title} in the bucket of builds is not what was built: it " +
            "was changed or cut short there."
        )
      }
      unpack(archive, build.key)
      val seconds = (System.nanoTime() - started) / 1e9
      logger.info(
        f"Fetched build ${build.key} of ${environment.title} ($bytes bytes, $seconds%.1f s)."
      )
      bytes
    } finally Files.deleteIfExists(archive)
  }

  /**
    * The digest and size of `build`'s archive, once the manager says it is made.
    *
    * @throws NotReady if it failed, or is not made by `waitLimit`
    */
  private def made(
      environment: BoundEnvironment,
      build: EnvironmentBuild,
      told: Told
  ): (String, Long) = {
    val deadline = System.nanoTime() + waitLimit.toNanos
    @tailrec def poll(): (String, Long) =
      store.manifest(build.key) match {
        case Some(Made(sha256, bytes, _, _)) => (sha256, bytes)
        case Some(Failed(error)) =>
          throw new NotReady(s"${environment.title} could not be built: $error")
        case None if System.nanoTime() < deadline =>
          told.building()
          Thread.sleep(pollInterval.toMillis)
          poll()
        case None =>
          throw new NotReady(
            s"${environment.title} was not built within ${EnvironmentCache.inWords(waitLimit)}."
          )
      }
    poll()
  }

  /** Unpacks `archive`, which holds the build `key` alone, to its place under `root`. */
  private def unpack(archive: Path, key: String): Unit = {
    val staging = Files.createTempDirectory(root, ".unpacking-")
    val said = Files.createTempFile(root, ".unpacking-", ".log")
    try {
      val tar = new ProcessBuilder("tar", "-x", "-f", "-", "-C", staging.toString)
        .redirectErrorStream(true)
        .redirectOutput(said.toFile)
        .start()
      // Fed from the archive as zstd reads it; tar stops reading at an error of its own.
      val fed = Try(
        Using.resources(new ZstdInputStream(Files.newInputStream(archive)), tar.getOutputStream)(
          (in, out) => in.transferTo(out)
        )
      )
      if (!tar.waitFor(unpackLimit.toMillis, TimeUnit.MILLISECONDS)) {
        tar.destroyForcibly()
        throw new IOException(
          s"tar did not unpack it within ${EnvironmentCache.inWords(unpackLimit)}."
        )
      }
      if (tar.exitValue() != 0) {
        val output = new String(Files.readAllBytes(said), StandardCharsets.UTF_8).trim
        throw new IOException(s"tar could not unpack it: $output")
      }
      fed.get
      val held = Using.resource(Files.list(staging))(
        _.iterator().asScala.map(_.getFileName.toString).toSeq.sorted
      )
      if (held != Seq(key)) {
        throw new IOException(
          s"Its archive holds ${held.mkString(", ")}, not the build $key alone."
        )
      }
      val unpacked = staging.resolve(key)
      // Its own directory stays writable until it is moved, which writes its "..".
      EnvironmentCache.protectUnder(unpacked)
      val moved =
        try {
          Files.move(unpacked, root.resolve(key))
          true
        } catch {
          // Another process unpacked it meanwhile: it is whole there.
          case _: FileAlreadyExistsException | _: DirectoryNotEmptyException
              if Files.isDirectory(root.resolve(key)) =>
            false
        }
      if (moved) root.resolve(key).toFile.setWritable(false, false)
    } finally {
      EnvironmentCache.deleteTree(staging)
      Files.deleteIfExists(said)
    }
  }

  private def notReady(environment: BoundEnvironment, failure: Throwable): NotReady =
    failure match {
      case notReady: NotReady => notReady
      case other =>
        val why = Option(other.getMessage).filter(_.nonEmpty).getOrElse(other.toString)
        new NotReady(
          s"${environment.title} could not be fetched to this computing unit: $why",
          other
        )
    }

  /** Tells `onWait` of each wait once: [[Fetching]] with `bytes`, where they are known. */
  private final class Told(onWait: Wait => Unit, bytes: Option[Long]) {
    private var toldBuilding = false
    private var toldFetching = false

    def building(): Unit =
      if (!toldBuilding) {
        toldBuilding = true
        onWait(Building)
      }

    def fetching(): Unit =
      if (!toldFetching) {
        toldFetching = true
        onWait(Fetching(bytes))
      }
  }
}

object EnvironmentCache {

  /** How often a run that waits for a build to be made asks whether it is. */
  val PollInterval: FiniteDuration = 3.seconds

  /** How long tar may take to unpack one build. */
  val UnpackLimit: FiniteDuration = 30.minutes

  /** A limit, as a console says it: "60 minutes", "1 minute", "45 seconds". */
  private[environment] def inWords(limit: FiniteDuration): String = {
    def counted(count: Long, unit: String): String = s"$count $unit${if (count == 1) "" else "s"}"
    if (limit.toMinutes >= 1 && limit.toSeconds % 60 == 0) counted(limit.toMinutes, "minute")
    else if (limit.toSeconds >= 1) counted(limit.toSeconds, "second")
    else counted(limit.toMillis, "millisecond")
  }

  /**
    * Takes write access, everyone's, from all under `top`, but not from `top` itself, and not
    * through a link: a build's links may lead to builds under it, or out of the unit's disk.
    */
  private[environment] def protectUnder(top: Path): Unit =
    Files.walkFileTree(
      top,
      new SimpleFileVisitor[Path] {
        override def visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult = {
          if (!attrs.isSymbolicLink) file.toFile.setWritable(false, false)
          FileVisitResult.CONTINUE
        }
        override def postVisitDirectory(dir: Path, failure: IOException): FileVisitResult = {
          if (failure != null) throw failure
          if (dir != top) dir.toFile.setWritable(false, false)
          FileVisitResult.CONTINUE
        }
      }
    )

  /** Removes `top` and all under it, write-protected directories too, following no link. */
  private[environment] def deleteTree(top: Path): Unit =
    if (Files.exists(top, LinkOption.NOFOLLOW_LINKS)) {
      Files.walkFileTree(
        top,
        new SimpleFileVisitor[Path] {
          override def preVisitDirectory(dir: Path, attrs: BasicFileAttributes): FileVisitResult = {
            dir.toFile.setWritable(true, true)
            FileVisitResult.CONTINUE
          }
          override def visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult = {
            Files.delete(file)
            FileVisitResult.CONTINUE
          }
          override def postVisitDirectory(dir: Path, failure: IOException): FileVisitResult = {
            Files.delete(dir)
            FileVisitResult.CONTINUE
          }
        }
      )
    }
}
