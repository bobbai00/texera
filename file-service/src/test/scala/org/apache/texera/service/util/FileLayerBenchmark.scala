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
import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.databind.node.ObjectNode
import io.lakefs.clients.sdk.{ApiClient, RefsApi, ServerConfiguration, ServerVariable}
import org.apache.texera.amber.core.storage.util.{
  LakeFSStorageClient,
  S3VersionedFileStorageClient,
  VersionedFileStorageClient
}
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.dao.SqlServer
import org.slf4j.{Logger, LoggerFactory}
import software.amazon.awssdk.auth.credentials.{AwsBasicCredentials, StaticCredentialsProvider}
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request
import software.amazon.awssdk.services.s3.{S3Client, S3Configuration}

import java.io.{ByteArrayInputStream, InputStream, RandomAccessFile}
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.net.{URI, URLEncoder}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, LinkOption, Path, Paths}
import java.sql.DriverManager
import java.util.Base64
import java.util.concurrent.atomic.{AtomicInteger, AtomicLong}
import java.util.concurrent.{Callable, Executors, TimeUnit}
import scala.collection.mutable.ListBuffer
import scala.jdk.CollectionConverters._
import scala.util.{Random, Using}

/**
  * Part 1 of the file-layer benchmark: the same workloads on LakeFS and on our own layer on S3,
  * both called through [[VersionedFileStorageClient]], against the servers that
  * `bin/benchmark/file-layer/stack.sh up` starts. Not a test: `bin/benchmark/file-layer/part1.sh`
  * runs its `main` with the test classpath and the stack's settings in the environment.
  *
  *   write <data folder> <out folder> <rounds>
  *     For each round and storage: upload and commit the Default environment, change one file
  *     and commit again, upload and commit the model file, upload and commit the dataset. The
  *     last round's repositories are kept for Part 2 and named in `versions.json`.
  *   read <out folder> <round>
  *     One round of reads of the kept versions: list, diff, first byte, a whole large file, many
  *     readers at once. Each round runs in a new process, so that no version is cached when it
  *     starts.
  */
object FileLayerBenchmark {

  private val storages: List[(String, VersionedFileStorageClient)] =
    List("lakefs" -> LakeFSStorageClient, "s3" -> S3VersionedFileStorageClient)

  private val UploadThreads = 32
  private val ChangedFile = "lib/python3.12/site-packages/pandas/__init__.py"
  private val PartBytes: Long = StorageConfig.s3MultipartUploadPartSize
  private val SmallFileLimit = 64 * 1024L

  private case class Sample(
      phase: String,
      round: Int,
      storage: String,
      workload: String,
      operation: String,
      unit: String,
      value: Double
  )
  private val samples = ListBuffer[Sample]()
  private var phase = ""
  private var round = 0

  private def record(storage: String, workload: String, operation: String, unit: String)(
      value: Double
  ): Unit =
    samples.synchronized(samples += Sample(phase, round, storage, workload, operation, unit, value))

  private def timed[T](storage: String, workload: String, operation: String)(body: => T): T = {
    val start = System.nanoTime()
    val result = body
    record(storage, workload, operation, "ms")((System.nanoTime() - start) / 1e6)
    result
  }

  private def log(message: String): Unit = println(s"[file-layer] $message")

  // ---------------------------------------------------------------------------------------------
  // Clients that are not the storages under test: the bucket, LakeFS's REST API, plain HTTP
  // ---------------------------------------------------------------------------------------------

  private lazy val s3: S3Client = S3Client
    .builder()
    .endpointOverride(URI.create(StorageConfig.s3Endpoint))
    .region(Region.of(StorageConfig.s3Region))
    .credentialsProvider(
      StaticCredentialsProvider.create(
        AwsBasicCredentials.create(StorageConfig.s3Username, StorageConfig.s3Password)
      )
    )
    .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
    .build()

  private lazy val lakefsRefs: RefsApi = {
    val client = new ApiClient()
    client.setUsername(StorageConfig.lakefsUsername)
    client.setPassword(StorageConfig.lakefsPassword)
    client.setServers(
      List(
        new ServerConfiguration(
          StorageConfig.lakefsEndpoint,
          "LakeFS API server endpoint",
          new java.util.HashMap[String, ServerVariable]()
        )
      ).asJava
    )
    new RefsApi(client)
  }

  private val http: HttpClient =
    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build()

  private val lakefsAuth = "Basic " + Base64.getEncoder.encodeToString(
    s"${StorageConfig.lakefsUsername}:${StorageConfig.lakefsPassword}".getBytes(UTF_8)
  )

