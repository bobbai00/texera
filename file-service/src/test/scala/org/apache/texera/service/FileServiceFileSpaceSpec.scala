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

package org.apache.texera.service

import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.filespace.{FileSpace, FileSpaceException, Folders}
import org.apache.texera.resource.FileSpaceId
import org.apache.texera.service.util.FileSpaceInstance
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}

/**
  * The file service keeps the files of datasets and of models in the file space
  * (design/file-space.md): it opens the space when it starts, does not start without it, and
  * everything that reads or writes a file takes it from [[FileSpaceInstance]].
  */
class FileServiceFileSpaceSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll {

  private val service = new FileService()

  // A folder of the spec's own, which holds each test's file space.
  private lazy val folder: Path = Files.createTempDirectory("texera-file-service-space-")

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
  }

  override protected def afterAll(): Unit =
    try {
      FileSpaceInstance.withoutFileSpace("The file space of FileServiceFileSpaceSpec was removed.")
      Folders.remove(folder)
      closeConnectionPool()
    } finally super.afterAll()

  "The file service" should "open the file space at its root, for what reads and writes files" in {
    val root = Files.createDirectory(folder.resolve("opened"))

    service.openFileSpace(root, getDSLContext)

    val space = FileSpaceInstance.getInstance()
    space.root shouldBe root
    // The layout is made, and the space is tied to the service's database.
    Folders.names(root).sorted shouldBe (FileSpace.Layout :+ FileSpace.Mark).sorted
    val id = new String(Files.readAllBytes(root.resolve(FileSpace.Mark)), UTF_8).trim
    FileSpaceId.of(getDSLContext) shouldBe Some(id)
    space.database shouldBe Some(id)
  }

  it should "open it again as it left it, when it starts again" in {
    val root = folder.resolve("opened")
    val kept = Files.createDirectories(root.resolve(FileSpace.Datasets).resolve("7").resolve("1"))
    val id = FileSpaceId.of(getDSLContext)

    service.openFileSpace(root, getDSLContext)

    FileSpaceInstance.getInstance().root shouldBe root
    Files.isDirectory(kept) shouldBe true
    FileSpaceId.of(getDSLContext) shouldBe id
  }

  it should "not start on a folder that is not there, and say which" in {
    val opened = FileSpaceInstance.getInstance()
    val missing = folder.resolve("not-there")

    val refused = intercept[FileSpaceException](service.openFileSpace(missing, getDSLContext))

    refused.getMessage should include(missing.toString)
    refused.getMessage should include("is not there")
    refused.getMessage should include("file-space.root")
    // Nothing was made where the folder would be, and what was open stays so.
    Files.exists(missing) shouldBe false
    FileSpaceInstance.getInstance() should be theSameInstanceAs opened
  }

  it should "not start on what is no folder" in {
    val file = Files.write(folder.resolve("a-file"), Array[Byte](1))

    intercept[FileSpaceException](service.openFileSpace(file, getDSLContext)).getMessage should
      include("is not there")
  }

  it should "not start on the file space of another database" in {
    // A folder that another database's service wrote: it has that database's id, and files.
    val root = Files.createDirectory(folder.resolve("of-another-database"))
    val other = FileSpace.open(root)
    other.tie(new FileSpace.Database {
      override def space: Option[String] = None
      override def claim(id: String): String = id
    })
    Files.createDirectories(root.resolve(FileSpace.Datasets).resolve("1"))
    val opened = FileSpaceInstance.getInstance()

    val refused = intercept[FileSpaceException](service.openFileSpace(root, getDSLContext))

    refused.getMessage should include("is another database's")
    FileSpaceInstance.getInstance() should be theSameInstanceAs opened
  }

  "What reads or writes a file" should "fail with the reason, where the process has no file space" in {
    val opened = FileSpaceInstance.getInstance()
    try {
      FileSpaceInstance.withoutFileSpace("This process was given no file space.")

      val failed = intercept[IllegalStateException](FileSpaceInstance.getInstance())

      failed.getMessage shouldBe "This process was given no file space."
    } finally FileSpaceInstance.replaceInstance(opened)

    FileSpaceInstance.getInstance() should be theSameInstanceAs opened
  }
}
