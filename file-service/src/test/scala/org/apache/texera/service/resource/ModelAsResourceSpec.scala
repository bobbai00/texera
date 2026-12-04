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

package org.apache.texera.service.resource

import com.fasterxml.jackson.module.scala.DefaultScalaModule
import io.dropwizard.jackson.Jackson
import jakarta.ws.rs.core.Response
import jakarta.ws.rs.{
  BadRequestException,
  ForbiddenException,
  HeaderParam,
  NotFoundException,
  WebApplicationException
}
import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.amber.core.storage.util.LakeFSStorageClient
import org.apache.texera.amber.core.storage.{FileResolver, Models}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.Model.MODEL
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.dao.jooq.generated.tables.Resource.RESOURCE
import org.apache.texera.dao.jooq.generated.tables.ResourceAccess.RESOURCE_ACCESS
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.apache.texera.service.MockLakeFS
import org.apache.texera.service.resource.ModelResource.{
  CreateModelRequest,
  DashboardModel,
  ModelDescriptionModification,
  ModelFrameworkModification,
  ModelNameModification
}
import org.apache.texera.service.util.CoverImageUtils.CoverImageRequest
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.io.ByteArrayInputStream
import java.nio.charset.StandardCharsets
import java.util.Optional
import scala.jdk.CollectionConverters._

/**
  * A model as a resource: its id is a rid, it may be made in a conversation, whoever the
  * conversation is shared with reaches it, its versions are numbered within it, and its name is
  * its owner's alone among their models.
  */
class ModelAsResourceSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockLakeFS
    with ResourceTestHelpers
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@model-as-resource.test")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val bob = newUser("bob")
  private val alice = newUser("alice")
  private lazy val asBob = new SessionUser(bob)
  private lazy val asAlice = new SessionUser(alice)

  private def ctx = getDSLContext

  private lazy val models = new ModelResource()

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice).foreach(users.insert)
  }

  // Every test starts with no resource of any kind. The repositories of the models of the tests
  // before stay in LakeFS: a mid is never given twice, so neither is a repository's name.
  override protected def beforeEach(): Unit = {
    super.beforeEach()
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = {
    try shutdownDB()
    finally super.afterAll()
  }

  private def conversationOf(owner: User): Integer =
    Resources.create(ctx, ResourceKindEnum.CONVERSATION, "chat", owner.getUid)

  private def create(
      name: String,
      user: SessionUser,
      conversation: Integer = null,
      project: Integer = null
  ): DashboardModel =
    models.createModel(
      CreateModelRequest(
        modelName = name,
        modelDescription = "made for a test",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      user,
      conversation,
      project
    )

  private def listedFor(user: SessionUser): Map[Integer, DashboardModel] =
    models.listModels(user).map(listed => listed.model.mid -> listed).toMap

  /** Uploads a file to the model as `user`, through the endpoint. */
  private def upload(mid: Integer, path: String, user: SessionUser): Response = {
    val bytes = path.getBytes(StandardCharsets.UTF_8)
    models.uploadOneFileToModel(
      mid,
      urlEnc(path),
      "uploaded for a test",
      new ByteArrayInputStream(bytes),
      mkHeaders(bytes.length.toLong),
      user
    )
  }

  /** Puts a file that no version holds yet in the model's repository, past the endpoints. */
  private def stage(mid: Integer, path: String): Unit =
    LakeFSStorageClient.writeFileToRepo(
      Models.find(ctx, mid).get.repositoryName,
      path,
      new ByteArrayInputStream(path.getBytes(StandardCharsets.UTF_8))
    )

  /** The numbers and names of the model's versions, in the order they were made. */
  private def versionsOf(mid: Integer): Seq[(Int, String)] =
    ctx
      .select(MODEL_VERSION.VNO, MODEL_VERSION.NAME)
      .from(MODEL_VERSION)
      .where(MODEL_VERSION.MID.eq(mid))
      .orderBy(MODEL_VERSION.MVID)
      .fetch()
      .asScala
      .map(row => (row.value1().intValue, row.value2()))
      .toSeq

  "A model made in a conversation" should "be listed for, readable and writable by whoever the conversation is shared with at WRITE" in {
    val chat = conversationOf(bob)
    val mid = create("made-in-the-chat", asBob, chat).model.mid
    val resource = Resources.find(ctx, mid).get
    (resource.getKind, resource.getCreatedIn) shouldBe ((ResourceKindEnum.MODEL, chat))

    // Before the conversation is shared with her, the model is not Alice's to see.
    listedFor(asAlice) shouldBe empty
    a[ForbiddenException] should be thrownBy models.getModel(mid, asAlice)

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)

    val listed = listedFor(asAlice)(mid)
    (listed.accessPrivilege, listed.isOwner, listed.ownerEmail) shouldBe
      ((PrivilegeEnum.WRITE, false, bob.getEmail))
    val read = models.getModel(mid, asAlice)
    (read.accessPrivilege, read.isOwner) shouldBe ((PrivilegeEnum.WRITE, false))
    models.retrieveOwners(asAlice).asScala shouldBe Seq(bob.getEmail)

    // She writes it: its description, its framework, a file, and a version that holds the file.
    models
      .updateModelDescription(ModelDescriptionModification(mid, "described by alice"), asAlice)
      .getStatus shouldBe 200
    models
      .updateModelFramework(ModelFrameworkModification(mid, "onnx"), asAlice)
      .getStatus shouldBe 200
    val changed = models.getModel(mid, asBob).model
    (changed.description, changed.framework) shouldBe (("described by alice", "onnx"))
    upload(mid, "from-alice.pt", asAlice).getStatus shouldBe 200
    models.createModelVersion("", mid, asAlice).modelVersion.getName shouldBe "v1"
    models.getModelVersionList(mid, asAlice).map(_.getName) shouldBe List("v1")
    // A workflow of hers reads the file by its path.
    FileResolver
      .resolveForUser(s"/model/${bob.getEmail}/made-in-the-chat/v1/from-alice.pt", alice.getUid)
      .getScheme shouldBe FileResolver.MODEL_FILE_URI_SCHEME

    // The model stays Bob's: she writes it through the conversation, and owns nothing.
    Models.levelOf(ctx, mid, alice.getUid) shouldBe AccessLevel.Write
    Models.levelOf(ctx, mid, bob.getUid) shouldBe AccessLevel.Own
    a[ForbiddenException] should be thrownBy models.deleteModel(mid, asAlice)
    a[ForbiddenException] should be thrownBy models.toggleModelDownloadable(mid, asAlice)
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(mid)) shouldBe 0
  }

  it should "be gone for them when the share is revoked" in {
    val chat = conversationOf(bob)
    val mid = create("taken-back", asBob, chat).model.mid
    stage(mid, "weights.pt")
    models.createModelVersion("", mid, asBob)
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    listedFor(asAlice).keySet shouldBe Set(mid)

    ResourceAccess.revoke(ctx, chat, alice.getUid) shouldBe true

    listedFor(asAlice) shouldBe empty
    models.retrieveOwners(asAlice).asScala shouldBe empty
    a[ForbiddenException] should be thrownBy models.getModel(mid, asAlice)
    a[ForbiddenException] should be thrownBy models.getModelVersionList(mid, asAlice)
    a[ForbiddenException] should be thrownBy
      models.updateModelDescription(ModelDescriptionModification(mid, "taken"), asAlice)
    a[ForbiddenException] should be thrownBy upload(mid, "late.pt", asAlice)
    a[ForbiddenException] should be thrownBy models.createModelVersion("", mid, asAlice)
    a[FileNotFoundException] should be thrownBy
      FileResolver.resolveForUser(
        s"/model/${bob.getEmail}/taken-back/v1/weights.pt",
        alice.getUid
      )
    models.getModel(mid, asBob).model.description shouldBe "made for a test"
  }

  it should "be read and not written by whoever the conversation is shared with at READ" in {
    val chat = conversationOf(bob)
    val mid = create("read-in-the-chat", asBob, chat).model.mid
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)

    listedFor(asAlice)(mid).accessPrivilege shouldBe PrivilegeEnum.READ
    models.getModel(mid, asAlice).accessPrivilege shouldBe PrivilegeEnum.READ
    models.getModelVersionList(mid, asAlice) shouldBe empty
    a[ForbiddenException] should be thrownBy
      models.updateModelDescription(ModelDescriptionModification(mid, "taken"), asAlice)
    a[ForbiddenException] should be thrownBy
      models.updateModelName(ModelNameModification(mid, "taken"), asAlice)
    a[ForbiddenException] should be thrownBy
      models.updateModelFramework(ModelFrameworkModification(mid, "onnx"), asAlice)
    a[ForbiddenException] should be thrownBy upload(mid, "from-alice.pt", asAlice)
    a[ForbiddenException] should be thrownBy models.createModelVersion("", mid, asAlice)
  }

  "A request that makes a model in a conversation" should "be refused to whoever may not write in it, and make nothing" in {
    val chat = conversationOf(bob)
    def modelsMade = ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.MODEL))

    // Alice cannot see the conversation: it is not found, to her.
    a[NotFoundException] should be thrownBy create("refused", asAlice, chat)
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy create("refused", asAlice, chat)
    modelsMade shouldBe 0
    ctx.fetchCount(MODEL) shouldBe 0
    Models.find(ctx, alice.getEmail, "refused") shouldBe None

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val made = create("made-by-alice", asAlice, chat)
    (made.isOwner, made.accessPrivilege) shouldBe ((true, PrivilegeEnum.WRITE))
    Resources.find(ctx, made.model.mid).map(_.getCreatedIn) shouldBe Some(chat)
    // It is Alice's own, and Bob's to change, as the owner of the conversation it was made in.
    Models.levelOf(ctx, made.model.mid, bob.getUid) shouldBe AccessLevel.Write
  }

  it should "name the conversation and the project in their headers" in {
    val headers = classOf[ModelResource].getMethods.toSeq
      .filter(_.getName == "createModel")
      .flatMap(_.getParameterAnnotations.toSeq.flatten)
      .collect { case header: HeaderParam => header.value() }
    headers shouldBe Seq("Texera-Conversation", "Texera-Project")
    Resources.ConversationHeader shouldBe "Texera-Conversation"
    Resources.ProjectHeader shouldBe "Texera-Project"
  }

  it should "go into the project the request names, which needs write on it" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    val made = create("in-the-lab", asBob, project = lab)
    Resources.find(ctx, made.model.mid).map(_.getProject) shouldBe Some(lab)
    // Alice reads the lab, which is not enough to make something in it.
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy create("not-in-the-lab", asAlice, project = lab)
    ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.MODEL)) shouldBe 1
  }

  it should "be refused when what it names is not a conversation" in {
    val notAChat = create("a-model", asBob).model.mid
    a[BadRequestException] should be thrownBy create("in-a-model", asBob, notAChat)
    a[NotFoundException] should be thrownBy create("in-nothing", asBob, Integer.valueOf(987654))
    ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.MODEL)) shouldBe 1
  }

  "A model" should "have no conversation when the request that makes it names none, and its owner on no access list" in {
    val made = create("by-hand", asBob)
    val resource = Resources.find(ctx, made.model.mid).get
    resource.getKind shouldBe ResourceKindEnum.MODEL
    resource.getCreatedIn shouldBe null
    (resource.getOwnerUid, resource.getCreatedBy) shouldBe ((bob.getUid, bob.getUid))
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(made.model.mid)) shouldBe 0
    made.model.repositoryName shouldBe s"model-${made.model.mid}"
  }

  it should "answer with the fields the model table had as columns" in {
    // The mapper of the service's endpoints.
    val mapper = Jackson.newObjectMapper().registerModule(DefaultScalaModule)
    val answered = mapper.readTree(mapper.writeValueAsString(create("answered", asBob)))

    answered.fieldNames().asScala.toSet shouldBe
      Set("model", "ownerEmail", "accessPrivilege", "isOwner", "size")
    val model = answered.get("model")
    model.fieldNames().asScala.toSet shouldBe Set(
      "mid",
      "ownerUid",
      "name",
      "repositoryName",
      "isPublic",
      "isDownloadable",
      "description",
      "creationTime",
      "coverImage",
      "framework",
      "format"
    )
    model.get("name").asText shouldBe "answered"
    model.get("ownerUid").asInt shouldBe bob.getUid.intValue
    model.get("isPublic").asBoolean shouldBe false
    model.get("isDownloadable").asBoolean shouldBe true
    model.get("description").asText shouldBe "made for a test"
    model.get("creationTime").isNumber shouldBe true
    model.get("coverImage").isNull shouldBe true
    model.get("framework").asText shouldBe "pytorch"
    model.get("format").isNull shouldBe true
    answered.get("accessPrivilege").asText shouldBe "WRITE"
    answered.get("isOwner").asBoolean shouldBe true
  }

  "A public model" should "be read, and not written, by whoever it is not shared with, signed in or not" in {
    val mid = create("for-everyone", asBob).model.mid
    a[ForbiddenException] should be thrownBy models.getPublicModel(mid)
    models.toggleModelPublicity(mid, asBob).getStatus shouldBe 200

    // What Alice is answered is her standing: she reads it, as anyone does.
    val read = models.getModel(mid, asAlice)
    (read.accessPrivilege, read.isOwner) shouldBe ((PrivilegeEnum.READ, false))
    val anonymous = models.getPublicModel(mid)
    (anonymous.accessPrivilege, anonymous.isOwner) shouldBe ((PrivilegeEnum.READ, false))
    models.getPublicModelVersionList(mid) shouldBe empty
    // Her model list holds what is hers or shared with her: a public model is found on the hub.
    listedFor(asAlice) shouldBe empty
    models.retrieveOwners(asAlice).asScala shouldBe empty
    a[ForbiddenException] should be thrownBy
      models.updateModelDescription(ModelDescriptionModification(mid, "taken"), asAlice)
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(mid)) shouldBe 0
  }

  "A model's versions" should "be numbered 1, 2, 3 within the model, in the order they are made" in {
    val first = create("versions-first", asBob).model.mid
    val second = create("versions-second", asBob).model.mid

    stage(first, "one.pt")
    models.createModelVersion("", first, asBob)
    stage(first, "two.pt")
    models.createModelVersion("second upload", first, asBob)
    // Another model counts from 1, whatever the ids of its versions are.
    stage(second, "one.pt")
    models.createModelVersion("", second, asBob)
    stage(first, "three.pt")
    models.createModelVersion("", first, asBob)

    versionsOf(first) shouldBe Seq((1, "v1"), (2, "v2 - second upload"), (3, "v3"))
    versionsOf(second) shouldBe Seq((1, "v1"))

    // A request with nothing staged makes no version, and takes no number.
    a[WebApplicationException] should be thrownBy models.createModelVersion("", second, asBob)
    stage(second, "two.pt")
    models.createModelVersion("", second, asBob)
    versionsOf(second) shouldBe Seq((1, "v1"), (2, "v2"))
  }

  "An owner" should "not have two models of one name, while two owners each have one" in {
    val bobs = create("one-name", asBob).model.mid
    a[BadRequestException] should be thrownBy create("one-name", asBob)

    val alices = create("one-name", asAlice).model.mid
    alices should not be bobs
    Models.find(ctx, bob.getEmail, "one-name").map(_.mid) shouldBe Some(bobs)
    Models.find(ctx, alice.getEmail, "one-name").map(_.mid) shouldBe Some(alices)

    // A rename is held to the same rule.
    val other = create("another-name", asBob).model.mid
    a[BadRequestException] should be thrownBy
      models.updateModelName(ModelNameModification(other, "one-name"), asBob)
    Models.find(ctx, other).map(_.name) shouldBe Some("another-name")
    // To the name it has, it is no change; and to a name only another owner uses, it is free.
    models
      .updateModelName(ModelNameModification(other, "another-name"), asBob)
      .getStatus shouldBe 200
    create("alices-only", asAlice)
    models
      .updateModelName(ModelNameModification(other, "alices-only"), asBob)
      .getStatus shouldBe 200
    Models.find(ctx, bob.getEmail, "alices-only").map(_.mid) shouldBe Some(other)
  }

  it should "have a model and a dataset of one name" in {
    ResourceFixtures.dataset(ctx, bob.getUid, "shared-name")
    val mid = create("shared-name", asBob).model.mid
    Models.find(ctx, bob.getEmail, "shared-name").map(_.mid) shouldBe Some(mid)
  }

  "A model endpoint" should "not act on the id of a workflow or of a dataset" in {
    val workflow = ResourceFixtures.workflow(ctx, bob.getUid, "bobs-workflow")
    val dataset = ResourceFixtures.dataset(ctx, bob.getUid, "bobs-dataset")

    // Bob owns each resource, and neither is a model.
    Seq(workflow, dataset).foreach { rid =>
      Models.levelOf(ctx, rid, bob.getUid) shouldBe AccessLevel.None
      a[NotFoundException] should be thrownBy models.getModel(rid, asBob)
      a[NotFoundException] should be thrownBy models.getPublicModel(rid)
      a[NotFoundException] should be thrownBy models.deleteModel(rid, asBob)
      a[NotFoundException] should be thrownBy
        models.updateModelName(ModelNameModification(rid, "renamed"), asBob)
      a[NotFoundException] should be thrownBy
        models.updateModelDescription(ModelDescriptionModification(rid, "taken"), asBob)
      a[NotFoundException] should be thrownBy
        models.updateModelFramework(ModelFrameworkModification(rid, "onnx"), asBob)
      a[NotFoundException] should be thrownBy
        models.updateModelCoverImage(rid, CoverImageRequest("v1/cover.jpg"), asBob)
      a[NotFoundException] should be thrownBy
        models.getModelCoverUrl(rid, Optional.of(asBob))
      a[NotFoundException] should be thrownBy models.getModelVersionList(rid, asBob)
      a[NotFoundException] should be thrownBy models.getPublicModelVersionList(rid)
      a[ForbiddenException] should be thrownBy models.toggleModelPublicity(rid, asBob)
      a[ForbiddenException] should be thrownBy models.toggleModelDownloadable(rid, asBob)
      a[ForbiddenException] should be thrownBy models.createModelVersion("", rid, asBob)
      a[ForbiddenException] should be thrownBy upload(rid, "taken.pt", asBob)
      a[ForbiddenException] should be thrownBy models.getModelDiff(rid, asBob)
    }

    val untouched = Seq(workflow, dataset).map(Resources.find(ctx, _).get)
    untouched.map(r => (r.getKind, r.getName, r.getDescription, r.getIsPublic)) shouldBe Seq(
      (ResourceKindEnum.WORKFLOW, "bobs-workflow", null, java.lang.Boolean.FALSE),
      (ResourceKindEnum.DATASET, "bobs-dataset", "", java.lang.Boolean.FALSE)
    )
    listedFor(asBob) shouldBe empty
  }

  "Deleting a model" should "delete its resource row, and deleting the resource deletes the model" in {
    val byEndpoint = create("deleted-by-the-endpoint", asBob).model.mid
    val byResource = create("deleted-as-a-resource", asBob).model.mid
    stage(byResource, "weights.pt")
    models.createModelVersion("", byResource, asBob)

    models.deleteModel(byEndpoint, asBob).getStatus shouldBe 200
    Resources.find(ctx, byEndpoint) shouldBe None
    Models.find(ctx, byEndpoint) shouldBe None

    Resources.delete(ctx, byResource)
    Models.find(ctx, byResource) shouldBe None
    ctx.fetchCount(MODEL_VERSION, MODEL_VERSION.MID.eq(byResource)) shouldBe 0
  }
}
