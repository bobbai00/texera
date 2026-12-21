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

import com.flipkart.zjsonpatch.{JsonDiff, JsonPatch}
import io.dropwizard.auth.Auth
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.auth.SessionUser
import org.apache.texera.common.config.UserSystemConfig
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{WORKFLOW, WORKFLOW_VERSION}
import org.apache.texera.dao.jooq.generated.tables.pojos.WorkflowVersion
import org.apache.texera.resource.{AccessLevel, Resources, Versions, WorkflowLineage}
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.{
  DashboardWorkflow,
  assignNewOperatorIds,
  newUnpublishedWorkflow
}
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowVersionResource._
import org.jooq.DSLContext

import java.sql.Timestamp
import javax.annotation.security.RolesAllowed
import javax.ws.rs._
import javax.ws.rs.core.MediaType
import scala.jdk.CollectionConverters.IterableHasAsScala

/**
  * This file handles various request related to workflows versions.
  * The details of the mysql tables can be found in /sql/texera_ddl.sql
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
    * its history is the history of what everyone can already see. A pin changes that -- replaying a
    * version folds deltas back from the author's *current* content, so handing the history to a
    * public viewer would hand them the edits the pin is holding back.
    */
  private def canReadHistory(wid: Integer, uid: Integer): Boolean =
    Workflows.documentLevelOf(wid, uid) >= AccessLevel.Read &&
      (Workflows.reaches(wid, uid) ||
        Workflows.findDocument(wid).forall(_.publishedContent == null))
  // constant to indicate versions should be aggregated if they are within the specified time limit
  private final val AGGREGATE_TIME_LIMIT_MILLSEC =
    UserSystemConfig.workflowVersionCollapseIntervalInMinutes * 60000
  // list of Json keys in the diff patch that are considered UNimportant
  private final val VERSION_UNIMPORTANCE_RULES = List("/operatorPositions/")
  private final val SNAPSHOT_UNIMPORTANCE_RULES = List("replace")

  /**
    * Records that the workflow's content is now `content`: a version that holds the patch
    * leading from it back to `previous`, with its lineage, what the content names
    * ([[WorkflowLineage.record]]), in one transaction. A new workflow (`previous` is None) gets a
    * version even when it is empty; a saved one gets a version only when its content changed.
    */
  def insertVersion(
      ctx: DSLContext,
      wid: Integer,
      content: String,
      previous: Option[String]
  ): Unit = {
    val current = objectMapper.readTree(content)
    val patch = JsonDiff.asJson(current, objectMapper.readTree(previous.getOrElse("{}")))
    if (previous.isEmpty || !patch.isEmpty) {
      SqlServer.withTransaction(ctx) { tx =>
        val version = insertNewVersion(tx, wid, patch.toString)
        WorkflowLineage.record(tx, version.getVid, current)
      }
    }
  }

  /**
    * This function retrieves the latest version of a workflow
    *
    * @param wid
    * @return vid
    */
  def getLatestVersion(wid: Integer): Integer = {
    val versions = context
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .fetchInto(classOf[Integer])
      .asScala
      .toList
    // for backwards compatibility check, old constructed versions would follow the old design by not saving the current
    // version as an empty delta, so should do the check and create one once
    // TODO should remove the check when all versions in the DB follow latest design
    if (versions.isEmpty) {
      // The version is the workflow's content as it is, which its lineage is written from.
      return SqlServer.withTransaction(context) { tx =>
        val version = insertNewVersion(tx, wid, "[]")
        Option(tx.select(WORKFLOW.CONTENT).from(WORKFLOW).where(WORKFLOW.WID.eq(wid)).fetchOne())
          .foreach(row => WorkflowLineage.record(tx, version.getVid, row.value1()))
        version.getVid
      }
    }
    versions.max
  }

  /**
    * Inserts a version of workflow `wid`, numbered after the versions it has.
    *
    * @param ctx the transaction to insert in, so that the number it takes stays its own
    */
  def insertNewVersion(ctx: DSLContext, wid: Integer, content: String): WorkflowVersion =
    SqlServer.withTransaction(ctx) { tx =>
      val version = tx.newRecord(WORKFLOW_VERSION)
      version.setWid(wid)
      version.setVno(Versions.next(tx, wid, WORKFLOW_VERSION.WID, WORKFLOW_VERSION.VNO))
      version.setContent(content)
      version.insert()
      version.into(classOf[WorkflowVersion])
    }

  def insertNewVersion(wid: Integer, content: String = "[]"): WorkflowVersion =
    insertNewVersion(context, wid, content)

  /**
    * This function retrieves the content of versions from a specific workflow in a range
    *
    * @param lowerBound lower bound of the version search range
    * @param UpperBound upper bound of the search range
    * @param wid        workflow id
    * @return a list of contents as strings
    */
  def isSnapshotInRangeUnimportant(
      lowerBound: Integer,
      UpperBound: Integer,
      wid: Integer
  ): Boolean = {
    if (lowerBound == UpperBound) {
      return true
    }
    val contents = context
      .select(WORKFLOW_VERSION.CONTENT)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid))
      .and(WORKFLOW_VERSION.VID.between(lowerBound).and(UpperBound))
      .fetchInto(classOf[String])
      .asScala
      .toList
    contents.forall(content => !isSnapshotImportant(content))
  }

  /**
    * This function parses the content of the delta to determine if it is positional only
    *
    * @param versionContent
    * @return
    */
  private def isSnapshotImportant(versionContent: String): Boolean = {
    val jsonTreeIterator = objectMapper.readTree(versionContent).iterator()
    while (jsonTreeIterator.hasNext) {
      // if the change(which is marked by the key `path` using the Json patch library
      // doesn't contain any of the specified keywords then it shall be deemed important
      if (
        !SNAPSHOT_UNIMPORTANCE_RULES.exists(jsonTreeIterator.next().path("op").asText().contains)
      ) {
        return true
      }
    }
    false
  }

  /**
    * This function gives a label to each version whether it is significant or not based on a few rules
    * The reason why it is computed AFTER retrieving the list of versions is due to multiple reasons:
    * * 1. minimize the changes to the database.
    * * 2. since the frontend sends persisting workflow request often, we don't want to slow down the
    * insertion to DB because of computing the version's importance especially because the request is
    * async, the versions can quickly become inconsistent if there is delay.
    * * 3. The rules can be changed in the future so we want this logic to be changed flexibly.
    *
    * @param versions the version from DB sorted from latest to earliest
    * @return
    */
  private def encodeVersionImportance(
      currentVersions: List[WorkflowVersion]
  ): List[VersionEntry] = {
    var impEncodedVersions: List[VersionEntry] = List()

    val lastVersion = currentVersions.head
    var lastVersionTime = lastVersion.getCreationTime
    impEncodedVersions = impEncodedVersions :+ VersionEntry(
      lastVersion.getVid,
      lastVersion.getVno,
      lastVersion.getCreationTime,
      lastVersion.getContent,
      true
    ) // the first (latest)
    // version is important even if it is positional
    var versionImportance: Boolean = true
    for (version <- currentVersions.tail) {
      if (
        isWithinTimeLimit(
          lastVersionTime,
          version.getCreationTime
        )
      ) {
        versionImportance = false
      } // try reducing unnecessary check of positional versions
      // because parsing the Json string is expensive
      else {
        lastVersionTime = version.getCreationTime
        versionImportance = isVersionImportant(version.getContent)
      }
      impEncodedVersions = impEncodedVersions :+ VersionEntry(
        version.getVid,
        version.getVno,
        version.getCreationTime,
        version.getContent,
        versionImportance
      )
    }
    impEncodedVersions
  }

  /**
    * This function determines whether this version is still within the time range of previous versions
    *
    * @param latestTime
    * @param currentVersionTimestamp
    * @return
    */
  private def isWithinTimeLimit(
      latestTime: Timestamp,
      currentVersionTimestamp: Timestamp
  ): Boolean = {
    (latestTime.getTime - currentVersionTimestamp.getTime) < AGGREGATE_TIME_LIMIT_MILLSEC
  }

  /**
    * This function parses the content of the delta to determine if it is positional only
    *
    * @param versionContent
    * @return
    */
  private def isVersionImportant(versionContent: String): Boolean = {
    val jsonTreeIterator = objectMapper.readTree(versionContent).iterator()
    while (jsonTreeIterator.hasNext) {
      // if the change(which is marked by the key `path` using the Json patch library
      // doesn't contain any of the specified keywords then it shall be deemed important
      if (
        !VERSION_UNIMPORTANCE_RULES.exists(jsonTreeIterator.next().path("path").asText().contains)
      ) {
        return true
      }
    }
    false
  }

  /**
    * Fetches all versions of a workflow from a specific version ID to the latest version
    *
    * @param wid workflow ID to query
    * @param vid starting version ID (inclusive)
    * @return List of workflow versions ordered from latest to earliest
    */
  def fetchSubsequentVersions(
      wid: Integer,
      vid: Integer,
      context: DSLContext
  ): List[WorkflowVersion] = {
    context
      .select(WORKFLOW_VERSION.VID, WORKFLOW_VERSION.CREATION_TIME, WORKFLOW_VERSION.CONTENT)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.eq(wid).and(WORKFLOW_VERSION.VID.ge(vid)))
      .orderBy(WORKFLOW_VERSION.VID.desc())
      .fetchInto(classOf[WorkflowVersion])
      .asScala
      .toList
  }

  /**
    * This function applies all the diff versions to a workflow
    *
    * @param versions list of computed delta in each version
    * @param workflow beginning workflow ( more recent)
    * @return the (old) workflow is computed after applying all the patches
    */
  def applyPatch(versions: List[WorkflowVersion], workflow: WorkflowEntry): WorkflowEntry =
    // loop all versions and apply the patch; the checked out version is returned
    versions.foldLeft(workflow) { (current, patch) =>
      current.copy(
        content = JsonPatch
          .apply(
            objectMapper.readTree(patch.getContent),
            objectMapper.readTree(current.content)
          )
          .toString,
        creationTime = patch.getCreationTime,
        lastModifiedTime = patch.getCreationTime
      )
    }

  /**
    * This class is to add version importance encoding to the existing `VersionEntry` from DB
    *
    * @param vId
    * @param vNo          the version's number in its workflow, whose versions are numbered from 1 in
    *                     the order they were saved: what a change to the workflow is told it saved
    * @param creationTime
    * @param content
    * @param importance false is not an important version and true is an important version
    */
  case class VersionEntry(
      vId: Integer,
      vNo: Integer,
      creationTime: Timestamp,
      content: String,
      importance: Boolean
  )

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
      encodeVersionImportance(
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
          .toList
      )
    }
  }

  /**
    * This method returns a particular version of a workflow given the vid and wid
    * first, list the versions of the workflow; second, from the current version(last) apply the differences until the requested version
    * third, return the requested workflow
    *
    * @param wid workflowID of the current workflow the user is working on
    * @param vid versionID of the checked-out version to be computed and returned
    * @return workflow of a particular version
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
    } else {
      // fetch all versions equal to and subsequent to the specified version
      val versionEntries = fetchSubsequentVersions(wid, vid, context)
      val currentWorkflow = Workflows
        .find(wid)
        .getOrElse(throw new NotFoundException(s"Workflow with id $wid not found"))
      // return particular version of the workflow
      applyPatch(versionEntries, currentWorkflow)
    }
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
    // A version of a session's draft is not made into a workflow: what a copy of a session is
    // is not decided (design/session.md).
    if (Workflows.find(wid).isEmpty) {
      throw new ForbiddenException("No sufficient access privilege.")
    }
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
            assignNewOperatorIds(workflowVersion.content),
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
