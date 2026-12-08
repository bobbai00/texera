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
  * The body of `POST /api/executions/saved-results`: workflow `wid` as its editor holds it now,
  * to be told which saved results hold for it.
  *
  * @param logicalPlan the workflow, or the part of it to ask about, as a request to create an
  *                    execution sends it
  * @param warehouseId the user_warehouse row the next execution would keep its results in, as
  *                    a request to create one names it: a result is found in that warehouse
  */
case class SavedResultsRequest(
    wid: Long,
    logicalPlan: JsonNode,
    @JsonDeserialize(contentAs = classOf[java.lang.Integer])
    warehouseId: Option[Int]
)
