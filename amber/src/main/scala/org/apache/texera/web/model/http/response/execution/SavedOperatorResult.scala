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

package org.apache.texera.web.model.http.response.execution

/**
  * A saved result that holds for an operator of a workflow as it is now, as `POST
  * /api/executions/saved-results` answers it: the result the user's next execution of the
  * workflow would read in place of computing the port.
  *
  * @param portIndex   which of the operator's output ports
  * @param executionId the execution that keeps it, the newest of the user's that does: the
  *                    result service reads the result as that execution's
  * @param endedAtMs   when the execution that computed it ended, in epoch milliseconds: that
  *                    is `executionId`, or an earlier one whose result it reuses. Null once
  *                    that execution's row is gone
  * @param outputMode  how the result was written, as the result service names it:
  *                    "SINGLE_SNAPSHOT" is a visualization
  * @param version     the number of the version of a result the workflow keeps that holds it,
  *                    one with the same key; None when no version does
  */
case class SavedOperatorResult(
    operatorId: String,
    portIndex: Int,
    executionId: Long,
    endedAtMs: Option[Long],
    outputMode: String,
    rowCount: Long,
    version: Option[Int]
)
