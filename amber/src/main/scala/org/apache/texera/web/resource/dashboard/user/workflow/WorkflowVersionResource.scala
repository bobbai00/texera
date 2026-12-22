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

package org.apache.texera.web.resource.dashboard.user.workflow

import io.dropwizard.auth.Auth
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.WORKFLOW_VERSION
import org.apache.texera.dao.jooq.generated.tables.pojos.WorkflowVersion
import org.apache.texera.resource.{
  AccessLevel,
  Resources,
  Versions,
  WorkflowContents,
  WorkflowLineage
}
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.{
  DashboardWorkflow,
  newUnpublishedWorkflow
}
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowVersionResource._
import org.jooq.DSLContext
import org.jooq.impl.DSL

import java.sql.Timestamp
import javax.annotation.security.RolesAllowed
import javax.ws.rs._
import javax.ws.rs.core.MediaType
import scala.jdk.CollectionConverters.IterableHasAsScala

/**
  * The versions of workflows. Each version holds the whole content of the workflow it was saved
  * as; the tables are in /sql/texera_ddl.sql.
  */
object WorkflowVersionResource {
  private def context: DSLContext =
    SqlServer
      .getInstance()
      .createDSLContext()

  /**
    * Whether this user may read the workflow's revision history.
    *
    * Read access is enough while nothing is pinned: the public copy is then the author's latest, and
    * its history is the history of what everyone can already see. A pin changes that -- the versions
    * saved after the pinned one hold the edits the pin is holding back, so handing the history to a
    * public viewer would hand them those edits.
    */
  private def canReadHistory(wid: Integer, uid: Integer): Boolean =
    Workflows.levelOf(wid, uid) >= AccessLevel.Read &&
      (Workflows.reaches(wid, uid) || Workflows.find(wid).forall(_.publishedContent == null))

  /**
    * Records that the workflow's content is now `content`, in one transaction ([[keep]]). The
    * workflow's own content keeps the places as they were last saved.
    */
  def insertVersion(ctx: DSLContext, wid: Integer, content: String): Unit =
    SqlServer.withTransaction(ctx)(keep(_, wid, content))

  /**
    * The version of workflow `wid` that holds `content`: a new one, with its lineage, what the
    * content names ([[WorkflowLineage.record]]), unless the newest holds it already but for the
    * places of its nodes ([[WorkflowContents.sameButPlaces]]). A workflow without a version gets
    * its first. A version is never changed once it is written, because an execution names the
    * version that ran: a save keeps its content so, and so does an execution, what it was sent
    * (design/workflow-graph.md, "The Record Of What Ran").
    *
    * It holds the workflow's lock until the transaction ends ([[Versions.lock]]), so of two that
    * keep the same content at once, the second finds the first's version.
    *
    * @param ctx the transaction to keep it in
    * @return the version's vid
    */
  def keep(ctx: DSLContext, wid: Integer, content: String): Integer = {
    val current = objectMapper.readTree(content)
    Versions.lock(ctx, wid)
    newestOf(ctx, wid)
      .filter(newest =>
        WorkflowContents.sameButPlaces(objectMapper.readTree(newest.getContent), current)
      )
      .map(_.getVid)
      .getOrElse {
        val version = insertNewVersion(ctx, wid, content)
        WorkflowLineage.record(ctx, version.getVid, current)
        version.getVid
      }
  }

  /**
    * The newest version of workflow `wid`: its content as it was last saved beyond the places of
    * its nodes.
    *
    * @throws NotFoundException if the workflow has no version: every workflow gets its first as
    *                           it is made ([[Workflows.create]])
    */
  def getLatestVersion(wid: Integer): Integer =
    Option(
      context
        .select(DSL.max(WORKFLOW_VERSION.VID))
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.WID.eq(wid))
        .fetchOne(0, classOf[Integer])
    ).getOrElse(throw new NotFoundException(s"Workflow $wid has no version."))

  /** The newest version of workflow `wid`, with its content, if it has one. */
  private def newestOf(ctx: DSLContext, wid: Integer): Option[WorkflowVersion] =
    Option(
      ctx
        .selectFrom(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.WID.eq(wid))
        .orderBy(WORKFLOW_VERSION.VID.desc())
        .limit(1)
        .fetchOneInto(classOf[WorkflowVersion])
    )

  /**
    * Inserts a version of workflow `wid`, numbered after the versions it has.
    *
    * @param ctx the transaction to insert in, so that the number it takes stays its own
    */
  private def insertNewVersion(ctx: DSLContext, wid: Integer, content: String): WorkflowVersion = {
    val version = ctx.newRecord(WORKFLOW_VERSION)
    version.setWid(wid)
    version.setVno(Versions.next(ctx, wid, WORKFLOW_VERSION.WID, WORKFLOW_VERSION.VNO))
    version.setContent(content)
    version.insert()
    version.into(classOf[WorkflowVersion])
  }

  private def entryOf(version: WorkflowVersion): VersionEntry =
    VersionEntry(version.getVid, version.getVno, version.getCreationTime, version.getContent)

  /**
    * A version as the history lists it.
    *
    * @param vNo     the version's number in its workflow, whose versions are numbered from 1 in
    *                   the order they were saved: what a change to the workflow is told it saved
    * @param content the whole content of the workflow the version was saved as, as JSON text
    */
  case class VersionEntry(vId: Integer, vNo: Integer, creationTime: Timestamp, content: String)

}

