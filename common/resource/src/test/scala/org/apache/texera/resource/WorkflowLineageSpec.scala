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

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  RESOURCE_ACCESS,
  RESULT,
  RESULT_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{
  LineageRelationEnum,
  ResourceKindEnum,
  UserRoleEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.WorkflowLineage._
import org.jooq.JSONB
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/** What a workflow version names, by the reads of its content, and the rows its save writes. */
class WorkflowLineageSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@lineage.test")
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
  }

  override protected def beforeEach(): Unit = {
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = shutdownDB()

  private val json = new ObjectMapper()

  /** A workflow's content with these nodes and reads, as the app saves it. */
  private def content(
      operations: Seq[String],
      reads: Seq[String],
      versions: Seq[String] = Nil,
      repositories: Seq[String] = Nil,
      results: Seq[String] = Nil,
      kept: Seq[String] = Nil
  ): JsonNode =
    json.readTree(s"""{"versions":[${versions.mkString(",")}],
       |"externalResources":[${repositories.mkString(",")}],
       |"results":[${results.mkString(",")}],"resultVersions":[${kept.mkString(",")}],
       |"operations":[${operations.mkString(",")}],
       |"reads":[${reads.mkString(",")}],"notes":[],
       |"settings":{"dataTransferBatchSize":400}}""".stripMargin)

  private val place = """{"x":0,"y":0}"""

  private def operation(id: String, disabled: Boolean = false): String =
    s"""{"id":"$id","operatorType":"PythonUDFV2","operatorVersion":"1","settings":{},
       |"inputPorts":[{"portID":"input-0"}],"outputPorts":[{"portID":"output-0"}],
       |"disabled":$disabled,"position":$place}""".stripMargin

  private def version(id: String, rid: Int, vno: Int): String =
    s"""{"id":"$id","rid":$rid,"vno":$vno,"position":$place}"""

  private def repository(id: String, rid: Int): String =
    s"""{"id":"$id","rid":$rid,"name":"brainglobe-utils","revision":"9f3b2c1",
       |"position":$place}""".stripMargin

  private def result(maker: String): String =
    s"""{"id":"$maker:output-0","operation":"$maker","port":"output-0","kept":false,
       |"position":$place}""".stripMargin

  private var reads = 0

  /** A read of `resource` into port `port` of `reader`, with a file and a function if given. */
  private def read(
      resource: String,
      reader: String,
      port: String,
      file: String = null,
      symbol: String = null
  ): String = {
    reads += 1
    s"""{"id":"read-$reads","resource":"$resource","operation":"$reader","port":"$port"""" +
      Option(file).map(path => s""","file":"$path"""").getOrElse("") +
      Option(symbol).map(name => s""","symbol":"$name"""").getOrElse("") + "}"
  }

  "What an operation names" should "be the version each read of a version reads, by its ids, with the file the read names" in {
    named(
      content(
        Seq(operation("scan"), operation("lister"), operation("udf")),
        Seq(
          read("penguins-v1", "scan", "setting:fileName", "islands/biscoe.csv"),
          read("penguins-v2", "lister", "setting:datasetVersionPath"),
          read("resnet-v1", "udf", "parameter:weights"),
          read("penguins-v1", "udf", "parameter:penguins")
        ),
        versions = Seq(version("penguins-v1", 7, 1), version("penguins-v2", 7, 2)) :+
          version("resnet-v1", 8, 1)
      )
    ) shouldBe Seq(
      Naming("scan", Reads(7, 1, Some("islands/biscoe.csv"))),
      Naming("lister", Reads(7, 2, None)),
      Naming("udf", Reads(8, 1, None)),
      Naming("udf", Reads(7, 1, None))
    )
  }

  it should "be the repository each read of an external resource reads, with its file and function, each once" in {
    named(
      content(
        Seq(operation("count")),
        Seq(
          read("tools", "count", "code", "analysis.py", "count_points"),
          read("tools", "count", "code", "analysis.py", "count_points"),
          read("tools", "count", "code", "io.py"),
          read("tools", "count", "code")
        ),
        repositories = Seq(repository("tools", 21))
      )
    ) shouldBe Seq(
      Naming("count", MadeFrom(21, Some("analysis.py"), Some("count_points"))),
      Naming("count", MadeFrom(21, Some("io.py"), None)),
      Naming("count", MadeFrom(21, None, None))
    )
  }

  it should "be the version of a kept result each read of one reads, by its ids" in {
    named(
      content(
        Seq(operation("chart")),
        Seq(read("counts-v2", "chart", "input-0")),
        kept = Seq(version("counts-v2", 9, 2))
      )
    ) shouldBe Seq(Naming("chart", Reads(9, 2, None)))
  }

  it should "be nothing for a read of a result, a read into no operation, or a read of no node" in {
    named(
      content(
        Seq(operation("scan"), operation("udf")),
        Seq(
          read("scan:output-0", "udf", "input-0"),
          read("penguins-v1", "gone", "setting:fileName", "a.csv"),
          read("nothing", "udf", "parameter:p")
        ),
        versions = Seq(version("penguins-v1", 7, 1)),
        results = Seq(result("scan"))
      )
    ) shouldBe empty
  }

  it should "be what a disabled operation reads too" in {
    named(
      content(
        Seq(operation("off", disabled = true)),
        Seq(read("penguins-v1", "off", "setting:fileName", "a.csv")),
        versions = Seq(version("penguins-v1", 7, 1))
      )
    ) shouldBe Seq(Naming("off", Reads(7, 1, Some("a.csv"))))
  }

  "Content that is not a workflow's" should "name nothing" in {
    Seq("""{"value":"initial"}""", """{"reads":{}}""", "[]", "null")
      .foreach(text => withClue(s"$text: ") { named(json.readTree(text)) shouldBe empty })
  }

  // What a save records.

  private def workflowVersion(): Integer = {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Penguin counts")
    ResourceFixtures.workflowVersion(ctx, wid).getVid
  }

  /** A result a workflow of `owner`'s keeps, with its first version. @return its rid */
  private def keptResult(owner: User): Int = {
    val rid = ResourceFixtures.resource(ctx, ResourceKindEnum.RESULT, owner.getUid, "Counts")
    val wid = ResourceFixtures.workflow(ctx, owner.getUid, "Penguin counts")
    ctx
      .insertInto(RESULT)
      .set(RESULT.RID, rid)
      .set(RESULT.WID, wid)
      .set(RESULT.NODE, "count:output-0")
      .execute()
    ctx
      .insertInto(RESULT_VERSION)
      .set(RESULT_VERSION.RID, rid)
      .set(RESULT_VERSION.VNO, Int.box(1))
      .set(RESULT_VERSION.CREATOR_UID, owner.getUid)
      .set(RESULT_VERSION.RESULT_URI, "vfs:///eid/1/count")
      .set(RESULT_VERSION.ROW_COUNT, Long.box(3))
      .set(RESULT_VERSION.COLUMNS, JSONB.jsonb("[]"))
      .execute()
    rid.intValue
  }

  private def externalResource(owner: User, name: String): Int =
    ResourceFixtures
      .resource(ctx, ResourceKindEnum.EXTERNAL_RESOURCE, owner.getUid, name)
      .intValue

  "Recording a version" should "write a row for each source an operation names that is there" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid, name = "v2 - by island")
    val hers = ResourceFixtures.dataset(ctx, alice.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, hers, alice.getUid)
    val resnet = ResourceFixtures.model(ctx, bob.getUid, "resnet")
    ResourceFixtures.modelVersion(ctx, resnet, bob.getUid)
    val tools = externalResource(bob, "brainglobe-utils")
    val vid = workflowVersion()

    val written = record(
      ctx,
      vid,
      content(
        Seq(operation("scan"), operation("lister"), operation("udf"), operation("again")),
        Seq(
          read("penguins-v1", "scan", "setting:fileName", "islands/biscoe.csv"),
          read("hers-v1", "lister", "setting:datasetVersionPath"),
          read("resnet-v1", "udf", "parameter:w"),
          read("penguins-v2", "udf", "parameter:p"),
          read("tools", "udf", "code", "analysis.py", "count_points"),
          read("tools", "udf", "code", "io.py", "read_points"),
          read("penguins-v1", "again", "setting:fileName", "islands/dream.csv")
        ),
        versions = Seq(
          version("penguins-v1", penguins, 1),
          version("penguins-v2", penguins, 2),
          version("hers-v1", hers, 1),
          version("resnet-v1", resnet, 1)
        ),
        repositories = Seq(repository("tools", tools))
      )
    )

    written shouldBe 7
    rowsOf(ctx, Seq(vid)) should contain theSameElementsAs Seq(
      Row(
        vid,
        "scan",
        LineageRelationEnum.READS,
        penguins,
        Some(1),
        Some("islands/biscoe.csv"),
        None
      ),
      Row(vid, "lister", LineageRelationEnum.READS, hers, Some(1), None, None),
      Row(vid, "udf", LineageRelationEnum.READS, resnet, Some(1), None, None),
      Row(vid, "udf", LineageRelationEnum.READS, penguins, Some(2), None, None),
      Row(
        vid,
        "udf",
        LineageRelationEnum.MADE_FROM,
        tools,
        None,
        Some("analysis.py"),
        Some("count_points")
      ),
      Row(
        vid,
        "udf",
        LineageRelationEnum.MADE_FROM,
        tools,
        None,
        Some("io.py"),
        Some("read_points")
      ),
      Row(
        vid,
        "again",
        LineageRelationEnum.READS,
        penguins,
        Some(1),
        Some("islands/dream.csv"),
        None
      )
    )
    // Another version's rows are its own.
    rowsOf(ctx, Seq(workflowVersion())) shouldBe empty
  }

  it should "write a row for a read of a version of a kept result that is there" in {
    val counts = keptResult(bob)
    val vid = workflowVersion()

    record(
      ctx,
      vid,
      content(
        Seq(operation("chart"), operation("again")),
        Seq(read("counts-v1", "chart", "input-0"), read("counts-v2", "again", "input-0")),
        kept = Seq(version("counts-v1", counts, 1), version("counts-v2", counts, 2))
      )
    ) shouldBe 1
    rowsOf(ctx, Seq(vid)) shouldBe Seq(
      Row(vid, "chart", LineageRelationEnum.READS, counts, Some(1), None, None)
    )
  }

  it should "write no row for a version that is not there, or a resource that is no repository" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    val resnet = ResourceFixtures.model(ctx, bob.getUid, "resnet")
    ResourceFixtures.modelVersion(ctx, resnet, bob.getUid)
    val tools = externalResource(bob, "brainglobe-utils")
    val gone = penguins + resnet + tools + 1000
    val vid = workflowVersion()

    record(
      ctx,
      vid,
      content(
        Seq("no version", "no dataset", "a repository", "not a repository", "gone", "x" * 201)
          .map(operation(_)),
        Seq(
          read("penguins-v9", "no version", "setting:fileName", "a.csv"),
          read("gone-v1", "no dataset", "setting:fileName", "a.csv"),
          read("tools-v1", "a repository", "setting:fileName", "a.csv"),
          read("penguins-code", "not a repository", "code", "a.py"),
          read("gone-code", "gone", "code", "a.py"),
          read("penguins-v1", "x" * 201, "setting:fileName", "a.csv")
        ),
        versions = Seq(
          version("penguins-v9", penguins, 9),
          version("gone-v1", gone, 1),
          version("tools-v1", tools, 1),
          version("penguins-v1", penguins, 1)
        ),
        repositories = Seq(repository("penguins-code", penguins), repository("gone-code", gone))
      )
    ) shouldBe 0
    rowsOf(ctx, Seq(vid)) shouldBe empty
  }

  it should "keep a row for each function an operation was made from, and write none twice" in {
    val tools = externalResource(bob, "brainglobe-utils")
    val vid = workflowVersion()
    val twoFunctions = content(
      Seq(operation("count")),
      Seq(
        read("tools", "count", "code", "analysis.py", "count_points"),
        read("tools", "count", "code", "analysis.py", "combine_hemispheres"),
        // The same function read twice, as of two nodes of one repository, is the same row.
        read("tools-again", "count", "code", "analysis.py", "count_points"),
        read("tools", "count", "code", "analysis.py")
      ),
      repositories = Seq(repository("tools", tools), repository("tools-again", tools))
    )

    record(ctx, vid, twoFunctions) shouldBe 3
    rowsOf(ctx, Seq(vid)).map(row => (row.file, row.symbol)) shouldBe Seq(
      (Some("analysis.py"), Some("combine_hemispheres")),
      (Some("analysis.py"), Some("count_points")),
      (Some("analysis.py"), None)
    )
    // Written again, it writes nothing.
    record(ctx, vid, twoFunctions) shouldBe 0
    rowsOf(ctx, Seq(vid)) should have size 3
  }

  it should "write rows that go with the version and with the source" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    val tools = externalResource(bob, "brainglobe-utils")
    val vid = workflowVersion()
    val both = content(
      Seq(operation("scan"), operation("count")),
      Seq(
        read("penguins-v1", "scan", "setting:fileName", "a.csv"),
        read("tools", "count", "code", "analysis.py")
      ),
      versions = Seq(version("penguins-v1", penguins, 1)),
      repositories = Seq(repository("tools", tools))
    )
    record(ctx, vid, both) shouldBe 2

    Resources.delete(ctx, tools)
    rowsOf(ctx, Seq(vid)).map(_.operatorId) shouldBe Seq("scan")
    ctx.deleteFrom(RESOURCE).where(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)).execute()
    rowsOf(ctx, Seq(vid)) shouldBe empty
  }
}
