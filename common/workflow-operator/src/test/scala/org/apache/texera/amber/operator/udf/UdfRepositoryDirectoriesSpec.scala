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

package org.apache.texera.amber.operator.udf

import org.apache.texera.amber.core.executor.{
  InputFile,
  InputVersion,
  OpExecInitInfo,
  OpExecWithClassName,
  OpExecWithCode,
  OperatorInputs
}
import org.apache.texera.amber.core.tuple.{Attribute, AttributeType}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.PhysicalOp
import org.apache.texera.amber.operator.udf.java.JavaUdfUiParameterInjector
import org.apache.texera.amber.operator.udf.python.PythonUdfUiParameterInjector
import org.apache.texera.amber.operator.udf.r.RUdfUiParameterInjector
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import _root_.java.nio.file.Paths

class UdfRepositoryDirectoriesSpec extends AnyFlatSpec with Matchers {

  // Where unit 42 has its folder of the file space mounted.
  private val unitFolder = Paths.get("/var/lib/texera/mounts/42")
  private val dataset = "datasets/7/3"
  private val model = "models/9/1"

  private val pythonCode =
    """from pytexera import *
      |
      |class ProcessTupleOperator(UDFOperatorV2):
      |    def process_tuple(self, tuple_, port):
      |        yield tuple_
      |""".stripMargin

  private val rCode = "function() { data.frame() }"

  private val javaCode =
    """import org.apache.texera.amber.operator.udf.java.UiParameter;
      |public class JavaUDFOpExec {
      |  @UiParameter(value="DATA", resource="dataset") public String data;
      |  @UiParameter(value="MODEL", resource="model") public String model;
      |  @UiParameter(value="AGAIN", resource="dataset") public String again;
      |  @UiParameter("label") public String label;
      |}
      |""".stripMargin

  // Each UDF language, with code that takes `parameters` and the injector that writes them in.
  private val languages: Seq[(String, String, (String, List[UiUDFParameter]) => String)] = Seq(
    ("python", pythonCode, PythonUdfUiParameterInjector.inject),
    ("r-tuple", rCode, RUdfUiParameterInjector.inject),
    ("r-table", rCode, RUdfUiParameterInjector.inject),
    ("java", javaCode, JavaUdfUiParameterInjector.inject)
  )

  private def parameter(name: String, inputType: String, value: String): UiUDFParameter = {
    val parameter = new UiUDFParameter
    parameter.attribute = new Attribute(name, AttributeType.STRING)
    parameter.inputType = inputType
    parameter.value = value
    parameter
  }

  // A dataset read through two parameters and a model, beside a value that is the UDF's own and
  // starts as a place does.
  private def parameters(dataset: String, model: String): List[UiUDFParameter] =
    List(
      parameter("DATA", "dataset", dataset),
      parameter("MODEL", "model", model),
      parameter("AGAIN", "dataset", dataset),
      parameter("label", "", "datasets/7")
    )

  // An operator whose plan says its code reads the versions at `places`, each under a name.
  private def operator(info: OpExecInitInfo, places: String*): PhysicalOp =
    PhysicalOp
      .oneToOnePhysicalOp(WorkflowIdentity(1), ExecutionIdentity(1), OperatorIdentity("udf"), info)
      .withInputs(
        OperatorInputs(versions = places.sorted.zipWithIndex.map {
          case (place, i) => InputVersion(s"/dataset/a@x.io/named-$i/v1", place)
        })
      )

  "UdfRepositoryDirectories.mountedUnder" should
    "give the code of every UDF language the directory the unit has each version at" in {
    for ((language, code, inject) <- languages) withClue(s"$language: ") {
      val planned =
        operator(OpExecWithCode(inject(code, parameters(dataset, model)), language), dataset, model)

      val running = UdfRepositoryDirectories.mountedUnder(Some(unitFolder))(planned)

      // The code is what the injector writes for the directories, and nothing else changes.
      running shouldBe planned.copy(opExecInitInfo =
        OpExecWithCode(
          inject(
            code,
            parameters(
              "/var/lib/texera/mounts/42/datasets/7/3",
              "/var/lib/texera/mounts/42/models/9/1"
            )
          ),
          language
        )
      )
    }
  }

  it should "give each of two versions its own directory when the place of one starts as the other's does" in {
    for ((language, code, inject) <- languages) withClue(s"$language: ") {
      // Versions 3 and 31 of one dataset, the second where the code has its model.
      val planned = operator(
        OpExecWithCode(inject(code, parameters("datasets/7/3", "datasets/7/31")), language),
        "datasets/7/3",
        "datasets/7/31"
      )

      UdfRepositoryDirectories.mountedUnder(Some(unitFolder))(planned).opExecInitInfo shouldBe
        OpExecWithCode(
          inject(
            code,
            parameters(
              "/var/lib/texera/mounts/42/datasets/7/3",
              "/var/lib/texera/mounts/42/datasets/7/31"
            )
          ),
          language
        )
    }
  }

