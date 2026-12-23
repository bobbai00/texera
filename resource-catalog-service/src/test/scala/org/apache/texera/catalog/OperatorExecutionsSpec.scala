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
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.auth.{JwtAuth, JwtAuthFilter, SessionUser, UnauthorizedExceptionMapper}
import org.apache.texera.catalog.resource._
import org.apache.texera.dao.jooq.generated.Tables.{
  CONVERSATION,
  EXECUTION_ENVIRONMENT,
  MESSAGE,
  OPERATOR_EXECUTIONS,
  OPERATOR_PORT_EXECUTIONS,
  RESOURCE,
  RESOURCE_ACCESS,
  RESULT,
  RESULT_VERSION,
  WORKFLOW_EXECUTIONS
}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, WorkflowExecutionStatus}
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature
import org.jooq.{JSON, JSONB}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.sql.Timestamp
import scala.jdk.CollectionConverters._

/**
  * What executions recorded of the operations of a workflow, over HTTP through the filters the
  * service runs with: an operation's executions and the history of what one made, from the rows
  * the Dashboard writes and the versions the executions ran, and what each caller may read of it.
  */
class OperatorExecutionsSpec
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
    .addProvider(classOf[PermissionFilter])
    .addProvider(classOf[OperatorExecutionsResource])
    .build()

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@records.test")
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

  // What is recorded.

  private def at(day: Int): Timestamp = Timestamp.valueOf(f"2026-12-$day%02d 10:00:00")

  private val place = """{"x":0,"y":0}"""

  /** An operation's node: its type and name, its settings, an input port unless it reads none. */
  private def operation(id: String, kind: String, settings: String, reads: Boolean = true): String =
    s"""{"id":"$id","operatorType":"$kind","operatorVersion":"1","name":"$id","settings":$settings,
       |"inputPorts":[${if (reads) """{"portID":"input-0"}""" else ""}],
       |"outputPorts":[{"portID":"output-0"}],"position":$place}""".stripMargin

  /**
    * A workflow's content: these operations, each with its one result; a read of each result into
    * each operation `links` pairs it with; the scan's read of version `vno` of `dataset`; and, for
    * each of `counts`, a version of a kept result that the operation it names reads.
    */
  private def content(
      dataset: Int,
      vno: Int,
      operations: Seq[String],
      links: Seq[(String, String)],
      counts: Seq[(Int, String)] = Nil
  ): String = {
    val ids = operations.map(node => mapper.readTree(node).get("id").asText())
    val results = ids.map(id =>
      s"""{"id":"$id:output-0","operation":"$id","port":"output-0","kept":false,"position":$place}"""
    )
    val resultVersions = counts.map {
      case (rid, _) => s"""{"id":"counts-$rid","rid":$rid,"vno":1,"position":$place}"""
    }
    val reads = links.map {
      case (from, to) =>
        s"""{"id":"read-$from-$to","resource":"$from:output-0","operation":"$to","port":"input-0"}"""
    } ++ counts.map {
      case (rid, to) =>
        s"""{"id":"read-counts-$rid","resource":"counts-$rid","operation":"$to","port":"input-0"}"""
    }
    s"""{"versions":[{"id":"penguins","rid":$dataset,"vno":$vno,"position":$place}],
       |"externalResources":[],"results":[${results.mkString(",")}],
       |"resultVersions":[${resultVersions.mkString(",")}],
       |"operations":[${operations.mkString(",")}],
       |"reads":[{"id":"read-penguins","resource":"penguins","operation":"scan",
       |"port":"setting:fileName","file":"biscoe.csv"}${reads.map("," + _).mkString}],
       |"notes":[],"settings":{"dataTransferBatchSize":400}}""".stripMargin
  }

  private def scan(delimiter: String) =
    operation("scan", "CSVFileScan", s"""{"customDelimiter":"$delimiter"}""", reads = false)
  private val count = operation("count", "PythonUDFV2", """{"code":"count()"}""")

  private def version(wid: Int, content: String, day: Int): Int =
    ResourceFixtures.workflowVersion(ctx, wid, content, creationTime = at(day)).getVid.intValue

  private def execution(
      vid: Int,
      by: User,
      day: Int,
      unit: Option[Int] = None,
      agent: Option[String] = None,
      askedIn: Option[(Int, Int)] = None,
      approver: Option[User] = None
  ): Int =
    ctx
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.VID, Int.box(vid))
      .set(WORKFLOW_EXECUTIONS.UID, by.getUid)
      .set(WORKFLOW_EXECUTIONS.CUID, unit.map(Int.box).orNull)
      .set(WORKFLOW_EXECUTIONS.AGENT, agent.orNull)
      .set(WORKFLOW_EXECUTIONS.CID, askedIn.map(asked => Int.box(asked._1)).orNull)
      .set(WORKFLOW_EXECUTIONS.MESSAGE_SEQ, askedIn.map(asked => Int.box(asked._2)).orNull)
      .set(WORKFLOW_EXECUTIONS.APPROVER_UID, approver.map(_.getUid).orNull)
      .set(WORKFLOW_EXECUTIONS.STARTING_TIME, at(day))
      .set(WORKFLOW_EXECUTIONS.OUTCOME, Short.box(WorkflowExecutionStatus.Completed))
      .set(WORKFLOW_EXECUTIONS.ENDED_AT, Timestamp.valueOf(f"2026-12-$day%02d 10:05:00"))
      .returning(WORKFLOW_EXECUTIONS.EID)
      .fetchOne()
      .getEid
      .intValue

  /** The Dashboard's record of an operation of execution `eid`, as its close leaves it. */
  private def recorded(
      eid: Int,
      operatorId: String,
      reused: Boolean = false,
      outcome: Short = WorkflowExecutionStatus.Completed,
      error: String = null
  ): Unit =
    ctx
      .insertInto(OPERATOR_EXECUTIONS)
      .set(OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID, Int.box(eid))
      .set(OPERATOR_EXECUTIONS.OPERATOR_ID, operatorId)
      .set(OPERATOR_EXECUTIONS.REUSED, Boolean.box(reused))
      .set(OPERATOR_EXECUTIONS.OUTCOME, Short.box(outcome))
      .set(OPERATOR_EXECUTIONS.ERROR, error)
      .execute()

  /** A result execution `eid` keeps of the output of an operator. */
  private def kept(eid: Int, operatorId: String, rows: Long, reusedFrom: Option[Int] = None): Unit =
    ctx
      .insertInto(OPERATOR_PORT_EXECUTIONS)
      .set(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID, Int.box(eid))
      .set(
        OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID,
        s"(logicalOpId=$operatorId,layerName=main,portId=0,isInternal=false,isInput=false)"
      )
      .set(
        OPERATOR_PORT_EXECUTIONS.RESULT_URI,
        s"vfs:///eid/${reusedFrom.getOrElse(eid)}/$operatorId"
      )
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT, Long.box(rows))
      .set(OPERATOR_PORT_EXECUTIONS.REUSED_FROM, reusedFrom.map(Int.box).orNull)
      .execute()

  /** A result workflow `wid` keeps, of `node`, with its first version, which execution `eid` made. */
  private def keptResult(wid: Int, node: String, eid: Int): Int = {
    val rid = ResourceFixtures.resource(ctx, ResourceKindEnum.RESULT, bob.getUid, "Counts")
    ctx
      .insertInto(RESULT)
      .set(RESULT.RID, rid)
      .set(RESULT.WID, Int.box(wid))
      .set(RESULT.NODE, node)
      .execute()
    ctx
      .insertInto(RESULT_VERSION)
      .set(RESULT_VERSION.RID, rid)
      .set(RESULT_VERSION.VNO, Int.box(1))
      .set(RESULT_VERSION.EID, Int.box(eid))
      .set(RESULT_VERSION.CREATOR_UID, bob.getUid)
      .set(RESULT_VERSION.CREATION_TIME, at(9))
      .set(RESULT_VERSION.RESULT_URI, s"vfs:///eid/$eid/count")
      .set(RESULT_VERSION.ROW_COUNT, Long.box(3))
      .set(RESULT_VERSION.COLUMNS, JSONB.jsonb("[]"))
      .execute()
    rid.intValue
  }

  /** A chat of `owner`'s whose first message `sender` sent. */
  private def chat(owner: User, sender: User, said: String): Int = {
    val cid = ResourceFixtures.conversation(ctx, owner.getUid)
    ctx
      .insertInto(CONVERSATION)
      .set(CONVERSATION.CID, cid)
      .set(CONVERSATION.MODEL_TYPE, "claude")
      .execute()
    ctx
      .insertInto(MESSAGE)
      .set(MESSAGE.CID, cid)
      .set(MESSAGE.SEQ, Int.box(1))
      .set(MESSAGE.ROLE, "user")
      .set(MESSAGE.CONTENT, JSON.valueOf(mapper.writeValueAsString(said)))
      .set(MESSAGE.SENDER_UID, sender.getUid)
      .execute()
    cid.intValue
  }

  /**
    * Bob's penguins, and his workflow, whose scan of them feeds a count. Its first version scans
    * the first version of the penguins with commas, and was executed on his unit: the count failed.
    * Its second scans the second version with semicolons, and was executed: both completed, and
    * the count's result, which the workflow keeps, became the result's first version.
    */
  private case class World(penguins: Int, unit: Int, wid: Int, first: Int, second: Int, result: Int)

  private def world(): World = {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins").intValue
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid, creationTime = at(1))
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid, creationTime = at(2))
    val unit = ResourceFixtures.computingUnit(ctx, bob.getUid, "Big unit").intValue
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Penguin counts").intValue
    val links = Seq("scan" -> "count")
    val v1 = version(wid, content(penguins, 1, Seq(scan(","), count), links), day = 3)
    val v2 = version(wid, content(penguins, 2, Seq(scan(";"), count), links), day = 4)
    val first = execution(v1, bob, day = 5, unit = Some(unit))
    recorded(first, "scan")
    recorded(first, "count", outcome = WorkflowExecutionStatus.Failed, error = "NameError: count")
    ctx
      .insertInto(EXECUTION_ENVIRONMENT)
      .set(EXECUTION_ENVIRONMENT.EID, Int.box(first))
      .set(EXECUTION_ENVIRONMENT.OPERATOR_ID, "count")
      .set(EXECUTION_ENVIRONMENT.ENVIRONMENT_NAME, "penguin tools")
      .set(EXECUTION_ENVIRONMENT.VNO, Int.box(2))
      .execute()
    val second = execution(v2, bob, day = 6)
    recorded(second, "scan")
    recorded(second, "count")
    kept(second, "count", 3)
    val result = keptResult(wid, "count:output-0", second)
    World(penguins, unit, wid, first, second, result)
  }

  // Asking.

  private def get(user: User, path: String, query: (String, String)*): Response =
    query
      .foldLeft(api.target(path)) { case (target, (name, value)) => target.queryParam(name, value) }
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", s"Bearer ${JwtAuth.jwtToken(JwtAuth.jwtClaims(user))}")
      .get()

  private def ok(user: User, path: String, query: (String, String)*): JsonNode = {
    val response = get(user, path, query: _*)
    val body = response.readEntity(classOf[String])
    withClue(s"status ${response.getStatus}, $body: ") { response.getStatus shouldBe 200 }
    mapper.readTree(body)
  }

  private def executionsOf(user: User, wid: Int, operatorId: String): Seq[JsonNode] =
    ok(user, s"/v1/workflows/$wid/operators/$operatorId/executions")
      .get("items")
      .elements()
      .asScala
      .toSeq

  private def historyOf(user: User, wid: Int, eid: Int, operatorId: String): Seq[JsonNode] =
    ok(user, s"/v1/workflows/$wid/executions/$eid/operators/$operatorId/history")
      .get("items")
      .elements()
      .asScala
      .toSeq

  /** Each record by its execution and its operation. */
  private def keysOf(records: Seq[JsonNode]): Seq[(Int, String)] =
    records.map(record => (record.get("eid").asInt(), record.get("operatorId").asText()))

  // The executions of an operation.

  "The executions of an operation" should "be its records, newest first, each with the operation as that execution ran it" in {
    val w = world()
    val records = executionsOf(bob, w.wid, "scan")

    keysOf(records) shouldBe Seq(w.second -> "scan", w.first -> "scan")
    records.map(_.get("vno").asInt()) shouldBe Seq(2, 1)
    records.map(_.get("settings").get("customDelimiter").asText()) shouldBe Seq(";", ",")
    records.map(_.get("operatorType").asText()).distinct shouldBe Seq("CSVFileScan")
    val read = records(1).get("reads").get(0)
    (read.get("port").asText(), read.get("node").asText(), read.get("rid").asInt()) shouldBe
      ("setting:fileName", "penguins", w.penguins)
    (read.get("kind").asText(), read.get("name").asText(), read.get("vno").asInt()) shouldBe
      ("dataset", "penguins", 1)
    read.get("file").asText() shouldBe "biscoe.csv"
    records(1).get("askedBy").get("name").asText() shouldBe "bob"
    records(1).get("computingUnit").get("name").asText() shouldBe "Big unit"
    Option(records.head.get("computingUnit")) shouldBe None
  }

  it should "say how each ended, what it made, where its Python ran, and what made the rows it read" in {
    val w = world()
    val Seq(second, first) = executionsOf(bob, w.wid, "count")

    (
      first.get("outcome").asText(),
      first.get("error").asText()
    ) shouldBe ("failed", "NameError: count")
    first.get("environment").get("name").asText() shouldBe "penguin tools"
    first.get("environment").get("vno").asInt() shouldBe 2
    second.get("outcome").asText() shouldBe "completed"
    Option(second.get("error")) shouldBe None
    val made = second.get("outputs").get(0)
    (made.get("node").asText(), made.get("port").asInt(), made.get("rows").asLong()) shouldBe
      ("count:output-0", 0, 3L)
    (made.get("version").get("rid").asInt(), made.get("version").get("vno").asInt()) shouldBe
      (w.result, 1)
    val read = second.get("reads").get(0)
    (read.get("node").asText(), Option(read.get("rid")), read.get("operation").asText()) shouldBe
      ("scan:output-0", None, "scan")
    val madeBy = read.get("madeBy")
    (
      madeBy.get("workflow").asInt(),
      madeBy.get("eid").asInt(),
      madeBy.get("operatorId").asText()
    ) shouldBe
      (w.wid, w.second, "scan")
  }

  it should "keep the rows of what it made in the version of a kept result it became, once a later execution's port took its place" in {
    val w = world()
    // A later execution that keeps the same port takes the place of the second's row, which goes.
    ctx
      .deleteFrom(OPERATOR_PORT_EXECUTIONS)
      .where(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID.eq(Int.box(w.second)))
      .execute()

    val made = executionsOf(bob, w.wid, "count").head.get("outputs").get(0)

    (made.get("rows").asLong(), made.get("version").get("vno").asInt()) shouldBe (3L, 1)
    // What the scan made became no version: its rows are not known.
    Option(executionsOf(bob, w.wid, "scan").head.get("outputs").get(0).get("rows")) shouldBe None
  }

  it should "come a page at a time" in {
    val w = world()
    val path = s"/v1/workflows/${w.wid}/operators/scan/executions"
    val page = ok(bob, path, "limit" -> "1")
    keysOf(page.get("items").elements().asScala.toSeq) shouldBe Seq(w.second -> "scan")
    val cursor = page.get("nextCursor").asText()
    keysOf(
      ok(bob, path, "limit" -> "1", "cursor" -> cursor)
        .get("items")
        .elements()
        .asScala
        .toSeq
    ) shouldBe Seq(w.first -> "scan")
  }

  it should "say which agent asked for whom and who approved, and the message only to whoever may read the chat" in {
    val w = world()
    ResourceFixtures.share(ctx, Int.box(w.wid), alice.getUid, PrivilegeEnum.READ)
    val cid = chat(bob, bob, "Count the penguins")
    val vid = ResourceFixtures
      .workflowVersion(ctx, w.wid, content(w.penguins, 2, Seq(scan(";")), Nil))
      .getVid
    val asked = execution(
      vid,
      bob,
      day = 7,
      agent = Some("Texera Agent"),
      askedIn = Some(cid -> 1),
      approver = Some(alice)
    )
    recorded(asked, "scan")

    val toBob = executionsOf(bob, w.wid, "scan").head
    toBob.get("eid").asInt() shouldBe asked
    toBob.get("agent").asText() shouldBe "Texera Agent"
    toBob.get("askedBy").get("name").asText() shouldBe "bob"
    toBob.get("askedIn").get("conversation").asInt() shouldBe cid
    toBob.get("askedIn").get("seq").asInt() shouldBe 1
    toBob.get("askedIn").get("message").get("content").asText() shouldBe "Count the penguins"
    toBob.get("approvedBy").get("name").asText() shouldBe "alice"
    val toAlice = executionsOf(alice, w.wid, "scan").head
    toAlice.get("askedIn").get("seq").asInt() shouldBe 1
    Option(toAlice.get("askedIn").get("message")) shouldBe None
    // Nor does the unit of someone else's reach her.
    Option(executionsOf(alice, w.wid, "scan").last.get("computingUnit")) shouldBe None
  }

  it should "reach whoever sees the workflow only because it is public with their own executions alone" in {
    val w = world()
    ctx
      .update(RESOURCE)
      .set(RESOURCE.IS_PUBLIC, Boolean.box(true))
      .where(RESOURCE.RID.eq(Int.box(w.wid)))
      .execute()
    val vid = ResourceFixtures
      .workflowVersion(ctx, w.wid, content(w.penguins, 2, Seq(scan(";")), Nil))
      .getVid
    val own = execution(vid, carol, day = 7)
    recorded(own, "scan")

    keysOf(executionsOf(carol, w.wid, "scan")) shouldBe Seq(own -> "scan")
    keysOf(executionsOf(bob, w.wid, "scan")) shouldBe Seq(
      own -> "scan",
      w.second -> "scan",
      w.first -> "scan"
    )
    get(
      carol,
      s"/v1/workflows/${w.wid}/executions/${w.second}/operators/count/history"
    ).getStatus shouldBe 404
  }

  it should "be refused to whoever may not read the workflow, as if there were none" in {
    val w = world()
    get(alice, s"/v1/workflows/${w.wid}/operators/scan/executions").getStatus shouldBe 404
    get(
      alice,
      s"/v1/workflows/${w.wid}/executions/${w.second}/operators/count/history"
    ).getStatus shouldBe 404
  }

  // The history of what an operation made.

  "The history of what an operation made" should "go back run by run, through a result reused to the execution that computed it" in {
    val w = world()
    val chart = operation("chart", "BarChart", "{}")
    val v3 = version(
      w.wid,
      content(
        w.penguins,
        2,
        Seq(scan(";"), count, chart),
        Seq("scan" -> "count", "count" -> "chart")
      ),
      day = 7
    )
    val third = execution(v3, bob, day = 8)
    recorded(third, "count", reused = true)
    kept(third, "count", 3, reusedFrom = Some(w.second))
    recorded(third, "chart")

    keysOf(historyOf(bob, w.wid, third, "chart")) shouldBe
      Seq(third -> "chart", w.second -> "count", w.second -> "scan")
    // Asked of the operation the execution reused, it goes on from the execution that computed it.
    val reusing = historyOf(bob, w.wid, third, "count")
    keysOf(reusing) shouldBe Seq(third -> "count", w.second -> "count", w.second -> "scan")
    // What it read is the scan's, whose rows it read nothing of in the execution that reused it.
    val read = reusing.head.get("reads").get(0)
    (read.get("operation").asText(), read.has("madeBy")) shouldBe ("scan", false)
  }

  it should "put each record before the records of what it read, where two reads come to one" in {
    val w = world()
    val join = operation("join", "HashJoin", "{}")
    val v3 = version(
      w.wid,
      content(
        w.penguins,
        2,
        Seq(scan(";"), count, join),
        Seq("scan" -> "join", "count" -> "join", "scan" -> "count")
      ),
      day = 7
    )
    val third = execution(v3, bob, day = 8)
    Seq("scan", "count", "join").foreach(recorded(third, _))

    keysOf(historyOf(bob, w.wid, third, "join")) shouldBe
      Seq(third -> "join", third -> "count", third -> "scan")
  }

  it should "go on through a version of a kept result into the workflow that made it, for whoever may read that one" in {
    val w = world()
    val wid = ResourceFixtures.workflow(ctx, alice.getUid, "Penguin charts").intValue
    ResourceFixtures.share(ctx, Int.box(wid), carol.getUid, PrivilegeEnum.READ)
    val plot = operation("plot", "BarChart", "{}")
    val vid = version(
      wid,
      content(w.penguins, 2, Seq(scan(";"), plot), Nil, counts = Seq(w.result -> "plot")),
      day = 7
    )
    val charted = execution(vid, alice, day = 8)
    recorded(charted, "scan")
    recorded(charted, "plot")
    ResourceFixtures.share(ctx, Int.box(w.wid), alice.getUid, PrivilegeEnum.READ)

    keysOf(historyOf(alice, wid, charted, "plot")) shouldBe
      Seq(charted -> "plot", w.second -> "count", w.second -> "scan")
    val toCarol = historyOf(carol, wid, charted, "plot")
    keysOf(toCarol) shouldBe Seq(charted -> "plot")
    val read = toCarol.head.get("reads").get(0)
    (read.get("kind").asText(), read.get("rid").asInt(), read.get("vno").asInt()) shouldBe
      ("result", w.result, 1)
    Option(read.get("name")) shouldBe None
    read.get("madeBy").get("eid").asInt() shouldBe w.second
  }

  it should "be empty for an operation the execution did not have, and refused for an execution of another workflow" in {
    val w = world()
    historyOf(bob, w.wid, w.second, "chart") shouldBe Nil
    val other = ResourceFixtures.workflow(ctx, bob.getUid, "Other").intValue
    get(
      bob,
      s"/v1/workflows/$other/executions/${w.second}/operators/count/history"
    ).getStatus shouldBe 404
  }
}
