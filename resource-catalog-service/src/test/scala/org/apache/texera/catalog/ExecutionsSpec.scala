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
import org.apache.texera.catalog.backend.{SharedEditingService, SharedEditingSettings}
import org.apache.texera.catalog.model.ExecutionResult
import org.apache.texera.catalog.resource._
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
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
  * A workflow's executions over HTTP, through the filters the service runs with, against a
  * stand-in for the shared editing service: who may ask for them, what is handed to the
  * service and as whom, and how its answers and its refusals come back.
  */
class ExecutionsSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  // The service's own JSON (ResourceCatalogService.initialize).
  private val mapper: ObjectMapper = Jackson
    .newObjectMapper()
    .registerModule(OrderedScalaModule)
    .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
    .setSerializationInclusion(JsonInclude.Include.NON_ABSENT)
    .addMixIn(classOf[ExecutionResult], classOf[ExecutionsResource.KeepsEmptyCells])

  private val api: ResourceExtension = ResourceExtension
    .builder()
    .setMapper(mapper)
    .addProvider(classOf[JwtAuthFilter])
    .addProvider(classOf[UnauthorizedExceptionMapper])
    .addProvider(classOf[RolesAllowedDynamicFeature])
    .addProvider(new AuthValueFactoryProvider.Binder(classOf[SessionUser]))
    .addProvider(classOf[ErrorMapper])
    .addProvider(classOf[PermissionFilter])
    .addProvider(classOf[ExecutionsResource])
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

  /** A request by `user`, who presents `token`. */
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
      operator: String,
      query: Seq[(String, String)] = Seq.empty
  ): Response =
    as(bearer(user), s"/v1/workflows/$wid/executions/$eid/operators/$operator/result", query)
      .get()

  /** An execution of workflow `wid` as the shared editing service answers one. */
  private def anExecution(wid: Int, state: String = "completed"): String =
    s"""{"eid":4,"workflow":$wid,"state":"$state","startedAt":"2026-12-08T10:00:00.000Z",
       |"endedAt":"2026-12-08T10:00:02.500Z","startedBy":"bob","computingUnit":9,"operators":[
       |{"operatorId":"TextInput-operator-1","name":"Penguin names","state":"completed",
       |"inputRows":0,"outputRows":5},
       |{"operatorId":"Limit-operator-1","name":"First three","state":"completed",
       |"inputRows":5,"outputRows":3}]}""".stripMargin

  private val aResult: String =
    """{"columns":[{"name":"name","type":"string"},{"name":"mass","type":"integer"}],
      |"rows":[{"name":"Adelie","mass":null},{"name":"Gentoo","mass":5000}],
      |"totalRows":2}""".stripMargin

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
    handed.contentType shouldBe Some("application/json")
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
    result(carol, wid, 4, "Limit-operator-1").getStatus shouldBe 404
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

  "Reading a result" should "pass on the operator and the page, and keep a cell that holds nothing" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid)
    sharedEditing.answers(200, aResult)

    val page = ok(result(bob, wid, 4, "Limit operator 1", Seq("page" -> "2", "limit" -> "5")))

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
    handed.path shouldBe s"/rooms/$wid/executions/4/operators/Limit%20operator%201/result"
    handed.query shouldBe Some("page=2&limit=5")

    sharedEditing.reset()
    sharedEditing.answers(200, aResult)
    ok(result(bob, wid, 4, "Limit-operator-1"))
    sharedEditing.requests.map(seen => (seen.path, seen.query)) shouldBe
      Seq((s"/rooms/$wid/executions/4/operators/Limit-operator-1/result", None))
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