  private val json = new ObjectMapper()

  /** Bytes the bucket holds under a repository's prefix: its files and the storage's metadata. */
  private def bucketBytes(storage: String, repo: String): Long = {
    val bucket =
      if (storage == "lakefs") StorageConfig.lakefsBucketName
      else StorageConfig.s3VersionedFilesBucket
    s3.listObjectsV2Paginator(
      ListObjectsV2Request.builder().bucket(bucket).prefix(s"$repo/").build()
    ).contents()
      .asScala
      .map(_.size().longValue())
      .sum
  }

  // ---------------------------------------------------------------------------------------------
  // Writing
  // ---------------------------------------------------------------------------------------------

  /** The regular files under `root`, by path relative to it. Symbolic links are left out. */
  private def filesUnder(root: Path): Vector[(String, Path)] =
    Using.resource(Files.walk(root)) { stream =>
      stream
        .iterator()
        .asScala
        .filter(Files.isRegularFile(_, LinkOption.NOFOLLOW_LINKS))
        .map(file => root.relativize(file).toString -> file)
        .toVector
        .sortBy(_._1)
    }

  /** Uploads one file as Texera's file service does: a multipart upload in 16 MiB parts. */
  private def uploadFile(
      storage: VersionedFileStorageClient,
      repo: String,
      path: String,
      bytesOf: (Long, Int) => Array[Byte],
      size: Long
  ): Unit = {
    val parts = math.max(1L, (size + PartBytes - 1) / PartBytes).toInt
    val upload = storage.initiateMultipartUpload(repo, path, parts)
    val etags = (1 to parts).map { part =>
      val offset = (part - 1) * PartBytes
      val length = math.min(PartBytes, size - offset).toInt
      part -> storage.uploadPart(
        upload.uploadId,
        upload.physicalAddress,
        part,
        new ByteArrayInputStream(bytesOf(offset, length)),
        length.toLong
      )
    }.toList
    storage.completeMultipartUpload(repo, path, upload.uploadId, etags, upload.physicalAddress)
  }

  private def uploadLocalFile(
      storage: VersionedFileStorageClient,
      repo: String,
      path: String,
      file: Path
  ): Unit =
    Using.resource(new RandomAccessFile(file.toFile, "r")) { raf =>
      uploadFile(
        storage,
        repo,
        path,
        (offset, length) => {
          val bytes = new Array[Byte](length)
          raf.seek(offset)
          raf.readFully(bytes)
          bytes
        },
        raf.length()
      )
    }

  private def uploadTree(
      storage: VersionedFileStorageClient,
      repo: String,
      files: Vector[(String, Path)]
  ): Unit = {
    val pool = Executors.newFixedThreadPool(UploadThreads)
    try {
      val tasks = files.map {
        case (path, file) =>
          pool.submit(new Callable[Unit] {
            override def call(): Unit = uploadLocalFile(storage, repo, path, file)
          })
      }
      tasks.foreach(_.get())
    } finally pool.shutdownNow()
  }

