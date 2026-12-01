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

package org.apache.texera.catalog.external

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import jakarta.ws.rs.core.Response
import jakarta.ws.rs.{BadRequestException, NotFoundException, ServerErrorException}

import java.io.{IOException, InputStream}
import java.net.URI
import java.net.http.{HttpClient, HttpRequest, HttpResponse, HttpTimeoutException}
import java.nio.charset.StandardCharsets.UTF_8
import java.time.Duration
import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * Where the catalog reaches GitHub, and with what.
  *
  * @param apiUrl  GitHub's API
  * @param rawUrl  where GitHub serves the files of a repository at a commit
  * @param token   a token of this deployment's, which GitHub counts its requests against:
  *                without one, GitHub answers a deployment 60 requests an hour
  * @param timeout how long a connection, and then an answer, is waited for
  */
final class GitHubSettings(
    val apiUrl: String,
    val rawUrl: String,
    token: Option[String],
    val timeout: Duration
) {

  /** The header that names this deployment to GitHub's API, when it has a token. */
  private[external] def authorization: Option[String] = token.map("Bearer " + _)

  // Says whether there is a token, never what it is.
  override def toString: String = {
    val tokenIs = if (token.isDefined) "set" else "not set"
    s"GitHubSettings($apiUrl, $rawUrl, token $tokenIs, $timeout)"
  }
}

object GitHubSettings {
  val DefaultApiUrl = "https://api.github.com"
  val DefaultRawUrl = "https://raw.githubusercontent.com"
  val DefaultTimeout: Duration = Duration.ofSeconds(10)

  /**
    * The deployment's: `GITHUB_API_URL`, `GITHUB_RAW_URL` and `GITHUB_TOKEN`, each where it is
    * set, and GitHub's own addresses and no token where it is not.
    */
  def fromEnvironment(environment: Map[String, String] = sys.env): GitHubSettings = {
    def setting(name: String): Option[String] =
      environment.get(name).map(_.trim).filter(_.nonEmpty)
    new GitHubSettings(
      setting("GITHUB_API_URL").getOrElse(DefaultApiUrl).stripSuffix("/"),
      setting("GITHUB_RAW_URL").getOrElse(DefaultRawUrl).stripSuffix("/"),
      setting("GITHUB_TOKEN"),
      DefaultTimeout
    )
  }
}

/**
  * GitHub, as the catalog reads public repositories there: a repository's name and description,
  * the commit a branch or tag is at, the files at a commit, and a file's bytes. A refusal says
  * in plain words what went wrong: a repository or branch GitHub does not have is 404, a
  * repository with nothing to pin is 400, and GitHub not answering, or not as it should, is 502.
  */
final class GitHub(settings: GitHubSettings) {
  import GitHub._

  private val client: HttpClient = HttpClient
    .newBuilder()
    .connectTimeout(settings.timeout)
    .followRedirects(HttpClient.Redirect.NORMAL)
    .build()

  private val json = new ObjectMapper()

  /**
    * The repository `address` names, pinned at the commit its branch is at now: the default
    * branch, unless the address names another branch, a tag or a commit.
    *
    * @throws jakarta.ws.rs.NotFoundException    when GitHub has no public repository there, or
    *                                            the repository has no such branch
    * @throws jakarta.ws.rs.BadRequestException  when the repository has no commit
    * @throws jakarta.ws.rs.ServerErrorException 502, when GitHub cannot be reached or does not
    *                                            answer as it should
    */
  def resolve(address: GitHubAddress): Repository = {
    val about = repositoryAt(address)
    val (revision, ref) =
      if (address.refs.isEmpty)
        commitOf(about.repository, about.defaultBranch)
          .map(_ -> Some(about.defaultBranch))
          .getOrElse(
            throw failed(
              s"GitHub has no commit for the default branch of ${about.repository.name}."
            )
          )
      else
        address.refs.iterator
          .map(ref =>
            commitOf(about.repository, ref).map(sha =>
              sha -> Some(ref).filterNot(isStartOf(sha, _))
            )
          )
          .collectFirst { case Some(found) => found }
          .getOrElse(
            throw new NotFoundException(
              s"${about.repository.owner}/${about.repository.name} has no branch, tag or commit " +
                s"named ${address.refs.head}."
            )
          )
    val (files, truncated) = filesAt(about.repository, revision)
    Repository(
      about.repository.url,
      about.repository.name,
      about.description,
      revision,
      ref,
      files,
      truncated
    )
  }

