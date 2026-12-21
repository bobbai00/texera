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

import com.fasterxml.jackson.annotation.JsonInclude
import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper, SerializationFeature}
import io.dropwizard.auth.AuthValueFactoryProvider
import io.dropwizard.jackson.Jackson
import io.dropwizard.testing.junit5.ResourceExtension
import jakarta.ws.rs.client.{Entity, Invocation}
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.auth.{JwtAuth, JwtAuthFilter, SessionUser, UnauthorizedExceptionMapper}
import org.apache.texera.catalog.resource._
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS, WORKFLOW}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.Resources
import org.glassfish.jersey.client.HttpUrlConnectorProvider
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import scala.jdk.CollectionConverters._

/**
  * The catalog over HTTP, through the same filters the service runs with: its routes, what
  * they answer, who may call them, and the sharing of a chat with what the chat made.
  */
class CatalogApiSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private val mapper: ObjectMapper = Jackson
    .newObjectMapper()
    .registerModule(OrderedScalaModule)
    .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
    .setSerializationInclusion(JsonInclude.Include.NON_ABSENT)

  private val api: ResourceExtension = ResourceExtension
    .builder()
    .setMapper(mapper)
    .addProvider(classOf[JwtAuthFilter])
    .addProvider(classOf[UnauthorizedExceptionMapper])
    .addProvider(classOf[RolesAllowedDynamicFeature])
    .addProvider(new AuthValueFactoryProvider.Binder(classOf[SessionUser]))
    .addProvider(classOf[ErrorMapper])
    .addProvider(classOf[PermissionFilter])
    .addProvider(classOf[ResourcesResource])
    .addProvider(classOf[AccessResource])
    .addProvider(classOf[UsersResource])
    .addProvider(classOf[ConversationsResource])
    .addProvider(classOf[ProjectsResource])
    .addProvider(classOf[SessionsResource])
    .build()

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

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice).foreach(users.insert)
    api.before()
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = {
    api.after()
    shutdownDB()
  }

  private def as(user: User, path: String, headers: (String, String)*): Invocation.Builder = {
    // A target takes its query apart from its path.
    val (route, query) = path.split("\\?", 2) match {
      case Array(route, query) => (route, query.split("&").toSeq.map(_.split("=", 2)))
      case Array(route)        => (route, Seq.empty)
    }
    val request = query
      .foldLeft(api.target(route)) {
        case (target, pair) => target.queryParam(pair(0), pair.lift(1).getOrElse(""))
      }
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", s"Bearer ${JwtAuth.jwtToken(JwtAuth.jwtClaims(user))}")
      // PATCH is not a method the JDK's connector knows.
      .property(HttpUrlConnectorProvider.SET_METHOD_WORKAROUND, true)
    headers.foldLeft(request) { case (built, (name, value)) => built.header(name, value) }
  }

  private def json(body: String): Entity[String] = Entity.entity(body, MediaType.APPLICATION_JSON)

  private def read(response: Response): JsonNode =
    mapper.readTree(response.readEntity(classOf[String]))

  private def ok(response: Response): JsonNode = {
    withClue(s"status ${response.getStatus}: ") { response.getStatus shouldBe 200 }
    read(response)
  }

  private def rids(page: JsonNode): Set[Int] =
    page.get("items").elements().asScala.map(_.get("rid").asInt()).toSet

  private def newChat(owner: User): Int =
    ok(as(owner, "/v1/conversations").post(json("""{"modelType":"claude-haiku-5.5"}""")))
      .get("rid")
      .asInt()

  /** A workflow as its own service makes one: the shared row, and its own row with the same id. */
  private def newWorkflow(
      owner: User,
      name: String,
      createdIn: Option[Int] = None,
      project: Option[Int] = None
  ): Int = {
    val wid = Resources.create(
      ctx,
      ResourceKindEnum.WORKFLOW,
      name,
      owner.getUid,
      createdIn = createdIn.map(Integer.valueOf),
      project = project.map(Integer.valueOf)
    )
    ctx
      .insertInto(WORKFLOW)
      .set(WORKFLOW.WID, wid)
      .set(WORKFLOW.CONTENT, "{}")
      .execute()
    wid
  }

  "The catalog" should "refuse a caller who is not signed in" in {
    api.target("/v1/resources").request(MediaType.APPLICATION_JSON).get().getStatus shouldBe 401
    api.target("/v1/conversations").request(MediaType.APPLICATION_JSON).get().getStatus shouldBe 401
  }

  it should "answer a refusal as a code and a message" in {
    val refused = as(bob, "/v1/resources/424242").get()
    refused.getStatus shouldBe 404
    val body = read(refused)
    body.get("code").asText() shouldBe "not_found"
    body.get("message").asText() should include("424242")
    val noKind = as(bob, "/v1/gadgets").get()
    noKind.getStatus shouldBe 404
    read(noKind).get("message").asText() should include("gadgets")
    as(bob, "/v1/gadgets/1").get().getStatus shouldBe 404
    as(bob, "/v1/workflows/one").get().getStatus shouldBe 404
  }

  "A conversation" should "be created, named by its first message, and read back with its messages" in {
    val created =
      ok(as(bob, "/v1/conversations").post(json("""{"modelType":"claude-haiku-5.5"}""")))
    created.get("kind").asText() shouldBe "conversation"
    created.get("name").asText() shouldBe "New chat"
    created.get("accessLevel").asText() shouldBe "OWN"
    created.get("owner").get("name").asText() shouldBe "bob"
    created.get("messageCount").asInt() shouldBe 0
    created.has("workflow") shouldBe false
    created.get("creationTime").isTextual shouldBe true
    val rid = created.get("rid").asInt()

    val appended = ok(
      as(bob, s"/v1/conversations/$rid/messages").post(
        json(
          """{"expectedLastSeq":0,"messages":[
            |{"role":"user","content":"Which models and data are related to brain imaging?","meta":{"references":[]}},
            |{"role":"assistant","content":[{"type":"text","text":"Three."},{"type":"tool-call","toolCallId":"t1","toolName":"search_resources","input":{"q":"brain"}}]},
            |{"role":"tool","content":[{"type":"tool-result","toolCallId":"t1","toolName":"search_resources","output":{"type":"json","value":{"items":[]}}}]}
            |]}""".stripMargin
        )
      )
    )
    appended.get("lastSeq").asInt() shouldBe 3
    appended.get("items").size() shouldBe 3

    val messages = ok(as(bob, s"/v1/conversations/$rid/messages").get())
    messages.get("lastSeq").asInt() shouldBe 3
    val items = messages.get("items").elements().asScala.toSeq
    items.map(_.get("seq").asInt()) shouldBe Seq(1, 2, 3)
    items.head.get("sender").get("name").asText() shouldBe "bob"
    items.head.get("meta").get("references").isArray shouldBe true
    items(1).has("sender") shouldBe false
    // What was stored is read back as it was sent.
    items(1).get("content").get(1).get("input").get("q").asText() shouldBe "brain"
    items(2).get("content").get(0).get("output").get("value").get("items").isArray shouldBe true
    ok(as(bob, s"/v1/conversations/$rid/messages?after=2").get()).get("items").size() shouldBe 1

    val read = ok(as(bob, s"/v1/conversations/$rid").get())
    read.get("name").asText() shouldBe "Which models and data are related to brain imaging?"
    read.get("messageCount").asInt() shouldBe 3
    read.get("lastMessageTime").isTextual shouldBe true

    as(bob, s"/v1/conversations/$rid/messages")
      .post(json("""{"expectedLastSeq":1,"messages":[{"role":"user","content":"late"}]}"""))
      .getStatus shouldBe 409
  }

  it should "be read back with the keys of every object in the order they were sent" in {
    val rid = newChat(bob)
    // More keys than a small map holds in order by chance, and not in the order of the alphabet.
    val call =
      """{"type":"tool-call","toolCallId":"t1","toolName":"edit_workflow","input":{"operators":[{"operatorId":"op2","operatorType":"Filter","summary":"Keep kind 1","inputs":{"0":["op1"]},"properties":{"predicates":[{"value":"1","attribute":"kind","condition":"="}],"b":2,"a":1},"derivedFrom":[]}],"delete":["op9"]}}"""
    ok(
      as(bob, s"/v1/conversations/$rid/messages")
        .post(json(s"""{"messages":[{"role":"assistant","content":[$call]}]}"""))
    )
    val answered = as(bob, s"/v1/conversations/$rid/messages").get().readEntity(classOf[String])
    answered should include(call)
  }

  "Sharing a chat" should "share the workflow the chat made, at the chat's level, and take it back with the chat" in {
    val chat = newChat(bob)
    val workflow = newWorkflow(bob, "Neuron count", createdIn = Some(chat))
    ok(as(bob, s"/v1/conversations/$chat").method("PATCH", json(s"""{"workflow":$workflow}""")))
      .get("workflow")
      .get("rid")
      .asInt() shouldBe workflow

    // Before the share Alice sees neither.
    rids(ok(as(alice, "/v1/conversations").get())) shouldBe empty
    rids(ok(as(alice, "/v1/workflows").get())) shouldBe empty
    as(alice, s"/v1/conversations/$chat").get().getStatus shouldBe 404
    as(alice, s"/v1/resources/$workflow").get().getStatus shouldBe 404

    // Bob shares the chat by Alice's email, and nothing else.
    val found = ok(as(bob, "/v1/users?email=alice@test.com").get())
    found.get("uid").asInt() shouldBe alice.getUid.intValue
    val entry = ok(
      as(bob, s"/v1/conversations/$chat/access/${alice.getUid}")
        .put(json("""{"privilege":"WRITE"}"""))
    )
    entry.get("privilege").asText() shouldBe "WRITE"
    entry.get("user").get("email").asText() shouldBe "alice@test.com"

    // Alice now has the chat, and the workflow through it.
    val chats = ok(as(alice, "/v1/conversations").get())
    rids(chats) shouldBe Set(chat)
    chats.get("items").get(0).get("accessLevel").asText() shouldBe "WRITE"
    chats.get("items").get(0).get("owner").get("name").asText() shouldBe "bob"
    chats.get("items").get(0).get("modelType").asText() shouldBe "claude-haiku-5.5"
    chats.get("items").get(0).get("workflow").get("rid").asInt() shouldBe workflow
    val workflows = ok(as(alice, "/v1/workflows").get())
    rids(workflows) shouldBe Set(workflow)
    val shared = workflows.get("items").get(0)
    shared.get("accessLevel").asText() shouldBe "WRITE"
    shared.get("sharedThrough").get("rid").asInt() shouldBe chat
    shared.get("createdIn").get("kind").asText() shouldBe "conversation"
    rids(ok(as(alice, s"/v1/conversations?workflow=$workflow").get())) shouldBe Set(chat)
    rids(ok(as(alice, "/v1/resources?shared=true").get())) shouldBe Set(chat, workflow)

    // The share dialog says what follows the chat, and the workflow says what it follows.
    val chatAccess = ok(as(bob, s"/v1/conversations/$chat/access").get())
    chatAccess.get("owner").get("name").asText() shouldBe "bob"
    chatAccess.get("entries").get(0).get("user").get("name").asText() shouldBe "alice"
    chatAccess.get("follows").get(0).get("rid").asInt() shouldBe workflow
    val workflowAccess = ok(as(alice, s"/v1/workflows/$workflow/access").get())
    workflowAccess.get("through").get("rid").asInt() shouldBe chat
    workflowAccess.get("entries").size() shouldBe 0

    // Alice writes in the chat under her own name; she owns neither.
    val hers = ok(
      as(alice, s"/v1/conversations/$chat/messages")
        .post(
          json(
            """{"messages":[{"role":"user","content":"Show the ten regions as a bar chart."}]}"""
          )
        )
    )
    hers.get("items").get(0).get("sender").get("name").asText() shouldBe "alice"
    as(alice, s"/v1/conversations/$chat").delete().getStatus shouldBe 403
    as(alice, s"/v1/workflows/$workflow")
      .method("PATCH", json("""{"isPublic":true}"""))
      .getStatus shouldBe 403
    ok(
      as(alice, s"/v1/workflows/$workflow")
        .method("PATCH", json("""{"name":"Neurons by region"}"""))
    )
      .get("name")
      .asText() shouldBe "Neurons by region"

    val check =
      ok(as(alice, "/v1/access/evaluation").post(json(s"""{"rid":$workflow,"level":"WRITE"}""")))
    check.get("decision").asBoolean() shouldBe true
    check.get("level").asText() shouldBe "WRITE"
    ok(as(alice, "/v1/access/evaluation").post(json(s"""{"rid":$workflow,"level":"OWN"}""")))
      .get("decision")
      .asBoolean() shouldBe false

    // Bob takes the chat back: the workflow goes with it.
    as(bob, s"/v1/conversations/$chat/access/${alice.getUid}").delete().getStatus shouldBe 204
    rids(ok(as(alice, "/v1/workflows").get())) shouldBe empty
    as(alice, s"/v1/resources/$workflow").get().getStatus shouldBe 404
    as(alice, s"/v1/conversations/$chat/messages").get().getStatus shouldBe 404
  }

  it should "let a person give up their own share, and only a writer share" in {
    val chat = newChat(bob)
    ok(
      as(bob, s"/v1/conversations/$chat/access/${alice.getUid}")
        .put(json("""{"privilege":"READ"}"""))
    )
    // A reader opens the chat and cannot write in it or share it.
    ok(as(alice, s"/v1/conversations/$chat/messages").get()).get("items").size() shouldBe 0
    as(alice, s"/v1/conversations/$chat/messages")
      .post(json("""{"messages":[{"role":"user","content":"hi"}]}"""))
      .getStatus shouldBe 403
    as(alice, s"/v1/conversations/$chat/access/${bob.getUid}")
      .put(json("""{"privilege":"READ"}"""))
      .getStatus shouldBe 403
    as(bob, s"/v1/conversations/$chat/access/${bob.getUid}")
      .put(json("""{"privilege":"READ"}"""))
      .getStatus shouldBe 400
    as(bob, s"/v1/conversations/$chat/access/${alice.getUid}")
      .put(json("""{"privilege":"NONE"}"""))
      .getStatus shouldBe 400
    as(alice, s"/v1/conversations/$chat/access/${alice.getUid}").delete().getStatus shouldBe 204
    as(alice, s"/v1/conversations/$chat").get().getStatus shouldBe 404
  }

  "A computing unit" should "be its owner's alone while units are not shared on this deployment" in {
    val cuid = ResourceFixtures.computingUnit(ctx, bob.getUid, "bob-unit")
    // A row in its access list, put there directly, gives Alice nothing.
    ResourceFixtures.share(ctx, cuid, alice.getUid, PrivilegeEnum.WRITE)

    as(alice, s"/v1/computing-units/$cuid").get().getStatus shouldBe 404
    as(alice, s"/v1/resources/$cuid").get().getStatus shouldBe 404
    rids(ok(as(alice, "/v1/computing-units").get())) should not contain cuid.intValue
    rids(ok(as(alice, "/v1/resources").get())) should not contain cuid.intValue
    ok(as(alice, "/v1/access/evaluation").post(json(s"""{"rid":$cuid,"level":"READ"}""")))
      .get("decision")
      .asBoolean() shouldBe false
    // Its owner has it, and may not share it.
    ok(as(bob, s"/v1/computing-units/$cuid").get()).get("accessLevel").asText() shouldBe "OWN"
    rids(ok(as(bob, "/v1/computing-units").get())) should contain(cuid.intValue)
    as(bob, s"/v1/computing-units/$cuid/access/${alice.getUid}")
      .put(json("""{"privilege":"READ"}"""))
      .getStatus shouldBe 403
  }

  "The routes of one kind" should "not hide the routes every kind has" in {
    val chat = newChat(bob)
    val workflow = newWorkflow(bob, "w")
    // /v1/conversations/{rid} is a route of its own; /v1/{kind}/{rid}/access is every kind's.
    ok(as(bob, s"/v1/conversations/$chat/access").get()).get("isPublic").asBoolean() shouldBe false
    ok(as(bob, s"/v1/resources/$chat").get()).get("kind").asText() shouldBe "conversation"
    ok(as(bob, s"/v1/workflows/$workflow").get()).get("kind").asText() shouldBe "workflow"
    as(bob, s"/v1/workflows/$chat").get().getStatus shouldBe 404
    // A workflow keeps more than its rows, so its own service deletes it; a chat is deleted here.
    as(bob, s"/v1/workflows/$workflow").delete().getStatus shouldBe 405
    as(bob, s"/v1/conversations/$chat").delete().getStatus shouldBe 204
    as(bob, s"/v1/conversations/$chat").get().getStatus shouldBe 404
    ok(
      as(bob, s"/v1/workflows/$workflow")
        .method("PATCH", json("""{"isPublic":true,"description":"counts neurons"}"""))
    )
      .get("isPublic")
      .asBoolean() shouldBe true
    ok(as(alice, s"/v1/resources/$workflow").get()).get("accessLevel").asText() shouldBe "READ"
    rids(ok(as(alice, "/v1/workflows").get())) shouldBe empty
  }

  "What a chat made and read" should "be recorded as it happens" in {
    val chat = newChat(bob)
    val dataset = Resources.create(ctx, ResourceKindEnum.DATASET, "Mouse-brain-spots", bob.getUid)
    val model = Resources.create(ctx, ResourceKindEnum.MODEL, "Neuron-finder", bob.getUid)
    val workflow = newWorkflow(bob, "Neuron count", createdIn = Some(chat))

    // A request made for the chat records what it opens; a search records nothing.
    ok(as(bob, s"/v1/resources/$dataset", "Texera-Conversation" -> chat.toString).get())
    ok(as(bob, "/v1/resources?q=neuron", "Texera-Conversation" -> chat.toString).get())
    as(bob, s"/v1/conversations/$chat/reads")
      .post(json(s"""{"rid":$model,"vno":2}"""))
      .getStatus shouldBe 204

    val resources = ok(as(bob, s"/v1/conversations/$chat/resources").get())
    resources.get("created").elements().asScala.map(_.get("rid").asInt()).toSeq shouldBe Seq(
      workflow
    )
    val read = resources.get("read").elements().asScala.toSeq
    read.map(_.get("resource").get("name").asText()).toSet shouldBe Set(
      "Mouse-brain-spots",
      "Neuron-finder"
    )
    read.find(_.get("resource").get("rid").asInt() == model).get.get("vno").asInt() shouldBe 2
    read.find(_.get("resource").get("rid").asInt() == dataset).get.has("vno") shouldBe false

    // Alice gets the chat and what it made, not what it read.
    ok(
      as(bob, s"/v1/conversations/$chat/access/${alice.getUid}")
        .put(json("""{"privilege":"READ"}"""))
    )
    val hers = ok(as(alice, s"/v1/conversations/$chat/resources").get())
    hers.get("created").size() shouldBe 1
    hers.get("read").size() shouldBe 0
    as(alice, s"/v1/resources/$dataset").get().getStatus shouldBe 404
  }
  "A project" should "share what is in it with its members, and leave it to its owners when deleted" in {
    val lab = ok(
      as(bob, "/v1/projects")
        .post(json("""{"name":"Brain imaging lab","description":"The lab's shared work"}"""))
    )
    lab.get("kind").asText() shouldBe "project"
    lab.get("accessLevel").asText() shouldBe "OWN"
    lab.get("isPublic").asBoolean() shouldBe false
    val pid = lab.get("rid").asInt()
    rids(ok(as(bob, "/v1/projects").get())) shouldBe Set(pid)
    // A project is shared with named people only.
    as(bob, s"/v1/projects/$pid")
      .method("PATCH", json("""{"isPublic":true}"""))
      .getStatus shouldBe 400

    // A chat made in the lab is in it, and so is what the chat makes.
    val inLab = "Texera-Project" -> pid.toString
    val chat = ok(
      as(bob, "/v1/conversations", inLab).post(json("""{"modelType":"claude-haiku-5.5"}"""))
    )
    chat.get("project").get("rid").asInt() shouldBe pid
    val cid = chat.get("rid").asInt()
    val workflow = newWorkflow(bob, "Spots by brain region", createdIn = Some(cid))
    val outside = newWorkflow(bob, "Bob's own")

    // Alice reaches none of it until Bob shares the lab with her.
    rids(ok(as(alice, "/v1/projects").get())) shouldBe empty
    rids(ok(as(alice, s"/v1/resources?project=$pid").get())) shouldBe empty
    ok(as(bob, s"/v1/projects/$pid/access/${alice.getUid}").put(json("""{"privilege":"READ"}""")))
    rids(ok(as(alice, "/v1/projects").get())) shouldBe Set(pid)
    rids(ok(as(alice, s"/v1/resources?project=$pid").get())) shouldBe Set(cid, workflow)
    rids(ok(as(alice, s"/v1/workflows?project=$pid").get())) shouldBe Set(workflow)
    rids(ok(as(alice, s"/v1/conversations?project=$pid").get())) shouldBe Set(cid)
    rids(ok(as(alice, "/v1/workflows").get())) shouldBe Set(workflow)
    val seen = ok(as(alice, s"/v1/workflows/$workflow").get())
    seen.get("accessLevel").asText() shouldBe "READ"
    seen.get("project").get("name").asText() shouldBe "Brain imaging lab"
    seen.get("sharedThrough").get("rid").asInt() shouldBe pid
    ok(as(alice, s"/v1/workflows/$workflow/access").get())
      .get("project")
      .get("rid")
      .asInt() shouldBe
      pid
    as(alice, s"/v1/resources/$outside").get().getStatus shouldBe 404

    // Making something in the lab needs write on it.
    as(alice, "/v1/conversations", inLab)
      .post(json("""{"modelType":"claude-haiku-5.5"}"""))
      .getStatus shouldBe 403
    ok(as(bob, s"/v1/projects/$pid/access/${alice.getUid}").put(json("""{"privilege":"WRITE"}""")))
    ok(
      as(alice, "/v1/conversations", inLab).post(json("""{"modelType":"claude-haiku-5.5"}"""))
    ).get("project").get("rid").asInt() shouldBe pid

    // Only its owner moves a resource, in or out.
    val hers = newWorkflow(alice, "Cell counts")
    ok(as(alice, s"/v1/workflows/$hers/project").put(json(s"""{"project":$pid}""")))
      .get("project")
      .get("rid")
      .asInt() shouldBe pid
    ok(as(bob, s"/v1/workflows/$hers").get()).get("accessLevel").asText() shouldBe "WRITE"
    as(bob, s"/v1/workflows/$hers/project").delete().getStatus shouldBe 403
    ok(as(alice, s"/v1/workflows/$hers/project").delete()).has("project") shouldBe false
    as(bob, s"/v1/resources/$hers").get().getStatus shouldBe 404
    as(bob, s"/v1/workflows/$outside/project")
      .put(json(s"""{"project":$outside}"""))
      .getStatus shouldBe
      400

    // Deleting the lab leaves what was in it with its owners, in no project.
    as(alice, s"/v1/projects/$pid").delete().getStatus shouldBe 403
    as(bob, s"/v1/projects/$pid").delete().getStatus shouldBe 204
    ok(as(bob, s"/v1/workflows/$workflow").get()).has("project") shouldBe false
    as(alice, s"/v1/resources/$workflow").get().getStatus shouldBe 404
  }

  "A session" should "be made with an empty draft, listed apart from workflows, and renamed and shared as any resource" in {
    val lab = ok(as(bob, "/v1/projects").post(json("""{"name":"Diabetes research"}""")))
      .get("rid")
      .asInt()
    val made = ok(
      as(bob, "/v1/sessions", "Texera-Project" -> lab.toString)
        .post(json("""{"name":"Who is at risk","description":"  "}"""))
    )
    made.get("kind").asText() shouldBe "session"
    made.get("accessLevel").asText() shouldBe "OWN"
    made.has("description") shouldBe false
    made.get("project").get("rid").asInt() shouldBe lab
    val sid = made.get("rid").asInt()
    // Its draft is the workflow document with its own id, with nothing on it.
    ctx
      .select(WORKFLOW.CONTENT)
      .from(WORKFLOW)
      .where(WORKFLOW.WID.eq(sid))
      .fetchOne(WORKFLOW.CONTENT) shouldBe Sessions.EmptyDraft

    // A session is listed as one, never as a workflow.
    val workflow = newWorkflow(bob, "Onset rate by pregnancies")
    rids(ok(as(bob, "/v1/sessions").get())) shouldBe Set(sid)
    rids(ok(as(bob, s"/v1/sessions?project=$lab").get())) shouldBe Set(sid)
    rids(ok(as(bob, "/v1/workflows").get())) shouldBe Set(workflow)
    ok(as(bob, s"/v1/sessions/$sid").get()).get("name").asText() shouldBe "Who is at risk"
    as(bob, s"/v1/workflows/$sid").get().getStatus shouldBe 404

    // It is renamed and shared through the routes every kind has.
    ok(as(bob, s"/v1/sessions/$sid").method("PATCH", json("""{"name":"Who is at risk, by age"}""")))
      .get("name")
      .asText() shouldBe "Who is at risk, by age"
    as(alice, s"/v1/sessions/$sid").get().getStatus shouldBe 404
    ok(as(bob, s"/v1/sessions/$sid/access/${alice.getUid}").put(json("""{"privilege":"WRITE"}""")))
    rids(ok(as(alice, "/v1/sessions?shared=true").get())) shouldBe Set(sid)
    ok(as(alice, s"/v1/sessions/$sid").get()).get("accessLevel").asText() shouldBe "WRITE"

    // A session has a name, and goes only into a project its maker may write in.
    as(bob, "/v1/sessions").post(json("""{"name":"  "}""")).getStatus shouldBe 400
    as(alice, "/v1/sessions", "Texera-Project" -> lab.toString)
      .post(json("""{"name":"Hers"}"""))
      .getStatus shouldBe 404

    // Its draft keeps what its executions made, so its owner deletes it through the Dashboard
    // Service, as a workflow.
    as(bob, s"/v1/sessions/$sid").delete().getStatus shouldBe 405
  }

  it should "hold the chats started in it, which whoever it is shared with reaches" in {
    val lab = ok(as(bob, "/v1/projects").post(json("""{"name":"Diabetes research"}""")))
      .get("rid")
      .asInt()
    val sid = ok(
      as(bob, "/v1/sessions", "Texera-Project" -> lab.toString)
        .post(json("""{"name":"Who is at risk"}"""))
    ).get("rid").asInt()

    // A chat started in the session works on its draft, is made in it and is in its project.
    val chat = ok(
      as(bob, "/v1/conversations").post(
        json(s"""{"modelType":"claude-haiku-5.5","workflow":$sid}""")
      )
    )
    chat.get("workflow").get("rid").asInt() shouldBe sid
    chat.get("workflow").get("kind").asText() shouldBe "session"
    chat.get("project").get("rid").asInt() shouldBe lab
    val cid = chat.get("rid").asInt()
    ctx
      .select(RESOURCE.CREATED_IN)
      .from(RESOURCE)
      .where(RESOURCE.RID.eq(cid))
      .fetchOne(RESOURCE.CREATED_IN) shouldBe sid

    // Alice reaches it once the session is shared with her, and not before.
    as(alice, s"/v1/conversations/$cid").get().getStatus shouldBe 404
    ok(as(bob, s"/v1/sessions/$sid/access/${alice.getUid}").put(json("""{"privilege":"WRITE"}""")))
    ok(as(alice, s"/v1/conversations/$cid").get()).get("accessLevel").asText() shouldBe "WRITE"
    rids(ok(as(alice, s"/v1/conversations?workflow=$sid").get())) shouldBe Set(cid)

    // Starting one needs write access to the session; a chat is put on a session only there.
    ok(as(bob, s"/v1/sessions/$sid/access/${alice.getUid}").put(json("""{"privilege":"READ"}""")))
    as(alice, "/v1/conversations")
      .post(json(s"""{"modelType":"claude-haiku-5.5","workflow":$sid}"""))
      .getStatus shouldBe 403
    as(bob, s"/v1/conversations/${newChat(bob)}")
      .method("PATCH", json(s"""{"workflow":$sid}"""))
      .getStatus shouldBe 400
  }

  it should "never be made public, as a project is never public" in {
    val sid =
      ok(as(bob, "/v1/sessions").post(json("""{"name":"Who is at risk"}"""))).get("rid").asInt()

    val refused = as(bob, s"/v1/sessions/$sid").method("PATCH", json("""{"isPublic":true}"""))
    refused.getStatus shouldBe 400
    refused.readEntity(classOf[String]) should include("A session is shared with named people only")
    ok(as(bob, s"/v1/sessions/$sid/access").get()).get("isPublic").asBoolean() shouldBe false
  }
}
