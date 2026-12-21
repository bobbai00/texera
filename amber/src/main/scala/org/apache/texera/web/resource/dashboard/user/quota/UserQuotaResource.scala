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

package org.apache.texera.web.resource.dashboard.user.quota

import io.dropwizard.auth.Auth
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.ResourceAccess
import org.apache.texera.web.resource.dashboard.user.dataset.utils.DatasetStatisticsUtils.getUserCreatedDatasets
import org.apache.texera.web.resource.dashboard.user.quota.UserQuotaResource._
import org.apache.texera.web.resource.dashboard.user.workflow.{
  WorkflowExecutionsResource,
  Workflows
}
import org.apache.texera.web.service.execution.ExecutionExpiry

import java.util
import javax.annotation.security.RolesAllowed
import javax.ws.rs._
import javax.ws.rs.core.MediaType
import scala.jdk.CollectionConverters._

object UserQuotaResource {
  private def context =
    SqlServer
      .getInstance()
      .createDSLContext()

  case class Workflow(
      userId: Integer,
      workflowId: Integer,
      workflowName: String,
      creationTime: Long,
      lastModifiedTime: Long
  )

  case class DatasetQuota(
      did: Integer,
      name: String,
      creationTime: Long,
      size: Long
  )

  /**
    * What an execution holds in the lake.
    *
    * @param storedBytes the bytes of its tables, as measured when it was closed, and again
    *                    when its results expired; 0 while it is open, since nothing is measured
    *                    under a run
    */
  case class QuotaStorage(
      eid: Integer,
      workflowId: Integer,
      workflowName: String,
      storedBytes: Long
  )

  /** The workflows `uid` owns: not the drafts of their sessions, which are rows of the workflow table too. */
  def getUserCreatedWorkflow(uid: Integer): List[Workflow] =
    context
      .select(
        WORKFLOW.WID,
        RESOURCE.NAME,
        RESOURCE.CREATION_TIME,
        WORKFLOW.LAST_MODIFIED_TIME
      )
      .from(Workflows.joined)
      .where(RESOURCE.OWNER_UID.eq(uid).and(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)))
      .fetch()
      .asScala
      .map(workflowRecord =>
        Workflow(
          uid,
          workflowRecord.get(WORKFLOW.WID),
          workflowRecord.get(RESOURCE.NAME),
          workflowRecord.get(RESOURCE.CREATION_TIME).getTime,
          workflowRecord.get(WORKFLOW.LAST_MODIFIED_TIME).getTime
        )
      )
      .toList

  /** The workflows that are the user's, shared with them, or made in a conversation shared with them. */
  def getUserAccessedWorkflow(uid: Integer): util.List[Integer] =
    ResourceAccess
      .list(
        context,
        uid,
        where = ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW),
        limit = Int.MaxValue
      )
      .map(_._1.getRid)
      .asJava

  /** What each execution user `uid` created holds in the lake, newest first, in one query. */
  def getUserQuotaSize(uid: Integer): Array[QuotaStorage] =
    context
      .select(
        WORKFLOW_EXECUTIONS.EID,
        WORKFLOW_VERSION.WID,
        RESOURCE.NAME,
        WORKFLOW_EXECUTIONS.STORED_BYTES
      )
      .from(WORKFLOW_EXECUTIONS)
      .leftJoin(WORKFLOW_VERSION)
      .on(WORKFLOW_EXECUTIONS.VID.eq(WORKFLOW_VERSION.VID))
      .leftJoin(RESOURCE)
      .on(RESOURCE.RID.eq(WORKFLOW_VERSION.WID))
      .where(WORKFLOW_EXECUTIONS.UID.eq(uid))
      .orderBy(WORKFLOW_EXECUTIONS.EID.desc)
      .fetch()
      .asScala
      .map(record =>
        QuotaStorage(
          record.get(WORKFLOW_EXECUTIONS.EID),
          record.get(WORKFLOW_VERSION.WID),
          record.get(RESOURCE.NAME),
          Option(record.get(WORKFLOW_EXECUTIONS.STORED_BYTES)).map(_.longValue()).getOrElse(0L)
        )
      )
      .toArray

  /**
    * Deletes execution `eid`, with everything it keeps in the lake.
    *
    * @throws WebApplicationException 409 if it is still open
    */
  def deleteExecutionCollection(
      eid: Integer,
      expiry: ExecutionExpiry = ExecutionExpiry.forDeployment
  ): Unit = {
    WorkflowExecutionsResource.removeAllExecutionFiles(Array(eid), expiry)
  }
}

@Path("/quota")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class UserQuotaResource(expiry: ExecutionExpiry) {

  // Jersey makes a resource for each request, with the service's own expiry.
  def this() = this(ExecutionExpiry.forDeployment)

  @GET
  @Path("/created_datasets")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getCreatedDatasets(@Auth current_user: SessionUser): List[DatasetQuota] = {
    getUserCreatedDatasets(current_user.getUid)
  }

  @GET
  @Path("/created_workflows")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getCreatedWorkflow(@Auth current_user: SessionUser): List[Workflow] = {
    getUserCreatedWorkflow(current_user.getUid)
  }

  @GET
  @Path("/access_workflows")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getAccessedWorkflow(@Auth current_user: SessionUser): util.List[Integer] = {
    getUserAccessedWorkflow(current_user.getUid)
  }

  @GET
  @Path("/user_quota_size")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getUserQuota(@Auth current_user: SessionUser): Array[QuotaStorage] = {
    getUserQuotaSize(current_user.getUid)
  }

  @DELETE
  @Path("/deleteCollection/{eid}")
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  def deleteCollection(
      @PathParam("eid") eid: Integer,
      @Auth current_user: SessionUser
  ): Unit = {
    WorkflowExecutionsResource.validateUserCanAccessExecutions(
      current_user.getUid,
      Seq(eid),
      requireWrite = true
    )
    deleteExecutionCollection(eid, expiry)
  }
}
