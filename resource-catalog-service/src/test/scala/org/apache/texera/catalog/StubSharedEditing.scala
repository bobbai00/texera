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

package org.apache.texera.catalog

import com.sun.net.httpserver.{HttpExchange, HttpServer}
import org.apache.texera.catalog.backend.SharedEditingSettings

import java.io.IOException
import java.net.{InetAddress, InetSocketAddress}
import java.nio.charset.StandardCharsets.UTF_8
import java.time.Duration
import java.util.concurrent.{ConcurrentLinkedQueue, ExecutorService, Executors}
import scala.jdk.CollectionConverters._

/**
  * A stand-in for the shared editing service on this machine. It keeps what each request asked,
  * and as whom, and answers every request with what the test gave it to answer.
  */
class StubSharedEditing {

  /** A request as the stand-in saw it: its path and its query as they were sent. */
  case class Seen(
      method: String,
      path: String,
      query: Option[String],
      authorization: Option[String],
      contentType: Option[String],
      body: String
  )

  private val seen = new ConcurrentLinkedQueue[Seen]()
  private val threads: ExecutorService = Executors.newCachedThreadPool()
  private val server: HttpServer =
    HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress, 0), 0)

  /** What a request is answered with: a status and a body. */
  @volatile private var answer: (Int, String) = StubSharedEditing.Nothing

  /** How long a request waits for its answer. */
  @volatile private var delay: Duration = Duration.ZERO

  server.setExecutor(threads)
  server.createContext("/", (exchange: HttpExchange) => handle(exchange))
  server.start()

  /** Settings that reach this stand-in. */
  def settings(timeout: Duration = Duration.ofSeconds(5)): SharedEditingSettings =
    new SharedEditingSettings(s"http://127.0.0.1:${server.getAddress.getPort}", timeout)

  /** Answers every request from now on with `status` and `body`, each after `after`. */
  def answers(status: Int, body: String, after: Duration = Duration.ZERO): Unit = {
    answer = (status, body)
    delay = after
  }

  /** What was asked since the last [[reset]], in order. */
  def requests: Seq[Seen] = seen.asScala.toSeq

  def reset(): Unit = {
    answers(StubSharedEditing.Nothing._1, StubSharedEditing.Nothing._2)
    seen.clear()
  }

  def stop(): Unit = {
    server.stop(0)
    threads.shutdownNow()
  }

  private def handle(exchange: HttpExchange): Unit = {
    val headers = exchange.getRequestHeaders
    val address = exchange.getRequestURI
    seen.add(
      Seen(
        exchange.getRequestMethod,
        address.getRawPath,
        Option(address.getRawQuery),
        Option(headers.getFirst("Authorization")),
        Option(headers.getFirst("Content-Type")),
        new String(exchange.getRequestBody.readAllBytes(), UTF_8)
      )
    )
    val (status, body) = answer
    try {
      if (!delay.isZero) Thread.sleep(delay.toMillis)
      val bytes = body.getBytes(UTF_8)
      exchange.getResponseHeaders.set("Content-Type", "application/json")
      exchange.sendResponseHeaders(status, if (bytes.isEmpty) -1 else bytes.length.toLong)
      if (bytes.nonEmpty) exchange.getResponseBody.write(bytes)
    } catch {
      case _: IOException          => () // a request the client gave up on
      case _: InterruptedException => () // the stand-in was stopped while the request waited
    } finally exchange.close()
  }
}

object StubSharedEditing {

  /** What a request is answered with until a test says otherwise. */
  private val Nothing = (500, """{"code":"failed","message":"The test gave no answer."}""")
}
