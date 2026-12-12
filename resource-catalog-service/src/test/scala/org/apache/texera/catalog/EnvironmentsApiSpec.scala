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
import org.apache.texera.common.python.{BuiltinEnvironments, PythonRuntime}
import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.dao.jooq.generated.Tables.{ENVIRONMENT_BUILD, SITE_SETTINGS}
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  EnvironmentHardwareEnum,
  UserRoleEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.jooq.generated.tables.records.EnvironmentBuildRecord
import org.apache.texera.resource.Environments
import org.glassfish.jersey.client.HttpUrlConnectorProvider
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import scala.jdk.CollectionConverters._

/**
  * Environments over HTTP, through the filters the catalog runs with: the built-in ones, making
  * one and its versions, the builds each asks for, who may do what, and what stays removed.
  */
class EnvironmentsApiSpec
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
    .addProvider(classOf[ProjectsResource])
    .addProvider(classOf[EnvironmentsResource])
    .build()

  private def newUser(name: String, role: UserRoleEnum = UserRoleEnum.REGULAR): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user.setRole(role)
    user
  }

  private val bob = newUser("bob")
  private val alice = newUser("alice")
  private val admin = newUser("admin", UserRoleEnum.ADMIN)

  private def ctx = getDSLContext

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice, admin).foreach(users.insert)
    api.before()
  }

  /** Every environment goes, each before the ones it is based on, and the built-ins come back. */
  override protected def beforeEach(): Unit = {
    var deleted = 1
    while (deleted > 0)
      deleted = ctx.execute(
        """DELETE FROM texera_db.resource r
          |WHERE r.kind = 'ENVIRONMENT' AND NOT EXISTS (
          |  SELECT 1 FROM texera_db.environment_version v
          |  JOIN texera_db.environment_version b ON b.evid = v.base_evid
          |  WHERE b.envid = r.rid AND v.envid <> r.rid)""".stripMargin
      )
    ctx.execute("DELETE FROM texera_db.resource WHERE kind = 'PROJECT'")
    ctx
      .deleteFrom(SITE_SETTINGS)
      .where(SITE_SETTINGS.KEY.eq(Environments.RemovedBuiltinsSetting))
      .execute()
    Environments.syncBuiltins(ctx)
  }

  override protected def afterAll(): Unit = {
    api.after()
    shutdownDB()
  }

  private def as(user: User, path: String): Invocation.Builder =
    api
      .target(path)
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", s"Bearer ${JwtAuth.jwtToken(JwtAuth.jwtClaims(user))}")
      // PATCH is not a method the JDK's connector knows.
      .property(HttpUrlConnectorProvider.SET_METHOD_WORKAROUND, true)

  private def json(body: String): Entity[String] = Entity.entity(body, MediaType.APPLICATION_JSON)

  private def read(response: Response): JsonNode =
    mapper.readTree(response.readEntity(classOf[String]))

  private def ok(response: Response): JsonNode = {
    val body = read(response)
    withClue(s"status ${response.getStatus}, $body: ") { response.getStatus shouldBe 200 }
    body
  }

  /** The message of a refusal with `status`. */
  private def refused(response: Response, status: Int): String = {
    val body = read(response)
    withClue(s"$body: ") { response.getStatus shouldBe status }
    body.get("message").asText()
  }

  private def items(page: JsonNode): Seq[JsonNode] = page.get("items").elements().asScala.toSeq

  private def texts(array: JsonNode): Seq[String] = array.elements().asScala.map(_.asText()).toSeq

  private def builtinRid(key: String): Int = Environments.builtin(ctx, key).get.getEnvid.intValue

  private def create(user: User, body: String): JsonNode =
    ok(as(user, "/v1/environments").post(json(body)))

  private def addVersion(user: User, rid: Int, body: String): Response =
    as(user, s"/v1/environments/$rid/versions").post(json(body))

  /** The builds of `rid`'s version `vno` in the database, by hardware. */
  private def builds(rid: Int, vno: Int): Map[EnvironmentHardwareEnum, EnvironmentBuildRecord] = {
    val version = Environments.find(ctx, Integer.valueOf(rid), Integer.valueOf(vno)).get
    ctx
      .selectFrom(ENVIRONMENT_BUILD)
      .where(ENVIRONMENT_BUILD.EVID.eq(version.getEvid))
      .fetch()
      .asScala
      .map(build => build.getHardware -> build)
      .toMap
  }

  "The built-in environments" should "be listed to every signed-in user, owned by the system account and public" in {
    val listed = items(ok(as(bob, "/v1/environments").get()))
    val builtins = listed.filter(_.has("builtinKey"))
    builtins.map(_.get("builtinKey").asText()).toSet shouldBe
      Set("default", "plotting", "scikit-learn", "hugging-face", "reddit")
    for (environment <- builtins) {
      environment.get("owner").get("uid").asInt() shouldBe 0
      environment.get("owner").get("name").asText() shouldBe "Texera"
      environment.get("isPublic").asBoolean() shouldBe true
      environment.get("accessLevel").asText() shouldBe "READ"
      environment.get("latest").get("vno").asInt() shouldBe 1
      environment.get("latest").get("python").asText() shouldBe "3.12"
    }
    val default = builtins.find(_.get("builtinKey").asText() == "default").get
    default.get("name").asText() shouldBe "Default"
    default.get("latest").has("base") shouldBe false
    texts(default.get("latest").get("requirements")) shouldBe empty
    val plotting = builtins.find(_.get("builtinKey").asText() == "plotting").get
    plotting.get("latest").get("base").get("builtinKey").asText() shouldBe "default"
    texts(plotting.get("latest").get("requirements")) should contain("plotly==5.24.1")
  }

  they should "each have a build for this runtime asked for, and a GPU build too when marked gpu, down to Default" in {
    val huggingFace = ok(as(bob, s"/v1/environments/${builtinRid("hugging-face")}").get())
    val shown = huggingFace.get("latest").get("builds").elements().asScala.toSeq
    shown.map(_.get("hardware").asText()) shouldBe Seq("CPU", "GPU")
    shown.foreach { build =>
      build.get("status").asText() shouldBe "PENDING"
      build.get("current").asBoolean() shouldBe true
      build.get("arch").asText() shouldBe PythonRuntime.arch
    }
    // The GPU build stacks on a GPU build of Default, though Default is not marked gpu.
    val gpu = builds(builtinRid("hugging-face"), 1)(EnvironmentHardwareEnum.GPU)
    val defaults = builds(builtinRid("default"), 1)
    gpu.getBaseBid shouldBe defaults(EnvironmentHardwareEnum.GPU).getBid
    defaults(EnvironmentHardwareEnum.CPU).getBaseBid shouldBe null
    builds(builtinRid("reddit"), 1).keySet shouldBe Set(EnvironmentHardwareEnum.CPU)
  }

  they should "give an administrator, and no one else, OWN on them" in {
    val path = s"/v1/environments/${builtinRid("plotting")}"
    ok(as(admin, path).get()).get("accessLevel").asText() shouldBe "OWN"
    ok(as(bob, path).get()).get("accessLevel").asText() shouldBe "READ"
  }

  they should "take a version from an administrator only" in {
    val plotting = builtinRid("plotting")
    refused(addVersion(bob, plotting, """{"requirements": ["plotly==6.0.0"]}"""), 403) should
      include("You need edit access")
    val added = ok(addVersion(admin, plotting, """{"requirements": ["plotly==6.0.0"]}"""))
    added.get("vno").asInt() shouldBe 2
    added.get("createdBy").get("name").asText() shouldBe "admin"
    texts(added.get("requirements")) shouldBe Seq("plotly==6.0.0")
  }

  they should "be shared with no one and put in no project" in {
    val plotting = builtinRid("plotting")
    refused(
      as(admin, s"/v1/environments/$plotting/access/${bob.getUid}")
        .put(json("""{"privilege": "WRITE"}""")),
      400
    ) should include("shared with no one")
    val project =
      ok(as(admin, "/v1/projects").post(json("""{"name": "Tools"}"""))).get("rid").asInt()
    refused(
      as(admin, s"/v1/environments/$plotting/project").put(json(s"""{"project": $project}""")),
      400
    ) should include("in no project")
  }

  "Making an environment" should "base it on the newest Default unless told, and ask for its build" in {
    val made = create(bob, """{"name": "NLP", "requirements": ["NLTK==3.9.1"]}""")
    made.get("owner").get("uid").asInt() shouldBe bob.getUid.intValue
    made.get("accessLevel").asText() shouldBe "OWN"
    made.get("isPublic").asBoolean() shouldBe false
    made.has("builtinKey") shouldBe false
    val latest = made.get("latest")
    latest.get("vno").asInt() shouldBe 1
    latest.get("base").get("builtinKey").asText() shouldBe "default"
    latest.get("base").get("vno").asInt() shouldBe 1
    latest.get("python").asText() shouldBe "3.12"
    texts(latest.get("requirements")) shouldBe Seq("nltk==3.9.1")
    latest.get("gpu").asBoolean() shouldBe false
    latest.get("createdBy").get("name").asText() shouldBe "bob"
    // One build, for CPUs, stacked on Default's.
    val made1 = builds(made.get("rid").asInt(), 1)
    made1.keySet shouldBe Set(EnvironmentHardwareEnum.CPU)
    made1(EnvironmentHardwareEnum.CPU).getStatus shouldBe EnvironmentBuildStatusEnum.PENDING
    made1(EnvironmentHardwareEnum.CPU).getBaseBid shouldBe
      builds(builtinRid("default"), 1)(EnvironmentHardwareEnum.CPU).getBid
  }

  it should "stack a GPU build on GPU builds all the way down, whatever the versions under it are marked" in {
    val made = create(
      bob,
      s"""{"name": "Embeddings", "base": {"rid": ${builtinRid("hugging-face")}},
         | "requirements": ["sentence-transformers==3.0.1"], "gpu": true}""".stripMargin
    )
    made.get("latest").get("base").get("builtinKey").asText() shouldBe "hugging-face"
    val gpu = builds(made.get("rid").asInt(), 1)(EnvironmentHardwareEnum.GPU)
    gpu.getBaseBid shouldBe builds(builtinRid("hugging-face"), 1)(
      EnvironmentHardwareEnum.GPU
    ).getBid
    // A child marked gpu of a base that is not gets the base built for GPUs too.
    val child = create(
      bob,
      s"""{"name": "Fast", "base": {"rid": ${builtinRid(
        "scikit-learn"
      )}}, "requirements": [], "gpu": true}"""
    )
    builds(child.get("rid").asInt(), 1)(EnvironmentHardwareEnum.GPU).getBaseBid shouldBe
      builds(builtinRid("scikit-learn"), 1)(EnvironmentHardwareEnum.GPU).getBid
  }

  it should "refuse requirements pip may not read, a base the caller may not read, and a name the caller has" in {
    refused(
      as(bob, "/v1/environments").post(
        json("""{"name": "Bad", "requirements": ["numpy;os_name=='nt'"]}""")
      ),
      400
    ) should include("is not valid: it contains ';'")
    val alices = create(alice, """{"name": "Private", "requirements": []}""").get("rid").asInt()
    refused(
      as(bob, "/v1/environments").post(
        json(s"""{"name": "Mine", "base": {"rid": $alices}, "requirements": []}""")
      ),
      404
    )
    create(bob, """{"name": "Twice", "requirements": []}""")
    refused(
      as(bob, "/v1/environments").post(json("""{"name": "Twice", "requirements": []}""")),
      409
    ) shouldBe
      "You already have an environment called \"Twice\"."
    // Another user may have one of that name.
    create(alice, """{"name": "Twice", "requirements": []}""")
  }

  "A new version" should "keep what is left out, and move its base to its environment's newest" in {
    val nlp = create(bob, """{"name": "NLP", "requirements": ["nltk==3.9.1"]}""").get("rid").asInt()
    ok(addVersion(admin, builtinRid("default"), """{"python": "3.13"}"""))
      .get("vno")
      .asInt() shouldBe 2

    val moved = ok(addVersion(bob, nlp, "{}"))
    moved.get("vno").asInt() shouldBe 2
    moved.get("base").get("vno").asInt() shouldBe 2
    moved.get("python").asText() shouldBe "3.13"
    texts(moved.get("requirements")) shouldBe Seq("nltk==3.9.1")

    refused(addVersion(bob, nlp, "{}"), 409) should include("a new version would change nothing")

    val pinned = ok(
      addVersion(
        bob,
        nlp,
        s"""{"base": {"rid": ${builtinRid("default")}, "vno": 1}, "requirements": ["regex"]}"""
      )
    )
    pinned.get("vno").asInt() shouldBe 3
    pinned.get("base").get("vno").asInt() shouldBe 1
    pinned.get("python").asText() shouldBe "3.12"

    val versions = items(ok(as(bob, s"/v1/environments/$nlp/versions").get()))
    versions.map(_.get("vno").asInt()) shouldBe Seq(3, 2, 1)
    ok(as(bob, s"/v1/environments/$nlp/versions/2").get()).get("python").asText() shouldBe "3.13"
    refused(as(bob, s"/v1/environments/$nlp/versions/9").get(), 404)
  }

  it should "name a Python only for Default, and a base for every environment but Default" in {
    val nlp = create(bob, """{"name": "NLP", "requirements": []}""").get("rid").asInt()
    refused(addVersion(bob, nlp, """{"python": "3.13"}"""), 400) should include(
      "Only a version of Default"
    )
    refused(
      addVersion(admin, builtinRid("default"), s"""{"base": {"rid": ${builtinRid("plotting")}}}"""),
      400
    ) should include("Default is based on no environment")
    refused(addVersion(admin, builtinRid("default"), """{"python": "latest"}"""), 400) should
      include("is not a Python version")
  }

  it should "base an environment on neither itself nor one based on it" in {
    val nlp = create(bob, """{"name": "NLP", "requirements": []}""").get("rid").asInt()
    refused(addVersion(bob, nlp, s"""{"base": {"rid": $nlp}}"""), 400) shouldBe
      "An environment is not based on itself."
    val above =
      create(bob, s"""{"name": "Above", "base": {"rid": $nlp}, "requirements": ["regex"]}""")
    refused(addVersion(bob, nlp, s"""{"base": {"rid": ${above.get("rid").asInt()}}}"""), 400) should
      include("is based on this environment")
  }

  "Sharing an environment" should "let another user base theirs on it, and not before" in {
    val nlp = create(bob, """{"name": "NLP", "requirements": ["nltk==3.9.1"]}""").get("rid").asInt()
    val basedOnNlp = s"""{"name": "Mine", "base": {"rid": $nlp}, "requirements": ["regex"]}"""
    refused(as(alice, "/v1/environments").post(json(basedOnNlp)), 404)
    ok(
      as(bob, s"/v1/environments/$nlp/access/${alice.getUid}")
        .put(json("""{"privilege": "READ"}"""))
    )
    val mine = create(alice, basedOnNlp)
    mine.get("latest").get("base").get("name").asText() shouldBe "NLP"
    val listed = items(ok(as(alice, "/v1/environments").get()))
    listed.find(_.get("rid").asInt() == nlp).get.get("accessLevel").asText() shouldBe "READ"
    // READ does not write.
    refused(addVersion(alice, nlp, """{"requirements": []}"""), 403)
  }

  "Deleting an environment" should "be refused while others are based on it, and for Default" in {
    val nlp = create(bob, """{"name": "NLP", "requirements": []}""").get("rid").asInt()
    val mine =
      create(bob, s"""{"name": "Mine", "base": {"rid": $nlp}, "requirements": ["regex"]}""")
    refused(as(bob, s"/v1/environments/$nlp").delete(), 409) shouldBe
      "1 version of other environments is based on \"NLP\", so it cannot be removed while they are."
    as(bob, s"/v1/environments/${mine.get("rid").asInt()}").delete().getStatus shouldBe 204
    as(bob, s"/v1/environments/$nlp").delete().getStatus shouldBe 204
    refused(as(bob, s"/v1/environments/$nlp").get(), 404)
    refused(as(admin, s"/v1/environments/${builtinRid("default")}").delete(), 409) should
      include("Default cannot be removed")
  }

  it should "keep a built-in environment an administrator removed out when the built-ins are made again" in {
    as(admin, s"/v1/environments/${builtinRid("reddit")}").delete().getStatus shouldBe 204
    Environments.syncBuiltins(ctx).skipped shouldBe Seq("reddit")
    Environments.builtin(ctx, "reddit") shouldBe None
    items(ok(as(bob, "/v1/environments").get())).flatMap(e =>
      Option(e.get("builtinKey")).map(_.asText())
    ) should
      not contain "reddit"
  }

  "The environments' routes" should "answer for environments only" in {
    val project = ok(as(bob, "/v1/projects").post(json("""{"name": "Work"}"""))).get("rid").asInt()
    refused(as(bob, s"/v1/environments/$project").get(), 404) shouldBe s"No environment $project."
    refused(as(bob, s"/v1/environments/$project/versions").get(), 404)
  }

  "Making the built-ins again" should "add a version when a release changes a list, and to those based on it" in {
    val newer = BuiltinEnvironments.all.map(builtin =>
      if (builtin.key == BuiltinEnvironments.Default) builtin.copy(python = Some("3.13"))
      else builtin
    )
    Environments.syncBuiltins(ctx, newer).changed.toSet shouldBe
      Set("default", "plotting", "scikit-learn", "hugging-face", "reddit")
    val plotting = Environments.newestOfBuiltin(ctx, "plotting").get
    plotting.getVno.intValue shouldBe 2
    plotting.getBaseEvid shouldBe Environments.newestOfBuiltin(ctx, "default").get.getEvid
    // The same lists again change nothing.
    Environments.syncBuiltins(ctx, newer).changed shouldBe empty
  }

  it should "leave a version an administrator added until a release changes the list" in {
    val plotting = builtinRid("plotting")
    ok(addVersion(admin, plotting, """{"requirements": ["plotly==6.0.0"]}"""))
    Environments.syncBuiltins(ctx).changed shouldBe empty
    Environments.newest(ctx, Integer.valueOf(plotting)).get.getRequirements.toSeq shouldBe Seq(
      "plotly==6.0.0"
    )
  }

  "A build for another runtime" should "be another build, which is not current" in {
    val default = Environments.newestOfBuiltin(ctx, "default").get
    val current = Environments.requestBuilds(ctx, default).head
    val other = Environments.requestBuilds(ctx, default, runtime = "f" * 64).head
    other.getBid should not be current.getBid
    other.getBuildKey should not be current.getBuildKey
    Environments.isCurrent(current) shouldBe true
    Environments.isCurrent(other) shouldBe false
    // Asked again, it is the same build.
    Environments.requestBuilds(ctx, default, runtime = "f" * 64).head.getBid shouldBe other.getBid
  }
}