  it should "give one directory to a version its plan has under two names, and leave what the plan says it reads as it is" in {
    val files = Seq(InputFile("dataset:///7/3/a.csv", "datasets/7/3/a.csv"))
    val planned = operator(
      OpExecWithCode(
        PythonUdfUiParameterInjector.inject(pythonCode, parameters(dataset, model)),
        "python"
      )
    ).withInputs(
      OperatorInputs(
        files = files,
        versions = Seq(
          InputVersion("/dataset/a@x.io/ds/v3", dataset),
          InputVersion("/dataset/a@x.io/renamed/v3", dataset),
          InputVersion("/model/a@x.io/onset/v1", model)
        )
      )
    )

    val running = UdfRepositoryDirectories.mountedUnder(Some(unitFolder))(planned)

    running.opExecInitInfo shouldBe OpExecWithCode(
      PythonUdfUiParameterInjector.inject(
        pythonCode,
        parameters(
          "/var/lib/texera/mounts/42/datasets/7/3",
          "/var/lib/texera/mounts/42/models/9/1"
        )
      ),
      "python"
    )
    // A worker is handed the names and the places as the plan has them.
    running.inputs shouldBe planned.inputs
  }

  it should "return an operator that reads no dataset or model as it is, on any unit" in {
    val udf = operator(OpExecWithCode(pythonCode, "python"))
    val builtIn = operator(OpExecWithClassName("org.apache.texera.Filter", "{}"))
    // One that reads files, as a scan does, reads no version as a folder.
    val scan = builtIn.withInputs(
      OperatorInputs(files = Seq(InputFile("dataset:///7/3/a.csv", "datasets/7/3/a.csv")))
    )
    for (op <- Seq(udf, builtIn, scan); folder <- Seq(Some(unitFolder), None)) {
      UdfRepositoryDirectories.mountedUnder(folder)(op) should be theSameInstanceAs op
    }
  }

  it should "refuse, on a unit that has no folder of the file space, an operator that reads a dataset or model" in {
    val planned = operator(
      OpExecWithCode(
        PythonUdfUiParameterInjector.inject(pythonCode, parameters(dataset, model)),
        "python"
      ),
      model,
      dataset
    )

    val failure = the[IllegalStateException] thrownBy
      UdfRepositoryDirectories.mountedUnder(None)(planned)

    failure.getMessage shouldBe "Operator udf reads datasets or models (datasets/7/3, " +
      "models/9/1), and this computing unit has no folder of the file space to read them in."
  }

  it should "refuse what is at no place of a version, so that code is given no directory outside the unit's folder" in {
    Seq(
      "../../etc",
      "/etc",
      "datasets/7/../../..",
      "datasets/7/3/a.csv",
      "datasets/7/3/",
      "mounts/43/datasets/7/3",
      "environments/1/1",
      "dataset-1:d4t4",
      ""
    ).foreach { place =>
      withClue(s"'$place': ") {
        // The code names it, as a plan that was made for it would.
        val planned = operator(
          OpExecWithCode(
            PythonUdfUiParameterInjector.inject(pythonCode, parameters(place, model)),
            "python"
          ),
          place,
          model
        )

        val failure = the[IllegalArgumentException] thrownBy
          UdfRepositoryDirectories.mountedUnder(Some(unitFolder))(planned)

        failure.getMessage shouldBe s"Operator udf reads '$place', which is not the place of a " +
          "version of a dataset or of a model in the file space."
      }
    }
  }

  it should "refuse code that does not name a version its plan says it reads" in {
    for ((language, code, inject) <- languages) withClue(s"$language: ") {
      // The code names the dataset alone; the plan says it reads a version of the model too.
      val planned = operator(
        OpExecWithCode(
          inject(code, parameters(dataset, "/model/owner@test.com/iris/v2")),
          language
        ),
        dataset,
        model
      )

      val failure = the[IllegalArgumentException] thrownBy
        UdfRepositoryDirectories.mountedUnder(Some(unitFolder))(planned)

      failure.getMessage shouldBe
        "The code of operator udf does not name models/9/1, which its plan says it reads."
    }
  }

  it should "refuse an operator that reads a dataset or model in no code that names it" in {
    for (
      info <- Seq(
        OpExecWithClassName("org.apache.texera.Filter", "{}"),
        OpExecWithCode(s"""val data = "$dataset"""", "scala")
      )
    ) {
      val failure = the[IllegalArgumentException] thrownBy
        UdfRepositoryDirectories.mountedUnder(Some(unitFolder))(operator(info, dataset))

      failure.getMessage shouldBe "Operator udf reads datasets or models (datasets/7/3), but " +
        "it is no UDF whose code names them."
    }
  }
}
