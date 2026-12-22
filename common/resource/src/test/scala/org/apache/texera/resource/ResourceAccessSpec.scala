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
import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  RESOURCE_ACCESS,
  RESULT,
  RESULT_SOURCE
}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/**
  * The one access rule: owner, access list, public, through the conversation a resource was made
  * in and the project it is in, and, for a result a workflow keeps, through what it was made from.
  */
class ResourceAccessSpec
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
  private val dan = newUser("dan")

  private def ctx = getDSLContext

  private def make(
      kind: ResourceKindEnum,
      name: String,
      creator: User,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Integer =
    Resources.create(
      ctx,
      kind,
      name,
      creator.getUid,
      isPublic = isPublic,
      createdIn = createdIn,
      project = project
    )

  private def projectOf(rid: Integer): Option[Integer] =
    Resources.find(ctx, rid).flatMap(r => Option(r.getProject))

  private def level(rid: Integer, user: User): AccessLevel =
    ResourceAccess.levelOf(ctx, rid, user.getUid)

  // A result a workflow keeps, owned by `creator`, made from `sources`, as Results makes one.
  private def keptResult(creator: User, sources: Integer*): Integer = {
    val rid = make(ResourceKindEnum.RESULT, "result", creator)
    ctx.insertInto(RESULT).set(RESULT.RID, rid).set(RESULT.NODE, s"node-$rid").execute()
    sources.foreach(source =>
      ctx
        .insertInto(RESULT_SOURCE)
        .set(RESULT_SOURCE.RID, rid)
        .set(RESULT_SOURCE.SOURCE, source)
        .execute()
    )
    rid
  }

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice, carol, dan).foreach(users.insert)
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = shutdownDB()

  "A resource" should "be its owner's to own and nobody else's to see" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    level(workflow, bob) shouldBe AccessLevel.Own
    level(workflow, alice) shouldBe AccessLevel.None
  }

  it should "give a user what its access list says" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.READ)
    level(workflow, alice) shouldBe AccessLevel.Read
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.WRITE)
    level(workflow, alice) shouldBe AccessLevel.Write
    ResourceAccess.entries(ctx, workflow).map(e => (e.email, e.privilege)) shouldBe
      Seq(("alice@test.com", PrivilegeEnum.WRITE))
    ResourceAccess.revoke(ctx, workflow, alice.getUid) shouldBe true
    level(workflow, alice) shouldBe AccessLevel.None
    ResourceAccess.revoke(ctx, workflow, alice.getUid) shouldBe false
  }

  it should "be readable by everyone when it is public, and no more than readable" in {
    val dataset = make(ResourceKindEnum.DATASET, "d", bob, isPublic = true)
    level(dataset, alice) shouldBe AccessLevel.Read
    level(dataset, bob) shouldBe AccessLevel.Own
  }

  it should "never have its owner in its access list" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    a[BadRequestException] should be thrownBy
      ResourceAccess.grant(ctx, workflow, bob.getUid, PrivilegeEnum.WRITE)
    a[BadRequestException] should be thrownBy
      ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.NONE)
  }

  "A resource made in a conversation" should "be shared with whoever the conversation is shared with" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, createdIn = Some(chat))
    level(workflow, alice) shouldBe AccessLevel.None

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    level(workflow, alice) shouldBe AccessLevel.Read
    ResourceAccess.find(ctx, workflow, alice.getUid).get._2.through shouldBe Some(chat)

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    level(workflow, alice) shouldBe AccessLevel.Write

    ResourceAccess.revoke(ctx, chat, alice.getUid)
    level(workflow, alice) shouldBe AccessLevel.None
  }

  it should "give the conversation's owner write and not ownership" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    // Alice's message had the agent make the workflow, in Bob's chat: it is hers, and Bob's to edit.
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", alice, createdIn = Some(chat))
    level(workflow, alice) shouldBe AccessLevel.Own
    level(workflow, bob) shouldBe AccessLevel.Write
    ResourceAccess.find(ctx, workflow, alice.getUid).get._2.through shouldBe None
  }

  it should "keep the higher of what the resource and the conversation give" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.WRITE)
    val standing = ResourceAccess.find(ctx, workflow, alice.getUid).get._2
    standing.level shouldBe AccessLevel.Write
    standing.through shouldBe None
  }

  it should "need write access to the conversation to be made in it" in {
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    a[NotFoundException] should be thrownBy
      make(ResourceKindEnum.WORKFLOW, "w", alice, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy
      make(ResourceKindEnum.WORKFLOW, "w", alice, createdIn = Some(chat))
    val workflow = make(ResourceKindEnum.WORKFLOW, "plain", bob)
    a[BadRequestException] should be thrownBy
      make(ResourceKindEnum.DATASET, "d", bob, createdIn = Some(workflow))
    a[BadRequestException] should be thrownBy
      make(ResourceKindEnum.CONVERSATION, "nested", bob, createdIn = Some(chat))
  }

  "require" should "hide what a user cannot read and refuse what they cannot do" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    a[NotFoundException] should be thrownBy
      ResourceAccess.require(ctx, workflow, alice.getUid, AccessLevel.Read)
    a[NotFoundException] should be thrownBy
      ResourceAccess.require(ctx, 987654, alice.getUid, AccessLevel.Read)
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.require(ctx, workflow, alice.getUid, AccessLevel.Read)._1.getName shouldBe "w"
    a[ForbiddenException] should be thrownBy
      ResourceAccess.require(ctx, workflow, alice.getUid, AccessLevel.Write)
    a[ForbiddenException] should be thrownBy
      ResourceAccess.require(ctx, workflow, alice.getUid, AccessLevel.Own)
  }

  "list" should "hold what is a user's, what is shared with them, and what a shared conversation made" in {
    val bobs = make(ResourceKindEnum.WORKFLOW, "bobs", bob)
    val shared = make(ResourceKindEnum.WORKFLOW, "shared", bob)
    ResourceAccess.grant(ctx, shared, alice.getUid, PrivilegeEnum.READ)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val made = make(ResourceKindEnum.WORKFLOW, "made", bob, createdIn = Some(chat))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val public = make(ResourceKindEnum.WORKFLOW, "public", bob, isPublic = true)
    val alices = make(ResourceKindEnum.DATASET, "alices", alice)

    val mine = ResourceAccess.list(ctx, alice.getUid).map { case (r, s) => r.getRid -> s }.toMap
    mine.keySet shouldBe Set(shared, chat, made, alices)
    mine.keySet should not contain bobs
    mine(shared).level shouldBe AccessLevel.Read
    mine(chat).level shouldBe AccessLevel.Write
    mine(made) shouldBe ResourceAccess.Standing(AccessLevel.Write, Some(chat))
    mine(alices).level shouldBe AccessLevel.Own

    val withPublic =
      ResourceAccess.list(ctx, alice.getUid, withPublic = true).map(_._1.getRid).toSet
    withPublic shouldBe Set(shared, chat, made, alices, public)

    val workflowsOnly = ResourceAccess
      .list(ctx, alice.getUid, where = ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW))
      .map(_._1.getRid)
      .toSet
    workflowsOnly shouldBe Set(shared, made)

    ResourceAccess.list(ctx, carol.getUid) shouldBe empty
    ResourceAccess.madeIn(ctx, chat).map(_.getRid) shouldBe Seq(made)
  }
  "A resource in a project" should "be shared with whoever the project is shared with, up to write" in {
    // The design's example: Bob's lab, shared with Alice at write and with Carol at read.
    val lab = make(ResourceKindEnum.PROJECT, "Brain imaging lab", bob)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.WRITE)
    ResourceAccess.grant(ctx, lab, carol.getUid, PrivilegeEnum.READ)
    val spots = make(ResourceKindEnum.WORKFLOW, "Spots by brain region", bob, project = Some(lab))
    val counts = make(ResourceKindEnum.DATASET, "Cell counts", alice, project = Some(lab))

    Seq(lab, spots, counts).map(level(_, bob)) shouldBe
      Seq(AccessLevel.Own, AccessLevel.Own, AccessLevel.Write)
    Seq(lab, spots, counts).map(level(_, alice)) shouldBe
      Seq(AccessLevel.Write, AccessLevel.Write, AccessLevel.Own)
    Seq(lab, spots, counts).map(level(_, carol)) shouldBe
      Seq(AccessLevel.Read, AccessLevel.Read, AccessLevel.Read)
    Seq(lab, spots, counts).map(level(_, dan)) shouldBe Seq.fill(3)(AccessLevel.None)

    ResourceAccess.find(ctx, spots, carol.getUid).get._2.through shouldBe Some(lab)
    ResourceAccess.find(ctx, counts, alice.getUid).get._2.through shouldBe None
    ResourceAccess.people(ctx, Seq(spots))(spots) shouldBe
      Seq(bob, alice, carol).map(_.getUid).sortBy(_.intValue)

    // Taking Carol off the project takes back what it gave her, with nothing to undo elsewhere.
    ResourceAccess.revoke(ctx, lab, carol.getUid)
    level(spots, carol) shouldBe AccessLevel.None
  }

  it should "keep the highest of what the resource, its conversation and its project give" in {
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob, project = Some(lab))
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, createdIn = Some(chat))
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.find(ctx, workflow, alice.getUid).get._2 shouldBe
      ResourceAccess.Standing(AccessLevel.Read, Some(lab))
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    ResourceAccess.find(ctx, workflow, alice.getUid).get._2 shouldBe
      ResourceAccess.Standing(AccessLevel.Write, Some(chat))
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.WRITE)
    ResourceAccess.find(ctx, workflow, alice.getUid).get._2 shouldBe
      ResourceAccess.Standing(AccessLevel.Write, None)
  }

  it should "reach one step: a chat in a project does not pass the project on to what it made" in {
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob, createdIn = Some(chat))
    // Moving the chat in leaves what it made where it was.
    Resources.move(ctx, Resources.find(ctx, chat).get, Some(lab), bob.getUid)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.WRITE)
    level(chat, alice) shouldBe AccessLevel.Write
    projectOf(workflow) shouldBe None
    level(workflow, alice) shouldBe AccessLevel.None
  }

  "A project" should "list what is in it for its members, and leave it to its owners when deleted" in {
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    val inLab = make(ResourceKindEnum.WORKFLOW, "in", bob, project = Some(lab))
    val outside = make(ResourceKindEnum.WORKFLOW, "out", bob)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    ResourceAccess.list(ctx, alice.getUid).map(_._1.getRid).toSet shouldBe Set(lab, inLab)

    Resources.delete(ctx, lab)
    projectOf(inLab) shouldBe None
    level(inLab, bob) shouldBe AccessLevel.Own
    level(inLab, alice) shouldBe AccessLevel.None
    level(outside, bob) shouldBe AccessLevel.Own
  }

  it should "never be public, nor in a project, nor made in a conversation" in {
    a[BadRequestException] should be thrownBy make(
      ResourceKindEnum.PROJECT,
      "p",
      bob,
      isPublic = true
    )
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    a[BadRequestException] should be thrownBy
      Resources.update(ctx, lab, isPublic = Some(true))
    a[BadRequestException] should be thrownBy
      make(ResourceKindEnum.PROJECT, "nested", bob, project = Some(lab))
    a[BadRequestException] should be thrownBy
      Resources.move(ctx, Resources.find(ctx, lab).get, Some(lab), bob.getUid)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob)
    a[BadRequestException] should be thrownBy
      make(ResourceKindEnum.PROJECT, "from a chat", bob, createdIn = Some(chat))
  }

  "Making something in a project" should "need write access to the project" in {
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    a[NotFoundException] should be thrownBy
      make(ResourceKindEnum.WORKFLOW, "w", alice, project = Some(lab))
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy
      make(ResourceKindEnum.WORKFLOW, "w", alice, project = Some(lab))
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.WRITE)
    projectOf(make(ResourceKindEnum.WORKFLOW, "w", alice, project = Some(lab))) shouldBe Some(lab)

    val workflow = make(ResourceKindEnum.WORKFLOW, "not a project", bob)
    a[BadRequestException] should be thrownBy
      make(ResourceKindEnum.DATASET, "d", bob, project = Some(workflow))
  }

  it should "put what a chat makes in the chat's project, unless the request names another" in {
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    val other = make(ResourceKindEnum.PROJECT, "other", bob)
    val chat = make(ResourceKindEnum.CONVERSATION, "chat", bob, project = Some(lab))
    projectOf(chat) shouldBe Some(lab)
    projectOf(make(ResourceKindEnum.WORKFLOW, "made", bob, createdIn = Some(chat))) shouldBe Some(
      lab
    )
    projectOf(
      make(ResourceKindEnum.WORKFLOW, "named", bob, createdIn = Some(chat), project = Some(other))
    ) shouldBe Some(other)
    projectOf(make(ResourceKindEnum.WORKFLOW, "plain", bob)) shouldBe None

    // Writing in the chat is not writing in its project: Dan, shared the chat alone, makes nothing.
    ResourceAccess.grant(ctx, chat, dan.getUid, PrivilegeEnum.WRITE)
    a[NotFoundException] should be thrownBy
      make(ResourceKindEnum.WORKFLOW, "dans", dan, createdIn = Some(chat))
  }

  "Moving a resource" should "need write access to the project it goes into" in {
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    val alices = Resources.find(ctx, make(ResourceKindEnum.DATASET, "d", alice)).get
    a[NotFoundException] should be thrownBy Resources.move(ctx, alices, Some(lab), alice.getUid)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy Resources.move(ctx, alices, Some(lab), alice.getUid)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.WRITE)
    Resources.move(ctx, alices, Some(lab), alice.getUid)
    projectOf(alices.getRid) shouldBe Some(lab)
    level(alices.getRid, bob) shouldBe AccessLevel.Write
    Resources.move(ctx, alices, None, alice.getUid)
    projectOf(alices.getRid) shouldBe None
    level(alices.getRid, bob) shouldBe AccessLevel.None
  }

  "A result a workflow keeps" should "be read by whoever may read everything it was made from" in {
    val workflow = make(ResourceKindEnum.WORKFLOW, "w", bob)
    val dataset = make(ResourceKindEnum.DATASET, "d", carol)
    val result = keptResult(bob, workflow, dataset)
    level(result, bob) shouldBe AccessLevel.Own
    level(result, alice) shouldBe AccessLevel.None

    // The workflow alone is not enough, nor the dataset alone.
    ResourceAccess.grant(ctx, workflow, alice.getUid, PrivilegeEnum.WRITE)
    level(result, alice) shouldBe AccessLevel.None
    ResourceAccess.grant(ctx, dataset, dan.getUid, PrivilegeEnum.READ)
    level(result, dan) shouldBe AccessLevel.None

    // Both, by any way of reaching them, give reading it and no more.
    val lab = make(ResourceKindEnum.PROJECT, "lab", carol)
    Resources.move(ctx, Resources.find(ctx, dataset).get, Some(lab), carol.getUid)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    level(result, alice) shouldBe AccessLevel.Read
    ResourceAccess.list(ctx, alice.getUid).map(_._1.getRid).toSet should contain(result)
    Resources.update(ctx, workflow, isPublic = Some(true))
    level(result, dan) shouldBe AccessLevel.Read

    // A source that is gone leaves it to its owner.
    Resources.delete(ctx, dataset)
    level(result, alice) shouldBe AccessLevel.None
    level(result, dan) shouldBe AccessLevel.None
    level(result, bob) shouldBe AccessLevel.Own
  }

  it should "be read by nobody but its owner when it names no source" in {
    val result = keptResult(bob)
    make(ResourceKindEnum.WORKFLOW, "w", bob, isPublic = true)
    level(result, bob) shouldBe AccessLevel.Own
    level(result, alice) shouldBe AccessLevel.None
  }

  it should "never be shared, made public or put in a project on its own" in {
    val result = keptResult(bob, make(ResourceKindEnum.WORKFLOW, "w", bob))
    val lab = make(ResourceKindEnum.PROJECT, "lab", bob)
    a[BadRequestException] should be thrownBy
      ResourceAccess.grant(ctx, result, alice.getUid, PrivilegeEnum.READ)
    a[BadRequestException] should be thrownBy
      Resources.update(ctx, result, isPublic = Some(true))
    a[BadRequestException] should be thrownBy
      Resources.move(ctx, Resources.find(ctx, result).get, Some(lab), bob.getUid)
    Resources.update(ctx, result, name = Some("Spots by region"))
    Resources.find(ctx, result).map(_.getName) shouldBe Some("Spots by region")
  }
}
