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

package org.apache.texera.service.util

import ch.qos.logback.classic.{Level, Logger => LogbackLogger}
import org.apache.texera.amber.core.storage.util.{
  DvcStorageClient,
  LakeFSStorageClient,
  OxenStorageClient,
  S3VersionedFileStorageClient,
  VersionedFileStorageClient
}
import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.service.MockLakeFS
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.slf4j.{Logger, LoggerFactory}

import java.io.ByteArrayInputStream
import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.nio.file.{Files, Paths}
import java.util.UUID
import java.util.concurrent.Executors
import scala.collection.mutable.ListBuffer
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.util.Random

/**
  * Times the same workloads on several versioned file storages, on one RustFS and one machine.
  * Opt-in: it runs only when TEXERA_VERSIONED_FILE_BENCHMARK=true, and writes every sample to
  * TEXERA_VERSIONED_FILE_BENCHMARK_OUT (default target/benchmark.csv).
  * TEXERA_VERSIONED_FILE_BENCHMARK_STORAGES names the storages, as in storage.versioned-file.type
  * (default lakefs,s3). TEXERA_VERSIONED_FILE_BENCHMARK_FILES (default 10,100,1000),
  * TEXERA_VERSIONED_FILE_BENCHMARK_ROUNDS (default 3) and
  * TEXERA_VERSIONED_FILE_BENCHMARK_UPLOAD_THREADS (default 8) size it.
  *
  * A round, for N files of 16 KiB: create a repository, upload the files from several threads
  * (each upload is initiate, one part, complete), list the staged changes, commit, list the
  * version twice, then for up to 200 files read the size, presign, fetch the presigned URL and
  * download; for up to 50 files stage a removal and discard it; read the repository size, commit
  * one changed file on top, and delete the repository. A second workload uploads, commits and
  * downloads one 256 MiB file in 16 MiB parts. The storages take turns, each going first in one
  * round after another, after one warm-up round each.
  */