  /**
    * The first bytes of the file at `path` of the repository at `url`, at `revision`: at most
    * `most` + 1 of them, so that whoever asks sees whether there are more than `most`.
    *
    * @throws jakarta.ws.rs.ServerErrorException 502, when GitHub cannot be reached or does not
    *                                            give the file
    */
  def read(url: String, revision: String, path: String, most: Int): Array[Byte] = {
    val repository = GitHubAddress.parse(url)
    val response = send(
      HttpRequest.newBuilder(
        URI.create(
          s"${settings.rawUrl}/${repository.owner}/${repository.name}/$revision/" +
            GitHubAddress.encoded(path)
        )
      )
    )
    response.statusCode() match {
      case 200 => firstBytes(response, most + 1L)
      case 404 =>
        response.body().close()
        throw failed(
          s"GitHub did not give $path: the repository may have been deleted or made private."
        )
      case _ => throw refusedBy(response)
    }
  }

  /** What GitHub says of the repository `address` names, under the name GitHub gives it. */
  private def repositoryAt(address: GitHubAddress): About = {
    val response = api(s"/repos/${address.owner}/${address.name}", JsonType)
    response.statusCode() match {
      case 200 =>
        val body = jsonOf(response)
        val public = !body.path("private").asBoolean(true) &&
          body.path("visibility").asText("public") == "public"
        // A private repository that the deployment's token reaches is answered as one that is
        // not there, so that nobody learns of it through the catalog.
        if (!public) throw noPublicRepository(address)
        // A renamed repository is answered under its new name.
        val fullName = body.path("full_name").asText("").split('/')
        val repository =
          if (fullName.length == 2 && GitHubAddress.named(fullName(0), fullName(1)))
            GitHubAddress(fullName(0), fullName(1))
          else GitHubAddress(address.owner, address.name)
        About(
          repository,
          Option(body.path("description").asText(null)).map(_.trim).filter(_.nonEmpty),
          Option(body.path("default_branch").asText(null))
            .filter(_.nonEmpty)
            .getOrElse(
              throw failed(s"GitHub did not say the default branch of ${repository.name}.")
            )
        )
      case 404 | 451 =>
        response.body().close()
        throw noPublicRepository(address)
      case _ => throw refusedBy(response)
    }
  }

  /** The commit `ref` is at in `repository`; None when it names no branch, tag or commit there. */
  private def commitOf(repository: GitHubAddress, ref: String): Option[String] = {
    val response = api(
      s"/repos/${repository.owner}/${repository.name}/commits/${GitHubAddress.encoded(ref)}",
      ShaType
    )
    response.statusCode() match {
      case 200 =>
        val sha = new String(firstBytes(response, 1024), UTF_8).trim
        if (!Sha.matches(sha)) throw failed(s"GitHub did not answer with the commit of $ref.")
        Some(sha.toLowerCase)
      case 404 | 422 =>
        response.body().close()
        None
      case 409 =>
        response.body().close()
        throw new BadRequestException(
          s"${repository.owner}/${repository.name} is empty: it has no commit to pin it at."
        )
      case _ => throw refusedBy(response)
    }
  }

  /** The files at `revision`, in the order of their paths, and whether GitHub listed them all. */
  private def filesAt(
      repository: GitHubAddress,
      revision: String
  ): (Seq[Repository.File], Boolean) = {
    val response = api(
      s"/repos/${repository.owner}/${repository.name}/git/trees/$revision?recursive=1",
      JsonType
    )
    if (response.statusCode() != 200) throw refusedBy(response)
    val body = jsonOf(response)
    val entries = body.path("tree")
    if (!entries.isArray) throw failed(s"GitHub did not list the files of ${repository.name}.")
    val files = entries
      .elements()
      .asScala
      .filter(_.path("type").asText() == "blob")
      .map(entry => Repository.File(entry.path("path").asText(""), entry.path("size").asLong(0L)))
      .filter(_.path.nonEmpty)
      .toSeq
      .sortBy(_.path)
    (files, body.path("truncated").asBoolean(false))
  }