  private def writeRound(
      name: String,
      storage: VersionedFileStorageClient,
      data: Path,
      keep: Boolean,
      kept: ObjectNode
  ): Unit = {
    val suffix = if (keep) "" else s"-r$round"
    val envFiles = filesUnder(data.resolve("env-default"))
    val datasetFiles = filesUnder(data.resolve("dataset-images"))

    // The Default environment: upload, commit, then one changed file as a second version.
    val env = s"env-default$suffix"
    storage.initRepo(env)
    timed(name, "environment", "upload a version")(uploadTree(storage, env, envFiles))
    val envV1 = timed(name, "environment", "commit")(storage.createCommit(env, "v1"))
    val bucketBefore = bucketBytes(name, env)
    val changed = Files.readAllBytes(data.resolve("env-default").resolve(ChangedFile)) ++
      s"\n# changed in round $round\n".getBytes(UTF_8)
    timed(name, "environment", "upload one changed file") {
      uploadFile(
        storage,
        env,
        ChangedFile,
        (offset, length) => changed.slice(offset.toInt, offset.toInt + length),
        changed.length.toLong
      )
    }
    val envV2 =
      timed(name, "environment", "commit one changed file")(storage.createCommit(env, "v2"))
    record(name, "environment", "bytes added to the bucket by one changed file", "bytes")(
      (bucketBytes(name, env) - bucketBefore).toDouble
    )
    record(name, "environment", "bucket bytes of the repository", "bytes")(
      bucketBytes(name, env).toDouble
    )

    // One large model file.
    val model = s"model-large$suffix"
    storage.initRepo(model)
    timed(name, "model", "upload a version")(
      uploadLocalFile(storage, model, "model.safetensors", data.resolve("model/model.safetensors"))
    )
    val modelV1 = timed(name, "model", "commit")(storage.createCommit(model, "v1"))

    // A dataset of many images.
    val dataset = s"dataset-images$suffix"
    storage.initRepo(dataset)
    timed(name, "dataset", "upload a version")(uploadTree(storage, dataset, datasetFiles))
    val datasetV1 = timed(name, "dataset", "commit")(storage.createCommit(dataset, "v1"))

    if (keep) {
      val node = kept.putObject(name)
      node.putObject("env").put("repo", env).put("v1", envV1).put("v2", envV2)
      node.putObject("model").put("repo", model).put("v1", modelV1)
      node.putObject("dataset").put("repo", dataset).put("v1", datasetV1)
      // The same environment as one archive, for a unit that copies it instead of mounting it.
      val archive = "env-archive"
      storage.initRepo(archive)
      timed(name, "environment as one archive", "upload a version")(
        uploadLocalFile(
          storage,
          archive,
          "env-default.tar.zst",
          data.resolve("env-default.tar.zst")
        )
      )
      val archiveV1 = timed(name, "environment as one archive", "commit")(
        storage.createCommit(archive, "v1")
      )
      node.putObject("archive").put("repo", archive).put("v1", archiveV1)
    } else {
      List(env, model, dataset).foreach(storage.deleteRepo)
    }
    log(s"round $round, $name: written")
  }

  /** Lets the file service's S3 proxy serve the kept LakeFS repositories to one user. */
  private def registerDatasets(kept: ObjectNode): Unit =
    Using.resource(
      DriverManager.getConnection(
        StorageConfig.jdbcUrl,
        StorageConfig.jdbcUsername,
        StorageConfig.jdbcPassword
      )
    ) { connection =>
      val user = connection.prepareStatement(
        "insert into texera_db.\"user\"(name, email, role) values ('bench', 'bench@example.com', 'ADMIN') " +
          "on conflict (email) do update set name = excluded.name returning uid"
      )
      val uid = Using.resource(user.executeQuery()) { rs => rs.next(); rs.getInt(1) }
      val lakefs = kept.get("lakefs")
      List("env", "model", "dataset", "archive").foreach { kind =>
        val repo = lakefs.get(kind).get("repo").asText()
        val insert = connection.prepareStatement(
          "insert into texera_db.dataset(owner_uid, name, repository_name, is_public, description) " +
            "values (?, ?, ?, false, 'file-layer benchmark') on conflict (owner_uid, name) do nothing"
        )
        insert.setInt(1, uid)
        insert.setString(2, repo)
        insert.setString(3, repo)
        insert.executeUpdate()
      }
      kept.put("uid", uid)
    }

  private def write(data: Path, out: Path, rounds: Int): Unit = {
    phase = "write"
    val kept = json.createObjectNode()
    for (r <- 1 to rounds) {
      round = r
      val order = if (r % 2 == 1) storages else storages.reverse
      order.foreach { case (name, storage) => writeRound(name, storage, data, r == rounds, kept) }
    }
    registerDatasets(kept)
    Files.writeString(
      out.resolve("versions.json"),
      json.writerWithDefaultPrettyPrinter().writeValueAsString(kept)
    )
  }

  // ---------------------------------------------------------------------------------------------
  // Reading
  // ---------------------------------------------------------------------------------------------

  /** Paths that differ between two versions: added, removed or changed. */
  private def diff(name: String, repo: String, from: String, to: String): Int =
    if (name == "lakefs") {
      var count = 0
      var after = ""
      var more = true
      while (more) {
        val request = lakefsRefs.diffRefs(repo, from, to).amount(1000)
        if (after.nonEmpty) request.after(after)
        val page = request.execute()
        count += page.getResults.size()
        more = page.getPagination.getHasMore
        after = page.getPagination.getNextOffset
      }
      count
    } else {
      // Our layer keeps each version as a manifest in the bucket, and has no diff yet. A diff
      // compares two manifests: downloaded the first time, then held in memory, as the layer
      // holds the versions it has read.
      def objectsOf(hash: String): Map[String, String] =
        manifests.getOrElseUpdate(
          (repo, hash), {
            val manifest = Using.resource(
              S3StorageClient.downloadObject(
                StorageConfig.s3VersionedFilesBucket,
                s"$repo/versions/$hash.json"
              )
            )(json.readTree)
            manifest
              .get("files")
              .elements()
              .asScala
              .map(f => f.get("path").asText() -> f.get("objectKey").asText())
              .toMap
          }
        )
      val (a, b) = (objectsOf(from), objectsOf(to))
      (a.keySet ++ b.keySet).count(path => a.get(path) != b.get(path))
    }

