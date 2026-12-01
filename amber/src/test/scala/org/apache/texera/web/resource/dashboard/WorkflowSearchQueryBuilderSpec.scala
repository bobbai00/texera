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

import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.DefaultViewEnum
import org.apache.texera.resource.AccessLevel
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowResource.DashboardWorkflow
import org.jooq.impl.{DSL => JDSL}
import org.jooq.{Record, SQLDialect}

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

/**
  * Covers `WorkflowSearchQueryBuilder.toEntryImpl`, the pure record-to-DTO
  * mapping, plus the one literal in `mappedResourceSchema` that the dashboard
  * dispatch depends on. Both members widen the trait's `protected` to public,
  * which is what makes them reachable from a spec at all.
  *
  * Breakage this catches:
  *   - the level the access rule gives the viewer (`reached.level`, a rank) being put
  *     into the wrong words: an owner not flagged as one, someone the workflow is shared
  *     with flagged as its owner, or a viewer who reads it only because it is public
  *     reported no access at all;
  *   - the owner's id or name being read off the wrong column: two record columns are
  *     called `name` (RESOURCE.NAME and USER.NAME), and the owner's id is the resource's
  *     `owner_uid`, which neither the viewer's uid nor the wid may be taken for;
  *   - the inline `'workflow'` tag changing, which turns every "all resources"
  *     search into a MatchError in DashboardResource.searchAllResources.
  *
  * `constructFromClause`, `constructWhereClause` and `getGroupByFields` stay
  * `override protected`, and Scala `protected` grants no same-package access, so
  * they are not callable from here. (They are otherwise pure jOOQ DSL builders —
  * the access modifier is the only thing keeping them out of scope.)
  *
  * Nothing here reads or writes the shared global
  * `FulltextSearchQueryUtils.usePgroonga`, so this spec neither depends on it
  * nor mutates it.
  */
class WorkflowSearchQueryBuilderSpec extends AnyFlatSpec with Matchers {

  // jOOQ render context (Postgres dialect to match production renderers).
  private val ctx = JDSL.using(SQLDialect.POSTGRES)

  private val coverField = JDSL.max(WORKFLOW_COVER_IMAGE.IMAGE).as("workflow_cover_image")
  // The select lists default_view under its own alias, and toEntryImpl reads it back by that
  // alias — the record has to carry the column.
  private val defaultViewField = WORKFLOW.DEFAULT_VIEW.as("workflow_default_view")
  private val driftField =
    JDSL.field(JDSL.name("workflow_has_unpublished_changes"), classOf[java.lang.Boolean])
  private val publishedNameField = JDSL.field(JDSL.name("workflow_published_name"), classOf[String])
  private val publishedDefaultViewField =
    WORKFLOW.PUBLISHED_DEFAULT_VIEW.as("workflow_published_default_view")
  private val publishedDescriptionField =
    JDSL.field(JDSL.name("workflow_published_description"), classOf[String])
  private val grantedField =
    JDSL.field(JDSL.name("viewer_has_granted_access"), classOf[java.lang.Boolean])

  private val ownerUid: Integer = Integer.valueOf(42)
  private val viewerUid: Integer = Integer.valueOf(43)
  private val wid: Integer = Integer.valueOf(7)

  /**
    * Builds the subset of the *translated* record (see
    * `UnifiedResourceSchema.translateRecord`, whose output is keyed by the
    * original fields) that toEntryImpl actually reads. `newRecord` is pure
    * in-memory jOOQ — no connection is involved.
    *
    * Every value is distinct so that reading the wrong column cannot pass.
    */
  private def translatedRecord(
      // What the access rule gives the viewer the row is listed for: the query works it out,
      // so the row of a workflow differs from one viewer to the next. WRITE is the level of
      // someone the workflow is shared with to change, and its owner's rows say OWN.
      level: AccessLevel = AccessLevel.Write,
      cover: String = "cover-b64",
      defaultView: DefaultViewEnum = DefaultViewEnum.CANVAS,
      hasUnpublishedChanges: java.lang.Boolean = null,
      // The rows these tests describe belong to a viewer who was granted access, which is what
      // leaves the author's own name and description in place.
      grantedAccess: java.lang.Boolean = java.lang.Boolean.TRUE,
      publishedName: String = null,
      publishedDescription: String = null,
      publishedDefaultView: DefaultViewEnum = null
  ): Record = {
    val record = ctx.newRecord(
      WORKFLOW.WID,
      RESOURCE.NAME,
      RESOURCE.DESCRIPTION,
      RESOURCE.OWNER_UID,
      Reached.LEVEL,
      USER.NAME,
      coverField,
      defaultViewField,
      driftField,
      publishedNameField,
      publishedDescriptionField,
      publishedDefaultViewField,
      grantedField
    )
    record.set(WORKFLOW.WID, wid)
    record.set(RESOURCE.NAME, "wf-name")
    record.set(RESOURCE.DESCRIPTION, "wf-description")
    record.set(RESOURCE.OWNER_UID, ownerUid)
    record.set(Reached.LEVEL, Integer.valueOf(level.rank))
    record.set(USER.NAME, "owner-name")
    record.set(coverField, cover)
    record.set(defaultViewField, defaultView)
    record.set(driftField, hasUnpublishedChanges)
    record.set(publishedNameField, publishedName)
    record.set(publishedDescriptionField, publishedDescription)
    record.set(publishedDefaultViewField, publishedDefaultView)
    record.set(grantedField, grantedAccess)
    record
  }