  /** A request to GitHub's API, which counts it against the deployment's token if it has one. */
  private def api(path: String, accept: String): HttpResponse[InputStream] = {
    val request =
      HttpRequest.newBuilder(URI.create(settings.apiUrl + path)).header("Accept", accept)
    settings.authorization.foreach(request.header("Authorization", _))
    send(request)
  }

  /** Sends a GET that names this service. A file is fetched without the token: none is needed. */
  private def send(request: HttpRequest.Builder): HttpResponse[InputStream] =
    try client.send(
      request.header("User-Agent", UserAgent).timeout(settings.timeout).GET().build(),
      HttpResponse.BodyHandlers.ofInputStream()
    )
    catch {
      case timedOut: HttpTimeoutException =>
        throw unreachable("it did not answer in time", timedOut)
      case broken: IOException => throw unreachable("the connection failed", broken)
      case interrupted: InterruptedException =>
        Thread.currentThread().interrupt()
        throw unreachable("the request was interrupted", interrupted)
    }

  private def jsonOf(response: HttpResponse[InputStream]): JsonNode = {
    val bytes = firstBytes(response, MostJsonBytes + 1L)
    if (bytes.length > MostJsonBytes) throw failed("GitHub's answer was longer than expected.")
    Try(json.readTree(bytes)).toOption
      .filter(_.isObject)
      .getOrElse(throw failed("GitHub did not answer with the JSON expected."))
  }

  /** At most `most` bytes of the answer's body, which is closed after. */
  private def firstBytes(response: HttpResponse[InputStream], most: Long): Array[Byte] = {
    val body = response.body()
    try body.readNBytes(math.min(most, Int.MaxValue - 8L).toInt)
    catch { case broken: IOException => throw unreachable("its answer broke off", broken) }
    finally body.close()
  }

  private def refusedBy(response: HttpResponse[InputStream]): ServerErrorException = {
    response.body().close()
    val status = response.statusCode()
    val headers = response.headers()
    val exhausted = headers.firstValue("x-ratelimit-remaining").filter(_ == "0").isPresent ||
      headers.firstValue("retry-after").isPresent
    val limited = status == 429 || (status == 403 && exhausted)
    failed(
      if (limited)
        "GitHub turned the request away: this deployment has asked too much of it for now. " +
          "Try again later."
      else if (status == 401) "GitHub did not accept this deployment's token."
      else s"GitHub answered with status $status."
    )
  }

  private def unreachable(why: String, cause: Throwable): ServerErrorException =
    new ServerErrorException(
      s"GitHub could not be reached: $why.",
      Response.Status.BAD_GATEWAY,
      cause
    )

  private def failed(why: String): ServerErrorException =
    new ServerErrorException(why, Response.Status.BAD_GATEWAY)

  private def noPublicRepository(address: GitHubAddress): NotFoundException =
    new NotFoundException(
      s"GitHub has no public repository ${address.owner}/${address.name}. " +
        "Only a public repository can be added."
    )
}

object GitHub {

  /** How this service names itself to GitHub. */
  val UserAgent = "texera-resource-catalog"

  private val JsonType = "application/vnd.github+json"

  /** What GitHub answers a commit's id in, alone, without what the commit changed. */
  private val ShaType = "application/vnd.github.sha"

  /** The most of an answer of GitHub's API that is read: more than a tree of 100,000 files. */
  private val MostJsonBytes = 32 * 1024 * 1024

  private val Sha = "[0-9a-fA-F]{40}|[0-9a-fA-F]{64}".r

  /** A repository under the name GitHub gives it, and what GitHub says of it. */
  private case class About(
      repository: GitHubAddress,
      description: Option[String],
      defaultBranch: String
  )

  /** Whether `ref`, as an address gave it, is the start of the commit `sha`: no branch's name. */
  private def isStartOf(sha: String, ref: String): Boolean =
    ref.length >= 7 && ref.forall(Character.digit(_, 16) >= 0) && sha.startsWith(ref.toLowerCase)

  @volatile private var inUse: GitHub = new GitHub(GitHubSettings.fromEnvironment())

  /** GitHub as this deployment reaches it. */
  def current: GitHub = inUse

  /** Reaches GitHub with `settings` from now on: what a test does to put a stand-in there. */
  def use(settings: GitHubSettings): Unit = inUse = new GitHub(settings)
}
