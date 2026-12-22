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

package org.apache.texera.amber.operator.source.result

import com.fasterxml.jackson.annotation.{JsonProperty, JsonPropertyDescription}
import com.kjetland.jackson.jsonSchema.annotations.JsonSchemaTitle
import org.apache.texera.amber.core.tuple.{Attribute, Schema}
import org.apache.texera.amber.core.virtualidentity.{ExecutionIdentity, WorkflowIdentity}
import org.apache.texera.amber.core.workflow.{OutputPort, PhysicalOp}
import org.apache.texera.amber.operator.metadata.{OperatorGroupConstants, OperatorInfo}
import org.apache.texera.amber.operator.source.SourceOperatorDescriptor

/**
  * Reads the table a version of a kept result holds: what the compiler makes of a version of a
  * result a workflow reads into a data port (design/workflow-graph.md, step 3). No workflow
  * places one, so the palette does not list it (OperatorMetadataGenerator.compilerMadeTypes).
  * The compiler finds the table and its columns for whoever the workflow is compiled for.
  */
class ResultScanSourceOpDesc extends SourceOperatorDescriptor {

  @JsonProperty(required = true)
  @JsonSchemaTitle("Table")
  @JsonPropertyDescription("Where the table the version holds is")
  var uri: String = ""

  @JsonProperty(required = true)
  @JsonSchemaTitle("Columns")
  @JsonPropertyDescription("The table's columns")
  var columns: List[Attribute] = List.empty

  override def getPhysicalOp(
      workflowId: WorkflowIdentity,
      executionId: ExecutionIdentity
  ): PhysicalOp =
    sourcePhysicalOp(workflowId, executionId, classOf[ResultScanSourceOpExec].getName)

  override def sourceSchema(): Schema = Schema(columns)

  override def operatorInfo: OperatorInfo =
    OperatorInfo(
      userFriendlyName = "Stored Result",
      operatorDescription = "Reads the rows a version of a kept result holds",
      OperatorGroupConstants.INPUT_GROUP,
      inputPorts = List.empty,
      outputPorts = List(OutputPort())
    )
}
