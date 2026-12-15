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

package org.apache.texera.web.resource.dashboard.hub

import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{DatabaseFlatSpec, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.AccessLevel
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.web.resource.dashboard.VersionedResourceTables
import org.apache.texera.web.resource.dashboard.hub.HubResource._
import org.scalamock.scalatest.MockFactory

import java.sql.Timestamp
import java.util.UUID
import javax.servlet.http.HttpServletRequest
import javax.ws.rs.BadRequestException
import scala.jdk.CollectionConverters._

class HubResourceSpec extends DatabaseFlatSpec() with MockFactory {

  // MockTexeraDB gives this suite its own UUID-named database, so fixed ids are
  // safe and keep failures reproducible.
  private val ownerUid = 9001
  private val likerUid = 9002
  private val wid = 7001
  private val Wf: EntityType = EntityType.Workflow

  private var userDao: UserDao = _

  // A request whose remote address is a valid IPv4 so recordUserAction stores it.
  private def req: HttpServletRequest = {
    val r = stub[HttpServletRequest]
    (r.getRemoteAddr _).when().returns("127.0.0.1")
    r
  }

  private def session(uid: Int): SessionUser = {
    val u = new User
    u.setUid(Integer.valueOf(uid))
    new SessionUser(u)
  }

  private def makeUser(uid: Int, name: String): User = {
    val u = new User
    u.setUid(Integer.valueOf(uid))
    u.setName(name)
    u.setEmail(s"$name@test.com")
    u
  }

  private def ids(values: Int*): java.util.List[Integer] = values.map(Integer.valueOf).asJava
  private def types(values: EntityType*): java.util.List[EntityType] = values.toList.asJava
  private def actions(values: ActionType*): java.util.List[ActionType] = values.toList.asJava

  private def likeRows: Int =
    getDSLContext
      .selectCount()
      .from(WORKFLOW_USER_LIKES)
      .where(WORKFLOW_USER_LIKES.WID.eq(wid).and(WORKFLOW_USER_LIKES.UID.eq(likerUid)))
      .fetchOne(0, classOf[Integer])
      .intValue()

  private def cloneRows: Int =
    getDSLContext
      .selectCount()
      .from(WORKFLOW_USER_CLONES)
      .where(WORKFLOW_USER_CLONES.WID.eq(wid).and(WORKFLOW_USER_CLONES.UID.eq(likerUid)))
      .fetchOne(0, classOf[Integer])
      .intValue()

  private def userActionRows: Int =
    getDSLContext
      .selectCount()
      .from(USER_ACTION)
      .where(USER_ACTION.RESOURCE_ID.eq(wid))
      .fetchOne(0, classOf[Integer])
      .intValue()

  private def isLiked(uid: Int): Boolean =
    isLikedHelper(Integer.valueOf(uid), ids(wid), types(Wf)).asScala.head.isLiked

  // ---------------------------------------------------------------------------
  // Additional fixtures. These sit alongside the ones above and are used only by
  // the cases further down that need a second entity type, a second workflow, a
  // third liker or a non-IPv4 caller. Every id they introduce is deliberately far
  // away from wid 7001 / uid 9001 / uid 9002 so the fixture above is untouched.
  // ---------------------------------------------------------------------------

  private val thirdUid = 9003
  // Owners inside the default java.lang.Integer autoboxing cache (-128..127), where
  // reference equality on boxed values happens to agree with value equality. The
  // 9001-9003 uids above sit outside it.
  private val cachedUid = 42
  private val lastCachedUid = 127
  private val firstUncachedUid = 128
  private val Ds: EntityType = EntityType.Dataset
  private val Md: EntityType = EntityType.Model

  private def hub: HubResource = new HubResource()

  // A request whose remote address is not IPv4-shaped, to exercise the ip guard.
  private def nonIpv4Req: HttpServletRequest = {
    val r = stub[HttpServletRequest]
    (r.getRemoteAddr _).when().returns("::1")
    r
  }

  /**
    * Inserts a workflow with an explicit wid (the serial sequence is left alone so
    * these ids never collide with anything jOOQ generates), owned by `owner`: its own
    * row, and the resource row with the same id that holds its name, its owner and
    * whether it is public. Its owner is on no access list: owning it is the access.
    */
  private def seedWorkflow(
      wfId: Int,
      name: String,
      isPublic: Boolean = true,
      owner: Int = ownerUid
  ): Integer =
    ResourceFixtures.workflow(
      getDSLContext,
      Integer.valueOf(owner),
      name,
      description = s"desc of $name",
      isPublic = isPublic,
      wid = Integer.valueOf(wfId)
    )

  /**
    * Inserts a dataset with an explicit did, owned by `owner`: its own row and the resource
    * row with the same id. A workflow and a dataset draw their ids from one sequence, so no
    * dataset here has the id of a workflow.
    */
  private def seedDataset(
      dsId: Int,
      name: String,
      isPublic: Boolean = true,
      owner: Int = ownerUid
  ): Integer =
    ResourceFixtures.dataset(
      getDSLContext,
      Integer.valueOf(owner),
      name,
      description = s"desc of $name",
      isPublic = isPublic,
      did = Integer.valueOf(dsId)
    )

  /**
    * Inserts a model with an explicit mid, owned by `owner`: its own row and the resource row
    * with the same id. Workflows, datasets and models draw their ids from one sequence, so no
    * model here has the id of a workflow or of a dataset.
    */
  private def seedModel(
      modelId: Int,
      name: String,
      isPublic: Boolean = true,
      owner: Int = ownerUid
  ): Integer =
    ResourceFixtures.model(
      getDSLContext,
      Integer.valueOf(owner),
      name,
      description = s"desc of $name",
      isPublic = isPublic,
      mid = Integer.valueOf(modelId)
    )

  /** Shares the workflow with `uid`: a row of its resource's access list. */
  private def grantWorkflowAccess(wfId: Int, uid: Int, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, Integer.valueOf(wfId), Integer.valueOf(uid), privilege)

  private def workflowAccessRows(wfId: Int): Int =
    getDSLContext.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(Integer.valueOf(wfId)))

  /** Shares the dataset with `uid`: a row of its resource's access list. */
  private def grantDatasetAccess(dsId: Int, uid: Int, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, Integer.valueOf(dsId), Integer.valueOf(uid), privilege)

  /** Shares the model with `uid`: a row of its resource's access list. */
  private def grantModelAccess(modelId: Int, uid: Int, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, Integer.valueOf(modelId), Integer.valueOf(uid), privilege)

  private def seedWorkflowLike(wfId: Int, uid: Int): Unit =
    getDSLContext
      .insertInto(WORKFLOW_USER_LIKES)
      .set(WORKFLOW_USER_LIKES.WID, Integer.valueOf(wfId))
      .set(WORKFLOW_USER_LIKES.UID, Integer.valueOf(uid))
      .execute()

  private def seedDatasetLike(dsId: Int, uid: Int): Unit =
    getDSLContext
      .insertInto(DATASET_USER_LIKES)
      .set(DATASET_USER_LIKES.DID, Integer.valueOf(dsId))
      .set(DATASET_USER_LIKES.UID, Integer.valueOf(uid))
      .execute()

  private def seedModelLike(modelId: Int, uid: Int): Unit =
    getDSLContext
      .insertInto(MODEL_USER_LIKES)
      .set(MODEL_USER_LIKES.MID, Integer.valueOf(modelId))
      .set(MODEL_USER_LIKES.UID, Integer.valueOf(uid))
      .execute()

  private def seedWorkflowClone(wfId: Int, uid: Int): Unit =
    getDSLContext
      .insertInto(WORKFLOW_USER_CLONES)
      .set(WORKFLOW_USER_CLONES.WID, Integer.valueOf(wfId))
      .set(WORKFLOW_USER_CLONES.UID, Integer.valueOf(uid))
      .execute()

  private def seedWorkflowViewCount(wfId: Int, count: Int): Unit =
    getDSLContext
      .insertInto(WORKFLOW_VIEW_COUNT)
      .set(WORKFLOW_VIEW_COUNT.WID, Integer.valueOf(wfId))
      .set(WORKFLOW_VIEW_COUNT.VIEW_COUNT, Integer.valueOf(count))
      .execute()

  private def seedDatasetViewCount(dsId: Int, count: Int): Unit =
    getDSLContext
      .insertInto(DATASET_VIEW_COUNT)
      .set(DATASET_VIEW_COUNT.DID, Integer.valueOf(dsId))
      .set(DATASET_VIEW_COUNT.VIEW_COUNT, Integer.valueOf(count))
      .execute()

  private def seedModelViewCount(modelId: Int, count: Int): Unit =
    getDSLContext
      .insertInto(MODEL_VIEW_COUNT)
      .set(MODEL_VIEW_COUNT.MID, Integer.valueOf(modelId))
      .set(MODEL_VIEW_COUNT.VIEW_COUNT, Integer.valueOf(count))
      .execute()

  private def workflowLikeUids(wfId: Int): Set[Int] =
    getDSLContext
      .select(WORKFLOW_USER_LIKES.UID)
      .from(WORKFLOW_USER_LIKES)
      .where(WORKFLOW_USER_LIKES.WID.eq(Integer.valueOf(wfId)))
      .fetchInto(classOf[Integer])
      .asScala
      .map(_.intValue())
      .toSet

  private def datasetLikeUids(dsId: Int): Set[Int] =
    getDSLContext
      .select(DATASET_USER_LIKES.UID)
      .from(DATASET_USER_LIKES)
      .where(DATASET_USER_LIKES.DID.eq(Integer.valueOf(dsId)))
      .fetchInto(classOf[Integer])
      .asScala
      .map(_.intValue())
      .toSet

  private def modelLikeUids(modelId: Int): Set[Int] =
    getDSLContext
      .select(MODEL_USER_LIKES.UID)
      .from(MODEL_USER_LIKES)
      .where(MODEL_USER_LIKES.MID.eq(Integer.valueOf(modelId)))
      .fetchInto(classOf[Integer])
      .asScala
      .map(_.intValue())
      .toSet

  private def workflowCloneUids(wfId: Int): Seq[Int] =
    getDSLContext
      .select(WORKFLOW_USER_CLONES.UID)
      .from(WORKFLOW_USER_CLONES)
      .where(WORKFLOW_USER_CLONES.WID.eq(Integer.valueOf(wfId)))
      .fetchInto(classOf[Integer])
      .asScala
      .map(_.intValue())
      .toSeq

  private def workflowViewCount(wfId: Int): Option[Int] =
    Option(
      getDSLContext
        .select(WORKFLOW_VIEW_COUNT.VIEW_COUNT)
        .from(WORKFLOW_VIEW_COUNT)
        .where(WORKFLOW_VIEW_COUNT.WID.eq(Integer.valueOf(wfId)))
        .fetchOne(WORKFLOW_VIEW_COUNT.VIEW_COUNT)
    ).map(_.intValue())

  private def datasetViewCount(dsId: Int): Option[Int] =
    Option(
      getDSLContext
        .select(DATASET_VIEW_COUNT.VIEW_COUNT)
        .from(DATASET_VIEW_COUNT)
        .where(DATASET_VIEW_COUNT.DID.eq(Integer.valueOf(dsId)))
        .fetchOne(DATASET_VIEW_COUNT.VIEW_COUNT)
    ).map(_.intValue())

  private def modelViewCount(modelId: Int): Option[Int] =
    Option(
      getDSLContext
        .select(MODEL_VIEW_COUNT.VIEW_COUNT)
        .from(MODEL_VIEW_COUNT)
        .where(MODEL_VIEW_COUNT.MID.eq(Integer.valueOf(modelId)))
        .fetchOne(MODEL_VIEW_COUNT.VIEW_COUNT)
    ).map(_.intValue())

  /** (uid, resourceType, resourceId, action literal, ip) for every audit row. */
  private def auditRows(): Seq[(Integer, String, Int, String, String)] =
    getDSLContext
      .selectFrom(USER_ACTION)
      .orderBy(USER_ACTION.USER_ACTION_ID.asc())
      .fetch()
      .asScala
      .map(r =>
        (
          r.getUid,
          r.getResourceType,
          r.getResourceId.intValue(),
          r.getAction.getLiteral,
          r.getIp
        )
      )
      .toSeq

  override protected def onBeforeAll(): Unit = {
    userDao = new UserDao(getDSLContext.configuration())

    userDao.insert(makeUser(ownerUid, "hub_owner"))
    userDao.insert(makeUser(likerUid, "hub_liker"))
    // A third liker, needed by the ranking cases below to make "most liked" a
    // strict order (3 > 2 > 1) rather than a tie between two users' likes.
    userDao.insert(makeUser(thirdUid, "hub_third"))
    userDao.insert(makeUser(cachedUid, "hub_cached_uid"))
    userDao.insert(makeUser(lastCachedUid, "hub_uid_127"))
    userDao.insert(makeUser(firstUncachedUid, "hub_uid_128"))

    // The fixture workflow: public, and hub_owner's.
    ResourceFixtures.workflow(
      getDSLContext,
      Integer.valueOf(ownerUid),
      "hub_wf_" + UUID.randomUUID().toString.substring(0, 8),
      description = "hub test",
      isPublic = true,
      wid = Integer.valueOf(wid),
      creationTime = new Timestamp(System.currentTimeMillis()),
      lastModifiedTime = new Timestamp(System.currentTimeMillis())
    )
  }

  // Reset the per-entity hub rows so every test starts from a clean slate.
  override protected def cleanup(): Unit = {
    val ctx = getDSLContext
    ctx.deleteFrom(WORKFLOW_USER_LIKES).where(WORKFLOW_USER_LIKES.WID.eq(wid)).execute()
    ctx.deleteFrom(WORKFLOW_USER_CLONES).where(WORKFLOW_USER_CLONES.WID.eq(wid)).execute()
    ctx.deleteFrom(WORKFLOW_VIEW_COUNT).where(WORKFLOW_VIEW_COUNT.WID.eq(wid)).execute()
    ctx.deleteFrom(USER_ACTION).where(USER_ACTION.RESOURCE_ID.eq(wid)).execute()
    // The cases added below seed workflows, datasets and models of their own (ids in the
    // 81xxxx / 82xxxx / 83xxxx / 84xxxx ranges) plus audit rows pointing at them. MockTexeraDB
    // never truncates, so those have to go too or a later test would observe an
    // earlier one's rows. Deleting the parents cascades to their like, clone,
    // view-count and access children; user_action has no such FK and needs its own
    // delete. A workflow, a dataset and a model go with their resource rows, which is what is
    // deleted: deleting only the kind's own row would leave the resource row, and its id,
    // behind. The beforeAll fixture (wid 7001) is deliberately spared, and left shared
    // with nobody.
    ctx.deleteFrom(USER_ACTION).where(USER_ACTION.RESOURCE_ID.ne(wid)).execute()
    ctx.deleteFrom(RESOURCE).where(RESOURCE.RID.ne(wid)).execute()
    ctx.deleteFrom(RESOURCE_ACCESS).where(RESOURCE_ACCESS.RID.eq(wid)).execute()
  }

  "recordUserAction" should "insert a user_action row for the entity" in {
    recordUserAction(
      req,
      Some(Integer.valueOf(likerUid)),
      Integer.valueOf(wid),
      Wf,
      ActionType.Like
    )
    userActionRows shouldBe 1
  }

  it should "persist uid, resource type, resource id, action and an IPv4 address" in {
    val id = seedWorkflow(810101, "wf_audit")
    recordUserAction(req, Some(Integer.valueOf(likerUid)), id, Wf, ActionType.View)

    auditRows() shouldBe Seq(
      (Integer.valueOf(likerUid), "workflow", 810101, "view", "127.0.0.1")
    )
  }

  it should "leave the ip column null when the remote address is not IPv4-shaped" in {
    val id = seedWorkflow(810102, "wf_audit_v6")
    recordUserAction(nonIpv4Req, Some(Integer.valueOf(ownerUid)), id, Wf, ActionType.Clone)

    // Everything but the address is still recorded; only the ip column is skipped.
    auditRows() shouldBe Seq((Integer.valueOf(ownerUid), "workflow", 810102, "clone", null))
  }

  it should "store a NULL uid when userId is omitted" in {
    val id = seedWorkflow(810103, "wf_audit_anonymous")
    recordUserAction(req, entityId = id, entityType = Wf, action = ActionType.View)

    auditRows() shouldBe Seq((null, "workflow", 810103, "view", "127.0.0.1"))
  }

  it should "tag each row with its own entity type" in {
    // A workflow, a dataset and a model are all resources, so no two of them share an id: each
    // row says which kind its id is one of.
    seedWorkflow(830001, "wf_own_id")
    seedDataset(830011, "ds_own_id")
    seedModel(830021, "md_own_id")

    recordUserAction(
      req,
      Some(Integer.valueOf(ownerUid)),
      Integer.valueOf(830001),
      Wf,
      ActionType.Like
    )
    recordUserAction(
      req,
      Some(Integer.valueOf(ownerUid)),
      Integer.valueOf(830021),
      Md,
      ActionType.Unlike
    )
    recordUserAction(
      req,
      Some(Integer.valueOf(ownerUid)),
      Integer.valueOf(830011),
      Ds,
      ActionType.Unlike
    )

    auditRows().map {
      case (_, resourceType, resourceId, action, _) => (resourceType, resourceId, action)
    } shouldBe
      Seq(("workflow", 830001, "like"), ("model", 830021, "unlike"), ("dataset", 830011, "unlike"))
  }

  "recordLikeAction" should "insert a like the first time and remove it on unlike" in {
    recordLikeAction(
      req,
      Integer.valueOf(likerUid),
      UserRequest(wid, Wf),
      isLike = true
    ) shouldBe true
    likeRows shouldBe 1
    isLiked(likerUid) shouldBe true

    recordLikeAction(
      req,
      Integer.valueOf(likerUid),
      UserRequest(wid, Wf),
      isLike = false
    ) shouldBe true
    likeRows shouldBe 0
    isLiked(likerUid) shouldBe false
  }

  it should "return false when liking something already liked" in {
    recordLikeAction(
      req,
      Integer.valueOf(likerUid),
      UserRequest(wid, Wf),
      isLike = true
    ) shouldBe true
    recordLikeAction(
      req,
      Integer.valueOf(likerUid),
      UserRequest(wid, Wf),
      isLike = true
    ) shouldBe false
    likeRows shouldBe 1
  }

  it should "audit one row per accepted like or unlike and none for a rejected duplicate" in {
    val id = seedWorkflow(810201, "wf_like_audit")
    val request = UserRequest(id, Wf)

    recordLikeAction(req, Integer.valueOf(ownerUid), request, isLike = true) shouldBe true
    recordLikeAction(req, Integer.valueOf(ownerUid), request, isLike = true) shouldBe false
    recordLikeAction(req, Integer.valueOf(ownerUid), request, isLike = false) shouldBe true

    // The rejected duplicate like contributes nothing: two accepted calls, two rows.
    auditRows() shouldBe Seq(
      (Integer.valueOf(ownerUid), "workflow", 810201, "like", "127.0.0.1"),
      (Integer.valueOf(ownerUid), "workflow", 810201, "unlike", "127.0.0.1")
    )
    workflowLikeUids(810201) shouldBe empty
  }

  it should "return false and audit nothing when unliking an entity that was never liked" in {
    val id = seedWorkflow(810204, "wf_unlike_cold")

    recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(id, Wf),
      isLike = false
    ) shouldBe false

    auditRows() shouldBe empty
    workflowLikeUids(810204) shouldBe empty
  }

  it should "only remove the calling user's like, leaving other users' likes intact" in {
    val id = seedWorkflow(810205, "wf_like_two_users")
    seedWorkflowLike(810205, ownerUid)
    seedWorkflowLike(810205, likerUid)

    recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(id, Wf),
      isLike = false
    ) shouldBe true

    workflowLikeUids(810205) shouldBe Set(likerUid)
  }

  // A workflow and a dataset are both resources, so they never share an id. What a like must
  // still not do is land on the workflow whose id it was sent with under another entity type.
  it should "route the like to the table for its entity type, and never to a workflow of the id it names" in {
    seedWorkflow(830001, "wf_like_own_id")
    seedDataset(830011, "ds_like_own_id")

    recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(Integer.valueOf(830011), Ds),
      isLike = true
    ) shouldBe true

    datasetLikeUids(830011) shouldBe Set(ownerUid)
    workflowLikeUids(830001) shouldBe empty
    workflowLikeUids(830011) shouldBe empty

    // The workflow's id sent as a dataset's names no dataset: the like is refused by the
    // dataset table, and the workflow is not liked in its place.
    an[Exception] should be thrownBy recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(Integer.valueOf(830001), Ds),
      isLike = true
    )
    workflowLikeUids(830001) shouldBe empty
    datasetLikeUids(830001) shouldBe empty
  }

  it should "route a model's like to the model table, and never to a workflow of the id it names" in {
    seedWorkflow(830002, "wf_like_beside_model")
    seedDataset(830012, "ds_like_beside_model")
    seedModel(830022, "md_like_own_id")

    recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(Integer.valueOf(830022), Md),
      isLike = true
    ) shouldBe true

    modelLikeUids(830022) shouldBe Set(ownerUid)
    datasetLikeUids(830012) shouldBe empty
    datasetLikeUids(830022) shouldBe empty
    workflowLikeUids(830002) shouldBe empty
    workflowLikeUids(830022) shouldBe empty

    // The workflow's id sent as a model's names no model: the like is refused by the model
    // table, and the workflow is not liked in its place.
    an[Exception] should be thrownBy recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(Integer.valueOf(830002), Md),
      isLike = true
    )
    workflowLikeUids(830002) shouldBe empty
    modelLikeUids(830002) shouldBe empty
  }

  it should "unlike a model, leaving other likers alone" in {
    seedModel(840101, "md_unlike")
    seedModelLike(840101, likerUid)
    seedModelLike(840101, ownerUid)

    recordLikeAction(
      req,
      Integer.valueOf(ownerUid),
      UserRequest(Integer.valueOf(840101), Md),
      isLike = false
    ) shouldBe true

    modelLikeUids(840101) shouldBe Set(likerUid)
  }

  "recordCloneAction" should "record a clone row and a user_action row" in {
    recordCloneAction(req, Integer.valueOf(likerUid), Integer.valueOf(wid), Wf)
    cloneRows shouldBe 1
    userActionRows shouldBe 1
  }

  it should "audit every clone attempt but keep a single clone row per user" in {
    val id = seedWorkflow(810402, "wf_clone_twice")
    recordCloneAction(req, Integer.valueOf(ownerUid), id, Wf)
    recordCloneAction(req, Integer.valueOf(ownerUid), id, Wf)

    // The asymmetry is deliberate: the audit trail records both attempts while the
    // existence check keeps workflow_user_clones at one row for the (uid, wid) pair.
    workflowCloneUids(810402) shouldBe Seq(ownerUid)
    auditRows() shouldBe Seq(
      (Integer.valueOf(ownerUid), "workflow", 810402, "clone", "127.0.0.1"),
      (Integer.valueOf(ownerUid), "workflow", 810402, "clone", "127.0.0.1")
    )
  }

  "postLike / postUnlike / isLiked" should "toggle the like through the resource endpoints" in {
    val resource = new HubResource()
    resource.postLike(session(likerUid), req, UserRequest(wid, Wf)) shouldBe true
    resource.isLiked(session(likerUid), ids(wid), types(Wf)).asScala.head.isLiked shouldBe true

    resource.postUnlike(session(likerUid), req, UserRequest(wid, Wf)) shouldBe true
    resource.isLiked(session(likerUid), ids(wid), types(Wf)).asScala.head.isLiked shouldBe false
  }

  "isLikedHelper" should "flag each requested pair, keeping the two entity types apart" in {
    seedWorkflow(810301, "wf_liked")
    seedWorkflow(810302, "wf_not_liked")
    seedDataset(820301, "ds_liked")
    seedDataset(820302, "ds_not_liked")
    seedWorkflowLike(810301, ownerUid)
    seedDatasetLike(820301, ownerUid)

    val responses = isLikedHelper(
      Integer.valueOf(ownerUid),
      ids(810301, 810302, 820301, 820302),
      types(Wf, Wf, Ds, Ds)
    ).asScala

    // Responses are emitted grouped by entity type, so compare as a set.
    responses should have size 4
    responses.map(r => (r.entityType, r.entityId.intValue(), r.isLiked)).toSet shouldBe Set(
      (Wf, 810301, true),
      (Wf, 810302, false),
      (Ds, 820301, true),
      (Ds, 820302, false)
    )
  }

  it should "keep model likes apart from the other entity types" in {
    seedModel(840501, "md_is_liked")
    seedModelLike(840501, ownerUid)
    seedDataset(820920, "ds_is_liked")

    val responses = isLikedHelper(
      Integer.valueOf(ownerUid),
      ids(840501, 820920),
      types(Md, Ds)
    ).asScala.map(r => (r.entityType, r.entityId.intValue()) -> r.isLiked).toMap

    responses shouldBe Map((Md, 840501) -> true, (Ds, 820920) -> false)
  }

  it should "not report another user's like as the caller's" in {
    seedWorkflow(810303, "wf_liked_by_other")
    seedWorkflowLike(810303, likerUid)

    isLikedHelper(Integer.valueOf(ownerUid), ids(810303), types(Wf)).asScala
      .map(_.isLiked) shouldBe Seq(false)
  }

  // Like the two empty-input tests further down, this pins the contract rather than a
  // branch: isLikedHelper has no empty-input guard at all, so empty-in/empty-out falls
  // out of grouping an empty list. Worth keeping as a contract lock, but it cannot fail.
  it should "return an empty list for empty input lists" in {
    isLikedHelper(Integer.valueOf(ownerUid), ids(), types()).asScala shouldBe empty
  }

  "isLiked" should "resolve the liked flag against the session user, not another user" in {
    seedWorkflow(810304, "wf_session_like")
    seedWorkflowLike(810304, ownerUid)

    hub.isLiked(session(ownerUid), ids(810304), types(Wf)).asScala.map(_.isLiked) shouldBe Seq(true)
    hub.isLiked(session(likerUid), ids(810304), types(Wf)).asScala.map(_.isLiked) shouldBe Seq(
      false
    )
  }

  "getCount" should "count the public workflows" in {
    // this suite's isolated database holds exactly one public workflow
    new HubResource().getCount(Wf).intValue() shouldBe 1
  }

  it should "reject a missing entity type" in {
    intercept[BadRequestException](hub.getCount(null))
    intercept[BadRequestException](hub.getTops(null, null, null, null))
  }

  it should "leave non-public workflows out of the count" in {
    // On top of the public fixture workflow (wid 7001) seeded in beforeAll.
    seedWorkflow(810501, "wf_public_a", isPublic = true)
    seedWorkflow(810502, "wf_public_b", isPublic = true)
    seedWorkflow(810503, "wf_private", isPublic = false)

    hub.getCount(Wf).intValue() shouldBe 3
  }

  it should "count models from the model table" in {
    seedModel(840201, "md_public")
    seedModel(840202, "md_private", isPublic = false)
    seedDataset(820510, "ds_noise")

    hub.getCount(Md).intValue() shouldBe 1
  }

  it should "count datasets from the dataset table, not the workflow table" in {
    // Deliberately unequal cardinalities so a table mix-up cannot pass.
    seedWorkflow(810504, "wf_noise_a", isPublic = true)
    seedWorkflow(810505, "wf_noise_b", isPublic = true)
    seedDataset(820501, "ds_public")
    seedDataset(820502, "ds_private", isPublic = false)

    hub.getCount(Ds).intValue() shouldBe 1
    // 810504, 810505 and the fixture workflow 7001.
    hub.getCount(Wf).intValue() shouldBe 3
  }

  "getPublicOwners" should "offer the owners of published workflows, and no one else" in {
    // hub_liker's workflow is private, so only hub_owner has anything the hub can show.
    seedWorkflow(810601, "wf_private_of_liker", isPublic = false, owner = likerUid)

    hub.getPublicOwners(Wf).asScala should contain theSameElementsAs Seq("hub_owner@test.com")
  }

  it should "name an owner once however many public entities they have" in {
    seedWorkflow(810602, "wf_public_b", isPublic = true)
    seedWorkflow(810603, "wf_public_c", isPublic = true)

    hub.getPublicOwners(Wf).asScala shouldBe Seq("hub_owner@test.com")
  }

  it should "ignore a grant, which is what the per-kind owners endpoints answer instead" in {
    // The bug itself: a grant without anything published must not make you an owner here.
    grantWorkflowAccess(wid, likerUid, PrivilegeEnum.READ)

    hub.getPublicOwners(Wf).asScala should not contain "hub_liker@test.com"
  }

  it should "keep each kind to its own table" in {
    // Deliberately different owners per kind, so a table mix-up cannot pass.
    seedDataset(820601, "ds_public", owner = likerUid)
    seedModel(840601, "md_public", owner = thirdUid)

    hub.getPublicOwners(Ds).asScala shouldBe Seq("hub_liker@test.com")
    hub.getPublicOwners(Md).asScala shouldBe Seq("hub_third@test.com")
    hub.getPublicOwners(Wf).asScala shouldBe Seq("hub_owner@test.com")
  }

  it should "leave out the owners of private entities" in {
    seedDataset(820602, "ds_private", isPublic = false, owner = likerUid)
    seedModel(840602, "md_private", isPublic = false, owner = thirdUid)

    hub.getPublicOwners(Ds).asScala shouldBe empty
    hub.getPublicOwners(Md).asScala shouldBe empty
  }

  // A workflow has exactly one owner, its resource's, so none is without one. Who made it is
  // kept beside who owns it, and the two part ways when a workflow changes hands.
  it should "name the owner of a public workflow, and not who made it" in {
    val id = seedWorkflow(810604, "wf_changed_hands", isPublic = true, owner = thirdUid)
    getDSLContext
      .update(RESOURCE)
      .set(RESOURCE.CREATED_BY, Integer.valueOf(likerUid))
      .where(RESOURCE.RID.eq(id))
      .execute()

    // The fixture workflow's owner and this one's, and not hub_liker, who only made it.
    hub.getPublicOwners(Wf).asScala should contain theSameElementsAs
      Seq("hub_owner@test.com", "hub_third@test.com")
  }

  "postView" should "increment the view count and record a view action" in {
    val resource = new HubResource()
    resource.postView(
      req,
      ViewRequest(Integer.valueOf(wid), Integer.valueOf(likerUid), Wf)
    ) shouldBe 1
    resource.postView(
      req,
      ViewRequest(Integer.valueOf(wid), Integer.valueOf(likerUid), Wf)
    ) shouldBe 2
    userActionRows shouldBe 2
  }

  it should "audit the view against the uid carried by the request body" in {
    val id = seedWorkflow(810602, "wf_view_audit")
    // The viewer (likerUid) is deliberately not the owner (ownerUid), so an
    // implementation that audited the owner instead would fail here.
    hub.postView(req, ViewRequest(id, Integer.valueOf(likerUid), Wf))

    auditRows() shouldBe Seq(
      (Integer.valueOf(likerUid), "workflow", 810602, "view", "127.0.0.1")
    )
  }

  it should "record an anonymous view (uid 0 or none) with a NULL uid" in {
    val id = seedWorkflow(810603, "wf_view_anonymous")
    hub.postView(req, ViewRequest(id, Integer.valueOf(0), Wf)) shouldBe 1
    hub.postView(req, ViewRequest(id, null, Wf)) shouldBe 2

    auditRows() shouldBe Seq(
      (null, "workflow", 810603, "view", "127.0.0.1"),
      (null, "workflow", 810603, "view", "127.0.0.1")
    )
  }

  it should "leave the count unchanged when the view cannot be recorded" in {
    val id = seedWorkflow(810605, "wf_view_missing_user")
    hub.postView(req, ViewRequest(id, Integer.valueOf(likerUid), Wf)) shouldBe 1

    // A uid with no user row, e.g. an account deleted while another tab was still open.
    an[Exception] should be thrownBy hub.postView(req, ViewRequest(id, Integer.valueOf(999999), Wf))

    workflowViewCount(810605) shouldBe Some(1)
  }

  // The ids of a workflow and a dataset never collide, so what is left to keep apart is a view
  // sent with a workflow's id under the dataset's entity type.
  it should "keep workflow and dataset view counts apart, each in the table of its entity type" in {
    seedWorkflow(830001, "wf_view_own_id")
    seedDataset(830011, "ds_view_own_id")
    val workflow = Integer.valueOf(830001)
    val dataset = Integer.valueOf(830011)

    hub.postView(req, ViewRequest(workflow, Integer.valueOf(ownerUid), Wf))
    hub.postView(req, ViewRequest(workflow, Integer.valueOf(ownerUid), Wf))
    hub.postView(req, ViewRequest(dataset, Integer.valueOf(ownerUid), Ds))

    workflowViewCount(830001) shouldBe Some(2)
    datasetViewCount(830011) shouldBe Some(1)
    workflowViewCount(830011) shouldBe None

    // The workflow's id sent as a dataset's names no dataset: nothing is counted for it,
    // and the workflow's count stays what its own views made it.
    an[Exception] should be thrownBy
      hub.postView(req, ViewRequest(workflow, Integer.valueOf(ownerUid), Ds))
    workflowViewCount(830001) shouldBe Some(2)
    datasetViewCount(830001) shouldBe None
  }

  it should "keep model view counts apart from the dataset and workflow rows" in {
    seedWorkflow(830003, "wf_view_beside_model")
    seedDataset(830013, "ds_view_beside_model")
    seedModel(830023, "md_view_own_id")
    val workflow = Integer.valueOf(830003)
    val model = Integer.valueOf(830023)

    hub.postView(req, ViewRequest(model, Integer.valueOf(ownerUid), Md))
    hub.postView(req, ViewRequest(model, Integer.valueOf(ownerUid), Md))
    hub.postView(req, ViewRequest(Integer.valueOf(830013), Integer.valueOf(ownerUid), Ds))
    hub.postView(req, ViewRequest(workflow, Integer.valueOf(ownerUid), Wf))

    modelViewCount(830023) shouldBe Some(2)
    datasetViewCount(830013) shouldBe Some(1)
    workflowViewCount(830003) shouldBe Some(1)
    workflowViewCount(830023) shouldBe None
    datasetViewCount(830023) shouldBe None

    // The workflow's id sent as a model's names no model: nothing is counted for it, and the
    // workflow's count stays what its own view made it.
    an[Exception] should be thrownBy
      hub.postView(req, ViewRequest(workflow, Integer.valueOf(ownerUid), Md))
    workflowViewCount(830003) shouldBe Some(1)
    modelViewCount(830003) shouldBe None
  }

  "getCounts" should "report the like count for the entity" in {
    recordLikeAction(req, Integer.valueOf(likerUid), UserRequest(wid, Wf), isLike = true)

    val response =
      new HubResource().getCounts(types(Wf), ids(wid), actions(ActionType.Like)).asScala.head
    response.entityId shouldBe Integer.valueOf(wid)
    response.counts.get(ActionType.Like) shouldBe 1
  }

  it should "reject missing or mismatched entity type / id lists" in {
    intercept[BadRequestException](hub.getCounts(null, ids(wid), null))
    intercept[BadRequestException](hub.getCounts(types(Wf), null, null))
    intercept[BadRequestException](hub.getCounts(types(), ids(), null))
    intercept[BadRequestException](hub.getCounts(types(Wf), ids(wid, 810000), null))
  }

  it should "return view, like and clone counts by default" in {
    val id = seedWorkflow(810801, "wf_counts")
    seedWorkflowViewCount(810801, 5)
    Seq(ownerUid, likerUid).foreach(seedWorkflowLike(810801, _))
    seedWorkflowClone(810801, ownerUid)

    val responses = hub.getCounts(types(Wf), ids(810801), null).asScala

    responses should have size 1
    responses.head.entityId shouldBe id
    // Distinct 5 / 2 / 1 so swapping two of the three maps cannot pass.
    responses.head.counts.asScala.toMap shouldBe Map(
      (ActionType.View: ActionType) -> 5,
      (ActionType.Like: ActionType) -> 2,
      (ActionType.Clone: ActionType) -> 1
    )
  }

  it should "return only the requested action types" in {
    seedWorkflow(810802, "wf_counts_filtered")
    seedWorkflowViewCount(810802, 5)
    Seq(ownerUid, likerUid).foreach(seedWorkflowLike(810802, _))
    seedWorkflowClone(810802, ownerUid)

    val counts = hub
      .getCounts(types(Wf), ids(810802), actions(ActionType.Like))
      .asScala
      .head
      .counts
      .asScala
      .toMap

    // View and clone data exists for this workflow; the filter must drop both keys.
    counts shouldBe Map((ActionType.Like: ActionType) -> 2)
  }

  it should "backfill a zero view-count row for an entity that has never been viewed" in {
    seedWorkflow(810803, "wf_counts_backfill")
    workflowViewCount(810803) shouldBe None

    val counts = hub
      .getCounts(types(Wf), ids(810803), actions(ActionType.View))
      .asScala
      .head
      .counts
      .asScala
      .toMap

    counts shouldBe Map((ActionType.View: ActionType) -> 0)
    // The backfill is a real side effect: the row is written by getCounts itself.
    workflowViewCount(810803) shouldBe Some(0)
  }

  it should "not touch the view-count table when view is not among the requested actions" in {
    seedWorkflow(810804, "wf_counts_no_view")

    hub.getCounts(types(Wf), ids(810804), actions(ActionType.Like))

    workflowViewCount(810804) shouldBe None
  }

  it should "report zero clones for a dataset rather than failing on the absent clone table" in {
    seedDataset(820801, "ds_counts")
    seedDatasetViewCount(820801, 7)
    Seq(ownerUid, likerUid, thirdUid).foreach(seedDatasetLike(820801, _))

    val counts = hub.getCounts(types(Ds), ids(820801), null).asScala.head.counts

    counts.asScala.toMap shouldBe Map(
      (ActionType.View: ActionType) -> 7,
      (ActionType.Like: ActionType) -> 3,
      (ActionType.Clone: ActionType) -> 0
    )
  }

  it should "report view and like counts for a model, and zero clones" in {
    seedModel(840301, "md_counts")
    seedModelViewCount(840301, 5)
    Seq(ownerUid, likerUid).foreach(seedModelLike(840301, _))

    val counts = hub.getCounts(types(Md), ids(840301), null).asScala.head.counts

    counts.asScala.toMap shouldBe Map(
      (ActionType.View: ActionType) -> 5,
      (ActionType.Like: ActionType) -> 2,
      (ActionType.Clone: ActionType) -> 0
    )
  }

  it should "answer a mixed batch with one response per requested pair" in {
    seedWorkflow(810805, "wf_mixed")
    seedDataset(820802, "ds_mixed")
    seedWorkflowLike(810805, ownerUid)
    Seq(ownerUid, likerUid).foreach(seedDatasetLike(820802, _))

    val responses =
      hub.getCounts(types(Wf, Ds), ids(810805, 820802), actions(ActionType.Like)).asScala

    // Assert the raw size before collapsing to a Map: "one response per requested pair"
    // is half the contract, and a regression emitting duplicates would survive the
    // Map comparison alone.
    responses should have size 2

    val byEntity = responses
      .map(r => (r.entityType, r.entityId.intValue()) -> r.counts.asScala(ActionType.Like))
      .toMap

    byEntity shouldBe Map((Wf, 810805) -> 1, (Ds, 820802) -> 2)
  }

  "versionedResourcesByIdsQuery" should "carry only the viewer's own grant, never another user's" in {
    // hub_owner's public dataset, shared with one user at WRITE and with another at READ.
    val did = seedDataset(820860, "ds_two_grants")
    grantDatasetAccess(820860, likerUid, PrivilegeEnum.READ)
    grantDatasetAccess(820860, thirdUid, PrivilegeEnum.WRITE)
    val tables = VersionedResourceTables.DatasetTables
    def levelsSeenBy(uid: Integer): Seq[AccessLevel] =
      HubResource
        .versionedResourcesByIdsQuery(tables, Seq(did), uid)
        .fetch()
        .asScala
        .map(row => AccessLevel.ofRank(row.get(Reached.LEVEL)))
        .toSeq

    // One row for each viewer, with their own level and not the other grantee's.
    levelsSeenBy(Integer.valueOf(likerUid)) shouldBe Seq(AccessLevel.Read)
    levelsSeenBy(Integer.valueOf(thirdUid)) shouldBe Seq(AccessLevel.Write)
    levelsSeenBy(Integer.valueOf(ownerUid)) shouldBe Seq(AccessLevel.Own)
    // A user it is not shared with, and an anonymous viewer, see one row: the dataset is on the
    // hub because it is public, which lets them read it and no more.
    levelsSeenBy(Integer.valueOf(cachedUid)) shouldBe Seq(AccessLevel.Read)
    levelsSeenBy(null) shouldBe Seq(AccessLevel.Read)
  }

  it should "carry only the viewer's own level on a model, never another user's" in {
    // hub_owner's public model, shared with one user at READ and with another at WRITE.
    val mid = seedModel(840860, "md_two_grants")
    grantModelAccess(840860, likerUid, PrivilegeEnum.READ)
    grantModelAccess(840860, thirdUid, PrivilegeEnum.WRITE)
    def levelsSeenBy(uid: Integer): Seq[AccessLevel] =
      HubResource
        .versionedResourcesByIdsQuery(VersionedResourceTables.ModelTables, Seq(mid), uid)
        .fetch()
        .asScala
        .map(row => AccessLevel.ofRank(row.get(Reached.LEVEL)))
        .toSeq

    levelsSeenBy(Integer.valueOf(likerUid)) shouldBe Seq(AccessLevel.Read)
    levelsSeenBy(Integer.valueOf(thirdUid)) shouldBe Seq(AccessLevel.Write)
    levelsSeenBy(Integer.valueOf(ownerUid)) shouldBe Seq(AccessLevel.Own)
    // A user it is not shared with, and an anonymous viewer, see one row: the model is on the
    // hub because it is public, which lets them read it and no more.
    levelsSeenBy(Integer.valueOf(cachedUid)) shouldBe Seq(AccessLevel.Read)
    levelsSeenBy(null) shouldBe Seq(AccessLevel.Read)
  }

  it should "leave out a dataset or a model that is neither public nor the viewer's" in {
    val did = seedDataset(820861, "ds_private_by_id", isPublic = false)
    val mid = seedModel(840861, "md_private_by_id", isPublic = false)
    grantDatasetAccess(820861, likerUid, PrivilegeEnum.READ)
    grantModelAccess(840861, likerUid, PrivilegeEnum.READ)
    def listedFor(tables: VersionedResourceTables[_], id: Integer, uid: Integer): Int =
      HubResource
        .versionedResourcesByIdsQuery(tables, Seq(id), uid)
        .fetch()
        .size()

    Seq[(VersionedResourceTables[_], Integer)](
      VersionedResourceTables.DatasetTables -> did,
      VersionedResourceTables.ModelTables -> mid
    ).foreach {
      case (tables, id) =>
        listedFor(tables, id, Integer.valueOf(ownerUid)) shouldBe 1
        listedFor(tables, id, Integer.valueOf(likerUid)) shouldBe 1
        listedFor(tables, id, Integer.valueOf(thirdUid)) shouldBe 0
        listedFor(tables, id, null) shouldBe 0
    }
    // Each kind lists its own ids only: the model's id is no dataset, and the dataset's no model.
    listedFor(VersionedResourceTables.DatasetTables, mid, Integer.valueOf(ownerUid)) shouldBe 0
    listedFor(VersionedResourceTables.ModelTables, did, Integer.valueOf(ownerUid)) shouldBe 0
  }

  "getTops" should "list the liked public entity under the 'like' key" in {
    recordLikeAction(req, Integer.valueOf(likerUid), UserRequest(wid, Wf), isLike = true)

    val tops = new HubResource().getTops(Wf, actions(ActionType.Like), null, null)
    tops.keySet.asScala should contain("like")
    val likedWids = tops.get("like").asScala.flatMap(_.workflow.map(_.workflow.wid.intValue()))
    likedWids should contain(wid)
  }

  it should "default to the like and clone buckets when no action types are given" in {
    hub.getTops(Wf, null, null, null).asScala.keySet shouldBe Set("like", "clone")
  }

  // Regression: the default bucket list ([like, clone]) used to drive getTops into a
  // throwing CloneTable(Dataset), making this plain request a 500.
  it should "answer for a cloneless entity type instead of failing on its absent clone table" in {
    val tops = hub.getTops(Ds, null, null, null).asScala

    tops.keySet shouldBe Set("like", "clone")
    tops("clone").asScala shouldBe empty
  }

  it should "answer for a model without failing on its absent clone table" in {
    // Models are cloneless like datasets; none is liked here, so both buckets are empty.
    val tops = hub.getTops(Md, null, null, null).asScala

    tops.keySet shouldBe Set("like", "clone")
    tops("like").asScala shouldBe empty
    tops("clone").asScala shouldBe empty
  }

  it should "return an empty clone bucket when clone is asked for explicitly" in {
    seedDataset(820850, "ds_no_clones")
    seedDatasetLike(820850, likerUid)

    hub.getTops(Ds, actions(ActionType.Clone), null, null).get("clone").asScala shouldBe empty
  }

  it should "select the most-liked public workflows and honour the limit" in {
    val hot = seedWorkflow(810701, "wf_hot")
    val warm = seedWorkflow(810702, "wf_warm")
    seedWorkflow(810703, "wf_cold")
    Seq(ownerUid, likerUid, thirdUid).foreach(seedWorkflowLike(810701, _))
    Seq(ownerUid, likerUid).foreach(seedWorkflowLike(810702, _))
    seedWorkflowLike(810703, ownerUid)

    val liked = hub
      .getTops(Wf, actions(ActionType.Like), null, Integer.valueOf(2))
      .get("like")
      .asScala

    // The final entries are re-fetched by wid without an ORDER BY, so only the
    // *selection* (top 2 by like count) is guaranteed -- assert membership, not order.
    liked.map(_.workflow.get.workflow.wid).toSet shouldBe Set(hot, warm)
    liked.map(_.resourceType).toSet shouldBe Set("workflow")
  }

  it should "exclude non-public workflows even when they are the most liked" in {
    val visible = seedWorkflow(810704, "wf_public_liked", isPublic = true)
    seedWorkflow(810705, "wf_private_liked", isPublic = false)
    seedWorkflowLike(810704, ownerUid)
    Seq(ownerUid, likerUid, thirdUid).foreach(seedWorkflowLike(810705, _))

    val liked = hub.getTops(Wf, actions(ActionType.Like), null, null).get("like").asScala

    liked.map(_.workflow.get.workflow.wid) shouldBe Seq(visible)
  }

  it should "fall back to a limit of 8 when the limit is missing or non-positive" in {
    (1 to 9).foreach { i =>
      seedWorkflow(810710 + i, s"wf_top_$i")
      seedWorkflowLike(810710 + i, ownerUid)
    }

    def topCount(limit: Integer): Int =
      hub.getTops(Wf, actions(ActionType.Like), null, limit).get("like").size()

    topCount(null) shouldBe 8
    topCount(Integer.valueOf(0)) shouldBe 8
    topCount(Integer.valueOf(-5)) shouldBe 8
    topCount(Integer.valueOf(3)) shouldBe 3
  }

  it should "reject action types that have no top-list table" in {
    val ex = intercept[BadRequestException] {
      hub.getTops(Wf, actions(ActionType.View), null, null)
    }
    ex.getMessage should include("view")
  }

  it should "rank the clone bucket independently of the like bucket" in {
    val mostLiked = seedWorkflow(810707, "wf_most_liked")
    val mostCloned = seedWorkflow(810708, "wf_most_cloned")
    Seq(ownerUid, likerUid).foreach(seedWorkflowLike(810707, _))
    Seq(ownerUid, likerUid).foreach(seedWorkflowClone(810708, _))

    val tops = hub.getTops(Wf, null, null, Integer.valueOf(1)).asScala

    tops("like").asScala.map(_.workflow.get.workflow.wid) shouldBe Seq(mostLiked)
    tops("clone").asScala.map(_.workflow.get.workflow.wid) shouldBe Seq(mostCloned)
  }

  "userAccess" should "return the user ids granted access to the entity" in {
    val response = new HubResource().userAccess(types(Wf), ids(wid)).asScala.head
    response.entityId shouldBe Integer.valueOf(wid)
    response.userIds.asScala should contain(Integer.valueOf(ownerUid))
  }

  it should "return each entity's grantees from that entity's own access list" in {
    // Each is hub_owner's, who is among its users without a row, and shared with one more
    // user: both are read from the entity's resource.
    seedWorkflow(810901, "wf_access")
    seedDataset(820901, "ds_access")
    // Disjoint grantee sets so reading the wrong access list cannot pass.
    grantWorkflowAccess(810901, likerUid, PrivilegeEnum.READ)
    grantDatasetAccess(820901, thirdUid, PrivilegeEnum.READ)

    val byEntity = hub
      .userAccess(types(Wf, Ds), ids(810901, 820901))
      .asScala
      .map(r => (r.entityType, r.entityId.intValue()) -> r.userIds.asScala.map(_.intValue()).toSet)
      .toMap

    byEntity shouldBe Map(
      (Wf, 810901) -> Set(ownerUid, likerUid),
      (Ds, 820901) -> Set(ownerUid, thirdUid)
    )
  }

  it should "read a model's grantees from its own access list" in {
    seedModel(840401, "md_access", owner = cachedUid)
    seedDataset(820910, "ds_access_noise")
    // Disjoint grantee sets, and owners, so reading the wrong access list cannot pass.
    grantModelAccess(840401, likerUid, PrivilegeEnum.WRITE)
    grantDatasetAccess(820910, thirdUid, PrivilegeEnum.READ)

    val byEntity = hub
      .userAccess(types(Md, Ds), ids(840401, 820910))
      .asScala
      .map(r => (r.entityType, r.entityId.intValue()) -> r.userIds.asScala.map(_.intValue()).toSet)
      .toMap

    // Each is a resource, whose owner is among its users without a row.
    byEntity shouldBe Map(
      (Md, 840401) -> Set(cachedUid, likerUid),
      (Ds, 820910) -> Set(ownerUid, thirdUid)
    )
  }

  it should "count among a dataset's or a model's users those of the conversation it was made in" in {
    // hub_liker's conversation, shared with hub_third, made a dataset and a model that are
    // hub_owner's.
    val conversation = ResourceFixtures.conversation(getDSLContext, Integer.valueOf(likerUid))
    ResourceFixtures.share(
      getDSLContext,
      conversation,
      Integer.valueOf(thirdUid),
      PrivilegeEnum.READ
    )
    ResourceFixtures.dataset(
      getDSLContext,
      Integer.valueOf(ownerUid),
      "ds_made_in_a_conversation",
      createdIn = conversation,
      did = Integer.valueOf(820904)
    )
    ResourceFixtures.model(
      getDSLContext,
      Integer.valueOf(ownerUid),
      "md_made_in_a_conversation",
      createdIn = conversation,
      mid = Integer.valueOf(840904)
    )

    hub
      .userAccess(types(Ds, Md), ids(820904, 840904))
      .asScala
      .map(r => (r.entityType, r.entityId.intValue()) -> r.userIds.asScala.map(_.intValue()).toSet)
      .toMap shouldBe Map(
      (Ds, 820904) -> Set(ownerUid, likerUid, thirdUid),
      (Md, 840904) -> Set(ownerUid, likerUid, thirdUid)
    )
  }

  it should "answer nobody for an id sent with an entity type that is not its own" in {
    // A workflow, a dataset and a model are all resources, with ids of one sequence: the people
    // of one are not answered as the people of another.
    seedWorkflow(810905, "wf_access_own_kind")
    seedDataset(820905, "ds_access_own_kind")
    seedModel(840905, "md_access_own_kind")
    grantWorkflowAccess(810905, likerUid, PrivilegeEnum.READ)
    grantDatasetAccess(820905, thirdUid, PrivilegeEnum.READ)
    grantModelAccess(840905, likerUid, PrivilegeEnum.WRITE)

    hub
      .userAccess(types(Ds, Wf, Md, Ds), ids(810905, 820905, 820905, 840905))
      .asScala
      .map(r => (r.entityType, r.entityId.intValue()) -> r.userIds.asScala.toList)
      .toMap shouldBe Map(
      (Ds, 810905) -> List.empty[Integer],
      (Wf, 820905) -> List.empty[Integer],
      (Md, 820905) -> List.empty[Integer],
      (Ds, 840905) -> List.empty[Integer]
    )
  }

  // A workflow always has its owner among its users, so the entity nobody can access is the
  // one that is not there: an id that names no workflow still gets its response.
  it should "still emit a response with an empty uid list for an entity nobody can access" in {
    seedWorkflow(810902, "wf_shared_with_nobody")

    hub
      .userAccess(types(Wf, Wf), ids(810902, 899998))
      .asScala
      .map(r => (r.entityId.intValue(), r.userIds.asScala.toList)) shouldBe
      Seq((810902, List(Integer.valueOf(ownerUid))), (899998, List.empty[Integer]))
  }

  it should "count among a workflow's users those of the conversation it was made in" in {
    // hub_liker's conversation, shared with hub_third, made a workflow that is hub_owner's.
    val conversation = ResourceFixtures.conversation(getDSLContext, Integer.valueOf(likerUid))
    ResourceFixtures.share(
      getDSLContext,
      conversation,
      Integer.valueOf(thirdUid),
      PrivilegeEnum.READ
    )
    ResourceFixtures.workflow(
      getDSLContext,
      Integer.valueOf(ownerUid),
      "wf_made_in_a_conversation",
      createdIn = conversation,
      wid = Integer.valueOf(810904)
    )

    hub
      .userAccess(types(Wf), ids(810904))
      .asScala
      .map(_.userIds.asScala.map(_.intValue()).toSet) shouldBe
      Seq(Set(ownerUid, likerUid, thirdUid))
  }

  it should "emit a single response when the same entity id is requested twice" in {
    seedWorkflow(810903, "wf_dup_request")

    val responses = hub.userAccess(types(Wf, Wf), ids(810903, 810903)).asScala

    responses should have size 1
    responses.head.userIds.asScala.map(_.intValue()) shouldBe Seq(ownerUid)
  }

  "fetchDashboardWorkflowsByWids" should "return the seeded workflow" in {
    val results =
      fetchDashboardWorkflowsByWids(Seq(Integer.valueOf(wid)), Integer.valueOf(ownerUid))
    results.map(_.workflow.wid.intValue()) should contain(wid)
  }

  // As with the dataset twin below, this pins the contract (empty in, empty out) rather
  // than the early-return branch itself: jOOQ renders an empty `WID.in()` as a false
  // predicate, so the query comes back empty even with the guard removed.
  it should "return an empty list for an empty wid list" in {
    fetchDashboardWorkflowsByWids(Seq.empty, Integer.valueOf(ownerUid)) shouldBe empty
  }

  it should "hydrate owner name, owner id and access level, and skip unknown wids" in {
    val id = seedWorkflow(811001, "wf_hydrate", owner = ownerUid)

    val fetched =
      fetchDashboardWorkflowsByWids(Seq(id, Integer.valueOf(899999)), Integer.valueOf(ownerUid))

    fetched should have size 1
    val entry = fetched.head
    entry.workflow.wid shouldBe id
    entry.workflow.name shouldBe "wf_hydrate"
    entry.ownerName shouldBe "hub_owner"
    entry.ownerId shouldBe Integer.valueOf(ownerUid)
    entry.accessLevel shouldBe "WRITE"
    entry.coverImage shouldBe empty
  }

  // Who owns a workflow is decided by the access rule, which compares uids in the database.
  // A comparison of two boxed Integers in this service would go wrong outside the default
  // Integer cache (-128..127), so the owner's own request is checked on both sides of it.
  it should "set isOwner for the owner's own request when the uid is outside the Integer cache" in {
    val id = seedWorkflow(811003, "wf_mine_uncached", owner = ownerUid)

    fetchDashboardWorkflowsByWids(Seq(id), Integer.valueOf(ownerUid)).head.isOwner shouldBe true
  }

  it should "set isOwner for the owner's own request when the uid is inside the Integer cache" in {
    val id = seedWorkflow(811004, "wf_mine_cached", owner = cachedUid)

    fetchDashboardWorkflowsByWids(Seq(id), Integer.valueOf(cachedUid)).head.isOwner shouldBe true
  }

  // The boundary itself: 127 is the last cached value and 128 the first uncached one.
  it should "set isOwner for the highest uid inside the Integer cache (127)" in {
    val id = seedWorkflow(811006, "wf_mine_uid_127", owner = lastCachedUid)

    fetchDashboardWorkflowsByWids(
      Seq(id),
      Integer.valueOf(lastCachedUid)
    ).head.isOwner shouldBe true
  }

  it should "set isOwner for the lowest uid outside the Integer cache (128)" in {
    val id = seedWorkflow(811007, "wf_mine_uid_128", owner = firstUncachedUid)

    fetchDashboardWorkflowsByWids(
      Seq(id),
      Integer.valueOf(firstUncachedUid)
    ).head.isOwner shouldBe true
  }

  it should "clear isOwner for a different uid and for an anonymous (null) uid" in {
    val id = seedWorkflow(811002, "wf_not_mine", owner = ownerUid)

    fetchDashboardWorkflowsByWids(Seq(id), Integer.valueOf(likerUid)).head.isOwner shouldBe false
    fetchDashboardWorkflowsByWids(Seq(id), null).head.isOwner shouldBe false
  }

  // A workflow always has an owner. What an entry must not do is take for the owner someone
  // the workflow is shared with at WRITE, who is reported the same access level as the owner
  // is: the owner's id stays the owner's, and isOwner is theirs alone.
  it should "clear isOwner for a user the workflow is shared with at WRITE, and for an anonymous caller" in {
    val id = seedWorkflow(811005, "wf_shared_at_write", owner = thirdUid)
    grantWorkflowAccess(id, ownerUid, PrivilegeEnum.WRITE)

    val entry = fetchDashboardWorkflowsByWids(Seq(id), Integer.valueOf(ownerUid)).head
    entry.ownerId shouldBe Integer.valueOf(thirdUid)
    entry.accessLevel shouldBe "WRITE"
    entry.isOwner shouldBe false
    fetchDashboardWorkflowsByWids(Seq(id), null).head.isOwner shouldBe false
  }

  it should "return one entry per workflow, carrying only the viewer's access level" in {
    val id = seedWorkflow(811008, "wf_shared_twice")
    grantWorkflowAccess(id, likerUid, PrivilegeEnum.READ)
    grantWorkflowAccess(id, thirdUid, PrivilegeEnum.WRITE)

    def levelsSeenBy(uid: Integer) =
      fetchDashboardWorkflowsByWids(Seq(id), uid).map(_.accessLevel)
    levelsSeenBy(Integer.valueOf(likerUid)) shouldBe List("READ")
    levelsSeenBy(Integer.valueOf(thirdUid)) shouldBe List("WRITE")
    // The workflow is on the hub because it is public, which is what whoever it is not shared
    // with reads it by: their own standing, and no one else's.
    levelsSeenBy(Integer.valueOf(cachedUid)) shouldBe List("READ")
    levelsSeenBy(null) shouldBe List("READ")
  }

  it should "report WRITE for the owner even without an access row" in {
    val id = seedWorkflow(811009, "wf_owner_has_no_row")
    workflowAccessRows(id) shouldBe 0

    fetchDashboardWorkflowsByWids(Seq(id), Integer.valueOf(ownerUid)).map(_.accessLevel) shouldBe
      List("WRITE")
  }

  // Every resolved id is sized by the row of its latest version, and one with no version is
  // listed with 0 bytes.
  "fetchDashboardVersionedResourcesByIds" should "return an empty list for an empty id list" in {
    fetchDashboardVersionedResourcesByIds(
      VersionedResourceTables.DatasetTables,
      Seq.empty,
      Integer.valueOf(ownerUid)
    ) shouldBe empty
  }

  it should "list each dataset with the size of its latest version, and one with no version with 0" in {
    val sized = seedDataset(820870, "ds_sized")
    val unversioned = seedDataset(820871, "ds_no_version")
    // As the file service makes a dataset: it names no repository.
    getDSLContext
      .update(DATASET)
      .setNull(DATASET.REPOSITORY_NAME)
      .where(DATASET.DID.in(sized, unversioned))
      .execute()
    ResourceFixtures.datasetVersion(
      getDSLContext,
      sized,
      Integer.valueOf(ownerUid),
      sizeBytes = 900L
    )
    ResourceFixtures.datasetVersion(
      getDSLContext,
      sized,
      Integer.valueOf(ownerUid),
      sizeBytes = 64L
    )

    val entries = fetchDashboardVersionedResourcesByIds(
      VersionedResourceTables.DatasetTables,
      Seq(sized, unversioned),
      Integer.valueOf(ownerUid)
    )

    entries.map(_.resourceType).distinct shouldBe Seq("dataset")
    entries.flatMap(_.dataset).map(d => d.dataset.did -> d.size).toMap shouldBe
      Map(sized -> 64L, unversioned -> 0L)
    entries.flatMap(_.dataset).map(_.dataset.name).toSet shouldBe Set("ds_sized", "ds_no_version")
  }

  it should "list a model with the size of its latest version" in {
    val mid = seedModel(840870, "md_sized")
    ResourceFixtures.modelVersion(getDSLContext, mid, Integer.valueOf(ownerUid), sizeBytes = 1L)
    ResourceFixtures.modelVersion(getDSLContext, mid, Integer.valueOf(ownerUid), sizeBytes = 8192L)

    val entries = fetchDashboardVersionedResourcesByIds(
      VersionedResourceTables.ModelTables,
      Seq(mid),
      Integer.valueOf(likerUid)
    )

    // Public, so a user it is not shared with is listed it, and may read it.
    val listed = entries.flatMap(_.model)
    listed.map(m => m.model.mid -> m.size) shouldBe Seq(mid -> 8192L)
    listed.map(_.accessPrivilege) shouldBe Seq(PrivilegeEnum.READ)
    listed.map(_.isOwner) shouldBe Seq(false)
  }
}
