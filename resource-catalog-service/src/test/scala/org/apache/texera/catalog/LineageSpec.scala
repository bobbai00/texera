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
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.auth.{JwtAuth, JwtAuthFilter, SessionUser, UnauthorizedExceptionMapper}
import org.apache.texera.catalog.resource._
import org.apache.texera.dao.jooq.generated.Tables.{
  CONVERSATION,
  EXTERNAL_RESOURCE,
  MESSAGE,
  OPERATOR_EXECUTIONS,
  OPERATOR_PORT_EXECUTIONS,
  RESOURCE,
  RESOURCE_ACCESS,
  RESULT,
  RESULT_VERSION,
  WORKFLOW,
  WORKFLOW_EXECUTIONS
}
import org.apache.texera.dao.jooq.generated.enums.{
  ExternalProviderEnum,
  PrivilegeEnum,
  ResourceKindEnum,
  UserRoleEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, WorkflowExecutionStatus}
import org.apache.texera.resource.WorkflowLineage
import org.glassfish.jersey.server.filter.RolesAllowedDynamicFeature
import org.jooq.{JSON, JSONB}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.sql.Timestamp
import java.time.{Instant, OffsetDateTime}
import scala.jdk.CollectionConverters._

/**
  * The lineage of a resource over HTTP, through the filters the service runs with, from what the
  * saves of workflow versions and their executions recorded: a workflow's, a dataset's, a
  * repository's, and what each caller may see of it.
  */
