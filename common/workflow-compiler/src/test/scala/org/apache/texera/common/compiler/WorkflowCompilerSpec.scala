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

import com.fasterxml.jackson.annotation.JsonProperty
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.node.ObjectNode
import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.common.compiler.WorkflowCompilerSpec.ColumnReadingPyOp
import org.apache.texera.common.compiler.model.{LogicalLink, LogicalPlanPojo}
import org.apache.texera.amber.core.executor.{
  ExecFactory,
  InputFile,
  InputVersion,
  OpExecWithClassName,
  OpExecWithCode,
  OperatorExecutor,
  OperatorInputs,
  SourceOperatorExecutor
}
import org.apache.texera.amber.core.state.State
import org.apache.texera.amber.core.storage.{
  DatasetVersionLister,
  InputFileLocator,
  ListedFile,
  RepositoryVersionResolver,
  ScanFileResolver,
  VFSURIFactory
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema, Tuple}
import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.{
  ExecutionPlan,
  GlobalPortIdentity,
  InputPort,
  OutputPort,
  PhysicalOp,
  PhysicalPlanRoundTrip,
  PortIdentity,
  OnRole,
  BoundEnvironment,
  PythonEnvironmentRef,
  SchemaNotAvailableException,
  WorkflowContext
}
import org.apache.texera.amber.core.workflowruntimestate.FatalErrorType.COMPILATION_ERROR
import org.apache.texera.amber.operator.aggregate.AggregationFunction
import org.apache.texera.amber.operator.filter.{
  ComparisonType,
  FilterPredicate,
  SpecializedFilterOpDesc
}
import org.apache.texera.amber.operator.limit.LimitOpDesc
import org.apache.texera.amber.operator.loop.{LoopEndOpDesc, LoopStartOpDesc}
import org.apache.texera.amber.operator.metadata.{OperatorGroupConstants, OperatorInfo}
import org.apache.texera.amber.operator.projection.{AttributeUnit, ProjectionOpDesc}
import org.apache.texera.amber.operator.sort.{SortCriteriaUnit, SortOpDesc, SortPreference}
import org.apache.texera.amber.operator.source.dataset.FileListerSourceOpDesc
import org.apache.texera.amber.operator.source.scan.csv.CSVScanSourceOpDesc
import org.apache.texera.amber.operator.source.scan.file.FileScanOpDesc
import org.apache.texera.amber.operator.source.scan.text.TextInputSourceOpDesc
import org.apache.texera.amber.operator.udf.UiUDFParameter
import org.apache.texera.amber.operator.udf.python.{
  LambdaAttributeUnit,
  PythonLambdaFunctionOpDesc,
  PythonUDFOpDescV2,
  PythonUdfUiParameterInjector
}
import org.apache.texera.amber.operator.udf.python.source.PythonUDFSourceOpDescV2
import org.apache.texera.amber.operator.udf.r.RUDFOpDesc
import org.apache.texera.amber.operator.union.UnionOpDesc
import org.apache.texera.amber.operator.visualization.barChart.BarChartOpDesc
import org.apache.texera.amber.operator.{
  FixtureInputs,
  LogicalOp,
  PortDescription,
  PythonOperatorDescriptor,
  TestOperators
}
import org.apache.texera.amber.pybuilder.PythonTemplateBuilder.decoderExpression
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.common.python.BuiltinEnvironments
import org.scalatest.flatspec.AnyFlatSpec

import java.nio.file.Paths
import scala.collection.mutable
import scala.jdk.CollectionConverters.IteratorHasAsScala

/**
  * Direct unit coverage for the unified [[WorkflowCompiler]].
  *
  * Owns *compiler-behavior* tests for both purposes: editing (accumulate
  * per-operator errors, schema propagation) and a run (the same errors, thrown
  * together, and what a plan made to run is bound to), plus physical-plan
  * shape and the set of output ports needing storage. `WorkflowCompilationResourceSpec` owns
  * *resource-layer* tests — HTTP status, response type discriminator, JSON
  * envelope. Drawing the line here keeps each spec focused.
  *
  * Bypassing the resource layer also sidesteps a separate NPE in response
  * serialization (apache/texera#5021); these compiler-level tests stay
  * green once that bug is fixed.
  */
class WorkflowCompilerSpec extends AnyFlatSpec {

  private def newContext(): WorkflowContext =
    new WorkflowContext(workflowId = WorkflowIdentity(0))

  // The scan sources here read fixture files on the local disk, and the File Listers list the
  // fixture dataset version, whose files are fixture files too: all at the places the fixture
  // locator and lister give them in a plan made to run.

  /** A compiler for the editor. */
  private def newCompiler(
      fileResolver: ScanFileResolver = TestOperators.fixtureFileResolver,
      settings: CompileSettings = CompileSettings.Default,
      context: WorkflowContext = newContext()
  ): WorkflowCompiler =
    new WorkflowCompiler(context, CompileFor.Editing(fileResolver, settings))

  /**
    * A compiler that makes plans to run, bound to the fixtures unless a case gives another: its
    * user keeps no Python environment.
    */
  private def runCompiler(
      fileResolver: ScanFileResolver = TestOperators.fixtureFileResolver,
      settings: CompileSettings = CompileSettings.Default,
      locator: InputFileLocator = FixtureInputs.locator,
      lister: DatasetVersionLister = FixtureInputs.lister,
      repositories: RepositoryVersionResolver = TestOperators.fixtureRepositoryResolver,
      environments: PythonEnvironmentResolver = TestOperators.fixtureEnvironment(_),
      context: WorkflowContext = newContext()
  ): WorkflowCompiler =
    new WorkflowCompiler(
      context,
      CompileFor.Run(fileResolver, settings, locator, lister, repositories, environments)
    )

  /** A compiler for each purpose, each named: the editor's, then a run's. */
  private def compilersForBoth(
      fileResolver: ScanFileResolver = TestOperators.fixtureFileResolver,
      settings: CompileSettings = CompileSettings.Default
  ): Seq[(String, WorkflowCompiler)] =
    Seq(
      "for editing" -> newCompiler(fileResolver, settings),
      "for a run" -> runCompiler(fileResolver, settings)
    )

  /**
    * Saves the plan a compile made to run, with the context it runs under (the context the
    * compile was given, storing the results the compile asks to store), and fails unless it
    * reads back as the same plan: as the compile made it and as a computing unit runs it, its
    * files at their places in the file space. Every plan this spec makes to run goes through
    * it.
    *
    * @return the plan's saved JSON text
    */
  private def assertSavable(result: WorkflowCompilationResult): String =
    PhysicalPlanRoundTrip.assertRoundTrips(
      ExecutionPlan(savedUnder(result), result.physicalPlan.get)
    )

  private def savedUnder(result: WorkflowCompilationResult): WorkflowContext = {
    val context = newContext()
    context.workflowSettings = context.workflowSettings.copy(
      outputPortsNeedingStorage = result.outputPortsNeedingStorage
    )
    context
  }

  /** What a compile of `workflow` for a run fails with; the test fails if it compiles. */
  private def runFailure(
      workflow: LogicalPlanPojo,
      compiler: WorkflowCompiler = runCompiler()
  ): WorkflowCompilationFailed =
    intercept[WorkflowCompilationFailed](compiler.compile(workflow))

  /** The message of the only error `failure` holds, which must be `op`'s. */
  private def onlyErrorOf(failure: WorkflowCompilationFailed, op: LogicalOp): String = {
    assert(failure.operatorErrors.keySet == Set(op.operatorIdentifier))
    failure.operatorErrors(op.operatorIdentifier).message
  }

  /**
    * The message a failure with the errors of `listed`, in that order, has: what the failure holds
    * for each, after a line that counts `count` operators with errors.
    */
  private def messageListing(
      failure: WorkflowCompilationFailed,
      count: Int,
      listed: Seq[LogicalOp]
  ): String = {
    val lines = listed.map { op =>
      s"${op.operatorIdentifier.id}: ${failure.operatorErrors(op.operatorIdentifier).message}"
    }
    val header = "The workflow does not compile: " +
      (if (count == 1) "1 operator has an error." else s"$count operators have errors.")
    val more = count - listed.size
    val rest = if (more == 0) Nil else List(s"and $more more operator${if (more == 1) "" else "s"}")
    ((header +: lines) ++ rest).mkString("\n")
  }

  private def csvOp(fileName: String): CSVScanSourceOpDesc = {
    val op = new CSVScanSourceOpDesc()
    op.fileName = Some(fileName)
    op.customDelimiter = Some(",")
    op.hasHeader = true
    op
  }

  private def csvOpNoFile(): CSVScanSourceOpDesc = {
    val op = new CSVScanSourceOpDesc()
    op.customDelimiter = Some(",")
    op.hasHeader = true
    op
  }

  private def projectOp(columns: List[String]): ProjectionOpDesc = {
    val op = new ProjectionOpDesc()
    op.attributes = columns.map(name => new AttributeUnit(name, ""))
    op.isDrop = false
    op
  }

  private def filterOp(predicates: FilterPredicate*): SpecializedFilterOpDesc = {
    val op = new SpecializedFilterOpDesc
    op.predicates = predicates.toList
    op
  }

  private def limitOp(limit: Int): LimitOpDesc = {
    val op = new LimitOpDesc
    op.limit = limit
    op
  }

  // Sort is a real, shipped `PythonOperatorDescriptor` whose `generatePythonCode`
  // rejects an unconfigured operator, so `sortOp()` (no sort keys) and
  // `sortOp("" -> ASC)` (a key with no attribute) are genuine ways for a user to
  // land in the `#EXCEPTION DURING CODE GENERATION:` state.
  private def sortOp(criteria: (String, SortPreference)*): SortOpDesc = {
    val op = new SortOpDesc
    op.attributes = criteria.map {
      case (attributeName, preference) =>
        val unit = new SortCriteriaUnit
        unit.attributeName = attributeName
        unit.sortPreference = preference
        unit
    }.toList
    op
  }

