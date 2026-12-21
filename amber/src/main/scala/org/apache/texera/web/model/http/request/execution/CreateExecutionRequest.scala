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

package org.apache.texera.web.model.http.request.execution

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.annotation.JsonDeserialize

/**
  * The replay log of earlier execution `eid` of the workflow, read up to `interaction`, the id of
  * an embedded control message.
  */
case class ReplayExecutionInfo(
    @JsonDeserialize(contentAs = classOf[java.lang.Long])
    eid: Long,
    interaction: String
)

/**
  * The body of `POST /api/executions`: an execution of workflow `wid` to create, to run on
  * computing unit `computingUnitId`.
  *
  * @param executionName empty for the default name
  * @param workflow      the workflow as it stands in its room, unsaved edits included, with the
  *                      settings it runs under (design/workflow-graph.md, "How A Run Is Asked
  *                      For"). The Dashboard hands it to the compiling service as it is, and
  *                      reads nothing in it.
  * @param warehouseId   the user_warehouse row the run writes into: required while per-user
  *                      warehouses are enabled, refused while they are disabled
  *                      ([[org.apache.texera.web.service.execution.ExecutionWarehouse]])
  * @param target        the result the run executes up to ("Execute To"): only the operation
  *                      that makes it and the operations upstream of it are compiled. None for
  *                      the whole workflow.
  */
case class CreateExecutionRequest(
    wid: Long,
    executionName: String = "",
    workflow: JsonNode,
    emailNotificationEnabled: Boolean = false,
    computingUnitId: Int,
    @JsonDeserialize(contentAs = classOf[java.lang.Integer])
    warehouseId: Option[Int],
    replayFromExecution: Option[ReplayExecutionInfo],
    target: Option[String] = None
)
