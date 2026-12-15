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

package org.apache.texera.web.service.execution

import com.fasterxml.jackson.databind.ObjectMapper
import org.apache.texera.common.config.ApplicationConfig
import org.apache.texera.web.service.execution.FileServiceClient._

import java.io.IOException
import java.net.URI
import java.net.http.{
  HttpClient,
  HttpConnectTimeoutException,
  HttpRequest,
  HttpResponse,
  HttpTimeoutException
}
import java.nio.charset.StandardCharsets
import java.time.Duration
import scala.concurrent.duration.{DurationInt, FiniteDuration}
import scala.util.Try

object FileServiceClient {

  /**
    * The file service did not give the unit the files: it answered `status`, with why.
    *
    * @param status 403 when the user may not run workflows on the unit, or may not read a
    *               version or it is not there; 404 for a file its version does not have; 409
    *               when the unit has ended, or has no folder in the file space; 503 when the
    *               unit stayed busy for as long as the service waits for one; any other for a
    *               request the service could not read, or a failure of the service
    */
  final class AttachRefused(val status: Int, message: String) extends RuntimeException(message)

  /**
    * The file service gave no answer. It may give the unit the files all the same, which harms
    * nothing: a unit keeps a file it was given until its user may read it no longer.
    *
    * @param timedOut whether it was reached and did not answer by the deadline; false when it
    *                 could not be reached at all
    */
  final class AttachUnanswered(val timedOut: Boolean, message: String, cause: Throwable)
      extends RuntimeException(message, cause)

  /** How long the Dashboard service waits for a connection to the file service. */
  val ConnectTimeout: FiniteDuration = 5.seconds

  /** The file service of this deployment, at `web-server.file-service-endpoint`. */
  lazy val forDeployment: FileServiceClient =
    new HttpFileServiceClient(URI.create(ApplicationConfig.fileServiceEndpoint))
}

/**
  * The file service, as the Dashboard service asks it to give a computing unit the files a run
  * reads (design/file-space.md). A run reads the files of datasets and of models in its unit's
  * folder of the file space, where the file service alone puts them: the files its scans read,
  * and each version the code of an operator reads as a folder. Each request is made for a
  * user, with the user's own token: the file service gives a unit only what that user may
  * read, and only a unit that user may run workflows on.
  */
trait FileServiceClient {

  /**
    * Has computing unit `cuid` given the files at `files`, and every file of the versions at
    * `versions`. Asked again, the file service leaves what the unit has and adds what it lacks.
    *
    * @param files         each file by its place in the file space, as a plan holds it:
    *                      `datasets/7/3/raw/visits.csv`
    * @param versions      each version the unit is given whole, by its place in the file
    *                      space, as a plan holds it: `models/9/1`
    * @param authorization the `Authorization` header of the user the files are read for
    * @throws AttachRefused    if the file service refuses
    * @throws AttachUnanswered if it cannot be reached, or does not answer by the deadline
    */
  def attach(
      cuid: Int,
      files: Seq[String],
      versions: Seq[String],
      authorization: String,
      deadline: FiniteDuration
  ): Unit
}

/**
  * The file service at `endpoint`, asked over HTTP: `POST /api/attachment/{cuid}` with
  * `{"files": [...], "versions": [...]}`, which answers 204 once the unit has the files
  * (`org.apache.texera.service.resource.ComputingUnitAttachmentResource`).
  *
  * @param endpoint the service's address, up to its port
  */
class HttpFileServiceClient(
    endpoint: URI,
    connectTimeout: FiniteDuration = FileServiceClient.ConnectTimeout
) extends FileServiceClient {

  private val mapper = new ObjectMapper()
  private val http = HttpClient
    .newBuilder()
    .version(HttpClient.Version.HTTP_1_1)
    .connectTimeout(Duration.ofMillis(connectTimeout.toMillis))
    .build()

  override def attach(
      cuid: Int,
      files: Seq[String],
      versions: Seq[String],
      authorization: String,
      deadline: FiniteDuration
  ): Unit = {
    val body = mapper.createObjectNode()
    val askedFiles = body.putArray("files")
    files.foreach(askedFiles.add)
    val askedVersions = body.putArray("versions")
    versions.foreach(askedVersions.add)
    val request = HttpRequest
      .newBuilder(endpoint.resolve(s"/api/attachment/$cuid"))
      .timeout(Duration.ofMillis(deadline.toMillis))
      .header("Content-Type", "application/json")
      .header("Accept", "application/json")
      .header("Authorization", Option(authorization).getOrElse(""))
      .POST(HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body)))
      .build()
    val response =
      try http.send(request, HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8))
      catch {
        // A connection that is not made in time is a service that was not reached.
        case notConnected: HttpConnectTimeoutException => throw unreached(notConnected)
        case late: HttpTimeoutException =>
          throw new AttachUnanswered(
            timedOut = true,
            s"The file service did not answer within $deadline.",
            late
          )
        case failure: IOException => throw unreached(failure)
      }
    if (response.statusCode() / 100 != 2) {
      throw new AttachRefused(
        response.statusCode(),
        Try(mapper.readTree(response.body())).toOption
          .flatMap(Option(_))
          .flatMap(json => Option(json.get("message")))
          .filter(_.isTextual)
          .map(_.asText())
          .filterNot(_.isBlank)
          .getOrElse(s"The file service answered ${response.statusCode()}.")
      )
    }
  }

  private def unreached(cause: Throwable): AttachUnanswered =
    new AttachUnanswered(
      timedOut = false,
      s"The file service at $endpoint could not be reached.",
      cause
    )
}