  /**
    * A test-only Python operator whose code generation fails with a
    * whitespace-padded message. No shipped operator raises a padded message, so
    * this is the only way to pin the compiler's strip-the-marker + `trim`
    * extraction of the marker's payload.
    */
  private class PaddedFailurePyOp extends PythonOperatorDescriptor {
    override def asSource(): Boolean = true
    override def generatePythonCode(): String =
      throw new RuntimeException("   padded codegen failure   ")
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> Schema())
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "padded",
        "raises a padded message during code generation",
        OperatorGroupConstants.PYTHON_GROUP,
        List.empty,
        List(OutputPort())
      )
  }

  /** A test-only Python operator whose generated code mentions the marker in a comment. */
  private class MarkerInCommentPyOp extends PythonOperatorDescriptor {
    override def asSource(): Boolean = true
    override def generatePythonCode(): String =
      "x = 1\n# a note about #EXCEPTION DURING CODE GENERATION: markers\nyield x\n"
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> Schema())
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "marker-in-comment",
        "mentions the marker inside its own code",
        OperatorGroupConstants.PYTHON_GROUP,
        List.empty,
        List(OutputPort())
      )
  }

  /** A test-only Python operator whose code generation throws an exception with no message. */
  private class NullMessageFailurePyOp extends PythonOperatorDescriptor {
    override def asSource(): Boolean = true
    override def generatePythonCode(): String = throw new RuntimeException()
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> Schema())
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "null-message",
        "raises an exception without a message during code generation",
        OperatorGroupConstants.PYTHON_GROUP,
        List.empty,
        List(OutputPort())
      )
  }

  /** A test-only Python operator whose code generation fails with a multi-line message. */
  private class MultiLineFailurePyOp extends PythonOperatorDescriptor {
    override def asSource(): Boolean = true
    override def generatePythonCode(): String =
      throw new RuntimeException("first line of the failure\nsecond line of the failure")
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> Schema())
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "multi-line",
        "raises a multi-line message during code generation",
        OperatorGroupConstants.PYTHON_GROUP,
        List.empty,
        List(OutputPort())
      )
  }

  /** A test-only Python operator whose code generation fails with a CRLF multi-line message. */
  private class CrlfFailurePyOp extends PythonOperatorDescriptor {
    override def asSource(): Boolean = true
    override def generatePythonCode(): String =
      throw new RuntimeException("first line\r\nsecond line")
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> Schema())
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "crlf",
        "raises a CRLF multi-line message during code generation",
        OperatorGroupConstants.PYTHON_GROUP,
        List.empty,
        List(OutputPort())
      )
  }

  private def rUdfOp(code: String): RUDFOpDesc = {
    val op = new RUDFOpDesc()
    op.code = code
    op
  }

  private def pythonUdfOp(code: String): PythonUDFOpDescV2 = {
    val op = new PythonUDFOpDescV2()
    op.code = code
    op
  }

  // -------------------- happy path --------------------

  "WorkflowCompiler" should "produce a populated physicalPlan and no errors for a well-formed plan" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val proj = projectOp(List("Region", "Total Profit"))
    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, proj),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            proj.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isDefined, "happy path should yield a physical plan")
    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    // Schema for both operators' output ports should be populated and non-null —
    // this is the property whose violation triggers the resource-level NPE.
    val projSchemas = result.operatorIdToOutputSchemas(proj.operatorIdentifier)
    assert(projSchemas.values.forall(s => s.isDefined && s.get != null))
  }

  it should "propagate schemas through a csv -> projection -> limit -> filter -> filter -> limit chain" in {
    // Real-world editing-shape: source then filter/limit/project ops. Asserts
    // the compiler threads schema through every link so the frontend sees the
    // projected columns at every downstream port. Previously this lived in
    // WorkflowCompilationResourceSpec as an HTTP test, but the property being
    // pinned is compiler-level (schema propagation) — the REST envelope adds
    // no signal.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val proj = projectOp(List("Region", "Total Profit"))
    val limit1 = limitOp(10)
    val filter1 =
      filterOp(new FilterPredicate("Total Profit", ComparisonType.GREATER_THAN, "10000"))
    val filter2 = filterOp(new FilterPredicate("Region", ComparisonType.NOT_EQUAL_TO, "JPN"))
    val limit2 = limitOp(5)

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, proj, limit1, filter1, filter2, limit2),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            proj.operatorIdentifier,
            PortIdentity(0)
          ),
          LogicalLink(
            proj.operatorIdentifier,
            PortIdentity(0),
            limit1.operatorIdentifier,
            PortIdentity(0)
          ),
          LogicalLink(
            limit1.operatorIdentifier,
            PortIdentity(0),
            filter1.operatorIdentifier,
            PortIdentity(0)
          ),
          LogicalLink(
            filter1.operatorIdentifier,
            PortIdentity(0),
            filter2.operatorIdentifier,
            PortIdentity(0)
          ),
          LogicalLink(
            filter2.operatorIdentifier,
            PortIdentity(0),
            limit2.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isDefined)
    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    // Projection narrowed [Region, Country, ..., Total Profit] down to two
    // columns; every downstream op should see exactly those two attributes.
    val filter2Schemas = result.operatorIdToOutputSchemas(filter2.operatorIdentifier)
    val outputAttrs = filter2Schemas(PortIdentity(0)).get.attributes
    assert(
      outputAttrs == List(
        new Attribute("Region", AttributeType.STRING),
        new Attribute("Total Profit", AttributeType.DOUBLE)
      ),
      s"projected schema should reach filter2 unchanged, got $outputAttrs"
    )
  }

  // -------------------- a compile for editing: error accumulation --------------------

  // The frontend relies on `compile` *never throwing*: a user mid-edit
  // routinely produces an inconsistent plan and the editing UI must render
  // structured per-operator errors. These tests pin the contract.

  "WorkflowCompiler" should "accumulate, not throw, when a scan source has no fileName" in {
    val orphan = csvOpNoFile()

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(orphan),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isEmpty, "any error must clear the physical plan")
    val err = result.operatorIdToError(orphan.operatorIdentifier)
    assert(err.`type` == COMPILATION_ERROR)
    assert(err.operatorId == orphan.operatorIdentifier.id)
    assert(err.message.contains("No file selected"), s"unexpected message: ${err.message}")
    assert(err.details.nonEmpty, "stack-trace details should be populated for UI display")
  }

  it should "accumulate when a scan source's fileName points to a non-existent path" in {
    val broken = csvOp("/does/not/exist/missing.csv")

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(broken),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isEmpty)
    assert(result.operatorIdToError.contains(broken.operatorIdentifier))
    // The resolver raises org.apache.commons.vfs2.FileNotFoundException; its message
    // bundle wraps whatever text it is given, so the only stable substring across that
    // wording and any java.io.FileNotFoundException fallback is the bad path itself.
    assert(
      result.operatorIdToError(broken.operatorIdentifier).message.contains("missing.csv"),
      s"unexpected message: ${result.operatorIdToError(broken.operatorIdentifier).message}"
    )
  }

  it should "read a scan source from the file its resolver names, not from the name as typed" in {
    // The name is not a path to anything; only the resolver knows which file it stands for.
    val asked = scala.collection.mutable.ArrayBuffer.empty[String]
    val resolver: ScanFileResolver = fileName => {
      asked += fileName
      TestOperators.localFileUri(TestOperators.CountrySalesSmallCsvPath)
    }
    val scan = csvOp("a-name-only-the-resolver-understands")
    scan.hasHeader = true

    val result = newCompiler(resolver).compile(
      LogicalPlanPojo(
        operators = List(scan),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(asked.toList == List("a-name-only-the-resolver-understands"))
    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(
      scan.fileName.contains(
        TestOperators.localFileUri(TestOperators.CountrySalesSmallCsvPath).toASCIIString
      )
    )
    val schema = result.operatorIdToOutputSchemas(scan.operatorIdentifier).values.head
    assert(schema.exists(_.getAttributeNames.nonEmpty), "the schema comes from the resolved file")
  }

  it should "report a name its resolver refuses as that operator's error, with no schema" in {
    // The file exists on disk; it is the resolver's answer that counts.
    val refuseAll: ScanFileResolver =
      fileName => throw new org.apache.commons.vfs2.FileNotFoundException(fileName)
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)

    val result = newCompiler(refuseAll).compile(
      LogicalPlanPojo(
        operators = List(scan),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isEmpty)
    assert(result.operatorIdToError.contains(scan.operatorIdentifier))
    assert(scan.fileName.contains(TestOperators.CountrySalesSmallCsvPath), "the name is untouched")
    assert(
      result.operatorIdToOutputSchemas
        .get(scan.operatorIdentifier)
        .forall(_.values.forall(_.forall(_ == null))),
      "nothing was read from the file, so there is no schema to return"
    )
  }

  it should "accumulate a per-operator error when projection references a non-existent attribute" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val badProjection = projectOp(List("DoesNotExist"))

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, badProjection),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            badProjection.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isEmpty)
    assert(
      result.operatorIdToError.contains(badProjection.operatorIdentifier),
      s"projection should be in errors, got ${result.operatorIdToError.keySet}"
    )
    // The upstream csv ran fine, so its output schema should still be present
    // — partial progress is the whole point of an editing compile.
    assert(
      result.operatorIdToOutputSchemas.contains(csv.operatorIdentifier),
      "upstream csv's schemas should be retained even when downstream fails"
    )
  }

  it should "not throw when given an empty plan" in {
    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List.empty,
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )
    assert(result.operatorIdToError.isEmpty)
    assert(result.operatorIdToOutputSchemas.isEmpty)
    assert(result.physicalPlan.isDefined, "an empty plan compiles to an empty physical plan")
    assert(result.physicalPlan.get.operators.isEmpty)
    assert(result.physicalPlan.get.links.isEmpty)
  }

  // -------------------- multi-error accumulation --------------------

  // Re-anchor the subject after the sub-section.
  "WorkflowCompiler" should "accumulate errors for multiple unrelated failing ops in one compile" in {
    val orphan1 = csvOpNoFile()
    val orphan2 = csvOpNoFile()

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(orphan1, orphan2),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isEmpty)
    // Both ops must appear in the error map — the frontend renders per-op
    // diagnostics in parallel, so swallowing all-but-one would silently break
    // multi-error workflows.
    assert(
      result.operatorIdToError.contains(orphan1.operatorIdentifier) &&
        result.operatorIdToError.contains(orphan2.operatorIdentifier),
      s"expected both csvs in errors, got ${result.operatorIdToError.keySet}"
    )
  }

  // -------------------- Python code-generation error path --------------------

  // A `PythonOperatorDescriptor` whose `generatePythonCode` throws does not
  // propagate the failure: it embeds `#EXCEPTION DURING CODE GENERATION: <msg>`
  // in the generated code so schema propagation can still run. The compiler is
  // the consumer that turns that marker back into a per-operator error, so these
  // tests pin the marker -> error translation from the compiler's side.

  // Re-anchor the subject after the sub-section.
  "WorkflowCompiler" should "accumulate a per-operator error when a Python operator's code generation fails" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val unconfiguredSort = sortOp() // no sort keys -> generatePythonCode throws

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, unconfiguredSort),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            unconfiguredSort.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.physicalPlan.isEmpty, "any error must clear the physical plan")
    val err = result.operatorIdToError(unconfiguredSort.operatorIdentifier)
    assert(err.`type` == COMPILATION_ERROR)
    assert(err.operatorId == unconfiguredSort.operatorIdentifier.id)
    assert(
      err.message.contains(
        "Operator is not configured properly: " +
          "requirement failed: Sort operator requires at least one sort key."
      ),
      s"unexpected message: ${err.message}"
    )
    // The failure belongs to the Python operator alone; the upstream csv compiled.
    assert(
      !result.operatorIdToError.contains(csv.operatorIdentifier),
      s"only the Python op should have errored, got ${result.operatorIdToError.keySet}"
    )
    // The compile records the error and keeps going *within* the same operator:
    // the terminal sort's output port is still collected for storage, which only
    // happens if the marker check did not abort the operator's expansion.
    assert(
      result.outputPortsNeedingStorage.exists(
        _.opId.logicalOpId == unconfiguredSort.operatorIdentifier
      ),
      s"expected the sort's port to still be collected, got ${result.outputPortsNeedingStorage}"
    )
  }

  it should "attribute each Python code-generation failure to its own logical operator" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val noKeys = sortOp()
    val blankKey = sortOp("" -> SortPreference.ASC)

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, noKeys, blankKey),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            noKeys.operatorIdentifier,
            PortIdentity(0)
          ),
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            blankKey.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(
      result.operatorIdToError.keySet ==
        Set(noKeys.operatorIdentifier, blankKey.operatorIdentifier),
      s"expected exactly the two Python ops in errors, got ${result.operatorIdToError.keySet}"
    )
    // Each operator carries the message its *own* code generation raised — a
    // mixed-up mapping would put the wrong diagnostic on the wrong UI node.
    assert(
      result
        .operatorIdToError(noKeys.operatorIdentifier)
        .message
        .contains("Operator is not configured properly: requirement failed: Sort operator requires")
    )
    assert(
      result
        .operatorIdToError(blankKey.operatorIdentifier)
        .message
        .contains(
          "Operator is not configured properly: " +
            "requirement failed: Each sort key must have an attribute selected."
        )
    )
    // The rest of the plan still compiled: the csv's schemas survive.
    assert(
      result.operatorIdToOutputSchemas.contains(csv.operatorIdentifier),
      "upstream csv's schemas should be retained even when downstream Python ops fail"
    )
  }

  it should "trim the marker's message and report it as a plain RuntimeException" in {
    val padded = new PaddedFailurePyOp

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(padded),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    // `message` is the RuntimeException's toString, so the extracted payload is
    // the tail of it: exactly the raised message with its padding removed, and
    // with the marker itself stripped off.
    val message = result.operatorIdToError(padded.operatorIdentifier).message
    assert(
      message.endsWith("Operator is not configured properly: padded codegen failure"),
      s"unexpected message: [$message]"
    )
    // The head of it is the exception's class name: the compiler wraps the
    // extracted payload in a plain `RuntimeException` and the error map stores
    // `err.toString`, so the type is part of what the UI renders. Pinning it
    // here keeps the wrapper type from silently drifting.
    assert(
      message.startsWith("java.lang.RuntimeException: "),
      s"expected a plain RuntimeException to be reported, got: [$message]"
    )
    assert(
      !message.contains("#EXCEPTION DURING CODE GENERATION"),
      s"the marker itself must not leak into the user-facing message: [$message]"
    )
  }

  it should "report no code-generation error for a well-formed Python operator" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val configuredSort = sortOp("Region" -> SortPreference.ASC)

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, configuredSort),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            configuredSort.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(result.physicalPlan.isDefined)
    // Same operator, same Python code path — the only difference is that code
    // generation succeeded, so no marker is present to be turned into an error.
    val sortPhysicalOps =
      result.physicalPlan.get.getPhysicalOpsOfLogicalOp(configuredSort.operatorIdentifier)
    assert(sortPhysicalOps.nonEmpty)
    assert(sortPhysicalOps.forall(_.isPythonBased), "Sort must still be a Python-based operator")
    assert(sortPhysicalOps.forall(!_.getCode.contains("#EXCEPTION DURING CODE GENERATION")))
  }

  it should "compile a Python UDF whose own code mentions the marker in a comment" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val udf = pythonUdfOp(
      "from pytexera import *\n" +
        "\n" +
        "# NOTE: #EXCEPTION DURING CODE GENERATION: this is only a comment\n" +
        "class ProcessTupleOperator(UDFOperatorV2):\n" +
        "    @overrides\n" +
        "    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:\n" +
        "        yield tuple_\n"
    )

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, udf),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            udf.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(result.physicalPlan.isDefined, "a valid UDF must keep the physical plan")
    // The user's script is the operator's code as-is, so the comment did reach the check.
    val udfPhysicalOps = result.physicalPlan.get.getPhysicalOpsOfLogicalOp(udf.operatorIdentifier)
    assert(udfPhysicalOps.nonEmpty)
    assert(udfPhysicalOps.forall(_.isPythonBased))
    assert(udfPhysicalOps.forall(_.getCode.contains("#EXCEPTION DURING CODE GENERATION")))
  }

  it should "ignore the marker when it is not at the start of a Python operator's code" in {
    val op = new MarkerInCommentPyOp

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(op),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(result.physicalPlan.isDefined)
  }

  it should "report the exception type when a code-generation failure has no message" in {
    val op = new NullMessageFailurePyOp

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(op),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    val message = result.operatorIdToError(op.operatorIdentifier).message
    assert(
      message.endsWith("Operator is not configured properly: java.lang.RuntimeException"),
      s"unexpected message: [$message]"
    )
  }

  it should "report every line of a multi-line code-generation failure message" in {
    val op = new MultiLineFailurePyOp

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(op),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    val message = result.operatorIdToError(op.operatorIdentifier).message
    assert(
      message.endsWith(
        "Operator is not configured properly: first line of the failure\nsecond line of the failure"
      ),
      s"unexpected message: [$message]"
    )
  }

  it should "still report a Python UDF whose code starts with the marker" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val udf = pythonUdfOp("#EXCEPTION DURING CODE GENERATION: user wrote this")

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, udf),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            udf.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    // The marker at the very start of the code is indistinguishable from a failed generation.
    val message = result.operatorIdToError(udf.operatorIdentifier).message
    assert(
      message.endsWith("Operator is not configured properly: user wrote this"),
      s"unexpected message: [$message]"
    )
    assert(result.physicalPlan.isEmpty)
  }

  it should "compile an R UDF whose own code mentions the marker in a comment" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val udf = rUdfOp(
      "# NOTE: #EXCEPTION DURING CODE GENERATION: this is only a comment\n" +
        "function(t) t\n"
    )

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, udf),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            udf.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(result.physicalPlan.isDefined, "a valid R UDF must keep the physical plan")
    val udfPhysicalOps = result.physicalPlan.get.getPhysicalOpsOfLogicalOp(udf.operatorIdentifier)
    assert(udfPhysicalOps.nonEmpty)
    assert(udfPhysicalOps.forall(_.isPythonBased), "R UDFs go through the same check")
    assert(udfPhysicalOps.forall(_.getCode.contains("#EXCEPTION DURING CODE GENERATION")))
  }

  it should "report a CRLF multi-line code-generation failure message in full" in {
    val op = new CrlfFailurePyOp

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(op),
        links = List.empty,
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    val message = result.operatorIdToError(op.operatorIdentifier).message
    assert(
      message.endsWith("Operator is not configured properly: first line\r\nsecond line"),
      s"unexpected message: [$message]"
    )
  }

  it should "not subject non-Python operators to the code-generation check" in {
    // Non-Python operators carry no code at all — `getCode` throws
    // IllegalAccessError on them — so the check must stay behind the
    // `isPythonBased` guard or every Scala operator would fail to compile.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val filter = filterOp(new FilterPredicate("Region", ComparisonType.EQUAL_TO, "Asia"))

    val result = newCompiler().compile(
      LogicalPlanPojo(
        operators = List(csv, filter),
        links = List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            filter.operatorIdentifier,
            PortIdentity(0)
          )
        ),
        opsToViewResult = List.empty,
        opsToReuseResult = List.empty
      )
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val physicalOps = result.physicalPlan.get.operators
    assert(
      physicalOps.forall(!_.isPythonBased),
      "this plan must contain no Python-based op, otherwise the test proves nothing"
    )
  }

  // -------------------- physical-plan shape --------------------

  private def pojo(
      operators: List[org.apache.texera.amber.operator.LogicalOp],
      links: List[LogicalLink],
      opsToViewResult: List[String] = List.empty
  ): LogicalPlanPojo =
    LogicalPlanPojo(operators, links, opsToViewResult, List.empty)

  // Re-anchor the subject after the sub-section.
  "WorkflowCompiler" should "produce a physical plan that contains at least one physical op per logical op" in {
    val csv = TestOperators.smallCsvScanOpDesc()
    val keyword = TestOperators.keywordSearchOpDesc("Region", "Asia")

    val result = newCompiler().compile(
      pojo(
        List(csv, keyword),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(),
            keyword.operatorIdentifier,
            PortIdentity()
          )
        )
      )
    )

    val physicalPlan = result.physicalPlan.get
    assert(physicalPlan.getPhysicalOpsOfLogicalOp(csv.operatorIdentifier).nonEmpty)
    assert(physicalPlan.getPhysicalOpsOfLogicalOp(keyword.operatorIdentifier).nonEmpty)
  }

  it should "translate a logical link into a physical link between the two logical ops' physical ops" in {
    val csv = TestOperators.smallCsvScanOpDesc()
    val keyword = TestOperators.keywordSearchOpDesc("Region", "Asia")

    val result = newCompiler().compile(
      pojo(
        List(csv, keyword),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(),
            keyword.operatorIdentifier,
            PortIdentity()
          )
        )
      )
    )

    val physicalPlan = result.physicalPlan.get
    val csvPhysIds =
      physicalPlan.getPhysicalOpsOfLogicalOp(csv.operatorIdentifier).map(_.id).toSet
    val keywordPhysIds =
      physicalPlan.getPhysicalOpsOfLogicalOp(keyword.operatorIdentifier).map(_.id).toSet

    val bridging = physicalPlan.links.filter(l =>
      csvPhysIds.contains(l.fromOpId) && keywordPhysIds.contains(l.toOpId)
    )
    assert(bridging.nonEmpty, "expected at least one physical link from csv to keyword")
  }

  // -------------------- storage-port collection --------------------

  // The compiler walks `logicalPlan.getTerminalOperatorIds` (logical ops with
  // out-degree 0) plus `opsToViewResult`, and for every physical op of those
  // logical ops collects every non-internal output port into the result's
  // `outputPortsNeedingStorage`. These tests pin both the terminal-default and
  // the opsToViewResult-additive paths, and that internal ports are filtered.

  "WorkflowCompiler" should "mark the terminal op's output port as needing storage" in {
    val csv = TestOperators.smallCsvScanOpDesc()
    val keyword = TestOperators.keywordSearchOpDesc("Region", "Asia")

    val result = newCompiler().compile(
      pojo(
        List(csv, keyword),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(),
            keyword.operatorIdentifier,
            PortIdentity()
          )
        )
      )
    )

    val storage = result.outputPortsNeedingStorage
    assert(
      storage.exists(_.opId.logicalOpId == keyword.operatorIdentifier),
      s"expected keyword to be marked for storage, got ${storage.map(_.opId.logicalOpId)}"
    )
    assert(
      !storage.exists(_.opId.logicalOpId == csv.operatorIdentifier),
      "csv is not terminal and was not requested via opsToViewResult; it should not be in storage"
    )
  }

  it should "also mark a non-terminal op for storage when it is named in opsToViewResult" in {
    val csv = TestOperators.smallCsvScanOpDesc()
    val keyword = TestOperators.keywordSearchOpDesc("Region", "Asia")

    val result = newCompiler().compile(
      pojo(
        List(csv, keyword),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(),
            keyword.operatorIdentifier,
            PortIdentity()
          )
        ),
        opsToViewResult = List(csv.operatorIdentifier.id)
      )
    )

    val logicalOpsInStorage = result.outputPortsNeedingStorage.map(_.opId.logicalOpId)
    assert(
      logicalOpsInStorage.contains(csv.operatorIdentifier),
      s"opsToViewResult should add csv to storage, got $logicalOpsInStorage"
    )
    assert(
      logicalOpsInStorage.contains(keyword.operatorIdentifier),
      s"terminal keyword should remain in storage, got $logicalOpsInStorage"
    )
  }

  it should "treat a single source op as terminal and mark its output port for storage" in {
    val csv = TestOperators.smallCsvScanOpDesc()

    val result = newCompiler().compile(pojo(List(csv), List.empty))

    val storage = result.outputPortsNeedingStorage
    assert(
      storage.exists(_.opId.logicalOpId == csv.operatorIdentifier),
      "single op has out-degree 0, so its output port should land in storage"
    )
    assert(
      storage.forall(!_.portId.internal),
      "compiler must filter out internal ports; storage should expose only user-visible outputs"
    )
  }

  // -------------------- a compile for a run: error semantics --------------------

  // Re-anchor the subject after the sub-section.
  "WorkflowCompiler for a run" should
    "fail with the scan's error when a scan source has no fileName set" in {
    // As in the editing counterpart above, the compile keeps the failure as the operator's
    // error and goes on; for a run it then throws it, with any others, instead of returning it
    // (the execution path's contract: a plan made to run has no errors).
    val orphanCsv = new CSVScanSourceOpDesc()

    val failure = runFailure(pojo(List(orphanCsv), List.empty))

    val error = failure.operatorErrors(orphanCsv.operatorIdentifier)
    assert(
      onlyErrorOf(failure, orphanCsv) == "java.lang.RuntimeException: No file selected. " +
        "Please select a file from the 'File' dropdown in the right panel."
    )
    // A WorkflowFatalError of the operator, as the editing compile reports it.
    assert(error.`type` == COMPILATION_ERROR)
    assert(error.operatorId == orphanCsv.operatorIdentifier.id)
    assert(error.details.nonEmpty, "stack-trace details should be populated for UI display")
    assert(
      failure.getMessage == "The workflow does not compile: 1 operator has an error.\n" +
        s"${orphanCsv.operatorIdentifier.id}: ${error.message}"
    )
    // Its cause is that error itself, thrown where file resolution found it, so a log of the
    // failure shows where it came from: not the schema error the scan also has, found later.
    val cause = failure.getCause
    assert(cause != null, "the failure should have the operator's error as its cause")
    assert(cause.toString == error.message)
    assert(
      cause.getStackTrace.exists(_.getClassName == classOf[InputBinder].getName),
      cause.getStackTrace.take(8).mkString("\n")
    )
  }

  it should "return a defined physicalPlan for a well-formed plan" in {
    // The execution path calls `physicalPlan.get` on the result, so a compile
    // for a run that succeeds must always carry a plan.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val proj = projectOp(List("Region", "Total Profit"))

    val result = runCompiler().compile(
      pojo(
        List(csv, proj),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            proj.operatorIdentifier,
            PortIdentity(0)
          )
        )
      )
    )

    assert(result.physicalPlan.isDefined, "a plan made to run must be there")
    assert(result.operatorIdToError.isEmpty)
    assert(result.outputPortsNeedingStorage.nonEmpty, "terminal ports still collected")
    assertSavable(result)
  }

  it should "name where every output port of a plan made to run is stored, in the run's warehouse" in {
    // A scan and an aggregate, whose two physical operators an internal port joins: every port
    // is named, as which of them a run stores is decided when the run is scheduled.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val count =
      TestOperators.aggregateAndGroupByDesc("Region", AggregationFunction.COUNT, List[String]())
    val workflow = pojo(List(csv, count), chain(csv, count))
    val (workflowId, executionId) = (WorkflowIdentity(3), ExecutionIdentity(8))
    def contextIn(warehouse: Option[String]) =
      new WorkflowContext(workflowId, executionId, warehouse = warehouse)

    Seq(Some("user-5-2"), None).foreach { warehouse =>
      val plan = runCompiler(context = contextIn(warehouse)).compile(workflow).physicalPlan.get
      assert(plan.operators.size == 3)
      assert(plan.operators.exists(_.outputPorts.keys.exists(_.internal)))
      plan.operators.foreach { op =>
        assert(op.outputPorts.nonEmpty)
        assert(op.storageLocations == op.outputPorts.keys.map { port =>
          port -> VFSURIFactory.createPortBaseURI(
            workflowId,
            executionId,
            GlobalPortIdentity(op.id, port),
            warehouse
          )
        }.toMap)
      }
    }
    // The editor's compile makes no plan to run, and names no location.
    val edited = newCompiler(context = contextIn(Some("user-5-2"))).compile(workflow)
    assert(edited.physicalPlan.get.operators.forall(_.storageLocations.isEmpty))
  }

  it should "report an operator whose id cannot name where its results are stored, as its error" in {
    Seq("scan_1" -> "must not contain '_'", "scan 1" -> "Illegal character").foreach {
      case (id, why) =>
        withClue(s"$id: ") {
          val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
          csv.setOperatorId(id)
          val limit = limitOp(3)
          val workflow = pojo(List(csv, limit), chain(csv, limit))

          val error = onlyErrorOf(runFailure(workflow), csv)
          assert(error.contains("The operator's id cannot name where its results are stored"))
          assert(error.contains(why), error)
          // The editor's compile, which names no location, takes the id.
          assert(newCompiler().compile(workflow).operatorIdToError.isEmpty)
        }
    }
  }

  it should "fail on schema-propagation errors, as the operator's error" in {
    // A projection on a missing column fails schema *propagation*, not plan
    // expansion: `propagateSchema` stores a Left on the output port instead of
    // throwing, so this error only becomes visible when output schemas are
    // collected. A compile for a run must fail on it too — otherwise the plan
    // would be launched and only fail at runtime. The editing counterpart above
    // returns the same per-operator error instead of throwing it.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val badProjection = projectOp(List("DoesNotExist"))

    val failure = runFailure(
      pojo(
        List(csv, badProjection),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            badProjection.operatorIdentifier,
            PortIdentity(0)
          )
        )
      )
    )
    val message = onlyErrorOf(failure, badProjection)
    assert(
      message.contains("DoesNotExist"),
      s"the schema error should name the missing attribute, got: $message"
    )
  }

  it should "fail with the Python operator's error when its code generation failed" in {
    // The marker found in the generated code is the operator's error, as in the
    // editing counterpart above, thrown here instead of returned.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val unconfiguredSort = sortOp()

    val failure = runFailure(
      pojo(
        List(csv, unconfiguredSort),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            unconfiguredSort.operatorIdentifier,
            PortIdentity(0)
          )
        )
      )
    )
    assert(
      onlyErrorOf(failure, unconfiguredSort) ==
        "java.lang.RuntimeException: Operator is not configured properly: " +
          "requirement failed: Sort operator requires at least one sort key."
    )
  }

  it should "not throw for a well-formed Python operator" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val configuredSort = sortOp("Region" -> SortPreference.DESC)

    val result = runCompiler().compile(
      pojo(
        List(csv, configuredSort),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            configuredSort.operatorIdentifier,
            PortIdentity(0)
          )
        )
      )
    )

    assert(result.physicalPlan.isDefined)
    assert(result.operatorIdToError.isEmpty)
    assertSavable(result)
  }

  it should "fail with every operator's error at once, as the editing compile reports them" in {
    // One error from each step that finds them: a scan with no file (file resolution), a Sort
    // that generates no code (expansion), and a Projection on a column its input lacks (schema
    // propagation). The compile goes on past each, as the editor's does, and throws them
    // together.
    val orphan = csvOpNoFile()
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val unconfiguredSort = sortOp()
    val badProjection = projectOp(List("DoesNotExist"))
    val workflow = pojo(
      List(orphan, csv, unconfiguredSort, badProjection),
      List(linked(csv, unconfiguredSort), linked(csv, badProjection))
    )
    val failing = List(orphan, unconfiguredSort, badProjection)

    val failure = runFailure(workflow)

    // Each operator's own error, in the workflow's order; the csv compiled.
    assert(failure.operatorErrors.keys.toList == failing.map(_.operatorIdentifier))
    failure.operatorErrors.foreach {
      case (op, error) =>
        assert(error.`type` == COMPILATION_ERROR)
        assert(error.operatorId == op.id)
        assert(error.details.nonEmpty)
    }
    def messageOf(op: LogicalOp): String = failure.operatorErrors(op.operatorIdentifier).message
    assert(messageOf(orphan).contains("No file selected"), messageOf(orphan))
    assert(
      messageOf(unconfiguredSort) == "java.lang.RuntimeException: Operator is not configured " +
        "properly: requirement failed: Sort operator requires at least one sort key."
    )
    assert(messageOf(badProjection).contains("DoesNotExist"), messageOf(badProjection))
    assert(failure.getMessage == messageListing(failure, 3, failing))
    // The cause is the error of the operator listed first.
    assert(failure.getCause.toString == messageOf(orphan), failure.getCause)
    // The editing compile of the workflow shows its user the same errors.
    val edited = newCompiler().compile(workflow)
    assert(
      edited.operatorIdToError.view.mapValues(_.message).toMap ==
        failure.operatorErrors.view.mapValues(_.message).toMap
    )
  }

  it should "make the error of the operator listed first the cause, whichever step found it" in {
    // File resolution runs before expansion, so the scan's error is found before the Sort's; but
    // the workflow has the Sort first, and so does the failure.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val unconfiguredSort = sortOp()
    val orphan = csvOpNoFile()

    val failure = runFailure(
      pojo(List(csv, unconfiguredSort, orphan), List(linked(csv, unconfiguredSort)))
    )

    assert(
      failure.operatorErrors.keys.toList ==
        List(unconfiguredSort, orphan).map(_.operatorIdentifier)
    )
    assert(
      failure.getCause.toString ==
        failure.operatorErrors(unconfiguredSort.operatorIdentifier).message,
      failure.getCause
    )
  }

  it should "list the operators upstream first and name five, so a chain's cause comes first" in {
    // A scan of a file that does not exist, and six Limits below it, which then get no schema:
    // seven operators with errors, the cause of them all the most upstream. They are given to
    // the compiler the other way round, so the order is the workflow's, not the order given.
    val scan = csvOp("/does/not/exist/missing.csv")
    val limits = List.fill(6)(limitOp(10))
    val chained = scan :: limits

    val failure = runFailure(pojo(chained.reverse, chain(chained: _*)))

    assert(failure.operatorErrors.keys.toList == chained.map(_.operatorIdentifier))
    val scanError = failure.operatorErrors(scan.operatorIdentifier).message
    assert(scanError.contains("missing.csv"), scanError)
    limits.foreach { limit =>
      assert(
        failure.operatorErrors(limit.operatorIdentifier).message ==
          s"${classOf[SchemaNotAvailableException].getName}: schema is not available"
      )
    }
    assert(failure.getMessage == messageListing(failure, 7, chained.take(5)))
    // The chain's cause is the failure's cause too.
    assert(failure.getCause.toString == scanError, failure.getCause)
  }

  it should "make from a valid workflow the plan the editing compile makes, with its file located" in {
    // With nothing to pin, the two compiles differ in what they do with errors, and here there
    // are none, in the place of the scan's file, which only a plan made to run carries, and in
    // the environment version the sort, which runs Python, is bound to: but for those, the plan
    // to run is the plan compiled.
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val ops = List(
      scan,
      projectOp(List("Region", "Total Profit")),
      limitOp(10),
      filterOp(new FilterPredicate("Total Profit", ComparisonType.GREATER_THAN, "10000")),
      sortOp("Region" -> SortPreference.ASC)
    )
    val workflow = pojo(ops, chain(ops: _*))

    val toRun = runCompiler().compile(workflow)
    val edited = newCompiler().compile(workflow)

    assert(toRun.operatorIdToError.isEmpty, s"unexpected errors: ${toRun.operatorIdToError}")
    assert(edited.operatorIdToError.isEmpty, s"unexpected errors: ${edited.operatorIdToError}")
    assert(toRun.operatorIdToOutputSchemas == edited.operatorIdToOutputSchemas)
    assert(toRun.outputPortsNeedingStorage == edited.outputPortsNeedingStorage)
    assert(inputsOf(toRun, scan).files.map(_.name) == Seq(scan.fileName.get))
    assert(inputsOf(edited, scan).files.isEmpty)
    // The plans' texts, each without the files its operators read through links.
    def withoutFiles(planText: String): JsonNode = {
      val plan = objectMapper.readTree(planText)
      plan.get("operators").elements().asScala.foreach { operator =>
        Option(operator.get("inputs")).foreach(_.asInstanceOf[ObjectNode].remove("files"))
      }
      plan
    }
    // A plan the editing compile makes names no location for its ports, and binds no
    // environment, so it is saved with those of the plan to run.
    val running = toRun.physicalPlan.get.operators.map(op => op.id -> op).toMap
    val located = edited.copy(physicalPlan =
      edited.physicalPlan.map(plan =>
        plan.copy(operators = plan.operators.map { op =>
          op.withStorageLocations(None)
            .withPythonEnvironment(running(op.id).pythonEnvironment)
            .withLocationPreference(running(op.id).locationPreference)
        })
      )
    )
    val (savedToRun, savedEdited) = (assertSavable(toRun), assertSavable(located))
    assert(savedToRun != savedEdited)
    assert(withoutFiles(savedToRun) == withoutFiles(savedEdited))
  }

  // -------------------- datasets and models a UDF names --------------------

  // A plan made to run pins every dataset and model version a UDF names and keeps only the
  // result on the operator; the editor's compile leaves the binding alone. These tests
  // stand in for the database with the fixture resolver, which knows two versions.

  private val datasetVersionPath = "/dataset/owner@x.com/sales/v1"
  private val modelVersionPath = "/model/owner@x.com/iris/v2"

  /**
    * The fixture resolver, recording every path it is asked for; it also refuses `refused`, as
    * for versions the plan's user may not read.
    */
  private class RecordingResolver(refused: Set[String] = Set.empty)
      extends RepositoryVersionResolver {
    val asked: mutable.ArrayBuffer[String] = mutable.ArrayBuffer.empty
    override def resolve(versionPath: String): InputVersion = {
      asked += versionPath
      if (refused.contains(versionPath)) throw new FileNotFoundException(versionPath)
      TestOperators.fixtureRepositoryResolver.resolve(versionPath)
    }
  }

  private def uiParameter(
      name: String,
      inputType: String,
      value: String,
      attributeType: AttributeType = AttributeType.STRING
  ): UiUDFParameter = {
    val parameter = new UiUDFParameter
    parameter.attribute = new Attribute(name, attributeType)
    parameter.inputType = inputType
    parameter.value = value
    parameter
  }

  private val sourceUdfCode =
    """from pytexera import *
      |
      |class GenerateOperator(UDFSourceOperator):
      |    def produce(self):
      |        yield {'a': 1}
      |""".stripMargin

  private val tupleUdfCode =
    """from pytexera import *
      |
      |class ProcessTupleOperator(UDFOperatorV2):
      |    def process_tuple(self, tuple_, port):
      |        yield tuple_
      |""".stripMargin

  /** A source UDF that names a dataset and a model version, and takes a plain count. */
  private def resourceSourceUdf(): PythonUDFSourceOpDescV2 = {
    val udf = new PythonUDFSourceOpDescV2
    udf.code = sourceUdfCode
    udf.columns = List(new Attribute("a", AttributeType.INTEGER))
    udf.uiParameters = List(
      uiParameter("DATA", "dataset", datasetVersionPath),
      uiParameter("MODEL", "model", modelVersionPath),
      uiParameter("count", "", "7", AttributeType.INTEGER)
    )
    udf
  }

  /** A UDF downstream of `resourceSourceUdf` that names the same dataset version. */
  private def resourceTupleUdf(): PythonUDFOpDescV2 = {
    val udf = new PythonUDFOpDescV2
    udf.code = tupleUdfCode
    udf.retainInputColumns = true
    udf.uiParameters = List(uiParameter("DATA", "dataset", datasetVersionPath))
    udf
  }

  private def resourcePlan(source: LogicalOp, downstream: LogicalOp): LogicalPlanPojo =
    pojo(
      List(source, downstream),
      List(
        LogicalLink(
          source.operatorIdentifier,
          PortIdentity(0),
          downstream.operatorIdentifier,
          PortIdentity(0)
        )
      )
    )

  private def physicalOpOf(result: WorkflowCompilationResult, op: LogicalOp): PhysicalOp =
    result.physicalPlan.get.getPhysicalOpsOfLogicalOp(op.operatorIdentifier).head

  private def pinnedTo(name: String, inputType: String, place: String): UiUDFParameter =
    uiParameter(name, inputType, place)

  // The two versions as the fixture resolver pins them.
  private val datasetVersion = InputVersion(datasetVersionPath, "datasets/1/1")
  private val modelVersion = InputVersion(modelVersionPath, "models/2/2")

  "WorkflowCompiler for a run" should
    "pin what each UDF names and keep only the result on the operator" in {
    val resolver = new RecordingResolver
    val source = resourceSourceUdf()
    val downstream = resourceTupleUdf()

    val result =
      runCompiler(repositories = resolver).compile(resourcePlan(source, downstream))

    // No operator of a plan made to run holds a binding for the engine to force.
    assert(result.physicalPlan.get.operators.forall(_.resourceBinding.isEmpty))
    val sourceOp = physicalOpOf(result, source)
    assert(sourceOp.inputs == OperatorInputs(versions = Seq(datasetVersion, modelVersion)))
    // The code names each version's place in the file space: the plan is made for no unit's
    // folder.
    assert(
      sourceOp.opExecInitInfo == OpExecWithCode(
        PythonUdfUiParameterInjector.inject(
          sourceUdfCode,
          List(
            pinnedTo("DATA", "dataset", "datasets/1/1"),
            pinnedTo("MODEL", "model", "models/2/2"),
            uiParameter("count", "", "7", AttributeType.INTEGER)
          )
        ),
        "python"
      )
    )
    val downstreamOp = physicalOpOf(result, downstream)
    assert(downstreamOp.inputs == OperatorInputs(versions = Seq(datasetVersion)))
    assert(
      downstreamOp.opExecInitInfo == OpExecWithCode(
        PythonUdfUiParameterInjector.inject(
          tupleUdfCode,
          List(pinnedTo("DATA", "dataset", "datasets/1/1"))
        ),
        "python"
      )
    )
    assert(
      resolver.asked.sorted == List(datasetVersionPath, datasetVersionPath, modelVersionPath)
    )
    // What the unit that runs the plan is to be given whole, each version once.
    assert(result.physicalPlan.get.inputVersions == Seq("datasets/1/1", "models/2/2"))
    assert(result.physicalPlan.get.inputPlaces.isEmpty)
    // Binding changes only the code and what the code reads: the schemas are those of the compile.
    assert(result.operatorIdToError.isEmpty)
    assert(
      result.operatorIdToOutputSchemas(downstream.operatorIdentifier).values.toList ==
        List(Some(Schema().add(new Attribute("a", AttributeType.INTEGER))))
    )
    assertSavable(result)
  }

  it should "leave an operator that names no dataset or model as it compiled" in {
    val resolver = new RecordingResolver
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)

    val result = runCompiler(repositories = resolver).compile(pojo(List(csv), List.empty))

    val op = physicalOpOf(result, csv)
    assert(op.inputs.versions.isEmpty && op.resourceBinding.isEmpty)
    // The file the scan reads is still what it reads.
    assert(op.inputs.files.nonEmpty)
    assert(result.physicalPlan.get.inputVersions.isEmpty)
    assert(op.opExecInitInfo.isInstanceOf[OpExecWithClassName])
    assert(resolver.asked.isEmpty)
    assertSavable(result)
  }

  it should "pin nothing for a plan that fails otherwise, binding only once the rest is valid" in {
    // Pinning is a database lookup per version, so a plan that could not run costs none: here
    // the UDF sits downstream of a Projection on a column its input does not have.
    val resolver = new RecordingResolver
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val badProjection = projectOp(List("DoesNotExist"))
    val downstream = resourceTupleUdf()

    val failure = runFailure(
      pojo(
        List(csv, badProjection, downstream),
        List(
          LogicalLink(
            csv.operatorIdentifier,
            PortIdentity(0),
            badProjection.operatorIdentifier,
            PortIdentity(0)
          ),
          LogicalLink(
            badProjection.operatorIdentifier,
            PortIdentity(0),
            downstream.operatorIdentifier,
            PortIdentity(0)
          )
        )
      ),
      runCompiler(repositories = resolver)
    )
    // Both schema errors, the Projection's own first: then the UDF's, whose input schema is not
    // available.
    assert(
      failure.operatorErrors.keys.toList ==
        List(badProjection.operatorIdentifier, downstream.operatorIdentifier)
    )
    val projectionError = failure.operatorErrors(badProjection.operatorIdentifier).message
    assert(projectionError.contains("DoesNotExist"), projectionError)
    assert(
      failure.operatorErrors(downstream.operatorIdentifier).message ==
        s"${classOf[SchemaNotAvailableException].getName}: schema is not available"
    )
    assert(resolver.asked.isEmpty)
  }

  it should "refuse a version the plan's user cannot read, as the error of the UDF naming it" in {
    val resolver = new RecordingResolver(refused = Set(modelVersionPath))
    val source = resourceSourceUdf()

    val failure =
      runFailure(
        resourcePlan(source, resourceTupleUdf()),
        runCompiler(repositories = resolver)
      )

    // Only the source names the model.
    val message = onlyErrorOf(failure, source)
    assert(message.startsWith(classOf[FileNotFoundException].getName), message)
    assert(message.contains(modelVersionPath), message)
    assert(failure.getMessage == messageListing(failure, 1, List(source)))
    assert(failure.getCause.isInstanceOf[FileNotFoundException], failure.getCause)
    assert(failure.getCause.toString == message)
  }

  it should "throw, as it is, a failure of the lookup that is no error of the UDF's" in {
    // A version that does not exist, or that the plan's user may not read, is the error of the
    // UDF naming it. A database that does not answer is not, whatever it fails with: the compile
    // fails with that failure itself, which names no operator, so it is not taken for the
    // user's mistake.
    Seq(
      new RuntimeException("the database did not answer"),
      new IllegalStateException("the connection pool is closed")
    ).foreach { fault =>
      val resolver: RepositoryVersionResolver = _ => throw fault

      val thrown = intercept[RuntimeException] {
        runCompiler(repositories = resolver)
          .compile(pojo(List(resourceSourceUdf()), List.empty))
      }

      assert(thrown eq fault, s"expected the resolver's own failure, got: $thrown")
    }
  }

  it should "bind every operator, failing with each refused version as its operator's error" in {
    // One refused version hides no other: each operator is bound by itself.
    val resolver = new RecordingResolver(refused = Set(datasetVersionPath))
    val source = resourceSourceUdf()
    val downstream = resourceTupleUdf()

    val failure =
      runFailure(resourcePlan(source, downstream), runCompiler(repositories = resolver))

    assert(failure.operatorErrors.keys.toList == List(source, downstream).map(_.operatorIdentifier))
    failure.operatorErrors.foreach {
      case (op, error) =>
        assert(error.`type` == COMPILATION_ERROR)
        assert(error.operatorId == op.id)
        assert(error.message.startsWith(classOf[FileNotFoundException].getName), error.message)
        assert(error.message.contains(datasetVersionPath), error.message)
    }
    // Each of the two asked for the version it names.
    assert(resolver.asked.count(_ == datasetVersionPath) == 2, resolver.asked)
    assert(failure.getMessage == messageListing(failure, 2, List(source, downstream)))
  }

  it should "look up no version for a workflow whose code names no dataset or model" in {
    // A UDF whose parameters are plain values names none, and neither does a scan.
    val plain = new PythonUDFSourceOpDescV2
    plain.code = sourceUdfCode
    plain.columns = List(new Attribute("a", AttributeType.INTEGER))
    plain.uiParameters = List(uiParameter("count", "", "7", AttributeType.INTEGER))
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val unasked: RepositoryVersionResolver = path => fail(s"asked to pin $path")

    val result = runCompiler(repositories = unasked).compile(pojo(List(plain, csv), List.empty))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(result.physicalPlan.get.operators.forall(_.inputs.versions.isEmpty))
    assertSavable(result)
  }

  it should "pin a version two operators name under two paths as each names it, to the one place" in {
    // A legacy path names the dataset without its kind: the resolver gives the version under
    // the path with the kind in front, so the plan holds one name for it.
    val legacyPath = "/owner@x.com/sales/v1"
    val resolver: RepositoryVersionResolver = {
      case `legacyPath` | `datasetVersionPath` => datasetVersion
      case other                               => throw new FileNotFoundException(other)
    }
    val source = resourceSourceUdf()
    source.uiParameters = List(uiParameter("DATA", "dataset", legacyPath))
    val downstream = resourceTupleUdf()

    val result =
      runCompiler(repositories = resolver).compile(resourcePlan(source, downstream))

    assert(physicalOpOf(result, source).inputs.versions == Seq(datasetVersion))
    assert(physicalOpOf(result, downstream).inputs.versions == Seq(datasetVersion))
    assert(result.physicalPlan.get.inputVersions == Seq("datasets/1/1"))
    assertSavable(result)
  }

  "WorkflowCompiler" should
    "leave a UDF's datasets and models to the plan made to run, when it compiles for editing" in {
    // The editor compiles on every edit, and pins nothing: no version is looked up, so none is
    // an error.
    val source = resourceSourceUdf()
    val downstream = resourceTupleUdf()

    val result = newCompiler().compile(resourcePlan(source, downstream))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val sourceOp = physicalOpOf(result, source)
    assert(sourceOp.resourceBinding.isDefined)
    assert(sourceOp.inputs.versions.isEmpty)
    assert(
      sourceOp.opExecInitInfo == OpExecWithCode(
        PythonUdfUiParameterInjector.inject(sourceUdfCode, source.uiParameters),
        "python"
      )
    )
    assert(physicalOpOf(result, downstream).resourceBinding.isDefined)
  }

  "WorkflowCompiler.bindResources" should
    "bind one operator exactly as a compile for a run binds it in its plan" in {
    // A change to an operator while its workflow is paused is bound this way, by itself.
    val resolver = new RecordingResolver
    val source = resourceSourceUdf()
    val unbound = physicalOpOf(newCompiler().compile(pojo(List(source), List.empty)), source)
    val toRun = runCompiler(repositories = resolver).compile(pojo(List(source), List.empty))
    assertSavable(toRun)
    val inPlan = physicalOpOf(toRun, source)

    val bound = WorkflowCompiler.bindResources(unbound, resolver)

    assert(bound.resourceBinding.isEmpty)
    assert(bound.opExecInitInfo == inPlan.opExecInitInfo)
    assert(bound.inputs.versions == Seq(datasetVersion, modelVersion))
    assert(bound.inputs == inPlan.inputs)
    // An operator with nothing to bind comes back as it is.
    assert(WorkflowCompiler.bindResources(bound, resolver) eq bound)
  }

  it should "keep what else an operator reads beside the versions it pins, and ask for nothing where there is nothing to pin" in {
    val source = resourceSourceUdf()
    val files = Seq(InputFile("dataset:///7/3/a.csv", "datasets/7/3/a.csv"))
    val unbound = physicalOpOf(newCompiler().compile(pojo(List(source), List.empty)), source)
      .withInputs(OperatorInputs(files = files))

    val bound = WorkflowCompiler.bindResources(unbound, new RecordingResolver)

    assert(bound.inputs == OperatorInputs(files, versions = Seq(datasetVersion, modelVersion)))
    // An operator that names none is asked nothing about.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val plain = physicalOpOf(newCompiler().compile(pojo(List(csv), List.empty)), csv)
    assert(WorkflowCompiler.bindResources(plain, path => fail(s"asked to pin $path")) eq plain)
  }

  // -------------------- Python environments --------------------

  // A plan made to run binds every operator that runs Python to an environment version and its
  // builds: the one its user picked, else the one that comes with Texera it needs, else
  // Default's. The editor's compile leaves what each asked for. These tests stand in for the
  // user's environments with the fixtures' (TestOperators.fixtureEnvironment).

  // An environment picked that no one may use, and one whose build failed.
  private val nobodys = 99
  private val unbuilt = 98

  /** The fixtures' environments, recording every request it is asked to bind. */
  it should "have an operator whose version runs its GPU build run on the unit's nodes with a GPU" in {
    // Environment 12 runs its GPU build, as a version made for GPUs does on a unit with a GPU.
    val environments = new PythonEnvironmentResolver {
      override def resolve(requested: PythonEnvironmentRef.Requested): BoundEnvironment =
        TestOperators.fixtureEnvironment(requested)
      override def onGpu(environment: BoundEnvironment): Boolean = environment.rid == 12
    }
    val source = udfIn(None)
    val onGpu = tupleUdfIn(Some(12), workers = 2)
    val onCpu = tupleUdfIn(None)

    val result = runCompiler(environments = environments).compile(
      pojo(List(source, onGpu, onCpu), chain(source, onGpu, onCpu))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(physicalOpOf(result, onGpu).locationPreference.contains(OnRole("gpu")))
    assert(physicalOpOf(result, onGpu).suggestedWorkerNum.contains(2))
    assert(physicalOpOf(result, onCpu).locationPreference.isEmpty)
    assert(physicalOpOf(result, source).locationPreference.isEmpty)
    // The plan is saved with the role.
    assertSavable(result)
  }

  private class RecordingEnvironments extends PythonEnvironmentResolver {
    val asked: mutable.ArrayBuffer[PythonEnvironmentRef.Requested] = mutable.ArrayBuffer.empty
    override def resolve(requested: PythonEnvironmentRef.Requested): BoundEnvironment = {
      asked += requested
      requested.picked match {
        case Some(`nobodys`) => throw PythonEnvironmentNotResolved.noSuchPicked(nobodys)
        case Some(`unbuilt`) =>
          throw PythonEnvironmentNotResolved.notBuilt(
            "nlp, version 2",
            "nosuchpackage was not found in the package registry."
          )
        case _ => TestOperators.fixtureEnvironment(requested)
      }
    }
  }

  /** A source UDF that runs in the environment `picked` for it, or in Default's. */
  private def udfIn(picked: Option[Int], workers: Int = 1): PythonUDFSourceOpDescV2 = {
    val udf = new PythonUDFSourceOpDescV2
    udf.code = sourceUdfCode
    udf.columns = List(new Attribute("a", AttributeType.INTEGER))
    udf.workers = workers
    picked.foreach(rid => udf.environment = rid)
    udf
  }

  /** A UDF, for downstream of a source, that runs in the environment `picked` for it, or Default's. */
  private def tupleUdfIn(picked: Option[Int], workers: Int = 1): PythonUDFOpDescV2 = {
    val udf = new PythonUDFOpDescV2
    udf.code = tupleUdfCode
    udf.retainInputColumns = true
    udf.workers = workers
    picked.foreach(rid => udf.environment = rid)
    udf
  }

  private def environmentOf(result: WorkflowCompilationResult, op: LogicalOp) =
    physicalOpOf(result, op).pythonEnvironment

  /** What an operator asking for `requested` is bound to by the fixtures. */
  private def boundBy(requested: PythonEnvironmentRef.Requested): PythonEnvironmentRef =
    PythonEnvironmentRef.Bound(TestOperators.fixtureEnvironment(requested), requested)

  "WorkflowCompiler for a run" should
    "bind every operator that runs Python to a version and its builds, asking for each request once" in {
    val environments = new RecordingEnvironments
    val picked = PythonEnvironmentRef.Requested(picked = Some(12))
    val source = udfIn(Some(12))
    val downstream = tupleUdfIn(Some(12), workers = 3)
    val plain = tupleUdfIn(None)
    val limit = limitOp(5)

    val result = runCompiler(environments = environments).compile(
      pojo(List(source, downstream, plain, limit), chain(source, downstream, plain, limit))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(environmentOf(result, source) == boundBy(picked))
    assert(environmentOf(result, downstream) == boundBy(picked))
    // An operator that asks for nothing runs in Default's newest version.
    assert(environmentOf(result, plain) == boundBy(PythonEnvironmentRef.Default))
    // One that runs no Python is bound to nothing.
    assert(environmentOf(result, limit) == PythonEnvironmentRef.Default)
    assert(environments.asked.sortBy(_.picked) == List(PythonEnvironmentRef.Default, picked))
    // Every node of a unit makes the environments of the workers it runs ready, so each
    // operator keeps its own preference.
    assert(physicalOpOf(result, source).locationPreference.isEmpty)
    val parallel = physicalOpOf(result, downstream)
    assert(parallel.locationPreference.isEmpty)
    assert(parallel.parallelizable && parallel.suggestedWorkerNum.contains(3))
    assert(physicalOpOf(result, limit).locationPreference.isEmpty)
    // The plan is saved with each version's builds.
    val saved = assertSavable(result)
    assert(saved.contains(TestOperators.fixtureDefaultBuild.key))
  }

  it should "ask for the environment an operator needs, with the one its user picked" in {
    val environments = new RecordingEnvironments
    val chart = new BarChartOpDesc
    chart.value = "a"
    chart.fields = "a"
    val source = udfIn(None)

    val asked = runCompiler(environments = environments).compile(
      pojo(List(source, chart), chain(source, chart))
    )

    val needed = PythonEnvironmentRef.Requested(required = Some(BuiltinEnvironments.Plotting))
    assert(environmentOf(asked, chart) == boundBy(needed))
    chart.environment = 12
    val pickedToo = runCompiler(environments = environments).compile(
      pojo(List(source, chart), chain(source, chart))
    )
    assert(
      environmentOf(pickedToo, chart) ==
        boundBy(PythonEnvironmentRef.Requested(Some(12), Some(BuiltinEnvironments.Plotting)))
    )
  }

  it should "report an environment an operator cannot run in as the error of each operator asking for it" in {
    val environments = new RecordingEnvironments
    val source = udfIn(None)
    val missing = tupleUdfIn(Some(nobodys))
    val alsoMissing = tupleUdfIn(Some(nobodys))

    val failure = runFailure(
      pojo(List(source, missing, alsoMissing), chain(source, missing, alsoMissing)),
      runCompiler(environments = environments)
    )

    assert(
      failure.operatorErrors.keys.toList == List(missing, alsoMissing).map(_.operatorIdentifier)
    )
    failure.operatorErrors.foreach {
      case (op, error) =>
        assert(error.`type` == COMPILATION_ERROR)
        assert(error.operatorId == op.id)
        assert(
          error.message == s"${classOf[PythonEnvironmentNotResolved].getName}: The environment " +
            s"picked for this operator (id $nobodys) is not one you can use: it was removed, or it " +
            "is someone else's and is not shared with you. Pick another, or none."
        )
    }
    assert(failure.getCause.isInstanceOf[PythonEnvironmentNotResolved], failure.getCause)
    assert(failure.getMessage == messageListing(failure, 2, List(missing, alsoMissing)))
    // Asked once, although two operators ask for it.
    assert(
      environments.asked.sortBy(_.picked) ==
        List(PythonEnvironmentRef.Default, PythonEnvironmentRef.Requested(picked = Some(nobodys)))
    )
  }

  it should "report a build that failed on the operator, with the builder's reason" in {
    val udf = udfIn(Some(unbuilt))

    val message = onlyErrorOf(
      runFailure(
        pojo(List(udf), List.empty),
        runCompiler(environments = new RecordingEnvironments)
      ),
      udf
    )

    assert(
      message == s"${classOf[PythonEnvironmentNotResolved].getName}: nlp, version 2 could not be " +
        "built: nosuchpackage was not found in the package registry."
    )
  }

  it should "bind no environment for a plan that fails otherwise" in {
    // Binding is a database lookup per request, and may make builds, so a plan that could not
    // run costs none.
    val environments = new RecordingEnvironments
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val badProjection = projectOp(List("DoesNotExist"))
    val downstream = tupleUdfIn(Some(nobodys))

    val failure = runFailure(
      pojo(List(csv, badProjection, downstream), chain(csv, badProjection, downstream)),
      runCompiler(environments = environments)
    )

    assert(environments.asked.isEmpty)
    val udfError = failure.operatorErrors(downstream.operatorIdentifier).message
    assert(!udfError.contains(s"id $nobodys"), udfError)
  }

  it should "report an environment that cannot be used and a refused dataset together, each on its UDF" in {
    val refusing = new RecordingResolver(refused = Set(datasetVersionPath))
    val source = udfIn(Some(nobodys))
    val downstream = resourceTupleUdf()
    val compiler =
      runCompiler(repositories = refusing, environments = new RecordingEnvironments)

    val failure = runFailure(resourcePlan(source, downstream), compiler)

    assert(failure.operatorErrors.keys.toList == List(source, downstream).map(_.operatorIdentifier))
    assert(failure.operatorErrors(source.operatorIdentifier).message.contains(s"id $nobodys"))
    assert(
      failure
        .operatorErrors(downstream.operatorIdentifier)
        .message
        .startsWith(classOf[FileNotFoundException].getName)
    )
  }

  it should "throw, as it is, a failure to bind an environment that is no error of the operator's" in {
    // An environment its user may not use, or whose build failed, is the error of the operator
    // asking for it. A database that does not answer is not.
    val fault = new RuntimeException("the database did not answer")

    val thrown = intercept[RuntimeException] {
      runCompiler(environments = _ => throw fault)
        .compile(pojo(List(udfIn(Some(12))), List.empty))
    }

    assert(thrown eq fault, s"expected the resolver's own failure, got: $thrown")
  }

  "WorkflowCompiler" should
    "leave the environment an operator asks for to the plan made to run, when it compiles for editing" in {
    // The editor compiles on every edit, and binds no environment: even one its user may not
    // use is no error there.
    val udf = udfIn(Some(nobodys), workers = 2)

    val result = newCompiler().compile(pojo(List(udf), List.empty))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(environmentOf(result, udf) == PythonEnvironmentRef.Requested(picked = Some(nobodys)))
    assert(physicalOpOf(result, udf).locationPreference.isEmpty)
  }

  // -------------------- the site's settings --------------------

  // Every compile, whatever it is for, gives each CSV scan the site's CSV column limit: the
  // scan's schema is inferred under it, and the plan hands it to the scan's executor, so what
  // runs the plan asks the site nothing. The scans here read country_sales_small.csv, which has
  // 14 columns.

  /** The site's settings with a CSV column limit of `maxColumns`. */
  private def allowing(maxColumns: Int): CompileSettings =
    CompileSettings.Default.copy(csvParserMaxColumns = maxColumns)

  "WorkflowCompiler" should
    "give each CSV scan the column limit of its settings, whatever it compiles for" in {
    compilersForBoth(settings = allowing(77)).foreach {
      case (purpose, compiler) =>
        val first = csvOp(TestOperators.CountrySalesSmallCsvPath)
        val second = csvOp(TestOperators.CountrySalesSmallCsvPath)

        val result = compiler.compile(pojo(List(first, second), List.empty))

        withClue(s"$purpose: ") {
          assert(result.operatorIdToError.isEmpty, s"unexpected: ${result.operatorIdToError}")
          assert(inputsOf(result, first).csvParserMaxColumns.contains(77))
          assert(inputsOf(result, second).csvParserMaxColumns.contains(77))
        }
    }
  }

  it should "report a CSV file with more columns than that limit on its scan, whatever it compiles for" in {
    val overflow = "java.lang.RuntimeException: Max columns of 13 exceeded."
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val plan = pojo(List(scan), List.empty)

    val edited = newCompiler(settings = allowing(13)).compile(plan)

    assert(edited.physicalPlan.isEmpty)
    assert(onlyErrorOf(edited, scan) == overflow)
    assert(onlyErrorOf(runFailure(plan, runCompiler(settings = allowing(13))), scan) == overflow)
    // At the file's own 14 columns, the same plan compiles.
    compilersForBoth(settings = allowing(14)).foreach {
      case (purpose, compiler) =>
        val result = compiler.compile(plan)
        assert(result.operatorIdToError.isEmpty, s"$purpose: ${result.operatorIdToError}")
    }
  }

  it should "make a plan whose CSV scan's executor reads its file, with no setting to ask for" in {
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val result = runCompiler(settings = allowing(14)).compile(pojo(List(scan), List.empty))
    assertSavable(result)

    val exec = executorOf(result, scan).asInstanceOf[SourceOperatorExecutor]
    exec.open()
    val rows =
      try exec.produceTuple().toList
      finally exec.close()

    assert(rows.nonEmpty)
    assert(rows.forall(_.getFields.size == 14))
  }

  // -------------------- the files a plan reads --------------------

  // A compile for a run says where in the file space the file each scan source reads is, once
  // its resolver has resolved it for the plan's user. The place is among what the plan says
  // the scan reads, which the scan's executor is handed beside its descriptor; the unit that
  // runs the plan is given the file at that place. The editor's compile locates no file.

  /** A locator that locates nothing, for a compile that must ask where no file is. */
  private val locatesNothing: InputFileLocator = file => fail(s"asked to locate $file")

  "WorkflowCompiler" should
    "say where in the file space the file of every scan source of a plan made to run is" in {
    val small = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val medium = csvOp(TestOperators.CountrySalesMediumCsvPath)
    val again = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val keyword = TestOperators.keywordSearchOpDesc("Region", "Asia")
    val located = scala.collection.mutable.ArrayBuffer.empty[java.net.URI]
    val locator: InputFileLocator = file => {
      located += file
      FixtureInputs.locator.locate(file)
    }

    val result = runCompiler(locator = locator).compile(
      pojo(List(small, medium, again, keyword), List(linked(small, keyword)))
    )

    val smallUri = TestOperators.localFileUri(TestOperators.CountrySalesSmallCsvPath)
    val mediumUri = TestOperators.localFileUri(TestOperators.CountrySalesMediumCsvPath)
    // Each scan's file is located, as its resolver resolved it: two scans of one file ask twice.
    assert(located.toList == List(smallUri, mediumUri, smallUri))
    Seq(small, medium, again).zip(located).foreach {
      case (scan, file) =>
        // The executor asks for its file by the name its descriptor knows it by, and the plan
        // gives the file's place under that name.
        assert(scan.fileName.contains(file.toASCIIString))
        assert(
          inputsOf(result, scan).files ==
            Seq(InputFile(file.toASCIIString, place = FixtureInputs.locator.locate(file)))
        )
    }
    // An operator that reads nothing from outside the run reads no file.
    assert(inputsOf(result, keyword) == OperatorInputs.defaultInstance)
    assertSavable(result)
    // What the unit that runs the plan has to be given: two scans of one file read one place.
    assert(
      result.physicalPlan.get.inputPlaces ==
        Seq(mediumUri, smallUri).map(FixtureInputs.locator.locate).sorted
    )
  }

  it should "make a plan that holds a file's place in what its operator reads alone, and nothing that opens the file" in {
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val place = FixtureInputs.placeOf(Paths.get(TestOperators.CountrySalesSmallCsvPath))

    val result = runCompiler().compile(pojo(List(scan), List.empty))
    val saved = assertSavable(result)

    assert(inputsOf(result, scan).files.map(_.place) == Seq(place))
    // No descriptor holds the place: neither the operator's nor the one its executor is built
    // from.
    assert(!objectMapper.writeValueAsString(scan).contains(place))
    assert(!executorInit(result, scan)._2.contains(place))
    // The plan's text holds it once, in the scan's block, and holds no link to the file and no
    // secret: the file is read in the unit's own folder, where only what the unit was given is.
    assert(saved.split(java.util.regex.Pattern.quote(place), -1).length == 2)
    Seq("\"url\"", "expiresAtMs", "physicalAddress", "X-Amz", "s3://").foreach { leftover =>
      assert(!saved.contains(leftover), s"the plan's text holds $leftover")
    }
  }

  it should "give no file for the editor's compile, which makes no plan to run" in {
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)

    val result = newCompiler().compile(pojo(List(scan), List.empty))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(inputsOf(result, scan).files.isEmpty)
  }

  it should "locate no file its user may not read, and fail the plan with the scan's error" in {
    // The resolver decides what the plan's user may read. A name it refuses is never handed to
    // the locator, whatever the name is: here a URI of the request's own making.
    val refusing: ScanFileResolver = fileName => throw new FileNotFoundException(fileName)
    val scan = csvOp("dataset:///13/1/secret.csv")

    val failure = runFailure(
      pojo(List(scan), List.empty),
      runCompiler(fileResolver = refusing, locator = locatesNothing)
    )

    assert(onlyErrorOf(failure, scan).startsWith(classOf[FileNotFoundException].getName))
  }

  it should "report a file the locator does not find as its scan's error, in a plan made to run" in {
    val scan = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val notFound = new FileNotFoundException("the version holds no such file")
    val plan = pojo(List(scan), List.empty)

    val missesIt: InputFileLocator = _ => throw notFound

    val failure = runFailure(plan, runCompiler(locator = missesIt))

    assert(onlyErrorOf(failure, scan) == notFound.toString)
    assert(failure.getCause eq notFound)
    // The editing compile, which locates nothing, has no such error.
    assert(newCompiler().compile(plan).operatorIdToError.isEmpty)
  }

  it should "throw, as it is, a failure to resolve or locate a file that is no error of the scan's" in {
    // A file that does not exist, or that the plan's user may not read, is the error of the scan
    // naming it. A database that does not answer, or a file space that is not there, is not: the
    // compile fails with that failure itself, which names no operator, so it is not taken for the
    // user's mistake.
    val fault = new IllegalStateException("datasets/7/3 is not in the file space")
    def plan() = pojo(List(csvOp(TestOperators.CountrySalesSmallCsvPath)), List.empty)

    compilersForBoth(fileResolver = _ => throw fault).foreach {
      case (purpose, compiler) =>
        val unresolved = intercept[IllegalStateException](compiler.compile(plan()))
        assert(unresolved eq fault, s"$purpose: expected the resolver's own failure")
    }
    val unlocated = intercept[IllegalStateException] {
      runCompiler(locator = _ => throw fault).compile(plan())
    }
    assert(unlocated eq fault, s"expected the locator's own failure, got: $unlocated")
  }

  // -------------------- the files a plan lists --------------------

  // A compile for a run lists the dataset version of each File Lister, for the plan's user,
  // and gives each File Scan From Input the files listed upstream of it, at the places their
  // listings give. The listing is what the plan says the File Lister reads, and the files what
  // it says the File Scan From Input reads, which reads no file but those. The editor's compile
  // lists nothing. The File Listers here list the fixture dataset version unless a case gives
  // another lister.

  private def fileListerOp(
      versionPath: String = FixtureInputs.datasetVersionPath
  ): FileListerSourceOpDesc = {
    val op = new FileListerSourceOpDesc()
    op.datasetVersionPath = versionPath
    op
  }

  /** The files of the fixture dataset version, by their logical paths, as it lists them. */
  private val fixtureFiles: List[String] = FixtureInputs.datasetFiles.map {
    case (file, _) => s"${FixtureInputs.datasetVersionPath}/$file"
  }.toList

  /** The listing the plan of `result` gives the executor of `fileLister`. */
  private def listingOf(
      result: WorkflowCompilationResult,
      fileLister: LogicalOp
  ): Option[Seq[String]] =
    inputsOf(result, fileLister).listing.map(_.files)

  /**
    * A lister of `versions`, each a version path with the files it holds: by its path within
    * the version, a file on the local disk whose bytes are the file's. The listing gives the
    * file the place the fixture gives that local file, so an executor on the fixture's unit
    * reads what this lists.
    */
  private def listerOfLocalFiles(
      versions: Map[String, Seq[(String, String)]]
  ): DatasetVersionLister =
    (versionPath, atMost) =>
      versions
        .getOrElse(versionPath, throw new FileNotFoundException(versionPath))
        .take(atMost)
        .map {
          case (file, localPath) =>
            ListedFile(s"$versionPath/$file", FixtureInputs.placeOf(Paths.get(localPath)))
        }

  /** A lister that lists nothing, for a compile that must ask for no listing. */
  private val listsNothing: DatasetVersionLister =
    (versionPath, _) => fail(s"asked to list $versionPath")

  private val noFileListerUpstream =
    "java.lang.IllegalArgumentException: File Scan From Input reads only the files a File " +
      "Lister upstream of it lists. Link a File Lister to its input, directly or through other " +
      "operators."

  "WorkflowCompiler" should
    "list the version of each File Lister of a plan made to run, and give the files to the File Scan From Input below it" in {
    val lister = fileListerOp()
    val scan = new FileScanOpDesc()

    val result = runCompiler().compile(
      pojo(List(lister, scan), List(linked(lister, scan)))
    )

    // The File Lister's executor is handed the listing, and lists nothing itself.
    assert(listingOf(result, lister).contains(fixtureFiles))
    // The File Scan From Input is given a file under each name the File Lister outputs, at the
    // place its listing gives. Each file is read by the operator that is sent its name, and by
    // no other.
    assert(inputsOf(result, scan).files.map(_.name) == fixtureFiles)
    assert(
      inputsOf(result, scan).files.map(_.place) ==
        FixtureInputs.lister.list(FixtureInputs.datasetVersionPath, 10).map(_.place)
    )
    assert(inputsOf(result, scan).listing.isEmpty)
    assert(inputsOf(result, lister).files.isEmpty)
    assertSavable(result)
  }

  it should "make a plan whose executors list the version and read its files, with nothing to ask" in {
    val lister = fileListerOp()
    val scan = new FileScanOpDesc()
    scan.outputFileName = true
    val result = runCompiler().compile(
      pojo(List(lister, scan), List(linked(lister, scan)))
    )

    // As a worker runs them: what the File Lister outputs is what the File Scan From Input is
    // sent.
    val listed = executorOf(result, lister)
      .asInstanceOf[SourceOperatorExecutor]
      .produceTuple()
      .map(_.getFields.head.asInstanceOf[String])
      .toList
    val fileNames = Schema().add(new Attribute("filename", AttributeType.STRING))
    val scanner = executorOf(result, scan)
    val rows = listed.flatMap { fileName =>
      scanner.processTuple(Tuple(fileNames, Array[Any](fileName)), 0).map(_.getFields.toList)
    }

    assert(listed == fixtureFiles)
    // Each line of each file, beside the name the File Lister gave the file.
    assert(
      rows == (1 to 10).map(n => List(fixtureFiles.head, s"line$n")) ++
        (1 to 10).map(n => List(fixtureFiles.last, n.toString))
    )
  }

  it should "give a File Scan From Input the files of every File Lister upstream of it, through the operators between" in {
    // lines ─▶ udf ─▶ union ◀─ numbers        union ─▶ scan
    val versions = Map(
      "/dataset/owner@x.com/lines/v1" -> Seq("line_numbers.txt" -> TestOperators.TestTextFilePath),
      "/dataset/owner@x.com/numbers/v3" -> Seq("numbers.txt" -> TestOperators.TestNumbersFilePath)
    )
    val lines = fileListerOp("/dataset/owner@x.com/lines/v1")
    val numbers = fileListerOp("/dataset/owner@x.com/numbers/v3")
    val udf = TestOperators.pythonOpDesc()
    val union = new UnionOpDesc()
    val scan = new FileScanOpDesc()
    // A File Scan From Input that only the lines reach.
    val linesOnly = new FileScanOpDesc()

    val result = runCompiler(lister = listerOfLocalFiles(versions)).compile(
      pojo(
        List(lines, numbers, udf, union, scan, linesOnly),
        List(
          linked(lines, udf),
          linked(udf, union),
          linked(numbers, union),
          linked(union, scan),
          linked(udf, linesOnly)
        )
      )
    )

    assert(
      inputsOf(result, scan).files.map(_.name) == Seq(
        "/dataset/owner@x.com/lines/v1/line_numbers.txt",
        "/dataset/owner@x.com/numbers/v3/numbers.txt"
      )
    )
    assert(
      inputsOf(result, linesOnly).files.map(_.name) ==
        Seq("/dataset/owner@x.com/lines/v1/line_numbers.txt")
    )
    assertSavable(result)
  }

  it should "hand each executor what its operator reads beside a descriptor that holds none of it" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val lister = fileListerOp()
    val scan = new FileScanOpDesc()
    val operators = List(lister, scan, csv)
    val written = operators.map(objectMapper.valueToTree[ObjectNode])

    val result = runCompiler().compile(
      pojo(operators, List(linked(lister, scan)))
    )

    assert(inputsOf(result, csv).files.map(_.name) == Seq(csv.fileName.get))
    assert(inputsOf(result, csv).csvParserMaxColumns.isDefined)
    assert(listingOf(result, lister).contains(fixtureFiles))
    assert(inputsOf(result, scan).files.map(_.name) == fixtureFiles)
    // The descriptor each executor is built from is the operator as it was written, the file a
    // scan source names resolved: a place, a listing and a limit are the plan's to hold.
    written.last.put("fileName", csv.fileName.get)
    assert(
      operators.map(op => objectMapper.readTree(executorInit(result, op)._2)) == written
    )
    assertSavable(result)
  }

  it should "list nothing, and give no file, for the editor's compile, which makes no plan to run" in {
    val lister = fileListerOp()
    val scan = new FileScanOpDesc()

    val result = newCompiler().compile(pojo(List(lister, scan), List(linked(lister, scan))))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(inputsOf(result, lister) == OperatorInputs.defaultInstance)
    assert(inputsOf(result, scan) == OperatorInputs.defaultInstance)
  }

  it should "report a File Scan From Input that no File Lister is upstream of, whatever it compiles for" in {
    def plan(): (LogicalPlanPojo, LogicalOp) = {
      // The names come from a Text Input, as a path typed by hand; a File Lister is in the
      // plan, and reaches another File Scan From Input.
      val names = textInputOp(fixtureFiles.head)
      val unlisted = new FileScanOpDesc()
      val lister = fileListerOp()
      val listed = new FileScanOpDesc()
      (
        pojo(
          List(names, unlisted, lister, listed),
          List(linked(names, unlisted), linked(lister, listed))
        ),
        unlisted
      )
    }

    val (edited, editedScan) = plan()
    val result = newCompiler().compile(edited)
    assert(result.physicalPlan.isEmpty)
    assert(onlyErrorOf(result, editedScan) == noFileListerUpstream)

    val (run, runScan) = plan()
    assert(onlyErrorOf(runFailure(run), runScan) == noFileListerUpstream)
  }

  it should "report a File Lister with no dataset version chosen, whatever it compiles for" in {
    val noVersion = "java.lang.IllegalArgumentException: No dataset version selected. Please " +
      "select one in the 'Dataset' field in the right panel."
    def plan(): (LogicalPlanPojo, LogicalOp) = {
      val lister = new FileListerSourceOpDesc()
      val scan = new FileScanOpDesc()
      (pojo(List(lister, scan), List(linked(lister, scan))), lister)
    }

    val (edited, editedLister) = plan()
    assert(onlyErrorOf(newCompiler().compile(edited), editedLister) == noVersion)

    val (run, runLister) = plan()
    val failure = runFailure(run, runCompiler(lister = listsNothing, locator = locatesNothing))
    assert(onlyErrorOf(failure, runLister) == noVersion)
  }

  it should "report a version that is not there, or that the plan's user may not read, on its File Lister" in {
    val versionPath = "/dataset/another@x.com/secrets/v1"
    val lister = fileListerOp(versionPath)
    val scan = new FileScanOpDesc()
    val plan = pojo(List(lister, scan), List(linked(lister, scan)))

    // The fixture lister refuses every version but its own, as a user's lister refuses one that
    // does not exist or that the user may not read.
    val failure = runFailure(plan)

    assert(
      onlyErrorOf(failure, lister) == s"java.lang.IllegalArgumentException: Dataset version " +
        s"$versionPath was not found: it does not exist, or you do not have access to it."
    )
    assert(failure.getCause.getCause.isInstanceOf[FileNotFoundException])
    // The editing compile, which lists nothing, has no such error.
    assert(newCompiler().compile(plan).operatorIdToError.isEmpty)
  }

  it should "report a File Lister whose version holds more files than the settings allow a plan to list" in {
    def listing(atMost: Int): CompileSettings =
      CompileSettings.Default.copy(maxListedFiles = atMost)
    val lister = fileListerOp()
    val plan = pojo(List(lister), List.empty)

    // The fixture version holds two files.
    val failure = runFailure(plan, runCompiler(settings = listing(1)))

    assert(
      onlyErrorOf(failure, lister) == "java.lang.IllegalArgumentException: Dataset version " +
        s"${FixtureInputs.datasetVersionPath} holds more files than the 1 a File Lister " +
        "can list."
    )
    // At the two it holds, the same plan compiles; and the editing compile lists nothing to
    // count.
    assert(listingOf(runCompiler(settings = listing(2)).compile(plan), lister).nonEmpty)
    assert(newCompiler(settings = listing(1)).compile(plan).operatorIdToError.isEmpty)
  }

  it should "report a File Scan From Input below more listed files than the settings allow it to read" in {
    val versions = Map(
      "/dataset/owner@x.com/lines/v1" -> Seq(
        "line_numbers.txt" -> TestOperators.TestTextFilePath,
        "crlf.txt" -> TestOperators.TestCRLFTextFilePath
      ),
      "/dataset/owner@x.com/numbers/v3" -> Seq("numbers.txt" -> TestOperators.TestNumbersFilePath)
    )
    def compilerOf(maxListedFiles: Int): WorkflowCompiler =
      runCompiler(
        lister = listerOfLocalFiles(versions),
        settings = CompileSettings.Default.copy(maxListedFiles = maxListedFiles)
      )
    val lines = fileListerOp("/dataset/owner@x.com/lines/v1")
    val numbers = fileListerOp("/dataset/owner@x.com/numbers/v3")
    val scan = new FileScanOpDesc()
    val plan =
      pojo(List(lines, numbers, scan), List(linked(lines, scan), linked(numbers, scan)))

    // Neither version holds more than two files; the two hold three between them.
    val failure = runFailure(plan, compilerOf(2))

    assert(
      onlyErrorOf(failure, scan) == "java.lang.IllegalArgumentException: The File Listers " +
        "upstream of File Scan From Input list 3 files, and it can read at most 2."
    )
    assert(inputsOf(compilerOf(3).compile(plan), scan).files.size == 3)
  }

  it should "list and save as many files as a deployment allows a plan by default, each with its place" in {
    val versionPath = "/dataset/owner@x.com/archive/v1"
    def versionOf(files: Int): DatasetVersionLister =
      (_, atMost) =>
        (1 to files).take(atMost).map { i =>
          ListedFile(f"$versionPath/part-$i%05d.csv", f"datasets/21/1/part-$i%05d.csv")
        }
    def compilerOf(files: Int): WorkflowCompiler =
      runCompiler(
        lister = versionOf(files),
        locator = locatesNothing,
        settings = CompileSettings.Default.copy(maxListedFiles = 10000)
      )
    val lister = fileListerOp(versionPath)
    val scan = new FileScanOpDesc()
    val plan = pojo(List(lister, scan), List(linked(lister, scan)))

    val result = compilerOf(10000).compile(plan)

    assert(listingOf(result, lister).exists(_.size == 10000))
    assert(inputsOf(result, scan).files.size == 10000)
    assertSavable(result)
    // The unit that runs the plan is given each of them.
    assert(result.physicalPlan.get.inputPlaces.size == 10000)
    // One file more is one too many.
    val failure = runFailure(plan, compilerOf(10001))
    assert(onlyErrorOf(failure, lister).contains(s"$versionPath holds more files than the 10000"))
  }

  it should "throw, as it is, a failure to list a version that is no operator's error" in {
    // A version that does not exist, or that the plan's user may not read, is the error of the
    // File Lister naming it. A database or a storage that does not answer is not: the compile
    // fails with that failure itself, which names no operator.
    val fault = new java.io.IOException("the storage did not answer")
    def plan() = {
      val lister = fileListerOp()
      val scan = new FileScanOpDesc()
      pojo(List(lister, scan), List(linked(lister, scan)))
    }

    val unlisted = intercept[java.io.IOException] {
      runCompiler(lister = (_, _) => throw fault).compile(plan())
    }
    assert(unlisted eq fault, s"expected the lister's own failure, got: $unlisted")
    // The editing compile lists nothing, so it meets no such failure.
    assert(newCompiler().compile(plan()).operatorIdToError.isEmpty)
  }

  // -------------------- a plan made to run, saved and read back --------------------

  // Each compile for a run above saves its plan too (assertSavable); these cover more operators.

  "A plan made to run" should "save and read back for each operator TestOperators builds" in {
    def csv() = TestOperators.smallCsvScanOpDesc()
    def alone(op: LogicalOp) = pojo(List(op), List.empty)
    def after(upstream: LogicalOp, op: LogicalOp) =
      pojo(List(upstream, op), List(linked(upstream, op)))
    val (build, probe, join) = (csv(), csv(), TestOperators.joinOpDesc("Region", "Region"))
    // AsterixDB's source is left out: compiling it reads its schema from a live AsterixDB server.
    val workflows = List(
      "CSV scan" -> alone(csv()),
      "headerless CSV scan" -> alone(TestOperators.headerlessSmallCsvScanOpDesc()),
      "multi-line CSV scan" -> alone(TestOperators.headerlessSmallMultiLineDataCsvScanOpDesc()),
      "medium CSV scan" -> alone(TestOperators.mediumCsvScanOpDesc()),
      "JSONL scan" -> alone(TestOperators.smallJSONLScanOpDesc()),
      "flattened JSONL scan" -> alone(TestOperators.mediumFlattenJSONLScanOpDesc()),
      "Python source UDF" -> alone(TestOperators.pythonSourceOpDesc(3)),
      "slow Python source UDF" -> alone(TestOperators.slowRegionSourceOpDesc(3, 0.5)),
      "keyword search" -> after(csv(), TestOperators.keywordSearchOpDesc("Region", "Asia")),
      "aggregate" -> after(
        csv(),
        TestOperators.aggregateAndGroupByDesc("Units Sold", AggregationFunction.SUM, List("Region"))
      ),
      "Python UDF" -> after(csv(), TestOperators.pythonOpDesc()),
      "hash join" -> pojo(
        List(build, probe, join),
        List(linked(build, join), linked(probe, join, toPort = 1))
      )
    )
    workflows.foreach {
      case (name, workflow) =>
        withClue(s"$name: ") {
          assertSavable(runCompiler().compile(workflow))
        }
    }
  }

  it should "save and read back for a loop, and for more operators than a small set holds" in {
    val (src, start, project, end) =
      (textInputOp("0\n1"), loopStartOp(), projectOp(List("line")), loopEndOp())
    val loop = runCompiler().compile(
      pojo(List(src, start, project, end), chain(src, start, project, end))
    )
    assert(loop.physicalPlan.get.operators.exists(_.isLoopStart))
    assert(loop.physicalPlan.get.operators.exists(_.requiresMaterializedExecution))
    assertSavable(loop)

    val ops = List(
      csvOp(TestOperators.CountrySalesSmallCsvPath),
      projectOp(List("Region", "Total Profit")),
      limitOp(10),
      filterOp(new FilterPredicate("Total Profit", ComparisonType.GREATER_THAN, "10000")),
      filterOp(new FilterPredicate("Region", ComparisonType.NOT_EQUAL_TO, "JPN")),
      limitOp(5)
    )
    val longChain =
      runCompiler().compile(pojo(ops, chain(ops: _*)))
    assert(longChain.physicalPlan.get.operators.size > 4)
    assertSavable(longChain)
  }

  it should "save as the same text each time a workflow of more operators than a small set holds compiles" in {
    val ops = List(
      csvOp(TestOperators.CountrySalesSmallCsvPath),
      projectOp(List("Region", "Total Profit")),
      limitOp(10),
      filterOp(new FilterPredicate("Total Profit", ComparisonType.GREATER_THAN, "10000")),
      filterOp(new FilterPredicate("Region", ComparisonType.NOT_EQUAL_TO, "JPN")),
      limitOp(5)
    )
    // Each compile gives each operator a schema propagation function of its own, so the two
    // plans' sets hash their operators apart.
    val saves = (1 to 3).map { _ =>
      val result = runCompiler().compile(pojo(ops, chain(ops: _*)))
      assert(result.physicalPlan.get.operators.size > 4)
      assertSavable(result)
    }
    assert(saves.distinct.size == 1, "two compiles of one workflow save as different text")
  }

  it should "save and read back an input port that depends on another, as the user declared it" in {
    val (left, right) =
      (csvOp(TestOperators.CountrySalesSmallCsvPath), csvOp(TestOperators.CountrySalesSmallCsvPath))
    val udf = TestOperators.pythonOpDesc()
    udf.inputPorts = List(
      PortDescription("left", "left", disallowMultiInputs = false, isDynamicPort = false, null),
      PortDescription(
        "right",
        "right",
        disallowMultiInputs = false,
        isDynamicPort = false,
        null,
        dependencies = List(0)
      )
    )
    val result = runCompiler().compile(
      pojo(List(left, right, udf), List(linked(left, udf), linked(right, udf, toPort = 1)))
    )
    val inputs = physicalOpOf(result, udf).inputPorts
    assert(inputs(PortIdentity(1))._1.dependencies == List(PortIdentity(0)))
    assertSavable(result)
  }

  // -------------------- links and ports a plan to run cannot hold --------------------

  "WorkflowCompiler" should "refuse a link given twice, as an error of the operator it goes into" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val limit = limitOp(5)
    val twice = pojo(List(csv, limit), List(linked(csv, limit), linked(csv, limit)))
    val expected =
      s"The link from output port 0 of operator ${csv.operatorIdentifier.id} to input port 0 " +
        s"of operator ${limit.operatorIdentifier.id} is given more than once"

    val edited = newCompiler().compile(twice)
    assert(edited.physicalPlan.isEmpty)
    assert(onlyErrorOf(edited, limit).contains(expected))
    // the rest of the plan still compiles: the operator has its schema
    assert(edited.operatorIdToOutputSchemas(limit.operatorIdentifier).values.forall(_.isDefined))

    assert(
      onlyErrorOf(runFailure(twice), limit) == s"java.lang.IllegalArgumentException: $expected"
    )

    // given once, it compiles to a plan that can be saved
    assertSavable(
      runCompiler().compile(
        pojo(List(csv, limit), List(linked(csv, limit)))
      )
    )
  }

  it should "refuse an input port that depends on a port its operator does not have" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val udf = TestOperators.pythonOpDesc()
    // the property panel takes any number as a port to wait for
    udf.inputPorts = List(
      PortDescription(
        "in",
        "in",
        disallowMultiInputs = false,
        isDynamicPort = false,
        null,
        dependencies = List(3)
      )
    )
    val workflow = pojo(List(csv, udf), List(linked(csv, udf)))
    val expected =
      "Input port 0 of Python UDF depends on input port 3, which the operator does not have"

    assert(onlyErrorOf(newCompiler().compile(workflow), udf).contains(expected))
    assert(
      onlyErrorOf(runFailure(workflow), udf) == s"java.lang.IllegalArgumentException: $expected"
    )
  }

  // -------------------- loop-variable references --------------------

  /** An operator as the frontend sends it: its properties, then its type, "$..." whatever the type. */
  private def parsed(json: String): LogicalOp = objectMapper.readValue(json, classOf[LogicalOp])

  private def linked(upstream: LogicalOp, downstream: LogicalOp, toPort: Int = 0): LogicalLink =
    LogicalLink(
      upstream.operatorIdentifier,
      PortIdentity(0),
      downstream.operatorIdentifier,
      PortIdentity(toPort)
    )

  private def chain(operators: LogicalOp*): List[LogicalLink] =
    operators.sliding(2).map(pair => linked(pair.head, pair.last)).toList

  private def textInputOp(text: String): TextInputSourceOpDesc = {
    val op = new TextInputSourceOpDesc()
    op.textInput = text
    op
  }

  private def loopStartOp(): LoopStartOpDesc = {
    val op = new LoopStartOpDesc()
    op.initialization = "i = 0"
    op.output = "table.iloc[i]"
    op
  }

  private def loopEndOp(): LoopEndOpDesc = {
    val op = new LoopEndOpDesc()
    op.update = "i += 1"
    op.condition = "i < len(table)"
    op
  }

  /** The class name and descString the worker builds `op`'s executor from. */
  /**
    * What the plan of `result` says `op` reads from outside the run: each physical operator of
    * `op` reads the same.
    */
  private def inputsOf(result: WorkflowCompilationResult, op: LogicalOp): OperatorInputs = {
    val read = result.physicalPlan.get
      .getPhysicalOpsOfLogicalOp(op.operatorIdentifier)
      .map(_.inputs)
      .distinct
    assert(read.size == 1, s"the physical operators of ${op.operatorIdentifier.id} read $read")
    read.head
  }

  /**
    * The executor a worker builds for `op` from the plan of `result`: from the descriptor the
    * plan's operator carries and what the plan says the operator reads.
    */
  private def executorOf(result: WorkflowCompilationResult, op: LogicalOp): OperatorExecutor = {
    val (className, descString) = executorInit(result, op)
    // On the fixture's unit, which has the fixture files at their places.
    ExecFactory.newExecFromJavaClassName(
      className,
      descString,
      inputs = FixtureInputs.executorInputs(
        result.physicalPlan.get.getPhysicalOpsOfLogicalOp(op.operatorIdentifier).head.inputs
      )
    )
  }

  private def executorInit(result: WorkflowCompilationResult, op: LogicalOp): (String, String) =
    result.physicalPlan.get
      .getPhysicalOpsOfLogicalOp(op.operatorIdentifier)
      .head
      .opExecInitInfo match {
      case OpExecWithClassName(className, descString) => (className, descString)
      case other                                      => fail(s"unexpected opExecInitInfo: $other")
    }

  /** The `stateReferences` sidecar a descString carries to the worker. */
  private def sidecarOf(descString: String): Map[String, String] =
    objectMapper.convertValue(
      objectMapper.readTree(descString).get("stateReferences"),
      classOf[Map[String, String]]
    )

  /** The message of the compile's only error, which must be `op`'s. */
  private def onlyErrorOf(result: WorkflowCompilationResult, op: LogicalOp): String = {
    assert(result.operatorIdToError.keySet == Set(op.operatorIdentifier))
    result.operatorIdToError(op.operatorIdentifier).message
  }

  private def line(text: String): Tuple = {
    val schema = Schema().add(new Attribute("line", AttributeType.STRING))
    Tuple.builder(schema).add(schema.getAttribute("line"), text).build()
  }

  "WorkflowCompiler" should "keep a '$AAPL' on a Filter outside every loop block the literal it is on main" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val filter = parsed(
      """{"predicates":[{"attribute":"Region","condition":"=","value":"$AAPL"}],"operatorType":"Filter"}"""
    )

    val result = newCompiler().compile(
      pojo(List(csv, filter), List(linked(csv, filter)))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val (_, descString) = executorInit(result, filter)
    assert(sidecarOf(descString).isEmpty)
  }

  it should "report a typed '$n' outside every loop block, naming the property and the variable" in {
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val limit = parsed("""{"limit":"$n","operatorType":"Limit"}""")
    val plan = pojo(List(csv, limit), List(linked(csv, limit)))
    val message = "Limit refers to loop variables (/limit -> $n), but is not inside a loop block"

    val result = newCompiler().compile(plan)

    assert(result.physicalPlan.isEmpty)
    assert(onlyErrorOf(result, limit).contains(message))
    assert(
      onlyErrorOf(runFailure(plan), limit) == s"java.lang.IllegalArgumentException: $message"
    )
  }

  it should "find a '$i' literal on a descriptor built in Scala inside a loop block" in {
    // No parse step ran: the compiler finds the whole-string '$i' in the operator's own JSON.
    val src = textInputOp("0\n1")
    val start = loopStartOp()
    val filter = filterOp(new FilterPredicate("line", ComparisonType.EQUAL_TO, "$i"))
    val end = loopEndOp()

    val result = newCompiler().compile(
      pojo(List(src, start, filter, end), chain(src, start, filter, end))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val (className, descString) = executorInit(result, filter)
    assert(sidecarOf(descString) == Map("/predicates/0/value" -> "i"))
    val exec = ExecFactory.newExecFromJavaClassName(className, descString)
    exec.open()
    exec.registerState(State(Map("i" -> 1L)))
    exec.bindStateReferences()
    assert(exec.processTuple(line("1"), 0).toList == List(line("1")))
    assert(exec.processTuple(line("$i"), 0).isEmpty)
  }

  it should "bind a frontend '$n' in Limit's Int property inside a loop block when the state arrives, end to end" in {
    // TextInput -> LoopStart -> Projection -> Limit("$n") -> LoopEnd, the Limit parsed as the
    // frontend sends it: the state reaches Limit through Projection, another operator of the block.
    val src = textInputOp("0\n1")
    val start = loopStartOp()
    val project = projectOp(List("line"))
    val limit = parsed("""{"limit":"$n","operatorType":"Limit"}""")
    val end = loopEndOp()

    val result = newCompiler().compile(
      pojo(List(src, start, project, limit, end), chain(src, start, project, limit, end))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val (className, descString) = executorInit(result, limit)
    assert(sidecarOf(descString) == Map("/limit" -> "n"))
    // Driven the way the worker drives it: Limit's own executor, opened before any state.
    val exec = ExecFactory.newExecFromJavaClassName(className, descString)
    exec.open()
    exec.registerState(State(Map("n" -> 2L)))
    exec.bindStateReferences()
    val passed = (1 to 5).flatMap(i => exec.processTuple(line(i.toString), 0))
    assert(passed.size == 2)
  }

  /** The code the worker runs for `op`, an operator whose executor runs code. */
  private def codeOf(result: WorkflowCompilationResult, op: LogicalOp): String =
    result.physicalPlan.get
      .getPhysicalOpsOfLogicalOp(op.operatorIdentifier)
      .head
      .opExecInitInfo match {
      case OpExecWithCode(code, _) => code
      case other                   => fail(s"unexpected opExecInitInfo: $other")
    }

  private def lookup(name: String): String = s"self.loop_variable_text('$name')"

  /** The one compile error of `op` while editing; a compile for a run must fail with it alone. */
  private def assertOnlyError(plan: LogicalPlanPojo, op: LogicalOp, message: String): Unit = {
    val result = newCompiler().compile(plan)
    assert(result.physicalPlan.isEmpty)
    assert(result.operatorIdToError.keySet == Set(op.operatorIdentifier))
    val reported = result.operatorIdToError(op.operatorIdentifier).message
    assert(reported.contains(message), s"unexpected message: $reported")
    assert(onlyErrorOf(runFailure(plan), op) == reported)
  }

  private val numericPropertiesReason = "numeric and boolean properties are written into its " +
    "generated code before the loop runs"

  private val embeddedTextReason = "its code embeds the text before the loop runs"

  private val unreadTextReason = "its code does not read the text when the loop runs"

  private val outputColumnReason =
    "the text names an output column, which is set before the loop runs"

  private val udfReason = "its code and properties are fixed before the loop runs"

  it should "read a text reference inside a loop block from the loop state in an operator whose code is generated" in {
    // Sort generates its Python from its properties before the loop runs, but pyb renders the
    // "$col" key as an expression evaluated inside the operator, which now reads `col` instead.
    // Outside every block "$USD" is the column name it is on main.
    val csv = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val start = loopStartOp()
    val sortJson =
      """{"attributes":[{"attribute":"$%s","sortPreference":"ASC"}],"operatorType":"Sort"}"""
    val sort = parsed(sortJson.format("col"))
    val end = loopEndOp()

    val result = newCompiler().compile(
      pojo(List(csv, start, sort, end), chain(csv, start, sort, end))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(sort.stateReferences == Map("/attributes/0/attribute" -> "col"))
    val code = codeOf(result, sort)
    assert(code.contains(s"sort_columns = [${lookup("col")}]"), code)
    assert(!code.contains(decoderExpression("$col")))
    assert(!code.contains("$col"))

    val outside = parsed(sortJson.format("USD"))
    val outsideResult = newCompiler().compile(
      pojo(List(csv, outside), List(linked(csv, outside)))
    )
    assert(
      outsideResult.operatorIdToError.isEmpty,
      s"unexpected: ${outsideResult.operatorIdToError}"
    )
    assert(outside.stateReferences.isEmpty)
    val outsideCode = codeOf(outsideResult, outside)
    assert(outsideCode.contains(s"sort_columns = [${decoderExpression("$USD")}]"), outsideCode)
    assert(!outsideCode.contains("loop_variable_text"))
  }

  /**
    * The SVR trainer as the frontend sends it, fitting the sales CSV's Unit Cost on its Unit Price,
    * with one hyperparameter row.
    */
  private def svrTrainerOp(value: String, parametersSource: String): LogicalOp =
    parsed(
      s"""{"groundTruthAttribute":"Unit Cost","Selected Features":["Unit Price"],
         |"paraList":[{"parameter":"C","value":"$value","attribute":"Units Sold",
         |"parametersSource":$parametersSource}],
         |"operatorType":"SVRTrainer"}""".stripMargin
    )

  /** The sales CSV -> LoopStart -> both inputs of `body` -> LoopEnd. */
  private def twoInputLoop(body: LogicalOp): LogicalPlanPojo = {
    val src = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val start = loopStartOp()
    val end = loopEndOp()
    pojo(
      List(src, start, body, end),
      List(linked(src, start), linked(start, body), linked(start, body, 1), linked(body, end))
    )
  }

  it should "read a text hyperparameter reference inside a loop block from the loop state" in {
    val trainer = svrTrainerOp("$c", "false")

    val result = newCompiler().compile(twoInputLoop(trainer))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val code = codeOf(result, trainer)
    assert(code.contains(s"C = float (${lookup("c")})"), code)
    assert(!code.contains(decoderExpression("$c")))
  }

  it should "report a typed reference on an operator whose code is generated, naming its pointer" in {
    // The Boolean `parametersSource` holds the placeholder false: its code is generated from it.
    // The text "$c" next to it is read from the loop state, so the error does not name it.
    val trainer = svrTrainerOp("$c", "\"$fromPort\"")
    assertOnlyError(
      twoInputLoop(trainer),
      trainer,
      s"SVM Regressor cannot refer to loop variables in /paraList/0/parametersSource yet: " +
        numericPropertiesReason
    )
  }

  it should "report a text reference that generated code never reads, not that it embeds it" in {
    // With the parameter taken from the second input, the row's "$c" value is hidden and unused:
    // the code holds neither the lookup nor the text.
    val trainer = svrTrainerOp("$c", "true")
    assertOnlyError(
      twoInputLoop(trainer),
      trainer,
      s"SVM Regressor cannot refer to loop variables in /paraList/0/value yet: $unreadTextReason"
    )

    // Sort has no use for its dummy property at all.
    val sort = parsed(
      """{"attributes":[{"attribute":"line","sortPreference":"ASC"}],
        |"dummyPropertyList":[{"dummyProperty":"p","dummyValue":"$i"}],
        |"operatorType":"Sort"}""".stripMargin
    )
    assertOnlyError(
      oneInputLoop(sort),
      sort,
      s"Sort cannot refer to loop variables in /dummyPropertyList/0/dummyValue yet: " +
        unreadTextReason
    )
  }

  /** TextInput -> LoopStart -> `body` -> LoopEnd. */
  private def oneInputLoop(body: LogicalOp): LogicalPlanPojo = {
    val src = textInputOp("1\n2")
    val start = loopStartOp()
    val end = loopEndOp()
    pojo(List(src, start, body, end), chain(src, start, body, end))
  }

  it should "report a typed reference ahead of the code generation it breaks, and no text reference" in {
    // The placeholder 0 fails Histogram2D's "X Bins must be > 0": the loop-variable error is the
    // one reported. The generation failed, so there is no code to read "$col" from; nothing says
    // it could not be read either.
    val histogram = parsed(
      """{"xColumn":"$col","yColumn":"line","xBins":"$n","operatorType":"Histogram2D"}"""
    )
    assertOnlyError(
      oneInputLoop(histogram),
      histogram,
      s"Histogram2D cannot refer to loop variables in /xBins yet: $numericPropertiesReason"
    )
  }

  it should "report why the code generation failed, not a text reference in it" in {
    // The second key has no attribute, so Sort generates no code: the "$col" key is not the
    // problem, and the error names the one that is.
    val sort = parsed(
      """{"attributes":[{"attribute":"$col","sortPreference":"ASC"},
        |{"attribute":"","sortPreference":"ASC"}],"operatorType":"Sort"}""".stripMargin
    )

    val result = newCompiler().compile(oneInputLoop(sort))

    assert(result.operatorIdToError.keySet == Set(sort.operatorIdentifier))
    val message = result.operatorIdToError(sort.operatorIdentifier).message
    assert(
      message.contains(
        "Operator is not configured properly: requirement failed: " +
          "Each sort key must have an attribute selected."
      ),
      s"unexpected message: $message"
    )
    assert(!message.contains("loop variables"), s"unexpected message: $message")
  }

  it should "report a text reference on a Python UDF inside a loop block, and a typed one next to it" in {
    // A UDF's code is the user's, not generated: nothing rewrites it, and its Boolean picks the
    // output schema, so neither reference is bound, for the one reason.
    val udf = parsed("""{"code":"$i","retainInputColumns":"$keep","operatorType":"PythonUDFV2"}""")
    assertOnlyError(
      oneInputLoop(udf),
      udf,
      s"Python UDF cannot refer to loop variables in /code, /retainInputColumns yet: $udfReason"
    )
  }

  it should "report a text reference on a Python UDF whose own code reads the loop state" in {
    // The code calls the lookup itself, where the state has arrived, and holds no "$i": only
    // that a UDF's code is not generated from its properties tells this one apart.
    val code =
      """from pytexera import *
        |class ProcessTupleOperator(UDFOperatorV2):
        |    @overrides
        |    def process_tuple(self, tuple_, port):
        |        yield {'env': self.loop_variable_text('i')}
        |""".stripMargin
    val udf = new PythonUDFOpDescV2
    udf.code = code
    udf.outputColumns = List(new Attribute("$i", AttributeType.STRING))
    udf.retainInputColumns = true
    assertOnlyError(
      oneInputLoop(udf),
      udf,
      s"Python UDF cannot refer to loop variables in /outputColumns/0/attributeName yet: $udfReason"
    )
  }

  it should "report a text reference on a Java UDF or an R UDF inside a loop block" in {
    // The Java UDF's code carries the failed-generation marker as a comment: it is the user's
    // code all the same, not a generation that failed, so its reference is still reported.
    val java = parsed(
      """{"code":"// #EXCEPTION DURING CODE GENERATION: not really\nimport x;",
        |"retainInputColumns":true,
        |"outputColumns":[{"attributeName":"$i","attributeType":"string"}],
        |"operatorType":"JavaUDF"}""".stripMargin
    )
    assertOnlyError(
      oneInputLoop(java),
      java,
      s"Java UDF cannot refer to loop variables in /outputColumns/0/attributeName yet: $udfReason"
    )

    val r = parsed("""{"code":"$i","retainInputColumns":true,"operatorType":"RUDF"}""")
    assertOnlyError(
      oneInputLoop(r),
      r,
      s"R UDF cannot refer to loop variables in /code yet: $udfReason"
    )
  }

  it should "report a text reference that an operator whose code is generated pastes in as it is" in {
    // Python Lambda Function writes its expressions into its code verbatim, not through pyb.
    val src = textInputOp("1\n2")
    val start = loopStartOp()
    val lambda = new PythonLambdaFunctionOpDesc
    lambda.lambdaAttributeUnits =
      List(new LambdaAttributeUnit("line", "$i", null, AttributeType.STRING))
    val end = loopEndOp()
    assertOnlyError(
      pojo(List(src, start, lambda, end), chain(src, start, lambda, end)),
      lambda,
      s"Python Lambda Function cannot refer to loop variables in " +
        s"/lambdaAttributeUnits/0/expression yet: $embeddedTextReason"
    )
  }

  /**
    * A test-only generated operator that renders `label` as pyb renders an Encodable string (the
    * `pyb` macro itself only expands under `org.apache.texera.amber`) but pastes `raw` into its
    * code as it is. No shipped operator does both with one variable, so this is the only way to
    * pin that a lookup elsewhere in the code does not excuse a pasted `$name`.
    */
  private class DecodedAndPastedPyOp extends PythonOperatorDescriptor {
    @JsonProperty var label: String = ""
    @JsonProperty var raw: String = ""
    override def generatePythonCode(): String =
      s"""class ProcessTupleOperator(UDFOperatorV2):
         |    def process_tuple(self, tuple_, port):
         |        yield {"label": ${decoderExpression(label)}, "raw": '$raw'}
         |""".stripMargin
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> inputSchemas.values.head)
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "Decoded and pasted",
        "renders one property through pyb and pastes another",
        OperatorGroupConstants.PYTHON_GROUP,
        List(InputPort()),
        List(OutputPort())
      )
  }

  it should "report a text reference that generated code both reads and pastes in as it is" in {
    val src = textInputOp("1\n2")
    val start = loopStartOp()
    val both = new DecodedAndPastedPyOp
    both.label = "$i"
    both.raw = "$i"
    val end = loopEndOp()
    val plan = pojo(List(src, start, both, end), chain(src, start, both, end))
    assertOnlyError(
      plan,
      both,
      s"Decoded and pasted cannot refer to loop variables in /label, /raw yet: $embeddedTextReason"
    )

    // Pasted text alone, a different variable's: the decoded "$i" is read from the loop state.
    both.raw = "$j"
    both.stateReferences = Map.empty
    val result = newCompiler().compile(plan)
    assert(
      result
        .operatorIdToError(both.operatorIdentifier)
        .message
        .contains(
          s"Decoded and pasted cannot refer to loop variables in /raw yet: $embeddedTextReason"
        ),
      s"unexpected errors: ${result.operatorIdToError}"
    )
  }

  it should "report a decoded text reference whose '$name' begins a longer text the code pastes" in {
    // "cost $index" is no reference, and the decoded "$i" is read from the loop state; but the code
    // holds "$i" as written, which a "$i" pasted next to letters looks the same as. The check does
    // not tell the two apart, so it rejects rather than bind a pasted "$i" as the literal.
    val both = new DecodedAndPastedPyOp
    both.label = "$i"
    both.raw = "cost $index"
    assertOnlyError(
      oneInputLoop(both),
      both,
      s"Decoded and pasted cannot refer to loop variables in /label yet: $embeddedTextReason"
    )
    assert(both.stateReferences == Map("/label" -> "i"))
  }

  /**
    * A test-only generated operator whose code is `template`, each `LABEL` in it the expression
    * pyb renders `label` as: where the code evaluates that expression decides whether the
    * iteration's state has arrived by then.
    */
  private class LabelReadingPyOp extends PythonOperatorDescriptor {
    @JsonProperty var label: String = "$i"
    @JsonProperty var template: String = ""
    override def generatePythonCode(): String =
      template.replace("LABEL", decoderExpression(label))
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = Map(PortIdentity() -> inputSchemas.values.head)
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "Label reading",
        "reads one property where its template says",
        OperatorGroupConstants.PYTHON_GROUP,
        List(InputPort()),
        List(OutputPort())
      )
  }

  private def labelReading(template: String): LabelReadingPyOp = {
    val op = new LabelReadingPyOp
    op.template = template.stripMargin
    op
  }

  // A read in process_tuple runs once the port's state messages are in: the reader replays them
  // ahead of the port's tuples.
  private val readsInProcessTuple =
    """class ProcessTupleOperator(UDFOperatorV2):
      |    @overrides
      |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
      |        yield {"label": LABEL}
      |"""

  it should "read a text reference in the code a test-only generated operator writes" in {
    val body = labelReading(readsInProcessTuple)

    val result = newCompiler().compile(oneInputLoop(body))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val code = codeOf(result, body)
    assert(code.contains(lookup("i")), code)
    assert(!code.contains(decoderExpression("$i")))
  }

  private val startupReadReason =
    "its code reads the text when the operator starts, before the iteration's state arrives"

  it should "report a text reference that generated code reads when the operator starts" in {
    // Hugging Face reads its text properties in open, which the worker runs before it starts, so
    // before any state message: the lookup would fail on every run.
    val huggingFace = parsed(
      """{"modelId":"$m","systemPrompt":"$p","promptColumn":"line","operatorType":"HuggingFace"}"""
    )
    assertOnlyError(
      oneInputLoop(huggingFace),
      huggingFace,
      s"Hugging Face cannot refer to loop variables in /modelId, /systemPrompt yet: " +
        startupReadReason
    )
  }

  /**
    * Where a test-only generated operator reads its label, and whether that leaves the reference
    * unbound: a read whose innermost function is `open` or `__init__` runs before the worker
    * starts; a function defined there may run later, and a text that looks like code is none.
    */
  private val readsByPlace: List[(String, String, Boolean)] = List(
    (
      "in a block of open, after a function defined there",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    def open(self):
        |        def unused():
        |            pass
        |        if True:
        |            self.label = LABEL
        |
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield {"label": self.label}
        |""",
      true
    ),
    (
      "in __init__",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    def __init__(self):
        |        super().__init__()
        |        self.label = LABEL
        |
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield {"label": self.label}
        |""",
      true
    ),
    (
      "in a one-line open",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    def open(self): self.label = LABEL
        |
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield {"label": self.label}
        |""",
      true
    ),
    (
      "in open, inside a text that spans lines",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    def open(self):
        |        def unused():
        |            pass
        |        self.label = f'''
        |{LABEL}
        |'''
        |
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield {"label": self.label}
        |""",
      true
    ),
    (
      "in process_tuple and in open",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield {"label": LABEL, "first": self.first}
        |
        |    def open(self):
        |        self.first = LABEL
        |""",
      true
    ),
    (
      "in a method that process_tuple calls, defined after open",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    def open(self):
        |        self.count = 0
        |
        |    def labelled(self, tuple_):
        |        return {"label": LABEL}
        |
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield self.labelled(tuple_)
        |""",
      false
    ),
    (
      "in a function that open defines and process_tuple calls",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    def open(self):
        |        def label():
        |            return LABEL
        |        self.label = label
        |
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        yield {"label": self.label()}
        |""",
      false
    ),
    (
      "in process_tuple, under a text that holds a line like open's",
      """class ProcessTupleOperator(UDFOperatorV2):
        |    @overrides
        |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        |        note = '''
        |def open(self):
        |        '''
        |        yield {"label": LABEL, "note": note}
        |""",
      false
    )
  )

  it should "report a text reference generated code reads in open or __init__, and only there" in {
    readsByPlace.foreach {
      case (place, template, atStartup) =>
        val body = labelReading(template)
        val result = newCompiler().compile(oneInputLoop(body))
        if (atStartup) {
          assert(
            result.operatorIdToError.get(body.operatorIdentifier).map(_.message).exists {
              _.contains(
                s"Label reading cannot refer to loop variables in /label yet: " +
                  startupReadReason
              )
            },
            s"a read $place: ${result.operatorIdToError}"
          )
        } else {
          assert(result.operatorIdToError.isEmpty, s"a read $place: ${result.operatorIdToError}")
          assert(codeOf(result, body).contains(lookup("i")), s"a read $place")
        }
    }
  }

  it should "report a text reference that names a new output column of generated code" in {
    // The code writes the column the loop state names, but the schema, computed before the loop
    // runs, declares one named "$r". It reads its input from "line", a column its schema checks
    // the input has.
    val summarize = parsed(
      """{"attribute":"line","Result attribute name":"$r",
        |"operatorType":"HuggingFaceTextSummarization"}""".stripMargin
    )
    assertOnlyError(
      oneInputLoop(summarize),
      summarize,
      s"Hugging Face Text Summarization cannot refer to loop variables in " +
        s"/Result attribute name yet: $outputColumnReason"
    )
  }

  private val checkedTextReason = "it checks the text before the loop runs"

  private val schemaTextReason = "the text decides its output schema"

  /** The sales CSV -> LoopStart -> `body` -> LoopEnd. */
  private def csvLoop(body: LogicalOp): LogicalPlanPojo = {
    val src = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val start = loopStartOp()
    val end = loopEndOp()
    pojo(List(src, start, body, end), chain(src, start, body, end))
  }

  private def columnReading(
      column: String,
      typed: Boolean = false,
      avoid: String = ""
  ): ColumnReadingPyOp = {
    val op = new ColumnReadingPyOp
    op.column = column
    op.typed = typed
    op.avoid = avoid
    op
  }

  it should "report a text reference that an operator whose code is generated checks before the loop runs" in {
    // Each one checks the text as it computes its output schema, before the loop runs, so the
    // check sees "$y", not the iteration's value. SVM Regressor refuses its ground truth among
    // its features: "$y" passes, where the loop's "Unit Price" would fit Unit Price on itself.
    val trainer = parsed(
      """{"groundTruthAttribute":"$y","Selected Features":["Unit Price"],
        |"paraList":[{"parameter":"C","value":"1.0","attribute":"Units Sold",
        |"parametersSource":false}],"operatorType":"SVRTrainer"}""".stripMargin
    )
    assertOnlyError(
      twoInputLoop(trainer),
      trainer,
      s"SVM Regressor cannot refer to loop variables in /groundTruthAttribute yet: " +
        checkedTextReason
    )
    // A feature "$f" passes the same check, which the loop's "Unit Cost" would fail.
    val featureTrainer = parsed(
      """{"groundTruthAttribute":"Unit Cost","Selected Features":["$f"],
        |"paraList":[{"parameter":"C","value":"1.0","attribute":"Units Sold",
        |"parametersSource":false}],"operatorType":"SVRTrainer"}""".stripMargin
    )
    assertOnlyError(
      twoInputLoop(featureTrainer),
      featureTrainer,
      s"SVM Regressor cannot refer to loop variables in /Selected Features/0 yet: " +
        checkedTextReason
    )
    // A classic sklearn trainer with Count Vectorizer on refuses its target among its Text
    // Attributes, the same check on two other properties.
    val vectorizing = parsed(
      """{"target":"$t","countVectorizer":true,"text":["Region"],
        |"operatorType":"SklearnLogisticRegression"}""".stripMargin
    )
    assertOnlyError(
      twoInputLoop(vectorizing),
      vectorizing,
      s"Logistic Regression cannot refer to loop variables in /target yet: $checkedTextReason"
    )

    // Sklearn Prediction looks its ground truth up among the input's columns, where "$g" is
    // none: the error says why, not that the column is missing. Its "$m" is read as usual. With
    // no output schema, the LoopEnd after it fails too.
    val prediction = parsed(
      """{"Model Attribute":"$m","Output Attribute Name":"prediction",
        |"Ground Truth Attribute Name to Ignore":"$g",
        |"operatorType":"SklearnPrediction"}""".stripMargin
    )
    assertErrorOf(
      twoInputLoop(prediction),
      prediction,
      s"Sklearn Prediction cannot refer to loop variables in " +
        s"/Ground Truth Attribute Name to Ignore yet: $checkedTextReason"
    )

    // Machine Learning Scorer looks up its scored columns the same way.
    val scorer = parsed(
      """{"isRegression":false,"actualValueColumn":"$a","predictValueColumn":"line",
        |"classificationFlag":[],"operatorType":"Scorer"}""".stripMargin
    )
    assertErrorOf(
      oneInputLoop(scorer),
      scorer,
      s"Machine Learning Scorer cannot refer to loop variables in /actualValueColumn yet: " +
        checkedTextReason
    )
    // With both columns loop variables, either one fails the lookup with the other's "$name" in
    // place: each is judged with a column in the other's place instead, and both are refused.
    val bothScored = parsed(
      """{"isRegression":false,"actualValueColumn":"$a","predictValueColumn":"$p",
        |"classificationFlag":[],"operatorType":"Scorer"}""".stripMargin
    )
    assertErrorOf(
      oneInputLoop(bothScored),
      bothScored,
      s"Machine Learning Scorer cannot refer to loop variables in /actualValueColumn, " +
        s"/predictValueColumn yet: $checkedTextReason"
    )
  }

  it should "not say an operator checks a text before every input of it has a schema" in {
    // As the schema propagation, which computes an operator's output schema only once every input
    // has one. The trainer's second input here has none, as the Projection before it fails on a
    // column the sales CSV lacks, though its check would show from its own texts alone.
    def checkingTrainer(): LogicalOp =
      parsed(
        """{"groundTruthAttribute":"$y","Selected Features":["Unit Price"],
          |"paraList":[{"parameter":"C","value":"1.0","attribute":"Units Sold",
          |"parametersSource":false}],"operatorType":"SVRTrainer"}""".stripMargin
      )
    val trainer = checkingTrainer()
    val src = csvOp(TestOperators.CountrySalesSmallCsvPath)
    val start = loopStartOp()
    val broken = projectOp(List("missing"))
    val end = loopEndOp()

    val result = newCompiler().compile(
      pojo(
        List(src, start, broken, trainer, end),
        List(
          linked(src, start),
          linked(start, trainer),
          linked(start, broken),
          linked(broken, trainer, 1),
          linked(trainer, end)
        )
      )
    )

    // The second input has no schema, so neither has the output: that is the trainer's error.
    assert(result.operatorIdToOutputSchemas(broken.operatorIdentifier)(PortIdentity()).isEmpty)
    val error = result.operatorIdToError(trainer.operatorIdentifier).message
    assert(error.contains("schema is not available"), s"unexpected message: $error")
    assert(!error.contains("loop variables"), s"unexpected message: $error")

    // Once both inputs have one, the check shows.
    val fed = checkingTrainer()
    assertOnlyError(
      twoInputLoop(fed),
      fed,
      s"SVM Regressor cannot refer to loop variables in /groundTruthAttribute yet: " +
        checkedTextReason
    )
  }

  /**
    * `op`'s compile error, lenient, which must say `message`, as the strict compile must throw;
    * an operator after `op` may fail too, for want of its output schema.
    */
  private def assertErrorOf(plan: LogicalPlanPojo, op: LogicalOp, message: String): Unit = {
    val result = newCompiler().compile(plan)
    assert(result.physicalPlan.isEmpty)
    val reported = result.operatorIdToError(op.operatorIdentifier).message
    assert(reported.contains(message), s"unexpected message: $reported")
    assert(runFailure(plan).operatorErrors(op.operatorIdentifier).message == reported)
  }

  it should "report a text reference whose value decides the output schema of generated code" in {
    // The column "v" is typed like the input column "$c" names. The schema, computed before the
    // loop runs, says text, where the loop's "Units Sold" would make it an integer.
    val body = columnReading("$c", typed = true)
    assertOnlyError(
      csvLoop(body),
      body,
      s"Column reading cannot refer to loop variables in /column yet: $schemaTextReason"
    )
  }

  it should "report a text reference that an operator whose code is generated checks against another of its texts" in {
    // Generating rejects the text of `avoid`, here the input's column "line": "$c" passes, where
    // the loop's "line" would not.
    val againstColumn = columnReading("$c", avoid = "line")
    assertOnlyError(
      oneInputLoop(againstColumn),
      againstColumn,
      s"Column reading cannot refer to loop variables in /column yet: $checkedTextReason"
    )
    // The text it is checked against need not name a column.
    val againstText = columnReading("$c", avoid = "total")
    assertOnlyError(
      oneInputLoop(againstText),
      againstText,
      s"Column reading cannot refer to loop variables in /column yet: $checkedTextReason"
    )
  }

  it should "read a text reference that an operator whose code is generated checks only against the empty text" in {
    // Generating rejects the empty text, which no copy tries: a loop value may be empty unchecked.
    val body = columnReading("$c")

    val result = newCompiler().compile(csvLoop(body))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(codeOf(result, body).contains(lookup("c")))
  }

  it should "keep a null setting null in the copies it judges a text reference with" in {
    // `avoid` is null here, so generating rejects no text. A copy that took the property's
    // default, "line", instead would reject the input's column "line", and refuse "$c".
    val body = columnReading("$c", avoid = null)

    val result = newCompiler().compile(oneInputLoop(body))

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(codeOf(result, body).contains(lookup("c")))
  }

  it should "read a text reference in generated code that passes on an input column of that name" in {
    // The column "$col" is named outside the block, where the text is a name like any other. The
    // operator passes it on rather than making it, so its schema does not depend on the loop.
    val src = textInputOp("1\n2")
    val rename = new ProjectionOpDesc()
    rename.attributes = List(new AttributeUnit("line", "$col"))
    rename.isDrop = false
    val start = loopStartOp()
    val body = labelReading(readsInProcessTuple)
    body.label = "$col"
    val end = loopEndOp()

    val result = newCompiler().compile(
      pojo(List(src, rename, start, body, end), chain(src, rename, start, body, end))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    assert(
      result
        .operatorIdToOutputSchemas(body.operatorIdentifier)(PortIdentity())
        .get
        .containsAttribute("$col")
    )
    assert(codeOf(result, body).contains(lookup("col")))
  }

  /**
    * source -> LoopStart -> `op` -> LoopEnd, every input of `op` fed by the LoopStart. The
    * source is a Text Input; for a File Scan From Input, which reads only what a File Lister
    * upstream of it lists, it is a File Lister.
    */
  private def insideLoopBlock(op: LogicalOp): LogicalPlanPojo = {
    val src = op match {
      case _: FileScanOpDesc => fileListerOp()
      case _                 => textInputOp("0\n1")
    }
    val start = loopStartOp()
    val end = loopEndOp()
    val inputs = op.operatorInfo.inputPorts.map(input => linked(start, op, input.id.id))
    pojo(List(src, start, op, end), linked(src, start) :: inputs ::: List(linked(op, end)))
  }

  /**
    * A reference in each property the compiled plan is built from -- an output column's name or
    * type, or what the input is partitioned on: the operator as the frontend sends it, its name,
    * and the references the error names.
    */
  private val referencesInNoLoopVariableProperties: List[(String, String, String)] = List(
    (
      """{"isDrop":false,"attributes":[{"originalAttribute":"line","alias":"$a"}],
        |"operatorType":"Projection"}""".stripMargin,
      "Projection",
      "/attributes/0/alias -> $a"
    ),
    (
      """{"isDrop":"$d","attributes":[{"originalAttribute":"line","alias":""}],
        |"operatorType":"Projection"}""".stripMargin,
      "Projection",
      "/isDrop -> $d"
    ),
    (
      """{"Dictionary":"x","Attribute":"line","result attribute":"$r","Matching type":"Scan",
        |"operatorType":"DictionaryMatcher"}""".stripMargin,
      "Dictionary matcher",
      "/result attribute -> $r"
    ),
    (
      """{"Delimiter":",","Attribute":"line","Result attribute":"$r",
        |"operatorType":"UnnestString"}""".stripMargin,
      "Unnest String",
      "/Result attribute -> $r"
    ),
    (
      """{"aggregations":[{"aggFunction":"count","attribute":"line","result attribute":"$r"}],
        |"groupByKeys":["$g"],"operatorType":"Aggregate"}""".stripMargin,
      "Aggregate",
      "/aggregations/0/result attribute -> $r, /groupByKeys/0 -> $g"
    ),
    (
      """{"attributeName":"$c","outputFileName":"$f","operatorType":"FileScanOp"}""",
      "File Scan From Input",
      "/attributeName -> $c, /outputFileName -> $f"
    ),
    (
      """{"typeCastingUnits":[{"attribute":"$c","resultType":"integer"}],
        |"operatorType":"TypeCasting"}""".stripMargin,
      "Type Casting",
      "/typeCastingUnits/0/attribute -> $c"
    ),
    (
      """{"buildAttributeName":"$b","probeAttributeName":"$p","joinType":"inner",
        |"operatorType":"HashJoin"}""".stripMargin,
      "Hash Join",
      "/buildAttributeName -> $b, /probeAttributeName -> $p"
    ),
    (
      """{"leftAttributeName":"$l","rightAttributeName":"$r","constant":10,"includeLeftBound":true,
        |"includeRightBound":true,"operatorType":"IntervalJoin"}""".stripMargin,
      "Interval Join",
      "/leftAttributeName -> $l, /rightAttributeName -> $r"
    ),
    (
      """{"sortAttributeName":"$s","domainMin":"$lo","domainMax":"$hi",
        |"operatorType":"SortPartitions"}""".stripMargin,
      "Sort Partitions",
      "/domainMax -> $hi, /domainMin -> $lo, /sortAttributeName -> $s"
    )
  )

  it should "report a reference inside a loop block in a property the compiled plan is built from" in {
    // Built from the placeholder, the plan would never see the loop's value: a Projection alias
    // "$a" would output a column named "$a", every row null; a SortPartitions domain would stay
    // 0 to 0. Reported before the physical plan, ahead of a schema error the placeholder causes.
    referencesInNoLoopVariableProperties.foreach {
      case (json, name, references) =>
        val those = if (references.contains(", ")) "those properties" else "that property"
        val message = s"$name cannot refer to loop variables ($references): its output schema " +
          s"or partitioning is built from $those when the workflow is compiled, before the loop " +
          "runs"
        val op = parsed(json)

        val result = newCompiler().compile(insideLoopBlock(op))

        assert(result.physicalPlan.isEmpty, name)
        assert(
          result.operatorIdToError.get(op.operatorIdentifier).exists(_.message.contains(message)),
          s"$name: ${result.operatorIdToError}"
        )
        val runOp = parsed(json)
        val thrown = runFailure(insideLoopBlock(runOp)).operatorErrors
        assert(
          thrown
            .get(runOp.operatorIdentifier)
            .map(_.message)
            .contains(
              s"java.lang.IllegalArgumentException: $message"
            ),
          s"$name: $thrown"
        )
    }
  }

  it should "accept a reference inside a loop block in a property the executor reads, on an operator the plan is built from in part" in {
    // The dictionary and the delimiter are read by the executor, after the loop state wrote them.
    Seq(
      """{"Dictionary":"$w","Attribute":"line","result attribute":"matched","Matching type":"Scan",
        |"operatorType":"DictionaryMatcher"}""".stripMargin -> Map("/Dictionary" -> "w"),
      """{"Delimiter":"$d","Attribute":"line","Result attribute":"unnested",
        |"operatorType":"UnnestString"}""".stripMargin -> Map("/Delimiter" -> "d")
    ).foreach {
      case (json, sidecar) =>
        val op = parsed(json)
        val result = newCompiler().compile(insideLoopBlock(op))
        assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
        val (_, descString) = executorInit(result, op)
        assert(sidecarOf(descString) == sidecar)
    }
  }

  it should "keep a '$a' Projection alias outside every loop block the literal column name it is on main" in {
    val src = textInputOp("0")
    val projection = parsed(referencesInNoLoopVariableProperties.head._1)

    val result = newCompiler().compile(
      pojo(List(src, projection), List(linked(src, projection)))
    )

    assert(result.operatorIdToError.isEmpty, s"unexpected errors: ${result.operatorIdToError}")
    val schema = result.operatorIdToOutputSchemas(projection.operatorIdentifier)(PortIdentity())
    assert(schema.map(_.getAttributeNames).contains(List("$a")))
  }

  private def intervalJoinOp(): LogicalOp =
    parsed(
      """{"leftAttributeName":"line","rightAttributeName":"line","constant":"$i",
        |"includeLeftBound":true,"includeRightBound":true,"operatorType":"IntervalJoin"}""".stripMargin
    )

  /**
    * TextInput -> LoopStart -> Interval Join -> LoopEnd, the join's other table from outside the
    * block: from a TextInput, or, `nested`, from the Projection of an outer block's body (outer
    * LoopStart -> Projection, and outer LoopStart -> this LoopStart; LoopEnd -> outer LoopEnd).
    */
  private def compileJoin(
      nested: Boolean,
      leftFromOutside: Boolean
  ): (LogicalOp, WorkflowCompilationResult) = {
    val (src, start, end) = (textInputOp("0\n1"), loopStartOp(), loopEndOp())
    val (outerStart, join, outerEnd) = (loopStartOp(), intervalJoinOp(), loopEndOp())
    val outside = if (nested) projectOp(List("line")) else textInputOp("0")
    val (left, right) = if (leftFromOutside) (outside, start) else (start, outside)
    val operators =
      if (!nested) List(outside, src, start, join, end)
      else List(src, outerStart, outside, start, join, end, outerEnd)
    val around =
      if (!nested) chain(src, start)
      else chain(src, outerStart, outside) ++ chain(outerStart, start) ++ chain(end, outerEnd)
    val links = around ++ List(linked(left, join), linked(right, join, 1), linked(join, end))
    (join, newCompiler().compile(pojo(operators, links)))
  }

  it should "report a reference inside a loop block, an inner one too, on an operator whose first input comes from outside it" in {
    // Its right input waits for the left one, whose tuples can arrive before this block's state.
    Seq(false, true).foreach { nested =>
      val (join, result) = compileJoin(nested, leftFromOutside = true)
      assert(
        onlyErrorOf(result, join).contains(
          "Interval Join refers to loop variables (/constant -> $i), but its input 'left table' " +
            "is fed from outside the loop block"
        ),
        s"nested = $nested"
      )
    }
  }

  it should "accept a reference inside a loop block, an inner one too, on an operator whose input from outside it waits for one from inside" in {
    Seq(false, true).foreach { nested =>
      val (join, result) = compileJoin(nested, leftFromOutside = false)
      assert(result.operatorIdToError.isEmpty, s"nested = $nested: ${result.operatorIdToError}")
      val (_, descString) = executorInit(result, join)
      assert(sidecarOf(descString) == Map("/constant" -> "i"))
    }
  }

  it should "report a reference inside a loop block on an operator whose input also has a link from outside the block" in {
    // Limit's one input takes the LoopStart's link and an outside one, whose tuples can come first.
    val outside = textInputOp("0")
    val src = textInputOp("0\n1")
    val start = loopStartOp()
    val limit = parsed("""{"limit":"$n","operatorType":"Limit"}""")
    val end = loopEndOp()

    val result = newCompiler().compile(
      pojo(
        List(outside, src, start, limit, end),
        List(linked(src, start), linked(start, limit), linked(outside, limit), linked(limit, end))
      )
    )

    assert(
      onlyErrorOf(result, limit).contains(
        "Limit refers to loop variables (/limit -> $n), but its input port 0 is fed from " +
          "outside the loop block"
      )
    )
  }

  it should "report a reference in a loop block on an operator with an input from a sibling block" in {
    // Inside the outer block, S1 -> Projection -> E1 and S2 -> Limit("$n") -> E2, and Projection
    // -> Limit: neither of Limit's links carries both S1's and S2's state.
    val src = textInputOp("0\n1")
    val outerStart = loopStartOp()
    val (first, project, firstEnd) = (loopStartOp(), projectOp(List("line")), loopEndOp())
    val (second, limit, secondEnd) =
      (loopStartOp(), parsed("""{"limit":"$n","operatorType":"Limit"}"""), loopEndOp())
    val outerEnd = loopEndOp()

    val result = newCompiler().compile(
      pojo(
        List(src, outerStart, first, project, firstEnd, second, limit, secondEnd, outerEnd),
        chain(src, outerStart, first, project, firstEnd, outerEnd) ++
          chain(outerStart, second, limit, secondEnd, outerEnd) :+ linked(project, limit)
      )
    )

    assert(
      onlyErrorOf(result, limit).contains("but its input port 0 is fed from outside the loop block")
    )
  }
}

/**
  * Test-only generated operators whose texts refer to loop variables. The compiler checks their
  * texts on copies it parses from their JSON, and Jackson builds no inner class, so these live
  * here rather than in the spec class.
  */
object WorkflowCompilerSpec {

  /**
    * A test-only generated operator that outputs the input column its text `column` names as "v",
    * read in process_tuple: typed like that column where `typed` says so (as text where the input
    * has no such column), else as text. Generating rejects the column `avoid`, "line" unless set,
    * as a descriptor's own validation would.
    */
  private class ColumnReadingPyOp extends PythonOperatorDescriptor {
    @JsonProperty var column: String = ""
    @JsonProperty var typed: Boolean = false
    @JsonProperty var avoid: String = "line"
    override def generatePythonCode(): String = {
      require(column != avoid, s"column cannot be $avoid")
      s"""class ProcessTupleOperator(UDFOperatorV2):
         |    @overrides
         |    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
         |        yield {"v": tuple_[${decoderExpression(column)}]}
         |""".stripMargin
    }
    override def getOutputSchemas(
        inputSchemas: Map[PortIdentity, Schema]
    ): Map[PortIdentity, Schema] = {
      val named = inputSchemas.values.head.attributes.find(_.getName == column).map(_.getType)
      val vType = if (typed) named.getOrElse(AttributeType.STRING) else AttributeType.STRING
      Map(PortIdentity() -> Schema().add("v", vType))
    }
    override def operatorInfo: OperatorInfo =
      OperatorInfo(
        "Column reading",
        "outputs the input column its text names",
        OperatorGroupConstants.PYTHON_GROUP,
        List(InputPort()),
        List(OutputPort())
      )
  }
}
