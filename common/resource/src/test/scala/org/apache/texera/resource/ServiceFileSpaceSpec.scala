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

package org.apache.texera.resource

import org.apache.texera.dao.DatabaseFlatSpec
import org.apache.texera.dao.jooq.generated.Tables.SITE_SETTINGS
import org.apache.texera.filespace.{FileSpace, FileSpaceException, Folders}

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}

class ServiceFileSpaceSpec extends DatabaseFlatSpec() {

  private var root: Path = _

  override protected def onBeforeEach(): Unit = {
    root = Files.createTempDirectory("service-file-space-")
    getDSLContext
      .deleteFrom(SITE_SETTINGS)
      .where(SITE_SETTINGS.KEY.eq(FileSpaceId.SettingKey))
      .execute()
  }

  override protected def afterEach(): Unit =
    try Folders.remove(root)
    finally super.afterEach()

  private def open(): Option[FileSpace] = ServiceFileSpace.open(Some("local"), root, getDSLContext)

  private def markOf(folder: Path): String =
    new String(Files.readAllBytes(folder.resolve(FileSpace.Mark)), UTF_8).trim

  "A service" should "open nothing where the deployment has no file space" in {
    ServiceFileSpace.open(None, root, getDSLContext) shouldBe None

    Folders.names(root) shouldBe empty
    FileSpaceId.of(getDSLContext) shouldBe None
  }

  it should "make the layout of a new file space, and give it and its database one id" in {
    val space = open().get

    space.root shouldBe root
    Folders.names(root).sorted shouldBe (FileSpace.Layout :+ FileSpace.Mark).sorted
    FileSpaceId.of(getDSLContext) shouldBe Some(markOf(root))
    space.database shouldBe FileSpaceId.of(getDSLContext)
  }

  it should "open its file space again, as it left it" in {
    val first = open().get
    Files.createDirectories(first.environments.resolve("1/1"))
    val id = markOf(root)

    val again = open().get

    markOf(root) shouldBe id
    Files.isDirectory(again.environments.resolve("1/1")) shouldBe true
  }

  it should "refuse the file space of a database that was wiped" in {
    val space = open().get
    Files.createDirectories(space.environments.resolve("1/1"))
    // The database starts again, and its ids with it: the folder is the old one's.
    getDSLContext
      .deleteFrom(SITE_SETTINGS)
      .where(SITE_SETTINGS.KEY.eq(FileSpaceId.SettingKey))
      .execute()

    val refused = intercept[FileSpaceException](open())

    refused.getMessage should include("is another database's")
    refused.getMessage should include("wiped together")
  }

  it should "refuse a folder that is not there" in {
    Folders.remove(root)

    intercept[FileSpaceException](open()).getMessage should include("is not there")
    FileSpaceId.of(getDSLContext) shouldBe None
  }

  "A service that keeps its files in the space" should "open it whatever provides it" in {
    val space = ServiceFileSpace.open(root, getDSLContext)

    space.root shouldBe root
    FileSpaceId.of(getDSLContext) shouldBe Some(markOf(root))
  }

  it should "open the space another service opened, and tie it to the same database" in {
    val first = open().get

    val second = ServiceFileSpace.open(root, getDSLContext)

    second.database shouldBe first.database
    markOf(root) shouldBe FileSpaceId.of(getDSLContext).get
  }

  it should "refuse the file space of another database, as a service that may have none does" in {
    ServiceFileSpace.open(root, getDSLContext)
    getDSLContext
      .deleteFrom(SITE_SETTINGS)
      .where(SITE_SETTINGS.KEY.eq(FileSpaceId.SettingKey))
      .execute()
    Files.createDirectories(root.resolve(FileSpace.Datasets).resolve("1"))

    intercept[FileSpaceException](ServiceFileSpace.open(root, getDSLContext)).getMessage should
      include("is another database's")
  }
}
