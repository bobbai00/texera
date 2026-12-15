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

import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayOutputStream, PrintStream}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}

class ConformanceCheckSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var folder: Path = _
  private var elsewhere: Path = _

  override def beforeEach(): Unit = {
    folder = Files.createTempDirectory("file-space-")
    elsewhere = Files.createTempDirectory("file-space-mount-")
  }

  override def afterEach(): Unit = Seq(folder, elsewhere).foreach(TestFolders.remove)

  /** Runs the command, and gives how it ended and the lines it wrote. */
  private def run(arguments: String*): (Int, Seq[String]) = {
    val written = new ByteArrayOutputStream()
    val ended = ConformanceCheck.run(arguments, new PrintStream(written, true, UTF_8))
    (ended, written.toString(UTF_8).linesIterator.toSeq)
  }

  "The conformance check's command" should "end with 0 and say what it found in a folder that conforms" in {
    val (ended, lines) = run(folder.toString)

    ended shouldBe 0
    lines.head shouldBe s"Checking $folder"
    lines should contain("  passed   a hard link in another folder is the same file")
    lines.find(_.contains("one file takes 1,000 hard links")).get should
      fullyMatch regex """  passed   one file takes 1,000 hard links: 1,000 hard links in .+"""
    lines should contain(
      "  skipped  the read-only mount refuses every change: no read-only mount was given"
    )
    lines.last shouldBe
      "The folder can hold the file space, as far as it was checked: 4 checks were skipped."
  }

  it should "end with 1 and say why for a folder that does not conform" in {
    val (ended, lines) = run(folder.resolve("not-there").toString)

    ended shouldBe 1
    lines.find(_.startsWith("  FAILED")).get should
      startWith("  FAILED   a folder can be made in it: NoSuchFileException: ")
    lines.last shouldBe "The folder cannot hold the file space: 1 required check failed."
  }

  it should "check the read-only mount it is given, and mark what is only reported" in {
    // A symbolic link takes every change, which a read-only mount must not.
    val mount = Files.createSymbolicLink(elsewhere.resolve("mount"), folder)

    val (ended, lines) = run(folder.toString, "--read-only", mount.toString, "--seen-within", "5")

    ended shouldBe 1
    lines(1) shouldBe s"  as mounted read-only at $mount"
    lines.find(_.contains("the read-only mount refuses every change")).get should
      startWith("  FAILED   the read-only mount refuses every change: the mount took making a file")
    lines.find(_.contains("fsync of a folder")).get shouldBe
      "  passed   fsync of a folder is accepted (reported, not required)"
    lines.last shouldBe "The folder cannot hold the file space: 1 required check failed."
  }

  it should "ask one file for the hard links it is told to" in {
    val (ended, lines) = run(folder.toString, "--links", "1500")

    ended shouldBe 0
    lines.find(_.contains("one file takes 1,000 hard links")).get should
      include("1,500 hard links in ")
  }

  it should "end with 2 and say how it is used when it is given no folder" in {
    val (ended, lines) = run()

    ended shouldBe 2
    lines.head shouldBe "No folder was given."
    lines(1) should startWith("usage: file-space <folder>")
  }

  it should "end with 2 for an option it does not know" in {
    val (ended, lines) = run(folder.toString, "--fast")

    ended shouldBe 2
    lines.head shouldBe "--fast is not an option."
  }

  it should "end with 2 for an option without its value" in {
    val (ended, lines) = run(folder.toString, "--read-only")

    ended shouldBe 2
    lines.head shouldBe "--read-only needs a value."
  }

  it should "end with 2 for a count or a time that is not a whole number above zero" in {
    run(folder.toString, "--links", "many")._1 shouldBe 2
    run(folder.toString, "--links", "many")._2.head shouldBe
      "--links needs a whole number above zero, not many."
    run(folder.toString, "--links", "0")._1 shouldBe 2
    run(folder.toString, "--seen-within", "-5")._2.head shouldBe
      "--seen-within needs a whole number above zero, not -5."
  }

  it should "end with 2 for a second folder" in {
    val (ended, lines) = run(folder.toString, elsewhere.toString)

    ended shouldBe 2
    lines.head shouldBe s"One folder is checked at a time: $folder, then $elsewhere."
  }

  it should "check nothing when it is used wrongly" in {
    run(folder.toString, "--fast")

    TestFolders.names(folder) shouldBe empty
  }
}
