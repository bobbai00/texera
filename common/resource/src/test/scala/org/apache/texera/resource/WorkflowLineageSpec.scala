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

import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.{
  LineageRelationEnum,
  ResourceKindEnum,
  UserRoleEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.WorkflowLineage._
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/**
  * What a workflow version names, by the rule the canvas draws its chips by, and the rows its
  * save writes of it.
  */
class WorkflowLineageSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private val Dataset = ResourceKindEnum.DATASET
  private val Model = ResourceKindEnum.MODEL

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

  /** A workflow's content with these operators, as the canvas saves it. */
  private def content(operators: String*): String =
    s"""{"operators":[${operators.mkString(",")}],"operatorPositions":{},"links":[],
       |"commentBoxes":[],"settings":{"dataTransferBatchSize":400}}""".stripMargin

  private def operator(id: String, properties: String = "{}", besides: String = ""): String =
    s"""{"operatorID":"$id","operatorType":"PythonUDFV2","operatorVersion":"1",
       |"operatorProperties":$properties,"inputPorts":[],"outputPorts":[],
       |"showAdvanced":false$besides}""".stripMargin

  private def scan(id: String, file: String): String =
    operator(id, s"""{"fileName":"$file","fileEncoding":"UTF_8","limit":null}""")

  private def lister(id: String, version: String): String =
    operator(id, s"""{"datasetVersionPath":"$version"}""")

  private def udf(id: String, parameters: String*): String =
    operator(id, s"""{"code":"pass","uiParameters":[${parameters.mkString(",")}]}""")

  private def parameter(name: String, value: String, inputType: String = null): String =
    s"""{"attribute":{"attributeName":"$name","attributeType":"string"},"value":"$value"""" +
      Option(inputType).map(kind => s""","inputType":"$kind"""").getOrElse("") + "}"

  private def madeFrom(id: String, entries: String*): String =
    operator(id, besides = s""","derivedFrom":[${entries.mkString(",")}]""")

  private def place(rid: Int, path: String, symbol: String = null): String =
    s"""{"rid":$rid,"name":"brainglobe-utils","revision":"9f3b2c1","path":"$path"""" +
      Option(symbol).map(name => s""","symbol":"$name"""").getOrElse("") + "}"

  private def reads(of: String): Seq[(String, ResourcePath)] =
    named(of).collect { case Naming(id, Reads(path)) => id -> path }

  private def made(of: String): Seq[(String, MadeFrom)] =
    named(of).collect { case Naming(id, from: MadeFrom) => id -> from }

  "A path" should "name a version of a dataset or of a model, and the file in it, as the server reads it" in {
    parsePath("/dataset/bob@x.org/penguins/v1/islands/biscoe.csv") shouldBe
      Some(ResourcePath(Dataset, "bob@x.org", "penguins", "v1", Some("islands/biscoe.csv")))
    parsePath("/model/bob@x.org/resnet/v2 - tuned/weights/m.pt") shouldBe
      Some(ResourcePath(Model, "bob@x.org", "resnet", "v2 - tuned", Some("weights/m.pt")))
    parsePath("/dataset/bob@x.org/penguins/v1") shouldBe
      Some(ResourcePath(Dataset, "bob@x.org", "penguins", "v1"))
    // Without the prefix it is a dataset's, with the leading slash or without.
    parsePath("/bob@x.org/penguins/v1/a.csv") shouldBe
      Some(ResourcePath(Dataset, "bob@x.org", "penguins", "v1", Some("a.csv")))
    parsePath("bob@x.org/penguins/v1") shouldBe
      Some(ResourcePath(Dataset, "bob@x.org", "penguins", "v1"))
    // Repeated and trailing slashes make no segment, and white space around it is no part of it.
    parsePath(" \t//dataset//bob@x.org/penguins///v1/islands//biscoe.csv/ \n") shouldBe
      Some(ResourcePath(Dataset, "bob@x.org", "penguins", "v1", Some("islands/biscoe.csv")))
    // The first administrator's email has no @.
    parsePath("/dataset/texera/penguins/v1/a.csv").map(_.owner) shouldBe Some("texera")
  }

  it should "name nothing short of a version, nor a file found already" in {
    parsePath("/dataset/bob@x.org/penguins") shouldBe None
    parsePath("/model/bob@x.org/resnet") shouldBe None
    parsePath("bob@x.org/penguins") shouldBe None
    parsePath("") shouldBe None
    parsePath("https://example.org/bob/penguins/v1/a.csv") shouldBe None
    parsePath("dataset:///dataset-15/9f3b2c1/a.csv") shouldBe None
    parsePath("S3://bucket/bob/penguins/v1") shouldBe None
    // A drive letter is no scheme, and a prefix is written exactly so.
    parsePath("C:/bob/penguins/v1") shouldBe
      Some(ResourcePath(Dataset, "C:", "bob", "penguins", Some("v1")))
    parsePath("/Dataset/bob@x.org/penguins/v1") shouldBe
      Some(ResourcePath(Dataset, "Dataset", "bob@x.org", "penguins", Some("v1")))
  }

  "An operator's settings" should "name the version of the file a scan reads, and nothing for a path that stops at the version" in {
    reads(
      content(
        scan("scan", "/dataset/bob@x.org/penguins/v1/islands/biscoe.csv"),
        scan("short", "/dataset/bob@x.org/penguins/v1"),
        scan("weights", "/model/bob@x.org/resnet/v2/weights.pt"),
        scan("found", "https://example.org/penguins.csv"),
        operator("unset", """{"fileName":null}""")
      )
    ) shouldBe Seq(
      "scan" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1", Some("islands/biscoe.csv")),
      "weights" -> ResourcePath(Model, "bob@x.org", "resnet", "v2", Some("weights.pt"))
    )
  }

  it should "name the dataset version the file lister lists, as a whole, and no model's" in {
    reads(
      content(
        lister("whole", "/dataset/bob@x.org/penguins/v2 - by island"),
        lister("file", "/dataset/bob@x.org/penguins/v1/islands/biscoe.csv"),
        lister("model", "/model/bob@x.org/resnet/v2")
      )
    ) shouldBe Seq(
      "whole" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v2 - by island"),
      "file" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1")
    )
  }

  it should "name the version a UDF's parameter takes by its input type, and nothing of a path to a file" in {
    reads(
      content(
        udf(
          "udf",
          parameter("penguins", "/dataset/bob@x.org/penguins/v1", "dataset"),
          parameter("weights", "/model/bob@x.org/resnet/v2", "model"),
          parameter("plain", "/dataset/bob@x.org/plain/v1"),
          parameter("file", "/dataset/bob@x.org/files/v1/a.csv", "dataset"),
          parameter("", "/dataset/bob@x.org/unnamed/v1", "dataset"),
          parameter("written", "/dataset/bob@x.org/written/v1", "Dataset"),
          """{"attribute":{"attributeName":"number"},"value":5,"inputType":"dataset"}""",
          """{"value":"/dataset/bob@x.org/nameless/v1","inputType":"dataset"}""",
          "null",
          "\"text\""
        ),
        operator("broken", """{"uiParameters":{"value":"/dataset/bob@x.org/penguins/v1"}}""")
      )
    ) shouldBe Seq(
      "udf" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1"),
      "udf" -> ResourcePath(Model, "bob@x.org", "resnet", "v2")
    )
  }

  it should "name nothing in a setting of another property, whatever its value looks like" in {
    reads(
      content(
        operator(
          "filter",
          """{"path":"/dataset/bob@x.org/penguins/v1/a.csv",
            |"options":{"fileName":"/dataset/bob@x.org/penguins/v1/a.csv"},
            |"fileNames":["/dataset/bob@x.org/penguins/v1/a.csv"],
            |"code":"open('/dataset/bob@x.org/penguins/v1/a.csv')"}""".stripMargin
        ),
        operator("listed", """{"fileName":["/dataset/bob@x.org/penguins/v1/a.csv"]}""")
      )
    ) shouldBe empty
  }

  it should "name each version once for an operator, with the file the first setting to name it names" in {
    val version = "/dataset/bob@x.org/penguins/v1"
    val whole = parameter("p", version, "dataset")
    reads(
      content(
        operator("file first", s"""{"fileName":"$version/a.csv","uiParameters":[$whole]}"""),
        operator("version first", s"""{"uiParameters":[$whole],"fileName":"$version/a.csv"}"""),
        udf("twice", parameter("a", version, "dataset"), parameter("b", s"$version/", "dataset"))
      )
    ) shouldBe Seq(
      "file first" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1", Some("a.csv")),
      "version first" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1"),
      "twice" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1")
    )
  }

  "What an operator was made from" should "be each whole entry of its derivedFrom, once, in its order" in {
    made(
      content(
        madeFrom(
          "count",
          place(21, "brainglobe_utils/brainmapper/analysis.py", "count_points_per_brain_region"),
          place(21, "brainglobe_utils/brainmapper/analysis.py", "count_points_per_brain_region"),
          place(21, "analysis.py", "  "),
          """{"rid":21.0,"name":"brainglobe-utils","revision":"9f3b2c1","path":"io.py"}""",
          """{"rid":"21","name":"brainglobe-utils","revision":"9f3b2c1","path":"a.py"}""",
          """{"rid":2.5,"name":"brainglobe-utils","revision":"9f3b2c1","path":"a.py"}""",
          """{"rid":21,"name":" ","revision":"9f3b2c1","path":"a.py"}""",
          """{"rid":21,"name":"brainglobe-utils","path":"a.py"}""",
          """{"rid":21,"name":"brainglobe-utils","revision":"9f3b2c1"}""",
          "null",
          "[]"
        ),
        operator("said otherwise", besides = s""","derivedFrom":${place(21, "a.py")}""")
      )
    ) shouldBe Seq(
      "count" -> MadeFrom(
        21,
        "9f3b2c1",
        "brainglobe_utils/brainmapper/analysis.py",
        Some("count_points_per_brain_region")
      ),
      "count" -> MadeFrom(21, "9f3b2c1", "analysis.py", None),
      "count" -> MadeFrom(21, "9f3b2c1", "io.py", None)
    )
  }

  "An operator" should "name what it names whether or not it is disabled, and nothing without an id" in {
    val disabled = operator(
      "disabled",
      """{"fileName":"/dataset/bob@x.org/penguins/v1/a.csv"}""",
      besides = ""","isDisabled":true"""
    )
    val nameless = """{"operatorType":"CSVFileScan","operatorProperties":
                     |{"fileName":"/dataset/bob@x.org/penguins/v1/a.csv"}}""".stripMargin
    reads(content(disabled, nameless)) shouldBe
      Seq("disabled" -> ResourcePath(Dataset, "bob@x.org", "penguins", "v1", Some("a.csv")))
  }

  "Content that is not a workflow's" should "name nothing" in {
    Seq("", "not json", """{"value":"initial"}""", """{"operators":{}}""", "[]", "null")
      .foreach(text => withClue(s"$text: ") { named(text) shouldBe empty })
  }

  // What a save records.

  private def workflowVersion(): Integer = {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "Penguin counts")
    ResourceFixtures.workflowVersion(ctx, wid).getVid
  }

  private def externalResource(owner: User, name: String): Int =
    ResourceFixtures
      .resource(ctx, ResourceKindEnum.EXTERNAL_RESOURCE, owner.getUid, name)
      .intValue

  "Recording a version" should "write a row for each source an operator names that is there" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid, name = "v2 - by island")
    // Alice has a dataset of the same name: a path says whose it is.
    val hers = ResourceFixtures.dataset(ctx, alice.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, hers, alice.getUid)
    val resnet = ResourceFixtures.model(ctx, bob.getUid, "resnet")
    ResourceFixtures.modelVersion(ctx, resnet, bob.getUid)
    val tools = externalResource(bob, "brainglobe-utils")
    val vid = workflowVersion()
    val parameters = Seq(
      parameter("w", "/model/bob@lineage.test/resnet/v1", "model"),
      parameter("p", "/dataset/bob@lineage.test/penguins/v2 - by island", "dataset")
    )
    val places =
      Seq(place(tools, "analysis.py", "count_points"), place(tools, "io.py", "read_points"))

    val written = record(
      ctx,
      vid,
      content(
        scan("scan", "/dataset/bob@lineage.test/penguins/v1/islands/biscoe.csv"),
        lister("lister", "/dataset/alice@lineage.test/penguins/v1"),
        operator(
          "udf",
          s"""{"uiParameters":[${parameters.mkString(",")}]}""",
          s""","derivedFrom":[${places.mkString(",")}]"""
        ),
        scan("again", "/bob@lineage.test/penguins/v1/islands/dream.csv")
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

  it should "write no row for what names nothing there, or a resource that is no repository" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    // Two versions of one name: a path names neither.
    val twice = ResourceFixtures.dataset(ctx, bob.getUid, "twice")
    ResourceFixtures.datasetVersion(ctx, twice, bob.getUid, name = "v1")
    ResourceFixtures.datasetVersion(ctx, twice, bob.getUid, name = "v1")
    val resnet = ResourceFixtures.model(ctx, bob.getUid, "resnet")
    ResourceFixtures.modelVersion(ctx, resnet, bob.getUid)
    val vid = workflowVersion()

    record(
      ctx,
      vid,
      content(
        scan("nobody", "/dataset/nobody@lineage.test/penguins/v1/a.csv"),
        scan("no dataset", "/dataset/bob@lineage.test/puffins/v1/a.csv"),
        scan("no version", "/dataset/bob@lineage.test/penguins/v9/a.csv"),
        scan("a model", "/dataset/bob@lineage.test/resnet/v1/a.csv"),
        scan("a dataset", "/model/bob@lineage.test/penguins/v1/a.csv"),
        scan("cased", "/dataset/Bob@lineage.test/penguins/v1/a.csv"),
        scan("ambiguous", "/dataset/bob@lineage.test/twice/v1/a.csv"),
        madeFrom("not a repository", place(penguins, "a.py")),
        madeFrom("gone", place(penguins + resnet + 1000, "a.py")),
        scan("x" * 201, "/dataset/bob@lineage.test/penguins/v1/a.csv")
      )
    ) shouldBe 0
    rowsOf(ctx, Seq(vid)) shouldBe empty
  }

  it should "keep a row for each function an operator was made from, and write none twice" in {
    val tools = externalResource(bob, "brainglobe-utils")
    val vid = workflowVersion()
    val twoFunctions = content(
      madeFrom(
        "count",
        place(tools, "analysis.py", "count_points"),
        place(tools, "analysis.py", "combine_hemispheres"),
        // The same function read at another revision is the same row.
        place(tools, "analysis.py", "count_points").replace("9f3b2c1", "4d5e6f7"),
        place(tools, "analysis.py")
      )
    )

    record(ctx, vid, twoFunctions) shouldBe 3
    rowsOf(ctx, Seq(vid)).map(row => (row.file, row.symbol)) shouldBe Seq(
      (Some("analysis.py"), Some("combine_hemispheres")),
      (Some("analysis.py"), Some("count_points")),
      (Some("analysis.py"), None)
    )
    // Written again, as a backfill may, it writes nothing.
    record(ctx, vid, twoFunctions) shouldBe 0
    rowsOf(ctx, Seq(vid)) should have size 3
  }

  it should "write rows that go with the version and with the source" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    val tools = externalResource(bob, "brainglobe-utils")
    val vid = workflowVersion()
    val both = content(
      scan("scan", "/dataset/bob@lineage.test/penguins/v1/a.csv"),
      madeFrom("count", place(tools, "analysis.py"))
    )
    record(ctx, vid, both) shouldBe 2

    Resources.delete(ctx, tools)
    rowsOf(ctx, Seq(vid)).map(_.operatorId) shouldBe Seq("scan")
    ctx.deleteFrom(RESOURCE).where(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)).execute()
    rowsOf(ctx, Seq(vid)) shouldBe empty
  }

  "Backfilling" should "write the rows of each workflow's newest version that has none, from its content, once" in {
    val penguins = ResourceFixtures.dataset(ctx, bob.getUid, "penguins")
    ResourceFixtures.datasetVersion(ctx, penguins, bob.getUid)
    val reading = content(scan("scan", "/dataset/bob@lineage.test/penguins/v1/a.csv"))
    def workflow(name: String, content: String, versions: Int): Seq[Integer] = {
      val wid = ResourceFixtures.workflow(ctx, bob.getUid, name, content = content)
      (1 to versions).map(_ => ResourceFixtures.workflowVersion(ctx, wid).getVid)
    }
    // Saved before versions had rows: its newest version gets them, the one before it none.
    val Seq(older, newest) = workflow("Saved before", reading, versions = 2)
    // Saved since: it has its rows already.
    val Seq(recorded) = workflow("Saved since", reading, versions = 1)
    record(ctx, recorded, reading) shouldBe 1
    // Names nothing, names what is not there, or has no version: nothing to write.
    workflow("Charts", content(operator("chart", """{"title":"Penguins"}""")), versions = 1)
    workflow("Gone", content(scan("scan", "/dataset/bob@lineage.test/puffins/v1/a.csv")), 1)
    workflow("Never saved", reading, versions = 0)

    backfill(ctx) shouldBe 1

    rowsOf(ctx, Seq(newest)) shouldBe
      Seq(Row(newest, "scan", LineageRelationEnum.READS, penguins, Some(1), Some("a.csv"), None))
    rowsOf(ctx, Seq(older)) shouldBe empty
    rowsOf(ctx, Seq(recorded)) should have size 1
    // Again, it finds nothing to write.
    backfill(ctx) shouldBe 0
    rowsOf(ctx, Seq(newest)) should have size 1
  }
}
