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

package org.apache.texera.web.resource.dashboard

import org.apache.texera.dao.jooq.generated.Tables.{
  RESOURCE,
  USER,
  WORKFLOW,
  WORKFLOW_COVER_IMAGE,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{DefaultViewEnum, ResourceKindEnum}
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.resource.{AccessLevel, ResourceAccess}
import org.apache.texera.web.resource.dashboard.DashboardResource.DashboardClickableFileEntry
import org.apache.texera.web.resource.dashboard.FulltextSearchQueryUtils._
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.DashboardWorkflow
import org.apache.texera.web.resource.dashboard.user.workflow.{WorkflowPublishService, Workflows}
import org.jooq.impl.DSL
import org.jooq.{Condition, Field, GroupField, Record, TableLike}

import scala.jdk.CollectionConverters.CollectionHasAsScala

object WorkflowSearchQueryBuilder extends SearchQueryBuilder {

  override val mappedResourceSchema: UnifiedResourceSchema = {
    UnifiedResourceSchema(
      resourceType = DSL.inline(SearchQueryBuilder.WORKFLOW_RESOURCE_TYPE),
      name = RESOURCE.NAME,
      description = RESOURCE.DESCRIPTION,
      creationTime = RESOURCE.CREATION_TIME,
      wid = WORKFLOW.WID,
      lastModifiedTime = WORKFLOW.LAST_MODIFIED_TIME,
      executionTime = DSL.field(
        DSL
          .select(DSL.max(WORKFLOW_EXECUTIONS.STARTING_TIME))
          .from(WORKFLOW_EXECUTIONS)
          .join(WORKFLOW_VERSION)
          .on(WORKFLOW_EXECUTIONS.VID.eq(WORKFLOW_VERSION.VID))
          .where(WORKFLOW_VERSION.WID.eq(WORKFLOW.WID))
      ),
      accessLevel = Reached.LEVEL,
      // Whether the workflow is public, in the slot the datasets and the models say it in.
      isVersionedResourcePublic = RESOURCE.IS_PUBLIC,
      uid = RESOURCE.OWNER_UID,
      ownerId = RESOURCE.OWNER_UID,
      userName = USER.NAME,
      workflowCoverImage = DSL.max(WORKFLOW_COVER_IMAGE.IMAGE).as("workflow_cover_image"),
      workflowDefaultView = WORKFLOW.DEFAULT_VIEW.as("workflow_default_view"),
      // The isNotNull guard because isDistinctFrom would read a NULL pin as different content, and
      // every unpinned public workflow would report drift. Aggregated to stay out of the GROUP BY,
      // which would otherwise group the search by two TEXT columns.
      workflowHasUnpublishedChanges = DSL
        .boolOr(
          WORKFLOW.PUBLISHED_CONTENT.isNotNull
            .and(WorkflowPublishService.pinDiffersFromWorkingCopy)
        )
        .as("workflow_has_unpublished_changes"),
      // What a viewer who reaches it only as public is shown instead of the author's live metadata.
      // NULL while following, which the reader treats as "show the live values".
      workflowPublishedName = DSL.max(WORKFLOW.PUBLISHED_NAME).as("workflow_published_name"),
      workflowPublishedDescription =
        DSL.max(WORKFLOW.PUBLISHED_DESCRIPTION).as("workflow_published_description"),
      // The view belongs with the name and the description: a card that opens the frozen copy in
      // the author's live view would offer a Form View over a graph that carries no form.
      workflowPublishedDefaultView =
        DSL.max(WORKFLOW.PUBLISHED_DEFAULT_VIEW).as("workflow_published_default_view"),
      // Whether the workflow is the viewer's or shared with them, by the access rule.
      viewerHasGrantedAccess = DSL
        .boolOr(Reached.SHARED)
        .as("viewer_has_granted_access")
    )
  }

  /**
    * The workflows the access rule lists for the viewer: what is theirs or shared with them, and
    * with `includePublic` what is public. A viewer who is not signed in (`uid` is null) reaches
    * only what is public.
    */
  override protected def constructFromClause(
      uid: Integer,
      params: DashboardResource.SearchQueryParams,
      includePublic: Boolean = false
  ): TableLike[_] = {
    val reached = ResourceAccess.reached(
      SearchQueryBuilder.context,
      uid,
      ResourceAccess.R.KIND.eq(ResourceKindEnum.WORKFLOW),
      withPublic = includePublic || uid == null
    )
    Workflows.joined
      .join(reached)
      .on(Reached.RID.eq(WORKFLOW.WID))
      .leftJoin(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .leftJoin(WORKFLOW_COVER_IMAGE)
      .on(WORKFLOW_COVER_IMAGE.WID.eq(WORKFLOW.WID))
  }

  /**
    * The three searchable columns carrying one copy. They travel together because a pin freezes them
    * together: a filter over content alone would match a pinned workflow on a title no public viewer
    * has seen.
    *
    * @param indexes the full-text indexes that hold the three: the pinned copy is all the
    *                workflow's own, and the working copy's name and description are its
    *                resource row's
    */
  private case class WorkflowCopy(
      name: Field[String],
      description: Field[String],
      content: Field[String],
      indexes: Seq[IndexedColumns]
  )

  private val workingCopy =
    WorkflowCopy(
      RESOURCE.NAME,
      RESOURCE.DESCRIPTION,
      WORKFLOW.CONTENT,
      Seq(
        IndexedColumns(RESOURCE, RESOURCE.RID, List(RESOURCE.NAME, RESOURCE.DESCRIPTION)),
        IndexedColumns(WORKFLOW, WORKFLOW.WID, List(WORKFLOW.CONTENT))
      )
    )
  private val pinnedCopy =
    WorkflowCopy(
      WORKFLOW.PUBLISHED_NAME,
      WORKFLOW.PUBLISHED_DESCRIPTION,
      WORKFLOW.PUBLISHED_CONTENT,
      Seq(
        IndexedColumns(
          WORKFLOW,
          WORKFLOW.WID,
          List(
            WORKFLOW.PUBLISHED_NAME,
            WORKFLOW.PUBLISHED_DESCRIPTION,
            WORKFLOW.PUBLISHED_CONTENT
          )
        )
      )
    )

  /**
    * Applies a filter to whichever copy the user is allowed to see: one search can return both their
    * own workflows and public ones, and a pinned public one must not turn up on keywords that exist
    * only behind the pin. A disjunction of guarded filters over bare columns rather than a CASE, so
    * each side stays eligible for its own PGroonga index.
    */
  private def onVisibleCopy(
      uid: Integer,
      includePublic: Boolean
  )(build: WorkflowCopy => Condition): Condition = {
    val onWorkingCopy = build(workingCopy).and(Reached.SHARED.isTrue)
    val onPublicCopy = RESOURCE.IS_PUBLIC
      .eq(true)
      .and(
        // Following leaves the pinned columns NULL, and the public copy is then the working one.
        build(pinnedCopy)
          .or(WORKFLOW.PUBLISHED_CONTENT.isNull.and(build(workingCopy)))
      )
    if (uid == null) onPublicCopy
    else if (includePublic) onWorkingCopy.or(onPublicCopy)
    else onWorkingCopy
  }

  override protected def constructWhereClause(
      uid: Integer,
      params: DashboardResource.SearchQueryParams,
      includePublic: Boolean
  ): Condition = {
    val splitKeywords = params.keywords.asScala
      .flatMap(_.split("[+\\-()<>~*@\"]"))
      .filter(_.nonEmpty)
      .toSeq
    getDateFilter(
      params.creationStartDate,
      params.creationEndDate,
      RESOURCE.CREATION_TIME
    )
      // Apply lastModified_time date filter
      .and(
        getDateFilter(
          params.modifiedStartDate,
          params.modifiedEndDate,
          WORKFLOW.LAST_MODIFIED_TIME
        )
      )
      // Apply workflowID filter
      .and(getContainsFilter(params.workflowIDs, WORKFLOW.WID))
      // Apply owner filter
      .and(getContainsFilter(params.owners, USER.EMAIL))
      // Apply operators filter
      .and(
        if (params.operators.isEmpty) DSL.noCondition()
        else
          onVisibleCopy(uid, includePublic)(copy =>
            getOperatorsFilter(params.operators, copy.content)
          )
      )
      // Apply fulltext search filter
      .and(
        if (splitKeywords.isEmpty) DSL.noCondition()
        else
          onVisibleCopy(uid, includePublic)(copy =>
            getFullTextSearchFilterAcross(splitKeywords, WORKFLOW.WID, copy.indexes)
          )
      )
  }

  override protected def getGroupByFields: Seq[GroupField] = {
    Seq(
      RESOURCE.NAME,
      RESOURCE.DESCRIPTION,
      RESOURCE.CREATION_TIME,
      WORKFLOW.WID,
      WORKFLOW.LAST_MODIFIED_TIME,
      Reached.LEVEL,
      RESOURCE.IS_PUBLIC,
      RESOURCE.OWNER_UID,
      USER.NAME
    )
  }

  override def toEntryImpl(
      uid: Integer,
      record: Record
  ): DashboardResource.DashboardClickableFileEntry = {
    // The select lists specific columns, and the default view comes under a name of its own.
    // Without it the listing forgets the default-view preference on every refresh.
    val listed = Workflows
      .entryIn(record)
      .copy(defaultView = record.get("workflow_default_view", classOf[DefaultViewEnum]))

    // A viewer here only because the workflow is public sees the pinned name and description, the
    // same copy the detail page serves -- otherwise a listing would advertise a title that opening it
    // does not show. Both are NULL while following, which leaves the live values in place.
    // Unknown counts as not shared: the reverse is the leak.
    val level = AccessLevel.ofRank(record.get(Reached.LEVEL).intValue)
    val shared = Option(
      record.get("viewer_has_granted_access", classOf[java.lang.Boolean])
    ).exists(_.booleanValue())
    val workflow =
      if (shared) listed
      else
        listed.copy(
          name = Option(record.get("workflow_published_name", classOf[String]))
            .getOrElse(listed.name),
          description = Option(record.get("workflow_published_description", classOf[String]))
            .getOrElse(listed.description),
          defaultView =
            Option(record.get("workflow_published_default_view", classOf[DefaultViewEnum]))
              .getOrElse(listed.defaultView)
        )

    val dw = DashboardWorkflow(
      level == AccessLevel.Own,
      level.privilege.toString,
      record.into(USER).getName,
      workflow,
      record.get(RESOURCE.OWNER_UID),
      Option(record.get("workflow_cover_image", classOf[String])),
      // Null for the resource types that do not define the column at all.
      Option(record.get("workflow_has_unpublished_changes", classOf[java.lang.Boolean]))
        .exists(_.booleanValue())
    )
    DashboardClickableFileEntry(SearchQueryBuilder.WORKFLOW_RESOURCE_TYPE, workflow = Some(dw))
  }
}
