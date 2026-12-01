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
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.enums.{DefaultViewEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.{UserDao, WorkflowDao}
import org.apache.texera.dao.jooq.generated.tables.pojos.{User, Workflow}
import org.jooq.exception.DataAccessException
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.time.OffsetDateTime
import javax.ws.rs.BadRequestException

/**
  * The columns a pinned public copy lives in, and what keeps them honest.
  *
  * What the schema alone guarantees: a workflow public today keeps behaving as it does, and no
  * workflow, private or public, can carry part of a frozen copy. That a frozen copy belongs to a
  * public workflow is not the schema's to say, since the switch is in the workflow's resource row:
  * the service that writes both leaves no private workflow with one. And the two endpoints that
  * take a whole workflow from the request body cannot seed one.
  */
class PublishedCopySchemaSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private var workflowDao: WorkflowDao = _
  private var userDao: UserDao = _

  /** A workflow needs an owner, whose user row its resource row refers to. */
  private val owner = {
    val user = new User
    user.setUid(Integer.valueOf(1))
    user.setName("schema_owner")
    user.setEmail("schema_owner@example.com")
    user.setRole(UserRoleEnum.ADMIN)
    user.setComment("test")
    user.setAccountCreationTime(OffsetDateTime.parse("2025-01-01T00:00:00Z"))
    user
  }

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    workflowDao = new WorkflowDao(getDSLContext.configuration())
    userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(owner)
  }

  override protected def afterAll(): Unit = shutdownDB()

  /** A workflow as a request describes it to the resource layer, with nothing frozen on it. */
  private def newWorkflow(name: String, isPublic: Boolean): WorkflowEntry =
    WorkflowEntry(
      name = name,
      description = "a workflow",
      content = """{"operators":[]}""",
      isPublic = isPublic
    )

  /**
    * The same workflow, stored: what its own row looks like before anything pins it. Its name,
    * its description and whether it is public are in its resource row.
    */
  private def insertWorkflow(name: String, isPublic: Boolean): Workflow = {
    val wid = ResourceFixtures.workflow(
      getDSLContext,
      owner.getUid,
      name,
      content = """{"operators":[]}""",
      description = "a workflow",
      isPublic = isPublic
    )
    workflowDao.fetchOneByWid(wid)
  }

  /** The workflow as the database holds it: its own row and its resource row. */
  private def storedWorkflow(wid: Integer): WorkflowEntry =
    Workflows.find(wid).getOrElse(fail(s"workflow $wid is not stored"))

  /** Checks that the workflow carries no part of a frozen copy. */
  private def nothingFrozenOn(stored: WorkflowEntry): Unit = {
    stored.publishedContent shouldBe null
    stored.publishedName shouldBe null
    stored.publishedDescription shouldBe null
    stored.publishedVersionId shouldBe null
    stored.publishedDefaultView shouldBe null
  }

  behavior of "the published-copy columns"

  it should "leave every workflow following the author's latest" in {
    // The migration adds columns and no backfill, so a workflow that was public before it ran shows
    // exactly what it showed: nothing is frozen, which is the state the rest of the feature calls
    // "following".
    val stored = insertWorkflow("migration_changes_nothing", isPublic = true)

    stored.getPublishedContent shouldBe null
    stored.getPublishedName shouldBe null
    stored.getPublishedDescription shouldBe null
    stored.getPublishedVersionId shouldBe null
    stored.getPublishedDefaultView shouldBe null
  }

  it should "let a public workflow carry a frozen copy" in {
    val stored = insertWorkflow("public_may_be_pinned", isPublic = true)
    stored.setPublishedContent("""{"operators":[]}""")
    stored.setPublishedName("frozen name")
    stored.setPublishedDescription("frozen description")
    stored.setPublishedDefaultView(DefaultViewEnum.CANVAS)

    workflowDao.update(stored)

    workflowDao.fetchOneByWid(stored.getWid).getPublishedName shouldBe "frozen name"
  }

  it should "ignore publish columns supplied by the client on create" in {
    // The columns are part of what `POST /workflow/create` takes from the request body. A client
    // must not be able to seed a published copy of its own choosing before anything can pin.
    val workflow = newWorkflow("create_cannot_inject", isPublic = false).copy(
      publishedContent = """{"operators":[],"note":"injected"}""",
      publishedName = "injected_name",
      publishedDescription = "injected_description",
      publishedVersionId = 1,
      publishedDefaultView = DefaultViewEnum.FORM
    )

    val wid = new WorkflowResource()
      .createWorkflow(workflow, new SessionUser(owner))
      .workflow
      .wid

    nothingFrozenOn(storedWorkflow(wid))
  }

  it should "refuse a pinned copy with no default view" in {
    // The form's definition rides inside the frozen content, so a pin that did not carry the view
    // would leave the public opening a frozen graph under the author's live preference.
    val stored = insertWorkflow("pinned_needs_a_view", isPublic = true)
    stored.setPublishedContent("""{"operators":[]}""")
    stored.setPublishedName("frozen name")

    a[DataAccessException] should be thrownBy workflowDao.update(stored)
  }

  it should "refuse a pinned copy with no name" in {
    // A pinned copy is what the public sees, and a workflow always has a name, so a frozen copy
    // without one is a half-written pin rather than a legitimate state.
    val stored = insertWorkflow("pinned_needs_a_name", isPublic = true)
    stored.setPublishedContent("""{"operators":[]}""")

    a[DataAccessException] should be thrownBy workflowDao.update(stored)
  }

  it should "refuse a workflow that carries any part of a frozen copy, private or public" in {
    // The five columns describe one copy, so they travel together: a path that cleared four of them
    // must not be able to leave the fifth behind, whether the workflow is private or public.
    val leftovers = Seq[(String, Workflow => Unit)](
      "content" -> (_.setPublishedContent("""{"operators":[]}""")),
      "name" -> (_.setPublishedName("frozen name")),
      "description" -> (_.setPublishedDescription("frozen description")),
      "version" -> (_.setPublishedVersionId(1)),
      "view" -> (_.setPublishedDefaultView(DefaultViewEnum.FORM))
    )
    for ((visibility, isPublic) <- Seq("private" -> false, "public" -> true)) {
      for ((column, leaveBehind) <- leftovers) {
        val stored = insertWorkflow(s"${visibility}_cannot_keep_$column", isPublic)
        leaveBehind(stored)
        withClue(s"a $visibility workflow kept published_$column: ") {
          a[DataAccessException] should be thrownBy workflowDao.update(stored)
        }
      }
    }
  }

  it should "never be left on a private workflow by the service that writes them" in {
    // Whether a workflow is public is its resource row's to say, so no constraint ties a frozen
    // copy to it. The publish service writes both under one lock: it pins nothing on a private
    // workflow, and taking a workflow down takes its frozen copy with it, all of it.
    val wid = new WorkflowResource()
      .createWorkflow(
        newWorkflow("private_is_never_pinned", isPublic = false),
        new SessionUser(owner)
      )
      .workflow
      .wid

    a[BadRequestException] should be thrownBy WorkflowPublishService.pinLatest(wid)
    storedWorkflow(wid).isPublic shouldBe false
    nothingFrozenOn(storedWorkflow(wid))

    WorkflowPublishService.publish(wid)
    WorkflowPublishService.pinLatest(wid)
    val pinned = storedWorkflow(wid)
    pinned.isPublic shouldBe true
    pinned.publishedContent shouldBe """{"operators":[]}"""
    pinned.publishedName shouldBe "private_is_never_pinned"
    pinned.publishedDescription shouldBe "a workflow"
    pinned.publishedDefaultView shouldBe DefaultViewEnum.CANVAS

    WorkflowPublishService.unpublish(wid)
    storedWorkflow(wid).isPublic shouldBe false
    nothingFrozenOn(storedWorkflow(wid))
  }

  it should "ignore publish columns supplied by the client on save" in {
    // `/workflow/persist` is the autosave path and takes a whole workflow from the request body. If
    // a save could write these columns, a client could pin a copy of its own choosing on a public
    // workflow -- and unpublishing it afterwards would then fail the constraint, leaving a workflow
    // that can never be made private again.
    val wid = new WorkflowResource()
      .createWorkflow(newWorkflow("save_cannot_inject", isPublic = true), new SessionUser(owner))
      .workflow
      .wid

    val tampered = storedWorkflow(wid).copy(
      publishedContent = """{"operators":[],"note":"injected"}""",
      publishedName = "injected_name",
      publishedDescription = "injected_description",
      publishedVersionId = 1,
      publishedDefaultView = DefaultViewEnum.FORM
    )
    new WorkflowResource().persistWorkflow(tampered, new SessionUser(owner))

    nothingFrozenOn(storedWorkflow(wid))
  }

}
