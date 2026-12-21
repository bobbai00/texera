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

import io.dropwizard.jackson.Jackson
import org.apache.texera.amber.util.JSONUtils
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  RESOURCE_ACCESS,
  WORKFLOW,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.apache.texera.web.resource.dashboard.DashboardResource.SearchQueryParams
import org.apache.texera.web.model.http.request.result.ResultExportRequest
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.{
  CoverImageRequest,
  DefaultViewRequest,
  WorkflowIDs
}
import org.apache.texera.web.resource.dashboard.{DashboardResource, FulltextSearchQueryUtils}
import org.apache.texera.web.service.execution.{ExecutionExpiry, RecordingCatalogAccess}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import javax.ws.rs.{
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  WebApplicationException
}
import scala.jdk.CollectionConverters._

/**
  * A workflow as a resource: its id is a rid, it may be made in a conversation, whoever the
  * conversation is shared with reaches it, and its versions are numbered within it.
  */
class WorkflowAsResourceSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with MockTexeraDB {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@workflow-as-resource.test")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val bob = newUser("bob")
  private val alice = newUser("alice")
  private def asBob = new SessionUser(bob)
  private def asAlice = new SessionUser(alice)

  private def ctx = getDSLContext

  private val workflows = new WorkflowResource(
    new ExecutionExpiry(
      warehousesEnabled = false,
      deleteBinaries = _ => (),
      access = new RecordingCatalogAccess()
    )
  )

