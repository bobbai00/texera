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

package org.apache.texera.amber.core.executor

import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.FileNotFoundException
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}
import java.time.Duration
import java.util.concurrent.{Executors, TimeUnit}
import scala.jdk.StreamConverters._

class ExecutorInputsSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  // What stands in for the folder a computing unit mounts: mounts/<unit> of the file space.
  private var folder: Path = _

  override protected def beforeEach(): Unit =
    folder = Files.createTempDirectory("texera-unit-folder-")

  override protected def afterEach(): Unit = {
    val all = Files.walk(folder).toScala(Seq)
    all.reverse.foreach(Files.delete)
  }

  /** Puts `said` at `place` in the unit's folder, as an attach puts a file there. */
  private def give(place: String, said: String): Path = {
    val file = place.split("/").foldLeft(folder)(_.resolve(_))
    Files.createDirectories(file.getParent)
    Files.write(file, said.getBytes(UTF_8))
  }

  private def inputs(waitsFor: Duration, files: InputFile*): ExecutorInputs =
    new ExecutorInputs(OperatorInputs(files = files), Some(folder), waitsFor)

  private val NoWait = Duration.ZERO

  "ExecutorInputs" should "open a file by the name the executor knows it by, at its place in the unit's folder" in {
    give("datasets/7/3/a.csv", "x")
    val there = give("datasets/7/3/raw/b.csv", "id,name")
    val handed = inputs(
      NoWait,
      InputFile("/dataset/a@x.io/ds/v3/a.csv", "datasets/7/3/a.csv"),
      InputFile("/dataset/a@x.io/ds/v3/raw/b.csv", "datasets/7/3/raw/b.csv")
    )

    handed.hasFile("/dataset/a@x.io/ds/v3/raw/b.csv") shouldBe true
    val document = handed.open("/dataset/a@x.io/ds/v3/raw/b.csv")
    new String(document.asInputStream().readAllBytes(), UTF_8) shouldBe "id,name"
    // The file itself: nothing is copied for a reader that needs a file.
    document.asFile().toPath shouldBe there
    document.getURI shouldBe there.toUri
  }

  it should "open a model's file, and a file whose names need no encoding to be a path" in {
    give("models/4/12/weights/model.pt", "w")
    give("datasets/7/3/my folder/100%25 a+b ü.csv", "odd")
    val handed = inputs(
      NoWait,
      InputFile("m", "models/4/12/weights/model.pt"),
      InputFile("odd", "datasets/7/3/my folder/100%25 a+b ü.csv")
    )

    new String(handed.open("m").asInputStream().readAllBytes(), UTF_8) shouldBe "w"
    new String(handed.open("odd").asInputStream().readAllBytes(), UTF_8) shouldBe "odd"
  }

  it should "refuse a file the plan does not give the operator" in {
    give("datasets/7/3/other.csv", "x")
    val handed = inputs(NoWait, InputFile("a.csv", "datasets/7/3/a.csv"))

    handed.hasFile("other.csv") shouldBe false
    // Not by its place either: an executor names a file as its plan does.
    handed.hasFile("datasets/7/3/other.csv") shouldBe false
    intercept[IllegalStateException](handed.open("other.csv")).getMessage shouldBe
      "The operator's plan gives it no file other.csv: the plan was not made to run."
    intercept[IllegalStateException](ExecutorInputs.none.open("a.csv")).getMessage shouldBe
      "The operator's plan gives it no file a.csv: the plan was not made to run."
  }

  it should "read nothing outside the unit's folder, whatever a plan gives as a file's place" in {
    val outside = Files.createTempFile("texera-outside-", ".txt")
    try {
      Files.write(outside, "secret".getBytes(UTF_8))
      val up = folder.relativize(outside).toString
      for (
        place <- Seq(
          outside.toString,
          s"datasets/7/3/$up",
          "datasets/7/3/../../../../etc/passwd",
          "datasets/7/3/a/../b",
          "datasets/7/3//a",
          "datasets/7/3/",
          "datasets/7/3",
          "datasets/0/3/a",
          "environments/7/3/a",
          "mounts/7/3/a",
          "/datasets/7/3/a",
          ""
        )
      ) withClue(place) {
        val refused =
          intercept[IllegalArgumentException](inputs(NoWait, InputFile("f", place)).open("f"))
        refused.getMessage shouldBe
          s"Refusing to read f: '$place' is not the place of a file of a dataset or of a model " +
            "in the file space."
      }
    } finally Files.delete(outside)
  }

  it should "not follow a link out of the unit's folder, nor take a folder for a file" in {
    val outside = Files.createTempFile("texera-outside-", ".txt")
    try {
      Files.write(outside, "secret".getBytes(UTF_8))
      Files.createDirectories(folder.resolve("datasets/7/3/sub"))
      Files.createSymbolicLink(folder.resolve("datasets/7/3/a.csv"), outside)
      val handed = inputs(
        NoWait,
        InputFile("a.csv", "datasets/7/3/a.csv"),
        InputFile("sub", "datasets/7/3/sub")
      )

      // What an attach puts in the folder is the file itself, by a hard link.
      intercept[FileNotFoundException](handed.open("a.csv"))
      intercept[FileNotFoundException](handed.open("sub"))
    } finally Files.delete(outside)
  }

  it should "say that the unit was not given a file that is not in its folder" in {
    give("datasets/7/3/b.csv", "x")
    val missing =
      intercept[FileNotFoundException](
        inputs(NoWait, InputFile("/dataset/a@x.io/ds/v3/a.csv", "datasets/7/3/a.csv"))
          .open("/dataset/a@x.io/ds/v3/a.csv")
      )
    missing.getMessage shouldBe
      "/dataset/a@x.io/ds/v3/a.csv is not in this computing unit's folder of the file space " +
        "(datasets/7/3/a.csv): the unit was not given it, or what gave it was taken back. Run " +
        "the workflow again."
  }

  it should "say that a unit has no folder, where it has none or where it is not mounted" in {
    val file = InputFile("a.csv", "datasets/7/3/a.csv")
    intercept[IllegalStateException](
      new ExecutorInputs(OperatorInputs(files = Seq(file)), None, NoWait).open("a.csv")
    ).getMessage shouldBe
      "This computing unit has no folder of the file space, so it cannot read a.csv."

    val nowhere = folder.resolve("not-mounted")
    intercept[FileNotFoundException](
      new ExecutorInputs(OperatorInputs(files = Seq(file)), Some(nowhere), NoWait).open("a.csv")
    ).getMessage shouldBe
      s"This computing unit's folder of the file space is not at $nowhere, so it cannot read " +
        "a.csv."
  }

  it should "wait for a file that shows a moment late, as on a network filesystem" in {
    val later = Executors.newSingleThreadScheduledExecutor()
    try {
      later.schedule(
        (() => give("datasets/7/3/late.csv", "late")): Runnable,
        300,
        TimeUnit.MILLISECONDS
      )
      val started = System.nanoTime()
      val document =
        inputs(Duration.ofSeconds(20), InputFile("late.csv", "datasets/7/3/late.csv"))
          .open("late.csv")
      val waited = Duration.ofNanos(System.nanoTime() - started)

      new String(document.asInputStream().readAllBytes(), UTF_8) shouldBe "late"
      // It waited for the file, and no longer than the file took.
      waited.toMillis should be >= 250L
      waited.toMillis should be < 10000L
    } finally later.shutdownNow()
  }

  it should "wait no longer than it is told to, and not at all for a file that is there" in {
    give("datasets/7/3/a.csv", "x")
    val handed = inputs(
      Duration.ofMillis(400),
      InputFile("a.csv", "datasets/7/3/a.csv"),
      InputFile("never.csv", "datasets/7/3/never.csv")
    )

    val started = System.nanoTime()
    handed.open("a.csv")
    Duration.ofNanos(System.nanoTime() - started).toMillis should be < 350L

    val before = System.nanoTime()
    intercept[FileNotFoundException](handed.open("never.csv"))
    val waited = Duration.ofNanos(System.nanoTime() - before).toMillis
    waited should be >= 350L
    waited should be < 5000L
  }

  it should "give the listing and the column limit the plan states, or none" in {
    val handed = new ExecutorInputs(
      OperatorInputs(
        listing =
          Some(FileListing(Seq("/dataset/a@x.io/ds/v1/b.txt", "/dataset/a@x.io/ds/v1/a.txt"))),
        csvParserMaxColumns = Some(731)
      ),
      None
    )

    handed.listing shouldBe Some(Seq("/dataset/a@x.io/ds/v1/b.txt", "/dataset/a@x.io/ds/v1/a.txt"))
    handed.csvParserMaxColumns shouldBe Some(731)
    // A version that holds no file is listed all the same.
    new ExecutorInputs(
      OperatorInputs(listing = Some(FileListing())),
      None
    ).listing shouldBe Some(Seq.empty)
    ExecutorInputs.none.listing shouldBe None
    ExecutorInputs.none.csvParserMaxColumns shouldBe None
    ExecutorInputs.none.hasFile("a.csv") shouldBe false
  }

  "ExecutorInputs.mountedAt" should "read in the folder a worker is told the unit has its own at, and nowhere when it is told none" in {
    give("datasets/7/3/a.csv", "x")
    val read = OperatorInputs(files = Seq(InputFile("a.csv", "datasets/7/3/a.csv")))

    val handed = ExecutorInputs.mountedAt(read, folder.toString)

    new String(handed.open("a.csv").asInputStream().readAllBytes(), UTF_8) shouldBe "x"
    handed.open("a.csv").asFile().toPath shouldBe folder.resolve("datasets/7/3/a.csv")
    // A worker of a unit that has no folder is told an empty one.
    Seq("", null).foreach { none =>
      intercept[IllegalStateException](
        ExecutorInputs.mountedAt(read, none).open("a.csv")
      ).getMessage shouldBe
        "This computing unit has no folder of the file space, so it cannot read a.csv."
    }
  }

  "An input file" should "say its name and its place, which is no secret" in {
    InputFile("a.csv", "datasets/7/3/a.csv").toString shouldBe
      "InputFile(a.csv,datasets/7/3/a.csv)"
  }
}
