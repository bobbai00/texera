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
package org.apache.texera.common.python

import java.nio.charset.StandardCharsets
import java.security.MessageDigest
import java.util.Locale
import scala.util.matching.Regex

/**
  * What an environment may ask pip for: one requirement per line, each a package name with an
  * optional version bound.
  *
  * `canonicalLines` checks what a user writes; `validateLine` checks a line that arrives from
  * elsewhere, before pip reads it. Only a package name and a plain version bound get through, so
  * nothing a user writes reaches pip as an option (`-r`, `--index-url`), a URL or a path
  * (`pkg @ https://…`), an environment marker (`;`), a list of bounds (`,`) or an extra
  * (`pkg[extra]`).
  *
  * The canonical form of a list is one `<normalized name><spec>` line per distinct requirement,
  * sorted; a package listed under two spellings with different bounds gives one line per bound.
  * Its digest names the list: two lists that ask for the same packages, in any order or spelling
  * of their names, have one digest.
  */
object PythonRequirements {

  /** The most requirements one list may hold. */
  val MaxRequirements = 200

  private val MaxPackageNameLength = 128
  private val PackageName: Regex = "[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?".r
  private val Version: Regex = "[A-Za-z0-9][A-Za-z0-9.+!*_-]{0,63}".r
  private val Operators = Seq("==", ">=", "<=")
  private val NameSeparators: Regex = "[-_.]+".r

  /** What is wrong with one part of a requirement: the part, as a message names it, and why. */
  private final case class Problem(part: String, reason: String)

  /** The PEP 503 form of a package name: lowercase, each run of '-', '_' and '.' one '-'. */
  def normalizePackageName(name: String): String =
    NameSeparators.replaceAllIn(name, "-").toLowerCase(Locale.ROOT)

  /**
    * The canonical lines of a list of requirements, as a user writes them, or why pip may not
    * read them.
    *
    * @param lines one requirement each: a package name, then nothing or `==V`, `>=V` or `<=V`
    *              (`Pillow>=10`). Spaces around a line are left out, and a line that is empty
    *              after that is no requirement. A null list holds none.
    * @return the canonical lines; or what is wrong with the first line, in the order given, that
    *         breaks the grammar
    */
  def canonicalLines(lines: Seq[String]): Either[String, Seq[String]] = {
    val written = Option(lines).getOrElse(Seq.empty).map(line => Option(line).getOrElse("").trim)
    val requirements = written.filter(_.nonEmpty)
    if (requirements.size > MaxRequirements)
      Left(
        s"An environment adds at most $MaxRequirements packages; this one adds ${requirements.size}."
      )
    else
      requirements
        .foldLeft[Either[Problem, Vector[String]]](Right(Vector.empty)) {
          case (Right(found), line) =>
            val (name, spec) = split(line)
            requirementLine(name, spec).map(found :+ _)
          case (problem, _) => problem
        }
        .map(_.distinct.sorted)
        .left
        .map(problem => s"${problem.part} is not valid: ${problem.reason}.")
  }

  /** The lowercase hex SHA-256 of `lines` joined by '\n': the name of a canonical list. */
  def digest(lines: Seq[String]): String =
    MessageDigest
      .getInstance("SHA-256")
      .digest(lines.mkString("\n").getBytes(StandardCharsets.UTF_8))
      .map(byte => f"${byte & 0xff}%02x")
      .mkString

  /**
    * `line` if it is a canonical requirement line, as `canonicalLines` writes them: a normalized
    * package name, then nothing or `==V`, `>=V` or `<=V`.
    */
  def validateLine(line: String): Either[String, String] =
    if (line == null || line.isEmpty) Left("A requirement line is empty.")
    else {
      val (name, spec) = split(line)
      requirementLine(name, spec) match {
        case Left(problem) =>
          Left(s"Requirement line ${shown(line)} is not valid: ${problem.reason}.")
        case Right(canonical) if canonical != line =>
          Left(
            s"Requirement line ${shown(line)} is not in canonical form; expected ${shown(canonical)}."
          )
        case Right(_) => Right(line)
      }
    }

  /** The package name a canonical line asks for: the line up to its version bound. */
  def packageOf(line: String): String = split(line)._1

  /** A line's package name and its version bound, which starts at the first comparison sign. */
  private def split(line: String): (String, String) = {
    val specStart = line.indexWhere(c => "=<>~!".indexOf(c.toInt) >= 0)
    if (specStart < 0) (line, "") else line.splitAt(specStart)
  }

  private def requirementLine(name: String, spec: String): Either[Problem, String] =
    for {
      _ <- validatePackageName(name)
      _ <- validateSpec(name, spec)
    } yield normalizePackageName(name) + spec

  private def validatePackageName(name: String): Either[Problem, Unit] = {
    def invalid(reason: String) = Left(Problem(s"Package ${shown(name)}", reason))
    if (name == null || name.isEmpty) invalid("the name is empty")
    else
      refusal(name) match {
        case Some(reason) => invalid(reason)
        case None if name.length > MaxPackageNameLength =>
          invalid(s"a package name has at most $MaxPackageNameLength characters")
        case None if !PackageName.matches(name) =>
          invalid(
            "a package name has letters, digits, '.', '_' or '-', and starts and ends with a " +
              "letter or digit"
          )
        case None => Right(())
      }
  }

  private def validateSpec(packageName: String, spec: String): Either[Problem, Unit] = {
    def invalid(reason: String) =
      Left(Problem(s"Version ${shown(spec)} of package ${shown(packageName)}", reason))
    if (spec.isEmpty) Right(())
    else
      refusal(spec) match {
        case Some(reason) => invalid(reason)
        case None =>
          Operators.find(op => spec.startsWith(op)) match {
            case None => invalid("a version bound starts with ==, >= or <=")
            case Some(op) if !Version.matches(spec.substring(op.length)) =>
              invalid(
                s"the version after $op has up to 64 letters, digits, '.', '+', '!', '*', '_' " +
                  "or '-', and starts with a letter or digit"
              )
            case Some(_) => Right(())
          }
      }
  }

  /**
    * Why pip would read `text` as more than a package name or a version bound, if it would: a
    * leading '-' is an option, whitespace ends the requirement, ',' joins bounds, ';' starts a
    * marker, '@', '/' and ':' make a URL or a path, and '[' starts an extra.
    */
  private def refusal(text: String): Option[String] =
    if (text.startsWith("-")) Some("it starts with '-'")
    else
      text.collectFirst {
        case c if Character.isWhitespace(c)          => "it contains whitespace"
        case c @ (',' | ';' | '@' | '/' | ':' | '[') => s"it contains '$c'"
      }

  /** `text` quoted for a message: control characters escaped, and cut after 64 characters. */
  private def shown(text: String): String = {
    val visible = Option(text).getOrElse("").flatMap {
      case c if Character.isISOControl(c) => "\\" + "u%04x".format(c.toInt)
      case c                              => c.toString
    }
    "\"" + (if (visible.length > 64) visible.take(64) + "…" else visible) + "\""
  }
}
