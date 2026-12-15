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

package org.apache.texera.amber.operator.udf.python

import org.apache.texera.amber.operator.udf.{UdfRepositoryDirectories, UiUDFParameter}

import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.amber.core.executor.{
  InputVersion,
  JavaRuntimeCompilation,
  OpExecInitInfo,
  OpExecWithCode
}
import org.apache.texera.amber.operator.TestOperators
import org.apache.texera.amber.operator.udf.java.JavaUDFOpDesc
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType}
import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.{BoundResources, PhysicalOp}
import org.apache.texera.amber.operator.udf.r.{
  RUDFOpDesc,
  RUDFSourceOpDesc,
  RUdfUiParameterInjector
}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import java.nio.file.{Path, Paths}

/**
  * Binds a UDF's datasets and models, in each language a UDF is written in, and gives the
  * result the directories of a computing unit.
  *
  * The fixtures' resolver stands in for one that reads the catalog. No deployment has one: a
  * compile for a run is made with none, and refuses these operators (`WorkflowCompilerSpec`).
  */
class PythonUdfUiParameterSupportSpec extends AnyFlatSpec with Matchers {

  private val code =
    """from pytexera import *
      |
      |class ProcessTupleOperator(UDFOperatorV2):
      |    def process_tuple(self, tuple_, port):
      |        yield tuple_
      |""".stripMargin

  // The two versions the fixtures' resolver pins: to `datasets/1/1` and to `models/2/2`.
  private val datasetPath = "/dataset/owner@x.com/sales/v1"
  private val modelPath = "/model/owner@x.com/iris/v2"
  private val bothVersions =
    Seq(InputVersion(datasetPath, "datasets/1/1"), InputVersion(modelPath, "models/2/2"))

  private def parameter(
      name: String,
      attributeType: AttributeType,
      inputType: String,
      value: String
  ): UiUDFParameter = {
    val parameter = new UiUDFParameter
    parameter.attribute = new Attribute(name, attributeType)
    parameter.inputType = inputType
    parameter.value = value
    parameter
  }

  private def data(value: String = datasetPath): UiUDFParameter =
    parameter("DATA", AttributeType.STRING, "dataset", value)

  private def modelParameter(value: String = modelPath): UiUDFParameter =
    parameter("MODEL", AttributeType.STRING, "model", value)

  // Where a computing unit has its folder of the file space mounted.
  private val unitFolder = Paths.get("/var/lib/texera/mounts/42")

  /** Binds `op` as a plan made to run does, with the fixtures' resolver. */
  private def bind(op: PhysicalOp): BoundResources =
    op.resourceBinding
      .getOrElse(fail("an operator that names a dataset or model must hold a binding"))
      .bind(TestOperators.fixtureRepositoryResolver)

  /** What a worker of a unit that has its folder at `folder` is handed for `op`, bound as `bound`. */
  private def handedToWorkers(
      op: PhysicalOp,
      bound: BoundResources,
      folder: Path = unitFolder
  ): OpExecInitInfo =
    UdfRepositoryDirectories
      .mountedUnder(Some(folder))(
        op.copy(
          opExecInitInfo = bound.opExecInitInfo,
          inputs = op.inputs.withVersions(bound.versions)
        )
      )
      .opExecInitInfo

  private def pinned(name: String, inputType: String, place: String): UiUDFParameter =
    parameter(name, AttributeType.STRING, inputType, place)

  private def mounted(name: String, inputType: String, directory: String): UiUDFParameter =
    parameter(name, AttributeType.STRING, inputType, Paths.get(directory).toString)

  private def udfWith(parameters: UiUDFParameter*): PythonUDFOpDescV2 = {
    val udf = new PythonUDFOpDescV2
    udf.code = code
    udf.uiParameters = parameters.toList
    udf
  }

  private def compile(udf: PythonUDFOpDescV2): PhysicalOp =
    udf.getPhysicalOp(WorkflowIdentity(1L), ExecutionIdentity(1L))

  "A Python UDF's binding" should "hand workers the directory of every resource it names" in {
    val count = parameter("count", AttributeType.INTEGER, "", "7")
    val op = compile(udfWith(data(), modelParameter(), count))

    val pinnedOp = bind(op)

    pinnedOp.versions shouldBe bothVersions
    // The plan names each version's place in the file space, whichever unit runs it.
    pinnedOp.opExecInitInfo shouldBe OpExecWithCode(
      PythonUdfUiParameterInjector.inject(
        code,
        List(
          pinned("DATA", "dataset", "datasets/1/1"),
          pinned("MODEL", "model", "models/2/2"),
          count
        )
      ),
      "python"
    )
    handedToWorkers(op, pinnedOp) shouldBe OpExecWithCode(
      PythonUdfUiParameterInjector.inject(
        code,
        List(
          mounted("DATA", "dataset", "/var/lib/texera/mounts/42/datasets/1/1"),
          mounted("MODEL", "model", "/var/lib/texera/mounts/42/models/2/2"),
          count
        )
      ),
      "python"
    )
    // Binding gives the result; the compile-time view still names the versions.
    op.opExecInitInfo shouldBe OpExecWithCode(
      PythonUdfUiParameterInjector.inject(code, List(data(), modelParameter(), count)),
      "python"
    )
  }

