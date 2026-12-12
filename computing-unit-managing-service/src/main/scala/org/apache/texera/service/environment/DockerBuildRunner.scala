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

package org.apache.texera.service.environment

import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.time.Duration

/**
  * Runs builds in the environment builder's service (environment-builder/serve.py), which the
  * Docker stack runs beside this one: the manager has no Docker client to start containers with.
  *
  * @param url where the service is, such as http://texera-environment-builder:8090
  */
class DockerBuildRunner(
    url: String,
    http: HttpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build()
) extends BuildRunner {
  private val builds = url.trim.stripSuffix("/") + "/builds"

  override def start(task: BuildTask): Unit = {
    val body = BuildTask.Json.createObjectNode()
    body.put("id", task.name)
    body.set("spec", task.spec)
    val response = send(
      HttpRequest
        .newBuilder(URI.create(builds))
        .header("Content-Type", "application/json")
        .POST(HttpRequest.BodyPublishers.ofString(BuildTask.Json.writeValueAsString(body)))
    )
    if (response.statusCode / 100 != 2)
      throw new IllegalStateException(
        s"The environment builder answered ${response.statusCode}: ${response.body}"
      )
  }

  override def state(bid: Int, attempt: Int): RunState = {
    val response = send(
      HttpRequest.newBuilder(URI.create(s"$builds/${BuildTask.nameOf(bid, attempt)}"))
    )
    response.statusCode match {
      case 404                     => RunState.Absent
      case code if code / 100 == 2 => DockerBuildRunner.stateOf(response.body)
      case code =>
        throw new IllegalStateException(s"The environment builder answered $code: ${response.body}")
    }
  }

  override def release(bid: Int, attempt: Int): Unit = {
    val response = send(
      HttpRequest.newBuilder(URI.create(s"$builds/${BuildTask.nameOf(bid, attempt)}")).DELETE()
    )
    if (response.statusCode / 100 != 2 && response.statusCode != 404)
      throw new IllegalStateException(
        s"The environment builder answered ${response.statusCode}: ${response.body}"
      )
  }

  private def send(request: HttpRequest.Builder): HttpResponse[String] =
    http.send(request.timeout(Duration.ofSeconds(30)).build(), HttpResponse.BodyHandlers.ofString())
}

object DockerBuildRunner {

  /** The state a build's entry in the service says. */
  private[environment] def stateOf(body: String): RunState = {
    val node = BuildTask.Json.readTree(body)
    Option(node.get("state")).map(_.asText).getOrElse("") match {
      case "QUEUED" | "RUNNING" => RunState.Running
      case "SUCCEEDED" =>
        BuildResult
          .of(node.path("result"))
          .fold(
            missing => RunState.Failed(s"The builder's result has $missing."),
            RunState.Succeeded
          )
      case "FAILED" =>
        RunState.Failed(
          Option(node.get("error"))
            .map(_.asText)
            .filter(_.nonEmpty)
            .getOrElse("The build failed, and the builder did not say why.")
        )
      case other => throw new IllegalStateException(s"The environment builder says '$other'.")
    }
  }
}
