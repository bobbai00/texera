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

import jakarta.ws.rs.{BadRequestException, ForbiddenException, NotFoundException}
import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET,
  DATASET_VERSION,
  MODEL,
  MODEL_VERSION,
  RESOURCE,
  RESOURCE_ACCESS,
  WORKFLOW_COMPUTING_UNIT,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{
  PrivilegeEnum,
  ResourceKindEnum,
  UserRoleEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, SqlServer}
import org.apache.texera.resource.ResourceAccess.Reached
import org.jooq.impl.DSL
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import scala.jdk.CollectionConverters._

/**
  * What the services of each kind ask of the one access rule: a level on a resource of their
  * own kind, who is a collaborator and who a passer-by, the rule as rows to join, the owner
  * whatever the access list says, a public resource listed once, who reaches a resource, a
  * refusal as an answer, the resources of a repository, the numbering of versions, the size of
  * a resource by its latest version, and a computing unit's own rule on top of the one rule.
  */
class ResourceKindsSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val bob = newUser("bob")
  private val alice = newUser("alice")
  private val carol = newUser("carol")

  private def ctx = getDSLContext

  private def make(
      kind: ResourceKindEnum,
      name: String,
      creator: User,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None
  ): Integer =
    Resources.create(ctx, kind, name, creator.getUid, isPublic = isPublic, createdIn = createdIn)

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice, carol).foreach(users.insert)
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = shutdownDB()

  "A level asked of one kind" should "be what the rule gives on a resource of that kind" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.WRITE)
    ResourceAccess.grant(ctx, workflow, carol.getUid, PrivilegeEnum.READ)
    def level(user: User) =
      ResourceAccess.levelOf(ctx, workflow, user.getUid, ResourceKindEnum.WORKFLOW)
    level(bob) shouldBe AccessLevel.Own
    level(alice) shouldBe AccessLevel.Write
    level(carol) shouldBe AccessLevel.Read
  }

  it should "be NONE on a resource of another kind, whatever the user may do with it" in {
    val dataset = make(ResourceKindEnum.DATASET, "d", bob, isPublic = true)
    ResourceAccess.levelOf(ctx, dataset, bob.getUid) shouldBe AccessLevel.Own
    ResourceAccess.levelOf(
      ctx,
      dataset,
      bob.getUid,
      ResourceKindEnum.WORKFLOW
    ) shouldBe AccessLevel.None
    ResourceAccess.levelOf(
      ctx,
      987654,
      bob.getUid,
      ResourceKindEnum.WORKFLOW
    ) shouldBe AccessLevel.None
  }

  "A level" should "say WRITE in the words of an access list for whoever may change it, the owner too" in {
    AccessLevel.Own.privilege shouldBe PrivilegeEnum.WRITE
    AccessLevel.Write.privilege shouldBe PrivilegeEnum.WRITE
    AccessLevel.Read.privilege shouldBe PrivilegeEnum.READ
    AccessLevel.None.privilege shouldBe PrivilegeEnum.NONE
  }

  "A viewer who is not signed in" should "read what is public and nothing else" in {
    val shown = make(ResourceKindEnum.WORKFLOW, "shown", bob, isPublic = true)
    val kept = make(ResourceKindEnum.WORKFLOW, "kept", bob)
    val nobody: Integer = null
    ResourceAccess.levelOf(ctx, shown, nobody) shouldBe AccessLevel.Read
    ResourceAccess.levelOf(ctx, kept, nobody) shouldBe AccessLevel.None
    ResourceAccess.reaches(ctx, shown, nobody) shouldBe false
    ResourceAccess.list(ctx, nobody) shouldBe empty
    ResourceAccess.list(ctx, nobody, withPublic = true).map(_._1.getRid) shouldBe Seq(shown)
  }

  "reaches" should "tell whose a public resource is, or who it is shared with, from who passes by" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, isPublic = true)
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.reaches(ctx, workflow, bob.getUid) shouldBe true
    ResourceAccess.reaches(ctx, workflow, alice.getUid) shouldBe true
    // Carol reads it as Alice does, and only because it is public.
    ResourceAccess.levelOf(ctx, workflow, carol.getUid) shouldBe AccessLevel.Read
    ResourceAccess.reaches(ctx, workflow, carol.getUid) shouldBe false
    ResourceAccess.reaches(ctx, 987654, bob.getUid) shouldBe false
  }

  it should "hold for whoever the conversation that made it is shared with" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, createdIn = Some(chat))
    ResourceAccess.reaches(ctx, workflow, alice.getUid) shouldBe false
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.reaches(ctx, workflow, alice.getUid) shouldBe true
  }

  "check" should "answer with the resource, or with why not" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    ResourceAccess.check(ctx, workflow, alice.getUid, AccessLevel.Read) shouldBe
      Left(Refusal.NotFound(s"No resource $workflow."))
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.check(ctx, workflow, alice.getUid, AccessLevel.Read).map(_._2.level) shouldBe
      Right(AccessLevel.Read)
    ResourceAccess.check(ctx, workflow, alice.getUid, AccessLevel.Write) shouldBe
      Left(Refusal.Forbidden("You need edit access to workflow \"w\"."))
    ResourceAccess.check(ctx, workflow, alice.getUid, AccessLevel.Write).left.map(_.status) shouldBe
      Left(403)
  }

  "reached" should "be the list of the rule as rows that join to a kind's own" in {
    val bobs = make(ResourceKindEnum.WORKFLOW, "bobs", bob)
    val shared = make(ResourceKindEnum.WORKFLOW, "shared", bob)
    ResourceAccess.grant(ctx, shared, alice.getUid, PrivilegeEnum.READ)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val made = make(ResourceKindEnum.WORKFLOW, "made", bob, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val public = make(ResourceKindEnum.WORKFLOW, "public", bob, isPublic = true)
    val alices = make(ResourceKindEnum.WORKFLOW, "alices", alice)
    make(ResourceKindEnum.DATASET, "a dataset", alice)

    val workflows = ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW)

    /** Each workflow's name with the standing of Alice and whether it is shared with her. */
    def rows(withPublic: Boolean) = {
      val reached = ResourceAccess.reached(ctx, alice.getUid, workflows, withPublic)
      ctx
        .select(RESOURCE.NAME, Reached.LEVEL, Reached.THROUGH, Reached.SHARED)
        .from(RESOURCE)
        .join(reached)
        .on(Reached.RID.eq(RESOURCE.RID))
        .fetch()
        .asScala
        .map(row =>
          row.get(RESOURCE.NAME) -> ((Reached.standing(row), row.get(Reached.SHARED).booleanValue))
        )
        .toMap
    }

    rows(withPublic = false) shouldBe Map(
      "shared" -> ((ResourceAccess.Standing(AccessLevel.Read, None), true)),
      "made" -> ((ResourceAccess.Standing(AccessLevel.Write, Some(chat)), true)),
      "alices" -> ((ResourceAccess.Standing(AccessLevel.Own, None), true))
    )
    rows(withPublic = true) shouldBe rows(withPublic = false) +
      ("public" -> ((ResourceAccess.Standing(AccessLevel.Read, None), false)))

    // The rows agree with the list they stand for.
    ResourceAccess.list(ctx, alice.getUid, workflows).map(_._1.getRid).toSet shouldBe
      Set(shared, made, alices)
    // As a subquery, they are the ids a user reaches.
    ctx
      .select(Reached.RID)
      .from(ResourceAccess.reached(ctx, bob.getUid, workflows))
      .fetch(Reached.RID)
      .asScala
      .toSet shouldBe Set(bobs, shared, made, public)
  }

  it should "hold only what is public for a viewer who is not signed in" in {
    val shown = make(ResourceKindEnum.WORKFLOW, "shown", bob, isPublic = true)
    make(ResourceKindEnum.WORKFLOW, "kept", bob)
    val nobody: Integer = null
    ctx.select(Reached.RID).from(ResourceAccess.reached(ctx, nobody)).fetch() shouldBe empty
    val rows = ctx
      .select(Reached.RID, Reached.LEVEL, Reached.SHARED)
      .from(ResourceAccess.reached(ctx, nobody, withPublic = true))
      .fetch()
      .asScala
      .map(row => (row.value1(), row.value2(), row.value3()))
    rows shouldBe Seq((shown, Integer.valueOf(AccessLevel.Read.rank), java.lang.Boolean.FALSE))
  }

  "A row for the owner in a resource's access list" should "not lower the owner, nor hold the resource twice for them" in {
    // grant never writes one, since it refuses the owner: it is put here as a hand-made row is.
    val model = make(ResourceKindEnum.MODEL, "m", bob)
    ResourceFixtures.share(ctx, model, bob.getUid, PrivilegeEnum.READ)
    def ownersRow =
      Option(
        ctx
          .select(RESOURCE_ACCESS.PRIVILEGE)
          .from(RESOURCE_ACCESS)
          .where(RESOURCE_ACCESS.RID.eq(model).and(RESOURCE_ACCESS.UID.eq(bob.getUid)))
          .fetchOne(RESOURCE_ACCESS.PRIVILEGE)
      )
    val owned = ResourceAccess.Standing(AccessLevel.Own, None)

    ResourceAccess.levelOf(ctx, model, bob.getUid, ResourceKindEnum.MODEL) shouldBe AccessLevel.Own
    ResourceAccess.find(ctx, model, bob.getUid).map(_._2) shouldBe Some(owned)
    for (withPublic <- Seq(false, true)) {
      ResourceAccess
        .list(ctx, bob.getUid, withPublic = withPublic)
        .map { case (resource, standing) => (resource.getRid, standing) } shouldBe
        Seq((model, owned))
    }
    ctx
      .select(Reached.RID, Reached.LEVEL)
      .from(ResourceAccess.reached(ctx, bob.getUid))
      .fetch()
      .asScala
      .map(row => (row.value1(), AccessLevel.ofRank(row.value2().intValue))) shouldBe
      Seq((model, AccessLevel.Own))
    ResourceAccess.people(ctx, Seq(model)) shouldBe Map(model -> Seq(bob.getUid))

    // A grant does not change the row: the owner is refused, and the row is as it was.
    a[BadRequestException] should be thrownBy
      ResourceAccess.grant(ctx, model, bob.getUid, PrivilegeEnum.WRITE)
    ownersRow shouldBe Some(PrivilegeEnum.READ)
    // Taking the row back takes nothing from the owner.
    ResourceAccess.revoke(ctx, model, bob.getUid) shouldBe true
    ownersRow shouldBe None
    ResourceAccess.levelOf(ctx, model, bob.getUid) shouldBe AccessLevel.Own
  }

  "entries" should "leave the owner out, even when a row for them is in the list" in {
    val model = make(ResourceKindEnum.MODEL, "m", bob)
    ResourceFixtures.share(ctx, model, bob.getUid, PrivilegeEnum.READ)
    ResourceAccess.grant(ctx, model, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.entries(ctx, model).map(_.uid) shouldBe Seq(alice.getUid)
  }

  "A public resource" should "be listed once among the public ones, at the level of whoever lists it" in {
    val public = make(ResourceKindEnum.DATASET, "public", bob, isPublic = true)
    ResourceAccess.grant(ctx, public, alice.getUid, PrivilegeEnum.WRITE)
    val kept = make(ResourceKindEnum.DATASET, "kept", bob)

    def listed(user: User, withPublic: Boolean) =
      ResourceAccess
        .list(ctx, user.getUid, withPublic = withPublic)
        .map { case (resource, standing) => (resource.getRid, standing) }
        .sortBy(_._1.intValue)
    val owned = ResourceAccess.Standing(AccessLevel.Own, None)

    listed(bob, withPublic = true) shouldBe Seq((public, owned), (kept, owned))
    listed(alice, withPublic = true) shouldBe
      Seq((public, ResourceAccess.Standing(AccessLevel.Write, None)))
    listed(carol, withPublic = true) shouldBe
      Seq((public, ResourceAccess.Standing(AccessLevel.Read, None)))
    listed(carol, withPublic = false) shouldBe empty

    // As rows to join, the same, and shared with its owner and its sharee only.
    def reachedBy(user: User) =
      ctx
        .select(Reached.RID, Reached.LEVEL, Reached.SHARED)
        .from(ResourceAccess.reached(ctx, user.getUid, withPublic = true))
        .fetch()
        .asScala
        .map(row =>
          (row.value1(), AccessLevel.ofRank(row.value2().intValue), row.value3().booleanValue)
        )
        .sortBy(_._1.intValue)
    reachedBy(bob) shouldBe Seq((public, AccessLevel.Own, true), (kept, AccessLevel.Own, true))
    reachedBy(alice) shouldBe Seq((public, AccessLevel.Write, true))
    reachedBy(carol) shouldBe Seq((public, AccessLevel.Read, false))
  }

  "Repositories.idsOf" should "answer every dataset and every model whose repository has the name" in {
    val first = ResourceFixtures.dataset(ctx, bob.getUid, "first", repositoryName = "shared")
    val second = ResourceFixtures.dataset(ctx, alice.getUid, "second", repositoryName = "shared")
    val model = ResourceFixtures.model(ctx, bob.getUid, "model", repositoryName = "shared")
    val other = ResourceFixtures.model(ctx, bob.getUid, "other", repositoryName = "others")
    // A repository is asked for by its own name, not by the name of what it belongs to.
    ResourceFixtures.dataset(ctx, carol.getUid, "shared", repositoryName = "carols")

    val (datasets, models) = Repositories.idsOf(ctx, "shared")
    datasets.sortBy(_.intValue) shouldBe List(first, second)
    models shouldBe List(model)
    Repositories.idsOf(ctx, "others") shouldBe ((Nil, List(other)))
    Repositories.idsOf(ctx, "nothing") shouldBe ((Nil, Nil))
  }

  "people" should "be a resource's owner, its access list, and those of the conversation that made it" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    ResourceAccess.grant(ctx, chat, carol.getUid, PrivilegeEnum.READ)
    val made = make(ResourceKindEnum.WORKFLOW, "made", alice, createdIn = None)
    val inChat = make(ResourceKindEnum.WORKFLOW, "in chat", bob, createdIn = Some(chat))
    ResourceAccess.grant(ctx, made, bob.getUid, PrivilegeEnum.READ)
    val public = make(ResourceKindEnum.WORKFLOW, "public", carol, isPublic = true)

    val people = ResourceAccess.people(ctx, Seq(made, inChat, public, 987654))
    people(made).toSet shouldBe Set(alice.getUid, bob.getUid)
    people(inChat).toSet shouldBe Set(bob.getUid, carol.getUid)
    people(public) shouldBe Seq(carol.getUid)
    people.get(987654) shouldBe None
    ResourceAccess.people(ctx, Seq.empty) shouldBe empty
  }

  "tryCreate" should "answer with the refusal that create raises" in {
    Resources.tryCreate(ctx, ResourceKindEnum.WORKFLOW, "  ", bob.getUid) shouldBe
      Left(Refusal.BadRequest("A resource needs a name."))
    Resources
      .tryCreate(ctx, ResourceKindEnum.WORKFLOW, "w" * 257, bob.getUid)
      .left
      .map(_.status) shouldBe
      Left(400)

    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    def inChat(creator: User) =
      Resources.tryCreate(
        ctx,
        ResourceKindEnum.WORKFLOW,
        "w",
        creator.getUid,
        createdIn = Some(chat)
      )
    inChat(alice) shouldBe Left(Refusal.NotFound(s"No resource $chat."))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    inChat(alice).left.map(_.status) shouldBe Left(403)
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val made =
      inChat(alice).getOrElse(fail("a user who may write in the chat makes a resource in it"))
    Resources.find(ctx, made).map(_.getCreatedIn) shouldBe Some(chat)
    // Nothing was made by the requests that were refused.
    ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)) shouldBe 1

    val workflow = make(ResourceKindEnum.WORKFLOW, "plain", bob)
    Resources.tryCreate(
      ctx,
      ResourceKindEnum.DATASET,
      "d",
      bob.getUid,
      createdIn = Some(workflow)
    ) shouldBe Left(Refusal.BadRequest(s"Resource $workflow is not a conversation."))
  }

  "tryUpdate" should "change what is given, and answer with the refusal that update raises" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "before", bob)
    Resources.tryUpdate(
      ctx,
      workflow,
      name = Some(" after "),
      description = Some(Some("d"))
    ) shouldBe None
    val changed = Resources.find(ctx, workflow).get
    (changed.getName, changed.getDescription) shouldBe (("after", "d"))

    Resources.tryUpdate(ctx, workflow, name = Some(""), description = Some(None)) shouldBe
      Some(Refusal.BadRequest("A resource needs a name."))
    // A refused change changes nothing, the description it came with included.
    Resources.find(ctx, workflow).map(_.getDescription) shouldBe Some("d")
  }

  "A resource's versions" should "be numbered 1, 2, 3 within the resource, in the order they are made" in {
    val first = ResourceFixtures.workflow(ctx, bob.getUid, "first")
    val second = ResourceFixtures.workflow(ctx, bob.getUid, "second")

    def addVersion(wid: Integer): Integer =
      SqlServer.withTransaction(ctx) { tx =>
        val vno = Versions.next(tx, wid, WORKFLOW_VERSION.WID, WORKFLOW_VERSION.VNO)
        tx.insertInto(WORKFLOW_VERSION)
          .set(WORKFLOW_VERSION.WID, wid)
          .set(WORKFLOW_VERSION.VNO, vno)
          .set(WORKFLOW_VERSION.CONTENT, "[]")
          .execute()
        vno
      }

    Seq(addVersion(first), addVersion(first), addVersion(second), addVersion(first)) shouldBe
      Seq(1, 2, 1, 3).map(Integer.valueOf)
    ctx
      .select(DSL.max(WORKFLOW_VERSION.VNO))
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(second))
      .fetchOne()
      .value1() shouldBe 1
  }

  it should "take two numbers when two are made at once" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "busy")
    val each = 8
    val workers = (1 to 4).map { _ =>
      new Thread(() =>
        (1 to each).foreach { _ =>
          SqlServer.withTransaction(ctx) { tx =>
            tx.insertInto(WORKFLOW_VERSION)
              .set(WORKFLOW_VERSION.WID, wid)
              .set(
                WORKFLOW_VERSION.VNO,
                Versions.next(tx, wid, WORKFLOW_VERSION.WID, WORKFLOW_VERSION.VNO)
              )
              .set(WORKFLOW_VERSION.CONTENT, "[]")
              .execute()
          }
        }
      )
    }
    workers.foreach(_.start())
    workers.foreach(_.join())
    ctx
      .select(WORKFLOW_VERSION.VNO)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .orderBy(WORKFLOW_VERSION.VNO)
      .fetch(WORKFLOW_VERSION.VNO)
      .asScala shouldBe (1 to 4 * each).map(Integer.valueOf)
  }

  "The size of a resource" should "be the bytes of its latest version, whatever the earlier ones held" in {
    val sized = ResourceFixtures.dataset(ctx, bob.getUid, "sized")
    val other = ResourceFixtures.dataset(ctx, bob.getUid, "other")
    val size = Versions.latestSize(
      DATASET.DID,
      DATASET_VERSION.DID,
      DATASET_VERSION.VNO,
      DATASET_VERSION.SIZE_BYTES
    )
    def sizes: Map[Integer, Long] =
      ctx
        .select(DATASET.DID, size)
        .from(DATASET)
        .fetch()
        .asScala
        .map(row => row.value1() -> row.value2().longValue)
        .toMap

    // No version: a row each all the same, which says 0.
    sizes shouldBe Map(sized -> 0L, other -> 0L)

    ResourceFixtures.datasetVersion(ctx, sized, bob.getUid, sizeBytes = 100L)
    sizes shouldBe Map(sized -> 100L, other -> 0L)

    // The latest by its number: not the largest, not the sum, and not another resource's.
    ResourceFixtures.datasetVersion(ctx, sized, bob.getUid, sizeBytes = 42L)
    ResourceFixtures.datasetVersion(ctx, other, bob.getUid, sizeBytes = 7L)
    sizes shouldBe Map(sized -> 42L, other -> 7L)

    // A latest version that holds nothing is 0, not what the one before it held.
    ResourceFixtures.datasetVersion(ctx, sized, bob.getUid, sizeBytes = 0L)
    sizes shouldBe Map(sized -> 0L, other -> 7L)
  }

  it should "be asked of the kind's own versions, and take a name to be selected by" in {
    // A dataset and a model, each with one version: neither is sized by the other's.
    val dataset = ResourceFixtures.dataset(ctx, bob.getUid, "d")
    val model = ResourceFixtures.model(ctx, bob.getUid, "m")
    ResourceFixtures.datasetVersion(ctx, dataset, bob.getUid, sizeBytes = 11L)
    ResourceFixtures.modelVersion(ctx, model, bob.getUid, sizeBytes = 2048L)
    ResourceFixtures.modelVersion(ctx, model, bob.getUid, sizeBytes = 4096L)

    val size = Versions
      .latestSize(MODEL.MID, MODEL_VERSION.MID, MODEL_VERSION.VNO, MODEL_VERSION.SIZE_BYTES)
      .as("size")
    val row = ctx.select(MODEL.MID, size).from(MODEL).fetchOne()
    row.get(MODEL.MID) shouldBe model
    row.get(size).longValue shouldBe 4096L
    row.get("size", classOf[java.lang.Long]).longValue shouldBe 4096L
  }

  // --- computing units ---

  private def unitOf(owner: User, createdIn: Option[Integer] = None): Integer =
    ComputingUnits.create(
      ctx,
      owner.getUid,
      s"${owner.getName}'s unit",
      WorkflowComputingUnitTypeEnum.local,
      "http://localhost:8085",
      "{}",
      createdIn
    )

  private def unitLevel(cuid: Integer, user: User, sharing: Boolean): AccessLevel =
    ComputingUnits.levelOf(ctx, cuid, user.getUid, sharing)

  "A computing unit" should "be its owner's, and what its access list gives others, while units are shared" in {
    val cuid = unitOf(bob)
    ResourceAccess.grant(ctx, cuid, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.grant(ctx, cuid, carol.getUid, PrivilegeEnum.WRITE)
    unitLevel(cuid, bob, sharing = true) shouldBe AccessLevel.Own
    unitLevel(cuid, alice, sharing = true) shouldBe AccessLevel.Read
    unitLevel(cuid, carol, sharing = true) shouldBe AccessLevel.Write
    ResourceAccess.revoke(ctx, cuid, carol.getUid)
    unitLevel(cuid, carol, sharing = true) shouldBe AccessLevel.None
    ComputingUnits.levelOf(ctx, 987654, bob.getUid, sharing = true) shouldBe AccessLevel.None
    // What the access-control service tells a unit each one may do, in the words of a list.
    Seq(bob, alice, carol).map(unitLevel(cuid, _, sharing = true).privilege) shouldBe
      Seq(PrivilegeEnum.WRITE, PrivilegeEnum.READ, PrivilegeEnum.NONE)
  }

  it should "be its owner's alone while units are not shared, whatever its access list says" in {
    val cuid = unitOf(bob)
    ResourceAccess.grant(ctx, cuid, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.grant(ctx, cuid, carol.getUid, PrivilegeEnum.WRITE)
    // A row for the owner does not lower them either way.
    ResourceFixtures.share(ctx, cuid, bob.getUid, PrivilegeEnum.READ)
    unitLevel(cuid, bob, sharing = false) shouldBe AccessLevel.Own
    unitLevel(cuid, alice, sharing = false) shouldBe AccessLevel.None
    unitLevel(cuid, carol, sharing = false) shouldBe AccessLevel.None
    unitLevel(cuid, bob, sharing = true) shouldBe AccessLevel.Own
  }

  it should "reach whoever the conversation that made it is shared with, only while units are shared" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val cuid = unitOf(bob, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    unitLevel(cuid, alice, sharing = true) shouldBe AccessLevel.Write
    unitLevel(cuid, alice, sharing = false) shouldBe AccessLevel.None
    ResourceAccess.revoke(ctx, chat, alice.getUid)
    unitLevel(cuid, alice, sharing = true) shouldBe AccessLevel.None
  }

  it should "be no unit by the id of another kind, whoever owns what the id names" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, isPublic = true)
    unitLevel(workflow, bob, sharing = true) shouldBe AccessLevel.None
    unitLevel(workflow, alice, sharing = true) shouldBe AccessLevel.None
    ComputingUnits.find(ctx, workflow) shouldBe None
  }

  "ComputingUnits.reached" should "be the units the rule gives a user, and only their own while units are not shared" in {
    val bobs = unitOf(bob)
    val alices = unitOf(alice)
    ResourceAccess.grant(ctx, alices, bob.getUid, PrivilegeEnum.READ)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", carol)
    val carols = unitOf(carol, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, bob.getUid, PrivilegeEnum.WRITE)
    unitOf(carol)
    make(ResourceKindEnum.WORKFLOW, "bob's workflow", bob)

    def reached(sharing: Boolean): Map[Integer, AccessLevel] =
      ctx
        .select(Reached.RID, Reached.LEVEL)
        .from(ComputingUnits.reached(ctx, bob.getUid, sharing))
        .fetch()
        .asScala
        .map(row => row.value1() -> AccessLevel.ofRank(row.value2().intValue))
        .toMap

    reached(sharing = true) shouldBe Map(
      bobs -> AccessLevel.Own,
      alices -> AccessLevel.Read,
      carols -> AccessLevel.Write
    )
    reached(sharing = false) shouldBe Map(bobs -> AccessLevel.Own)
  }

  "ComputingUnits.create" should "make a unit's resource row and its own row with one id, which delete takes both of" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "made first", bob)
    val cuid = unitOf(bob)
    // The ids of every kind are one sequence.
    cuid should not be workflow
    val resource = Resources.find(ctx, cuid).get
    (resource.getKind, resource.getOwnerUid, resource.getCreatedBy, resource.getCreatedIn) shouldBe
      ((ResourceKindEnum.COMPUTING_UNIT, bob.getUid, bob.getUid, null))
    val unit = ComputingUnits.find(ctx, cuid).get
    unit shouldBe ComputingUnitEntry(
      cuid = cuid,
      uid = bob.getUid,
      name = "bob's unit",
      creationTime = resource.getCreationTime,
      `type` = WorkflowComputingUnitTypeEnum.local,
      uri = "http://localhost:8085",
      resource = "{}"
    )
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(cuid)) shouldBe 0

    ComputingUnits.delete(ctx, cuid)
    Resources.find(ctx, cuid) shouldBe None
    ctx.fetchExists(WORKFLOW_COMPUTING_UNIT, WORKFLOW_COMPUTING_UNIT.CUID.eq(cuid)) shouldBe false
  }

  it should "make nothing in a conversation its creator may not write in" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    a[NotFoundException] should be thrownBy unitOf(alice, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy unitOf(alice, createdIn = Some(chat))
    ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.COMPUTING_UNIT)) shouldBe 0
    ctx.fetchCount(WORKFLOW_COMPUTING_UNIT) shouldBe 0
  }
}
