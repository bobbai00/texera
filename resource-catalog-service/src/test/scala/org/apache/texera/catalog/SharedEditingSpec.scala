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

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import io.dropwizard.auth.AuthValueFactoryProvider
import io.dropwizard.jackson.Jackson
import io.dropwizard.testing.junit5.ResourceExtension
import jakarta.ws.rs.client.{Entity, Invocation}
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.auth.{JwtAuth, JwtAuthFilter, SessionUser, UnauthorizedExceptionMapper}
import org.apache.texera.catalog.backend.{SharedEditingService, SharedEditingSettings}
import org.apache.texera.catalog.resource._
import org.apache.texera.dao.jooq.generated.Tables.{CONVERSATION, RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.net.ServerSocket
import java.time.{Duration, OffsetDateTime}
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * The routes whose work is the shared editing service's, over HTTP through the filters the
  * service runs with, against a stand-in for that service: who may ask for what, what is handed
  * to the service and as whom, and how its answers and its refusals come back.
  */
class SharedEditingSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private val mapper: ObjectMapper = CatalogJson.configure(Jackson.newObjectMapper())

  private val api: ResourceExtension = ResourceExtension
    .builder()
    .setMapper(mapper)
    .addProvider(classOf[JwtAuthFilter])
    .addProvider(classOf[UnauthorizedExceptionMapper])
    .addProvider(classOf[RolesAllowedDynamicFeature])
    .addProvider(new AuthValueFactoryProvider.Binder(classOf[SessionUser]))
    .addProvider(classOf[ErrorMapper])
    .addProvider(classOf[BodyInterceptor])
    .addProvider(classOf[PermissionFilter])
    .addProvider(classOf[SharedEditingResource])
    .build()

  private val sharedEditing = new StubSharedEditing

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

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice, carol).foreach(users.insert)
    SharedEditingService.use(sharedEditing.settings())
    api.before()
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
    SharedEditingService.use(sharedEditing.settings())
    sharedEditing.reset()
  }

  override protected def afterAll(): Unit = {
    api.after()
    sharedEditing.stop()
    SharedEditingService.use(SharedEditingSettings.fromEnvironment())
    shutdownDB()
  }

  // Each user's token, made once: one made a second later expires a second later, and is another token.
  private val tokens = scala.collection.mutable.Map.empty[Integer, String]

  private def bearer(user: User): String =
    tokens.getOrElseUpdate(user.getUid, s"Bearer ${JwtAuth.jwtToken(JwtAuth.jwtClaims(user))}")

  /** A request that presents `token`. */
  private def as(token: String, path: String, query: Seq[(String, String)]): Invocation.Builder =
    query
      .foldLeft(api.target(path)) { case (target, (name, value)) => target.queryParam(name, value) }
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", token)

  private def json(body: String): Entity[String] = Entity.entity(body, MediaType.APPLICATION_JSON)

  private def read(response: Response): JsonNode =
    mapper.readTree(response.readEntity(classOf[String]))

  private def ok(response: Response): JsonNode = {
    withClue(s"status ${response.getStatus}: ") { response.getStatus shouldBe 200 }
    read(response)
  }

  /** The status of a refusal, its code and its message. */
  private def refused(response: Response): (Int, String, String) = {
    val body = read(response)
    (response.getStatus, body.get("code").asText(), body.get("message").asText())
  }

  private def executing(user: User, wid: Int, body: String = """{"computingUnit":9}"""): Response =
    as(bearer(user), s"/v1/workflows/$wid/executions", Seq.empty).post(json(body))

  private def execution(
      user: User,
      wid: Int,
      eid: Int,
      query: Seq[(String, String)] = Seq.empty
  ): Response =
    as(bearer(user), s"/v1/workflows/$wid/executions/$eid", query).get()

  private def result(
      user: User,
      wid: Int,
      eid: Int,
      result: String,
      query: Seq[(String, String)] = Seq.empty
  ): Response =
    as(bearer(user), s"/v1/workflows/$wid/executions/$eid/results/$result", query).get()

  private def graph(user: User, wid: Int, headers: (String, String)*): Response =
    headers
      .foldLeft(as(bearer(user), s"/v1/workflows/$wid/graph", Seq.empty)) {
        case (request, (name, value)) => request.header(name, value)
      }
      .get()

  private def editing(user: User, wid: Int, body: String): Response =
    as(bearer(user), s"/v1/workflows/$wid/graph", Seq.empty).method("PATCH", json(body))

  /** An execution of workflow `wid` as the shared editing service answers one. */
  private def anExecution(wid: Int, state: String = "completed"): String =
    s"""{"eid":4,"workflow":$wid,"state":"$state","startedAt":"2026-12-08T10:00:00.000Z",
       |"endedAt":"2026-12-08T10:00:02.500Z","startedBy":"bob","computingUnit":9,"operators":[
       |{"operatorId":"TextInput-operator-1","name":"Penguin names","state":"completed",
       |"inputRows":0,"outputRows":5},
       |{"operatorId":"Limit-operator-1","name":"First three","state":"completed",
       |"inputRows":5,"outputRows":3}]}""".stripMargin

  private val aResult: String =
    """{"result":"Limit-operator-1:output-0",
      |"columns":[{"name":"name","type":"string"},{"name":"mass","type":"integer"}],
      |"rows":[{"name":"Adelie","mass":null},{"name":"Gentoo","mass":5000}],
      |"totalRows":2}""".stripMargin

  /** Workflow `wid` as the shared editing service answers it. */
  private def aGraph(wid: Int): String =
    s"""{"workflow":$wid,"resources":[{"id":"penguins","kind":"version","rid":7,"vno":2}],
       |"operations":[{"id":"scan","operatorType":"CSVFileScan","settings":{"customDelimiter":","},
       |"reads":{"setting:fileName":[{"rid":7,"vno":2,"file":"penguins.csv"}]},
       |"results":[{"id":"scan:output-0","kept":false}],"problem":"Limit is not set."}]}""".stripMargin

  "Executing a workflow" should "be handed to the shared editing service as the caller, and answered as it answers" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    sharedEditing.answers(200, anExecution(wid))

    val answered = ok(executing(bob, wid, """{"computingUnit":9,"waitSeconds":5}"""))

    answered.get("eid").asInt() shouldBe 4
    answered.get("workflow").asInt() shouldBe wid
    answered.get("state").asText() shouldBe "completed"
    OffsetDateTime.parse(answered.get("startedAt").asText()) shouldBe
      OffsetDateTime.parse("2026-12-08T10:00:00Z")
    OffsetDateTime.parse(answered.get("endedAt").asText()) shouldBe
      OffsetDateTime.parse("2026-12-08T10:00:02.500Z")
    answered.get("startedBy").asText() shouldBe "bob"
    answered.get("computingUnit").asInt() shouldBe 9
    val operators = answered.get("operators").elements().asScala.toSeq
    operators.map(_.get("name").asText()) shouldBe Seq("Penguin names", "First three")
    operators.map(_.get("outputRows").asLong()) shouldBe Seq(5L, 3L)
    // What the service left out stays out.
    answered.has("error") shouldBe false
    operators.exists(_.has("error")) shouldBe false

    val Seq(handed) = sharedEditing.requests
    handed.method shouldBe "POST"
    handed.path shouldBe s"/rooms/$wid/executions"
    handed.query shouldBe None
    handed.authorization shouldBe Some(bearer(bob))
    handed.header("Content-Type") shouldBe Some("application/json")
    mapper.readTree(handed.body) shouldBe mapper.readTree("""{"computingUnit":9,"waitSeconds":5}""")
  }

  it should "leave out how long to wait when the request does not say" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    sharedEditing.answers(200, anExecution(wid, "running"))

    ok(executing(bob, wid)).get("state").asText() shouldBe "running"

    mapper.readTree(sharedEditing.requests.head.body) shouldBe
      mapper.readTree("""{"computingUnit":9}""")
  }

  it should "be open to whoever may read the workflow, and to nobody else" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    ResourceFixtures.share(ctx, wid, alice.getUid, PrivilegeEnum.READ)
    sharedEditing.answers(200, anExecution(wid))

    ok(executing(alice, wid)).get("eid").asInt() shouldBe 4
    sharedEditing.requests.map(_.authorization) shouldBe Seq(Some(bearer(alice)))
    sharedEditing.reset()

    // A workflow that someone cannot read is answered as one that is not there.
    executing(carol, wid).getStatus shouldBe 404
    execution(carol, wid, 4).getStatus shouldBe 404
    result(carol, wid, 4, "Limit-operator-1:output-0").getStatus shouldBe 404
    as("Bearer not-a-token", s"/v1/workflows/$wid/executions/4", Seq.empty)
      .get()
      .getStatus shouldBe 401
    // Nobody who was refused here reached the service.
    sharedEditing.requests shouldBe empty
  }

  it should "refuse a resource that is not a workflow, and one that is not there" in {
    val dataset = ResourceFixtures.dataset(ctx, bob.getUid)

    refused(executing(bob, dataset)) shouldBe ((404, "not_found", s"No workflow $dataset."))
    refused(execution(bob, dataset, 4)) shouldBe ((404, "not_found", s"No workflow $dataset."))
    executing(bob, dataset + 1000).getStatus shouldBe 404
    sharedEditing.requests shouldBe empty
  }

  "Reading an execution" should "pass on how long to wait for it to end, when the request says" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    sharedEditing.answers(200, anExecution(wid, "running"))

    ok(execution(bob, wid, 4)).get("state").asText() shouldBe "running"
    ok(execution(bob, wid, 4, Seq("waitSeconds" -> "40"))).get("eid").asInt() shouldBe 4

    sharedEditing.requests.map(seen => (seen.method, seen.path, seen.query)) shouldBe Seq(
      ("GET", s"/rooms/$wid/executions/4", None),
      ("GET", s"/rooms/$wid/executions/4", Some("waitSeconds=40"))
    )
    sharedEditing.requests.map(_.authorization).distinct shouldBe Seq(Some(bearer(bob)))
  }

  "Reading a result" should "pass on which one and the page, and keep a cell that holds nothing" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    sharedEditing.answers(200, aResult)

    val page =
      ok(result(bob, wid, 4, "Limit operator 1:output-0", Seq("page" -> "2", "limit" -> "5")))

    page.get("columns").elements().asScala.map(_.get("name").asText()).toSeq shouldBe
      Seq("name", "mass")
    page.get("totalRows").asLong() shouldBe 2L
    val rows = page.get("rows").elements().asScala.toSeq
    rows.map(_.get("name").asText()) shouldBe Seq("Adelie", "Gentoo")
    rows.head.has("mass") shouldBe true
    rows.head.get("mass").isNull shouldBe true
    rows(1).get("mass").asInt() shouldBe 5000
    // A row's columns in the order the service gave them.
    rows.head.fieldNames().asScala.toSeq shouldBe Seq("name", "mass")

    val Seq(handed) = sharedEditing.requests
    handed.path shouldBe s"/rooms/$wid/executions/4/results/Limit%20operator%201%3Aoutput-0"
    handed.query shouldBe Some("page=2&limit=5")

    sharedEditing.reset()
    sharedEditing.answers(200, aResult)
    ok(result(bob, wid, 4, "limit"))
    sharedEditing.requests.map(seen => (seen.path, seen.query)) shouldBe
      Seq((s"/rooms/$wid/executions/4/results/limit", None))
  }

  "Reading a workflow" should "answer it as its room holds it, and record the reading in the conversation" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    val chat = ResourceFixtures.conversation(ctx, bob.getUid, "Penguin chat")
    ctx
      .insertInto(CONVERSATION)
      .set(CONVERSATION.CID, chat)
      .set(CONVERSATION.MODEL_TYPE, "claude")
      .execute()
    sharedEditing.answers(200, aGraph(wid))

    ok(graph(bob, wid, "Texera-Conversation" -> chat.toString)) shouldBe
      mapper.readTree(aGraph(wid))

    val Seq(handed) = sharedEditing.requests
    (handed.method, handed.path, handed.query) shouldBe (("GET", s"/rooms/$wid/graph", None))
    Conversations.reads(ctx, chat).map(_.getRid.intValue) shouldBe Seq(wid)
  }

  it should "be handed on with the agent that asks, and with what it answers" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    sharedEditing.answers(200, aGraph(wid))
    val agent = Seq(
      "Texera-Agent" -> "Claude Code",
      "Texera-Agent-Mode" -> "auto",
      "Texera-Conversation" -> "12",
      "Texera-Message" -> "4"
    )

    ok(graph(bob, wid, agent: _*))
    ok(graph(bob, wid))

    val Seq(theAgents, their) = sharedEditing.requests
    theAgents.authorization shouldBe Some(bearer(bob))
    agent.foreach { case (name, value) => theAgents.header(name) shouldBe Some(value) }
    // A request that names no agent is a person's own.
    agent.foreach { case (name, _) => their.header(name) shouldBe None }
    refused(graph(bob, wid, "Texera-Agent-Mode" -> "sometimes")) shouldBe
      ((400, "bad_request", "Failed to convert header Texera-Agent-Mode to AgentMode"))
  }

  "Changing a workflow" should "hand the batch on as it was sent, with the settings it clears" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    val batch =
      """{"operations":[
        |{"id":"limit","settings":{"limit":null,"predicates":[{"attribute":"mass","value":null}]}},
        |{"id":"new1","operatorType":"Sort","reads":{"input-0":[{"result":"limit"}]}}],
        |"delete":["scan"]}""".stripMargin
    val edited =
      s"""{"workflow":$wid,"version":3,"operations":[{"id":"limit","operatorType":"Limit",
         |"reads":{},"results":[],"writtenAs":"new1"}],
         |"takenOff":[{"id":"penguins","kind":"version","rid":7,"vno":2}]}""".stripMargin
    sharedEditing.answers(200, edited)

    ok(editing(bob, wid, batch)) shouldBe mapper.readTree(edited)

    val Seq(handed) = sharedEditing.requests
    (handed.method, handed.path) shouldBe (("PATCH", s"/rooms/$wid/graph"))
    val sent = mapper.readTree(handed.body)
    val Seq(limit, sort) = sent.get("operations").elements().asScala.toSeq
    limit.get("settings") shouldBe mapper.readTree(batch).at("/operations/0/settings")
    sort.get("reads") shouldBe mapper.readTree(batch).at("/operations/1/reads")
    sent.get("delete") shouldBe mapper.readTree(batch).get("delete")
  }

  it should "be a writer's to do, and come back refused with every mistake of the batch" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    ResourceFixtures.share(ctx, wid, alice.getUid, PrivilegeEnum.READ)
    val mistakes =
      "Nothing was changed: the batch has 1 mistake.\n- limit cannot be deleted: the workflow has " +
        "nothing of this id.\nFix it and send the whole batch again."
    sharedEditing.answers(
      400,
      mapper.writeValueAsString(java.util.Map.of("code", "bad_request", "message", mistakes))
    )

    refused(editing(bob, wid, """{"delete":["limit"]}""")) shouldBe
      ((400, "bad_request", mistakes))
    sharedEditing.reset()
    editing(alice, wid, """{"delete":["limit"]}""").getStatus shouldBe 403
    editing(carol, wid, """{"delete":["limit"]}""").getStatus shouldBe 404
    sharedEditing.requests shouldBe empty
  }

  "A body that is not what its route takes" should "be refused with where in it the mistake is, and handed to nobody" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    val mistaken = Seq(
      """[]""" -> "The body must be an object.",
      """{"operations":"[{\"id\":\"limit\"}]"}""" -> "operations must be a list.",
      """{"operations":[{"operatorType":"Limit"}]}""" -> "operations[0].id must be text.",
      """{"operations":[{"id":"limit"},null]}""" -> "operations[1] must not be null.",
      """{"operations":[{"id":"limit","settings":[]}]}""" ->
        "operations[0].settings must be an object.",
      """{"operations":[{"id":"limit","reads":{"input-0":{"result":"scan"}}}]}""" ->
        "operations[0].reads.input-0 must be a list.",
      """{"operations":[{"id":"limit","reads":{"input-0":null}}]}""" ->
        "operations[0].reads.input-0 must not be null.",
      """{"operations":[{"id":"limit","reads":{"input-0":[null]}}]}""" ->
        "operations[0].reads.input-0[0] must not be null.",
      """{"operations":[{"id":"scan","reads":{"setting:fileName":[{"rid":"penguins"}]}}]}""" ->
        "operations[0].reads.setting:fileName[0].rid must be a whole number.",
      """{"delete":[null]}""" -> "delete[0] must not be null.",
      """{"operations":[{"id":"limit"}""" -> "The body is not whole JSON."
    )

    for ((body, message) <- mistaken) withClue(s"$body: ") {
      refused(editing(bob, wid, body)) shouldBe ((400, "bad_request", message))
    }
    refused(executing(bob, wid, """{"computingUnit":"the local one"}""")) shouldBe
      ((400, "bad_request", "computingUnit must be a whole number."))
    sharedEditing.requests shouldBe empty
  }

  "The operator types" should "be listed, and told with their settings and ports, to anyone signed in" in {
    val types =
      """{"items":[{"operatorType":"Limit","name":"Limit","description":"Limits the rows"}]}"""
    sharedEditing.answers(200, types)
    ok(as(bearer(carol), "/v1/operator-types", Seq.empty).get()) shouldBe mapper.readTree(types)

    val schemas =
      """{"items":[{"operatorType":"Limit","description":"Limits the rows",
        |"settings":{"limit":{"type":"integer","default":null}},"required":["limit"],
        |"ports":{"input-0":"reads one result"}}]}""".stripMargin
    sharedEditing.answers(200, schemas)
    val asked = Seq("operatorTypes" -> "Limit", "operatorTypes" -> "Sort")
    ok(as(bearer(carol), "/v1/operator-schemas", asked).get()) shouldBe mapper.readTree(schemas)

    sharedEditing.requests.map(seen => (seen.path, seen.query)) shouldBe Seq(
      ("/operator-types", None),
      ("/operator-schemas", Some("operatorTypes=Limit&operatorTypes=Sort"))
    )
    as("Bearer not-a-token", "/v1/operator-types", Seq.empty).get().getStatus shouldBe 401
  }

  "A refusal of the shared editing service" should "come back with its status and its words" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)

    sharedEditing.answers(
      409,
      """{"code":"conflict","message":"Computing unit 9 is not running."}"""
    )
    refused(executing(bob, wid)) shouldBe ((409, "conflict", "Computing unit 9 is not running."))

    sharedEditing.answers(
      404,
      """{"code":"not_found","message":"Workflow 1 has no execution 4."}"""
    )
    refused(execution(bob, wid, 4)) shouldBe
      ((404, "not_found", "Workflow 1 has no execution 4."))

    sharedEditing.answers(
      400,
      """{"code":"bad_request","message":"waitSeconds must be a whole number from 0 to 50."}"""
    )
    refused(executing(bob, wid, """{"computingUnit":9,"waitSeconds":500}""")) shouldBe
      ((400, "bad_request", "waitSeconds must be a whole number from 0 to 50."))

    sharedEditing.answers(
      503,
      """{"code":"failed","message":"The computing unit could not be reached."}"""
    )
    refused(executing(bob, wid)) shouldBe
      ((503, "failed", "The computing unit could not be reached."))
  }

  "A shared editing service that does not answer as it should" should "be 502, and 504 when it does not answer in time" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    val unexpected = "The shared editing service did not answer as expected."

    // Not the contract's shape: no JSON, not an execution, a state the contract does not have.
    sharedEditing.answers(200, "<html>ok</html>")
    refused(executing(bob, wid)) shouldBe ((502, "failed", unexpected))
    sharedEditing.answers(200, """{"eid":4}""")
    refused(execution(bob, wid, 4)) shouldBe ((502, "failed", unexpected))
    sharedEditing.answers(200, anExecution(wid, "sleeping"))
    refused(execution(bob, wid, 4)) shouldBe ((502, "failed", unexpected))

    // A refusal that says nothing.
    sharedEditing.answers(503, "upstream connect error")
    refused(executing(bob, wid)) shouldBe
      ((502, "failed", "The shared editing service answered with status 503."))

    sharedEditing.answers(200, anExecution(wid), after = Duration.ofSeconds(3))
    SharedEditingService.use(sharedEditing.settings(timeout = Duration.ofMillis(300)))
    refused(executing(bob, wid)) shouldBe
      ((504, "failed", "The shared editing service did not answer in time."))

    val closed = Using.resource(new ServerSocket(0))(_.getLocalPort)
    SharedEditingService.use(
      new SharedEditingSettings(s"http://127.0.0.1:$closed", Duration.ofSeconds(5))
    )
    refused(executing(bob, wid)) shouldBe
      ((502, "failed", "The shared editing service could not be reached: the connection failed."))
  }

  "The address of the shared editing service" should "be the deployment's, or this machine's where none is set" in {
    SharedEditingSettings.fromEnvironment(Map.empty).url shouldBe "http://localhost:1235"
    SharedEditingSettings
      .fromEnvironment(
        Map("SHARED_EDITING_ENDPOINT" -> " http://shared-editing-service-svc:1235/ ")
      )
      .url shouldBe "http://shared-editing-service-svc:1235"
    SharedEditingSettings.fromEnvironment(Map("SHARED_EDITING_ENDPOINT" -> " ")).url shouldBe
      "http://localhost:1235"
  }
}
