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
  RepositoryFile,
  S3VersionedFileStorageClient,
  VersionedFileStorageClient
}
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.dao.MockTexeraDB.MaxPoolSize
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.tables.VersionedFileRepository.VERSIONED_FILE_REPOSITORY
import software.amazon.awssdk.auth.credentials.{AwsBasicCredentials, StaticCredentialsProvider}
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.model.{ListMultipartUploadsRequest, ListObjectsV2Request}
import software.amazon.awssdk.services.s3.{S3Client, S3Configuration}

import java.io.ByteArrayInputStream
import java.util.concurrent.{CountDownLatch, Executors, TimeUnit}
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.jdk.CollectionConverters._

/**
  * [[VersionedFileStorageClientBehaviors]] on [[S3VersionedFileStorageClient]], followed by what
  * this storage alone promises: which objects it keeps in its bucket, and that a version is read
  * from the bucket alone.
  */
class S3VersionedFileStorageSpec extends VersionedFileStorageClientBehaviors {
  override protected def storage: VersionedFileStorageClient = S3VersionedFileStorageClient
  override protected def bucketName: String = StorageConfig.s3VersionedFilesBucket

  // S3StorageClient lists no keys, so the bucket is read with a client of the spec's own.
  private lazy val rawClient: S3Client = {
    val credentials = AwsBasicCredentials.create(StorageConfig.s3Username, StorageConfig.s3Password)
    S3Client
      .builder()
      .credentialsProvider(StaticCredentialsProvider.create(credentials))
      .region(Region.of(StorageConfig.s3Region))
      .endpointOverride(java.net.URI.create(StorageConfig.s3Endpoint))
      .serviceConfiguration(S3Configuration.builder().pathStyleAccessEnabled(true).build())
      .build()
  }

  private def keysOf(repo: String, folder: String): List[String] =
    rawClient
      .listObjectsV2Paginator(
        ListObjectsV2Request.builder().bucket(bucketName).prefix(s"$repo/$folder").build()
      )
      .contents()
      .asScala
      .map(_.key())
      .toList

  private def objectsOf(repo: String): List[String] = keysOf(repo, "objects/")

  private def manifestsOf(repo: String): List[String] = keysOf(repo, "versions/")

  private def uploadsInFlight(repo: String): Int =
    rawClient
      .listMultipartUploads(
        ListMultipartUploadsRequest.builder().bucket(bucketName).prefix(s"$repo/").build()
      )
      .uploads()
      .size()

  "the bucket" should "hold one object per staged file and one manifest per version" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    stage(repo, "b.txt", "b")
    objectsOf(repo) should have size 2
    manifestsOf(repo) shouldBe empty

    val v1 = storage.createCommit(repo, "v1")
    objectsOf(repo) should have size 2
    manifestsOf(repo) shouldBe List(s"$repo/versions/$v1.json")
  }

  it should "drop the object of a staged file that is replaced, discarded or removed" in {
    val repo = newRepo()
    stage(repo, "a.txt", "first")
    stage(repo, "a.txt", "second")
    objectsOf(repo) should have size 1

    storage.resetObjectUploadOrDeletion(repo, "a.txt")
    objectsOf(repo) shouldBe empty

    stage(repo, "b.txt", "b")
    storage.deleteObject(repo, "b.txt")
    objectsOf(repo) shouldBe empty
  }

  it should "keep the object of a committed file that a later version changes or removes" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    val v1 = storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "changed")
    storage.createCommit(repo, "v2")
    storage.deleteObject(repo, "a.txt")
    storage.createCommit(repo, "v3")

    objectsOf(repo) should have size 2
    read(repo, v1, "a.txt") shouldBe "a"
  }

  it should "drop the object of an upload that changed nothing, once it is committed" in {
    val repo = newRepo()
    stage(repo, "a.txt", "same")
    storage.createCommit(repo, "v1")
    stage(repo, "a.txt", "same")
    objectsOf(repo) should have size 2
    stage(repo, "b.txt", "b")
    val v2 = storage.createCommit(repo, "v2")

    objectsOf(repo) should have size 2 // the first upload of a.txt, and b.txt
    read(repo, v2, "a.txt") shouldBe "same"
  }

  it should "hold nothing of a deleted repository, not even its uploads in flight" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    storage.createCommit(repo, "v1")
    val upload = storage.initiateMultipartUpload(repo, "b.txt", 1)
    storage.uploadPart(
      upload.uploadId,
      upload.physicalAddress,
      1,
      new ByteArrayInputStream(bytes("b")),
      1L
    )
    uploadsInFlight(repo) shouldBe 1

    storage.deleteRepo(repo)

    keysOf(repo, "") shouldBe empty
    uploadsInFlight(repo) shouldBe 0
  }

  "a version" should "be read from the bucket alone, without the repository's database row" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    val version = storage.createCommit(repo, "v1")
    getDSLContext
      .deleteFrom(VERSIONED_FILE_REPOSITORY)
      .where(VERSIONED_FILE_REPOSITORY.NAME.eq(repo))
      .execute()

    storage.retrieveObjectsOfVersion(repo, version) shouldBe List(RepositoryFile("a.txt", 1L))
    storage.getFileSize(repo, version, "a.txt") shouldBe 1L
    read(repo, version, "a.txt") shouldBe "a"
  }

  it should "answer 404 once its repository is deleted, even if it was read before" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    val version = storage.createCommit(repo, "v1")
    storage.retrieveObjectsOfVersion(repo, version) should have size 1
    storage.deleteRepo(repo)

    statusOf(storage.retrieveObjectsOfVersion(repo, version)) shouldBe 404
    statusOf(storage.getFileSize(repo, version, "a.txt")) shouldBe 404
  }

  // The file service calls the storage inside its own database transactions, as it calls LakeFS.
  "a call inside the caller's transaction" should "not need the caller's connection pool" in {
    val repo = newRepo()
    val callers = MaxPoolSize // together they hold every connection of the pool
    val allHoldAConnection = new CountDownLatch(callers)
    val pool = Executors.newFixedThreadPool(callers)
    implicit val ec: ExecutionContext = ExecutionContext.fromExecutor(pool)
    try {
      val calls = (1 to callers).map { i =>
        Future {
          SqlServer.withTransaction(getDSLContext) { ctx =>
            ctx.selectOne().fetch()
            allHoldAConnection.countDown()
            allHoldAConnection.await(15, TimeUnit.SECONDS) shouldBe true
            stage(repo, s"f$i.txt", "x")
          }
        }
      }
      Await.result(Future.sequence(calls), 25.seconds)
    } finally pool.shutdownNow()

    staged(repo) should have size callers.toLong
  }
}
