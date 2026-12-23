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
  * The message of a chat that a run is asked for in: the agent asks for a run for the person whose
  * message it answers (design/workflow-graph.md, "Step 4").
  *
  * @param conversation the chat, by its rid
  * @param seq          the message's place in the chat, counted from 1
  */
case class AskedIn(conversation: Int, seq: Int)

/**
  * The agent that asks for a run for its user (design/workflow-graph.md, "Step 5").
  *
  * @param name           what it goes by
  * @param askedIn        the chat message it answers by asking, where it answers one
  * @param awaitsApproval whether a person has to approve the run before it starts, as in the
  *                       agent's manual mode
  */
case class AskingAgent(
    name: String,
    askedIn: Option[AskedIn] = None,
    awaitsApproval: Boolean = false
)

/**
  * The body of `POST /api/executions`: an execution of workflow `wid` to create, to run on
  * computing unit `computingUnitId`.
  *
  * @param executionName empty for the default name
  * @param workflow      the workflow as it stands in its room, unsaved edits included, with the
  *                      settings it runs under (design/workflow-graph.md, "How A Run Is Asked
  *                      For"). The Dashboard keeps it as a version of the workflow, which the
  *                      execution names as what it ran, and hands it to the compiling service as
  *                      it is.
  * @param warehouseId   the user_warehouse row the run writes into: required while per-user
  *                      warehouses are enabled, refused while they are disabled
  *                      ([[org.apache.texera.web.service.execution.ExecutionWarehouse]])
  * @param target        the result the run executes up to ("Execute To"): only the operation
  *                      that makes it and the operations upstream of it are compiled. None for
  *                      the whole workflow.
  * @param agent         the agent that asks for the run for its user; None for a run a person
  *                      asks for themselves
  * @param approverUid   who approved the run before it was asked for, when the agent asked
  *                      someone in the chat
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
    target: Option[String] = None,
    agent: Option[AskingAgent] = None,
    @JsonDeserialize(contentAs = classOf[java.lang.Integer])
    approverUid: Option[Int] = None
)
