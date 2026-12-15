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

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import org.apache.texera.web.service.execution.FileServiceClient.{AttachRefused, AttachUnanswered}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.http.{HttpConnectTimeoutException, HttpTimeoutException}
import java.net.{ConnectException, InetAddress, InetSocketAddress, URI}
import java.nio.charset.StandardCharsets
import java.util.concurrent.{ConcurrentLinkedQueue, Executors}
import scala.concurrent.duration.{Duration, DurationInt, FiniteDuration}
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * How the Dashboard service asks the file service to give a computing unit files
  * ([[FileServiceClient]]): what it sends it over HTTP ([[HttpFileServiceClient]]), and what it
  * makes of each way the service answers or does not. The file service is a server on the
  * loopback interface that answers as a case says. What the service itself checks and answers
  * is pinned in the file service, by `ComputingUnitAttachmentResourceSpec`.
  */
class FileServiceClientSpec extends AnyFlatSpec with Matchers {

  private val mapper = new ObjectMapper()

  /** A request the file service was sent; a header it has not is null. */
  private case class Sent(
      method: String,
      path: String,
      authorization: String,
      contentType: String,
      body: JsonNode
  )

  /**
    * A file service on the loopback interface, which answers each request `status` with `body`,
    * once `delay` has passed, and keeps what it was sent.
    */
  private class StubFileService(
      status: Int,
      body: String = "",
      delay: FiniteDuration = Duration.Zero
  ) extends AutoCloseable {
    private val sent = new ConcurrentLinkedQueue[Sent]()
    private val server =
      HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress, 0), 0)
    server.createContext("/", (exchange: HttpExchange) => serve(exchange))
    // Daemon threads, so that an answer a case keeps waiting holds no JVM open.
    server.setExecutor(Executors.newCachedThreadPool { task =>
      val thread = new Thread(task, "stub-file-service")
      thread.setDaemon(true)
      thread
    })
    server.start()

    val endpoint: URI = URI.create(s"http://127.0.0.1:${server.getAddress.getPort}")

    def requests: List[Sent] = sent.asScala.toList

    override def close(): Unit = server.stop(0)

    private def serve(exchange: HttpExchange): Unit =
      try {
        val headers = exchange.getRequestHeaders
        sent.add(
          Sent(
            exchange.getRequestMethod,
            exchange.getRequestURI.getPath,
            headers.getFirst("Authorization"),
            headers.getFirst("Content-Type"),
            mapper.readTree(exchange.getRequestBody.readAllBytes())
          )
        )
        Thread.sleep(delay.toMillis)
        val bytes = body.getBytes(StandardCharsets.UTF_8)
        // A length of 0 would mean a body of no declared length, so an empty body has none.
        exchange.sendResponseHeaders(status, if (bytes.isEmpty) -1 else bytes.length.toLong)
        if (bytes.nonEmpty) exchange.getResponseBody.write(bytes)
      } catch {
        // The client stopped waiting.
        case _: java.io.IOException =>
      } finally exchange.close()
  }

  private val token = "Bearer the-users-own-token"
  private val places = Seq("datasets/7/3/raw/visits.csv", "models/4/2/a b/weights ü.pt")
  // The versions the code of a plan's operators reads as folders, each given whole.
  private val versions = Seq("datasets/9/1", "models/4/2")

  /** The places a request names under `field`, in the order it names them. */
  private def named(sent: Sent, field: String): List[String] =
    sent.body.get(field).elements().asScala.map(_.asText()).toList

  private def clientOf(endpoint: URI): HttpFileServiceClient =
    new HttpFileServiceClient(endpoint, connectTimeout = 2.seconds)

  // --- what it sends ---

  "HttpFileServiceClient.attach" should
    "post the files' places to the unit's attach route, with the user's own token, and take a 204 as the files given" in {
    Using.resource(new StubFileService(204)) { service =>
      clientOf(service.endpoint).attach(7, places, Nil, token, 5.seconds)

      // The token is the user's, as the request to create the execution carried it: the file
      // service checks that this user may run on the unit and may read each version.
      service.requests.map(sent =>
        (sent.method, sent.path, sent.authorization, sent.contentType)
      ) shouldBe List(("POST", "/api/attachment/7", token, "application/json"))
      // The places as the route reads them, each as the plan holds it, in the plan's order.
      val body = service.requests.head.body
      body.fieldNames().asScala.toSet shouldBe Set("files", "versions")
      named(service.requests.head, "files") shouldBe places
      // No version is asked for whole: the unit is given those files alone.
      named(service.requests.head, "versions") shouldBe empty
    }
  }

  it should "post the places of the versions a unit is given whole beside the files" in {
    Using.resource(new StubFileService(204)) { service =>
      clientOf(service.endpoint).attach(7, places, versions, token, 5.seconds)

      service.requests.map(sent => (sent.method, sent.path, sent.authorization)) shouldBe
        List(("POST", "/api/attachment/7", token))
      // Each list as the route reads it, and neither in the other: a version named whole is
      // given with every file it has, a file alone.
      named(service.requests.head, "files") shouldBe places
      named(service.requests.head, "versions") shouldBe versions
    }
  }

  it should "post versions alone for a plan whose code reads them and whose scans read no file" in {
    Using.resource(new StubFileService(204)) { service =>
      clientOf(service.endpoint).attach(7, Nil, versions, token, 5.seconds)

      // Both lists are sent, so the route reads which of them names nothing.
      service.requests.head.body.fieldNames().asScala.toSet shouldBe Set("files", "versions")
      named(service.requests.head, "files") shouldBe empty
      named(service.requests.head, "versions") shouldBe versions
    }
  }

  it should "ask for the unit it is told, at an endpoint that ends in a slash too" in {
    Using.resource(new StubFileService(204)) { service =>
      clientOf(URI.create(s"${service.endpoint}/"))
        .attach(4711, places.take(1), Nil, token, 5.seconds)

      service.requests.map(_.path) shouldBe List("/api/attachment/4711")
    }
  }

  it should "send no token of its own when it is given none: the file service refuses that" in {
    Using.resource(
      new StubFileService(
        401,
        """{"code": 401, "message": "Credentials are required to access this resource."}"""
      )
    ) { service =>
      val refused = the[AttachRefused] thrownBy
        clientOf(service.endpoint).attach(7, places, versions, null, 5.seconds)

      refused.status shouldBe 401
      service.requests.map(_.authorization) shouldBe List("")
    }
  }

  // --- what it makes of the service's answer ---

  /** What an attach comes to at a file service that answers `status` with `body`. */
  private def answered(status: Int, body: String = ""): Either[AttachRefused, Unit] =
    Using.resource(new StubFileService(status, body)) { service =>
      try Right(clientOf(service.endpoint).attach(7, places, versions, token, 5.seconds))
      catch { case refused: AttachRefused => Left(refused) }
    }

  "An attach" should "be done when the file service answers any 2xx" in {
    Seq(200, 204).foreach { status =>
      withClue(s"$status: ") { answered(status) shouldBe Right(()) }
    }
  }

  it should "be refused with the status and the message the file service gives" in {
    Seq(
      403 -> "Version 3 of dataset 7 is not there, or you may not read it.",
      404 -> "A file to attach to computing unit 7 is not there: raw/visits.csv.",
      409 -> "Computing unit 7 has ended.",
      503 -> "Computing unit 7 is busy: what it may no longer read is being taken from it. Try again in a moment.",
      500 -> "There was an error processing your request. It has been logged (ID 4f1b)."
    ).foreach {
      case (status, message) =>
        withClue(s"$status: ") {
          val body = mapper.createObjectNode().put("code", status).put("message", message)
          val refused = answered(status, mapper.writeValueAsString(body)).left.toOption.get
          refused.status shouldBe status
          refused.getMessage shouldBe message
        }
    }
  }

  it should "be refused naming the status when the answer gives no message to read" in {
    Seq(
      (502, "<html>a proxy's page</html>"),
      (404, ""),
      (409, """{"message": "  "}"""),
      (409, """{"message": 7}"""),
      (409, """{"code": 409}"""),
      (409, "null"),
      // Not followed: an attach is asked of the file service itself.
      (307, "")
    ).foreach {
      case (status, body) =>
        withClue(s"$status $body: ") {
          val refused = answered(status, body).left.toOption.get
          refused.status shouldBe status
          refused.getMessage shouldBe s"The file service answered $status."
        }
    }
  }

  it should "be unanswered, and late, when the file service does not answer by the deadline" in {
    Using.resource(new StubFileService(204, delay = 3.seconds)) { service =>
      val unanswered = the[AttachUnanswered] thrownBy
        clientOf(service.endpoint).attach(7, places, versions, token, 300.millis)

      unanswered.timedOut shouldBe true
      unanswered.getMessage shouldBe "The file service did not answer within 300 milliseconds."
      unanswered.getCause shouldBe an[HttpTimeoutException]
      // Sent, and not a connection that was never made.
      unanswered.getCause should not be an[HttpConnectTimeoutException]
      service.requests should have size 1
    }
  }

  it should "be unanswered, and not late, at a file service nothing listens for" in {
    val gone = Using.resource(new StubFileService(204))(_.endpoint)

    val unanswered = the[AttachUnanswered] thrownBy
      clientOf(gone).attach(7, places, versions, token, 5.seconds)

    unanswered.timedOut shouldBe false
    unanswered.getMessage shouldBe s"The file service at $gone could not be reached."
    unanswered.getCause shouldBe a[ConnectException]
  }

  "FileServiceClient.forDeployment" should "ask the file service at the endpoint the deployment sets" in {
    // Built without a request: a wrong endpoint fails the first create that reads a file, not
    // the service's start.
    FileServiceClient.forDeployment shouldBe an[HttpFileServiceClient]
  }
}
