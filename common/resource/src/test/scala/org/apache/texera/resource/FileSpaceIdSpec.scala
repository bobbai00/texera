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

import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.dao.jooq.generated.Tables.SITE_SETTINGS
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

class FileSpaceIdSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def ctx = getDSLContext

  private val One = "5f0c2b0e-6f0b-4f0e-9d3a-0a8f1c2d3e4f"
  private val Other = "a1b2c3d4-0000-4000-8000-00000000beef"

  override protected def beforeAll(): Unit = initializeDBAndReplaceDSLContext()

  override protected def afterAll(): Unit = shutdownDB()

  override protected def beforeEach(): Unit =
    ctx.deleteFrom(SITE_SETTINGS).where(SITE_SETTINGS.KEY.eq(FileSpaceId.SettingKey)).execute()

  "A new database" should "have no file space" in {
    FileSpaceId.of(ctx) shouldBe None
  }

  it should "keep the id it is given first" in {
    FileSpaceId.claim(ctx, One) shouldBe One

    FileSpaceId.of(ctx) shouldBe Some(One)
  }

  "A database that has a file space" should "keep its id whatever it is given later" in {
    FileSpaceId.claim(ctx, One)

    FileSpaceId.claim(ctx, Other) shouldBe One

    FileSpaceId.of(ctx) shouldBe Some(One)
  }

  it should "keep it among the site's settings, where no page changes it" in {
    FileSpaceId.claim(ctx, One)

    val row = ctx.selectFrom(SITE_SETTINGS).where(SITE_SETTINGS.KEY.eq("file_space_id")).fetchOne()
    row.getValue shouldBe One
    row.getUpdatedBy shouldBe "file-space"
  }
}