  /** The row as the query answers it for the workflow's owner: theirs to own, and so theirs. */
  private def ownersRecord: Record = translatedRecord(level = AccessLevel.Own)

  /**
    * The row as the query answers it for a viewer who reaches the workflow only because it is
    * public, signed in or not: theirs to read, and not shared with them.
    */
  private def publicRecord(
      publishedName: String = null,
      publishedDescription: String = null,
      defaultView: DefaultViewEnum = DefaultViewEnum.CANVAS,
      publishedDefaultView: DefaultViewEnum = null
  ): Record =
    translatedRecord(
      level = AccessLevel.Read,
      defaultView = defaultView,
      grantedAccess = java.lang.Boolean.FALSE,
      publishedName = publishedName,
      publishedDescription = publishedDescription,
      publishedDefaultView = publishedDefaultView
    )

  private def workflowOf(record: Record, uid: Integer): DashboardWorkflow =
    WorkflowSearchQueryBuilder.toEntryImpl(uid, record).workflow.get

  // -- what a viewer without granted access is shown --------------------------

  "toEntryImpl" should "serve the published name and description to a viewer without granted access" in {
    // Publishing pins what the public sees, and a listing is where the public meets a workflow, so
    // the listing has to serve the pinned copy too rather than the author's live metadata.
    val record = publicRecord(
      publishedName = "as-published",
      publishedDescription = "described-as-published"
    )

    val workflow = workflowOf(record, viewerUid).workflow

    workflow.name shouldBe "as-published"
    workflow.description shouldBe "described-as-published"
  }

  it should "serve the pinned view to a viewer without granted access" in {
    // A card that opened the frozen copy in the author's live view would offer a Form View over a
    // graph that carries no form; the view travels with the name and the description.
    val record = publicRecord(
      defaultView = DefaultViewEnum.FORM,
      publishedName = "as-published",
      publishedDefaultView = DefaultViewEnum.CANVAS
    )

    workflowOf(record, viewerUid).workflow.defaultView shouldBe DefaultViewEnum.CANVAS
  }

  it should "leave the author's live name and description for a viewer who was granted access" in {
    val record = translatedRecord(
      grantedAccess = java.lang.Boolean.TRUE,
      publishedName = "as-published",
      publishedDescription = "described-as-published"
    )

    val workflow = workflowOf(record, viewerUid).workflow

    workflow.name shouldBe "wf-name"
    workflow.description shouldBe "wf-description"
  }

  it should "treat an unknown access answer as public, which is the safe direction" in {
    // Showing the published copy to someone who turns out to have access is harmless; the reverse
    // would hand the author's live metadata to the public.
    val record = translatedRecord(grantedAccess = null, publishedName = "as-published")

    workflowOf(record, viewerUid).workflow.name shouldBe "as-published"
  }

  it should "keep the author's name when a public workflow has nothing pinned" in {
    // Nothing to substitute, so the row is left as it is rather than blanked.
    workflowOf(publicRecord(publishedName = null), viewerUid).workflow.name shouldBe "wf-name"
  }

  it should "show the owner their own name even without an access row" in {
    // The owner is on no access list: the query answers that the workflow is theirs, and that is
    // what leaves their working name in place of the pinned one.
    val record =
      translatedRecord(level = AccessLevel.Own, publishedName = "as-published")

    workflowOf(record, ownerUid).workflow.name shouldBe "wf-name"
  }

