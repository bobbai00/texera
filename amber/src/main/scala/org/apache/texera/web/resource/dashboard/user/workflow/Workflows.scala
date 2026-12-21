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

import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, WORKFLOW}
import org.apache.texera.dao.jooq.generated.enums.{DefaultViewEnum, ResourceKindEnum}
import org.apache.texera.resource.{AccessLevel, Refusal, ResourceAccess, Resources}
import org.jooq.{DSLContext, Field, Record, Table}

import java.sql.Timestamp

/**
  * A workflow as this service's endpoints answer and take it: the columns of its own row and
  * the ones every resource shares, under the names they had as columns of one table. A field an
  * answer or a request leaves out is null.
  */
case class WorkflowEntry(
    wid: Integer = null,
    name: String = null,
    description: String = null,
    content: String = null,
    creationTime: Timestamp = null,
    lastModifiedTime: Timestamp = null,
    isPublic: java.lang.Boolean = null,
    defaultView: DefaultViewEnum = null,
    publishedVersionId: Integer = null,
    publishedContent: String = null,
    publishedName: String = null,
    publishedDescription: String = null,
    publishedDefaultView: DefaultViewEnum = null
)

/**
  * The workflows: resources of the kind WORKFLOW. A workflow is a row of the workflow table
  * and the row of the resource table with the same id, made and deleted together.
  *
  * A session's draft is a row of the workflow table too, with the session's own id, until
  * sessions keep their drafts themselves (design/session.md). Together they are the workflow
  * documents. The endpoints a session uses (open, save, delete, execute, and read its executions
  * and versions) ask [[documentLevelOf]] and [[findDocument]]; every other one asks [[levelOf]]
  * and [[find]], or reads [[joined]], which know workflows only, and so refuses a session's id
  * as it refuses any id that is not a workflow's.
  */
object Workflows {
  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  /** The kinds whose document is a row of the workflow table. */
  private val Documents = Set(ResourceKindEnum.WORKFLOW, ResourceKindEnum.SESSION)

  /** Each workflow's own row beside its resource row: workflows only, no session's draft. */
  val joined: Table[Record] = WORKFLOW
    .join(RESOURCE)
    .on(RESOURCE.RID.eq(WORKFLOW.WID).and(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)))

  /** As [[joined]], with each session's draft too. */
  private val documents: Table[Record] = WORKFLOW
    .join(RESOURCE)
    .on(
      RESOURCE.RID
        .eq(WORKFLOW.WID)
        .and(RESOURCE.KIND.in(ResourceKindEnum.WORKFLOW, ResourceKindEnum.SESSION))
    )

  /** What `uid` may do with the workflow `wid`: NONE when `wid` is not a workflow's id. */
  def levelOf(wid: Integer, uid: Integer): AccessLevel =
    if (wid == null) AccessLevel.None
    else ResourceAccess.levelOf(context, wid, uid, ResourceKindEnum.WORKFLOW)

  /**
    * What `uid` may do with the workflow document `wid`: the workflow, or the session whose draft
    * it is. NONE when `wid` is the id of neither.
    */
  def documentLevelOf(wid: Integer, uid: Integer): AccessLevel =
    if (wid == null) AccessLevel.None
    else
      ResourceAccess
        .find(context, wid, uid)
        .collect {
          case (resource, standing) if Documents.contains(resource.getKind) => standing.level
        }
        .getOrElse(AccessLevel.None)

  /**
    * Whether the workflow `wid` is the user's or shared with them. They see the author's
    * working copy; whoever reads it only because it is public sees the public one.
    */
  def reaches(wid: Integer, uid: Integer): Boolean =
    uid != null && ResourceAccess.reaches(context, wid, uid)

  /** The value of `field` in `row`, or null when the row does not hold that very column. */
  private def read[T](row: Record, field: Field[T]): T = {
    val index = row.fields().indexWhere(_ == field)
    if (index >= 0) row.get(index, field.getType) else null.asInstanceOf[T]
  }

  /** The workflow in a row of [[joined]], with null for each column the row does not hold. */
  def entryIn(row: Record): WorkflowEntry =
    WorkflowEntry(
      wid = read(row, WORKFLOW.WID),
      name = read(row, RESOURCE.NAME),
      description = read(row, RESOURCE.DESCRIPTION),
      content = read(row, WORKFLOW.CONTENT),
      creationTime = read(row, RESOURCE.CREATION_TIME),
      lastModifiedTime = read(row, WORKFLOW.LAST_MODIFIED_TIME),
      isPublic = read(row, RESOURCE.IS_PUBLIC),
      defaultView = read(row, WORKFLOW.DEFAULT_VIEW),
      publishedVersionId = read(row, WORKFLOW.PUBLISHED_VERSION_ID),
      publishedContent = read(row, WORKFLOW.PUBLISHED_CONTENT),
      publishedName = read(row, WORKFLOW.PUBLISHED_NAME),
      publishedDescription = read(row, WORKFLOW.PUBLISHED_DESCRIPTION),
      publishedDefaultView = read(row, WORKFLOW.PUBLISHED_DEFAULT_VIEW)
    )

  def find(ctx: DSLContext, wid: Integer): Option[WorkflowEntry] =
    if (wid == null) None
    else Option(ctx.select().from(joined).where(WORKFLOW.WID.eq(wid)).fetchOne()).map(entryIn)

  def find(wid: Integer): Option[WorkflowEntry] = find(context, wid)

  /** The workflow document `wid`: a workflow, or a session's draft under the session's name. */
  def findDocument(wid: Integer): Option[WorkflowEntry] =
    if (wid == null) None
    else
      Option(context.select().from(documents).where(WORKFLOW.WID.eq(wid)).fetchOne()).map(entryIn)

  /** Whether `wid` is the id of a workflow document, whoever's and whatever its kind. */
  def exists(wid: Integer): Boolean =
    wid != null && context.fetchExists(WORKFLOW, WORKFLOW.WID.eq(wid))

  /**
    * Makes a workflow owned by `creator`, with its first version.
    *
    * @param createdIn the conversation it is made in, if any
    * @param project   the project the request names for it, if any (see [[Resources.create]])
    * @return its wid, or why the resource library does not make it
    */
  def create(
      creator: Integer,
      name: String,
      description: String,
      content: String,
      defaultView: DefaultViewEnum = null,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Either[Refusal, Integer] =
    SqlServer.withTransaction(context) { tx =>
      Resources
        .tryCreate(
          tx,
          ResourceKindEnum.WORKFLOW,
          name,
          creator,
          Option(description),
          isPublic,
          createdIn,
          project
        )
        .map { wid =>
          val row = tx.newRecord(WORKFLOW)
          row.setWid(wid)
          row.setContent(content)
          // Left unset, the column takes its default.
          if (defaultView != null) row.setDefaultView(defaultView)
          row.insert()
          WorkflowVersionResource.insertVersion(tx, wid, content, previous = None)
          wid
        }
    }

  /** Deletes the workflow with everything that refers to it, its resource row included. */
  def delete(ctx: DSLContext, wid: Integer): Unit = Resources.delete(ctx, wid)
}
