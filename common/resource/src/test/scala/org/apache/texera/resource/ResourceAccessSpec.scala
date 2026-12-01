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
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/** The one access rule: owner, access list, public, and through the conversation a resource was made in. */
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

  private def ctx = getDSLContext

  private def make(
      kind: ResourceKindEnum,
      name: String,
      creator: User,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None
  ): Integer =
    Resources.create(ctx, kind, name, creator.getUid, isPublic = isPublic, createdIn = createdIn)

  private def level(rid: Integer, user: User): AccessLevel =
    ResourceAccess.levelOf(ctx, rid, user.getUid)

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
}
