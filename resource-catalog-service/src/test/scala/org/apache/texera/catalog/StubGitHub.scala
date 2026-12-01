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

import com.fasterxml.jackson.databind.ObjectMapper
import com.sun.net.httpserver.{HttpExchange, HttpServer}
import org.apache.texera.catalog.external.GitHubSettings

import java.io.IOException
import java.net.{InetAddress, InetSocketAddress}
import java.nio.charset.StandardCharsets.{ISO_8859_1, UTF_8}
import java.time.Duration
import java.util.concurrent.{ConcurrentLinkedQueue, ExecutorService, Executors}
import scala.jdk.CollectionConverters._

/**
  * A stand-in for GitHub on this machine: its API under `/api` and the files of repositories at
  * a commit under `/raw`, for the repositories of [[StubGitHub]]. It keeps what each request
  * asked and with which headers.
  */
class StubGitHub {
  import StubGitHub._

  /** A request as the stand-in saw it. */
  case class Seen(
      path: String,
      accept: Option[String],
      userAgent: Option[String],
      authorization: Option[String]
  )

  private val seen = new ConcurrentLinkedQueue[Seen]()
  private val json = new ObjectMapper()
  private val threads: ExecutorService = Executors.newCachedThreadPool()
  private val server: HttpServer =
    HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress, 0), 0)

  /** The commit each branch or tag of brain-tools is at: GitHub's, which moves on. */
  @volatile private var heads: Map[String, String] = BrainTools.heads

  /** Whether the files of repositories are answered with a failure. */
  @volatile var filesFail: Boolean = false

  server.setExecutor(threads)
  server.createContext("/", (exchange: HttpExchange) => handle(exchange))
  server.start()

  private val address = s"http://127.0.0.1:${server.getAddress.getPort}"

  /** Settings that reach this stand-in. */
  def settings(
      token: Option[String] = None,
      timeout: Duration = Duration.ofSeconds(5)
  ): GitHubSettings =
    new GitHubSettings(s"$address/api", s"$address/raw", token, timeout)

  /** What was asked since the last [[forget]], in order. */
  def requests: Seq[Seen] = seen.asScala.toSeq

  def forget(): Unit = seen.clear()

  /** Moves a branch of brain-tools to another commit, as a push does. */
  def push(branch: String, commit: String): Unit = heads = heads.updated(branch, commit)

  def reset(): Unit = {
    heads = BrainTools.heads
    filesFail = false
    forget()
  }

  def stop(): Unit = {
    server.stop(0)
    threads.shutdownNow()
  }

  private def handle(exchange: HttpExchange): Unit = {
    val path = exchange.getRequestURI.getPath
    val headers = exchange.getRequestHeaders
    seen.add(
      Seen(
        path,
        Option(headers.getFirst("Accept")),
        Option(headers.getFirst("User-Agent")),
        Option(headers.getFirst("Authorization"))
      )
    )
    try route(exchange, path.split("/", -1).toList.drop(1))
    catch { case _: IOException => () } // a request the client gave up on
    finally exchange.close()
  }

  private def route(exchange: HttpExchange, segments: List[String]): Unit =
    segments match {
      case "api" :: "repos" :: owner :: name :: Nil => about(exchange, s"$owner/$name")
      case "api" :: "repos" :: owner :: name :: "commits" :: ref if ref.nonEmpty =>
        commit(exchange, s"$owner/$name", ref.mkString("/"))
      case "api" :: "repos" :: owner :: name :: "git" :: "trees" :: commit :: Nil =>
        if (exchange.getRequestURI.getQuery != "recursive=1")
          answer(exchange, 400, """{"message":"Ask for the whole tree."}""")
        else tree(exchange, s"$owner/$name", commit)
      case "raw" :: owner :: name :: commit :: file if file.nonEmpty =>
        raw(exchange, s"$owner/$name", commit, file.mkString("/"))
      case _ => notFound(exchange)
    }

  private def about(exchange: HttpExchange, repository: String): Unit =
    repository.toLowerCase match {
      case "texera-demo/brain-tools" | "texera-demo/old-brain-tools" =>
        // GitHub answers a renamed repository under its new name.
        answer(exchange, 200, repositoryJson("texera-demo/brain-tools", BrainTools.Description))
      case "texera-demo/atlas" => answer(exchange, 200, repositoryJson("texera-demo/atlas", null))
      case "texera-demo/empty" => answer(exchange, 200, repositoryJson("texera-demo/empty", null))
      case "texera-demo/secret-lab" =>
        answer(
          exchange,
          200,
          repositoryJson("texera-demo/secret-lab", "Ours.", visibility = "private")
        )
      case "texera-demo/broken" => answer(exchange, 500, """{"message":"Server Error"}""")
      case "texera-demo/rate-limited" =>
        exchange.getResponseHeaders.set("x-ratelimit-remaining", "0")
        answer(exchange, 403, """{"message":"API rate limit exceeded"}""")
      case "texera-demo/slow" =>
        Thread.sleep(2000)
        answer(exchange, 200, repositoryJson("texera-demo/slow", null))
      case _ => notFound(exchange)
    }

  private def commit(exchange: HttpExchange, repository: String, ref: String): Unit = {
    val accept = Option(exchange.getRequestHeaders.getFirst("Accept"))
    val found = repository.toLowerCase match {
      case "texera-demo/brain-tools" =>
        heads
          .get(ref)
          .orElse(
            Option.when(ref.length >= 7)(BrainTools.trees.keys.find(_.startsWith(ref))).flatten
          )
      case "texera-demo/atlas" => Option.when(ref == "main")(Atlas.Commit)
      case _                   => None
    }
    if (repository.toLowerCase == "texera-demo/empty")
      answer(exchange, 409, """{"message":"Git Repository is empty."}""")
    else
      found match {
        case Some(sha) if accept.contains("application/vnd.github.sha") =>
          answer(exchange, 200, sha, "application/vnd.github.sha")
        case Some(_) => answer(exchange, 415, """{"message":"Ask for the commit's id alone."}""")
        case None    => answer(exchange, 422, s"""{"message":"No commit found for SHA: $ref"}""")
      }
  }

  private def tree(exchange: HttpExchange, repository: String, commit: String): Unit =
    filesOf(repository, commit) match {
      case Some(files) =>
        val body = json.createObjectNode().put("sha", commit)
        val entries = body.putArray("tree")
        // Folders and a submodule are listed beside the files, as GitHub lists them.
        files.keys
          .flatMap(folders)
          .toSeq
          .distinct
          .foreach(folder => entries.addObject().put("path", folder).put("type", "tree"))
        entries.addObject().put("path", "vendor/probe").put("type", "commit")
        files.toSeq.sortBy(_._1).reverse.foreach {
          case (path, bytes) =>
            entries.addObject().put("path", path).put("type", "blob").put("size", bytes.length)
        }
        body.put("truncated", repository.toLowerCase == "texera-demo/atlas")
        answer(exchange, 200, json.writeValueAsString(body))
      case None => notFound(exchange)
    }

  private def raw(exchange: HttpExchange, repository: String, commit: String, path: String): Unit =
    if (filesFail) answer(exchange, 503, "Service Unavailable", "text/plain")
    else
      filesOf(repository, commit).flatMap(_.get(path)) match {
        case Some(bytes) => answer(exchange, 200, bytes, "text/plain; charset=utf-8")
        case None        => answer(exchange, 404, "404: Not Found", "text/plain")
      }

  private def filesOf(repository: String, commit: String): Option[Map[String, Array[Byte]]] =
    repository.toLowerCase match {
      case "texera-demo/brain-tools" => BrainTools.trees.get(commit)
      case "texera-demo/atlas"       => Option.when(commit == Atlas.Commit)(Atlas.files)
      case _                         => None
    }

  private def repositoryJson(
      fullName: String,
      description: String,
      visibility: String = "public"
  ): String = {
    val body = json.createObjectNode()
    body.put("name", fullName.split('/')(1))
    body.put("full_name", fullName)
    body.put("description", description)
    body.put("default_branch", "main")
    body.put("private", visibility != "public")
    body.put("visibility", visibility)
    json.writeValueAsString(body)
  }

  private def notFound(exchange: HttpExchange): Unit =
    answer(exchange, 404, """{"message":"Not Found"}""")

  private def answer(
      exchange: HttpExchange,
      status: Int,
      body: String,
      contentType: String = "application/json"
  ): Unit = answer(exchange, status, body.getBytes(UTF_8), contentType)

  private def answer(
      exchange: HttpExchange,
      status: Int,
      body: Array[Byte],
      contentType: String
  ): Unit = {
    exchange.getResponseHeaders.set("Content-Type", contentType)
    exchange.sendResponseHeaders(status, if (body.isEmpty) -1 else body.length.toLong)
    if (body.nonEmpty) exchange.getResponseBody.write(body)
  }
}

