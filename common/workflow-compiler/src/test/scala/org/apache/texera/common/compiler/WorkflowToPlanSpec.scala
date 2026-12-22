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

package org.apache.texera.common.compiler

import org.apache.texera.amber.core.storage.ResultTable
import org.apache.texera.amber.core.tuple.{AttributeType, Schema}
import org.apache.texera.amber.core.virtualidentity.{OperatorIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.{ExecutionMode, PortIdentity, WorkflowContext}
import org.apache.texera.amber.operator.source.dataset.FileListerSourceOpDesc
import org.apache.texera.amber.operator.source.result.ResultScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.udf.python.PythonUDFOpDescV2
import org.apache.texera.amber.operator.{FixtureInputs, TestOperators}
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.compiler.model.LogicalLink
import org.apache.texera.common.compiler.workflow.{
  ExternalResourceNode,
  OperationNode,
  Port,
  Read,
  WorkflowContent,
  ExecutionMode => SettingsMode
}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import scala.jdk.CollectionConverters.{ListHasAsScala, MapHasAsJava, SeqHasAsJava}

class WorkflowToPlanSpec extends AnyFlatSpec with Matchers {

  import WorkflowOf.{
    disk,
    egfr,
    made,
    nhanes,
    operation,
    origin,
    paths,
    read,
    resultVersion,
    tables,
    tablesOf,
    version
  }

  /** The version that stands for the local disk, whose files the scans read. */
  private val onDisk = version("disk", disk)

  /** A scan of the fixture's small CSV file, which holds no path: a read of its file fills it. */
  private def scan(id: String = "scan"): OperationNode = {
    val node = operation(TestOperators.smallCsvScanOpDesc(), id)
    node.getSettings.remove("fileName")
    node
  }

  /** The read of the file a scan reads, of the version that stands for the local disk. */
  private def scanned(reader: String = "scan"): Read =
    read("disk", reader, "setting:fileName")
      ._file(TestOperators.CountrySalesSmallCsvPath.stripPrefix("/"))

  private def search(id: String): OperationNode =
    operation(TestOperators.keywordSearchOpDesc("Region", "Asia"), id)

  /** scan -> search -> search-2, each reading the result of the one before. */
  private def chain(): WorkflowContent =
    WorkflowOf(
      Seq(scan(), search("search"), search("search-2")),
      Seq(scanned(), read("scan:output-0", "search"), read("search:output-0", "search-2")),
      Seq(onDisk)
    )

  /** The table version 2 of result 17 holds, which the specs' user may read. */
  private val keptTable = ResultTable(
    new URI("vfs:///wid/5/eid/3/globalportid/count-main-0_output/result"),
    Schema().add("Region", AttributeType.STRING).add("count", AttributeType.LONG)
  )

  /** search and search-2, each reading version 2 of result 17. */
  private def readingKept(): WorkflowContent =
    WorkflowOf(
      Seq(search("search"), search("search-2")),
      Seq(read("kept", "search"), read("kept", "search-2")),
      resultVersions = Seq(resultVersion("kept", (17, 2)))
    )

  /** A parameter `name` of a UDF, of the input type `inputType`, with the value `value`. */
  private def parameter(name: String, inputType: String, value: String = ""): Object =
    Map[String, Object](
      "attribute" -> Map("attributeName" -> name, "attributeType" -> "string").asJava,
      "value" -> value,
      "inputType" -> inputType
    ).asJava

  /** A Python UDF `udf` with these parameters. */
  private def udfWith(parameters: Object*): OperationNode = {
    val python = operation(TestOperators.pythonOpDesc(), "udf")
    python.getSettings.put("uiParameters", parameters.asJava)
    python
  }

  private def refused(sent: WorkflowContent, target: Option[String] = None): String =
    intercept[WorkflowRefused](WorkflowToPlan.make(sent, paths, tables, target)).getMessage

  "WorkflowToPlan.make" should "make one operator of each operation, with its id, settings and ports" in {
    val plan = WorkflowToPlan.make(chain(), paths, tables)

    plan.operators.map(_.operatorIdentifier.id) shouldBe List("scan", "search", "search-2")
    plan.operators.head shouldBe a[CSVScanSourceOpDesc]
    plan.operators.head.asInstanceOf[CSVScanSourceOpDesc].fileName shouldBe
      Some(TestOperators.CountrySalesSmallCsvPath)
    plan.operators(1).inputPorts.map(_.portID) shouldBe List("input-0")
    plan.opsToReuseResult shouldBe Nil
  }

  it should "leave out a setting the operator does not have" in {
    val extra = chain()
    extra.getOperations.get(1).getSettings.put("noSuchSetting", "kept nowhere")

    WorkflowToPlan.make(extra, paths, tables).operators.map(_.operatorIdentifier.id) shouldBe
      List("scan", "search", "search-2")
  }

  it should "link the port that makes a result to each data port that reads it" in {
    WorkflowToPlan.make(chain(), paths, tables).links shouldBe List(
      new LogicalLink("scan", PortIdentity(), "search", PortIdentity()),
      new LogicalLink("search", PortIdentity(), "search-2", PortIdentity())
    )
  }

  it should "link each port of a join to what it reads, the same result twice for a self-join" in {
    val join = operation(TestOperators.joinOpDesc("Region", "Region"), "join")
    val plan = WorkflowToPlan.make(
      WorkflowOf(
        Seq(scan(), join),
        Seq(read("scan:output-0", "join", "input-0"), read("scan:output-0", "join", "input-1"))
      ),
      paths,
      tables
    )

    plan.links shouldBe List(
      new LogicalLink("scan", PortIdentity(), "join", PortIdentity(0)),
      new LogicalLink("scan", PortIdentity(), "join", PortIdentity(1))
    )
  }

  it should "read a version of a result with an operator that reads its table, linked to each port that reads it" in {
    val plan = WorkflowToPlan.make(readingKept(), paths, tablesOf(Map((17, 2) -> keptTable)))

    plan.operators.map(_.operatorIdentifier.id) shouldBe List("search", "kept", "search-2")
    val scan = plan.operators(1).asInstanceOf[ResultScanSourceOpDesc]
    (scan.uri, scan.columns) shouldBe ((keptTable.uri.toString, keptTable.schema.attributes))
    plan.links shouldBe List(
      new LogicalLink("kept", PortIdentity(), "search", PortIdentity()),
      new LogicalLink("kept", PortIdentity(), "search-2", PortIdentity())
    )
    plan.opsToViewResult shouldBe Nil
  }

  it should "refuse a version of a result that is not there or that its user may not read, naming the read" in {
    intercept[WorkflowRefused](
      WorkflowToPlan.make(readingKept(), paths, tables)
    ).getMessage shouldBe
      "Read kept->search:input-0 is of version 2 of result 17, which does not exist or which you " +
        "may not read."
  }

  it should "view the output of each operation whose result is kept" in {
    val kept = chain()
    kept.setResults(List(made("scan"), made("search", kept = true), made("search-2")).asJava)

    WorkflowToPlan.make(kept, paths, tables).opsToViewResult shouldBe List("search")
  }

  it should "fill a setting from the version it reads, with the file the read names" in {
    val nhanesV1 = version("nhanes", nhanes)
    val plan = WorkflowToPlan.make(
      WorkflowOf(
        Seq(scan()),
        Seq(read("nhanes", "scan", "setting:fileName")._file("exam/2017.csv")),
        Seq(nhanesV1)
      ),
      paths,
      tables
    )

    plan.operators.head.asInstanceOf[CSVScanSourceOpDesc].fileName shouldBe
      Some("/dataset/alice@example.org/NHANES/v1/exam/2017.csv")
  }

  it should "refuse a read of a version that it finds no path of, for whoever it compiles for" in {
    refused(
      WorkflowOf(
        Seq(scan()),
        Seq(read("hidden", "scan", "setting:fileName")._file("exam/2017.csv")),
        Seq(version("hidden", (99, 2)))
      )
    ) shouldBe "Read hidden->scan:setting:fileName is of version 2 of resource 99, which does " +
      "not exist or which you may not read."
  }

  it should "fill the version a File Lister lists from the version it reads" in {
    val plan = WorkflowToPlan.make(
      WorkflowOf(
        Seq(operation(new FileListerSourceOpDesc, "lister")),
        Seq(read("sales", "lister", "setting:datasetVersionPath")),
        Seq(version("sales", (1, 1)))
      ),
      paths,
      tables
    )

    plan.operators.head.asInstanceOf[FileListerSourceOpDesc].datasetVersionPath shouldBe
      "/dataset/owner@x.com/sales/v1"
  }

  it should "give each of a UDF's parameters that take a version the version it reads" in {
    val plan = WorkflowToPlan.make(
      WorkflowOf(
        Seq(scan(), udfWith(parameter("model", "model"), parameter("data", "dataset"))),
        Seq(
          scanned(),
          read("scan:output-0", "udf"),
          read("egfr", "udf", "parameter:model"),
          read("nhanes", "udf", "parameter:data")
        ),
        Seq(onDisk, version("egfr", egfr), version("nhanes", nhanes))
      ),
      paths,
      tables
    )

    val parameters = plan.operators(1).asInstanceOf[PythonUDFOpDescV2].uiParameters
    parameters.map(each => each.attribute.getName -> each.value) shouldBe List(
      "model" -> "/model/alice@example.org/CKD-EPI eGFR/v1",
      "data" -> "/dataset/alice@example.org/NHANES/v1"
    )
  }

  it should "refuse a setting that a version is read into, holding a value of its own, read or not" in {
    val holding = operation(TestOperators.smallCsvScanOpDesc(), "scan")
    val listing = operation(new FileListerSourceOpDesc, "lister")
    listing.getSettings.put("datasetVersionPath", "/dataset/owner@x.com/sales/v1")
    val fileProblem =
      "Operation scan holds a value for its setting fileName: a version is read into " +
        "setting:fileName instead."

    refused(WorkflowOf(Seq(holding))) shouldBe fileProblem
    refused(WorkflowOf(Seq(holding), Seq(scanned()), Seq(onDisk))) shouldBe fileProblem
    refused(WorkflowOf(Seq(listing))) shouldBe
      "Operation lister holds a value for its setting datasetVersionPath: a version is read " +
        "into setting:datasetVersionPath instead."
  }

  it should "refuse a UDF's parameter that takes a version and holds a value of its own" in {
    Seq("dataset" -> "/dataset/alice@example.org/NHANES/v1", "model" -> "/model/x/m/v1").foreach {
      case (inputType, value) =>
        withClue(s"$inputType: ") {
          refused(
            WorkflowOf(Seq(udfWith(parameter("free", ""), parameter("data", inputType, value))))
          ) shouldBe
            "Operation udf holds a value for its parameter data: a version is read into " +
              "parameter:data instead."
        }
    }
  }

  it should "take a setting or a parameter that holds nothing, and a parameter of free text" in {
    val scanning = scan()
    scanning.getSettings.put("fileName", "")
    val plan = WorkflowToPlan.make(
      WorkflowOf(
        Seq(scanning, udfWith(parameter("note", "", "hello"), parameter("data", "dataset"))),
        Seq(scanned(), read("scan:output-0", "udf"), read("nhanes", "udf", "parameter:data")),
        Seq(onDisk, version("nhanes", nhanes))
      ),
      paths,
      tables
    )

    plan.operators.head.asInstanceOf[CSVScanSourceOpDesc].fileName shouldBe
      Some(TestOperators.CountrySalesSmallCsvPath)
    plan.operators(1).asInstanceOf[PythonUDFOpDescV2].uiParameters.map(_.value) shouldBe
      List("hello", "/dataset/alice@example.org/NHANES/v1")
  }

  it should "put nothing in the plan for the code an operation was made from, of any type" in {
    val repository =
      new ExternalResourceNode("brainglobe", 7, "brainglobe-utils", "4f2a9c1", origin)
    val code = read("brainglobe", "search", "code")._file("analysis.py").symbol("count_points")
    val withCode = WorkflowToPlan.make(
      WorkflowOf(
        chain().getOperations.asScala.toSeq,
        chain().getReads.asScala.toSeq :+ code,
        chain().getVersions.asScala.toSeq,
        Seq(repository)
      ),
      paths,
      tables
    )

    objectMapper.writeValueAsString(withCode) shouldBe objectMapper.writeValueAsString(
      WorkflowToPlan.make(chain(), paths, tables)
    )
  }

  it should "leave out a disabled operation and the links to and from it" in {
    val off = chain()
    off.getOperations.get(1).setDisabled(true)
    val plan = WorkflowToPlan.make(off, paths, tables)

    plan.operators.map(_.operatorIdentifier.id) shouldBe List("scan", "search-2")
    plan.links shouldBe Nil
  }

  it should "make the plan up to the operation that makes the target, viewing it and the results kept upstream of it" in {
    val kept = chain()
    kept.setResults(
      List(made("scan", kept = true), made("search"), made("search-2", kept = true)).asJava
    )
    val plan = WorkflowToPlan.make(kept, paths, tables, Some("search:output-0"))

    plan.operators.map(_.operatorIdentifier.id) shouldBe List("scan", "search")
    plan.opsToViewResult shouldBe List("scan", "search")
  }

  it should "make only the operations a run up to the target needs" in {
    // An operation the run does not need reads a version its user may not read.
    val withHidden = WorkflowOf(
      chain().getOperations.asScala.toSeq :+ scan("hidden"),
      chain().getReads.asScala.toSeq :+ read("secret", "hidden", "setting:fileName")._file("a.csv"),
      Seq(onDisk, version("secret", (99, 2)))
    )

    WorkflowToPlan
      .make(withHidden, paths, tables, Some("search:output-0"))
      .operators
      .map(
        _.operatorIdentifier.id
      ) shouldBe List("scan", "search")
    refused(withHidden) shouldBe "Read secret->hidden:setting:fileName is of version 2 of " +
      "resource 99, which does not exist or which you may not read."
  }

  it should "refuse a target that is no result, or that a disabled operation makes" in {
    refused(chain(), Some("search")) shouldBe "The workflow has no result search to execute up to."
    val off = chain()
    off.getOperations.get(1).setDisabled(true)
    refused(off, Some("search:output-0")) shouldBe
      "Result search:output-0 is made by operation search, which is disabled."
  }

  it should "refuse an operation whose settings are no operator's, naming the operation" in {
    val unknown = scan()
    unknown.setOperatorType("NoSuchOperator")

    refused(WorkflowOf(Seq(unknown))) should startWith(
      "Operation scan is no operator the compiler reads:"
    )
  }

  it should "refuse a read into a parameter the UDF does not have, or that takes no version" in {
    val egfrV1 = version("egfr", egfr)

    refused(
      WorkflowOf(Seq(udfWith()), Seq(read("egfr", "udf", "parameter:model")), Seq(egfrV1))
    ) shouldBe "Read egfr->udf:parameter:model reads egfr into parameter:model of operation " +
      "udf, which has no such port."
    refused(
      WorkflowOf(
        Seq(udfWith(parameter("note", "", "hello"))),
        Seq(read("egfr", "udf", "parameter:note")),
        Seq(egfrV1)
      )
    ) shouldBe "Read egfr->udf:parameter:note reads egfr into parameter:note of operation udf, " +
      "which has no such port."
  }

  it should "refuse a workflow that breaks a rule of its shape, naming the node or the edge" in {
    val nhanesV1 = version("v", nhanes)
    val repository = new ExternalResourceNode("repo", 7, "repo", "4f2a9c1", origin)
    def withReads(reads: Read*): WorkflowContent =
      WorkflowOf(chain().getOperations.asScala.toSeq, reads, Seq(nhanesV1), Seq(repository))
    val looped = chain()
    looped.setReads(
      (looped.getReads.asScala :+ read("search-2:output-0", "search", "input-0")).asJava
    )
    val unnamed = chain()
    unnamed.getOperations.get(2).setId("")
    val unset = chain()
    unset.getOperations.get(1).setSettings(null)
    val twice = chain()
    twice.getOperations.get(2).setId("search")
    val badPort = chain()
    badPort.getOperations.get(1).setInputPorts(java.util.List.of(new Port("in-0")))

    Seq[(WorkflowContent, String)](
      (null: WorkflowContent) -> "The request has no workflow.",
      WorkflowOf(Seq(scan()), results = Some(Seq(made("scan"), null))) ->
        "The workflow lists a result that is null.",
      unnamed -> "The workflow has an operation with no id.",
      unset -> "Operation search has no settings.",
      twice -> "Two things of the workflow have the id search.",
      badPort -> "Operation search has a port in-0, which is not named input-<place>.",
      WorkflowOf(Seq(scan()), results = Some(Seq(made("scan"), made("ghost")))) ->
        "Result ghost:output-0 is made by operation ghost, which the workflow does not have.",
      WorkflowOf(Seq(scan()), results = Some(Seq(made("scan", port = "output-1")))) ->
        "Result scan:output-1 is made by port output-1, which operation scan has no output of.",
      WorkflowOf(Seq(scan()), results = Some(Nil)) ->
        "Output port output-0 of operation scan makes no result.",
      withReads(
        read("ghost", "search")
      ) -> "Read ghost->search:input-0 reads ghost, which the workflow does not have.",
      withReads(read("v", "ghost")) ->
        "Read v->ghost:input-0 is into operation ghost, which the workflow does not have.",
      withReads(read("scan:output-0", "search", "input-1")) ->
        "Read scan:output-0->search:input-1 reads scan:output-0 into input-1 of operation search, which has no such port.",
      withReads(read("v", "search")) ->
        "Read v->search:input-0 reads v into input-0 of operation search: a data port reads results and versions of results.",
      withReads(read("scan:output-0", "scan", "setting:fileName")) ->
        ("Read scan:output-0->scan:setting:fileName reads scan:output-0 into setting:fileName of " +
          "operation scan: a setting reads a version of a dataset or of a model."),
      withReads(read("v", "search", "setting:keyword")) ->
        "Read v->search:setting:keyword reads v into setting:keyword of operation search, which has no such port.",
      WorkflowOf(
        Seq(udfWith(parameter("model", "model"))),
        Seq(read("v", "udf", "parameter:model")._file("a.csv")),
        Seq(nhanesV1)
      ) -> ("Read v->udf:parameter:model reads v into parameter:model of operation udf: a " +
        "parameter reads a version as a whole, not a file of it."),
      WorkflowOf(Seq(udfWith()), Seq(read("v", "udf", "code")), Seq(nhanesV1)) ->
        "Read v->udf:code reads v into code of operation udf: code is read from an external resource.",
      WorkflowOf(
        Seq(udfWith()),
        Seq(
          read("repo", "udf", "code")._file("a.py"),
          read("repo", "udf", "code")._file("a.py").id("again")
        ),
        external = Seq(repository)
      ) -> "Reads repo->udf:code and again both read repo into code of operation udf.",
      withReads(
        read("v", "scan", "setting:fileName"),
        read("v", "scan", "setting:fileName").id("again")
      ) ->
        "Operation scan reads v and v into setting:fileName, which takes one.",
      looped -> "The workflow's reads form a cycle: search -> search-2 -> search."
    ).foreach {
      case (sent, problem) =>
        withClue(s"$problem: ") {
          refused(sent) shouldBe problem
        }
    }
  }

  it should "refuse a cycle wherever it is, given a target" in {
    val looped = chain()
    looped.setReads((looped.getReads.asScala :+ read("search-2:output-0", "search")).asJava)

    refused(looped, Some("scan:output-0")) should startWith("The workflow's reads form a cycle")
  }

  it should "make a plan the compiler compiles" in {
    val context = new WorkflowContext(workflowId = WorkflowIdentity(1))
    val bindings = CompileFor.Run(
      files = TestOperators.fixtureFileResolver,
      settings = CompileSettings.Default,
      locator = FixtureInputs.locator,
      lister = FixtureInputs.lister,
      repositories = TestOperators.fixtureRepositoryResolver,
      environments = TestOperators.fixtureEnvironment(_)
    )

    val compiled =
      new WorkflowCompiler(context, bindings).compile(WorkflowToPlan.make(chain(), paths, tables))

    compiled.operatorIdToError shouldBe empty
    compiled.operatorIdToOutputSchemas(OperatorIdentity("search-2"))(
      PortIdentity()
    ) shouldBe defined
  }

  "WorkflowToPlan.forEditing" should "leave out each operation it cannot make an operator, saying why, and make the rest" in {
    val holding = operation(TestOperators.smallCsvScanOpDesc(), "holding")
    val content = WorkflowOf(
      chain().getOperations.asScala.toSeq ++ Seq(scan("hidden"), search("after-hidden"), holding),
      chain().getReads.asScala.toSeq ++ Seq(
        read("secret", "hidden", "setting:fileName")._file("a.csv"),
        read("hidden:output-0", "after-hidden")
      ),
      Seq(onDisk, version("secret", (99, 2)))
    )

    val (plan, problems) = WorkflowToPlan.forEditing(content, paths, tables)

    problems shouldBe Map(
      "hidden" -> ("Read secret->hidden:setting:fileName is of version 2 of resource 99, which " +
        "does not exist or which you may not read."),
      "holding" -> ("Operation holding holds a value for its setting fileName: a version is " +
        "read into setting:fileName instead.")
    )
    // What reads the result of an operation left out is made, as it is beside a disabled one.
    plan.operators.map(_.operatorIdentifier.id) shouldBe
      List("scan", "search", "search-2", "after-hidden")
    plan.links.map(link => link.fromOpId.id -> link.toOpId.id) shouldBe
      List("scan" -> "search", "search" -> "search-2")
  }

  it should "leave out what reads a version of a result its user may not read, saying why" in {
    val content = WorkflowOf(
      Seq(search("search"), search("search-2"), search("apart")),
      Seq(read("kept", "search"), read("kept", "search-2")),
      resultVersions = Seq(resultVersion("kept", (17, 2)))
    )

    val (plan, problems) = WorkflowToPlan.forEditing(content, paths, tables)

    problems.keySet shouldBe Set("search", "search-2")
    problems("search-2") shouldBe "Read kept->search-2:input-0 is of version 2 of result 17, " +
      "which does not exist or which you may not read."
    plan.operators.map(_.operatorIdentifier.id) shouldBe List("apart")
    plan.links shouldBe Nil
  }

  it should "refuse a workflow that breaks a rule of its shape" in {
    intercept[WorkflowRefused](
      WorkflowToPlan.forEditing(WorkflowOf(Seq(scan()), results = Some(Nil)), paths, tables)
    ).getMessage shouldBe "Output port output-0 of operation scan makes no result."
  }

  "WorkflowToPlan.settingsOf" should "read the workflow's settings, and the site's mode where it names none" in {
    val content = chain()
    WorkflowToPlan.settingsOf(content).dataTransferBatchSize shouldBe 400
    content.getSettings.setExecutionMode(SettingsMode.MATERIALIZED)
    WorkflowToPlan.settingsOf(content).executionMode shouldBe ExecutionMode.MATERIALIZED
  }

  it should "refuse settings that name no size of a batch" in {
    val content = chain()
    content.getSettings.setDataTransferBatchSize(null)
    intercept[WorkflowRefused](WorkflowToPlan.settingsOf(content)).getMessage shouldBe
      "The workflow's settings name no size of a batch."
  }

  "WorkflowToPlan.outputPortOf" should "name the port that makes a result by its place" in {
    WorkflowToPlan.outputPortOf(made("udf", port = "output-2")) shouldBe PortIdentity(2)
  }
}
