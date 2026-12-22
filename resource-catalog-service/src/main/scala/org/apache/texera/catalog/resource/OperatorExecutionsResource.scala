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
package org.apache.texera.catalog.resource

import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{Context, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.OperatorExecutionsApi
import org.apache.texera.catalog.model.{OperatorExecutionHistory, OperatorExecutionPage}
import org.apache.texera.catalog.{Catalog, OperatorExecutions}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.AccessLevel

import scala.jdk.CollectionConverters._

/**
  * What executions recorded of the operations of a workflow ([[OperatorExecutions]]): the
  * executions of an operation, and the history of what one made, as the caller may read them.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class OperatorExecutionsResource(@Context request: SecurityContext) extends OperatorExecutionsApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  override def listOperatorExecutions(
      rid: Integer,
      operatorId: String,
      limit: Integer,
      cursor: String
  ): OperatorExecutionPage = {
    val db = SqlServer.getInstance().createDSLContext()
    ResourcesResource.require(db, ResourceKindEnum.WORKFLOW, rid, user, AccessLevel.Read)
    val size = Catalog.pageSize(Option(limit).map(_.intValue).getOrElse(0))
    val offset = Views.offsetOf(cursor)
    val items = OperatorExecutions.page(db, rid, operatorId, user.getUid, size, offset)
    new OperatorExecutionPage()
      .items(items.asJava)
      .nextCursor(Views.nextCursor(offset, size, items.size))
  }

  override def getOperatorExecutionHistory(
      rid: Integer,
      eid: Integer,
      operatorId: String
  ): OperatorExecutionHistory = {
    val db = SqlServer.getInstance().createDSLContext()
    ResourcesResource.require(db, ResourceKindEnum.WORKFLOW, rid, user, AccessLevel.Read)
    new OperatorExecutionHistory()
      .items(OperatorExecutions.history(db, rid, eid, operatorId, user.getUid).asJava)
  }
}