object StubGitHub {

  /** The folders a file is in: `src` and `src/util` for `src/util/io.py`. */
  private def folders(path: String): Seq[String] = {
    val parts = path.split('/').toSeq
    (1 until parts.size).map(parts.take(_).mkString("/"))
  }

  /** texera-demo/brain-tools: a repository with branches, a tag, and files of every sort. */
  object BrainTools {
    val Url = "https://github.com/texera-demo/brain-tools"
    val Description = "Count the neurons in mouse-brain scans."

    /** The commits: main's when a test starts, main's after a push, dev's, and feature/cells'. */
    val Main: String = "a1" * 20
    val Later: String = "b2" * 20
    val Dev: String = "c3" * 20
    val Cells: String = "d4" * 20

    val Readme = "# Brain tools\n\nCount the neurons in a mouse-brain scan.\n"
    val Analysis = "import numpy as np\n\n\ndef count(spots):\n    return len(spots)\n"
    val OddlyNamed = "A file with a space and an umlaut in its name.\n"

    /** More than 256 KiB of text. */
    val Regions: String = "region,neurons\n" + "CA3,3075\n" * 30000

    val main: Map[String, Array[Byte]] = Map(
      "README.md" -> Readme.getBytes(UTF_8),
      "src/analysis.py" -> Analysis.getBytes(UTF_8),
      "src/util/io.py" -> "def load(path):\n    return open(path).read()\n".getBytes(UTF_8),
      "docs/read me ü.md" -> OddlyNamed.getBytes(UTF_8),
      "docs/notes-latin1.txt" -> "Café au lait, from the old lab notes.\n".getBytes(ISO_8859_1),
      "data/scan.bin" -> Array[Byte](-119, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82),
      "data/regions.csv" -> Regions.getBytes(UTF_8)
    )

    val trees: Map[String, Map[String, Array[Byte]]] = Map(
      Main -> main,
      Later -> main.updated("src/analysis.py", "def count(spots):\n    return 0\n".getBytes(UTF_8)),
      Dev -> Map(
        "README.md" -> "# Brain tools, in development\n".getBytes(UTF_8),
        "src/analysis.py" -> "def count(spots):\n    return sum(1 for _ in spots)\n".getBytes(UTF_8)
      ),
      Cells -> Map(
        "README.md" -> Readme.getBytes(UTF_8),
        "src/cells.py" -> "def cells(scan):\n    return []\n".getBytes(UTF_8)
      )
    )

    val heads: Map[String, String] =
      Map("main" -> Main, "dev" -> Dev, "feature/cells" -> Cells, "v1.0" -> Main)
  }

  /** texera-demo/atlas: a repository of which GitHub lists only part of the files. */
  object Atlas {
    val Url = "https://github.com/texera-demo/atlas"
    val Commit: String = "e5" * 20
    val files: Map[String, Array[Byte]] =
      Map("regions/ca3.json" -> "{}".getBytes(UTF_8), "README.md" -> "# Atlas\n".getBytes(UTF_8))
  }
}
