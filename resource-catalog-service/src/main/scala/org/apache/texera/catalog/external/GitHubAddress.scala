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

import jakarta.ws.rs.BadRequestException

import java.net.{URLDecoder, URLEncoder}
import java.nio.charset.StandardCharsets.UTF_8

/**
  * A repository on GitHub as an address names it: https://github.com/<owner>/<name>, or the
  * address of a branch, folder or file in it.
  *
  * @param refPath    what follows `tree/` or `blob/` in the address of a branch, folder or file:
  *                   a branch, tag or commit and then a path in it, one segment each. Which of
  *                   the segments name the branch only GitHub can say, since a branch's name may
  *                   hold a slash (`feature/cells`).
  * @param endsInFile whether the address is a file's (`blob/`), whose last segment is never part
  *                   of the branch's name
  */
final case class GitHubAddress(
    owner: String,
    name: String,
    refPath: Seq[String] = Seq.empty,
    endsInFile: Boolean = false
) {

  /** The repository's own address, without what picks a branch in it. */
  def url: String = s"https://github.com/$owner/$name"

  /** The branches, tags or commits the address may name, the shortest first. */
  def refs: Seq[String] = {
    val most =
      math.min(if (endsInFile) refPath.size - 1 else refPath.size, GitHubAddress.MostRefSegments)
    (1 to most).map(refPath.take(_).mkString("/"))
  }
}

object GitHubAddress {

  /** How many segments of an address may be a branch's name: a bound on what GitHub is asked. */
  val MostRefSegments = 10

  private val Address = """(?i)(?:https?://)?(?:www\.)?github\.com(/[^?#]*)?(?:[?#].*)?""".r
  private val Owner = "[A-Za-z0-9][A-Za-z0-9-]{0,38}".r
  private val Name = "[A-Za-z0-9._-]{1,100}".r

  /**
    * The repository `text` names: https://github.com/<owner>/<name>, with or without `.git` or a
    * slash at the end, over http or https, with or without `www.`; or the address of a branch,
    * folder or file in it (`/tree/<branch>[/<folder>]`, `/blob/<branch>/<file>`). What follows
    * `?` or `#` is not part of it.
    *
    * @throws jakarta.ws.rs.BadRequestException when it is not such an address
    */
  def parse(text: String): GitHubAddress = {
    val typed = Option(text).map(_.trim).getOrElse("")
    if (typed.isEmpty)
      throw new BadRequestException(
        "Give the address of a repository on GitHub, such as https://github.com/apache/texera."
      )
    def refused =
      new BadRequestException(
        s"${quoted(typed)} is not the address of a repository on GitHub. Give one such as " +
          "https://github.com/apache/texera, or the address of a branch, folder or file in it."
      )
    val segments = typed match {
      case Address(path) => Option(path).getOrElse("").split('/').filter(_.nonEmpty).toSeq
      case _             => throw refused
    }
    segments match {
      case owner +: repository +: rest =>
        val name = repository.replaceFirst("(?i)\\.git$", "")
        if (!named(owner, name)) throw refused
        rest match {
          case Seq()                                 => GitHubAddress(owner, name)
          case "tree" +: refPath if refPath.nonEmpty => GitHubAddress(owner, name, decoded(refPath))
          case "blob" +: refPath if refPath.size >= 2 =>
            GitHubAddress(owner, name, decoded(refPath), endsInFile = true)
          case _ => throw refused
        }
      case _ => throw refused
    }
  }

  /** Whether `owner` and `name` are names GitHub gives an account and a repository. */
  def named(owner: String, name: String): Boolean =
    Owner.matches(owner) && Name.matches(name) && name != "." && name != ".."

  /** `path`, its segments encoded for the path of a URL. */
  def encoded(path: String): String =
    path.split("/", -1).map(URLEncoder.encode(_, UTF_8).replace("+", "%20")).mkString("/")

  /** The segments of an address as they are named: `%20` is a space; a `+` is a `+`. */
  private def decoded(segments: Seq[String]): Seq[String] =
    try segments.map(segment => URLDecoder.decode(segment.replace("+", "%2B"), UTF_8))
    catch {
      case _: IllegalArgumentException =>
        throw new BadRequestException("The address holds a % that does not start an escape.")
    }

  /** What a person gave, short enough to say back to them. */
  private def quoted(text: String): String = {
    val shown = if (text.length > 200) text.take(200) + "…" else text
    "\"" + shown + "\""
  }
}
