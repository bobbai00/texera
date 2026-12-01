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

package org.apache.texera.web.resource.dashboard

import com.sun.net.httpserver.{HttpExchange, HttpServer}
import org.apache.texera.common.config.StorageConfig
import org.scalatest.Assertions

import java.io.IOException
import java.net.{InetSocketAddress, URI}
import java.nio.charset.StandardCharsets.UTF_8
import java.util.concurrent.{ExecutorService, Executors}

/**
  * A lakeFS that has the repositories it is given, each with one commit of objects of the given
  * sizes, and no other: what `LakeFSStorageClient.retrieveRepositorySize` asks of lakeFS when a
  * search entry is sized.
  *
  * It binds at the endpoint `StorageConfig.lakefsEndpoint` names instead of repointing that
  * endpoint at a port of its own: `LakeFSStorageClient.apiClient` is a `lazy val` that captures the
  * endpoint once per JVM, which the suites of this module share. When something else holds the
  * port, [[start]] answers false and [[requireBound]] cancels the tests that need a size.
  *
  * @param repositories each repository's name, with the sizes of the objects of its one commit
  */
class LakeFSRepositoryStub(repositories: Map[String, Seq[Long]]) {

  val endpoint = new URI(StorageConfig.lakefsEndpoint)

  // Normalised, because the paths below are matched by exact equality and the endpoint is a
  // `var` that tests are expected to override. A configured ".../api/v1/" would otherwise yield
  // "/api/v1//repositories/...", match nothing, and make a test that needs a size fail on a 404
  // rather than cancel.
  private val apiPrefix = endpoint.getPath.stripSuffix("/")

  private val commitId = "c0ffee"

  private val commitListJson =
    s"""{"pagination":{"has_more":false,"next_offset":"","results":1,"max_per_page":1000},
       |"results":[{"id":"$commitId","parents":[],"committer":"tester","message":"m",
       |"creation_date":1700000000,"meta_range_id":"mr"}]}""".stripMargin

  private def objectStats(path: String, sizeBytes: Long): String =
    s"""{"path":"$path","path_type":"object","physical_address":"s3://bucket/$path",
       |"checksum":"chk","mtime":1700000000,"size_bytes":$sizeBytes}""".stripMargin

  private def objectPageJson(sizes: Seq[Long]): String = {
    val objects = sizes.zipWithIndex
      .map { case (size, i) => objectStats(s"object-$i.csv", size) }
      .mkString(",")
    s"""{"pagination":{"has_more":false,"next_offset":"","results":${sizes.size},"max_per_page":1000},
       |"results":[$objects]}""".stripMargin
  }

  private var server: HttpServer = _
  private var pool: ExecutorService = _
  private var isBound = false

  /** Whether [[start]] holds the endpoint's port. */
  def bound: Boolean = isBound

  /** Serves the repositories. @return whether it holds the endpoint's port */
  def start(): Boolean = {
    try {
      server = HttpServer.create(new InetSocketAddress(endpoint.getHost, endpoint.getPort), 0)
      server.createContext("/", (exchange: HttpExchange) => handle(exchange))
      pool = Executors.newFixedThreadPool(2)
      server.setExecutor(pool)
      server.start()
      isBound = true
    } catch {
      case _: IOException => isBound = false
    }
    isBound
  }

  def stop(): Unit =
    try {
      if (server != null) server.stop(0)
    } finally {
      if (pool != null) pool.shutdownNow()
    }

  /** Cancels the calling test when the port was held by something else. */
  def requireBound(): Unit =
    if (!isBound) {
      Assertions.cancel(
        s"another process holds ${endpoint.getHost}:${endpoint.getPort}, " +
          s"the endpoint StorageConfig.lakefsEndpoint names; cannot serve a lakeFS size here"
      )
    }

  private def respond(exchange: HttpExchange, status: Int, body: String): Unit = {
    val bytes = body.getBytes(UTF_8)
    exchange.getResponseHeaders.set("Content-Type", "application/json")
    exchange.sendResponseHeaders(status, bytes.length.toLong)
    exchange.getResponseBody.write(bytes)
  }

  private def handle(exchange: HttpExchange): Unit =
    try {
      exchange.getRequestBody.readAllBytes()
      val path = exchange.getRequestURI.getPath
      val answer = repositories.collectFirst {
        case (name, _) if path == s"$apiPrefix/repositories/$name/refs/main/commits" =>
          commitListJson
        case (name, sizes) if path == s"$apiPrefix/repositories/$name/refs/$commitId/objects/ls" =>
          objectPageJson(sizes)
      }
      answer match {
        case Some(body) => respond(exchange, 200, body)
        // Every other path, any other repository's included, is a repository lakeFS does not have.
        case None => respond(exchange, 404, """{"message":"repository not found"}""")
      }
    } finally exchange.close()
}
