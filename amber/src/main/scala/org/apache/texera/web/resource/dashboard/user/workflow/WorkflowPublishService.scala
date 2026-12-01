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

import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.util.JSONUtils.objectMapper
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, WORKFLOW}
import org.apache.texera.dao.jooq.generated.enums.{DefaultViewEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.jooq.{Condition, DSLContext}

import javax.ws.rs.{BadRequestException, NotFoundException}
import scala.jdk.CollectionConverters.CollectionHasAsScala
import scala.util.Try

/**
  * Version pinning for public workflows.
  *
  * A public workflow follows the author's latest, as publishing has always done, until the author
  * pins the version they have now: the public then keeps seeing that frozen copy while the author's
  * later edits stay in the workflow's own columns until they pin again.
  *
  * `is_public`, of the workflow's resource row, stays the on/off switch; `published_content` is
  * the pin, NULL while following. A pin freezes everything on public show -- the graph, the title,
  * the description and the view it opens in -- because a copy that froze only its graph would still
  * advertise a title nobody published.
  *
  * A pin only means something while the workflow is public. The switch and the pin are in two
  * tables, so no constraint can hold them together: every change of either is made here, holding
  * the lock on the workflow's resource row ([[withSwitchLocked]]). Whatever else turns
  * `is_public` off for a workflow must do it through [[unpublish]].
  *
  * Not to be confused with sharing: a user granted access always tracks the author's latest, pin or
  * no pin. Only viewers who arrive because the workflow is public are held at the frozen copy.
  */
object WorkflowPublishService extends LazyLogging {

  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  /**
    * What the share dialog asks about: whether the workflow is public, whether a version is pinned,
    * and whether that pin is holding edits back -- the last is true when pinning again would publish
    * something, and always false while following.
    */
  case class PublishStatus(
      isPublished: Boolean,
      isPinned: Boolean,
      hasUnpublishedChanges: Boolean
  )

  /**
    * Whether two workflow contents describe the same graph. Compared as parsed trees, because the
    * two blobs travel by different routes and the same graph can come back with its whitespace or
    * key order rearranged -- reporting that as an edit the public cannot see would be an alarm the
    * author cannot clear.
    */
  private def sameContent(a: String, b: String): Boolean =
    a == b || Try(objectMapper.readTree(a) == objectMapper.readTree(b)).getOrElse(false)

  /** The workflow, or a 404. */
  private def requireWorkflow(wid: Integer): WorkflowEntry =
    Workflows.find(wid).getOrElse(throw new NotFoundException(s"Workflow $wid not found"))

  /**
    * Runs `write` in a transaction that holds the lock on the workflow's resource row, where
    * the switch is and the title and the description are. So a pin is written against the switch
    * as it stands, and an unpublish and a pin cannot pass each other.
    *
    * @return None when there is no such workflow
    */
  private def withSwitchLocked[T](
      wid: Integer
  )(write: (DSLContext, ResourceRecord) => T): Option[T] =
    SqlServer.withTransaction(context) { tx =>
      Option(
        tx.selectFrom(RESOURCE)
          .where(RESOURCE.RID.eq(wid).and(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)))
          .forNoKeyUpdate()
          .fetchOne()
      ).map(write(tx, _))
    }

  /**
    * Turns publishing on, and touches nothing else. A workflow coming back from private is
    * following the author's latest, because unpublishing always drops the pin: coming back should
    * not silently put old public content back on show. Called on a workflow that is already public
    * it changes nothing, pin included.
    */
  def publish(wid: Integer): PublishStatus = {
    val updated = context
      .update(RESOURCE)
      .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.TRUE)
      .where(RESOURCE.RID.eq(wid).and(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)))
      .execute()
    if (updated == 0) {
      throw new NotFoundException(s"Workflow $wid not found")
    }
    // Deliberately not "following latest": this turns publishing on and touches nothing else, so a
    // workflow that somehow arrives here already pinned stays pinned.
    logger.info(s"Workflow $wid published")
    statusOf(wid)
  }

  /**
    * Freezes the author's current copy as the public one. The title, the description and the
    * default view freeze with the graph: they are as public as it is, and the database refuses a
    * pinned copy that carries only part of itself. The view matters because a form's definition
    * rides inside the content -- serving the live preference over a frozen graph would open a form
    * on a copy that has none.
    *
    * The content and the view are copied from their own row rather than from a workflow read a
    * moment earlier, and the title and the description from the resource row this holds the lock
    * on: so there is no window in which the author's next save lands and the pin freezes the
    * version before it -- which would leave them looking at "you have unpublished changes" the
    * instant after they pinned.
    *
    * Publishing is a condition, not something this writes: asking to be published and pinning are
    * two requests, and a `/private` landing between them is not undone here.
    *
    * @return whether it pinned -- false for a workflow that is not published, None for one that
    *         is missing.
    */
  private def writePin(wid: Integer): Option[Boolean] =
    withSwitchLocked(wid) { (tx, resource) =>
      resource.getIsPublic.booleanValue() && tx
        .update(WORKFLOW)
        .set(WORKFLOW.PUBLISHED_CONTENT, WORKFLOW.CONTENT)
        .set(WORKFLOW.PUBLISHED_NAME, resource.getName)
        .set(WORKFLOW.PUBLISHED_DESCRIPTION, resource.getDescription)
        .set(WORKFLOW.PUBLISHED_DEFAULT_VIEW, WORKFLOW.DEFAULT_VIEW)
        .where(WORKFLOW.WID.eq(wid))
        .execute() > 0
    }

  /**
    * Clears the pinned copy in one statement: the constraint accepts a row only with every frozen
    * column set, or with every one of them NULL, so clearing them one at a time would be rejected.
    *
    * `published_version_id` is named by that constraint as well but is not touched here, for the
    * same reason [[writePin]] does not set it: nothing writes it yet, so it is NULL on every row.
    */
  private def clearPin(tx: DSLContext, wid: Integer): Unit =
    tx.update(WORKFLOW)
      .set(WORKFLOW.PUBLISHED_CONTENT, null.asInstanceOf[String])
      .set(WORKFLOW.PUBLISHED_NAME, null.asInstanceOf[String])
      .set(WORKFLOW.PUBLISHED_DESCRIPTION, null.asInstanceOf[String])
      .set(WORKFLOW.PUBLISHED_DEFAULT_VIEW, null.asInstanceOf[DefaultViewEnum])
      .where(WORKFLOW.WID.eq(wid))
      .execute()

  /**
    * Pins the current content as the public copy. Moving a pin forward is the same operation.
    *
    * Only a published workflow can be pinned, and that is decided under the lock the write is
    * made under. A workflow that cannot be pinned is missing or not published, and the caller is
    * told which.
    */
  def pinLatest(wid: Integer): PublishStatus = {
    writePin(wid) match {
      case None        => throw new NotFoundException(s"Workflow $wid not found")
      case Some(false) => throw new BadRequestException(s"Workflow $wid is not published")
      case Some(true)  =>
    }
    logger.info(s"Workflow $wid pinned to its latest content")
    statusOf(wid)
  }

  /**
    * Drops the pin, so the public follows the author's latest again. The workflow stays public.
    *
    * Dropping a pin is offered on a published workflow only, and that is decided under the lock:
    * a `/private` landing first is not answered with "unpinned, following latest" about a workflow
    * that is now down.
    */
  def unpin(wid: Integer): PublishStatus = {
    val unpinned = withSwitchLocked(wid) { (tx, resource) =>
      val published = resource.getIsPublic.booleanValue()
      if (published) clearPin(tx, wid)
      published
    }
    unpinned match {
      case None        => throw new NotFoundException(s"Workflow $wid not found")
      case Some(false) => throw new BadRequestException(s"Workflow $wid is not published")
      case Some(true)  =>
    }
    logger.info(s"Workflow $wid unpinned, following latest")
    statusOf(wid)
  }

  /**
    * Turns publishing off and drops the pin. Publishing again starts in the following state; the
    * previous frozen copy is deliberately not remembered, so an unpublish/re-publish cycle cannot
    * silently restore old public content. Taking down what is already down is a no-op, not an
    * error.
    */
  def unpublish(wid: Integer): Unit = {
    withSwitchLocked(wid) { (tx, _) =>
      tx.update(RESOURCE)
        .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.FALSE)
        .where(RESOURCE.RID.eq(wid))
        .execute()
      clearPin(tx, wid)
    }.getOrElse(throw new NotFoundException(s"Workflow $wid not found"))
    logger.info(s"Workflow $wid unpublished")
  }

  /** Whether a version is pinned, and whether it is holding edits back. */
  def statusOf(wid: Integer): PublishStatus = {
    val workflow = requireWorkflow(wid)
    val pinned = workflow.publishedContent != null
    PublishStatus(
      isPublished = workflow.isPublic,
      isPinned = pinned,
      // Literally "what the public sees is not what you have": whatever [[publicCopyOf]] freezes is
      // what this compares, on values rather than version ids, so an edit and its undo cancel out.
      hasUnpublishedChanges = differs(publicCopyOf(workflow), workingCopyOf(workflow))
    )
  }

  /**
    * Every field of the copy, so that a rename the public cannot see is held back exactly as an edit
    * to the graph is. Content is compared as a tree: a restore can rearrange whitespace, and calling
    * that drift alarms nobody.
    */
  private def differs(public: PublicCopy, working: PublicCopy): Boolean =
    public.name != working.name ||
      public.description != working.description ||
      public.defaultView != working.defaultView ||
      !sameContent(public.content, working.content)

  /**
    * Everything about a workflow that is on public show, carried together so that a caller cannot
    * serve the frozen graph under the author's live title, or open the author's chosen view on a
    * copy that does not contain it.
    */
  case class PublicCopy(
      name: String,
      description: String,
      content: String,
      defaultView: DefaultViewEnum
  )

  /** What every public surface must serve, as a group so no field is the one that gets forgotten. */
  def publicCopyOf(workflow: WorkflowEntry): PublicCopy =
    if (workflow.publishedContent == null) workingCopyOf(workflow)
    else
      PublicCopy(
        workflow.publishedName,
        workflow.publishedDescription,
        workflow.publishedContent,
        workflow.publishedDefaultView
      )

  /** The author's own copy, in the same shape. */
  def workingCopyOf(workflow: WorkflowEntry): PublicCopy =
    PublicCopy(workflow.name, workflow.description, workflow.content, workflow.defaultView)

  /**
    * [[differs]] as a condition, for the listings that ask about many workflows at once: the same
    * fields, so a card and the share dialog can never disagree about whether edits are held back.
    * Only meaningful on a row that is pinned -- while following, every frozen column is NULL and
    * `isDistinctFrom` would read that as drift. A condition on [[Workflows.joined]]: the title and
    * the description it compares are the resource row's.
    */
  val pinDiffersFromWorkingCopy: Condition =
    WORKFLOW.PUBLISHED_CONTENT
      .isDistinctFrom(WORKFLOW.CONTENT)
      .or(WORKFLOW.PUBLISHED_NAME.isDistinctFrom(RESOURCE.NAME))
      .or(WORKFLOW.PUBLISHED_DESCRIPTION.isDistinctFrom(RESOURCE.DESCRIPTION))
      .or(WORKFLOW.PUBLISHED_DEFAULT_VIEW.isDistinctFrom(WORKFLOW.DEFAULT_VIEW))

  /**
    * What a listing needs about one pinned workflow: the frozen name and description it must show
    * instead of the author's live ones, and whether those live ones have moved on.
    */
  case class PinnedListing(
      name: String,
      description: String,
      defaultView: DefaultViewEnum,
      hasUnpublishedChanges: Boolean
  )

  /**
    * The pinned listings among `wids`, keyed by wid. A workflow that follows the author's latest is
    * simply absent, which leaves its live values in place and its drift flag false.
    *
    * Drift is decided in SQL here rather than by [[differs]], because a listing asks about many
    * workflows at once and none of their contents are worth shipping back to compare in memory.
    */
  def pinnedListingsOf(wids: Seq[Integer]): Map[Integer, PinnedListing] =
    if (wids.isEmpty) Map()
    else {
      val drifted = pinDiffersFromWorkingCopy
      context
        .select(
          WORKFLOW.WID,
          WORKFLOW.PUBLISHED_NAME,
          WORKFLOW.PUBLISHED_DESCRIPTION,
          WORKFLOW.PUBLISHED_DEFAULT_VIEW,
          drifted
        )
        .from(Workflows.joined)
        .where(WORKFLOW.WID.in(wids: _*).and(WORKFLOW.PUBLISHED_CONTENT.isNotNull))
        .fetch()
        .asScala
        .map(row =>
          row.get(WORKFLOW.WID) -> PinnedListing(
            row.get(WORKFLOW.PUBLISHED_NAME),
            row.get(WORKFLOW.PUBLISHED_DESCRIPTION),
            row.get(WORKFLOW.PUBLISHED_DEFAULT_VIEW),
            row.get(drifted)
          )
        )
        .toMap
    }

  /** As [[publicCopyOf]], for callers holding only a wid. 404s unless the workflow is public. */
  def publicCopyOf(wid: Integer): PublicCopy = {
    val workflow = requireWorkflow(wid)
    if (!workflow.isPublic) {
      throw new NotFoundException(s"Workflow $wid is not public")
    }
    publicCopyOf(workflow)
  }
}
