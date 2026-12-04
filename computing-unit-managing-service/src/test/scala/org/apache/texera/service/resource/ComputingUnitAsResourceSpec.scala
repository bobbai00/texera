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
import jakarta.ws.rs.{BadRequestException, ForbiddenException, HeaderParam, NotFoundException}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.{AccessLevel, ComputingUnits, ResourceAccess, Resources}
import org.apache.texera.service.resource.ComputingUnitManagingResource.{
  DashboardWorkflowComputingUnit,
  WorkflowComputingUnitCreationParams
}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import scala.jdk.CollectionConverters._

/**
  * A computing unit as a resource: its id is a rid, it may be made in a conversation, whoever it
  * is shared with, or the conversation it was made in is shared with, may use it, and the id of
  * another kind names no unit. This suite's JVM shares units (build.sbt);
  * [[ComputingUnitAsResourceSharingDisabledSpec]] is a deployment that does not.
  */
class ComputingUnitAsResourceSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@unit-as-resource.test")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val bob = newUser("bob")
  private val alice = newUser("alice")
  private lazy val asBob = new SessionUser(bob)
  private lazy val asAlice = new SessionUser(alice)

  private def ctx = getDSLContext

  // A no-op notifier, so no test sends mail.
  private lazy val units = new ComputingUnitManagingResource((_, _) => ())
  private lazy val access = new ComputingUnitAccessResource()

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice).foreach(users.insert)
  }

  // Every test starts with no resource of any kind: a unit's own row goes with its resource row.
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

  /** A local unit, as the demo loaders and the React app make one. */
  private def create(
      name: String,
      user: SessionUser,
      conversation: Integer = null,
      project: Integer = null
  ): DashboardWorkflowComputingUnit =
    units.createWorkflowComputingUnit(
      WorkflowComputingUnitCreationParams(
        name = name,
        unitType = "local",
        cpuLimit = "NaN",
        memoryLimit = "NaN",
        gpuLimit = "NaN",
        jvmMemorySize = "NaN",
        shmSize = "NaN",
        uri = Some("http://localhost:8085")
      ),
      user,
      conversation,
      project
    )

  private def listedFor(user: SessionUser): Map[Integer, DashboardWorkflowComputingUnit] =
    units.listComputingUnits(user).map(listed => listed.computingUnit.cuid -> listed).toMap

  private def unitsMade: Int =
    ctx.fetchCount(RESOURCE, RESOURCE.KIND.eq(ResourceKindEnum.COMPUTING_UNIT))

  "the test environment" should "share units" in {
    ComputingUnits.sharingEnabled shouldBe true
  }

  "A unit" should "be a resource of its kind, owned by whoever made it, with no row of an access list" in {
    val made = create("by-hand", asBob)
    val resource = Resources.find(ctx, made.computingUnit.cuid).get
    (resource.getKind, resource.getName) shouldBe ((ResourceKindEnum.COMPUTING_UNIT, "by-hand"))
    (resource.getOwnerUid, resource.getCreatedBy) shouldBe ((bob.getUid, bob.getUid))
    resource.getCreatedIn shouldBe null
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(made.computingUnit.cuid)) shouldBe 0
    (made.isOwner, made.accessPrivilege) shouldBe ((true, PrivilegeEnum.WRITE))
    made.ownerName shouldBe "bob"
    made.computingUnit.creationTime shouldBe resource.getCreationTime
  }

  it should "be listed for, and used by, whoever it is shared with, at the level shared, and gone for them when the share is taken back" in {
    val cuid = create("shared", asBob).computingUnit.cuid
    listedFor(asAlice) shouldBe empty
    a[NotFoundException] should be thrownBy units.getComputingUnitInfo(cuid, asAlice)

    access.grantAccess(asBob, cuid, alice.getEmail, PrivilegeEnum.READ)
    val listed = listedFor(asAlice)(cuid)
    (listed.isOwner, listed.accessPrivilege, listed.ownerName) shouldBe
      ((false, PrivilegeEnum.READ, "bob"))
    units.getComputingUnitInfo(cuid, asAlice).accessPrivilege shouldBe PrivilegeEnum.READ
    units.renameComputingUnit(cuid, "renamed by alice", asAlice).getStatus shouldBe 403

    access.grantAccess(asBob, cuid, alice.getEmail, PrivilegeEnum.WRITE)
    listedFor(asAlice)(cuid).accessPrivilege shouldBe PrivilegeEnum.WRITE
    units.renameComputingUnit(cuid, "renamed by alice", asAlice).getStatus shouldBe 200
    units.getComputingUnitInfo(cuid, asBob).computingUnit.name shouldBe "renamed by alice"
    // She uses it; ending it and its pod's numbers stay its owner's.
    units.terminateComputingUnit(cuid, asAlice).getStatus shouldBe 400
    a[BadRequestException] should be thrownBy
      units.getComputingUnitMetricsEndpoint(cuid.toString, asAlice)

    access.revokeAccess(asBob, cuid, alice.getEmail)
    listedFor(asAlice) shouldBe empty
    a[NotFoundException] should be thrownBy units.getComputingUnitInfo(cuid, asAlice)
    ComputingUnits.levelOf(ctx, cuid, alice.getUid) shouldBe AccessLevel.None
  }

  "A unit made in a conversation" should "be listed for and usable by whoever the conversation is shared with at WRITE, and gone for them when the share is revoked" in {
    val chat = conversationOf(bob)
    val cuid = create("made-in-the-chat", asBob, chat).computingUnit.cuid
    Resources.find(ctx, cuid).map(_.getCreatedIn) shouldBe Some(chat)
    listedFor(asAlice) shouldBe empty

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val listed = listedFor(asAlice)(cuid)
    (listed.isOwner, listed.accessPrivilege, listed.ownerName) shouldBe
      ((false, PrivilegeEnum.WRITE, "bob"))
    ComputingUnits.levelOf(ctx, cuid, alice.getUid) shouldBe AccessLevel.Write
    units.renameComputingUnit(cuid, "renamed in the chat", asAlice).getStatus shouldBe 200
    // It stays Bob's: she uses it through the conversation, and no row of its list names her.
    ctx.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.RID.eq(cuid)) shouldBe 0
    access.getComputingUnitAccessList(asAlice, cuid) shouldBe empty
    units.terminateComputingUnit(cuid, asAlice).getStatus shouldBe 400

    ResourceAccess.revoke(ctx, chat, alice.getUid) shouldBe true
    listedFor(asAlice) shouldBe empty
    units.renameComputingUnit(cuid, "taken", asAlice).getStatus shouldBe 403
    units.getComputingUnitInfo(cuid, asBob).computingUnit.name shouldBe "renamed in the chat"
  }

  "A request that makes a unit in a conversation" should "be refused to whoever may not write in it, and make nothing" in {
    val chat = conversationOf(bob)

    // Alice cannot see the conversation: it is not found, to her.
    a[NotFoundException] should be thrownBy create("refused", asAlice, chat)
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy create("refused", asAlice, chat)
    unitsMade shouldBe 0

    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)
    val made = create("made-by-alice", asAlice, chat)
    (made.isOwner, made.accessPrivilege) shouldBe ((true, PrivilegeEnum.WRITE))
    Resources.find(ctx, made.computingUnit.cuid).map(_.getCreatedIn) shouldBe Some(chat)
    // It is Alice's own, and Bob's to use, as the owner of the conversation it was made in.
    ComputingUnits.levelOf(ctx, made.computingUnit.cuid, bob.getUid) shouldBe AccessLevel.Write
  }

  it should "name the conversation and the project in their headers" in {
    val headers = classOf[ComputingUnitManagingResource].getMethods.toSeq
      .filter(_.getName == "createWorkflowComputingUnit")
      .flatMap(_.getParameterAnnotations.toSeq.flatten)
      .collect { case header: HeaderParam => header.value() }
    headers shouldBe Seq(Resources.ConversationHeader, Resources.ProjectHeader)
  }

  "A request that makes a unit in a project" should "put it there, which needs write on the project" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    val made = create("in-the-lab", asBob, project = lab).computingUnit.cuid
    Resources.find(ctx, made).map(_.getProject) shouldBe Some(lab)
    ResourceAccess.grant(ctx, lab, alice.getUid, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy create("not-in-the-lab", asAlice, project = lab)
    unitsMade shouldBe 1
  }

  "The list of units" should "hold only those in a project, when it names one" in {
    val lab = Resources.create(ctx, ResourceKindEnum.PROJECT, "lab", bob.getUid)
    val inTheLab = create("in-the-lab", asBob, project = lab).computingUnit.cuid
    val elsewhere = create("elsewhere", asBob).computingUnit.cuid
    units.listComputingUnits(asBob, lab).map(_.computingUnit.cuid) shouldBe List(inTheLab)
    listedFor(asBob).keySet shouldBe Set(inTheLab, elsewhere)
  }

  it should "be refused when what it names is not a conversation" in {
    val notAChat = create("a-unit", asBob).computingUnit.cuid
    a[BadRequestException] should be thrownBy create("in-a-unit", asBob, notAChat)
    a[NotFoundException] should be thrownBy create("in-nothing", asBob, Integer.valueOf(987654))
    unitsMade shouldBe 1
  }

  "The id of another kind" should "name no unit at any endpoint, even to the owner of what it names" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "a workflow")
    a[NotFoundException] should be thrownBy units.getComputingUnitInfo(wid, asBob)
    a[NotFoundException] should be thrownBy units.terminateComputingUnit(wid, asBob)
    a[NotFoundException] should be thrownBy units.renameComputingUnit(wid, "renamed", asBob)
    a[NotFoundException] should be thrownBy
      units.getComputingUnitMetricsEndpoint(wid.toString, asBob)
    a[NotFoundException] should be thrownBy
      units.getComputingUnitResourceLimit(wid.toString, asBob)
    a[ForbiddenException] should be thrownBy access.getComputingUnitAccessList(asBob, wid)
    a[ForbiddenException] should be thrownBy
      access.grantAccess(asBob, wid, alice.getEmail, PrivilegeEnum.READ)
    a[ForbiddenException] should be thrownBy access.revokeAccess(asBob, wid, alice.getEmail)
    a[NotFoundException] should be thrownBy access.getOwner(asBob, wid)
    units.listComputingUnits(asBob) shouldBe empty
    // Nothing was changed through the id.
    Resources.find(ctx, wid).map(_.getName) shouldBe Some("a workflow")
    ctx.fetchCount(RESOURCE_ACCESS) shouldBe 0
  }

  "A unit's name" should "be its resource's: trimmed, and as long as a resource's name may be" in {
    create("  padded  ", asBob).computingUnit.name shouldBe "padded"
    val longest = "n" * Resources.MaxNameLength
    create(longest, asBob).computingUnit.name shouldBe longest
    a[BadRequestException] should be thrownBy
      create("n" * (Resources.MaxNameLength + 1), asBob)
    unitsMade shouldBe 2
  }

  "A unit" should "answer with the fields the unit table had as columns" in {
    // The mapper of the service's endpoints.
    val mapper = Jackson.newObjectMapper().registerModule(DefaultScalaModule)
    val answered = mapper.readTree(mapper.writeValueAsString(create("answered", asBob)))

    answered.fieldNames().asScala.toSet shouldBe Set(
      "computingUnit",
      "status",
      "statusReason",
      "metrics",
      "isOwner",
      "accessPrivilege",
      "ownerAvatar",
      "ownerName"
    )
    val unit = answered.get("computingUnit")
    unit.fieldNames().asScala.toSet shouldBe Set(
      "cuid",
      "uid",
      "name",
      "creationTime",
      "terminateTime",
      "terminationReason",
      "type",
      "uri",
      "resource"
    )
    unit.get("uid").asInt shouldBe bob.getUid.intValue
    unit.get("name").asText shouldBe "answered"
    unit.get("type").asText shouldBe "local"
    unit.get("uri").asText shouldBe "http://localhost:8085"
    unit.get("creationTime").isNumber shouldBe true
    unit.get("terminateTime").isNull shouldBe true
    answered.get("accessPrivilege").asText shouldBe "WRITE"
    answered.get("isOwner").asBoolean shouldBe true
    answered.get("ownerName").asText shouldBe "bob"
  }
}
