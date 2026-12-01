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

package org.apache.texera.catalog

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.ws.rs.{BadRequestException, ClientErrorException, NotFoundException}
import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS, WORKFLOW}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/** A conversation is a resource with its messages in the order they were appended. */
class ConversationsSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private val json = new ObjectMapper()

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val bob = newUser("bob")
  private val alice = newUser("alice")

  private def ctx = getDSLContext

  /** A workflow: its shared row, and its own row with the same id. */
  private def newWorkflow(owner: User): Integer = {
    val wid = Resources.create(ctx, ResourceKindEnum.WORKFLOW, "w", owner.getUid)
    ctx
      .insertInto(WORKFLOW)
      .set(WORKFLOW.WID, wid)
      .set(WORKFLOW.NAME, "w")
      .set(WORKFLOW.CONTENT, "{}")
      .execute()
    wid
  }

  private def text(role: String, words: String): Conversations.NewMessage =
    Conversations.NewMessage(
      role,
      json.valueToTree[com.fasterxml.jackson.databind.JsonNode](words),
      None
    )

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice).foreach(users.insert)
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = shutdownDB()

  "A conversation" should "be its creator's resource, named until its first message names it" in {
    val cid = Conversations.create(ctx, bob.getUid, None, "claude-haiku-5.5", None)
    val found = Conversations.find(ctx, cid, bob.getUid).get
    found.resource.getKind shouldBe ResourceKindEnum.CONVERSATION
    found.resource.getName shouldBe Conversations.Untitled
    found.standing.level shouldBe AccessLevel.Own
    found.conversation.getModelType shouldBe "claude-haiku-5.5"
    found.conversation.getMessageCount shouldBe 0
    Conversations.find(ctx, cid, alice.getUid).map(_.standing.level) shouldBe Some(AccessLevel.None)
  }

  it should "need a model, and a workflow its creator can read" in {
    a[BadRequestException] should be thrownBy Conversations.create(ctx, bob.getUid, None, " ", None)
    val workflow = newWorkflow(bob)
    a[NotFoundException] should be thrownBy
      Conversations.create(ctx, alice.getUid, None, "m", Some(workflow))
    val dataset = Resources.create(ctx, ResourceKindEnum.DATASET, "d", bob.getUid)
    a[BadRequestException] should be thrownBy
      Conversations.create(ctx, bob.getUid, None, "m", Some(dataset))
  }

  "Messages" should "be numbered in the order they are appended, with who sent a person's" in {
    val cid = Conversations.create(ctx, bob.getUid, None, "m", None)
    val first = Conversations.append(
      ctx,
      cid,
      bob.getUid,
      Seq(
        text("user", "Which models and data are related to brain imaging?"),
        text("assistant", "Three.")
      ),
      Some(0)
    )
    first.map(_.getSeq.intValue) shouldBe Seq(1, 2)
    first.map(m => Option(m.getSenderUid)) shouldBe Seq(Some(bob.getUid), None)

    ResourceAccess.grant(ctx, cid, alice.getUid, PrivilegeEnum.WRITE)
    val second =
      Conversations.append(ctx, cid, alice.getUid, Seq(text("user", "And a chart?")), Some(2))
    second.map(_.getSeq.intValue) shouldBe Seq(3)
    second.head.getSenderUid shouldBe alice.getUid

    val all = Conversations.messages(ctx, cid, after = 0, limit = 100)
    all.map(_.getSeq.intValue) shouldBe Seq(1, 2, 3)
    json.readTree(all.head.getContent.data()).asText() shouldBe
      "Which models and data are related to brain imaging?"
    Conversations.messages(ctx, cid, after = 2, limit = 100).map(_.getSeq.intValue) shouldBe Seq(3)

    val found = Conversations.find(ctx, cid, bob.getUid).get
    found.conversation.getMessageCount shouldBe 3
    found.conversation.getLastMessageTime should not be null
  }

  it should "name the chat from the first words a person sends, unless it has a name" in {
    val unnamed = Conversations.create(ctx, bob.getUid, None, "m", None)
    Conversations.append(
      ctx,
      unnamed,
      bob.getUid,
      Seq(text("user", "Which models and data are related to brain imaging?")),
      None
    )
    Resources
      .find(ctx, unnamed)
      .get
      .getName shouldBe "Which models and data are related to brain imaging?"

    val long = Conversations.create(ctx, bob.getUid, None, "m", None)
    Conversations.append(
      ctx,
      long,
      bob.getUid,
      Seq(
        text(
          "user",
          "Use this model to find the real neurons among these spots. How many are there, and which brain region has the most?"
        )
      ),
      None
    )
    val name = Resources.find(ctx, long).get.getName
    name.length should be <= 61
    name should endWith("…")
    name should startWith("Use this model to find the real neurons")

    val named = Conversations.create(ctx, bob.getUid, Some("Neurons"), "m", None)
    Conversations.append(ctx, named, bob.getUid, Seq(text("user", "hello")), None)
    Resources.find(ctx, named).get.getName shouldBe "Neurons"

    val parts =
      json.readTree("""[{"type":"text","text":"Count the neurons"},{"type":"file","data":"x"}]""")
    Conversations.nameFrom(parts) shouldBe Some("Count the neurons")
  }

  it should "take a NUL character in what a person wrote, and refuse one in what goes with it" in {
    val cid = Conversations.create(ctx, bob.getUid, None, "m", None)
    Conversations.append(ctx, cid, bob.getUid, Seq(text("user", "Count\u0000 the\tneurons")), None)
    Resources.find(ctx, cid).get.getName shouldBe "Count the neurons"
    json.readTree(Conversations.messages(ctx, cid, 0, 10).head.getContent.data()).asText() shouldBe
      "Count\u0000 the\tneurons"
    val withNul = Conversations.NewMessage(
      "user",
      json.valueToTree[com.fasterxml.jackson.databind.JsonNode]("again"),
      Some(json.readTree("""{"note":"a\\u0000b"}"""))
    )
    a[BadRequestException] should be thrownBy Conversations.append(
      ctx,
      cid,
      bob.getUid,
      Seq(withNul),
      None
    )
    Conversations.messages(ctx, cid, 0, 10).size shouldBe 1
  }

  it should "be refused when the writer has not read what was appended meanwhile" in {
    val cid = Conversations.create(ctx, bob.getUid, None, "m", None)
    Conversations.append(ctx, cid, bob.getUid, Seq(text("user", "one")), Some(0))
    val refused = the[ClientErrorException] thrownBy
      Conversations.append(ctx, cid, bob.getUid, Seq(text("user", "two")), Some(0))
    refused.getResponse.getStatus shouldBe 409
    Conversations.messages(ctx, cid, 0, 100).size shouldBe 1
    a[BadRequestException] should be thrownBy
      Conversations.append(ctx, cid, bob.getUid, Seq(text("narrator", "x")), None)
  }

  "list" should "hold a user's own chats and those shared with them, the one written in last first" in {
    val older = Conversations.create(ctx, bob.getUid, Some("older"), "m", None)
    val newer = Conversations.create(ctx, bob.getUid, Some("newer"), "m", None)
    val alices = Conversations.create(ctx, alice.getUid, Some("alices"), "m", None)
    Conversations.append(ctx, older, bob.getUid, Seq(text("user", "hello again")), None)

    val bobs = Conversations.list(ctx, bob.getUid, None, 50, 0)
    bobs.map(_.resource.getRid) shouldBe Seq(older, newer)
    bobs.map(_.conversation.getModelType) shouldBe Seq("m", "m")
    bobs.map(_.conversation.getMessageCount.intValue) shouldBe Seq(1, 0)
    Conversations.list(ctx, alice.getUid, None, 50, 0).map(_.resource.getRid) shouldBe Seq(alices)

    ResourceAccess.grant(ctx, newer, alice.getUid, PrivilegeEnum.READ)
    val shared = Conversations.list(ctx, alice.getUid, None, 50, 0)
    shared.map(_.resource.getRid).toSet shouldBe Set(alices, newer)
    shared.find(_.resource.getRid == newer).get.standing.level shouldBe AccessLevel.Read
  }

  it should "narrow to the chats that work on a workflow" in {
    val workflow = newWorkflow(bob)
    val inWorkflow = Conversations.create(ctx, bob.getUid, None, "m", Some(workflow))
    val elsewhere = Conversations.create(ctx, bob.getUid, None, "m", None)
    Conversations.list(ctx, bob.getUid, Some(workflow), 50, 0).map(_.resource.getRid) shouldBe Seq(
      inWorkflow
    )
    Conversations.setWorkflow(ctx, elsewhere, workflow, bob.getUid)
    Conversations.list(ctx, bob.getUid, Some(workflow), 50, 0).map(_.resource.getRid).toSet shouldBe
      Set(inWorkflow, elsewhere)
  }

  "What a conversation read" should "be recorded once for each resource and version" in {
    val cid = Conversations.create(ctx, bob.getUid, None, "m", None)
    val dataset = Resources.create(ctx, ResourceKindEnum.DATASET, "Mouse-brain-spots", bob.getUid)
    Conversations.recordRead(ctx, cid, dataset, Some(1))
    Conversations.recordRead(ctx, cid, dataset, Some(1))
    Conversations.recordRead(ctx, cid, dataset, None)
    Conversations.reads(ctx, cid).map(r => (r.getRid, r.getVno.intValue)).toSet shouldBe
      Set((dataset, 1), (dataset, 0))
  }
}
