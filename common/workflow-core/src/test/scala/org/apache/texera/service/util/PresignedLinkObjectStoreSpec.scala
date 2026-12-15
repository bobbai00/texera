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

import org.apache.texera.common.config.StorageConfig
import org.apache.texera.common.tags.NonParallelTest
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.ByteArrayInputStream
import java.net.{HttpURLConnection, URI, URL}
import java.nio.charset.StandardCharsets
import java.time.Duration

/**
  * What a real S3-compatible store (RustFS, in a container) makes of the links
  * [[ObjectStorePresigner]] signs, read the way an environment builder reads them: with a plain
  * request, and no credentials of its own.
  *
  * The store is reached at two spellings of one address, `localhost` and `127.0.0.1`. They stand
  * for the two addresses a deployment's store has: the one its builders reach it at, and any
  * other, such as the one its services use.
  */
@NonParallelTest
class PresignedLinkObjectStoreSpec
    extends AnyFlatSpec
    with Matchers
    with S3StorageTestBase
    with BeforeAndAfterAll {

  private val bucket = "presigned-link-object-store-spec"
  private val objectKey = "dataset-12/data/gdm5 a/b+c,_Zs é.csv"
  private val content = "id,name\n1,Ada\n2,Grace\n" * 4099

  private lazy val port = new URI(StorageConfig.s3Endpoint).getPort
  private lazy val readersEndpoint = s"http://localhost:$port"
  private lazy val otherEndpoint = s"http://127.0.0.1:$port"

  private def presignerFor(endpoint: String): ObjectStorePresigner =
    new ObjectStorePresigner(
      new URI(endpoint),
      StorageConfig.s3Region,
      StorageConfig.s3Username,
      StorageConfig.s3Password
    )

  /** What the store answers a read of `url` with: the object's text, or the status it refuses with. */
  private def read(url: String): Either[Int, String] = {
    val connection = new URL(url).openConnection().asInstanceOf[HttpURLConnection]
    try {
      connection.getResponseCode match {
        case 200 =>
          val stream = connection.getInputStream
          try Right(new String(stream.readAllBytes(), StandardCharsets.UTF_8))
          finally stream.close()
        case refused => Left(refused)
      }
    } finally connection.disconnect()
  }

  /** The status the store answers a request of `method` to `url` with. */
  private def statusOf(method: String, url: String): Int = {
    val connection = new URL(url).openConnection().asInstanceOf[HttpURLConnection]
    try {
      connection.setRequestMethod(method)
      connection.getResponseCode
    } finally connection.disconnect()
  }

  override def beforeAll(): Unit = {
    super.beforeAll()
    S3StorageClient.createBucketIfNotExist(bucket)
    S3StorageClient.uploadObject(
      bucket,
      objectKey,
      new ByteArrayInputStream(content.getBytes(StandardCharsets.UTF_8))
    )
  }

  override def afterAll(): Unit = {
    try S3StorageClient.deleteDirectory(bucket, "dataset-12")
    catch { case _: Exception => } // best-effort: the container goes with the JVM
    super.afterAll()
  }

  "A link signed for the address its reader reaches the store at" should
    "read the object, with no credentials of the reader's" in {
    val signed = presignerFor(readersEndpoint).presignGet(bucket, objectKey, Duration.ofHours(1))

    read(signed.url) shouldBe Right(content)
  }

  it should "be refused by the store at any other address of it" in {
    // The signature covers the host, so a link cannot be pointed elsewhere once it is signed:
    // this is why a link is signed for the address its reader uses.
    val signed = presignerFor(readersEndpoint).presignGet(bucket, objectKey, Duration.ofHours(1))
    val repointed = signed.url.replace(readersEndpoint, otherEndpoint)

    read(repointed) shouldBe Left(403)
    // Signed for that address, the same object reads.
    read(
      presignerFor(otherEndpoint).presignGet(bucket, objectKey, Duration.ofHours(1)).url
    ) shouldBe Right(content)
  }

  it should "read nothing once its signature or its object is changed" in {
    val signed = presignerFor(readersEndpoint).presignGet(bucket, objectKey, Duration.ofHours(1))
    val (untilSignature, signature) = signed.url.splitAt(signed.url.length - 64)
    signature should fullyMatch regex "[0-9a-f]{64}"
    val forged = untilSignature + signature.reverse
    val anotherObject = signed.url.replace("dataset-12", "dataset-13")
    val unsigned = signed.url.takeWhile(_ != '?')

    Seq(forged, anotherObject, unsigned).foreach { url =>
      read(url) shouldBe Left(403)
    }
  }

  it should "let its holder read the object, and do nothing else to it" in {
    val signed = presignerFor(readersEndpoint).presignGet(bucket, objectKey, Duration.ofHours(1))

    statusOf("DELETE", signed.url) shouldBe 403
    statusOf("PUT", signed.url) shouldBe 403
    read(signed.url) shouldBe Right(content)
  }

  "A link signed to write an object" should
    "write that object, as an environment builder uploads a build, and nothing else" in {
    val presigner = presignerFor(readersEndpoint)
    val build = "dataset-12/builds/0123abcd.tar.zst"
    val bytes = ("a build " * 70000).getBytes(StandardCharsets.UTF_8)
    val upload = presigner.presignPut(bucket, build, Duration.ofHours(1))

    val connection = new URL(upload).openConnection().asInstanceOf[HttpURLConnection]
    try {
      connection.setRequestMethod("PUT")
      connection.setDoOutput(true)
      connection.setFixedLengthStreamingMode(bytes.length.toLong)
      val out = connection.getOutputStream
      try out.write(bytes)
      finally out.close()
      connection.getResponseCode shouldBe 200
    } finally connection.disconnect()

    val read = presigner.presignGet(bucket, build, Duration.ofHours(1)).url
    val stream = new URL(read).openStream()
    try stream.readAllBytes() shouldBe bytes
    finally stream.close()
    // It reads nothing, nor writes elsewhere: the method and the object are signed.
    statusOf("GET", upload) shouldBe 403
    statusOf("PUT", upload.replace("0123abcd", "4567cdef")) shouldBe 403
  }

  "A link signed for an object the store does not have" should "be answered 404" in {
    // Signing asks the store nothing, so a link is made for an object that is not there.
    val signed =
      presignerFor(readersEndpoint).presignGet(bucket, "dataset-12/gone.csv", Duration.ofHours(1))

    read(signed.url) shouldBe Left(404)
  }
}
