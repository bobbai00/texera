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

import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.service.util.S3StorageClient
import software.amazon.awssdk.core.exception.SdkClientException
import software.amazon.awssdk.services.s3.model.{
  NoSuchKeyException,
  NoSuchUploadException,
  S3Exception
}

import java.io.{File, InputStream}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, StandardCopyOption}
import java.time.Duration
import java.util.UUID
import scala.util.Using
import scala.util.control.NonFatal

/** The object that the parts of one upload were assembled into. */
private[util] case class UploadedObject(key: String, sizeBytes: Long, etag: String)

/**
  * What the storages share that keep their files in an S3 bucket this process reaches itself: the
  * parts of an upload go straight to that bucket, downloads can be presigned there, and its
  * failures are reported with the statuses LakeFS gives.
  *
  * The bucket assembles the parts of an upload into one object under [[uploadPrefix]], and
  * [[stageObject]] turns that object into the staged file.
  */
private[util] trait S3BucketStorage extends VersionedFileStorageClient with LazyLogging {

  /** How long a presigned URL serves its file; LakeFS's default. */
  private val PresignedUrlExpiry = Duration.ofMinutes(15)

  protected def bucket: String

  /** Where the objects of a repository's uploads go; ends in `/`. */
  protected def uploadPrefix(repoName: String): String

  /** Throws with status 404 if there is no such repository. */
  protected def requireRepository(repoName: String): Unit

  /** Stages an assembled upload as the file at `filePath`. The object is deleted if this fails. */
  protected def stageObject(repoName: String, filePath: String, uploaded: UploadedObject): Unit

  // ---------------------------------------------------------------------------------------------
  // The bucket
  // ---------------------------------------------------------------------------------------------

  protected def notFound(what: String): VersionedFileStorageException =
    new VersionedFileStorageException(404, s"$what does not exist")

  /**
    * Runs an S3 call, rethrowing its failure as a [[VersionedFileStorageException]] with the
    * status LakeFS gives when its object store fails the same way: 404 for a missing object or
    * upload, and 500 for anything else the store refuses, such as parts that do not assemble.
    * When the store gives no answer the status is 0.
    */
  protected def s3[T](call: => T): T =
    try call
    catch {
      case e: S3Exception =>
        val code = Option(e.awsErrorDetails()).flatMap(d => Option(d.errorCode())).getOrElse("")
        val gone = e.isInstanceOf[NoSuchKeyException] || e.isInstanceOf[NoSuchUploadException] ||
          code == "NoSuchKey" || code == "NoSuchUpload"
        throw new VersionedFileStorageException(if (gone) 404 else 500, e.getMessage, e)
      case e: SdkClientException =>
        throw new VersionedFileStorageException(0, e.getMessage, e)
    }

  /** Deletes objects nothing refers to any more; a failure only leaves them behind. */
  protected def deleteUnreferenced(objectKeys: Iterable[String]): Unit =
    objectKeys.foreach { key =>
      try S3StorageClient.deleteObject(bucket, key)
      catch {
        case NonFatal(e) => logger.warn(s"Could not delete unreferenced object '$key'", e)
      }
    }

  /** Drops everything the bucket holds under a repository's name, its uploads in flight too. */
  protected def deleteObjectsOf(repoName: String): Unit = {
    s3(S3StorageClient.abortMultipartUploads(bucket, s"$repoName/"))
    s3(S3StorageClient.deleteDirectory(bucket, repoName))
  }

  protected def stripQuotes(etag: String): String =
    Option(etag).map(_.replace("\"", "").trim).getOrElse("")

  // ---------------------------------------------------------------------------------------------
  // Multipart upload
  // ---------------------------------------------------------------------------------------------

  /** The object key in `physicalAddress`, None if this storage did not issue the address. */
  private def objectKeyOf(physicalAddress: String): Option[String] =
    Option(physicalAddress)
      .filter(_.startsWith(s"s3://$bucket/"))
      .map(_.stripPrefix(s"s3://$bucket/"))
      .filter(_.nonEmpty)

  /**
    * The object key in the address of an upload of `repoName`. Throws with status 400 otherwise,
    * as LakeFS rejects an address it did not issue.
    */
  private def uploadObjectKey(repoName: String, physicalAddress: String): String =
    objectKeyOf(physicalAddress)
      .filter(_.startsWith(uploadPrefix(repoName)))
      .getOrElse(
        throw new VersionedFileStorageException(
          400,
          s"'$physicalAddress' is not the address of an upload to repository '$repoName'"
        )
      )

  override def initiateMultipartUpload(
      repoName: String,
      filePath: String,
      numberOfParts: Int
  ): MultipartUpload = {
    requireRepository(repoName)
    val objectKey = uploadPrefix(repoName) + UUID.randomUUID()
    val uploadId = s3(S3StorageClient.createMultipartUpload(bucket, objectKey))
    MultipartUpload(uploadId, s"s3://$bucket/$objectKey")
  }

  override def uploadPart(
      uploadId: String,
      physicalAddress: String,
      partNumber: Int,
      inputStream: InputStream,
      contentLength: Long
  ): String = {
    val objectKey = objectKeyOf(physicalAddress).getOrElse(
      throw new IllegalArgumentException(
        s"Invalid address: '$physicalAddress' is not an object in bucket '$bucket'"
      )
    )
    // a failure of the store is thrown as it comes, as LakeFSStorageClient throws it
    val response = S3StorageClient.uploadPartWithRequest(
      bucket = bucket,
      key = objectKey,
      uploadId = uploadId,
      partNumber = partNumber,
      inputStream = inputStream,
      contentLength = Some(contentLength)
    )
    stripQuotes(response.eTag())
  }

  override def completeMultipartUpload(
      repoName: String,
      filePath: String,
      uploadId: String,
      partsList: List[(Int, String)],
      physicalAddress: String
  ): RepositoryFile = {
    val objectKey = uploadObjectKey(repoName, physicalAddress)
    val etag = stripQuotes(
      s3(
        S3StorageClient.completeMultipartUpload(bucket, objectKey, uploadId, partsList.sortBy(_._1))
      )
    )
    try {
      val sizeBytes = s3(S3StorageClient.objectSize(bucket, objectKey))
      stageObject(repoName, filePath, UploadedObject(objectKey, sizeBytes, etag))
      RepositoryFile(filePath, sizeBytes)
    } catch {
      case NonFatal(e) =>
        deleteUnreferenced(List(objectKey))
        throw e
    }
  }

  override def abortMultipartUpload(
      repoName: String,
      filePath: String,
      uploadId: String,
      physicalAddress: String
  ): Unit =
    s3(
      S3StorageClient.abortMultipartUpload(
        bucket,
        uploadObjectKey(repoName, physicalAddress),
        uploadId
      )
    )

  // ---------------------------------------------------------------------------------------------
  // Downloads
  // ---------------------------------------------------------------------------------------------

  /** Writes what `open` reads to a new temporary file, which the caller deletes. */
  protected def toTempFile(open: => InputStream): File = {
    val target = Files.createTempFile("versioned-file-", ".tmp")
    try {
      Using.resource(open)(Files.copy(_, target, StandardCopyOption.REPLACE_EXISTING))
      target.toFile
    } catch {
      case NonFatal(e) =>
        Files.deleteIfExists(target)
        throw e
    }
  }

  /** A presigned URL that serves the object as an attachment named after the file at `filePath`. */
  protected def presign(objectKey: String, filePath: String): String =
    S3StorageClient.presignGetObject(
      bucket,
      objectKey,
      PresignedUrlExpiry,
      attachmentDisposition(filePath)
    )

  /**
    * The Content-Disposition that makes a browser save a download under the file's own name,
    * written as LakeFS writes it (Go's `mime.FormatMediaType`): the bare name if it is a MIME
    * token, a quoted string if it is other ASCII, and RFC 2231 `filename*=utf-8''...` otherwise.
    */
  private[util] def attachmentDisposition(path: String): String = {
    val name = path.substring(path.lastIndexOf('/') + 1)
    val tspecials = "()<>@,;:\\\"/[]?="
    def isTokenChar(c: Char): Boolean = c > ' ' && c < 0x7f && !tspecials.contains(c)
    val filename =
      if (name.exists(c => (c < ' ' || c > '~') && c != '\t')) {
        val encoded = name.getBytes(UTF_8).map { byte =>
          val c = (byte & 0xff).toChar
          val literal = isTokenChar(c) && c != '*' && c != '\'' && c != '%'
          if (literal) c.toString else f"%%${byte & 0xff}%02X"
        }
        s"filename*=utf-8''${encoded.mkString}"
      } else if (name.nonEmpty && name.forall(isTokenChar)) {
        s"filename=$name"
      } else {
        "filename=\"" + name.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
      }
    s"attachment; $filename"
  }
}