  it should "hand workers each directory under the folder of the unit that runs them" in {
    val op = compile(udfWith(data()))

    handedToWorkers(op, bind(op), Paths.get("/unit/root")) shouldBe OpExecWithCode(
      PythonUdfUiParameterInjector.inject(
        code,
        List(mounted("DATA", "dataset", "/unit/root/datasets/1/1"))
      ),
      "python"
    )
  }

  it should "name a version once, in the order of the names, when several parameters name it" in {
    val again = parameter("AGAIN", AttributeType.STRING, "dataset", datasetPath)
    // The model first: a plan holds the versions in the order of their names, not of the
    // parameters.
    val op = compile(udfWith(modelParameter(), data(), again))

    val pinnedOp = bind(op)

    pinnedOp.versions shouldBe bothVersions
    handedToWorkers(op, pinnedOp) shouldBe OpExecWithCode(
      PythonUdfUiParameterInjector.inject(
        code,
        List(
          mounted("MODEL", "model", "/var/lib/texera/mounts/42/models/2/2"),
          mounted("DATA", "dataset", "/var/lib/texera/mounts/42/datasets/1/1"),
          mounted("AGAIN", "dataset", "/var/lib/texera/mounts/42/datasets/1/1")
        )
      ),
      "python"
    )
  }

  it should "refuse a version its resolver does not pin when the plan is made, not while editing" in {
    // Which versions a user may read is the resolver's to say: one it refuses, for a version
    // that is not there or that its user may not read, is refused here as it refused it.
    val noSuchDataset = "/dataset/owner@x.com/sales/v9"
    val noSuchModel = "/model/owner@x.com/iris/v9"
    for (
      (parameters, refused) <- Seq(
        Seq(data(noSuchDataset)) -> noSuchDataset,
        Seq(modelParameter(noSuchModel)) -> noSuchModel,
        // The dataset is pinned, the model beside it is not.
        Seq(data(), modelParameter(noSuchModel)) -> noSuchModel
      )
    ) {
      // Compiling for the editor looks nothing up.
      val op = compile(udfWith(parameters: _*))
      val failure = the[FileNotFoundException] thrownBy bind(op)
      failure.getMessage should include(refused)
    }
  }

  "An R UDF's binding" should "resolve resource selections for both operators and APIs" in {
    for (source <- Seq(false, true); tuple <- Seq(false, true)) {
      val parameters = List(data(), modelParameter())
      val rCode = "function() { data.frame() }"
      val descriptor = if (source) {
        val udf = new RUDFSourceOpDesc
        udf.code = rCode
        udf.uiParameters = parameters
        udf.useTupleAPI = tuple
        udf
      } else {
        val udf = new RUDFOpDesc
        udf.code = rCode
        udf.uiParameters = parameters
        udf.useTupleAPI = tuple
        udf
      }
      val op = descriptor.getPhysicalOp(WorkflowIdentity(1L), ExecutionIdentity(1L))
      descriptor.uiParameters =
        Nil // A later edit must not change the compiled binding's parameters.
      val pinnedOp = bind(op)
      pinnedOp.versions shouldBe bothVersions
      handedToWorkers(op, pinnedOp) shouldBe OpExecWithCode(
        RUdfUiParameterInjector.inject(
          rCode,
          List(
            mounted("DATA", "dataset", "/var/lib/texera/mounts/42/datasets/1/1"),
            mounted("MODEL", "model", "/var/lib/texera/mounts/42/models/2/2")
          )
        ),
        if (tuple) "r-tuple" else "r-table"
      )
      parameters.head.value shouldBe datasetPath
    }
  }

  "A Java UDF's binding" should "initialize fields with the directories of the selected resources" in {
    for (workers <- Seq(1, 2)) {
      val descriptor = new JavaUDFOpDesc
      descriptor.code = """import org.apache.texera.amber.operator.udf.java.UiParameter;
        |public class JavaUDFOpExec {
        |  @UiParameter(value="DATA", resource="dataset") public String data;
        |  @UiParameter(value="MODEL", resource="model") public String model;
        |}
        |""".stripMargin
      descriptor.workers = workers
      descriptor.uiParameters = List(data(), modelParameter())
      val op = descriptor.getPhysicalOp(WorkflowIdentity(1), ExecutionIdentity(1))
      descriptor.uiParameters = Nil
      val pinnedOp = bind(op)
      pinnedOp.versions shouldBe bothVersions
      val OpExecWithCode(code, language) = handedToWorkers(op, pinnedOp): @unchecked
      language shouldBe "java"
      val cls = JavaRuntimeCompilation.compileCode(code)
      val instance = cls.getDeclaredConstructor().newInstance()
      cls.getField("data").get(instance) shouldBe Paths
        .get("/var/lib/texera/mounts/42/datasets/1/1")
        .toString
      cls.getField("model").get(instance) shouldBe Paths
        .get("/var/lib/texera/mounts/42/models/2/2")
        .toString
    }
  }

}