  /** The manifests a diff has read, by repository and version. */
  private val manifests = scala.collection.mutable.Map[(String, String), Map[String, String]]()

  private def lakefsObjectUri(repo: String, ref: String, path: String): URI =
    URI.create(
      s"${StorageConfig.lakefsEndpoint}/repositories/$repo/refs/$ref/objects?path=" +
        URLEncoder.encode(path, UTF_8)
    )

  /** The request that reads a file: a presigned link, or through LakeFS's own server. */
  private def requestFor(
      storage: VersionedFileStorageClient,
      through: String,
      repo: String,
      version: String,
      path: String
  ): HttpRequest =
    if (through == "presigned link")
      HttpRequest
        .newBuilder(URI.create(storage.getFilePresignedUrl(repo, version, path)))
        .GET()
        .build()
    else
      HttpRequest
        .newBuilder(lakefsObjectUri(repo, version, path))
        .header("Authorization", lakefsAuth)
        .GET()
        .build()

  /** Opens a file and reads its first byte; returns milliseconds from asking to that byte. */
  private def firstByte(request: => HttpRequest): Double = {
    val start = System.nanoTime()
    val response = http.send(request, HttpResponse.BodyHandlers.ofInputStream())
    Using.resource(response.body()) { in =>
      if (response.statusCode() != 200)
        throw new IllegalStateException(s"status ${response.statusCode()}")
      in.read()
      val millis = (System.nanoTime() - start) / 1e6
      millis
    }
  }

  /** Reads a whole file and returns its bytes. */
  private def readAll(request: HttpRequest): Long = {
    val response = http.send(request, HttpResponse.BodyHandlers.ofInputStream())
    Using.resource(response.body()) { in =>
      if (response.statusCode() != 200)
        throw new IllegalStateException(s"status ${response.statusCode()}")
      drain(in)
    }
  }

  private def drain(in: InputStream): Long = {
    val buffer = new Array[Byte](1 << 20)
    var total = 0L
    var read = in.read(buffer)
    while (read >= 0) {
      total += read
      read = in.read(buffer)
    }
    total
  }

  /** `clients` threads each do `body` once; returns the wall time, total bytes and errors. */
  private def together(clients: Int)(body: Int => Long): (Double, Long, Int) = {
    val pool = Executors.newFixedThreadPool(clients)
    val bytes = new AtomicLong()
    val errors = new AtomicInteger()
    val start = System.nanoTime()
    try {
      val tasks = (0 until clients).map { client =>
        pool.submit(new Callable[Unit] {
          override def call(): Unit =
            try bytes.addAndGet(body(client))
            catch { case _: Exception => errors.incrementAndGet() }
        })
      }
      tasks.foreach(_.get())
    } finally {
      pool.shutdown()
      pool.awaitTermination(1, TimeUnit.MINUTES)
    }
    ((System.nanoTime() - start) / 1e6, bytes.get(), errors.get())
  }