class LineageSpec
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
    .addProvider(classOf[LineagesResource])
    .build()

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@lineage.test")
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

  private def lineageOf(user: User, rid: Int): Response =
    api
      .target(s"/v1/resources/$rid/lineage")
      .request(MediaType.APPLICATION_JSON)
      .header("Authorization", s"Bearer ${JwtAuth.jwtToken(JwtAuth.jwtClaims(user))}")
      .get()

  private def lineage(user: User, rid: Int): JsonNode = {
    val response = lineageOf(user, rid)
    val body = response.readEntity(classOf[String])
    withClue(s"status ${response.getStatus}, $body: ") { response.getStatus shouldBe 200 }
    mapper.readTree(body)
  }

  // What is recorded: the resources, the versions with what they name, the executions.

  private def at(day: Int): Timestamp = Timestamp.valueOf(f"2026-11-$day%02d 10:00:00")

  /**
    * An operation of a workflow's content, with what it names: the version, external resource and
    * kept result version nodes it reads, and its reads of them.
    */
  private case class Operation(
      id: String,
      node: String,
      versions: Seq[String] = Nil,
      repositories: Seq[String] = Nil,
      kept: Seq[String] = Nil,
      reads: Seq[String] = Nil
  )

  private val place = """{"x":0,"y":0}"""

  private def content(operations: Operation*): String = linked()(operations: _*)

  /**
    * A workflow's content with these operations, a result of each, and for each pair, from the
    * first, a read of the first's result into the second.
    */
  private def linked(links: (String, String)*)(operations: Operation*): String = {
    val results = operations.map(operation =>
      s"""{"id":"${operation.id}:output-0","operation":"${operation.id}","port":"output-0",""" +
        s""""kept":false,"position":$place}"""
    )
    val reading = links.map {
      case (from, to) =>
        s"""{"id":"read-$from-$to","resource":"$from:output-0","operation":"$to",""" +
          """"port":"input-0"}"""
    }
    s"""{"versions":[${operations.flatMap(_.versions).distinct.mkString(",")}],
       |"externalResources":[${operations.flatMap(_.repositories).distinct.mkString(",")}],
       |"results":[${results.mkString(",")}],
       |"resultVersions":[${operations.flatMap(_.kept).distinct.mkString(",")}],
       |"operations":[${operations.map(_.node).mkString(",")}],
       |"reads":[${(operations.flatMap(_.reads) ++ reading).mkString(",")}],"notes":[],
       |"settings":{"dataTransferBatchSize":400}}""".stripMargin
  }

  /** The scan feeds the count, and the count the chart. */
  private val chain = Seq("scan" -> "count", "count" -> "chart")

  private def operator(
      id: String,
      kind: String,
      named: String = null,
      disabled: Boolean = false
  ): Operation =
    Operation(
      id,
      s"""{"id":"$id","operatorType":"$kind","operatorVersion":"1","settings":{},
         |"inputPorts":[{"portID":"input-0"}],"outputPorts":[{"portID":"output-0"}],
         |"disabled":$disabled,"position":$place""".stripMargin +
        Option(named).map(name => s""","name":"$name"""").getOrElse("") + "}"
    )

  /** A scan of a file in version `vno` of the dataset `dataset`. */
  private def scan(
      dataset: Int,
      vno: Int,
      named: String = null,
      id: String = "scan",
      disabled: Boolean = false
  ): Operation = {
    val version = s"version-$dataset-$vno"
    operator(id, "CSVFileScan", named, disabled).copy(
      versions = Seq(s"""{"id":"$version","rid":$dataset,"vno":$vno,"position":$place}"""),
      reads = Seq(
        s"""{"id":"read-$version-$id","resource":"$version","operation":"$id",""" +
          s""""port":"setting:fileName","file":"islands/biscoe.csv"}"""
      )
    )
  }

  /** A UDF made from a function of a repository. */
  private def counting(repository: Int): Operation = {
    val node = s"external-resource-$repository"
    operator("count", "PythonUDFV2").copy(
      repositories = Seq(
        s"""{"id":"$node","rid":$repository,"name":"brainglobe-utils","revision":"9f3b2c1",""" +
          s""""position":$place}"""
      ),
      reads = Seq(
        s"""{"id":"read-$node-count","resource":"$node","operation":"count","port":"code",""" +
          """"file":"analysis.py","symbol":"count_points"}"""
      )
    )
  }

  private def chart(named: String = null): Operation = operator("chart", "BarChart", named = named)

  /** A chart of version `vno` of the kept result `result`, which it reads into its data port. */
  private def chartOfKept(result: Int, vno: Int): Operation = {
    val version = s"result-version-$result-$vno"
    chart().copy(
      kept = Seq(s"""{"id":"$version","rid":$result,"vno":$vno,"position":$place}"""),
      reads = Seq(
        s"""{"id":"read-$version","resource":"$version","operation":"chart","port":"input-0"}"""
      )
    )
  }

  /** A result workflow `wid` keeps, with its first version, which `by` made. @return its rid and the version's id */
  private def keptResult(wid: Int, by: User): (Int, Int) = {
    val rid = ResourceFixtures.resource(ctx, ResourceKindEnum.RESULT, by.getUid, "Counts")
    ctx
      .insertInto(RESULT)
      .set(RESULT.RID, rid)
      .set(RESULT.WID, Int.box(wid))
      .set(RESULT.NODE, "count:output-0")
      .execute()
    val rvid = ctx
      .insertInto(RESULT_VERSION)
      .set(RESULT_VERSION.RID, rid)
      .set(RESULT_VERSION.VNO, Int.box(1))
      .set(RESULT_VERSION.CREATOR_UID, by.getUid)
      .set(RESULT_VERSION.CREATION_TIME, at(6))
      .set(RESULT_VERSION.RESULT_URI, s"vfs:///wid/$wid/count")
      .set(RESULT_VERSION.ROW_COUNT, Long.box(3))
      .set(RESULT_VERSION.COLUMNS, JSONB.jsonb("[]"))
      .returning(RESULT_VERSION.RVID)
      .fetchOne()
      .getRvid
    (rid.intValue, rvid.intValue)
  }

  /** A version of workflow `wid` with `content`, as a save records it: its rows with it. */
  private def save(wid: Int, content: String, day: Int): Int = {
    val vid = ResourceFixtures.workflowVersion(ctx, wid, content, creationTime = at(day)).getVid
    WorkflowLineage.record(ctx, vid, mapper.readTree(content))
    ctx
      .update(WORKFLOW)
      .set(WORKFLOW.CONTENT, content)
      .where(WORKFLOW.WID.eq(Int.box(wid)))
      .execute()
    vid.intValue
  }

  private def execution(
      vid: Int,
      by: User,
      day: Int,
      outcome: Option[Short] = Some(WorkflowExecutionStatus.Completed),
      unit: Option[Int] = None,
      name: String = "Count penguins"
  ): Int =
    ctx
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.VID, Int.box(vid))
      .set(WORKFLOW_EXECUTIONS.UID, by.getUid)
      .set(WORKFLOW_EXECUTIONS.CUID, unit.map(Int.box).orNull)
      .set(WORKFLOW_EXECUTIONS.STARTING_TIME, at(day))
      .set(WORKFLOW_EXECUTIONS.NAME, name)
      .set(WORKFLOW_EXECUTIONS.OUTCOME, outcome.map(Short.box).orNull)
      .set(
        WORKFLOW_EXECUTIONS.ENDED_AT,
        outcome.map(_ => Timestamp.valueOf(f"2026-11-$day%02d 10:05:00")).orNull
      )
      .returning(WORKFLOW_EXECUTIONS.EID)
      .fetchOne()
      .getEid
      .intValue

  private val completed = Some(WorkflowExecutionStatus.Completed)

  /**
    * What execution `eid` recorded of each of these operations: how each ended, or nothing while it
    * runs, and whether it reused them.
    */
  private def recorded(
      eid: Int,
      outcome: Option[Short],
      operatorIds: Seq[String],
      reused: Boolean = false
  ): Unit =
    operatorIds.foreach { operatorId =>
      ctx
        .insertInto(OPERATOR_EXECUTIONS)
        .set(OPERATOR_EXECUTIONS.WORKFLOW_EXECUTION_ID, Int.box(eid))
        .set(OPERATOR_EXECUTIONS.OPERATOR_ID, operatorId)
        .set(OPERATOR_EXECUTIONS.REUSED, Boolean.box(reused))
        .set(OPERATOR_EXECUTIONS.OUTCOME, outcome.map(Short.box).orNull)
        .execute()
    }

  /** A result execution `eid` keeps of output port `port` of an operator. */
  private def keep(
      eid: Int,
      operatorId: String,
      rows: Long,
      port: Int = 0,
      reusedFrom: Option[Int] = None,
      counted: Boolean = true
  ): Unit =
    ctx
      .insertInto(OPERATOR_PORT_EXECUTIONS)
      .set(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID, Int.box(eid))
      .set(
        OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID,
        s"(logicalOpId=$operatorId,layerName=main,portId=$port,isInternal=false,isInput=false)"
      )
      .set(
        OPERATOR_PORT_EXECUTIONS.RESULT_URI,
        s"vfs:///eid/${reusedFrom.getOrElse(eid)}/$operatorId"
      )
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT, if (counted) Long.box(rows) else null)
      .set(OPERATOR_PORT_EXECUTIONS.REUSED_FROM, reusedFrom.map(Int.box).orNull)
      .execute()

  private def repository(owner: User, name: String): Int = {
    val rid = ResourceFixtures.resource(ctx, ResourceKindEnum.EXTERNAL_RESOURCE, owner.getUid, name)
    ctx
      .insertInto(EXTERNAL_RESOURCE)
      .set(EXTERNAL_RESOURCE.RID, rid)
      .set(EXTERNAL_RESOURCE.PROVIDER, ExternalProviderEnum.GITHUB)
      .set(EXTERNAL_RESOURCE.URL, s"https://github.com/brainglobe/$name")
      .set(EXTERNAL_RESOURCE.REVISION, "9f3b2c1")
      .set(EXTERNAL_RESOURCE.FILES, JSONB.jsonb("[]"))
      .execute()
    rid.intValue
  }

  /**
    * Bob's penguins, two versions of them, a repository and a unit, and his workflow, whose scan
    * feeds a count that feeds a chart: its first version reads the first version of the penguins
    * and was executed once on the unit, all three operators completing and the chart's result
    * alone kept; its second and newest reads the second version, names its scan and its chart, and
    * was not executed. Its count was made from the repository's code in both.
    */
  private case class World(
      penguins: Int,
      v1: Int,
      v2: Int,
      tools: Int,
      unit: Int,
      wid: Int,
      first: Int,
      second: Int,
      run: Int
  )

  /** The content of the world's workflow's newest version. */
  private def newest(penguins: Int, tools: Int): String =
    linked(chain: _*)(
      scan(penguins, 2, named = "Read penguins"),
      counting(tools),
      chart("Counts by island")
    )

  private def world(): World = {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins").intValue
    val v1 = ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid, creationTime = at(1))
    val v2 = ResourceFixtures.datasetVersion(
      ctx,
      penguins,
      alice.getUid,
      name = "v2 - by island",
      creationTime = at(2)
    )
    val tools = repository(bob, "brainglobe-utils")
    val unit = ResourceFixtures
      .computingUnit(
        ctx,
        bob.getUid,
        "Big unit",
        unitType = WorkflowComputingUnitTypeEnum.kubernetes,
        resourceJson =
          """{"cpuLimit":"2","memoryLimit":"4Gi","gpuLimit":"1","shmSize":"1Gi","nodeAddresses":[]}"""
      )
      .intValue
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Penguin counts").intValue
    val first =
      save(wid, linked(chain: _*)(scan(penguins, 1), counting(tools), chart()), day = 3)
    val second = save(wid, newest(penguins, tools), day = 4)
    val run = execution(first, bob, day = 5, unit = Some(unit))
    recorded(run, completed, Seq("scan", "count", "chart"))
    keep(run, "chart", 3)
    World(penguins, v1.getDvid, v2.getDvid, tools, unit, wid, first, second, run)
  }

  // Reading the answer.

  private def items(node: JsonNode, field: String): Seq[JsonNode] =
    node.get(field).elements().asScala.toSeq

  private def text(node: JsonNode, field: String): Option[String] =
    Option(node.get(field)).map(_.asText())

  private def instant(node: JsonNode, field: String): Instant =
    OffsetDateTime.parse(node.get(field).asText()).toInstant

  /** Each resource: its rid, kind, name and whether the caller may read it. */
  private def resourcesIn(lineage: JsonNode): Seq[(Int, String, Option[String], Boolean)] =
    items(lineage, "resources").map(resource =>
      (
        resource.get("rid").asInt(),
        resource.get("kind").asText(),
        text(resource, "name"),
        resource.get("readable").asBoolean()
      )
    )

  private def resourceIn(lineage: JsonNode, rid: Int): JsonNode =
    items(lineage, "resources").find(_.get("rid").asInt() == rid).get

  /** A resource's versions: each one's number, id, name, who made it and its executions. */
  private def versionsIn(
      lineage: JsonNode,
      rid: Int
  ): Seq[(Int, Int, Option[String], Option[String], Option[Int])] =
    items(resourceIn(lineage, rid), "versions").map(version =>
      (
        version.get("vno").asInt(),
        version.get("id").asInt(),
        text(version, "name"),
        text(version, "createdBy"),
        Option(version.get("executions")).map(_.asInt())
      )
    )

  private case class Part(
      operatorId: String,
      operatorName: String,
      file: Option[String],
      symbol: Option[String],
      executed: Boolean
  )

  private case class Edge(
      from: (Int, Option[Int]),
      to: (Int, Int),
      relation: String,
      executed: Boolean,
      parts: Seq[Part]
  )

  private def edgesIn(lineage: JsonNode): Seq[Edge] =
    items(lineage, "edges").map { edge =>
      Edge(
        (edge.get("from").get("rid").asInt(), Option(edge.get("from").get("vno")).map(_.asInt())),
        (edge.get("to").get("rid").asInt(), edge.get("to").get("vno").asInt()),
        edge.get("relation").asText(),
        edge.get("executed").asBoolean(),
        items(edge, "parts").map(part =>
          Part(
            part.get("operatorId").asText(),
            part.get("operatorName").asText(),
            text(part, "file"),
            text(part, "symbol"),
            part.get("executed").asBoolean()
          )
        )
      )
    }

  /** The edges of the world's workflow: its newest version's, then its first's. */
  private def edgesOf(w: World): Seq[Edge] = {
    def reading(name: String, executed: Boolean) =
      Part("scan", name, Some("islands/biscoe.csv"), None, executed)
    def counting(executed: Boolean) =
      Part("count", "PythonUDFV2", Some("analysis.py"), Some("count_points"), executed)
    // The first was executed, and its scan went by its type then; the second names it.
    Seq(
      Edge(
        (w.penguins, Some(2)),
        (w.wid, 2),
        "reads",
        false,
        Seq(reading("Read penguins", executed = false))
      ),
      Edge((w.tools, None), (w.wid, 2), "madeFrom", false, Seq(counting(executed = false))),
      Edge(
        (w.penguins, Some(1)),
        (w.wid, 1),
        "reads",
        true,
        Seq(reading("CSVFileScan", executed = true))
      ),
      Edge((w.tools, None), (w.wid, 1), "madeFrom", true, Seq(counting(executed = true)))
    )
  }

  "The lineage of a workflow" should "have its executed versions and its newest, what each reads and was made from, its executions and their results" in {
    val w = world()
    // A newer version: the second, saved on the way and never executed, made nothing.
    val third = save(w.wid, newest(w.penguins, w.tools), day = 6)
    // A version of the penguins that no version of the workflow names is not on it.
    ResourceFixtures.datasetVersion(ctx, w.penguins, bob.getUid, creationTime = at(7))

    val lineage = this.lineage(bob, w.wid)

    lineage.get("rid").asInt() shouldBe w.wid
    resourcesIn(lineage) shouldBe Seq(
      (w.wid, "workflow", Some("Penguin counts"), true),
      (w.penguins, "dataset", Some("penguins"), true),
      (w.tools, "external-resource", Some("brainglobe-utils"), true)
    )
    versionsIn(lineage, w.wid) shouldBe Seq(
      (3, third, None, None, Some(0)),
      (1, w.first, None, None, Some(1))
    )
    instant(items(resourceIn(lineage, w.wid), "versions").last, "creationTime") shouldBe
      at(3).toInstant
    versionsIn(lineage, w.penguins) shouldBe Seq(
      (2, w.v2, Some("v2 - by island"), Some("alice"), None),
      (1, w.v1, Some("v1"), Some("bob"), None)
    )
    versionsIn(lineage, w.tools) shouldBe empty
    text(resourceIn(lineage, w.tools), "revision") shouldBe Some("9f3b2c1")
    text(resourceIn(lineage, w.penguins), "revision") shouldBe None

    val Seq(execution) = items(lineage, "executions")
    execution.get("eid").asInt() shouldBe w.run
    execution.get("workflow").asInt() shouldBe w.wid
    execution.get("vno").asInt() shouldBe 1
    execution.get("name").asText() shouldBe "Count penguins"
    execution.get("outcome").asText() shouldBe "completed"
    instant(execution, "startedAt") shouldBe at(5).toInstant
    instant(execution, "endedAt") shouldBe Timestamp.valueOf("2026-11-05 10:05:00").toInstant
    execution.get("startedBy").asText() shouldBe "bob"
    execution.get("askedByAgent").asBoolean() shouldBe false
    execution.has("approvedBy") shouldBe false
    execution.get("kept").asInt() shouldBe 1
    execution.get("reused").asInt() shouldBe 0
    val unit = execution.get("unit")
    (
      unit.get("cuid").asInt(),
      text(unit, "name"),
      text(unit, "cpu"),
      text(unit, "memory"),
      unit.get("gpu").asInt()
    ) shouldBe ((w.unit, Some("Big unit"), Some("2"), Some("4Gi"), 1))

    items(lineage, "results").map(result =>
      (
        result.get("eid").asInt(),
        result.get("operatorId").asText(),
        result.get("operatorName").asText(),
        result.get("port").asInt(),
        result.get("rows").asLong(),
        result.has("reusedFrom")
      )
    ) shouldBe Seq((w.run, "chart", "BarChart", 0, 3L, false))

    // The newest version names what the second named; the first executed its scan two operators
    // before the one whose result it kept. An operator goes by its name in the version executed.
    edgesIn(lineage) shouldBe edgesOf(w).map(edge =>
      if (edge.to == (w.wid, 2)) edge.copy(to = (w.wid, 3)) else edge
    )
  }

  "The lineage of a dataset" should "have the workflow versions that read it, their executions and what came of it, and its newest version" in {
    val w = world()
    val v3 = ResourceFixtures.datasetVersion(ctx, w.penguins, bob.getUid, creationTime = at(7))
    // Another workflow read the penguins in a version that was neither executed nor its newest.
    val other = ResourceFixtures.workflow(ctx, bob.getUid, "Old counts").intValue
    save(other, content(scan(w.penguins, 1)), day = 3)
    save(other, content(chart()), day = 4)

    val lineage = this.lineage(bob, w.penguins)

    // The repository the workflow was also made from is on the workflow's lineage, not on this.
    resourcesIn(lineage) shouldBe Seq(
      (w.penguins, "dataset", Some("penguins"), true),
      (w.wid, "workflow", Some("Penguin counts"), true)
    )
    versionsIn(lineage, w.penguins) shouldBe Seq(
      (3, v3.getDvid.intValue, Some("v3"), Some("bob"), None),
      (2, w.v2, Some("v2 - by island"), Some("alice"), None),
      (1, w.v1, Some("v1"), Some("bob"), None)
    )
    versionsIn(lineage, w.wid) shouldBe Seq(
      (2, w.second, None, None, Some(0)),
      (1, w.first, None, None, Some(1))
    )
    items(lineage, "executions").map(_.get("eid").asInt()) shouldBe Seq(w.run)
    items(lineage, "results").map(_.get("operatorId").asText()) shouldBe Seq("chart")
    edgesIn(lineage) shouldBe edgesOf(w).filter(_.from._1 == w.penguins)
  }

  it should "have, of what an execution kept, only the results that came of it" in {
    val w = world()
    val islands = ResourceFixtures.dataset(ctx, bob.getUid, "islands").intValue
    ResourceFixtures.datasetVersion(ctx, islands, bob.getUid, creationTime = at(1))
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Penguins per island").intValue
    val version = save(
      wid,
      linked("scan" -> "join", "areas" -> "join", "areas" -> "largest")(
        scan(w.penguins, 1),
        scan(islands, 1, id = "areas"),
        operator("join", "HashJoin"),
        operator("largest", "Limit")
      ),
      day = 6
    )
    // The join came of both, the largest island of the islands alone. What an operator the
    // workflow has no more came of is not known.
    val run = execution(version, bob, day = 7)
    recorded(run, completed, Seq("scan", "areas", "join"))
    recorded(run, completed, Seq("largest"), reused = true)
    keep(run, "gone", 5)
    keep(run, "join", 3)
    keep(run, "largest", 1, reusedFrom = Some(w.run))
    keep(run, "scan", 344)

    /** The sources of a resource's graph, and the results of the execution with their counts. */
    def seen(of: Int): (Set[Int], Seq[String], Int, Int) = {
      val lineage = this.lineage(bob, of)
      val execution = items(lineage, "executions").find(_.get("eid").asInt() == run).get
      (
        edgesIn(lineage).map(_.from._1).toSet,
        items(lineage, "results")
          .filter(_.get("eid").asInt() == run)
          .map(_.get("operatorId").asText()),
        execution.get("kept").asInt(),
        execution.get("reused").asInt()
      )
    }
    seen(w.penguins) shouldBe ((Set(w.penguins), Seq("join", "scan"), 2, 0))
    seen(islands) shouldBe ((Set(islands), Seq("join", "largest"), 2, 1))
    seen(wid) shouldBe
      ((Set(w.penguins, islands), Seq("gone", "join", "largest", "scan"), 4, 1))
  }

  it should "have only its newest version where no version of a workflow names it" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins").intValue
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    val newest = ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid).getDvid.intValue

    val lineage = this.lineage(bob, penguins)

    resourcesIn(lineage) shouldBe Seq((penguins, "dataset", Some("penguins"), true))
    versionsIn(lineage, penguins).map(version => (version._1, version._2)) shouldBe
      Seq((2, newest))
    Seq("executions", "results", "edges").foreach(items(lineage, _) shouldBe empty)
  }

  "The lineage of a repository" should "have the workflow versions made from it, their executions and what came of it, pinned at its revision" in {
    val w = world()
    // The scan feeds the operator made from the repository: its result did not come of it.
    keep(w.run, "scan", 344)

    val lineage = this.lineage(bob, w.tools)

    resourcesIn(lineage) shouldBe Seq(
      (w.tools, "external-resource", Some("brainglobe-utils"), true),
      (w.wid, "workflow", Some("Penguin counts"), true)
    )
    versionsIn(lineage, w.tools) shouldBe empty
    text(resourceIn(lineage, w.tools), "revision") shouldBe Some("9f3b2c1")
    versionsIn(lineage, w.wid).map(_._1) shouldBe Seq(2, 1)
    items(lineage, "executions").map(_.get("eid").asInt()) shouldBe Seq(w.run)
    items(lineage, "results").map(_.get("operatorId").asText()) shouldBe Seq("chart")
    edgesIn(lineage) shouldBe edgesOf(w).filter(_.from._1 == w.tools)
  }

  "A source the caller may not read" should "stand unnamed where a workflow they may read names it" in {
    val w = world()
    ResourceFixtures.share(ctx, w.wid, alice.getUid, PrivilegeEnum.READ)

    val lineage = this.lineage(alice, w.wid)

    resourcesIn(lineage) shouldBe Seq(
      (w.wid, "workflow", Some("Penguin counts"), true),
      (w.penguins, "dataset", None, false),
      (w.tools, "external-resource", None, false)
    )
    // Its versions without their names or who made them; a repository without its revision.
    versionsIn(lineage, w.penguins) shouldBe Seq(
      (2, w.v2, None, None, None),
      (1, w.v1, None, None, None)
    )
    resourceIn(lineage, w.tools).has("revision") shouldBe false
    edgesIn(lineage) shouldBe edgesOf(w)
    // The unit is its owner's alone while units are not shared.
    val Seq(execution) = items(lineage, "executions")
    execution.has("unit") shouldBe false
    execution.get("startedBy").asText() shouldBe "bob"

    // Whoever may not read the workflow has no lineage of it.
    lineageOf(carol, w.wid).getStatus shouldBe 404
    lineageOf(alice, w.penguins).getStatus shouldBe 404
  }

  "A workflow the caller may not read" should "be left out of a source's lineage, with its executions" in {
    val w = world()
    ResourceFixtures.share(ctx, w.penguins, alice.getUid, PrivilegeEnum.READ)

    val withheld = this.lineage(alice, w.penguins)

    resourcesIn(withheld) shouldBe Seq((w.penguins, "dataset", Some("penguins"), true))
    versionsIn(withheld, w.penguins).map(_._1) shouldBe Seq(2)
    Seq("executions", "results", "edges").foreach(items(withheld, _) shouldBe empty)

    // Her own workflow that reads them is there.
    val hers = ResourceFixtures.workflow(ctx, alice.getUid, "Her counts").intValue
    val version = save(hers, content(scan(w.penguins, 1, named = "Penguins")), day = 8)
    val seen = this.lineage(alice, w.penguins)
    resourcesIn(seen).map(_._1) shouldBe Seq(w.penguins, hers)
    versionsIn(seen, hers).map(_._2) shouldBe Seq(version)
    edgesIn(seen) shouldBe Seq(
      Edge(
        (w.penguins, Some(1)),
        (hers, 1),
        "reads",
        false,
        Seq(Part("scan", "Penguins", Some("islands/biscoe.csv"), None, false))
      )
    )
  }

  "A workflow version" should "have its newest three executions, and count them all" in {
    val w = world()
    val failed = execution(w.first, alice, day = 6, Some(WorkflowExecutionStatus.Failed))
    val killed = execution(w.first, bob, day = 7, Some(WorkflowExecutionStatus.Killed))
    val running = execution(w.first, bob, day = 8, outcome = None, name = "Recount")
    execution(w.first, bob, day = 2)
    // The failed one's scan completed and its count failed; the one stopped stopped all three
    // before they ended; the newest has ended none yet.
    recorded(failed, completed, Seq("scan"))
    recorded(failed, Some(WorkflowExecutionStatus.Failed), Seq("count"))
    recorded(failed, Some(WorkflowExecutionStatus.Killed), Seq("chart"))
    recorded(killed, Some(WorkflowExecutionStatus.Killed), Seq("scan", "count", "chart"))
    recorded(running, None, Seq("scan", "count", "chart"))
    // The newest reused a result of the first's, of an operator the workflow has no more, and
    // keeps the chart's while it runs.
    keep(running, "gone", 12, reusedFrom = Some(w.run))
    keep(running, "chart", 3, counted = false)

    val lineage = this.lineage(bob, w.wid)

    items(lineage, "executions").map(execution =>
      (
        execution.get("eid").asInt(),
        execution.get("outcome").asText(),
        execution.has("endedAt"),
        execution.get("kept").asInt(),
        execution.get("reused").asInt()
      )
    ) shouldBe Seq(
      (running, "running", false, 1, 1),
      (killed, "killed", true, 0, 0),
      (failed, "failed", true, 0, 0)
    )
    items(lineage, "executions").head.get("name").asText() shouldBe "Recount"
    versionsIn(lineage, w.wid).map(version => (version._1, version._5)) shouldBe
      Seq((2, Some(0)), (1, Some(5)))
    // Only the results of the executions on it, and of each the ones it kept; an operator the
    // workflow has no more goes by its id.
    items(lineage, "results").map(result =>
      (
        result.get("eid").asInt(),
        result.get("operatorId").asText(),
        result.get("operatorName").asText(),
        Option(result.get("reusedFrom")).map(_.asInt())
      )
    ) shouldBe Seq((running, "gone", "gone", Some(w.run)))
    // The failed one executed the scan, which read the penguins, and the count, made from the
    // repository, though it kept nothing of either.
    edgesIn(lineage).filter(_.to == (w.wid, 1)).map(edge => (edge.relation, edge.executed)) shouldBe
      Seq(("reads", true), ("madeFrom", true))
  }

  "An operator" should "be executed when an execution of its version recorded that it completed" in {
    val w = world()
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Island counts").intValue
    val version = save(
      wid,
      linked("scan" -> "filter", "filter" -> "chart", "off" -> "filter")(
        scan(w.penguins, 1),
        operator("filter", "Filter"),
        chart(),
        scan(w.penguins, 2, id = "unlinked"),
        scan(w.penguins, 2, id = "off", disabled = true)
      ),
      day = 6
    )
    // Executed up to the chart: of the scans, only the one that feeds it was in the execution.
    val run = execution(version, bob, day = 7)
    recorded(run, completed, Seq("scan", "filter", "chart"))
    keep(run, "chart", 3)

    def reading(id: String, executed: Boolean) =
      Part(id, "CSVFileScan", Some("islands/biscoe.csv"), None, executed)
    edgesIn(lineage(bob, wid)) shouldBe Seq(
      Edge((w.penguins, Some(1)), (wid, 1), "reads", true, Seq(reading("scan", executed = true))),
      Edge(
        (w.penguins, Some(2)),
        (wid, 1),
        "reads",
        false,
        Seq(reading("unlinked", executed = false), reading("off", executed = false))
      )
    )
  }

  "An execution the agent asked for" should "say so, with who it was for and who approved it" in {
    val w = world()
    val chat = ResourceFixtures.conversation(ctx, bob.getUid, "Penguin chat")
    ctx
      .insertInto(CONVERSATION)
      .set(CONVERSATION.CID, chat)
      .set(CONVERSATION.MODEL_TYPE, "claude")
      .execute()
    ctx
      .insertInto(MESSAGE)
      .set(MESSAGE.CID, chat)
      .set(MESSAGE.SEQ, Int.box(1))
      .set(MESSAGE.ROLE, "user")
      .set(MESSAGE.CONTENT, JSON.valueOf("\"Count the penguins\""))
      .set(MESSAGE.SENDER_UID, bob.getUid)
      .execute()
    ctx
      .update(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.CID, chat)
      .set(WORKFLOW_EXECUTIONS.MESSAGE_SEQ, Int.box(1))
      .set(WORKFLOW_EXECUTIONS.APPROVER_UID, alice.getUid)
      .where(WORKFLOW_EXECUTIONS.EID.eq(Int.box(w.run)))
      .execute()

    val Seq(execution) = items(this.lineage(bob, w.wid), "executions")

    execution.get("startedBy").asText() shouldBe "bob"
    execution.get("askedByAgent").asBoolean() shouldBe true
    execution.get("approvedBy").asText() shouldBe "alice"
  }

  "A version of a kept result a workflow reads" should "be among its sources, named for whoever may read it" in {
    val w = world()
    val (counts, rvid) = keptResult(w.wid, bob)
    val charts = ResourceFixtures.workflow(ctx, bob.getUid, "Penguin charts").intValue
    save(charts, content(chartOfKept(counts, 1)), day = 7)
    ResourceFixtures.share(ctx, charts, alice.getUid, PrivilegeEnum.READ)

    val lineage = this.lineage(bob, charts)

    resourcesIn(lineage) shouldBe Seq(
      (charts, "workflow", Some("Penguin charts"), true),
      (counts, "result", Some("Counts"), true)
    )
    versionsIn(lineage, counts) shouldBe Seq((1, rvid, None, Some("bob"), None))
    edgesIn(lineage) shouldBe Seq(
      Edge(
        (counts, Some(1)),
        (charts, 1),
        "reads",
        false,
        Seq(Part("chart", "BarChart", None, None, false))
      )
    )

    // Alice may read the charts, not the workflow that keeps the counts, nor the counts.
    resourcesIn(this.lineage(alice, charts)) shouldBe Seq(
      (charts, "workflow", Some("Penguin charts"), true),
      (counts, "result", None, false)
    )
  }

  "An execution" should "keep among its results the version of a kept result it made, once a later execution's port took its place" in {
    val w = world()
    // The first execution made the counts' first version; a later one keeps the count's port now,
    // and made the second.
    val (counts, _) = keptResult(w.wid, bob)
    ctx
      .update(RESULT_VERSION)
      .set(RESULT_VERSION.EID, Int.box(w.run))
      .where(RESULT_VERSION.RID.eq(Int.box(counts)))
      .execute()
    val later = execution(w.first, bob, day = 6)
    recorded(later, completed, Seq("scan", "count", "chart"))
    keep(later, "count", 4)
    ctx
      .insertInto(RESULT_VERSION)
      .set(RESULT_VERSION.RID, Int.box(counts))
      .set(RESULT_VERSION.VNO, Int.box(2))
      .set(RESULT_VERSION.EID, Int.box(later))
      .set(RESULT_VERSION.CREATOR_UID, bob.getUid)
      .set(RESULT_VERSION.CREATION_TIME, at(6))
      .set(RESULT_VERSION.RESULT_URI, s"vfs:///eid/$later/count")
      .set(RESULT_VERSION.ROW_COUNT, Long.box(4))
      .set(RESULT_VERSION.COLUMNS, JSONB.jsonb("[]"))
      .execute()

    val lineage = this.lineage(bob, w.wid)

    items(lineage, "executions").map(execution =>
      (execution.get("eid").asInt(), execution.get("kept").asInt())
    ) shouldBe Seq((later, 1), (w.run, 2))
    // The first keeps the chart's port, and the count's first version with its rows; the later
    // one's version is of the port it keeps.
    items(lineage, "results").map(result =>
      (result.get("eid").asInt(), result.get("operatorId").asText(), result.get("rows").asLong())
    ) shouldBe Seq((later, "count", 4L), (w.run, "chart", 3L), (w.run, "count", 3L))
  }

  "Another kind of resource" should "have a lineage of itself alone" in {
    val chat = ResourceFixtures.conversation(ctx, bob.getUid, "Penguin chat").intValue

    val lineage = this.lineage(bob, chat)

    resourcesIn(lineage) shouldBe Seq((chat, "conversation", Some("Penguin chat"), true))
    items(resourceIn(lineage, chat), "versions") shouldBe empty
    Seq("executions", "results", "edges").foreach(items(lineage, _) shouldBe empty)
    lineageOf(bob, chat + 1000).getStatus shouldBe 404
  }
}
