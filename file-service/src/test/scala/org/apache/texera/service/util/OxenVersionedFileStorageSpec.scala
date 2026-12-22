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

import org.apache.texera.amber.core.storage.util.{OxenStorageClient, VersionedFileStorageClient}
import org.apache.texera.common.config.StorageConfig
import org.scalatest.concurrent.Eventually
import org.scalatest.time.{Millis, Seconds, Span}
import software.amazon.awssdk.auth.credentials.{AwsBasicCredentials, StaticCredentialsProvider}
import software.amazon.awssdk.regions.Region
import software.amazon.awssdk.services.s3.model.ListObjectsV2Request
import software.amazon.awssdk.services.s3.{S3Client, S3Configuration}

import java.nio.file.Files
import scala.jdk.CollectionConverters._
import scala.util.Random

/**
  * [[VersionedFileStorageClientBehaviors]] on [[OxenStorageClient]], followed by the places where
  * this client stands between Texera and Oxen: the objects it leaves in the bucket, folder paths,
  * and a file that goes to Oxen in more than one part.
  */
class OxenVersionedFileStorageSpec extends VersionedFileStorageClientBehaviors with Eventually {
  override protected def withOxen: Boolean = true
  override protected def storage: VersionedFileStorageClient = OxenStorageClient
  override protected def bucketName: String = StorageConfig.oxenBucketName
  override protected def versionHashPattern: String = "[0-9a-f]{1,32}"

  // Oxen drops the objects of a deleted repository after it has answered.
  implicit override val patienceConfig: PatienceConfig =
    PatienceConfig(timeout = Span(10, Seconds), interval = Span(100, Millis))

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

  private def keysUnder(prefix: String): Set[String] =
    rawClient
      .listObjectsV2Paginator(
        ListObjectsV2Request.builder().bucket(bucketName).prefix(prefix).build()
      )
      .contents()
      .asScala
      .map(_.key())
      .toSet

  "the bucket" should "keep no object of an upload once Oxen has the file" in {
    val repo = newRepo()
    stage(repo, "a.txt", "a")
    stage(repo, "empty.txt", "")
    keysUnder(s"$repo/uploads/") shouldBe empty
  }

  it should "hold nothing of a deleted repository" in {
    val before = keysUnder("")
    val repo = newRepo()
    stage(repo, "a.txt", "only in this repository")
    storage.createCommit(repo, "v1")
    (keysUnder("") -- before) should not be empty

    storage.deleteRepo(repo)

    eventually((keysUnder("") -- before) shouldBe empty)
  }

  "the path of a folder" should "name no file, so removing or discarding it changes nothing" in {
    val repo = newRepo()
    stage(repo, "folder/a.txt", "a")
    storage.createCommit(repo, "v1")
    stage(repo, "folder/b.txt", "b")

    storage.deleteObject(repo, "folder")
    storage.resetObjectUploadOrDeletion(repo, "folder")

    storage.retrieveUncommittedObjects(repo).map(_.path) shouldBe List("folder/b.txt")
    storage.retrieveObjectsOfVersion(repo, "main").map(_.path) shouldBe
      List("folder/a.txt", "folder/b.txt")
  }

  "a file" should "come back byte for byte, whether Oxen gets it whole or in parts" in {
    val repo = newRepo()
    val largestSentWhole = 10 * 1024 * 1024
    val contents = List(largestSentWhole, largestSentWhole + 1, 25 * 1024 * 1024 + 7).map { size =>
      val content = new Array[Byte](size)
      new Random(size).nextBytes(content)
      s"folder/$size.bin" -> content
    }
    contents.foreach { case (path, content) => stage(repo, path, content) }
    val version = storage.createCommit(repo, "v1")

    contents.foreach {
      case (path, content) =>
        storage.getFileSize(repo, version, path) shouldBe content.length.toLong
        val file = storage.getFileFromRepo(repo, version, path)
        try Files.readAllBytes(file.toPath).sameElements(content) shouldBe true
        finally file.delete()
    }
  }

  it should "be staged at once when the repository already has its bytes" in {
    val repo = newRepo()
    val content = new Array[Byte](11 * 1024 * 1024)
    new Random(1).nextBytes(content)
    stage(repo, "a.bin", content)
    stage(repo, "b.bin", content)

    staged(repo).map(_._1) shouldBe List("a.bin", "b.bin")
  }
}
