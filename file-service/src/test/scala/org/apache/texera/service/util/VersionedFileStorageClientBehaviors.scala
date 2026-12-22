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

import org.apache.texera.amber.core.storage.util.{
  Diff,
  RepositoryFile,
  VersionedFileStorageClient,
  VersionedFileStorageException
}
import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.service.MockLakeFS
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import software.amazon.awssdk.services.s3.model.S3Exception

import java.io.ByteArrayInputStream
import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files
import java.util.UUID
import java.util.concurrent.Executors
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}

/**
  * What a [[VersionedFileStorageClient]] does, checked against real servers: LakeFS 1.80, RustFS
  * as the object store, and the Texera database.
  *
  * LakeFS is the reference. Every case states what LakeFS does, including the status of each
  * failure, because callers map that status to an HTTP response. An implementation is compatible
  * with LakeFS when it passes every case. A subclass binds the cases to one implementation.
  */
abstract class VersionedFileStorageClientBehaviors
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockLakeFS {

  /** The implementation under test. */
  protected def storage: VersionedFileStorageClient

  /** The bucket where the implementation keeps a repository's files. */
  protected def bucketName: String

  /** What a version hash looks like. Callers store it in 64 characters and read nothing into it. */
  protected def versionHashPattern: String = "[0-9a-f]{64}"

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
  }

  // ---------------------------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------------------------

  private val PartSize = 5 * 1024 * 1024 // the smallest part S3 accepts before the last one

  protected def uniqueRepo(): String = s"vfs-${UUID.randomUUID().toString.take(13)}"

  protected def newRepo(): String = {
    val repo = uniqueRepo()
    storage.initRepo(repo)
    repo
  }

  protected def bytes(text: String): Array[Byte] = text.getBytes(UTF_8)

  /** Stages `content` at `path` through the multipart API, in parts of `partSize` bytes. */
  protected def stage(
      repo: String,
      path: String,
      content: Array[Byte],
      partSize: Int = Int.MaxValue
  ): RepositoryFile = {
    val parts = if (content.length <= partSize) List(content) else content.grouped(partSize).toList
    val upload = storage.initiateMultipartUpload(repo, path, parts.size)
    val etags = parts.zipWithIndex.map {
      case (part, index) =>
        val partNumber = index + 1
        partNumber -> storage.uploadPart(
          upload.uploadId,
          upload.physicalAddress,
          partNumber,
          new ByteArrayInputStream(part),
          part.length.toLong
        )
    }
    storage.completeMultipartUpload(repo, path, upload.uploadId, etags, upload.physicalAddress)
  }

  protected def stage(repo: String, path: String, text: String): RepositoryFile =
    stage(repo, path, bytes(text))

  protected def read(repo: String, ref: String, path: String): String = {
    val file = storage.getFileFromRepo(repo, ref, path)
    try new String(Files.readAllBytes(file.toPath), UTF_8)
    finally Files.deleteIfExists(file.toPath)
  }

  protected def statusOf(call: => Any): Int = intercept[VersionedFileStorageException](call).status

  protected def staged(repo: String): List[(String, String, Option[Long])] =
    storage.retrieveUncommittedObjects(repo).map(d => (d.path, d.diffType, d.sizeBytes))

  // ---------------------------------------------------------------------------------------------
  // Repositories
  // ---------------------------------------------------------------------------------------------

  "initRepo" should "create an empty repository" in {
    val repo = newRepo()
    storage.retrieveUncommittedObjects(repo) shouldBe empty
    storage.retrieveRepositorySize(repo) shouldBe 0L
  }

  it should "refuse a name that is taken with status 409" in {
    val repo = newRepo()
    statusOf(storage.initRepo(repo)) shouldBe 409
  }

  it should "reject a malformed name before creating anything" in {
    intercept[IllegalArgumentException](storage.initRepo("Not_A_Repo"))
  }

  "deleteRepo" should "remove the repository, so later calls on it answer 404" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    storage.deleteRepo(repo)

    statusOf(storage.retrieveUncommittedObjects(repo)) shouldBe 404
    statusOf(storage.deleteRepo(repo)) shouldBe 404
  }

  it should "leave nothing of the repository in the bucket" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    stage(repo, "b.txt", "b")
    storage.deleteRepo(repo)

    S3StorageClient.directoryExists(bucketName, repo) shouldBe false
  }

  it should "leave a repository whose name starts with the same letters untouched" in {
    val repo = newRepo()
    val sibling = repo + "0"
    storage.initRepo(sibling)
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    stage(sibling, "a.txt", "kept")
    val version = storage.createCommit(sibling, "v1")
    stage(sibling, "b.txt", "staged")

    storage.deleteRepo(repo)

    read(sibling, version, "a.txt") shouldBe "kept"
    read(sibling, "main", "b.txt") shouldBe "staged"
  }

  it should "answer 404 to an upload that was in flight" in {
    val repo = newRepo()
    val upload = storage.initiateMultipartUpload(repo, "a.txt", 1)
    val etag = storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes("a")),
      1L
    )
    storage.deleteRepo(repo)

    statusOf(
      storage.completeMultipartUpload(
        repo,
        "a.txt",
        upload.uploadId,
        List(1 -> etag),
        upload.physicalAddress
      )
    ) shouldBe 404
  }

  "a call on a repository that does not exist" should "answer 404" in {
    val repo = uniqueRepo()
    statusOf(storage.retrieveUncommittedObjects(repo)) shouldBe 404
    statusOf(storage.retrieveRepositorySize(repo)) shouldBe 404
    statusOf(storage.initiateMultipartUpload(repo, "a.txt", 1)) shouldBe 404
    statusOf(storage.createCommit(repo, "v1")) shouldBe 404
    statusOf(storage.deleteObject(repo, "a.txt")) shouldBe 404
    statusOf(storage.resetObjectUploadOrDeletion(repo, "a.txt")) shouldBe 404
    statusOf(storage.getStagedObjectMtime(repo, "a.txt")) shouldBe 404
  }

  // ---------------------------------------------------------------------------------------------
  // Multipart upload
  // ---------------------------------------------------------------------------------------------

  "completeMultipartUpload" should "stage the file and return its path and size" in {
    val repo = newRepo()
    stage(repo, "data/a.csv", "1,2,3\n") shouldBe RepositoryFile("data/a.csv", 6L)
    staged(repo) shouldBe List(("data/a.csv", Diff.Added, Some(6L)))
  }

  it should "assemble parts listed out of order" in {
    val repo = newRepo()
    val content = Array.tabulate[Byte](PartSize + 1000)(i => (i % 251).toByte)
    val upload = storage.initiateMultipartUpload(repo, "big.bin", 2)
    val parts = content.grouped(PartSize).toList
    val etags = parts.zipWithIndex.map {
      case (part, index) =>
        (index + 1) -> storage.uploadPart(
          upload.uploadId,
          upload.physicalAddress,
          index + 1,
          new ByteArrayInputStream(part),
          part.length.toLong
        )
    }

    storage.completeMultipartUpload(
      repo,
      "big.bin",
      upload.uploadId,
      etags.reverse,
      upload.physicalAddress
    ) shouldBe RepositoryFile("big.bin", content.length.toLong)

    val version = storage.createCommit(repo, "v1")
    val file = storage.getFileFromRepo(repo, version, "big.bin")
    try Files.readAllBytes(file.toPath) shouldEqual content
    finally Files.deleteIfExists(file.toPath)
  }

  it should "replace a file staged earlier under the same path" in {
    val repo = newRepo()
    stage(repo, "a.txt", "first")
    stage(repo, "a.txt", "second!")

    staged(repo) shouldBe List(("a.txt", Diff.Added, Some(7L)))
    read(repo, storage.createCommit(repo, "v1"), "a.txt") shouldBe "second!"
  }

  it should "stage an empty file" in {
    val repo = newRepo()
    stage(repo, "empty.txt", "") shouldBe RepositoryFile("empty.txt", 0L)
    staged(repo) shouldBe List(("empty.txt", Diff.Added, Some(0L)))

    val version = storage.createCommit(repo, "v1")
    storage.getFileSize(repo, version, "empty.txt") shouldBe 0L
    read(repo, version, "empty.txt") shouldBe ""
  }

  it should "answer 404 for an upload that was aborted" in {
    val repo = newRepo()
    val upload = storage.initiateMultipartUpload(repo, "a.txt", 1)
    val etag = storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes("a")),
      1L
    )
    storage.abortMultipartUpload(repo, "a.txt", upload.uploadId, upload.physicalAddress)

    statusOf(
      storage.completeMultipartUpload(
        repo,
        "a.txt",
        upload.uploadId,
        List(1 -> etag),
        upload.physicalAddress
      )
    ) shouldBe 404
    staged(repo) shouldBe empty
  }

  it should "answer 500 for a part ETag the object store rejects" in {
    val repo = newRepo()
    val upload = storage.initiateMultipartUpload(repo, "a.txt", 1)
    storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes("a")),
      1L
    )

    statusOf(
      storage.completeMultipartUpload(
        repo,
        "a.txt",
        upload.uploadId,
        List(1 -> "BAD"),
        upload.physicalAddress
      )
    ) shouldBe 500
    staged(repo) shouldBe empty
  }

  it should "answer 400 for an address the storage did not issue" in {
    val repo = newRepo()
    val upload = storage.initiateMultipartUpload(repo, "a.txt", 1)
    val etag = storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes("a")),
      1L
    )

    statusOf(
      storage.completeMultipartUpload(repo, "a.txt", upload.uploadId, List(1 -> etag), "BAD")
    ) shouldBe 400
    statusOf(storage.abortMultipartUpload(repo, "a.txt", upload.uploadId, "BAD")) shouldBe 400
    storage.abortMultipartUpload(repo, "a.txt", upload.uploadId, upload.physicalAddress)
  }

  "abortMultipartUpload" should "drop the upload, and answer 404 once it is gone" in {
    val repo = newRepo()
    val upload = storage.initiateMultipartUpload(repo, "a.txt", 1)
    storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes("a")),
      1L
    )

    storage.abortMultipartUpload(repo, "a.txt", upload.uploadId, upload.physicalAddress)
    statusOf(
      storage.abortMultipartUpload(repo, "a.txt", upload.uploadId, upload.physicalAddress)
    ) shouldBe 404
    staged(repo) shouldBe empty
  }

  "uploadPart" should "reject an address the storage did not issue" in {
    intercept[IllegalArgumentException] {
      storage.uploadPart("upload-1", "not-an-address", 1, new ByteArrayInputStream(bytes("a")), 1L)
    }
  }

  it should "fail with the object store's own error when the upload is gone" in {
    val repo = newRepo()
    val upload = storage.initiateMultipartUpload(repo, "a.txt", 1)
    storage.abortMultipartUpload(repo, "a.txt", upload.uploadId, upload.physicalAddress)

    intercept[S3Exception] {
      storage.uploadPart(
        upload.uploadId,
        upload.physicalAddress,
        1,
        new ByteArrayInputStream(bytes("a")),
        1L
      )
    }.statusCode() shouldBe 404
  }

  // ---------------------------------------------------------------------------------------------
  // Staging area
  // ---------------------------------------------------------------------------------------------

  "retrieveUncommittedObjects" should "list staged changes in path order" in {
    val repo = newRepo()
    stage(repo, "b/2.txt", "22")
    stage(repo, "a.txt", "1")
    stage(repo, "b/1.txt", "1")

    storage.retrieveUncommittedObjects(repo).map(_.path) shouldBe List(
      "a.txt",
      "b/1.txt",
      "b/2.txt"
    )
    storage.retrieveUncommittedObjects(repo).map(_.pathType).distinct shouldBe List("object")
  }

  "a file uploaded again after a commit" should "be staged as changed" in {
    val repo = newRepo()
    stage(repo, "a.txt", "first")
    storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "second!")

    staged(repo) shouldBe List(("a.txt", Diff.Changed, Some(7L)))
  }

  it should "be no change when the bytes are the same" in {
    val repo = newRepo()
    stage(repo, "a.txt", "same")
    storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "same")

    staged(repo) shouldBe empty
    statusOf(storage.createCommit(repo, "nothing new")) shouldBe 400
  }

  it should "keep its first upload time when the same bytes are committed again" in {
    val repo = newRepo()
    stage(repo, "a.txt", "same")
    storage.createCommit(repo, "v1")
    val firstUpload = storage.getStagedObjectMtime(repo, "a.txt")
    Thread.sleep(2100) // upload times are in whole seconds
    stage(repo, "a.txt", "same")
    storage.getStagedObjectMtime(repo, "a.txt") should be > firstUpload
    stage(repo, "b.txt", "b")
    val v2 = storage.createCommit(repo, "v2")

    staged(repo) shouldBe empty
    read(repo, v2, "a.txt") shouldBe "same"
    storage.getStagedObjectMtime(repo, "a.txt") shouldBe firstUpload
  }

  it should "be no change when it brings back the bytes a staged removal took away" in {
    val repo = newRepo()
    stage(repo, "a.txt", "same")
    storage.createCommit(repo, "v1")
    storage.deleteObject(repo, "a.txt")
    stage(repo, "a.txt", "same")

    staged(repo) shouldBe empty
  }

  "deleteObject" should "stage the removal of a committed file" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    stage(repo, "b.txt", "bb")
    val v1 = storage.createCommit(repo, "v1")

    storage.deleteObject(repo, "a.txt")
    staged(repo) shouldBe List(("a.txt", Diff.Removed, Some(0L)))

    val v2 = storage.createCommit(repo, "v2")
    storage.retrieveObjectsOfVersion(repo, v2) shouldBe List(RepositoryFile("b.txt", 2L))
    read(repo, v1, "a.txt") shouldBe "a"
  }

  it should "drop a file that was only staged" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.deleteObject(repo, "a.txt")
    staged(repo) shouldBe empty
  }

  it should "stage the removal of a committed file that was changed since" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "changed")

    storage.deleteObject(repo, "a.txt")
    staged(repo) shouldBe List(("a.txt", Diff.Removed, Some(0L)))
  }

  it should "do nothing for a path that does not exist" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    storage.deleteObject(repo, "missing.txt")
    staged(repo) shouldBe empty
  }

  it should "do nothing for a file already staged for removal" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    storage.deleteObject(repo, "a.txt")
    storage.deleteObject(repo, "a.txt")
    staged(repo) shouldBe List(("a.txt", Diff.Removed, Some(0L)))
  }

  "resetObjectUploadOrDeletion" should "discard a staged upload" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.resetObjectUploadOrDeletion(repo, "a.txt")
    staged(repo) shouldBe empty
    statusOf(storage.getStagedObjectMtime(repo, "a.txt")) shouldBe 404
  }

  it should "restore a file staged for removal" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    storage.deleteObject(repo, "a.txt")

    storage.resetObjectUploadOrDeletion(repo, "a.txt")
    staged(repo) shouldBe empty
    read(repo, "main", "a.txt") shouldBe "a"
  }

  it should "restore a changed file to its committed bytes" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "changed")

    storage.resetObjectUploadOrDeletion(repo, "a.txt")
    staged(repo) shouldBe empty
    read(repo, "main", "a.txt") shouldBe "a"
  }

  it should "do nothing for a path without a staged change" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")

    storage.resetObjectUploadOrDeletion(repo, "a.txt")
    storage.resetObjectUploadOrDeletion(repo, "missing.txt")
    staged(repo) shouldBe empty
  }

  "getStagedObjectMtime" should "return when a staged file was uploaded, in epoch seconds" in {
    val repo = newRepo()
    val before = System.currentTimeMillis() / 1000 - 5
    stage(repo, "a.txt", "a")
    val after = System.currentTimeMillis() / 1000 + 5

    storage.getStagedObjectMtime(repo, "a.txt") should (be >= before and be <= after)
  }

  it should "return the upload time of a committed file that has no staged change" in {
    val repo = newRepo()
    val before = System.currentTimeMillis() / 1000 - 5
    stage(repo, "a.txt", "a")
    val after = System.currentTimeMillis() / 1000 + 5
    storage.createCommit(repo, "v1")

    storage.getStagedObjectMtime(repo, "a.txt") should (be >= before and be <= after)
  }

  it should "answer 404 for a file staged for removal or a path that does not exist" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    storage.deleteObject(repo, "a.txt")

    statusOf(storage.getStagedObjectMtime(repo, "a.txt")) shouldBe 404
    statusOf(storage.getStagedObjectMtime(repo, "missing.txt")) shouldBe 404
  }

  // ---------------------------------------------------------------------------------------------
  // Versions
  // ---------------------------------------------------------------------------------------------

  "createCommit" should "turn the staged changes into a version and empty the staging area" in {
    val repo = newRepo()
    stage(repo, "b.txt", "bb")
    stage(repo, "a.txt", "a")

    val version = storage.createCommit(repo, "v1")
    version should fullyMatch regex versionHashPattern
    staged(repo) shouldBe empty
    storage.retrieveObjectsOfVersion(repo, version) shouldBe
      List(RepositoryFile("a.txt", 1L), RepositoryFile("b.txt", 2L))
    storage.getFileSize(repo, version, "b.txt") shouldBe 2L
    read(repo, version, "b.txt") shouldBe "bb"
    storage.retrieveRepositorySize(repo) shouldBe 3L
  }

  it should "answer 400 when nothing is staged" in {
    val repo = newRepo()
    statusOf(storage.createCommit(repo, "empty")) shouldBe 400

    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    statusOf(storage.createCommit(repo, "nothing new")) shouldBe 400
  }

  it should "give each version its own hash, even when the files are the same again" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    val v1 = storage.createCommit(repo, "v1")
    storage.deleteObject(repo, "a.txt")
    val v2 = storage.createCommit(repo, "v2")
    stage(repo, "a.txt", "a")
    val v3 = storage.createCommit(repo, "v3")

    List(v1, v2, v3).distinct should have size 3
    storage.retrieveObjectsOfVersion(repo, v2) shouldBe empty
  }

  "a version" should "keep its files after later commits change them" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    stage(repo, "b.txt", "bb")
    val v1 = storage.createCommit(repo, "v1")

    stage(repo, "a.txt", "aaaa")
    storage.deleteObject(repo, "b.txt")
    stage(repo, "c.txt", "ccc")
    val v2 = storage.createCommit(repo, "v2")

    storage.retrieveObjectsOfVersion(repo, v1) shouldBe
      List(RepositoryFile("a.txt", 1L), RepositoryFile("b.txt", 2L))
    storage.retrieveObjectsOfVersion(repo, v2) shouldBe
      List(RepositoryFile("a.txt", 4L), RepositoryFile("c.txt", 3L))
    read(repo, v1, "a.txt") shouldBe "a"
    read(repo, v2, "a.txt") shouldBe "aaaa"
    storage.retrieveRepositorySize(repo) shouldBe 7L
  }

  "retrieveRepositorySize" should "count the newest version only, not staged changes" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    stage(repo, "b.txt", "bb")
    storage.deleteObject(repo, "a.txt")

    storage.retrieveRepositorySize(repo) shouldBe 1L
  }

  "a read" should "answer 404 for a version or a file that does not exist" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    val version = storage.createCommit(repo, "v1")
    val unknownVersion = "0" * 64

    statusOf(storage.retrieveObjectsOfVersion(repo, unknownVersion)) shouldBe 404
    statusOf(storage.getFileSize(repo, version, "missing.txt")) shouldBe 404
    statusOf(storage.getFileFromRepo(repo, version, "missing.txt")) shouldBe 404
    statusOf(storage.getFilePresignedUrl(repo, version, "missing.txt")) shouldBe 404
    statusOf(storage.getFileSize(repo, unknownVersion, "a.txt")) shouldBe 404
  }

  "getFilePresignedUrl" should "serve the file's bytes to a client that holds no credentials" in {
    val repo = newRepo()
    stage(repo, "data/x.csv", "x,y\n1,2\n")
    val version = storage.createCommit(repo, "v1")

    val url = storage.getFilePresignedUrl(repo, version, "data/x.csv")
    val response = HttpClient
      .newHttpClient()
      .send(
        HttpRequest.newBuilder(URI.create(url)).GET().build(),
        HttpResponse.BodyHandlers.ofString()
      )
    response.statusCode() shouldBe 200
    response.body() shouldBe "x,y\n1,2\n"
  }

  it should "name the file in an attachment Content-Disposition, as the browser saves it" in {
    val repo = newRepo()
    val paths = List("data/x.csv", "file one.csv", "données/été.txt", "say \"hi\".txt")
    paths.foreach(path => stage(repo, path, "x"))
    val version = storage.createCommit(repo, "v1")

    val dispositions = paths.map { path =>
      val url = storage.getFilePresignedUrl(repo, version, path)
      HttpClient
        .newHttpClient()
        .send(
          HttpRequest.newBuilder(URI.create(url)).GET().build(),
          HttpResponse.BodyHandlers.discarding()
        )
        .headers()
        .firstValue("Content-Disposition")
        .orElse("")
    }
    dispositions shouldBe List(
      "attachment; filename=x.csv",
      "attachment; filename=\"file one.csv\"",
      "attachment; filename*=utf-8''%C3%A9t%C3%A9.txt",
      "attachment; filename=\"say \\\"hi\\\".txt\""
    )
  }

  "the ref main" should "read the newest version with the staged changes applied" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    stage(repo, "b.txt", "bb")
    storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "changed")
    storage.deleteObject(repo, "b.txt")
    stage(repo, "c.txt", "ccc")

    storage.retrieveObjectsOfVersion(repo, "main") shouldBe
      List(RepositoryFile("a.txt", 7L), RepositoryFile("c.txt", 3L))
    read(repo, "main", "a.txt") shouldBe "changed"
    read(repo, "main", "c.txt") shouldBe "ccc"
    statusOf(storage.getFileSize(repo, "main", "b.txt")) shouldBe 404
  }

  private val UnusualPaths =
    List("dir/sub/file one.csv", "données/été.txt", "x+y=z&q.txt", "x~/100%~25.txt")

  "a path" should "keep nested folders, spaces and non-ASCII letters" in {
    val repo = newRepo()
    UnusualPaths.foreach(path => stage(repo, path, path))
    UnusualPaths.foreach(path => read(repo, "main", path) shouldBe path)
    val version = storage.createCommit(repo, "v1")

    storage.retrieveObjectsOfVersion(repo, version).map(_.path) shouldBe UnusualPaths.sorted
    UnusualPaths.foreach(path => read(repo, version, path) shouldBe path)
  }

  it should "mean the same file in every call on the staging area" in {
    val repo = newRepo()
    UnusualPaths.foreach(path => stage(repo, path, path))
    UnusualPaths.foreach(storage.resetObjectUploadOrDeletion(repo, _))
    staged(repo) shouldBe empty

    UnusualPaths.foreach(path => stage(repo, path, path))
    storage.createCommit(repo, "v1")
    UnusualPaths.foreach(storage.deleteObject(repo, _))
    staged(repo) shouldBe UnusualPaths.map((_, Diff.Removed, Some(0L)))
    UnusualPaths.foreach { path =>
      statusOf(storage.getStagedObjectMtime(repo, path)) shouldBe 404
      storage.resetObjectUploadOrDeletion(repo, path)
      storage.getFileSize(repo, "main", path) shouldBe bytes(path).length.toLong
      storage.getStagedObjectMtime(repo, path) should be > 0L
    }
  }

  it should "name a file even where other files have it as their folder" in {
    val repo = newRepo()
    stage(repo, "x", "the file")
    stage(repo, "x/y", "in the folder")
    storage.retrieveUncommittedObjects(repo).map(_.path) shouldBe List("x", "x/y")
    val version = storage.createCommit(repo, "v1")

    storage.retrieveObjectsOfVersion(repo, version).map(_.path) shouldBe List("x", "x/y")
    read(repo, version, "x") shouldBe "the file"
  }

  it should "be free to use the names that version control tools keep for themselves" in {
    val repo = newRepo()
    val paths = List(".dvc/config", ".git/config", ".gitignore", ".oxen/config", "a.dvc", "s3:b")
    paths.foreach(path => stage(repo, path, path))
    val version = storage.createCommit(repo, "v1")

    storage.retrieveObjectsOfVersion(repo, version).map(_.path) shouldBe paths
    paths.foreach(path => read(repo, version, path) shouldBe path)
  }

  "uploads to one repository at the same time" should "all be staged" in {
    val repo = newRepo()
    val pool = Executors.newFixedThreadPool(8)
    implicit val ec: ExecutionContext = ExecutionContext.fromExecutor(pool)
    try {
      val uploads = (1 to 16).map(i => Future(stage(repo, f"f$i%02d.txt", "x" * i)))
      Await.result(Future.sequence(uploads), 2.minutes)
    } finally pool.shutdown()

    staged(repo).map(_._1) shouldBe (1 to 16).map(i => f"f$i%02d.txt").toList
    storage.retrieveObjectsOfVersion(repo, storage.createCommit(repo, "v1")) should have size 16
  }

  "a commit during uploads" should "leave each upload in that version or still staged" in {
    val repo = newRepo()
    stage(repo, "seed.txt", "seed")
    val names = (1 to 24).map(i => f"f$i%02d.txt")
    val pool = Executors.newFixedThreadPool(8)
    implicit val ec: ExecutionContext = ExecutionContext.fromExecutor(pool)
    val version =
      try {
        val uploads = names.map(name => Future(stage(repo, name, name)))
        val commit = Future(storage.createCommit(repo, "v1"))
        Await.result(Future.sequence(uploads), 2.minutes)
        Await.result(commit, 2.minutes)
      } finally pool.shutdown()

    val committed = storage.retrieveObjectsOfVersion(repo, version).map(_.path).toSet
    val stillStaged = storage.retrieveUncommittedObjects(repo).map(_.path).toSet
    committed should contain("seed.txt")
    committed.intersect(stillStaged) shouldBe empty
    (committed ++ stillStaged) shouldBe (names.toSet + "seed.txt")
    names.foreach(name => read(repo, "main", name) shouldBe name)
  }
}