  private def readStorage(
      name: String,
      storage: VersionedFileStorageClient,
      kept: com.fasterxml.jackson.databind.JsonNode
  ): Unit = {
    val env = kept.get(name).get("env")
    val (envRepo, v1, v2) =
      (env.get("repo").asText(), env.get("v1").asText(), env.get("v2").asText())
    val model = kept.get(name).get("model")
    val (modelRepo, modelV1) = (model.get("repo").asText(), model.get("v1").asText())

    // The first read of a version in a process that has not read it yet, then again.
    val files = timed(name, "environment", "list a whole version (first read)")(
      storage.retrieveObjectsOfVersion(envRepo, v1)
    )
    (1 to 5).foreach(_ =>
      timed(name, "environment", "list a whole version (again)")(
        storage.retrieveObjectsOfVersion(envRepo, v1)
      )
    )
    val changes =
      timed(name, "environment", "diff two versions (first read)")(diff(name, envRepo, v1, v2))
    require(changes == 1, s"$name: expected one changed file, found $changes")
    (1 to 5).foreach(_ =>
      timed(name, "environment", "diff two versions (again)")(diff(name, envRepo, v1, v2))
    )

    // Sorted first, so that both storages read the same files whatever order they list them in.
    val small =
      new Random(42).shuffle(files.filter(_.sizeBytes <= SmallFileLimit).sortBy(_.path)).take(200)
    val paths =
      if (name == "lakefs") List("presigned link", "LakeFS server") else List("presigned link")
    for (through <- paths) {
      small.foreach { file =>
        record(name, "environment", s"first byte of a small file, $through", "ms")(
          firstByte(requestFor(storage, through, envRepo, v1, file.path))
        )
      }
      (1 to 10).foreach { _ =>
        record(name, "model", s"first byte of the large file, $through", "ms")(
          firstByte(requestFor(storage, through, modelRepo, modelV1, "model.safetensors"))
        )
      }
      (1 to 3).foreach { _ =>
        val start = System.nanoTime()
        val bytes = readAll(requestFor(storage, through, modelRepo, modelV1, "model.safetensors"))
        record(name, "model", s"read the large file, one client, $through", "MB/s")(
          bytes / 1e6 / ((System.nanoTime() - start) / 1e9)
        )
      }
      for (clients <- List(1, 10, 50)) {
        val (millis, bytes, errors) = together(clients) { _ =>
          readAll(requestFor(storage, through, modelRepo, modelV1, "model.safetensors"))
        }
        record(name, "model", s"$clients clients read the large file, $through", "MB/s")(
          bytes / 1e6 / (millis / 1e3)
        )
        record(name, "model", s"$clients clients read the large file, $through: errors", "count")(
          errors.toDouble
        )
        val perClient = 300
        val (millisSmall, _, errorsSmall) = together(clients) { client =>
          val mine = new Random(client).shuffle(small).take(perClient)
          mine.map(file => readAll(requestFor(storage, through, envRepo, v1, file.path))).sum
        }
        record(name, "environment", s"$clients clients read small files, $through", "files/s")(
          clients * math.min(perClient, small.size) / (millisSmall / 1e3)
        )
        record(
          name,
          "environment",
          s"$clients clients read small files, $through: errors",
          "count"
        )(
          errorsSmall.toDouble
        )
        log(s"$name, $through, $clients clients: done")
      }
    }
  }

  /**
    * One round of reads. Each round runs in a new process, after part1.sh has restarted LakeFS
    * with its range cache emptied, so that a first read is a first read for both storages: our
    * layer keeps the versions it has read in memory for as long as the process lives.
    */
  private def read(out: Path, r: Int): Unit = {
    phase = "read"
    round = r
    val kept = json.readTree(out.resolve("versions.json").toFile)
    val order = if (r % 2 == 1) storages else storages.reverse
    order.foreach { case (name, storage) => readStorage(name, storage, kept) }
  }

  def main(args: Array[String]): Unit = {
    LoggerFactory.getLogger(Logger.ROOT_LOGGER_NAME) match {
      case root: LogbackLogger => root.setLevel(Level.WARN)
      case _                   =>
    }
    SqlServer.initConnection(
      StorageConfig.jdbcUrl,
      StorageConfig.jdbcUsername,
      StorageConfig.jdbcPassword
    )
    storages.foreach(_._2.healthCheck())
    val out = Paths.get(if (args(0) == "write") args(2) else args(1))
    Files.createDirectories(out)
    val failure =
      try {
        args(0) match {
          case "write" => write(Paths.get(args(1)), out, args(3).toInt)
          case "read"  => read(out, args(2).toInt)
        }
        None
      } catch {
        case e: Exception => Some(e)
      }
    // What was measured is kept even when a later step failed.
    val csv =
      out.resolve(if (phase == "read") s"samples-read-r$round.csv" else s"samples-$phase.csv")
    // Quoted, since an operation's name may hold a comma.
    def quoted(field: Any): String = "\"" + field.toString.replace("\"", "\"\"") + "\""
    val lines = "phase,round,storage,workload,operation,unit,value" +: samples.toList.map(s =>
      List(s.phase, s.round, s.storage, s.workload, s.operation, s.unit, s.value)
        .map(quoted)
        .mkString(",")
    )
    Files.write(csv, lines.mkString("\n").getBytes(UTF_8))
    log(s"samples written to $csv")
    failure.foreach { e =>
      e.printStackTrace()
      System.exit(1)
    }
    System.exit(0)
  }
}
