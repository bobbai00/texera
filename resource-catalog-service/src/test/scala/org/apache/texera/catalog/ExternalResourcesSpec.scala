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
import org.apache.texera.catalog.StubGitHub.{Atlas, BrainTools}
import org.apache.texera.catalog.external.{GitHub, GitHubSettings}
import org.apache.texera.catalog.resource._
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.glassfish.jersey.client.HttpUrlConnectorProvider
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.net.ServerSocket
import java.nio.charset.StandardCharsets.UTF_8
import java.time.Duration
import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * External resources over HTTP, through the filters the service runs with, against a stand-in
  * for GitHub: adding a repository by its address, reading its files at its revision, who may
  * do either, and the routes every kind has.
  */
class ExternalResourcesSpec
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
    .addProvider(classOf[ConversationsResource])
    .addProvider(classOf[ExternalResourcesResource])
    .build()

  private val github = new StubGitHub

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
    GitHub.use(github.settings())
    api.before()
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
    github.reset()
  }

  override protected def afterAll(): Unit = {
    api.after()
    github.stop()
    GitHub.use(GitHubSettings.fromEnvironment())
    shutdownDB()
  }

  /** A request by `user`; the query, if any, is given apart, so that its values are encoded. */
  private def as(
      user: User,
      path: String,
      query: Seq[(String, String)] = Seq.empty,
      headers: Seq[(String, String)] = Seq.empty
  ): Invocation.Builder = {
    val request = query
      .foldLeft(api.target(path)) { case (target, (name, value)) => target.queryParam(name, value) }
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

  /** The status of a refusal, and its message. */
  private def refused(response: Response): (Int, String) =
    (response.getStatus, read(response).get("message").asText())

  private def rids(page: JsonNode): Set[Int] =
    page.get("items").elements().asScala.map(_.get("rid").asInt()).toSet

  private def paths(list: JsonNode): Seq[String] =
    list.get("items").elements().asScala.map(_.get("path").asText()).toSeq

  private def inChat(chat: Int): Seq[(String, String)] = Seq("Texera-Conversation" -> chat.toString)

  private def add(user: User, url: String, headers: Seq[(String, String)] = Seq.empty): Response =
    as(user, "/v1/external-resources", headers = headers)
      .post(json(mapper.writeValueAsString(java.util.Map.of("url", url))))

  private def added(user: User, url: String, headers: Seq[(String, String)] = Seq.empty): Int =
    ok(add(user, url, headers)).get("rid").asInt()

  private def files(user: User, rid: Int, prefix: Option[String] = None): Response =
    as(user, s"/v1/external-resources/$rid/files", prefix.map("prefix" -> _).toSeq).get()

  private def file(
      user: User,
      rid: Int,
      path: String,
      headers: Seq[(String, String)] = Seq.empty
  ): Response =
    as(user, s"/v1/external-resources/$rid/file", Seq("path" -> path), headers).get()

  private def list(user: User, query: (String, String)*): JsonNode =
    ok(as(user, "/v1/external-resources", query).get())

  private def newChat(owner: User): Int =
    ok(as(owner, "/v1/conversations").post(json("""{"modelType":"claude-haiku-5.5"}""")))
      .get("rid")
      .asInt()

  private def share(owner: User, kind: String, rid: Int, user: User, privilege: String): Unit =
    ok(
      as(owner, s"/v1/$kind/$rid/access/${user.getUid}")
        .put(json(s"""{"privilege":"$privilege"}"""))
    )

  /** What a conversation made and what it read, as the conversation's page lists them. */
  private def madeAndRead(owner: User, chat: Int): (Seq[Int], Seq[Int]) = {
    val resources = ok(as(owner, s"/v1/conversations/$chat/resources").get())
    (
      resources.get("created").elements().asScala.map(_.get("rid").asInt()).toSeq,
      resources.get("read").elements().asScala.map(_.get("resource").get("rid").asInt()).toSeq
    )
  }

  "Adding an external resource" should "pin a public repository at the head of its default branch, with its name, description and files" in {
    val resource = ok(add(bob, BrainTools.Url))

    resource.get("kind").asText() shouldBe "external-resource"
    resource.get("provider").asText() shouldBe "github"
    resource.get("url").asText() shouldBe BrainTools.Url
    resource.get("revision").asText() shouldBe BrainTools.Main
    resource.get("ref").asText() shouldBe "main"
    resource.get("fileCount").asInt() shouldBe BrainTools.main.size
    resource.get("name").asText() shouldBe "brain-tools"
    resource.get("description").asText() shouldBe BrainTools.Description
    resource.get("owner").get("name").asText() shouldBe "bob"
    resource.get("createdBy").get("name").asText() shouldBe "bob"
    resource.get("accessLevel").asText() shouldBe "OWN"
    resource.get("isPublic").asBoolean() shouldBe false
    resource.has("createdIn") shouldBe false
    // A repository without a description is added without one.
    ok(add(bob, Atlas.Url)).has("description") shouldBe false
  }

  it should "give back the one the caller added, as it is, whatever form its address takes" in {
    val rid = added(bob, BrainTools.Url)
    // GitHub's main moves on; the resource stays where it was pinned.
    github.push("main", BrainTools.Later)
    github.forget()

    Seq(
      "https://github.com/texera-demo/brain-tools.git",
      "https://github.com/texera-demo/brain-tools/",
      "http://github.com/texera-demo/brain-tools",
      "https://www.github.com/texera-demo/brain-tools",
      "github.com/texera-demo/brain-tools",
      "https://github.com/Texera-Demo/Brain-Tools",
      "  https://github.com/texera-demo/brain-tools?tab=readme-ov-file#readme  ",
      "https://github.com/texera-demo/brain-tools/tree/dev/src",
      "https://github.com/texera-demo/brain-tools/blob/main/README.md"
    ).foreach { address =>
      val again = ok(add(bob, address))
      withClue(s"$address: ") {
        again.get("rid").asInt() shouldBe rid
        again.get("revision").asText() shouldBe BrainTools.Main
        again.get("ref").asText() shouldBe "main"
      }
    }
    // None of them asked GitHub anything.
    github.requests shouldBe empty

    // A repository that GitHub renamed is the one under its new name.
    ok(add(bob, "https://github.com/texera-demo/old-brain-tools")).get("rid").asInt() shouldBe rid
    rids(list(bob)) shouldBe Set(rid)

    // Another person adds one of their own, at the commit main is at now.
    val alices = ok(add(alice, BrainTools.Url))
    alices.get("rid").asInt() should not be rid
    alices.get("revision").asText() shouldBe BrainTools.Later
  }

  it should "pin the branch, tag or commit that the address of a branch, folder or file names" in {
    def pinnedBy(address: String): (String, Option[String], Int) = {
      val resource = ok(add(bob, address))
      as(bob, s"/v1/external-resources/${resource.get("rid").asInt()}")
        .delete()
        .getStatus shouldBe 204
      (
        resource.get("revision").asText(),
        Option(resource.get("ref")).map(_.asText()),
        resource.get("fileCount").asInt()
      )
    }
    val at = BrainTools.Url

    pinnedBy(s"$at/tree/dev") shouldBe ((BrainTools.Dev, Some("dev"), 2))
    pinnedBy(s"$at/tree/dev/src") shouldBe ((BrainTools.Dev, Some("dev"), 2))
    // A branch's name may hold a slash.
    pinnedBy(s"$at/tree/feature/cells") shouldBe ((BrainTools.Cells, Some("feature/cells"), 2))
    pinnedBy(s"$at/blob/feature/cells/src/cells.py") shouldBe
      ((BrainTools.Cells, Some("feature/cells"), 2))
    pinnedBy(s"$at/tree/v1.0") shouldBe ((BrainTools.Main, Some("v1.0"), BrainTools.main.size))
    pinnedBy(s"$at/blob/main/docs/read%20me%20%C3%BC.md") shouldBe
      ((BrainTools.Main, Some("main"), BrainTools.main.size))
    // The address of a commit pins that commit, on no branch.
    pinnedBy(s"$at/tree/${BrainTools.Dev.take(10)}") shouldBe ((BrainTools.Dev, None, 2))
    pinnedBy(s"$at/tree/${BrainTools.Dev}/src") shouldBe ((BrainTools.Dev, None, 2))
  }

  it should "refuse what is not the address of a repository on GitHub, and a branch the repository does not have" in {
    Seq(
      "",
      "   ",
      "brain-tools",
      "https://gitlab.com/texera-demo/brain-tools",
      "ftp://github.com/texera-demo/brain-tools",
      "https://github.com/texera-demo",
      "https://github.com/texera-demo/brain-tools/issues/3",
      "https://github.com/texera-demo/brain-tools/tree",
      "https://github.com/texera-demo/brain-tools/blob/main",
      "https://github.com/-texera-demo/brain-tools",
      "https://github.com/texera-demo/..",
      "https://github.com/texera-demo/brain-tools/tree/a%zz"
    ).foreach { address =>
      withClue(s"$address: ") { add(bob, address).getStatus shouldBe 400 }
    }
    as(bob, "/v1/external-resources").post(json("{}")).getStatus shouldBe 400
    val (status, message) =
      refused(as(bob, "/v1/external-resources").post(json("""{"url":null}""")))
    status shouldBe 400
    message should include("https://github.com/")

    val (noBranch, why) = refused(add(bob, s"${BrainTools.Url}/tree/no-such-branch/src"))
    noBranch shouldBe 404
    why should include("no-such-branch")
    rids(list(bob)) shouldBe empty
  }

  it should "refuse a private repository and one GitHub does not have, and answer 502 when GitHub fails" in {
    val (secret, why) = refused(add(bob, "https://github.com/texera-demo/secret-lab"))
    secret shouldBe 404
    why should include("public repository texera-demo/secret-lab")
    refused(add(bob, "https://github.com/texera-demo/no-such-repository"))._1 shouldBe 404
    val (nothingToPin, whyNothing) = refused(add(bob, "https://github.com/texera-demo/empty"))
    nothingToPin shouldBe 400
    whyNothing should include("empty")

    val failing = add(bob, "https://github.com/texera-demo/broken")
    failing.getStatus shouldBe 502
    read(failing).get("code").asText() shouldBe "failed"
    val (limited, whyLimited) = refused(add(bob, "https://github.com/texera-demo/rate-limited"))
    limited shouldBe 502
    whyLimited should include("Try again later")

    GitHub.use(github.settings(timeout = Duration.ofMillis(300)))
    try {
      val (slow, whySlow) = refused(add(bob, "https://github.com/texera-demo/slow"))
      slow shouldBe 502
      whySlow should include("did not answer in time")
    } finally GitHub.use(github.settings())

    // Where nothing answers at all.
    val closedPort = Using.resource(new ServerSocket(0))(_.getLocalPort)
    GitHub.use(
      new GitHubSettings(
        s"http://127.0.0.1:$closedPort",
        s"http://127.0.0.1:$closedPort",
        None,
        Duration.ofSeconds(2)
      )
    )
    try refused(add(bob, BrainTools.Url)) shouldBe
      ((502, "GitHub could not be reached: the connection failed."))
    finally GitHub.use(github.settings())

    rids(list(bob)) shouldBe empty
  }

  "An external resource made in a conversation" should "be reached by whoever the conversation is shared with, and by nobody else" in {
    val chat = newChat(bob)
    val made = ok(add(bob, BrainTools.Url, inChat(chat)))
    val rid = made.get("rid").asInt()
    made.get("createdIn").get("rid").asInt() shouldBe chat
    madeAndRead(bob, chat) shouldBe ((Seq(rid), Seq.empty))

    // Before the chat is shared, Alice reaches none of it.
    as(alice, s"/v1/external-resources/$rid").get().getStatus shouldBe 404
    files(alice, rid).getStatus shouldBe 404
    file(alice, rid, "README.md").getStatus shouldBe 404
    rids(list(alice)) shouldBe empty

    share(bob, "conversations", chat, alice, "READ")
    val hers = ok(as(alice, s"/v1/external-resources/$rid").get())
    hers.get("accessLevel").asText() shouldBe "READ"
    hers.get("sharedThrough").get("rid").asInt() shouldBe chat
    rids(list(alice)) shouldBe Set(rid)
    rids(list(alice, "createdIn" -> chat.toString)) shouldBe Set(rid)
    rids(list(alice, "shared" -> "true")) shouldBe Set(rid)
    paths(ok(files(alice, rid))) should contain("README.md")
    ok(file(alice, rid, "README.md")).get("text").asText() shouldBe BrainTools.Readme
    // Reading it is not changing it.
    as(alice, s"/v1/external-resources/$rid")
      .method("PATCH", json("""{"name":"mine"}"""))
      .getStatus shouldBe 403
    as(alice, s"/v1/external-resources/$rid").delete().getStatus shouldBe 403
    // Nor may she add in a chat she only reads; the repository is not added for her.
    add(alice, BrainTools.Url, inChat(chat)).getStatus shouldBe 403
    rids(list(alice)) shouldBe Set(rid)

    // Carol has nothing to do with the chat.
    as(carol, s"/v1/external-resources/$rid").get().getStatus shouldBe 404
    files(carol, rid).getStatus shouldBe 404
    rids(list(carol)) shouldBe empty
    add(carol, BrainTools.Url, inChat(chat)).getStatus shouldBe 404
    add(carol, BrainTools.Url, Seq("Texera-Conversation" -> "424242")).getStatus shouldBe 404
    rids(list(carol)) shouldBe empty

    // Taking the chat back takes the repository back with it.
    as(bob, s"/v1/conversations/$chat/access/${alice.getUid}").delete().getStatus shouldBe 204
    as(alice, s"/v1/external-resources/$rid").get().getStatus shouldBe 404
  }

  it should "be what another chat of its owner read, when it is added there again" in {
    val first = newChat(bob)
    val second = newChat(bob)
    val rid = added(bob, BrainTools.Url, inChat(first))

    added(bob, BrainTools.Url, inChat(second)) shouldBe rid

    madeAndRead(bob, first) shouldBe ((Seq(rid), Seq.empty))
    madeAndRead(bob, second) shouldBe ((Seq.empty, Seq(rid)))
  }

  "The files of an external resource" should "be listed in the order of their paths: all of them, or a folder's" in {
    val rid = added(bob, BrainTools.Url)

    val all = ok(files(bob, rid))
    all.get("truncated").asBoolean() shouldBe false
    paths(all) shouldBe BrainTools.main.keys.toSeq.sorted
    all
      .get("items")
      .elements()
      .asScala
      .map(item => item.get("path").asText() -> item.get("size").asLong())
      .toMap shouldBe
      BrainTools.main.view.mapValues(_.length.toLong).toMap

    val inSrc = Seq("src/analysis.py", "src/util/io.py")
    paths(ok(files(bob, rid, Some("src/")))) shouldBe inSrc
    paths(ok(files(bob, rid, Some("src")))) shouldBe inSrc
    paths(ok(files(bob, rid, Some("/src/util")))) shouldBe Seq("src/util/io.py")
    paths(ok(files(bob, rid, Some("README.md")))) shouldBe Seq("README.md")
    paths(ok(files(bob, rid, Some("sr")))) shouldBe empty
    paths(ok(files(bob, rid, Some("")))) shouldBe BrainTools.main.keys.toSeq.sorted
  }

  it should "say when GitHub listed only part of them, and a file that is not listed is not there" in {
    val rid = added(bob, Atlas.Url)

    val listed = ok(files(bob, rid))
    listed.get("truncated").asBoolean() shouldBe true
    paths(listed) shouldBe Seq("README.md", "regions/ca3.json")
    val (status, why) = refused(file(bob, rid, "regions/ca1.json"))
    status shouldBe 404
    why should include("only part")
  }

  "A file of an external resource" should "be read as text at the resource's revision, and recorded as read by the conversation that asks" in {
    val chat = newChat(bob)
    val rid = added(bob, BrainTools.Url)
    // GitHub's main moves on, and the file with it; what is read is the pinned commit's.
    github.push("main", BrainTools.Later)
    github.forget()

    val content = ok(file(bob, rid, "src/analysis.py", inChat(chat)))
    content.get("path").asText() shouldBe "src/analysis.py"
    content.get("revision").asText() shouldBe BrainTools.Main
    content.get("size").asLong() shouldBe BrainTools.Analysis.getBytes(UTF_8).length
    content.get("text").asText() shouldBe BrainTools.Analysis
    content.has("withheld") shouldBe false
    github.requests.map(_.path) shouldBe
      Seq(s"/raw/texera-demo/brain-tools/${BrainTools.Main}/src/analysis.py")
    madeAndRead(bob, chat) shouldBe ((Seq.empty, Seq(rid)))

    // A name with a space and an umlaut is asked for as such.
    ok(file(bob, rid, "docs/read me ü.md")).get("text").asText() shouldBe BrainTools.OddlyNamed
    ok(file(bob, rid, "/README.md")).get("text").asText() shouldBe BrainTools.Readme
  }

  it should "be withheld, with why, when it is binary, not UTF-8, or longer than 256 KiB" in {
    val rid = added(bob, BrainTools.Url)

    val binary = ok(file(bob, rid, "data/scan.bin"))
    binary.has("text") shouldBe false
    binary.get("withheld").asText() should include("NUL")
    binary.get("size").asLong() shouldBe 16L
    val latin = ok(file(bob, rid, "docs/notes-latin1.txt"))
    latin.has("text") shouldBe false
    latin.get("withheld").asText() should include("UTF-8")

    github.forget()
    val long = ok(file(bob, rid, "data/regions.csv"))
    long.has("text") shouldBe false
    long.get("withheld").asText() should include("256 KiB")
    long.get("size").asLong() shouldBe BrainTools.Regions.length.toLong
    // What is too long to read is not fetched.
    github.requests shouldBe empty
  }

  it should "be 404 at a path where the revision has no file, and 502 when GitHub does not give it" in {
    val chat = newChat(bob)
    val rid = added(bob, BrainTools.Url)

    val (missing, why) = refused(file(bob, rid, "src/missing.py"))
    missing shouldBe 404
    why should include("src/missing.py")
    file(bob, rid, "src").getStatus shouldBe 404
    as(bob, s"/v1/external-resources/$rid/file").get().getStatus shouldBe 400

    github.filesFail = true
    file(bob, rid, "README.md", inChat(chat)).getStatus shouldBe 502
    // A file that could not be read was not read.
    madeAndRead(bob, chat) shouldBe ((Seq.empty, Seq.empty))
  }

  "The routes every kind has" should "list, read and change an external resource, and let only its owner delete it" in {
    val rid = added(bob, BrainTools.Url)
    val atlas = added(bob, Atlas.Url)

    val listed = list(bob)
    rids(listed) shouldBe Set(rid, atlas)
    val first = listed.get("items").elements().asScala.find(_.get("rid").asInt() == rid).get
    first.get("url").asText() shouldBe BrainTools.Url
    first.get("fileCount").asInt() shouldBe BrainTools.main.size
    rids(list(bob, "q" -> "neurons")) shouldBe Set(rid)
    val page = list(bob, "limit" -> "1")
    page.get("items").size() shouldBe 1
    rids(list(bob, "limit" -> "1", "cursor" -> page.get("nextCursor").asText())) should have size 1
    // The routes of every kind reach it too.
    ok(as(bob, s"/v1/resources/$rid").get()).get("kind").asText() shouldBe "external-resource"
    rids(ok(as(bob, "/v1/resources", Seq("kind" -> "external-resource")).get())) shouldBe
      Set(rid, atlas)
    ok(as(bob, s"/v1/external-resources/$rid").get()).get("revision").asText() shouldBe
      BrainTools.Main

    // Shared through its access list, Alice may change what every kind has in common.
    share(bob, "external-resources", rid, alice, "WRITE")
    val renamed = ok(
      as(alice, s"/v1/external-resources/$rid")
        .method("PATCH", json("""{"name":"Neuron tools","description":"Counts neurons."}"""))
    )
    renamed.get("name").asText() shouldBe "Neuron tools"
    renamed.get("description").asText() shouldBe "Counts neurons."
    renamed.get("accessLevel").asText() shouldBe "WRITE"
    renamed.get("url").asText() shouldBe BrainTools.Url
    renamed.get("revision").asText() shouldBe BrainTools.Main
    as(alice, s"/v1/external-resources/$rid")
      .method("PATCH", json("""{"isPublic":true}"""))
      .getStatus shouldBe 403
    as(alice, s"/v1/external-resources/$rid").delete().getStatus shouldBe 403

    // Its owner makes it public, and anybody reads it.
    ok(
      as(bob, s"/v1/external-resources/$rid").method("PATCH", json("""{"isPublic":true}"""))
    ).get("isPublic").asBoolean() shouldBe true
    ok(as(carol, s"/v1/external-resources/$rid").get()).get("accessLevel").asText() shouldBe "READ"
    ok(file(carol, rid, "README.md")).get("text").asText() shouldBe BrainTools.Readme

    as(bob, s"/v1/external-resources/$rid").delete().getStatus shouldBe 204
    as(bob, s"/v1/external-resources/$rid").get().getStatus shouldBe 404
    rids(list(bob)) shouldBe Set(atlas)
    // Deleted, it is added anew.
    added(bob, BrainTools.Url) should not be rid
  }

  "Another kind's resource" should "not be reached through the routes of external resources" in {
    val workflow = ResourceFixtures.workflow(ctx, bob.getUid, "Neuron count").intValue
    val chat = newChat(bob)
    Seq(workflow, chat).foreach { rid =>
      withClue(s"resource $rid: ") {
        as(bob, s"/v1/external-resources/$rid").get().getStatus shouldBe 404
        files(bob, rid).getStatus shouldBe 404
        file(bob, rid, "README.md").getStatus shouldBe 404
        as(bob, s"/v1/external-resources/$rid")
          .method("PATCH", json("""{"name":"renamed"}"""))
          .getStatus shouldBe 404
        as(bob, s"/v1/external-resources/$rid").delete().getStatus shouldBe 404
      }
    }
    ok(as(bob, s"/v1/workflows/$workflow").get()).get("name").asText() shouldBe "Neuron count"
    ok(as(bob, s"/v1/conversations/$chat").get()).get("kind").asText() shouldBe "conversation"
    // Nor is an external resource reached as another kind.
    val rid = added(bob, BrainTools.Url)
    as(bob, s"/v1/workflows/$rid").get().getStatus shouldBe 404
  }

  "GitHub" should "be told who asks, and given the deployment's token only when it has one, and only at its API" in {
    added(bob, BrainTools.Url)
    val calls = github.requests.filter(_.path.startsWith("/api/"))
    calls.map(_.path) shouldBe Seq(
      "/api/repos/texera-demo/brain-tools",
      "/api/repos/texera-demo/brain-tools/commits/main",
      s"/api/repos/texera-demo/brain-tools/git/trees/${BrainTools.Main}"
    )
    calls.map(_.userAgent).toSet shouldBe Set(Some(GitHub.UserAgent))
    calls.map(_.accept) shouldBe Seq(
      Some("application/vnd.github+json"),
      Some("application/vnd.github.sha"),
      Some("application/vnd.github+json")
    )
    calls.map(_.authorization).toSet shouldBe Set(None)

    GitHub.use(github.settings(token = Some("stub-token")))
    try {
      github.forget()
      val rid = added(alice, BrainTools.Url)
      ok(file(alice, rid, "README.md"))
      val (toApi, toFiles) = github.requests.partition(_.path.startsWith("/api/"))
      toApi.map(_.authorization).toSet shouldBe Set(Some("Bearer stub-token"))
      toFiles.map(_.authorization) shouldBe Seq(None)
      toFiles.map(_.userAgent) shouldBe Seq(Some(GitHub.UserAgent))
    } finally GitHub.use(github.settings())

    // The settings come from the deployment's environment, and never say the token.
    val settings = GitHubSettings.fromEnvironment(
      Map("GITHUB_API_URL" -> "https://github.example.org/api/v3/", "GITHUB_TOKEN" -> "stub-token")
    )
    settings.apiUrl shouldBe "https://github.example.org/api/v3"
    settings.rawUrl shouldBe GitHubSettings.DefaultRawUrl
    settings.toString should not include "stub-token"
    GitHubSettings.fromEnvironment(Map("GITHUB_TOKEN" -> "  ")).toString should include("not set")
  }
}
