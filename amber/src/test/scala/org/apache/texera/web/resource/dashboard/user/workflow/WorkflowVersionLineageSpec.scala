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

package org.apache.texera.web.resource.dashboard.user.workflow

import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS, WORKFLOW_VERSION}
import org.apache.texera.dao.jooq.generated.enums.{LineageRelationEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.WorkflowLineage
import org.apache.texera.resource.WorkflowLineage.Row
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import scala.jdk.CollectionConverters._

/**
  * The lineage of a workflow version is written where the version is: a new workflow's first
  * version, each save that changes the content, and the version a workflow made before versions
  * gets when its newest is asked for, get the rows of what their content names; a save that
  * changes nothing gets no version and no rows.
  */
class WorkflowVersionLineageSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with MockTexeraDB {

  private val bob = {
    val user = new User
    user.setName("bob")
    user.setEmail("bob@version-lineage.test")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private def ctx = getDSLContext

  private val workflows = new WorkflowResource()

  private var penguins: Integer = _

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    new UserDao(ctx.configuration()).insert(bob)
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
    penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
  }

  override protected def afterAll(): Unit = shutdownDB()

  /** A workflow's content with a scan of a file of the given version of the penguins. */
  private def scanning(version: String, x: Int = 100): String =
    s"""{"operators":[{"operatorID":"scan","operatorType":"CSVFileScan","operatorVersion":"1",
       |"operatorProperties":{"fileName":"/dataset/${bob.getEmail}/penguins/$version/a.csv"},
       |"inputPorts":[],"outputPorts":[],"showAdvanced":false}],
       |"operatorPositions":{"scan":{"x":$x,"y":100}},"links":[],"commentBoxes":[],
       |"settings":{"dataTransferBatchSize":400}}""".stripMargin

  /** The workflow's versions, the oldest first. */
  private def vids(wid: Integer): Seq[Integer] =
    ctx
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .orderBy(WORKFLOW_VERSION.VNO.asc())
      .fetch(WORKFLOW_VERSION.VID)
      .asScala
      .toSeq

  private def reads(vid: Integer, vno: Int): Row =
    Row(vid, "scan", LineageRelationEnum.READS, penguins, Some(vno), Some("a.csv"), None)

  private def save(wid: Integer, content: String): Integer =
    workflows
      .persistWorkflow(WorkflowEntry(wid, "Penguin counts", "", content), new SessionUser(bob))
      .wid

  "A new workflow's version" should "come with the rows of what its content names" in {
    val wid = workflows
      .persistWorkflow(
        WorkflowEntry(name = "Penguin counts", content = scanning("v1")),
        new SessionUser(bob)
      )
      .wid

    val Seq(first) = vids(wid)
    WorkflowLineage.rowsOf(ctx, Seq(first)) shouldBe Seq(reads(first, 1))
  }

  "A save" should "write the rows of the version it makes, and none when it makes none" in {
    val wid = Workflows.create(bob.getUid, "Penguin counts", "", scanning("v1")).toOption.get

    save(wid, scanning("v2"))
    val Seq(first, second) = vids(wid)
    WorkflowLineage.rowsOf(ctx, Seq(first, second)) shouldBe
      Seq(reads(first, 1), reads(second, 2))

    // Saved again unchanged: no version, and no rows.
    save(wid, scanning("v2"))
    vids(wid) shouldBe Seq(first, second)
    WorkflowLineage.rowsOf(ctx, Seq(first, second)) should have size 2

    // Moved on the canvas: a version, which names what the one before it named.
    save(wid, scanning("v2", x = 300))
    val Seq(_, _, third) = vids(wid)
    WorkflowLineage.rowsOf(ctx, Seq(third)) shouldBe Seq(reads(third, 2))
  }

  "A workflow made before versions were" should "get a version, with the rows of what its content names, when its newest is asked for" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Old counts", content = scanning("v2"))
    vids(wid) shouldBe empty

    val vid = WorkflowVersionResource.getLatestVersion(wid)

    vids(wid) shouldBe Seq(vid)
    WorkflowLineage.rowsOf(ctx, Seq(vid)) shouldBe Seq(reads(vid, 2))
    // Asked again, it is the same version, with the same rows.
    WorkflowVersionResource.getLatestVersion(wid) shouldBe vid
    WorkflowLineage.rowsOf(ctx, Seq(vid)) should have size 1
  }
}
