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

package org.apache.texera.amber.core.storage.util

import com.dynatrace.hash4j.hashing.Hashing
import com.fasterxml.jackson.databind.node.TextNode
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import com.fasterxml.jackson.module.scala.DefaultScalaModule
import org.apache.texera.amber.core.storage.util.VersionedFileStorageClient.PathOrder
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.common.util.RetryUtil
import org.apache.texera.service.util.S3StorageClient

import java.io.{File, IOException, InputStream}
import java.net.http.HttpRequest.BodyPublishers
import java.net.http.HttpResponse.{BodyHandler, BodyHandlers}
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.net.{URI, URLEncoder}
import java.nio.charset.StandardCharsets.UTF_8
import java.security.MessageDigest
import java.time.{Duration, Instant}
import java.util.UUID
import java.util.concurrent.CompletionException
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * Versioned file storage on an Oxen server (https://github.com/Oxen-AI/Oxen).
  *
  * A repository is an Oxen repository in the namespace `texera`: the commits of its `main` branch
  * are the versions, a commit id is a version hash, and one Oxen workspace on that branch is the
  * staging area. The server keeps the bytes of the files in the S3 bucket
  * `storage.oxen.bucket-name`, and the history and the staging area on its own disk.
  *
  * Oxen leaves five things to this client:
  *
  *   - It does not take the parts of an upload as they come: it wants a small file whole, and the
  *     size and hash of a larger one before its first part. The bucket therefore assembles the
  *     parts under `<repository>/uploads/`, and the object is read back, handed to Oxen and deleted.
  *   - It does not tell when a staged file was uploaded. `<repository>/uploaded-at/` holds that
  *     time for each path.
  *   - It issues no presigned URL. The one signed here is for the object where Oxen keeps the
  *     file's bytes, which is Oxen's internal layout and not part of its API.
  *   - It drops a staged file `x`, and does not say so, when a file `x/y` is staged.
  *   - It cannot find a staged file whose name has a `%`. Both are why files have other names in
  *     Oxen than in Texera; see [[oxenPath]].
  */
object OxenStorageClient extends S3BucketStorage {

  private val Namespace = "texera"

  /** The branch that holds the versions, and the version hash that names the staged view. */
  private val Branch = "main"

  /** The workspace that is a repository's staging area. */
  private val StagingWorkspace = "staging"

  // Oxen records an author with each commit; the storage interface has none to give.
  private val CommitAuthor = "Texera"
  private val CommitEmail = "texera@localhost"

  /** Oxen prints a 128-bit hash in hexadecimal without leading zeros. */
  private val VersionHashPattern = "^[0-9a-f]{1,32}$".r

  /** Entries asked for at once. Oxen reads all of a listing for every page of it. */
  private val PageSize = 100000

  /** The largest file Oxen takes in a form. */
  private val MaxFormFileBytes = 10 * 1024 * 1024

  /** Parts of one file on their way to Oxen at the same time; each is held in memory. */
  private val PartsInFlight = 4

  private val ConnectTimeout = Duration.ofSeconds(10)
  private val RequestTimeout = Duration.ofMinutes(5)

  private val HealthCheckMaxAttempts = 5
  private val HealthCheckInitialDelayMillis = 200L

  private val mapper: ObjectMapper = new ObjectMapper().registerModule(DefaultScalaModule)

  private lazy val http: HttpClient = HttpClient
    .newBuilder()
    .version(HttpClient.Version.HTTP_1_1)
    .connectTimeout(ConnectTimeout)
    .build()

  /** A file as Oxen stores it: under the hash of its bytes. */
  private case class StoredFile(sizeBytes: Long, hash: String)

  override protected def bucket: String = StorageConfig.oxenBucketName

  override protected def uploadPrefix(repoName: String): String = s"$repoName/uploads/"

  // ---------------------------------------------------------------------------------------------
  // Requests to Oxen
  // ---------------------------------------------------------------------------------------------

  private def repository(repoName: String): String = s"/api/repos/$Namespace/${encode(repoName)}"

  private def workspace(repoName: String): String =
    s"${repository(repoName)}/workspaces/$StagingWorkspace"

  /** Percent-encodes a path for a URL, but its slashes and pluses, which Oxen does not decode. */
  private def encode(path: String): String =
    URLEncoder.encode(path, UTF_8).replace("+", "%20").replace("%2F", "/").replace("%2B", "+")

  /**
    * A file's path in Oxen. The name of each folder ends in `~` there, so that no file has the
    * name of a folder: `a/b.csv` is `a~/b.csv`. A `%` is written `~1`, and a `~` itself `~0`.
    */
  private def oxenPath(filePath: String): String =
    filePath.replace("~", "~0").replace("%", "~1").replace("/", "~/")

  private def filePath(oxenPath: String): String =
    oxenPath.replace("~/", "/").replace("~1", "%").replace("~0", "~")

  private def requestTo(path: String): HttpRequest.Builder =
    HttpRequest.newBuilder(URI.create(StorageConfig.oxenEndpoint + path)).timeout(RequestTimeout)

  private def noAnswer(cause: Throwable): VersionedFileStorageException =
    new VersionedFileStorageException(0, s"Oxen gave no answer: ${cause.getMessage}", cause)

  private def send[T](request: HttpRequest, body: BodyHandler[T]): HttpResponse[T] =
    try http.send(request, body)
    catch { case e: IOException => throw noAnswer(e) }

  private def parse(body: Array[Byte]): JsonNode =
    try mapper.readTree(body)
    catch { case _: IOException => new TextNode(new String(body, UTF_8)) }

  /** Oxen's answer, or its failure as the storage's own exception with Oxen's status. */
  private def checked(what: String, status: Int, answer: JsonNode): JsonNode =
    if (status < 400) answer
    else throw new VersionedFileStorageException(status, s"Oxen answered $status to $what: $answer")

  private def request(method: String, path: String, body: Any = None): (Int, JsonNode) = {
    val request = body match {
      case None => requestTo(path).method(method, BodyPublishers.noBody())
      case json =>
        requestTo(path)
          .header("Content-Type", "application/json")
          .method(method, BodyPublishers.ofByteArray(mapper.writeValueAsBytes(json)))
    }
    val response = send(request.build(), BodyHandlers.ofByteArray())
    (response.statusCode(), parse(response.body()))
  }

  private def call(method: String, path: String, body: Any = None): JsonNode = {
    val (status, answer) = request(method, path, body)
    checked(s"$method $path", status, answer)
  }

  // ---------------------------------------------------------------------------------------------
  // Files
  // ---------------------------------------------------------------------------------------------

  /** Where Oxen serves a file of a version, or of the staged view when `versionHash` is `main`. */
  private def fileAddress(repoName: String, versionHash: String, filePath: String): String =
    if (versionHash == Branch) s"${workspace(repoName)}/files/${encode(oxenPath(filePath))}"
    else
      s"${repository(repoName)}/file/${commitId(repoName, versionHash)}/" +
        encode(oxenPath(filePath))

  /** `versionHash`, unless it cannot be a commit id: Oxen would read it as a branch or workspace. */
  private def commitId(repoName: String, versionHash: String): String =
    if (VersionHashPattern.matches(versionHash)) versionHash
    else throw notFound(s"Version '$versionHash' of repository '$repoName'")

  private def fileOf(repoName: String, versionHash: String, filePath: String): StoredFile = {
    val address = fileAddress(repoName, versionHash, filePath)
    val response = send(
      requestTo(address).method("HEAD", BodyPublishers.noBody()).build(),
      BodyHandlers.discarding()
    )
    checked(s"HEAD $address", response.statusCode(), TextNode.valueOf(""))
    val headers = response.headers()
    StoredFile(
      headers.firstValueAsLong("Content-Length").orElse(0L),
      stripQuotes(headers.firstValue("ETag").orElse(""))
    )
  }

  /** Every file of a commit or branch. */
  private def filesOf(repoName: String, revision: String): List[RepositoryFile] = {
    def files(entries: JsonNode, folder: String): Iterator[RepositoryFile] =
      entries.elements().asScala.flatMap { entry =>
        val path = folder + entry.path("filename").asText()
        if (entry.path("is_dir").asBoolean()) files(entry.path("children"), s"$path/")
        else Iterator.single(RepositoryFile(filePath(path), entry.path("size").asLong()))
      }
    pages(s"${repository(repoName)}/dir/$revision/?depth=-1&")(List(_)) { page =>
      files(page.path("entries"), "").toList
    }
  }

  /**
    * Collects a listing page by page.
    *
    * @param parts the paginated parts of one answer, which share the page number
    */
  private def pages[T](
      address: String
  )(parts: JsonNode => List[JsonNode])(read: JsonNode => List[T]): List[T] =
    Iterator
      .unfold(Option(1)) {
        _.map { number =>
          val answer = call("GET", s"${address}page=$number&page_size=$PageSize")
          val more = parts(answer).exists(_.path("total_pages").asInt() > number)
          (read(answer), if (more) Some(number + 1) else None)
        }
      }
      .flatten
      .toList

  /** Lowercase hexadecimal XXH3-128 of a stream, the hash Oxen keeps a file under. */
  private def hashOf(in: InputStream): String = {
    val hash = Hashing.xxh3_128().hashStream()
    val buffer = new Array[Byte](1024 * 1024)
    Iterator
      .continually(in.read(buffer))
      .takeWhile(_ >= 0)
      .foreach(length => hash.putBytes(buffer, 0, length))
    f"${hash.get().getMostSignificantBits}%016x${hash.get().getLeastSignificantBits}%016x"
  }

  private def read[T](objectKey: String)(use: InputStream => T): T =
    Using.resource(s3(S3StorageClient.downloadObject(bucket, objectKey)))(use)

  // ---------------------------------------------------------------------------------------------
  // Uploads
  // ---------------------------------------------------------------------------------------------

  override protected def stageObject(
      repoName: String,
      filePath: String,
      uploaded: UploadedObject
  ): Unit = {
    if (uploaded.sizeBytes <= MaxFormFileBytes)
      sendInForm(repoName, filePath, read(uploaded.key)(_.readAllBytes()))
    else sendInParts(repoName, filePath, uploaded)
    // Written last, so that no commit in between makes the upload look older than that commit.
    s3(
      S3StorageClient.putObject(
        bucket,
        uploadTimeKey(repoName, filePath),
        System.currentTimeMillis().toString.getBytes(UTF_8)
      )
    )
    deleteUnreferenced(List(uploaded.key))
  }

  /** Sends a file in one request, which Oxen allows up to 10 MiB. It works out the hash itself. */
  private def sendInForm(repoName: String, filePath: String, content: Array[Byte]): Unit = {
    val boundary = UUID.randomUUID().toString
    val name = oxenPath(filePath).replace("\\", "\\\\").replace("\"", "\\\"")
    val form = BodyPublishers.concat(
      BodyPublishers.ofString(
        s"--$boundary\r\n" +
          s"""Content-Disposition: form-data; name="file"; filename="$name"\r\n\r\n"""
      ),
      BodyPublishers.ofByteArray(content),
      BodyPublishers.ofString(s"\r\n--$boundary--\r\n")
    )
    val address = s"${workspace(repoName)}/files/"
    val response = send(
      requestTo(address)
        .header("Content-Type", s"multipart/form-data; boundary=$boundary")
        .POST(form)
        .build(),
      BodyHandlers.ofByteArray()
    )
    checked(s"POST $address", response.statusCode(), parse(response.body()))
  }

  /**
    * Sends a file in the parts Oxen asks for once it knows the file's hash. It stages the file when
    * the last part arrives, or at once if the repository has these bytes already.
    */
  private def sendInParts(repoName: String, filePath: String, uploaded: UploadedObject): Unit = {
    val upload = call(
      "POST",
      s"${repository(repoName)}/versions/uploads",
      Map(
        "hash" -> read(uploaded.key)(hashOf),
        "size" -> uploaded.sizeBytes,
        "destination" -> Map("workspace_id" -> StagingWorkspace, "path" -> oxenPath(filePath))
      )
    )
    if (upload.path("file").asText() == "awaiting_parts") {
      val parts =
        s"${repository(repoName)}/versions/uploads/${upload.path("upload_id").asText()}/parts"
      val partBytes = upload.path("part_size").asInt()
      read(uploaded.key) { in =>
        (1 to upload.path("num_parts").asInt()).grouped(PartsInFlight).foreach { numbers =>
          numbers
            .map { number =>
              val part = requestTo(s"$parts/$number")
                .PUT(BodyPublishers.ofByteArray(in.readNBytes(partBytes)))
                .build()
              number -> http.sendAsync(part, BodyHandlers.ofByteArray())
            }
            .foreach {
              case (number, answer) =>
                val response =
                  try answer.join()
                  catch { case e: CompletionException => throw noAnswer(e.getCause) }
                checked(s"PUT $parts/$number", response.statusCode(), parse(response.body()))
            }
        }
      }
    }
  }

  /** Holds when the file at `filePath` was last uploaded, in milliseconds since the epoch. */
  private def uploadTimeKey(repoName: String, filePath: String): String = {
    val digest = MessageDigest.getInstance("SHA-256").digest(filePath.getBytes(UTF_8))
    s"$repoName/uploaded-at/${digest.map("%02x".format(_)).mkString}"
  }

  // ---------------------------------------------------------------------------------------------
  // VersionedFileStorageClient
  // ---------------------------------------------------------------------------------------------

  override def healthCheck(): Unit =
    RetryUtil.withBackoff(
      description = "connect to the Oxen server",
      maxAttempts = HealthCheckMaxAttempts,
      initialDelayMillis = HealthCheckInitialDelayMillis,
      onRetry = attempt => logger.warn(attempt.message)
    )(call("GET", "/api/health"))

  override protected def requireRepository(repoName: String): Unit =
    call("GET", repository(repoName))

  /** Creates the repository and its staging area, which gives `main` a first, empty commit. */
  override def initRepo(repoName: String): Unit = {
    VersionedFileStorageClient.requireValidRepositoryName(repoName)
    call("POST", "/api/repos", Map("namespace" -> Namespace, "name" -> repoName))
    withRepoRollback(repoName) {
      call(
        "PUT",
        s"${repository(repoName)}/workspaces",
        // Oxen keeps a workspace that has a name when it is committed, and drops one that has none.
        Map("branch_name" -> Branch, "workspace_id" -> StagingWorkspace, "name" -> StagingWorkspace)
      )
    }
  }

  override def deleteRepo(repoName: String): Unit = {
    call("DELETE", repository(repoName))
    deleteObjectsOf(repoName)
  }

  override def retrieveRepositorySize(repoName: String): Long =
    call("GET", s"${repository(repoName)}/stats").path("repository").path("data_size").asLong()

  override def retrieveUncommittedObjects(repoName: String): List[Diff] = {
    val diffTypes = List(
      "added_files" -> Diff.Added,
      "modified_files" -> Diff.Changed,
      "removed_files" -> Diff.Removed
    )
    pages(s"${workspace(repoName)}/changes?")(answer =>
      diffTypes.map { case (field, _) => answer.path("staged").path(field) }
    ) { answer =>
      for {
        (field, diffType) <- diffTypes
        entry <- answer.path("staged").path(field).path("entries").elements().asScala
        sizeBytes = if (diffType == Diff.Removed) 0L else entry.path("size").asLong()
        path = filePath(entry.path("filename").asText())
      } yield Diff(path, "object", diffType, Some(sizeBytes))
    }.sortBy(_.path)(PathOrder)
  }

  override def deleteObject(repoName: String, filePath: String): Unit =
    call("DELETE", s"${workspace(repoName)}/files", List(oxenPath(filePath)))

  override def resetObjectUploadOrDeletion(repoName: String, filePath: String): Unit = {
    val address = s"${workspace(repoName)}/changes/${encode(oxenPath(filePath))}"
    val (status, answer) = request("DELETE", address)
    if (status == 404) requireRepository(repoName) // which leaves: nothing is staged there
    else checked(s"DELETE $address", status, answer)
  }

  override def getStagedObjectMtime(repoName: String, filePath: String): Long = {
    fileOf(repoName, Branch, filePath)
    val uploadedAt = read(uploadTimeKey(repoName, filePath)) { in =>
      Instant.ofEpochMilli(new String(in.readAllBytes(), UTF_8).toLong)
    }
    val address = s"${repository(repoName)}/meta/$Branch/${encode(oxenPath(filePath))}"
    val (status, answer) = request("GET", address)
    val time =
      if (status == 404) uploadedAt // the newest version does not have the file
      else {
        val entry = checked(s"GET $address", status, answer).path("entry")
        def timeOf(commit: JsonNode): Instant = Instant.parse(commit.path("timestamp").asText())
        val newestVersion = timeOf(entry.path("resource").path("commit"))
        // Since the newest version was made, the file was uploaded again or it was not.
        if (uploadedAt.isAfter(newestVersion)) uploadedAt else timeOf(entry.path("latest_commit"))
      }
    time.getEpochSecond
  }

  override def createCommit(repoName: String, commitMessage: String): String = {
    val address = s"${workspace(repoName)}/merge/$Branch"
    val (status, answer) = request(
      "POST",
      address,
      Map("author" -> CommitAuthor, "email" -> CommitEmail, "message" -> commitMessage)
    )
    if (status == 422 && answer.path("status_message").asText() == "NoChanges")
      throw new VersionedFileStorageException(400, s"No changes to commit in '$repoName'")
    checked(s"POST $address", status, answer).path("commit").path("id").asText()
  }

  override def retrieveObjectsOfVersion(
      repoName: String,
      versionHash: String
  ): List[RepositoryFile] = {
    val files =
      if (versionHash == Branch) stagedFiles(repoName)
      else filesOf(repoName, commitId(repoName, versionHash))
    files.sortBy(_.path)(PathOrder)
  }

  /**
    * Every file of the newest version with the staged changes applied. The changes are read first:
    * if they are committed in between, applying them to the new version changes nothing.
    */
  private def stagedFiles(repoName: String): List[RepositoryFile] = {
    val changes = retrieveUncommittedObjects(repoName)
    val committed =
      try filesOf(repoName, Branch)
      catch {
        // Oxen has no root folder to list before the first version.
        case e: VersionedFileStorageException if e.status == 404 => List.empty
      }
    val changed = changes.map(_.path).toSet
    committed.filterNot(file => changed(file.path)) ++ changes.collect {
      case Diff(path, _, diffType, Some(sizeBytes)) if diffType != Diff.Removed =>
        RepositoryFile(path, sizeBytes)
    }
  }

  override def getFileSize(repoName: String, versionHash: String, filePath: String): Long =
    fileOf(repoName, versionHash, filePath).sizeBytes

  override def getFileFromRepo(repoName: String, versionHash: String, filePath: String): File = {
    val address = fileAddress(repoName, versionHash, filePath)
    toTempFile {
      val response = send(requestTo(address).build(), BodyHandlers.ofInputStream())
      if (response.statusCode() >= 400) {
        val answer = Using.resource(response.body())(in => parse(in.readAllBytes()))
        checked(s"GET $address", response.statusCode(), answer)
      }
      response.body()
    }
  }

  override def getFilePresignedUrl(
      repoName: String,
      versionHash: String,
      filePath: String
  ): String = {
    val file = fileOf(repoName, versionHash, filePath)
    val uuid = call("GET", repository(repoName)).path("repository").path("repo_uuid").asText()
    presign(s"repo/$uuid/${file.hash}/data", filePath)
  }
}