  it should "not treat an anonymous viewer as the owner" in {
    // Whoever is not signed in reaches a workflow because it is public: to read, as the public
    // sees it, and never as its owner.
    val workflow = workflowOf(publicRecord(publishedName = "as-published"), null)
    workflow.isOwner shouldBe false
    workflow.accessLevel shouldBe "READ"
    workflow.ownerId shouldBe ownerUid
    workflow.workflow.name shouldBe "as-published"
  }

  // -- the access level, in the words of an access list -----------------------

  "toEntryImpl" should "report READ for a viewer who reaches a public workflow they were not granted" in {
    // Being public is what lets them read it, and the entry says so: it carries a usable access
    // level, and not NONE for a workflow it lists.
    workflowOf(publicRecord(), viewerUid).accessLevel shouldBe "READ"
  }

  it should "pass the level of a viewer the workflow is shared with through unchanged" in {
    // READ as well as the WRITE default, so the default cannot be mistaken for a pass-through
    // of the fixture value.
    workflowOf(translatedRecord(level = AccessLevel.Read), viewerUid).accessLevel shouldBe "READ"
    workflowOf(translatedRecord(level = AccessLevel.Write), viewerUid).accessLevel shouldBe "WRITE"
  }

  it should "report WRITE for the owner, who is on no access list" in {
    // An access list has no word for owning: the owner may write, and isOwner says the rest.
    val owners = workflowOf(ownersRecord, ownerUid)
    owners.accessLevel shouldBe "WRITE"
    owners.isOwner shouldBe true
  }

  // -- ownership --------------------------------------------------------------

  it should "flag ownership by the level the access rule gives the viewer" in {
    workflowOf(ownersRecord, ownerUid).isOwner shouldBe true
    // Someone the workflow is shared with to change is reported WRITE as its owner is, and is
    // not its owner; nor is someone who reads it.
    workflowOf(translatedRecord(level = AccessLevel.Write), viewerUid).isOwner shouldBe false
    workflowOf(translatedRecord(level = AccessLevel.Read), viewerUid).isOwner shouldBe false
  }

  it should "report the owner's id and name even when the caller is not the owner" in {
    val dw = workflowOf(translatedRecord(), viewerUid)
    dw.isOwner shouldBe false
    // `ownerId` is the resource's `owner_uid`. So this must be the owner's 42, neither the
    // caller's 43 nor the workflow's wid of 7.
    dw.ownerId shouldBe ownerUid
    dw.ownerName shouldBe "owner-name"
  }

  // -- workflow payload + cover image ----------------------------------------

  it should "copy the workflow columns into the entry without confusing them with the owner's" in {
    // The record carries two columns named "name" (resource.name and
    // user.name); qualified resolution has to keep them apart.
    val dw = workflowOf(ownersRecord, ownerUid)
    dw.workflow.wid shouldBe wid
    dw.workflow.name shouldBe "wf-name"
    dw.workflow.description shouldBe "wf-description"
    dw.ownerName shouldBe "owner-name"
  }

  it should "wrap the cover image in an Option" in {
    workflowOf(translatedRecord(), viewerUid).coverImage shouldBe Some("cover-b64")
    workflowOf(translatedRecord(cover = null), viewerUid).coverImage shouldBe None
  }

  it should "carry the default view off its own aliased column" in {
    // The listing's select projects default_view under a name of its own (the record does not
    // hold the workflow's column as such), so toEntryImpl must read it back by alias.
    workflowOf(
      translatedRecord(defaultView = DefaultViewEnum.FORM),
      viewerUid
    ).workflow.defaultView shouldBe DefaultViewEnum.FORM
    workflowOf(
      translatedRecord(defaultView = DefaultViewEnum.CANVAS),
      viewerUid
    ).workflow.defaultView shouldBe DefaultViewEnum.CANVAS
  }

  it should "tag the entry as a workflow and leave the other payload slots empty" in {
    val entry = WorkflowSearchQueryBuilder.toEntryImpl(viewerUid, translatedRecord())
    entry.resourceType shouldBe "workflow"
    entry.dataset shouldBe None
    entry.workflow should not be None
  }

  // -- the projection literal the dispatch depends on ------------------------

  "mappedResourceSchema" should "project the literal 'workflow' as the resourceType column" in {
    // searchAllResources dispatches on the *value* of this column with no
    // default branch, so changing the literal turns an "all resources" search
    // into a MatchError at fetch time rather than a compile error.
    // Rendered as a SELECT because an aliased Field on its own renders as the
    // bare alias reference, not as its underlying expression.
    val rendered = ctx.renderInlined(
      JDSL.select(WorkflowSearchQueryBuilder.mappedResourceSchema.allFields: _*)
    )
    rendered should include("'workflow' as \"resourceType\"")
  }
}
