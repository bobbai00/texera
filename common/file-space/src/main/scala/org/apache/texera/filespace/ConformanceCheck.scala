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

package org.apache.texera.filespace

import org.apache.texera.filespace.Conformance.Settings
import org.apache.texera.filespace.Result.{Failed, Passed, Skipped}

import java.io.PrintStream
import java.nio.file.{Path, Paths}
import scala.annotation.tailrec
import scala.concurrent.duration._

/**
  * The conformance check as a command: `file-space <folder>`. It is how a deployment finds out
  * whether a filesystem can hold the file space before it is given one, on each machine and
  * through each mount that will reach it.
  */
object ConformanceCheck {

  private val ReadOnly = "--read-only"
  private val LinksAsked = "--links"
  private val SeenWithin = "--seen-within"
  private val Options = Set(ReadOnly, LinksAsked, SeenWithin)

  private val Usage =
    s"""usage: file-space <folder> [$ReadOnly <mount>] [$LinksAsked <count>] [$SeenWithin <seconds>]
       |  <folder>                 the folder to check: where the file space is, or will be
       |  $ReadOnly <mount>      the same folder as a unit sees it: mounted a second time, read-only
       |  $LinksAsked <count>          how many hard links to ask one file to take, to find where the
       |                           filesystem stops (${Conformance.LinksNeeded}: what the file space needs)
       |  $SeenWithin <seconds>  how late the read-only mount may show a change (90)
       |Ends with 0 when the folder can hold the file space, with 1 when it cannot, and with 2 when
       |the command was used wrongly.""".stripMargin

  def main(arguments: Array[String]): Unit = sys.exit(run(arguments.toSeq, System.out))

  /** Checks the folder the arguments name, writes what was found, and gives the exit code. */
  def run(arguments: Seq[String], out: PrintStream): Int =
    asked(arguments) match {
      case Left(wrong) =>
        out.println(wrong)
        out.println(Usage)
        2
      case Right((folder, readOnly, settings)) =>
        out.println(s"Checking $folder")
        readOnly.foreach(mount => out.println(s"  as mounted read-only at $mount"))
        val report = Conformance.check(folder, readOnly, settings)
        report.findings.foreach(finding => out.println(line(finding)))
        out.println(verdict(report))
        if (report.conforms) 0 else 1
    }

  /** The folder, its read-only mount and the settings the arguments ask for, or what is wrong. */
  private def asked(arguments: Seq[String]): Either[String, (Path, Option[Path], Settings)] = {
    @tailrec def read(
        rest: List[String],
        folders: Vector[String],
        options: Map[String, String]
    ): Either[String, (Vector[String], Map[String, String])] =
      rest match {
        case Nil => Right((folders, options))
        case option :: _ if option.startsWith("--") && !Options.contains(option) =>
          Left(s"$option is not an option.")
        case option :: value :: more if option.startsWith("--") =>
          read(more, folders, options + (option -> value))
        case option :: Nil if option.startsWith("--") => Left(s"$option needs a value.")
        case folder :: more                           => read(more, folders :+ folder, options)
      }

    def number(options: Map[String, String], option: String, otherwise: Int): Either[String, Int] =
      options.get(option) match {
        case None => Right(otherwise)
        case Some(text) =>
          text.toIntOption
            .filter(_ > 0)
            .toRight(s"$option needs a whole number above zero, not $text.")
      }

    read(arguments.toList, Vector.empty, Map.empty).flatMap {
      case (folders, options) =>
        val defaults = Settings()
        for {
          folder <- folders match {
            case Vector(one) => Right(one)
            case Vector()    => Left("No folder was given.")
            case several =>
              Left(s"One folder is checked at a time: ${several.mkString(", then ")}.")
          }
          links <- number(options, LinksAsked, defaults.links)
          seconds <- number(options, SeenWithin, defaults.seenWithin.toSeconds.toInt)
        } yield (
          Paths.get(folder),
          options.get(ReadOnly).map(Paths.get(_)),
          defaults.copy(links = links, seenWithin = seconds.seconds)
        )
    }
  }

  private def line(finding: Finding): String = {
    val says = finding.check.says
    val reported = if (finding.check.required) "" else " (reported, not required)"
    finding.result match {
      case Passed => s"  passed   $says${finding.measured.map(": " + _).getOrElse("")}$reported"
      case Failed(why) =>
        s"  ${if (finding.check.required) "FAILED" else "failed"}   $says: $why$reported"
      case Skipped(why) => s"  skipped  $says: $why"
    }
  }

  private def verdict(report: Report): String = {
    val failed = report.failed.size
    val skipped = report.findings.count(_.result.isInstanceOf[Skipped])
    if (failed > 0)
      s"The folder cannot hold the file space: $failed required ${plural(failed, "check")} failed."
    else if (skipped > 0)
      "The folder can hold the file space, as far as it was checked: " +
        s"$skipped ${plural(skipped, "check")} ${if (skipped == 1) "was" else "were"} skipped."
    else "The folder can hold the file space."
  }

  private def plural(count: Int, word: String): String = if (count == 1) word else s"${word}s"
}
