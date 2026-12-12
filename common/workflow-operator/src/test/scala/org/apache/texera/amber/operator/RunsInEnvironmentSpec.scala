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

package org.apache.texera.amber.operator

import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.PythonEnvironmentRef
import org.apache.texera.amber.operator.huggingFace.{
  HuggingFaceInferenceOpDesc,
  HuggingFaceSentimentAnalysisOpDesc
}
import org.apache.texera.amber.operator.limit.LimitOpDesc
import org.apache.texera.amber.operator.machineLearning.Scorer.MachineLearningScorerOpDesc
import org.apache.texera.amber.operator.machineLearning.sklearnAdvanced.KNNTrainer.SklearnAdvancedKNNClassifierTrainerOpDesc
import org.apache.texera.amber.operator.metadata.OperatorMetadataGenerator
import org.apache.texera.amber.operator.sklearn.SklearnLogisticRegressionOpDesc
import org.apache.texera.amber.operator.source.apis.reddit.RedditSearchSourceOpDesc
import org.apache.texera.amber.operator.udf.python.PythonUDFOpDescV2
import org.apache.texera.amber.operator.visualization.barChart.BarChartOpDesc
import org.apache.texera.amber.operator.visualization.networkGraph.NetworkGraphOpDesc
import org.apache.texera.amber.operator.visualization.ternaryContour.TernaryContourOpDesc
import org.apache.texera.amber.operator.visualization.wordCloud.WordCloudOpDesc
import org.apache.texera.common.python.BuiltinEnvironments
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class RunsInEnvironmentSpec extends AnyFlatSpec with Matchers {

  private def newOperator(kind: Class[_ <: LogicalOp]): LogicalOp =
    kind.getConstructor().newInstance()

  private def needs(kind: Class[_ <: LogicalOp]): Option[String] =
    newOperator(kind) match {
      case python: RunsInEnvironment => python.requiredEnvironment
      case other                     => fail(s"${other.getClass.getSimpleName} runs no Python")
    }

  "An operator that runs Python" should "need the environment that comes with Texera holding what it imports" in {
    needs(classOf[BarChartOpDesc]) shouldBe Some(BuiltinEnvironments.Plotting)
    needs(classOf[WordCloudOpDesc]) shouldBe Some(BuiltinEnvironments.Plotting)
    // It calls Hugging Face's service and draws what it gets.
    needs(classOf[HuggingFaceInferenceOpDesc]) shouldBe Some(BuiltinEnvironments.Plotting)
    needs(classOf[HuggingFaceSentimentAnalysisOpDesc]) shouldBe Some(
      BuiltinEnvironments.HuggingFace
    )
    needs(classOf[SklearnLogisticRegressionOpDesc]) shouldBe Some(BuiltinEnvironments.ScikitLearn)
    needs(classOf[SklearnAdvancedKNNClassifierTrainerOpDesc]) shouldBe
      Some(BuiltinEnvironments.ScikitLearn)
    needs(classOf[MachineLearningScorerOpDesc]) shouldBe Some(BuiltinEnvironments.ScikitLearn)
    needs(classOf[RedditSearchSourceOpDesc]) shouldBe Some(BuiltinEnvironments.Reddit)
    // A UDF's packages are its user's to pick.
    needs(classOf[PythonUDFOpDescV2]) shouldBe None
  }

  it should "need only environments that come with Texera" in {
    val keys = BuiltinEnvironments.all.map(_.key).toSet
    OperatorMetadataGenerator.operatorTypeMap.keys.map(newOperator).foreach {
      case python: RunsInEnvironment =>
        python.requiredEnvironment.foreach { key =>
          withClue(s"${python.getClass.getSimpleName}: ") { keys should contain(key) }
        }
      case _ =>
    }
  }

  it should "find in the environment it needs what plotly does not bring" in {
    // The network graph imports networkx, and plotly draws a ternary contour only where
    // scikit-image is: neither comes with plotly, so a Plotting without them draws neither.
    needs(classOf[NetworkGraphOpDesc]) shouldBe Some(BuiltinEnvironments.Plotting)
    needs(classOf[TernaryContourOpDesc]) shouldBe Some(BuiltinEnvironments.Plotting)
    val plotting = BuiltinEnvironments.get(BuiltinEnvironments.Plotting).get.requirements
    plotting.map(_.takeWhile(_ != '=')) should contain allOf ("networkx", "scikit-image")
  }

  it should "ask for the environment it needs, and for the one its user picked" in {
    val workflow = WorkflowIdentity(1)
    val execution = ExecutionIdentity(1)
    val chart = new BarChartOpDesc
    chart.getPhysicalOp(workflow, execution).pythonEnvironment shouldBe
      PythonEnvironmentRef.Requested(required = Some(BuiltinEnvironments.Plotting))
    chart.environment = 12
    chart.getPhysicalOp(workflow, execution).pythonEnvironment shouldBe
      PythonEnvironmentRef.Requested(Some(12), Some(BuiltinEnvironments.Plotting))
  }

  it should "offer its user an environment to pick, which an operator that runs no Python does not" in {
    def properties(kind: Class[_ <: LogicalOp]) =
      OperatorMetadataGenerator.generateOperatorJsonSchema(kind).get("properties")
    val picker = properties(classOf[BarChartOpDesc]).get("environment")
    picker.get("type").asText shouldBe "integer"
    picker.get("widget").get("formlyConfig").get("type").asText shouldBe "environment"
    properties(classOf[PythonUDFOpDescV2]).has("environment") shouldBe true
    properties(classOf[LimitOpDesc]).has("environment") shouldBe false
  }

  "OperatorMetadataGenerator" should "tell the property panel which environment an operator needs" in {
    def told(kind: Class[_ <: LogicalOp]) =
      OperatorMetadataGenerator
        .generateOperatorMetadata(kind)
        .additionalMetadata
        .requiredEnvironment
    told(classOf[BarChartOpDesc]) shouldBe Some(BuiltinEnvironments.Plotting)
    told(classOf[PythonUDFOpDescV2]) shouldBe None
    told(classOf[LimitOpDesc]) shouldBe None
  }
}
