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

import com.fasterxml.jackson.annotation.JsonInclude
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{Context, HttpHeaders, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.ExecutionsApi
import org.apache.texera.catalog.backend.SharedEditingService
import org.apache.texera.catalog.model.{ExecuteWorkflow, Execution, ExecutionResult}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.AccessLevel

/**
  * The executions of a workflow, for a caller who is not at its canvas: executing the workflow
  * as it stands, reading how an execution went, and reading the rows it kept. The requests come
  * in here, where the caller is checked as the caller of any route is ([[PermissionFilter]]).
  * The work is the shared editing service's, which holds the workflow as it is being edited:
  * each request is handed to it for the caller ([[SharedEditingService]]).
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class ExecutionsResource(@Context request: SecurityContext, @Context sent: HttpHeaders)
    extends ExecutionsApi {

  // Kept apart from the constructor's parameters, which alone carry @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request
  private val headers: HttpHeaders = sent

  private def user: SessionUser = Views.caller(security)

  /** The caller's token as the request presented it, which the request is handed on with. */
  private def token: String = headers.getHeaderString(HttpHeaders.AUTHORIZATION)

  /**
    * The rid of workflow `rid`, which the caller may read. The filter has checked that the
    * caller may read the resource, and not that the resource is a workflow.
    */
  private def workflow(rid: Integer): Int =
    ResourcesResource
      .require(
        SqlServer.getInstance().createDSLContext(),
        ResourceKindEnum.WORKFLOW,
        rid,
        user,
        AccessLevel.Read
      )
      ._1
      .getRid

  override def executeWorkflow(rid: Integer, asked: ExecuteWorkflow): Execution =
    SharedEditingService.current.execute(
      workflow(rid),
      // A request without a body is refused by the service that reads it, in its words.
      Option(asked).getOrElse(new ExecuteWorkflow()),
      token
    )

  override def getExecution(rid: Integer, eid: Integer, waitSeconds: Integer): Execution =
    SharedEditingService.current.execution(
      workflow(rid),
      eid,
      Option(waitSeconds).map(_.toInt),
      token
    )

  override def readExecutionResult(
      rid: Integer,
      eid: Integer,
      operatorId: String,
      page: Integer,
      limit: Integer
  ): ExecutionResult =
    SharedEditingService.current.result(
      workflow(rid),
      eid,
      operatorId,
      Option(page).map(_.toInt),
      Option(limit).map(_.toInt),
      token
    )
}

object ExecutionsResource {

  /**
    * How a page of a result is written, mixed into [[ExecutionResult]] where the service's JSON
    * is set up: a row keeps a cell that holds nothing, where a field that is absent is
    * otherwise left out.
    */
  trait KeepsEmptyCells {
    @JsonInclude(value = JsonInclude.Include.NON_ABSENT, content = JsonInclude.Include.ALWAYS)
    def getRows: java.util.List[java.util.Map[String, Object]]
  }
}
