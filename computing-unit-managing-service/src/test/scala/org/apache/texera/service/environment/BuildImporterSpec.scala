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

import org.apache.texera.amber.core.workflow.EnvironmentBuildManifest.{Failed, Made}
import org.apache.texera.filespace.{FileSpace, FileSpaceException, Folders}
import org.apache.texera.service.environment.BuildArchiveFixture._
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.{ByteArrayInputStream, IOException, InputStream}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.PosixFilePermissions
import java.nio.file.{Files, Path}
import scala.collection.mutable

class BuildImporterSpec extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private val Key = "0d5296eb4f9a" + "0" * 52
  private val Place = "1/1/cpu-x86_64-0d5296eb4f9a"
  private val Folder = "cpu-x86_64-0d5296eb4f9a"

  private var root: Path = _
  private var space: FileSpace = _
  private var importer: BuildImporter = _

  // The bucket of builds: the archive of each, by its key, and how often each was opened.
  private val bucket = mutable.Map.empty[String, Array[Byte]]
  private val opened = mutable.ArrayBuffer.empty[String]
  // How a build's archive is opened, for a store that fails: the bucket's own by default.
  private var open: String => InputStream = _

  override def beforeEach(): Unit = {
    root = Files.createTempDirectory("build-importer-")
    space = FileSpace.open(root)
    bucket.clear()
    opened.clear()
    open = key => new ByteArrayInputStream(bucket(key))
    importer = new BuildImporter(
      space,
      (buildKey: String) => {
        opened += buildKey
        open(buildKey)
      }
    )
  }

  override def afterEach(): Unit = Folders.remove(root)

  private def build: Path = space.environments.resolve(Place)
  private def manifest: Path = space.environments.resolve(s"$Place.json")
  private def text(path: Path): String = new String(Files.readAllBytes(path), UTF_8)
  private def mode(path: Path): String =
    PosixFilePermissions.toString(Files.getPosixFilePermissions(path))

  /** Puts the archive of the build in the bucket, and gives what its builder says of it. */
  private def uploaded(archive: Array[Byte] = archiveOf(Place, filesOf(Place))): BuildResult = {
    bucket(Key) = archive
    resultOf(archive)
  }

  // Nothing of the build is where a unit would run it, and nothing is left in staging.
  private def nothingToRun(): Unit = {
    Files.exists(build) shouldBe false
    Folders.names(space.staging) shouldBe empty
  }

  "An import" should "unpack the build at its place, and say last that it is made" in {
    val made = uploaded()

    importer.importBuild(Key, Place, made) shouldBe
      Made(made.sha256, made.bytes, "3.12.11", Seq("numpy==2.1.0"))

    text(build.resolve("venv/pyvenv.cfg")) shouldBe s"made at $Place\n"
    importer.manifestAt(Place) shouldBe
      Some(Made(made.sha256, made.bytes, "3.12.11", Seq("numpy==2.1.0")))
    // The build's folder holds what its archive held; what came of it is beside it.
    Folders.names(build).sorted shouldBe Seq("venv")
    Folders.names(build.getParent).sorted shouldBe Seq(Folder, s"$Folder.json")
    Folders.names(space.staging) shouldBe empty
  }

  it should "leave nothing a unit could change, and keep what Python checks a file by" in {
    importer.importBuild(Key, Place, uploaded())

    mode(build) shouldBe "r-xr-xr-x"
    mode(build.resolve("venv/bin/python")) shouldBe "r-xr-xr-x"
    mode(build.resolve("venv/pyvenv.cfg")) shouldBe "r--r--r--"
    mode(manifest) shouldBe "r--r--r--"
    // A compiled module is checked against the time of its source.
    Files.getLastModifiedTime(build.resolve("venv/pyvenv.cfg")).toInstant shouldBe
      Written.toInstant
    // The folders above a build are the services' to add builds to.
    mode(build.getParent) shouldBe "rwxr-xr-x"
    mode(build.getParent.getParent) shouldBe "rwxr-xr-x"
  }

  it should "put two builds of one version side by side" in {
    val onGpu = "47459ad3b1d7" + "0" * 52
    val gpuPlace = "1/1/gpu-x86_64-47459ad3b1d7"
    bucket(onGpu) = archiveOf(gpuPlace, filesOf(gpuPlace))

    importer.importBuild(Key, Place, uploaded())
    importer.importBuild(onGpu, gpuPlace, resultOf(bucket(onGpu)))

    Folders.names(build.getParent).sorted shouldBe Seq(
      Folder,
      s"$Folder.json",
      "gpu-x86_64-47459ad3b1d7",
      "gpu-x86_64-47459ad3b1d7.json"
    )
    text(space.environments.resolve(gpuPlace).resolve("venv/pyvenv.cfg")) shouldBe
      s"made at $gpuPlace\n"
  }

  it should "refuse an archive that is not the one its builder made, and leave nothing to run" in {
    val made = uploaded()
    // Replaced in the bucket after its builder said what it made.
    bucket(Key) = archiveOf(Place, filesOf(Place) :+ ("venv/extra.py" -> "import os\n"))

    val came = importer.importBuild(Key, Place, made)

    came shouldBe a[Failed]
    came.asInstanceOf[Failed].error should startWith(
      "The build's archive is not the one its builder made: it holds"
    )
    came.asInstanceOf[Failed].error should include(made.sha256)
    came.asInstanceOf[Failed].error should include(sha256Of(bucket(Key)))
    importer.manifestAt(Place) shouldBe Some(came)
    nothingToRun()
  }

  it should "refuse an archive of another size than its builder made" in {
    val made = uploaded()

    val came = importer.importBuild(Key, Place, made.copy(bytes = made.bytes + 1))

    came.asInstanceOf[Failed].error should include(s"${made.bytes} bytes")
    came.asInstanceOf[Failed].error should include(s"${made.bytes + 1} bytes")
    nothingToRun()
  }

  it should "refuse an archive that holds another folder than the build's, with why" in {
    val made = uploaded(packed("another-build", filesOf(Place)))

    importer.importBuild(Key, Place, made) shouldBe Failed(
      "The build's archive cannot be unpacked. The archive holds another-build, which is " +
        s"not in $Folder."
    )
    nothingToRun()
  }

  it should "refuse an archive with a file outside the build's folder" in {
    val made = uploaded(packed(Folder, Seq("../../../../etc/passwd" -> "root::0:0::/:/bin/sh\n")))

    importer.importBuild(Key, Place, made).asInstanceOf[Failed].error should startWith(
      "The build's archive cannot be unpacked. The archive holds"
    )
    nothingToRun()
    Files.exists(root.resolve("etc")) shouldBe false
  }

  it should "refuse bytes that are no archive" in {
    val made = uploaded("not an archive at all".getBytes(UTF_8))

    importer.importBuild(Key, Place, made).asInstanceOf[Failed].error should startWith(
      "The build's archive cannot be unpacked. The archive cannot be read"
    )
    nothingToRun()
  }

  it should "not blame the build when its archive cannot be read to its end" in {
    val made = uploaded()
    // The store goes away with half the archive read.
    open = key =>
      new ByteArrayInputStream(bucket(key)) {
        private var left = bucket(key).length / 2
        override def read(buffer: Array[Byte], offset: Int, length: Int): Int = {
          if (left <= 0) throw new IOException("Connection reset")
          val read = super.read(buffer, offset, math.min(length, left))
          left -= read
          read
        }
      }

    val failure = intercept[IOException](importer.importBuild(Key, Place, made))

    failure.getMessage should include("Connection reset")
    failure.getMessage should include(Key)
    // Nothing came of the build yet: it is imported again.
    importer.manifestAt(Place) shouldBe None
    nothingToRun()
    open = key => new ByteArrayInputStream(bucket(key))
    importer.importBuild(Key, Place, made) shouldBe a[Made]
  }

  it should "not blame the build when the store cannot be reached" in {
    val made = uploaded()
    open = _ => throw new IOException("Connection refused")

    intercept[IOException](importer.importBuild(Key, Place, made)).getMessage shouldBe
      "Connection refused"

    importer.manifestAt(Place) shouldBe None
    nothingToRun()
  }

  it should "replace a folder whose unpacking never finished" in {
    val made = uploaded()
    // As a service that stopped half way left it: some of the build, and nothing that says it
    // is made.
    Files.createDirectories(build.resolve("venv/lib"))
    Files.write(build.resolve("venv/lib/half.py"), "x".getBytes(UTF_8))
    Files.setPosixFilePermissions(
      build.resolve("venv/lib"),
      PosixFilePermissions.fromString("r-xr-xr-x")
    )
    Files.setPosixFilePermissions(build, PosixFilePermissions.fromString("r-xr-xr-x"))

    importer.importBuild(Key, Place, made) shouldBe a[Made]

    Files.exists(build.resolve("venv/lib")) shouldBe false
    text(build.resolve("venv/pyvenv.cfg")) shouldBe s"made at $Place\n"
  }

  it should "leave a build that is made as it is, and not read its archive again" in {
    val made = uploaded()
    val first = importer.importBuild(Key, Place, made)
    val inode = Files.getAttribute(build, "unix:ino")

    // A second archive under its key, as a builder started again would upload.
    val again = uploaded(archiveOf(Place, filesOf(Place) :+ ("venv/extra.py" -> "x = 1\n")))
    importer.importBuild(Key, Place, again) shouldBe first

    opened shouldBe Seq(Key)
    Files.getAttribute(build, "unix:ino") shouldBe inode
    Files.exists(build.resolve("venv/extra.py")) shouldBe false
  }

  it should "leave a build that failed as failed" in {
    importer.fail(Place, "No solution found: nosuchpackage was not found.")

    importer.importBuild(Key, Place, uploaded()) shouldBe
      Failed("No solution found: nosuchpackage was not found.")

    opened shouldBe empty
    nothingToRun()
  }

  it should "take the place of the build it is given only" in {
    val made = uploaded()

    an[IllegalArgumentException] should be thrownBy
      importer.importBuild(Key, "1/1/cpu-x86_64-47459ad3b1d7", made)
    an[IllegalArgumentException] should be thrownBy importer.importBuild(Key, "../../etc", made)
    an[IllegalArgumentException] should be thrownBy importer.importBuild(Key, s"$Place/venv", made)
    opened shouldBe empty
  }

  "Failing a build" should "say why, where a unit that waits for it reads it" in {
    importer.fail(Place, "Installing Python failed:\nno network") shouldBe
      Failed("Installing Python failed:\nno network")

    importer.manifestAt(Place) shouldBe Some(Failed("Installing Python failed:\nno network"))
    // The folders of its environment and its version are made for it: nothing of the build is.
    Folders.names(build.getParent) shouldBe Seq(s"$Folder.json")
    mode(manifest) shouldBe "r--r--r--"
  }

  it should "keep the first reason" in {
    importer.fail(Place, "no network")

    importer.fail(Place, "The build took longer than 60 minutes, so it was stopped.") shouldBe
      Failed("no network")
  }

  it should "leave a build that is made as made" in {
    val made = importer.importBuild(Key, Place, uploaded())

    importer.fail(Place, "The builder lost this build 2 times") shouldBe made

    importer.manifestAt(Place) shouldBe Some(made)
    text(build.resolve("venv/pyvenv.cfg")) shouldBe s"made at $Place\n"
  }

  "What came of a build" should "be nothing while nothing has" in {
    importer.manifestAt(Place) shouldBe None
    // Nothing is made by asking.
    Folders.names(space.environments) shouldBe empty
  }

  it should "be refused when what is in its place does not say" in {
    space.make(manifest.getParent)
    Files.write(manifest, "{}".getBytes(UTF_8))

    intercept[FileSpaceException](importer.manifestAt(Place)).getMessage shouldBe
      s"$manifest does not say what came of a build: Its status is neither READY nor FAILED."
  }

  it should "be asked of a build's place only" in {
    an[IllegalArgumentException] should be thrownBy importer.manifestAt("../../etc/passwd")
    an[IllegalArgumentException] should be thrownBy importer.fail("1/1", "why")
  }
}