@Path("/version")
@Produces(Array(MediaType.APPLICATION_JSON))
class WorkflowVersionResource {

  /**
    * This method returns the versions of a workflow given by its ID
    *
    * @return versions[]
    */
  @GET
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{wid}")
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  def retrieveVersionsOfWorkflow(
      @PathParam("wid") wid: Integer,
      @Auth sessionUser: SessionUser
  ): List[VersionEntry] = {
    val user = sessionUser.getUser
    if (!canReadHistory(wid, user.getUid)) {
      List()
    } else {
      context
        .select(
          WORKFLOW_VERSION.VID,
          WORKFLOW_VERSION.VNO,
          WORKFLOW_VERSION.CREATION_TIME,
          WORKFLOW_VERSION.CONTENT
        )
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.WID.eq(wid))
        .orderBy(WORKFLOW_VERSION.CREATION_TIME.desc())
        .fetchInto(classOf[WorkflowVersion])
        .asScala
        .map(entryOf)
        .toList
    }
  }

  /**
    * The workflow as it was saved at version `vid`: its content is the version's, and its
    * creation and modification times are when the version was saved.
    *
    * @param wid the workflow
    * @param vid a version of it
    */
  @GET
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/{wid}/{vid}")
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  def retrieveWorkflowVersion(
      @PathParam("wid") wid: Integer,
      @PathParam("vid") vid: Integer,
      @Auth sessionUser: SessionUser
  ): WorkflowEntry = {
    val user = sessionUser.getUser
    if (!canReadHistory(wid, user.getUid)) {
      throw new ForbiddenException("No sufficient access privilege.")
    }
    val workflow = Workflows
      .find(wid)
      .getOrElse(throw new NotFoundException(s"Workflow with id $wid not found"))
    val version = Option(
      context
        .selectFrom(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.VID.eq(vid))
        .and(WORKFLOW_VERSION.WID.eq(wid))
        .fetchOneInto(classOf[WorkflowVersion])
    ).getOrElse(throw new NotFoundException(s"Workflow $wid has no version $vid."))
    workflow.copy(
      content = version.getContent,
      creationTime = version.getCreationTime,
      lastModifiedTime = version.getCreationTime
    )
  }

  @POST
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/clone/{vid}")
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  def cloneVersion(
      @PathParam("vid") vid: Integer,
      @Auth sessionUser: SessionUser,
      requestBody: java.util.Map[String, Int],
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null
  ): Integer = {
    val displayedVersionId = requestBody.get("displayedVersionId")

    // Fetch the workflow ID (`wid`) associated with the specified version (`vid`)
    val versionRecord = Option(
      context
        .select(WORKFLOW_VERSION.WID)
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.VID.eq(vid))
        .fetchOne()
    ).getOrElse {
      throw new NotFoundException(s"Version ID $vid not found.")
    }
    val wid = versionRecord.get(WORKFLOW_VERSION.WID)
    // Use retrieveWorkflowVersion to get the specified version of the workflow
    val workflowVersion = retrieveWorkflowVersion(wid, vid, sessionUser)
    // Generate a new name for the cloned workflow
    val newWorkflowName = s"${workflowVersion.name}_v${displayedVersionId}_copy"
    // Create a new workflow based on the retrieved version
    val workflowResource = new WorkflowResource()
    val newWorkflow: DashboardWorkflow =
      try {
        workflowResource.createWorkflow(
          newUnpublishedWorkflow(
            newWorkflowName,
            workflowVersion.description,
            WorkflowContents.withNewIds(workflowVersion.content),
            // carry the workflow's current default-view preference onto the clone
            workflowVersion.defaultView
          ),
          sessionUser,
          conversation
        )
      } catch {
        // A request the service refuses, such as a conversation the user may not write in, is
        // answered as that refusal.
        case refusal: ClientErrorException => throw refusal
        case e: Exception =>
          throw new InternalServerErrorException(
            "An error occurred while creating the cloned workflow."
          )
      }
    newWorkflow.workflow.wid
  }
}
