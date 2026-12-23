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
import jakarta.ws.rs.core.{Context, HttpHeaders, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.{ExecutionsApi, OperatorTypesApi, WorkflowGraphsApi}
import org.apache.texera.catalog.backend.SharedEditingService
import org.apache.texera.catalog.model._
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.resource.AccessLevel
import org.jooq.DSLContext

import java.util.{List => JList}
import scala.jdk.CollectionConverters._

/**
  * The routes whose work is the shared editing service's, which holds each workflow as it is
  * being edited: reading and changing a workflow, executing it as it stands, reading how an
  * execution went and the rows it kept, and the operator types a workflow is made of. The
  * requests come in here, where the caller is checked as the caller of any route is
  * ([[PermissionFilter]]), and each is handed to that service for the caller
  * ([[SharedEditingService]]).
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class SharedEditingResource(@Context request: SecurityContext, @Context sent: HttpHeaders)
    extends WorkflowGraphsApi
    with ExecutionsApi
    with OperatorTypesApi {

  // Kept apart from the constructor's parameters, which alone carry @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request
  private val headers: HttpHeaders = sent

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  private def sharedEditing: SharedEditingService = SharedEditingService.current

  /**
    * Workflow `rid`, which the caller may read. The filter has checked the caller's access to the
    * resource, and not that the resource is a workflow.
    */
  private def workflow(db: DSLContext, rid: Integer): ResourceRecord =
    ResourcesResource.require(db, ResourceKindEnum.WORKFLOW, rid, user, AccessLevel.Read)._1

  private def wid(rid: Integer): Int = workflow(ctx, rid).getRid

  override def getWorkflowGraph(
      rid: Integer,
      conversation: Integer,
      agent: String,
      agentMode: AgentMode,
      message: Integer
  ): WorkflowGraph = {
    val db = ctx
    val read = workflow(db, rid)
    ResourcesResource.recordRead(db, user, conversation, read)
    sharedEditing.workflowGraph(read.getRid, headers)
  }

  override def editWorkflow(
      rid: Integer,
      edit: WorkflowEdit,
      conversation: Integer,
      agent: String,
      agentMode: AgentMode,
      message: Integer
  ): EditedWorkflow =
    // Here and below, a request without a body is refused by the service that reads it, in its words.
    sharedEditing.edit(wid(rid), Option(edit).getOrElse(new WorkflowEdit()), headers)

  override def executeWorkflow(
      rid: Integer,
      asked: ExecuteWorkflow,
      conversation: Integer,
      agent: String,
      agentMode: AgentMode,
      message: Integer
  ): Execution =
    sharedEditing.execute(wid(rid), Option(asked).getOrElse(new ExecuteWorkflow()), headers)

  override def getExecution(
      rid: Integer,
      eid: Integer,
      waitSeconds: Integer,
      conversation: Integer,
      agent: String,
      agentMode: AgentMode,
      message: Integer
  ): Execution =
    sharedEditing.execution(wid(rid), eid, Option(waitSeconds).map(_.toInt), headers)

  override def readExecutionResult(
      rid: Integer,
      eid: Integer,
      result: String,
      page: Integer,
      limit: Integer,
      conversation: Integer,
      agent: String,
      agentMode: AgentMode,
      message: Integer
  ): ExecutionResult =
    sharedEditing.executionResult(
      wid(rid),
      eid,
      result,
      Option(page).map(_.toInt),
      Option(limit).map(_.toInt),
      headers
    )

  override def listOperatorTypes(): OperatorTypeList = sharedEditing.operatorTypes(headers)

  override def getOperatorSchemas(operatorTypes: JList[String]): OperatorTypeSchemaList =
    sharedEditing.operatorSchemas(operatorTypes.asScala.toSeq, headers)
}
