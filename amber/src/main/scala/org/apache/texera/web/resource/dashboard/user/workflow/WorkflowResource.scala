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

import com.fasterxml.jackson.databind.ObjectMapper
import com.fasterxml.jackson.module.scala.DefaultScalaModule
import io.dropwizard.auth.Auth
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  USER,
  WORKFLOW,
  WORKFLOW_COVER_IMAGE,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{DefaultViewEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.apache.texera.web.resource.dashboard.Refusals
import org.apache.texera.web.resource.dashboard.hub.EntityType
import org.apache.texera.web.resource.dashboard.hub.HubResource.recordCloneAction
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource._
import org.apache.texera.web.service.execution.ExecutionExpiry
import org.jooq.impl.DSL
import org.jooq.{Condition, DSLContext, Field}

import java.sql.Timestamp
import java.util
import java.util.UUID
import javax.annotation.security.RolesAllowed
import javax.servlet.http.HttpServletRequest
import javax.ws.rs._
import javax.ws.rs.core.{Context, MediaType}
import scala.collection.mutable.ListBuffer
import scala.jdk.CollectionConverters._
import scala.util.control.NonFatal

/**
  * This file handles various request related to saved-workflows.
  * It sends mysql queries to the MysqlDB regarding the UserWorkflow Table
  * The details of UserWorkflowTable can be found in /sql/texera_ddl.sql
  */

object WorkflowResource {
  private def context: DSLContext =
    SqlServer
      .getInstance()
      .createDSLContext()

  /** Max length of a stored cover-image data URL. */
  private val COVER_IMAGE_MAX_CHARS: Int = 4 * 1024 * 1024

  /** JSON body/response for a workflow's cover image data URL. */
  case class CoverImageRequest(image: String)

  /** JSON body for setting which view a workflow opens in by default (CANVAS or FORM). */
  case class DefaultViewRequest(view: String)

  def getWorkflowName(wid: Integer): String =
    Workflows
      .find(wid)
      .getOrElse(throw new NotFoundException(s"Workflow with id $wid not found"))
      .name

  /**
    * @param accessLevel what the user may do with the workflow, in the words of an access list:
    *                    WRITE for whoever may change it, its owner among them
    */
  case class DashboardWorkflow(
      isOwner: Boolean,
      accessLevel: String,
      ownerName: String,
      workflow: WorkflowEntry,
      ownerId: Integer,
      coverImage: Option[String],
      // Behind the author's working copy? Listings use it to open the published preview instead of
      // the editor -- for the author too, since that is what the entry is showing.
      hasUnpublishedChanges: Boolean = false
  )

  case class WorkflowWithPrivilege(
      name: String,
      description: String,
      wid: Integer,
      content: String,
      creationTime: Timestamp,
      lastModifiedTime: Timestamp,
      isPublished: Boolean,
      readonly: Boolean,
      // Which view this workflow opens in by default (CANVAS or FORM); both load through this endpoint.
      defaultView: DefaultViewEnum,
      // Whether this is the public copy, which whoever the workflow is not theirs or shared with
      // gets: the page shows it as it is, and the shared editing room, which holds the working
      // copy, is not theirs to enter.
      publicCopy: Boolean = false
  )

  case class WorkflowIDs(wids: List[Integer])

  /**
    * A workflow for the copy-producing paths (clone, duplicate, restore-a-version). Copies start
    * unpublished and with nothing pinned.
    */
  def newUnpublishedWorkflow(
      name: String,
      description: String,
      content: String,
      defaultView: DefaultViewEnum
  ): WorkflowEntry =
    WorkflowEntry(
      name = name,
      description = description,
      content = content,
      isPublic = false,
      defaultView = defaultView
    )

  /**
    * The copy a viewer may see, every field at once, and whether it is the public copy: a user the
    * workflow is theirs or shared with sees the author's working copy; everyone else is here only
    * because the workflow is public, and gets the public copy. Taken as a group so a copy cannot
    * end up carrying the published graph under a title the author never published.
    */
  private def copyVisibleTo(
      workflow: WorkflowEntry,
      uid: Integer
  ): (WorkflowPublishService.PublicCopy, Boolean) =
    if (Workflows.reaches(workflow.wid, uid))
      (WorkflowPublishService.workingCopyOf(workflow), false)
    else (WorkflowPublishService.publicCopyOf(workflow), true)

  /**
    * One column as the public sees it: the frozen value while a pin is in place, the live one
    * otherwise. Keyed on the pin rather than on the frozen value being non-null, so a pinned
    * workflow can never fall through to what the author is editing.
    */
  private def publicField(wid: Integer, frozen: Field[String], live: Field[String]) =
    Option(
      context
        .select(WORKFLOW.PUBLISHED_CONTENT, frozen, live)
        .from(Workflows.joined)
        .where(WORKFLOW.WID.eq(wid))
        .fetchOne()
    ).map(row => if (row.value1() != null) row.value2() else row.value3()).orNull

  /** Refuses whoever may not change the workflow `wid`. */
  private def requireWriteAccess(wid: Integer, user: SessionUser): Unit =
    if (Workflows.levelOf(wid, user.getUid) < AccessLevel.Write) {
      throw new ForbiddenException(s"You do not have permission to modify workflow $wid")
    }

  /**
    * Updates operator IDs in the given workflow content by assigning new unique IDs.
    * Each operator ID in the "operators" section is replaced with a new ID of the form:
    * "<operatorType>-operator-<UUID>"
    *
    * @param workflowContent JSON string representing the workflow, containing operator details.
    * @return The updated workflow content with new operator IDs.
    */
  def assignNewOperatorIds(workflowContent: String): String = {
    val objectMapper = new ObjectMapper().registerModule(DefaultScalaModule)
    val operatorIdMap = objectMapper
      .readValue(workflowContent, classOf[Map[String, List[Map[String, String]]]])("operators")
      .map(operator => {
        val oldOperatorId = operator("operatorID")
        val operatorType = operator("operatorType")
        // operator id in frontend: operatorSchema.operatorType + "-operator-" + uuid(); // v4 = UUID.randomUUID().toString
        val newOperatorId = s"$operatorType-operator-${UUID.randomUUID()}"
        oldOperatorId -> newOperatorId
      })
      .toMap

    // replace all old operator ids with new operator ids
    operatorIdMap.foldLeft(workflowContent) {
      case (updatedContent, (oldId, newId)) =>
        updatedContent.replace(oldId, newId)
    }
  }

  /**
    * The workflows the access rule lists for `uid` that meet `where`, each with its owner, its
    * cover and what `uid` may do with it.
    *
    * @param withPublic whether every public workflow is among them, as the hub lists them
    * @param where      a condition on [[Workflows.joined]]
    */
  def dashboardWorkflows(
      uid: Integer,
      where: Condition = DSL.noCondition(),
      withPublic: Boolean = false
  ): List[DashboardWorkflow] = {
    val reached = ResourceAccess.reached(
      context,
      uid,
      ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW),
      withPublic
    )
    context
      .select(
        WORKFLOW.WID,
        RESOURCE.NAME,
        RESOURCE.DESCRIPTION,
        RESOURCE.CREATION_TIME,
        WORKFLOW.LAST_MODIFIED_TIME,
        WORKFLOW.DEFAULT_VIEW,
        RESOURCE.OWNER_UID,
        USER.NAME,
        WORKFLOW_COVER_IMAGE.IMAGE,
        Reached.LEVEL,
        Reached.THROUGH
      )
      .from(Workflows.joined)
      .join(reached)
      .on(Reached.RID.eq(WORKFLOW.WID))
      .leftJoin(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .leftJoin(WORKFLOW_COVER_IMAGE)
      .on(WORKFLOW_COVER_IMAGE.WID.eq(WORKFLOW.WID))
      .where(where)
      .fetch()
      .asScala
      .map { row =>
        val level = Reached.standing(row).level
        DashboardWorkflow(
          level == AccessLevel.Own,
          level.privilege.toString,
          row.get(USER.NAME),
          Workflows.entryIn(row),
          row.get(RESOURCE.OWNER_UID),
          Option(row.get(WORKFLOW_COVER_IMAGE.IMAGE))
        )
      }
      .toList
  }
}

@Produces(Array(MediaType.APPLICATION_JSON))
@Path("/workflow")
class WorkflowResource(expiry: ExecutionExpiry) {

  // Jersey makes a resource for each request, with the service's own expiry.
  def this() = this(ExecutionExpiry.forDeployment)

  /**
    * This method returns all workflow IDs that the user has access to
    *
    * @return WorkflowID[]
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/user-workflow-ids")
  def retrieveIDs(@Auth user: SessionUser): util.List[String] =
    ResourceAccess
      .list(
        context,
        user.getUid,
        where = ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW),
        limit = Int.MaxValue
      )
      .map(_._1.getRid.toString)
      .asJava

  /**
    * This method returns all owner user names of the workflows that the user has access to
    *
    * @return OwnerName[]
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/user-workflow-owners")
  def retrieveOwners(@Auth user: SessionUser): util.List[String] = {
    val reached = ResourceAccess.reached(
      context,
      user.getUid,
      ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW)
    )
    context
      .selectDistinct(USER.EMAIL)
      .from(RESOURCE)
      .join(reached)
      .on(Reached.RID.eq(RESOURCE.RID))
      .join(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .fetchInto(classOf[String])
  }

  /**
    * This method returns the current in-session user's workflow list: the workflows that are
    * theirs, that are shared with them, and that a conversation shared with them made.
    *
    * @return Workflow[]
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/list")
  def retrieveWorkflowsBySessionUser(
      @Auth sessionUser: SessionUser
  ): List[DashboardWorkflow] =
    dashboardWorkflows(sessionUser.getUser.getUid)

  /**
    * This method handles the client request to get a specific workflow to be displayed in canvas
    * at current design, it only takes the workflowID and searches within the database for the matching workflow
    * for future design, it should also take userID as an parameter.
    *
    * @param wid workflow id, which serves as the primary key in the UserWorkflow database
    * @return a json string representing an savedWorkflow
    */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{wid}")
  def retrieveWorkflow(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): WorkflowWithPrivilege = {
    val level = Workflows.documentLevelOf(wid, user.getUid)
    if (level < AccessLevel.Read) {
      throw new ForbiddenException("No sufficient access privilege.")
    }
    val workflow = Workflows
      .findDocument(wid)
      .getOrElse(throw new ForbiddenException("No sufficient access privilege."))
    // A user who only reaches this workflow because it is public is served the pinned copy, not
    // the author's in-progress edits -- all of it, so the graph cannot arrive under a title the
    // author has not published, or in a view the frozen graph does not support. The answer says
    // so, for whoever reads it to show that copy as it is.
    val (visible, publicCopy) = copyVisibleTo(workflow, user.getUid)
    WorkflowWithPrivilege(
      visible.name,
      visible.description,
      workflow.wid,
      visible.content,
      workflow.creationTime,
      workflow.lastModifiedTime,
      workflow.isPublic,
      level < AccessLevel.Write,
      visible.defaultView,
      publicCopy
    )
  }

  /**
    * This method persists the workflow into database: a workflow the user may change is saved,
    * and one that does not exist yet is made, in the conversation the request names if it names
    * one.
    *
    * @param workflow , a workflow
    * @return Workflow, which contains the generated wid if not provided//
    *         TODO: divide into two endpoints -> one for new-workflow and one for updating existing workflow
    */
  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/persist")
  def persistWorkflow(
      workflow: WorkflowEntry,
      @Auth sessionUser: SessionUser,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): WorkflowEntry = {
    val user = sessionUser.getUser
    val level = Workflows.documentLevelOf(workflow.wid, user.getUid)

    val wid =
      if (level >= AccessLevel.Write) {
        saveWorkflowFields(workflow)
        workflow.wid
      } else if (level >= AccessLevel.Read || Workflows.exists(workflow.wid)) {
        // An existing workflow the user may not change, whether or not they may read it.
        throw new ForbiddenException("No sufficient access privilege.")
      } else {
        // This is a new workflow being created (wid is null or doesn't exist in DB)
        insertWorkflow(workflow, user, conversation, project)
      }
    Workflows.findDocument(wid).get
  }

  /**
    * Persists a plain save by updating only what a save is: name, description and content, with
    * the version that leads back to the content it replaces. One transaction, which holds the
    * lock on the workflow's resource row from its start: so two saves at once are one after the
    * other, and each version is the difference from the save before it.
    *
    * `is_public` is not written here. Publishing has its own endpoints (/public, /private), and
    * a save payload does not reliably carry the flag. `default_view` is likewise owned by
    * /set-default-view alone, and the timestamps are not rewritten here, so a save can never
    * clobber a concurrent change to either.
    */
  private def saveWorkflowFields(workflow: WorkflowEntry): Unit =
    Refusals.orRaise(
      SqlServer.withTransaction(context) { tx =>
        tx.select(RESOURCE.RID)
          .from(RESOURCE)
          .where(RESOURCE.RID.eq(workflow.wid))
          .forNoKeyUpdate()
          .fetch()
        val saved = tx
          .select(WORKFLOW.CONTENT)
          .from(WORKFLOW)
          .where(WORKFLOW.WID.eq(workflow.wid))
          .fetchOne(WORKFLOW.CONTENT)
        Resources
          .tryUpdate(
            tx,
            workflow.wid,
            name = Some(workflow.name),
            description = Some(Option(workflow.description))
          )
          .toLeft {
            WorkflowVersionResource.insertVersion(tx, workflow.wid, workflow.content, Some(saved))
            tx.update(WORKFLOW)
              .set(WORKFLOW.CONTENT, workflow.content)
              .where(WORKFLOW.WID.eq(workflow.wid))
              .execute()
          }
      }
    )

  /**
    * Makes the workflow a request describes, owned by `user`, in the conversation and the project
    * the request names. A workflow is born with nothing pinned: of what the request holds, only
    * its name, description, content, default view and whether it is public are used.
    *
    * @return its wid
    */
  private def insertWorkflow(
      workflow: WorkflowEntry,
      user: User,
      conversation: Integer,
      project: Integer
  ): Integer =
    Refusals.orRaise(
      Workflows.create(
        user.getUid,
        workflow.name,
        workflow.description,
        workflow.content,
        workflow.defaultView,
        isPublic = Option(workflow.isPublic).exists(_.booleanValue()),
        createdIn = Option(conversation),
        project = Option(project)
      )
    )

  /**
    * This method duplicates the target workflow, the new workflow name is appended with `_copy`
    *
    * @param workflow , a workflow to be duplicated
    * @return Workflow, which contains the generated wid if not provided
    */
  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/duplicate")
  def duplicateWorkflow(
      workflowIDs: WorkflowIDs,
      @Auth sessionUser: SessionUser,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): List[DashboardWorkflow] = {

    val user = sessionUser.getUser
    // do the permission check first
    for (wid <- workflowIDs.wids) {
      if (Workflows.levelOf(wid, user.getUid) < AccessLevel.Read) {
        throw new ForbiddenException("No sufficient access privilege.")
      }
    }

    val resultWorkflows: ListBuffer[DashboardWorkflow] = ListBuffer()
    try {
      for (wid <- workflowIDs.wids) {
        val oldWorkflow = Workflows.find(wid).get
        // Reached only because it is public? Then the copy is of the published version, title and
        // description included.
        val (source, _) = copyVisibleTo(oldWorkflow, user.getUid)
        val newWorkflow = createWorkflow(
          newUnpublishedWorkflow(
            source.name + "_copy",
            source.description,
            assignNewOperatorIds(source.content),
            // the default view is part of the copy being taken, so it comes from the same source
            source.defaultView
          ),
          sessionUser,
          conversation,
          project
        )
        resultWorkflows += newWorkflow
      }
    } catch {
      case _: BadRequestException | _: ForbiddenException =>
      case NonFatal(exception) =>
        throw new WebApplicationException(exception)
    }
    resultWorkflows.toList
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/clone/{wid}")
  def cloneWorkflow(
      @PathParam("wid") wid: Integer,
      @Auth sessionUser: SessionUser,
      @Context request: HttpServletRequest,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): Integer = {
    if (Workflows.levelOf(wid, sessionUser.getUid) < AccessLevel.Read) {
      throw new ForbiddenException("No sufficient access privilege.")
    }
    val oldWorkflow = Workflows.find(wid).get
    // The hub shows the public copy, so Clone copies that -- for the author too, who already has
    // their latest in the editor. For a private workflow this is the author's own copy.
    val source = WorkflowPublishService.publicCopyOf(oldWorkflow)
    val newWorkflow: DashboardWorkflow = createWorkflow(
      newUnpublishedWorkflow(
        source.name + "_clone",
        source.description,
        assignNewOperatorIds(source.content),
        // a biologist's path is hub -> clone -> use, so the clone keeps the view of what they saw
        source.defaultView
      ),
      sessionUser,
      conversation,
      project
    )

    recordCloneAction(request, sessionUser.getUid, wid, EntityType.Workflow)

    newWorkflow.workflow.wid
  }

  /**
    * This method creates and insert a new workflow to database, in the conversation and the
    * project the request names, if it names them.
    *
    * @param workflow , a workflow to be created
    * @return Workflow, which contains the generated wid if not provided
    */
  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/create")
  def createWorkflow(
      workflow: WorkflowEntry,
      @Auth sessionUser: SessionUser,
      @HeaderParam(Resources.ConversationHeader) conversation: Integer = null,
      @HeaderParam(Resources.ProjectHeader) project: Integer = null
  ): DashboardWorkflow = {
    val user = sessionUser.getUser
    if (workflow.wid != null) {
      throw new BadRequestException("Cannot create a new workflow with a provided id.")
    } else {
      val wid = insertWorkflow(workflow, user, conversation, project)
      DashboardWorkflow(
        isOwner = true,
        AccessLevel.Own.privilege.toString,
        user.getName,
        Workflows.find(wid).get,
        user.getUid,
        None
      )
    }

  }

  /**
    * Deletes workflows from the database, with everything their executions keep in the lake
    * ([[ExecutionExpiry.dropAll]]), which goes before the rows that find it do. An execution
    * that is still open goes like any other: its unit finds its namespace gone and its token of
    * no use, and its run fails.
    *
    * @param workflowIDs The IDs of workflows to delete
    * @param sessionUser Current authenticated user
    * @return Unit, with 204 if all were deleted, or 403 (nothing deleted) if the user does not own one
    */
  @POST
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/delete")
  def deleteWorkflow(workflowIDs: WorkflowIDs, @Auth sessionUser: SessionUser): Unit = {
    val user = sessionUser.getUser

    try {
      // Check every workflow first, so a selection with one the user does not own deletes
      // nothing and drops no table
      if (
        !workflowIDs.wids
          .forall(wid => Workflows.documentLevelOf(wid, user.getUid) == AccessLevel.Own)
      ) {
        throw new ForbiddenException("Only the owner can delete a workflow.")
      }

      // Find all execution IDs related to these workflows
      val eids = context
        .select(WORKFLOW_EXECUTIONS.EID)
        .from(WORKFLOW_EXECUTIONS)
        .join(WORKFLOW_VERSION)
        .on(WORKFLOW_EXECUTIONS.VID.eq(WORKFLOW_VERSION.VID))
        .where(WORKFLOW_VERSION.WID.in(workflowIDs.wids.asJava))
        .fetchInto(classOf[Integer])
        .asScala
        .toList

      eids.foreach(eid => expiry.dropAll(eid.longValue()))

      // Delete workflows in a transaction
      SqlServer.withTransaction(context) { tx =>
        for (wid <- workflowIDs.wids) {
          Workflows.delete(tx, wid)
        }
      }
    } catch {
      case e: ForbiddenException => throw e
      case NonFatal(exception)   => throw new WebApplicationException(exception)
    }
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/name")
  def updateWorkflowName(
      workflow: WorkflowEntry,
      @Auth sessionUser: SessionUser
  ): Unit = {
    if (Workflows.levelOf(workflow.wid, sessionUser.getUid) < AccessLevel.Write) {
      throw new ForbiddenException("No sufficient access privilege.")
    }
    Resources.tryUpdate(context, workflow.wid, name = Some(workflow.name)).foreach(Refusals.raise)
  }

  @POST
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/update/description")
  def updateWorkflowDescription(
      workflow: WorkflowEntry,
      @Auth sessionUser: SessionUser
  ): Unit = {
    if (Workflows.levelOf(workflow.wid, sessionUser.getUid) < AccessLevel.Write) {
      throw new ForbiddenException("No sufficient access privilege.")
    }
    Resources
      .tryUpdate(context, workflow.wid, description = Some(Option(workflow.description)))
      .foreach(Refusals.raise)
  }

  @PUT
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/public/{wid}")
  def makePublic(@PathParam("wid") wid: Integer, @Auth user: SessionUser): Unit = {
    requireWriteAccess(wid, user)
    WorkflowPublishService.publish(wid)
  }

  @PUT
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/private/{wid}")
  def makePrivate(@PathParam("wid") wid: Integer, @Auth user: SessionUser): Unit = {
    requireWriteAccess(wid, user)
    WorkflowPublishService.unpublish(wid)
  }

  /**
    * Pins the author's current version as the public copy, so later edits stop reaching the public.
    * Also how a pin moves forward, which is the only way edits become public while one is in place.
    */
  @POST
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/pin/{wid}")
  def pinLatest(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): WorkflowPublishService.PublishStatus = {
    requirePublishable(wid, user)
    WorkflowPublishService.pinLatest(wid)
  }

  /**
    * Drops the pin, so the public follows the author's latest again. Guarded on write access, the
    * same as pinning: whoever may pin may undo it.
    */
  @DELETE
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/pin/{wid}")
  def unpin(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): WorkflowPublishService.PublishStatus = {
    requirePublishable(wid, user)
    WorkflowPublishService.unpin(wid)
  }

  /** What the share dialog's publish panel reads: published, pinned, and holding edits back. */
  @GET
  @Produces(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/publish-status/{wid}")
  def getPublishStatus(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): WorkflowPublishService.PublishStatus = {
    // Write access rather than read: whether edits are being held back is nobody else's business.
    requireWriteAccess(wid, user)
    WorkflowPublishService.statusOf(wid)
  }

  /** What the pin endpoints need: writable by this user, and published in the first place. */
  private def requirePublishable(wid: Integer, user: SessionUser): Unit = {
    requireWriteAccess(wid, user)
    if (!Workflows.find(wid).exists(_.isPublic)) {
      throw new BadRequestException(s"Workflow $wid is not published")
    }
  }

  /**
    * Set which view a workflow opens in by default (CANVAS or FORM). Only this preference lives
    * in a column; the form's definition travels in workflow.content under `formBinding`, so
    * switching the default never touches it.
    */
  @PUT
  @Consumes(Array(MediaType.APPLICATION_JSON))
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/set-default-view/{wid}")
  def setDefaultView(
      @PathParam("wid") wid: Integer,
      request: DefaultViewRequest,
      @Auth user: SessionUser
  ): Unit = {
    requireWriteAccess(wid, user)
    // lookupLiteral returns null for an unknown literal and for a null/missing body value,
    // so both an out-of-range string and an empty request map to a 400 rather than a 500.
    val view = DefaultViewEnum.lookupLiteral(request.view)
    if (view == null) {
      throw new BadRequestException(s"default_view must be CANVAS or FORM, got: ${request.view}")
    }
    // Update only this column. The preference is deliberately independent of content, so a change
    // must not rewrite the whole row -- doing so would touch content (and could clobber a
    // concurrent save) and bump the last-modified time for a mere preference change.
    context
      .update(WORKFLOW)
      .set(WORKFLOW.DEFAULT_VIEW, view)
      .where(WORKFLOW.WID.eq(wid))
      .execute()
  }

  /** Returns the workflow's cover image; 404 if none set. */
  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{wid}/cover")
  def getCoverImage(@PathParam("wid") wid: Integer, @Auth user: SessionUser): CoverImageRequest = {
    if (Workflows.levelOf(wid, user.getUid) < AccessLevel.Read) {
      throw new ForbiddenException(s"You do not have access to workflow $wid")
    }
    val image = context
      .select(WORKFLOW_COVER_IMAGE.IMAGE)
      .from(WORKFLOW_COVER_IMAGE)
      .where(WORKFLOW_COVER_IMAGE.WID.eq(wid))
      .fetchOne(WORKFLOW_COVER_IMAGE.IMAGE)
    if (image == null) {
      throw new NotFoundException(s"Workflow $wid has no cover image")
    }
    CoverImageRequest(image)
  }

  /** Sets or replaces the workflow's cover image. */
  @PUT
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{wid}/cover")
  def setCoverImage(
      @PathParam("wid") wid: Integer,
      request: CoverImageRequest,
      @Auth user: SessionUser
  ): Unit = {
    requireWriteAccess(wid, user)
    val image = Option(request.image).map(_.trim).getOrElse("")
    if (image.isEmpty) {
      throw new BadRequestException("Cover image is required")
    }
    if (!image.startsWith("data:image/")) {
      throw new BadRequestException("Cover image must be an image data URL")
    }
    if (image.length > COVER_IMAGE_MAX_CHARS) {
      throw new BadRequestException(
        s"Cover image is too large (limit ${COVER_IMAGE_MAX_CHARS / (1024 * 1024)} MB)"
      )
    }
    context
      .insertInto(WORKFLOW_COVER_IMAGE)
      .set(WORKFLOW_COVER_IMAGE.WID, wid)
      .set(WORKFLOW_COVER_IMAGE.IMAGE, image)
      .onConflict(WORKFLOW_COVER_IMAGE.WID)
      .doUpdate()
      .set(WORKFLOW_COVER_IMAGE.IMAGE, image)
      .execute()
  }

  /** Removes the workflow's cover image. Idempotent. */
  @DELETE
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/{wid}/cover")
  def deleteCoverImage(@PathParam("wid") wid: Integer, @Auth user: SessionUser): Unit = {
    requireWriteAccess(wid, user)
    context
      .deleteFrom(WORKFLOW_COVER_IMAGE)
      .where(WORKFLOW_COVER_IMAGE.WID.eq(wid))
      .execute()
  }

  @GET
  @RolesAllowed(Array("REGULAR", "ADMIN"))
  @Path("/type/{wid}")
  def getWorkflowType(@PathParam("wid") wid: Integer): String = {
    // A request for an id that matches no workflow is answered as a workflow that is not there,
    // not as a broken server.
    val workflow = Workflows
      .find(wid)
      .getOrElse(throw new NotFoundException(s"Workflow with id $wid not found"))
    if (workflow.isPublic) {
      "Public"
    } else {
      "Private"
    }
  }

  @GET
  @Produces(Array(MediaType.TEXT_PLAIN))
  @Path("/owner_name")
  def getOwnerName(@QueryParam("wid") wid: Integer): String = {
    if (wid == null)
      throw new BadRequestException("wid is required")
    context
      .select(USER.NAME)
      .from(Workflows.joined)
      .join(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .where(WORKFLOW.WID.eq(wid))
      .fetchOneInto(classOf[String])
  }

  @GET
  @Path("/workflow_name")
  def getWorkflowName(@QueryParam("wid") wid: Integer): String = {
    if (wid == null)
      throw new BadRequestException("wid is required")
    publicField(wid, WORKFLOW.PUBLISHED_NAME, RESOURCE.NAME)
  }

  /** The hub's public view of a workflow: the pinned version if one is pinned, the latest if not. */
  @GET
  @Path("/publicised/{wid}")
  def retrievePublicWorkflow(
      @PathParam("wid") wid: Integer
  ): WorkflowWithPrivilege = {
    val workflow = Workflows
      .find(wid)
      .filter(_.isPublic)
      .getOrElse(throw new NotFoundException(s"Public workflow with id $wid not found"))
    // Name and description come from the public copy for the same reason as the content: a pin has
    // to hold everything on show.
    val publicCopy = WorkflowPublishService.publicCopyOf(workflow)
    WorkflowWithPrivilege(
      publicCopy.name,
      publicCopy.description,
      workflow.wid,
      publicCopy.content,
      workflow.creationTime,
      workflow.lastModifiedTime,
      workflow.isPublic,
      readonly = true,
      // The view freezes with the copy: the form's definition lives inside the content.
      defaultView = publicCopy.defaultView,
      publicCopy = true
    )
  }

  @GET
  @Path("/workflow_description")
  def getWorkflowDescription(@QueryParam("wid") wid: Integer): String = {
    if (wid == null)
      throw new BadRequestException("wid is required")
    publicField(wid, WORKFLOW.PUBLISHED_DESCRIPTION, RESOURCE.DESCRIPTION)
  }

  //TODO Get size from database
  @GET
  @Path("/size")
  @Produces(Array(MediaType.APPLICATION_JSON))
  def getSize(@QueryParam("wid") wids: java.util.List[Integer]): java.util.Map[Integer, Int] = {
    val result = new java.util.HashMap[Integer, Int]()
    if (wids != null && !wids.isEmpty) {
      context
        .select()
        .from(Workflows.joined)
        .where(WORKFLOW.WID.in(wids))
        .fetch()
        .asScala
        .map(Workflows.entryIn)
        .foreach { workflow =>
          // Sized by the copy on show, so the number does not move when the author edits privately.
          val onShow = WorkflowPublishService.publicCopyOf(workflow)
          result.put(workflow.wid, onShow.content.length)
        }
    }
    result
  }
}