  private var pgroongaBefore: Boolean = FulltextSearchQueryUtils.usePgroonga

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    pgroongaBefore = FulltextSearchQueryUtils.usePgroonga
    FulltextSearchQueryUtils.usePgroonga = false
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice).foreach(users.insert)
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = {
    FulltextSearchQueryUtils.usePgroonga = pgroongaBefore
    shutdownDB()
  }

  private def conversationOf(owner: User): Integer =
    Resources.create(ctx, ResourceKindEnum.CONVERSATION, "chat", owner.getUid)

  private def named(name: String, content: String = "{}"): WorkflowEntry =
    WorkflowEntry(name = name, content = content)

  private def listedFor(user: SessionUser): Map[Integer, String] =
    workflows
      .retrieveWorkflowsBySessionUser(user)
      .map(listed => listed.workflow.wid -> listed.accessLevel)
      .toMap

  private def searchedBy(user: SessionUser): Set[Integer] =
    DashboardResource
      .searchAllResources(user, SearchQueryParams(resourceType = "workflow"))
      .results
      .flatMap(_.workflow)
      .map(_.workflow.wid)
      .toSet

  private def versionNumbersOf(wid: Integer): Seq[Int] =
    ctx
      .select(WORKFLOW_VERSION.VNO)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .orderBy(WORKFLOW_VERSION.VID)
      .fetch(WORKFLOW_VERSION.VNO)
      .asScala
      .map(_.intValue)
      .toSeq

  "A workflow made in a conversation" should "be listed for, and writable by, whoever the conversation is shared with at WRITE" in {
    val chat = conversationOf(bob)
    val wid = workflows.createWorkflow(named("made in the chat"), asBob, chat).workflow.wid
    Resources.find(ctx, wid).map(_.getCreatedIn) shouldBe Some(chat)

    // Before the conversation is shared with her, the workflow is not Alice's to see.
    listedFor(asAlice) shouldBe empty
    searchedBy(asAlice) shouldBe empty
    a[ForbiddenException] should be thrownBy workflows.retrieveWorkflow(wid, asAlice)

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)

    listedFor(asAlice) shouldBe Map(wid -> "WRITE")
    workflows.retrieveWorkflowsBySessionUser(asAlice).map(_.isOwner) shouldBe List(false)
    workflows.retrieveIDs(asAlice).asScala shouldBe Seq(wid.toString)
    workflows.retrieveOwners(asAlice).asScala shouldBe Seq(bob.getEmail)
    searchedBy(asAlice) shouldBe Set(wid)
    workflows.retrieveWorkflow(wid, asAlice).readonly shouldBe false

    val changed = """{"operators":[],"note":"by alice"}"""
    workflows
      .persistWorkflow(WorkflowEntry(wid, "renamed by alice", "", changed), asAlice)
      .content shouldBe changed
    val saved = workflows.retrieveWorkflow(wid, asBob)
    (saved.name, saved.content) shouldBe (("renamed by alice", changed))
    // The workflow stays Bob's: Alice writes it through the conversation, and owns nothing.
    Workflows.levelOf(wid, alice.getUid) shouldBe AccessLevel.Write
    Workflows.levelOf(wid, bob.getUid) shouldBe AccessLevel.Own
  }

  it should "be gone for them when the share is revoked" in {
    val chat = conversationOf(bob)
    val wid = workflows.createWorkflow(named("made in the chat"), asBob, chat).workflow.wid
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    listedFor(asAlice).keySet shouldBe Set(wid)

    ResourceAccess.revoke(ctx, chat, alice.getUid) shouldBe true

    listedFor(asAlice) shouldBe empty
    searchedBy(asAlice) shouldBe empty
    workflows.retrieveIDs(asAlice).asScala shouldBe empty
    a[ForbiddenException] should be thrownBy workflows.retrieveWorkflow(wid, asAlice)
    // A save of a workflow that exists and is not hers is refused, not made into a new one.
    a[ForbiddenException] should be thrownBy
      workflows.persistWorkflow(WorkflowEntry(wid, "taken", "", "{}"), asAlice)
    workflows.retrieveWorkflow(wid, asBob).name shouldBe "made in the chat"
    listedFor(asBob) shouldBe Map(wid -> "WRITE")
  }

  it should "be read and not written by whoever the conversation is shared with at READ" in {
    val chat = conversationOf(bob)
    val wid = workflows.createWorkflow(named("made in the chat"), asBob, chat).workflow.wid
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)

    listedFor(asAlice) shouldBe Map(wid -> "READ")
    workflows.retrieveWorkflow(wid, asAlice).readonly shouldBe true
    a[ForbiddenException] should be thrownBy
      workflows.persistWorkflow(WorkflowEntry(wid, "taken", "", "{}"), asAlice)
  }

  "A request that makes a workflow in a conversation" should "be refused to whoever may not write in it" in {
    val chat = conversationOf(bob)
    def workflowsMade = ctx.fetchCount(WORKFLOW)

    // Alice cannot see the conversation: it is not found, to her.
    a[NotFoundException] should be thrownBy workflows.createWorkflow(named("w"), asAlice, chat)
    a[NotFoundException] should be thrownBy
      workflows.persistWorkflow(named("w"), asAlice, chat)

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy workflows.createWorkflow(named("w"), asAlice, chat)
    a[ForbiddenException] should be thrownBy
      workflows.persistWorkflow(named("w"), asAlice, chat)
    workflowsMade shouldBe 0

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val made = workflows.createWorkflow(named("w"), asAlice, chat).workflow.wid
    val saved = workflows.persistWorkflow(named("saved as new"), asAlice, chat).wid
    Seq(made, saved).map(wid => Resources.find(ctx, wid).get.getCreatedIn) shouldBe Seq(chat, chat)
    // Each is Alice's own, and Bob's to change, as the owner of the conversation it was made in.
    Seq(made, saved).map(Workflows.levelOf(_, bob.getUid)) shouldBe
      Seq(AccessLevel.Write, AccessLevel.Write)
  }

  it should "be refused when what it names is not a conversation" in {
    val notAChat = workflows.createWorkflow(named("a workflow"), asBob).workflow.wid
    a[BadRequestException] should be thrownBy
      workflows.createWorkflow(named("w"), asBob, notAChat)
    a[NotFoundException] should be thrownBy
      workflows.createWorkflow(named("w"), asBob, Integer.valueOf(987654))
    ctx.fetchCount(WORKFLOW) shouldBe 1
  }

  "A request that makes a workflow in a project" should "put it there, which needs write on the project" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    val wid = workflows.createWorkflow(named("in the lab"), asBob, project = lab).workflow.wid
    Resources.find(ctx, wid).map(_.getProject) shouldBe Some(lab)

    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy
      workflows.createWorkflow(named("not in the lab"), asAlice, project = lab)
    ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)) shouldBe 1
  }

  it should "put the copies it makes there too" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    // A copy gives every operator a new id, so the original's content lists its operators.
    val original =
      workflows.createWorkflow(named("original", """{"operators":[]}"""), asBob).workflow.wid
    val copies = workflows.duplicateWorkflow(WorkflowIDs(List(original)), asBob, project = lab)
    copies.map(copy => Resources.find(ctx, copy.workflow.wid).map(_.getProject)) shouldBe List(
      Some(lab)
    )
    Resources.find(ctx, original).map(_.getProject) shouldBe Some(null)
  }

  "A workflow in a project" should "be listed for, and writable by, whoever the project is shared with at WRITE" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    val wid = workflows.createWorkflow(named("in the lab"), asBob, project = lab).workflow.wid
    listedFor(asAlice) shouldBe empty
    searchedBy(asAlice) shouldBe empty

    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.WRITE)

    listedFor(asAlice) shouldBe Map(wid -> "WRITE")
    searchedBy(asAlice) shouldBe Set(wid)
    Workflows.levelOf(wid, alice.getUid) shouldBe AccessLevel.Write
  }

  "The search" should "find only what is in a project when it names one, of every kind alike" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    val inTheLab = workflows.createWorkflow(named("in the lab"), asBob, project = lab).workflow.wid
    val elsewhere = workflows.createWorkflow(named("elsewhere"), asBob).workflow.wid
    def found(params: SearchQueryParams): List[Integer] =
      DashboardResource
        .searchAllResources(asBob, params)
        .results
        .flatMap(_.workflow)
        .map(_.workflow.wid)

    searchedBy(asBob) shouldBe Set(inTheLab, elsewhere)
    found(SearchQueryParams(resourceType = "workflow", project = lab)) shouldBe List(inTheLab)
    found(SearchQueryParams(project = lab)) shouldBe List(inTheLab)
  }

  it should "find only what is public, or only what is not, when it says which, and say which each is" in {
    val shown = workflows.createWorkflow(named("shown to everyone"), asBob).workflow.wid
    val kept = workflows.createWorkflow(named("kept"), asBob).workflow.wid
    Resources.update(ctx, shown, isPublic = Some(true))
    // What the search finds for someone, the public ones of others among it, each with whether
    // it is public.
    def found(by: SessionUser, isPublic: java.lang.Boolean = null): Map[Integer, Boolean] =
      DashboardResource
        .searchAllResources(
          by,
          SearchQueryParams(resourceType = "workflow", isPublic = isPublic),
          includePublic = true
        )
        .results
        .flatMap(_.workflow)
        .map(listed => listed.workflow.wid -> listed.workflow.isPublic.booleanValue)
        .toMap

    found(asBob) shouldBe Map(shown -> true, kept -> false)
    found(asBob, isPublic = true) shouldBe Map(shown -> true)
    found(asBob, isPublic = false) shouldBe Map(kept -> false)
    // Someone it is not shared with finds the public one, and nothing that is not public.
    found(asAlice) shouldBe Map(shown -> true)
    found(asAlice, isPublic = false) shouldBe empty
  }

  "A workflow's answer" should "say that it is the public copy to whoever the workflow is not theirs or shared with" in {
    val wid = workflows.createWorkflow(named("shown to everyone"), asBob).workflow.wid
    Resources.update(ctx, wid, isPublic = Some(true))

    workflows.retrieveWorkflow(wid, asBob).publicCopy shouldBe false
    val asPasserBy = workflows.retrieveWorkflow(wid, asAlice)
    (asPasserBy.publicCopy, asPasserBy.readonly) shouldBe ((true, true))
    workflows.retrievePublicWorkflow(wid).publicCopy shouldBe true

    // Shared with her, she has the working copy, as its owner has, though she may only read it.
    ResourceFixtures.share(ctx, wid, alice.getUid, PrivilegeEnum.READ)
    val asReader = workflows.retrieveWorkflow(wid, asAlice)
    (asReader.publicCopy, asReader.readonly) shouldBe ((false, true))
  }

  "A workflow" should "have no conversation when the request that makes it names none" in {
    val wid = workflows.createWorkflow(named("by hand"), asBob).workflow.wid
    val resource = Resources.find(ctx, wid).get
    resource.getKind shouldBe ResourceKindEnum.WORKFLOW
    resource.getCreatedIn shouldBe null
    (resource.getOwnerUid, resource.getCreatedBy) shouldBe ((bob.getUid, bob.getUid))
    // Its owner is not on its access list: owning it is the access.
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(wid)) shouldBe 0
  }

  it should "need a name" in {
    a[BadRequestException] should be thrownBy workflows.createWorkflow(named("  "), asBob)
    val wid = workflows.createWorkflow(named("named"), asBob).workflow.wid
    a[BadRequestException] should be thrownBy
      workflows.persistWorkflow(WorkflowEntry(wid, "", "", """{"changed":true}"""), asBob)
    // The save that was refused left the content and the versions as they were.
    workflows.retrieveWorkflow(wid, asBob).content shouldBe "{}"
    versionNumbersOf(wid) shouldBe Seq(1)
  }

  "A workflow's versions" should "be numbered 1, 2, 3 within the workflow, one for each save that changes it" in {
    val first = workflows.createWorkflow(named("first"), asBob).workflow.wid
    versionNumbersOf(first) shouldBe Seq(1)

    def save(wid: Integer, content: String): Unit =
      workflows.persistWorkflow(WorkflowEntry(wid, "first", null, content), asBob)

    save(first, """{"step":1}""")
    save(first, """{"step":2}""")
    // A save that changes nothing makes no version.
    save(first, """{"step":2}""")
    versionNumbersOf(first) shouldBe Seq(1, 2, 3)

    // Another workflow counts from 1, whatever the ids of its versions are.
    val second = workflows.persistWorkflow(named("second"), asBob).wid
    versionNumbersOf(second) shouldBe Seq(1)
    save(first, """{"step":3}""")
    versionNumbersOf(first) shouldBe Seq(1, 2, 3, 4)

    // A version made where the workflow has none is its first.
    val bare = ResourceFixtures.workflow(ctx, bob.getUid, "no versions")
    WorkflowVersionResource.getLatestVersion(bare)
    versionNumbersOf(bare) shouldBe Seq(1)
  }

  "An endpoint of workflows" should "not act on a resource of another kind" in {
    val dataset = ResourceFixtures.resource(ctx, ResourceKindEnum.DATASET, bob.getUid, "bob's data")

    // Bob owns the resource, and it is no workflow.
    a[ForbiddenException] should be thrownBy workflows.retrieveWorkflow(dataset, asBob)
    a[ForbiddenException] should be thrownBy
      workflows.deleteWorkflow(WorkflowIDs(List(dataset)), asBob)
    Resources.find(ctx, dataset).map(_.getName) shouldBe Some("bob's data")
    a[ForbiddenException] should be thrownBy
      workflows.updateWorkflowName(WorkflowEntry(dataset, "renamed"), asBob)
    a[ForbiddenException] should be thrownBy workflows.makePublic(dataset, asBob)
    Resources.find(ctx, dataset).map(r => (r.getName, r.getIsPublic)) shouldBe
      Some(("bob's data", java.lang.Boolean.FALSE))

    // A save that names it makes a new workflow, as a save that names no workflow does.
    val saved = workflows.persistWorkflow(WorkflowEntry(dataset, "a workflow", "", "{}"), asBob)
    saved.wid should not be dataset
    Resources.find(ctx, saved.wid).map(_.getKind) shouldBe Some(ResourceKindEnum.WORKFLOW)
  }

  "A session's draft" should "be opened, saved and deleted as a workflow is, and never listed as one" in {
    // As the catalog makes a session: its resource row, and its draft with the same id.
    val sid = Resources.create(ctx, ResourceKindEnum.SESSION, "Who is at risk", bob.getUid)
    ctx.insertInto(WORKFLOW).set(WORKFLOW.WID, sid).set(WORKFLOW.CONTENT, "{}").execute()

    workflows.retrieveWorkflow(sid, asBob).name shouldBe "Who is at risk"
    a[ForbiddenException] should be thrownBy workflows.retrieveWorkflow(sid, asAlice)
    ResourceAccess.grant(ctx, sid, alice.getUid, PrivilegeEnum.READ)
    workflows.retrieveWorkflow(sid, asAlice).readonly shouldBe true
    a[ForbiddenException] should be thrownBy
      workflows.persistWorkflow(WorkflowEntry(sid, "Who is at risk", null, "{}"), asAlice)

    val saved = """{"operators":[]}"""
    workflows
      .persistWorkflow(WorkflowEntry(sid, "Who is at risk", null, saved), asBob)
      .wid shouldBe sid
    workflows.retrieveWorkflow(sid, asBob).content shouldBe saved
    versionNumbersOf(sid) shouldBe Seq(1)
    Resources.find(ctx, sid).map(_.getKind) shouldBe Some(ResourceKindEnum.SESSION)

    listedFor(asBob).keySet should not contain sid
    searchedBy(asBob) should not contain sid

    a[ForbiddenException] should be thrownBy workflows.deleteWorkflow(
      WorkflowIDs(List(sid)),
      asAlice
    )
    workflows.deleteWorkflow(WorkflowIDs(List(sid)), asBob)
    Resources.find(ctx, sid) shouldBe None
    Workflows.exists(sid) shouldBe false
  }

  "An endpoint a session has no use for" should "refuse a session's id, even to its owner" in {
    val sid = Resources.create(ctx, ResourceKindEnum.SESSION, "Who is at risk", bob.getUid)
    ctx.insertInto(WORKFLOW).set(WORKFLOW.WID, sid).set(WORKFLOW.CONTENT, "{}").execute()
    workflows.persistWorkflow(
      WorkflowEntry(sid, "Who is at risk", null, """{"operators":[]}"""),
      asBob
    )
    val vid = ctx
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(sid))
      .fetchOne(WORKFLOW_VERSION.VID)
    val versions = new WorkflowVersionResource()
    val executions = new WorkflowExecutionsResource()
    val access = new WorkflowAccessResource()

    // A copy would be a workflow made of it, and what a copy of a session is is not decided.
    a[ForbiddenException] should be thrownBy
      workflows.duplicateWorkflow(WorkflowIDs(List(sid)), asBob)
    a[ForbiddenException] should be thrownBy workflows.cloneWorkflow(sid, asBob, null)
    a[ForbiddenException] should be thrownBy
      versions.cloneVersion(vid, asBob, Map("displayedVersionId" -> 1).asJava)

    // The catalog renames and shares it, as it does every kind.
    a[ForbiddenException] should be thrownBy
      workflows.updateWorkflowName(WorkflowEntry(sid, "renamed"), asBob)
    a[ForbiddenException] should be thrownBy
      workflows.updateWorkflowDescription(WorkflowEntry(wid = sid, description = "about"), asBob)
    a[ForbiddenException] should be thrownBy access.getAccessList(sid, asBob)
    a[ForbiddenException] should be thrownBy
      access.grantAccess(sid, alice.getEmail, "READ", asBob)

    // It is never public, so nothing of publishing, nor what the hub shows.
    a[ForbiddenException] should be thrownBy workflows.makePublic(sid, asBob)
    a[ForbiddenException] should be thrownBy workflows.makePrivate(sid, asBob)
    a[ForbiddenException] should be thrownBy workflows.pinLatest(sid, asBob)
    a[ForbiddenException] should be thrownBy workflows.unpin(sid, asBob)
    a[ForbiddenException] should be thrownBy workflows.getPublishStatus(sid, asBob)
    a[ForbiddenException] should be thrownBy
      workflows.setDefaultView(sid, DefaultViewRequest("FORM"), asBob)
    a[ForbiddenException] should be thrownBy workflows.getCoverImage(sid, asBob)
    a[ForbiddenException] should be thrownBy
      workflows.setCoverImage(sid, CoverImageRequest("cover.png"), asBob)
    a[ForbiddenException] should be thrownBy workflows.deleteCoverImage(sid, asBob)

    // Read by id with no access check: a session's id is no workflow's there.
    a[NotFoundException] should be thrownBy workflows.getWorkflowType(sid)
    a[NotFoundException] should be thrownBy workflows.retrievePublicWorkflow(sid)
    workflows.getOwnerName(sid) shouldBe null
    workflows.getWorkflowName(sid) shouldBe null
    workflows.getWorkflowDescription(sid) shouldBe null
    workflows.getSize(List(sid).asJava).isEmpty shouldBe true

    // Keeping or downloading a result is stage 3's.
    val keeping = ResultExportRequest("csv", sid.intValue, "x", List(), List(), 0, 0, null, 1L)
    executions.exportResultToDataset(keeping, null, asBob).getStatus shouldBe 401
    a[WebApplicationException] should be thrownBy
      executions.getWorkflowResultDownloadability(sid, asBob)

    // What it uses: its versions and its executions are read as a workflow's are.
    versions.retrieveVersionsOfWorkflow(sid, asBob).map(_.vId) shouldBe List(vid)
    versions.retrieveVersionsOfWorkflow(sid, asAlice) shouldBe empty
    executions.retrieveExecutionsOfWorkflow(sid, asBob, null) shouldBe empty
    Resources.find(ctx, sid).map(r => (r.getName, r.getIsPublic)) shouldBe
      Some(("Who is at risk", java.lang.Boolean.FALSE))
  }

  "A workflow in a request or an answer" should "have the fields the workflow table had as columns" in {
    // The mapper of the service's endpoints.
    val mapper = Jackson.newObjectMapper()
    JSONUtils.registerWorkflowModules(mapper)

    val wid = workflows.createWorkflow(named("answered", "{}"), asBob).workflow.wid
    val answered = mapper.readTree(mapper.writeValueAsString(Workflows.find(wid).get))
    answered.fieldNames().asScala.toSet shouldBe Set(
      "wid",
      "name",
      "description",
      "content",
      "creationTime",
      "lastModifiedTime",
      "isPublic",
      "defaultView",
      "publishedVersionId",
      "publishedContent",
      "publishedName",
      "publishedDescription",
      "publishedDefaultView"
    )
    answered.get("wid").asInt shouldBe wid.intValue
    answered.get("name").asText shouldBe "answered"
    answered.get("isPublic").asBoolean shouldBe false
    answered.get("defaultView").asText shouldBe "CANVAS"
    answered.get("creationTime").isNumber shouldBe true
    answered.get("publishedContent").isNull shouldBe true

    // What the app sends to save, and to create: the fields it leaves out are null.
    val save = mapper.readValue(
      """{"wid": 7, "name": "n", "description": "d", "content": "{}"}""",
      classOf[WorkflowEntry]
    )
    save shouldBe WorkflowEntry(7, "n", "d", "{}")
    val create = mapper.readValue("""{"name": "n", "content": "{}"}""", classOf[WorkflowEntry])
    create shouldBe WorkflowEntry(name = "n", content = "{}")
    mapper
      .readValue("""{"name": "n", "content": "{}", "isPublic": true}""", classOf[WorkflowEntry])
      .isPublic shouldBe java.lang.Boolean.TRUE
  }

  "Deleting a workflow" should "delete its resource row, and deleting the resource deletes the workflow" in {
    val byEndpoint = workflows.createWorkflow(named("deleted by the endpoint"), asBob).workflow.wid
    val byResource = workflows.createWorkflow(named("deleted as a resource"), asBob).workflow.wid

    // Whoever does not own one of them is refused, and deletes nothing.
    a[ForbiddenException] should be thrownBy
      workflows.deleteWorkflow(WorkflowIDs(List(byResource, byEndpoint)), asAlice)
    Workflows.exists(byEndpoint) shouldBe true
    Workflows.exists(byResource) shouldBe true

    workflows.deleteWorkflow(WorkflowIDs(List(byEndpoint)), asBob)
    Resources.find(ctx, byEndpoint) shouldBe None
    Workflows.exists(byEndpoint) shouldBe false

    Resources.delete(ctx, byResource)
    Workflows.exists(byResource) shouldBe false
    ctx.fetchCount(WORKFLOW_VERSION, WORKFLOW_VERSION.WID.eq(byResource)) shouldBe 0
  }
}