class VersionedFileStorageBenchmark
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockLakeFS {

  private val enabled = sys.env.get("TEXERA_VERSIONED_FILE_BENCHMARK").contains("true")
  private val output = Paths.get(
    sys.env.getOrElse("TEXERA_VERSIONED_FILE_BENCHMARK_OUT", "target/benchmark.csv")
  )
  private val fileCounts = sys.env
    .get("TEXERA_VERSIONED_FILE_BENCHMARK_FILES")
    .map(_.split(',').map(_.trim.toInt).toList)
    .getOrElse(List(10, 100, 1000))
  private val rounds =
    sys.env.get("TEXERA_VERSIONED_FILE_BENCHMARK_ROUNDS").map(_.toInt).getOrElse(3)
  private val uploadThreads =
    sys.env.get("TEXERA_VERSIONED_FILE_BENCHMARK_UPLOAD_THREADS").map(_.toInt).getOrElse(8)

  private val SmallFileBytes = 16 * 1024
  private val FilesReadPerRound = 200
  private val FilesRemovedPerRound = 50
  private val LargeFileBytes = 256 * 1024 * 1024
  private val LargePartBytes = 16 * 1024 * 1024

  // The containers are chosen while this class is still being constructed, hence lazy.
  private lazy val storages: List[(String, VersionedFileStorageClient)] =
    sys.env
      .getOrElse("TEXERA_VERSIONED_FILE_BENCHMARK_STORAGES", "lakefs,s3")
      .split(',')
      .toList
      .map {
        case "lakefs" => "lakefs" -> LakeFSStorageClient
        case "s3"     => "s3" -> S3VersionedFileStorageClient
        case "oxen"   => "oxen" -> OxenStorageClient
        case "dvc"    => "dvc" -> DvcStorageClient
      }

  override protected def withOxen: Boolean = storages.exists(_._1 == "oxen")
  override protected def withDvc: Boolean = storages.exists(_._1 == "dvc")

  private def inTurns(round: Int): List[(String, VersionedFileStorageClient)] = {
    val (later, first) = storages.splitAt((round - 1) % storages.size)
    first ++ later
  }

  private case class Sample(storage: String, workload: String, operation: String, millis: Double)
  private val samples = ListBuffer[Sample]()
  private var recording = true

  override protected def beforeAll(): Unit = {
    // With no logback configuration a test JVM logs at DEBUG, and the S3 client then writes every
    // byte it sends and receives to the console. The benchmark must not time that.
    if (enabled) {
      LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME) match {
        case root: LogbackLogger => root.setLevel(Level.WARN)
        case _                   =>
      }
    }
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
  }

  private def timed[T](storage: String, workload: String, operation: String)(body: => T): T = {
    val start = System.nanoTime()
    val result = body
    val millis = (System.nanoTime() - start) / 1e6
    if (recording) samples.synchronized(samples += Sample(storage, workload, operation, millis))
    result
  }

  private def upload(
      storage: VersionedFileStorageClient,
      repo: String,
      path: String,
      bytes: Array[Byte],
      partBytes: Int
  ): Unit = {
    val parts = bytes.grouped(partBytes).toList
    val handle = storage.initiateMultipartUpload(repo, path, parts.size)
    val etags = parts.zipWithIndex.map {
      case (part, index) =>
        (index + 1) -> storage.uploadPart(
          handle.uploadId,
          handle.physicalAddress,
          index + 1,
          new ByteArrayInputStream(part),
          part.length.toLong
        )
    }
    storage.completeMultipartUpload(repo, path, handle.uploadId, etags, handle.physicalAddress)
  }

  private def download(
      storage: VersionedFileStorageClient,
      repo: String,
      version: String,
      path: String
  ): Long = {
    val file = storage.getFileFromRepo(repo, version, path)
    try Files.size(file.toPath)
    finally Files.deleteIfExists(file.toPath)
  }

  private val http = HttpClient.newHttpClient()

  private def smallFilesRound(
      name: String,
      storage: VersionedFileStorageClient,
      files: Int
  ): Unit = {
    val workload = s"$files files"
    val repo = s"bench-${UUID.randomUUID().toString.take(13)}"
    val random = new Random(files)
    val contents = (1 to files).map { i =>
      val bytes = new Array[Byte](SmallFileBytes)
      random.nextBytes(bytes)
      f"dir${i % 10}/file$i%05d.bin" -> bytes
    }

    timed(name, workload, "create repository")(storage.initRepo(repo))

    val pool = Executors.newFixedThreadPool(uploadThreads)
    implicit val ec: ExecutionContext = ExecutionContext.fromExecutor(pool)
    try {
      timed(name, workload, s"upload all files ($uploadThreads threads)") {
        val uploads = contents.map {
          case (path, bytes) =>
            Future(
              timed(name, workload, "upload one file")(
                upload(storage, repo, path, bytes, Int.MaxValue)
              )
            )
        }
        Await.result(Future.sequence(uploads), 30.minutes)
      }
    } finally pool.shutdown()

    timed(name, workload, "list staged changes")(
      storage.retrieveUncommittedObjects(repo)
    ) should have size files.toLong
    val version = timed(name, workload, "commit")(storage.createCommit(repo, "v1"))
    timed(name, workload, "list version (first read)")(
      storage.retrieveObjectsOfVersion(repo, version)
    ) should have size files.toLong
    timed(name, workload, "list version (again)")(
      storage.retrieveObjectsOfVersion(repo, version)
    ) should have size files.toLong

    contents.take(FilesReadPerRound).foreach {
      case (path, bytes) =>
        timed(name, workload, "file size")(
          storage.getFileSize(repo, version, path)
        ) shouldBe bytes.length.toLong
        val url = timed(name, workload, "presign")(storage.getFilePresignedUrl(repo, version, path))
        val response = timed(name, workload, "fetch presigned URL") {
          http.send(
            HttpRequest.newBuilder(URI.create(url)).GET().build(),
            HttpResponse.BodyHandlers.ofByteArray()
          )
        }
        response.statusCode() shouldBe 200
        timed(name, workload, "download")(
          download(storage, repo, version, path)
        ) shouldBe bytes.length.toLong
    }

    contents.take(FilesRemovedPerRound).foreach {
      case (path, _) =>
        timed(name, workload, "stage a removal")(storage.deleteObject(repo, path))
        timed(name, workload, "discard a staged change")(
          storage.resetObjectUploadOrDeletion(repo, path)
        )
    }

    timed(name, workload, "repository size")(
      storage.retrieveRepositorySize(repo)
    ) shouldBe files.toLong * SmallFileBytes
    upload(storage, repo, contents.head._1, Array.fill[Byte](SmallFileBytes)(1), Int.MaxValue)
    timed(name, workload, "commit one change on top")(storage.createCommit(repo, "v2"))
    timed(name, workload, "delete repository")(storage.deleteRepo(repo))
  }

  private def largeFileRound(name: String, storage: VersionedFileStorageClient): Unit = {
    val workload = "one 256 MiB file"
    val repo = s"bench-${UUID.randomUUID().toString.take(13)}"
    val bytes = new Array[Byte](LargeFileBytes)
    new Random(7).nextBytes(bytes)
    storage.initRepo(repo)
    timed(name, workload, "upload (16 MiB parts)")(
      upload(storage, repo, "big.bin", bytes, LargePartBytes)
    )
    val version = timed(name, workload, "commit")(storage.createCommit(repo, "v1"))
    timed(name, workload, "download")(
      download(storage, repo, version, "big.bin")
    ) shouldBe LargeFileBytes.toLong
    storage.deleteRepo(repo)
  }

  private def benchmark(description: String)(body: => Unit): Unit =
    if (enabled) it should description in body else it should description ignore body

  behavior of "the versioned file storages"

  benchmark("warm up") {
    recording = false
    storages.foreach { case (name, storage) => smallFilesRound(name, storage, 10) }
    recording = true
  }

  benchmark("handle many small files") {
    for (files <- fileCounts; round <- 1 to rounds) {
      inTurns(round).foreach { case (name, storage) => smallFilesRound(name, storage, files) }
    }
  }

  benchmark("handle one large file") {
    for (round <- 1 to rounds) {
      inTurns(round).foreach { case (name, storage) => largeFileRound(name, storage) }
    }
  }

  override protected def afterAll(): Unit = {
    if (enabled && samples.nonEmpty) {
      Files.createDirectories(output.toAbsolutePath.getParent)
      val lines = "storage,workload,operation,millis" +: samples.toList.map(s =>
        s"${s.storage},${s.workload},${s.operation},${s.millis}"
      )
      Files.write(output, lines.mkString("\n").getBytes)
      println(s"Benchmark samples written to ${output.toAbsolutePath}")
    }
    super.afterAll()
  }
}
