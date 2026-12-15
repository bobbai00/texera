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

package org.apache.texera.catalog.backend

import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.databind.ObjectMapper
import io.dropwizard.jackson.Jackson
import jakarta.ws.rs.core.Response
import jakarta.ws.rs.{ServerErrorException, WebApplicationException}
import org.apache.texera.catalog.model.{ExecuteWorkflow, Execution, ExecutionResult}

import java.io.IOException
import java.net.http.HttpRequest.BodyPublishers
import java.net.http.{HttpClient, HttpRequest, HttpResponse, HttpTimeoutException}
import java.net.{URI, URLEncoder}
import java.nio.charset.StandardCharsets.UTF_8
import java.time.Duration
import scala.util.Try

/** Where the shared editing service is inside the deployment, and how long it is given to answer. */
final class SharedEditingSettings(val url: String, val timeout: Duration) {
  override def toString: String = s"SharedEditingSettings($url, $timeout)"
}

object SharedEditingSettings {

  /** Where the service listens on the machine of someone who runs it beside this one. */
  val DefaultUrl = "http://localhost:1235"

  /**
    * More than the longest request for an execution takes: creating the execution, and then the
    * 50 s at most that a request may wait for it to end.
    */
  val DefaultTimeout: Duration = Duration.ofSeconds(120)

  /** The deployment's: `SHARED_EDITING_ENDPOINT` where it is set. */
  def fromEnvironment(environment: Map[String, String] = sys.env): SharedEditingSettings =
    new SharedEditingSettings(
      environment
        .get("SHARED_EDITING_ENDPOINT")
        .map(_.trim)
        .filter(_.nonEmpty)
        .getOrElse(DefaultUrl)
        .stripSuffix("/"),
      DefaultTimeout
    )
}

/**
  * The shared editing service, as the catalog hands it the work that is its to do: the
  * executions of a workflow as it stands, which is what the service's room of the workflow
  * holds. Only the catalog asks it for them, once it has checked the caller, and it asks as the
  * caller, with the caller's own token: the services behind this one still check it.
  *
  * A request is answered as the service answers it. Its refusal keeps its status and its words.
  * A service that cannot be reached, or that answers what the contract does not have, is 502,
  * and one that does not answer in time is 504.
  */
final class SharedEditingService(settings: SharedEditingSettings) {
  import SharedEditingService._

  // HTTP/1.1 alone: the client would otherwise offer to switch the connection to HTTP/2, and the
  // service takes any offer to switch as the opening of a room's socket.
  private val client: HttpClient = HttpClient
    .newBuilder()
    .version(HttpClient.Version.HTTP_1_1)
    .connectTimeout(ConnectTimeout)
    .build()

  /** Executes workflow `workflow` as its room holds it, or gives back its execution under way. */
  def execute(workflow: Int, asked: ExecuteWorkflow, authorization: String): Execution =
    answerOf(
      send(
        request(s"/rooms/$workflow/executions")
          .header("Content-Type", "application/json")
          .POST(BodyPublishers.ofByteArray(json.writeValueAsBytes(asked))),
        authorization
      ),
      classOf[Execution]
    )

  /** Execution `eid` of the workflow as it stands, once `waitSeconds` were given for it to end. */
  def execution(
      workflow: Int,
      eid: Int,
      waitSeconds: Option[Int],
      authorization: String
  ): Execution =
    answerOf(
      send(
        request(s"/rooms/$workflow/executions/$eid" + query("waitSeconds" -> waitSeconds)).GET(),
        authorization
      ),
      classOf[Execution]
    )

  /** A page of the rows that execution `eid` kept of operator `operatorId`. */
  def result(
      workflow: Int,
      eid: Int,
      operatorId: String,
      page: Option[Int],
      limit: Option[Int],
      authorization: String
  ): ExecutionResult =
    answerOf(
      send(
        request(
          s"/rooms/$workflow/executions/$eid/operators/${segment(operatorId)}/result" +
            query("page" -> page, "limit" -> limit)
        ).GET(),
        authorization
      ),
      classOf[ExecutionResult]
    )

  private def request(path: String): HttpRequest.Builder =
    HttpRequest.newBuilder(URI.create(settings.url + path)).header("Accept", "application/json")

  private def send(
      request: HttpRequest.Builder,
      authorization: String
  ): HttpResponse[Array[Byte]] =
    try client.send(
      request.header("Authorization", authorization).timeout(settings.timeout).build(),
      HttpResponse.BodyHandlers.ofByteArray()
    )
    catch {
      case timedOut: HttpTimeoutException =>
        throw new ServerErrorException(
          "The shared editing service did not answer in time.",
          Response.Status.GATEWAY_TIMEOUT,
          timedOut
        )
      case broken: IOException => throw unreachable("the connection failed", broken)
      case interrupted: InterruptedException =>
        Thread.currentThread().interrupt()
        throw unreachable("the request was interrupted", interrupted)
    }

  /** What the service answered, in the contract's shape, or its refusal. */
  private def answerOf[T](response: HttpResponse[Array[Byte]], shape: Class[T]): T =
    if (response.statusCode() / 100 != 2) throw refusalOf(response)
    else
      try Option(json.readValue(response.body(), shape)).getOrElse(throw unexpected(null))
      catch { case unread: IOException => throw unexpected(unread) }

  /** The service's refusal, with its status and its words. */
  private def refusalOf(response: HttpResponse[Array[Byte]]): WebApplicationException = {
    val status = response.statusCode()
    Try(json.readTree(response.body())).toOption
      .flatMap(Option(_))
      .map(_.path("message"))
      .filter(_.isTextual)
      .map(words => new WebApplicationException(words.asText(), status))
      .getOrElse(
        new ServerErrorException(
          s"The shared editing service answered with status $status.",
          Response.Status.BAD_GATEWAY
        )
      )
  }

  private def unexpected(cause: Throwable): ServerErrorException =
    new ServerErrorException(
      "The shared editing service did not answer as expected.",
      Response.Status.BAD_GATEWAY,
      cause
    )

  private def unreachable(why: String, cause: Throwable): ServerErrorException =
    new ServerErrorException(
      s"The shared editing service could not be reached: $why.",
      Response.Status.BAD_GATEWAY,
      cause
    )
}

object SharedEditingService {

  /** How long the service is given to take a connection: one that is not there is known soon. */
  private val ConnectTimeout: Duration = Duration.ofSeconds(5)

  // The contract's shapes as this service writes them: a field that is absent is left out.
  private val json: ObjectMapper =
    Jackson.newObjectMapper().setSerializationInclusion(JsonInclude.Include.NON_ABSENT)

  /** `value` as one segment of a path. */
  private def segment(value: String): String = URLEncoder.encode(value, UTF_8).replace("+", "%20")

  /** The query of the values that are given, with its question mark, or nothing. */
  private def query(values: (String, Option[Int])*): String = {
    val said = values.collect { case (name, Some(value)) => s"$name=$value" }
    if (said.isEmpty) "" else said.mkString("?", "&", "")
  }

  @volatile private var inUse: SharedEditingService =
    new SharedEditingService(SharedEditingSettings.fromEnvironment())

  /** The shared editing service as this deployment reaches it. */
  def current: SharedEditingService = inUse

  /** Reaches the service with `settings` from now on: what a test does to put a stand-in there. */
  def use(settings: SharedEditingSettings): Unit = inUse = new SharedEditingService(settings)
}
