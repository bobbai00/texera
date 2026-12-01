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

import jakarta.ws.rs.NotFoundException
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

/**
  * A computing unit on a deployment that does not share units: whatever its access list or the
  * conversation it was made in says, it is its owner's alone. The suite has a JVM of its own,
  * without COMPUTING_UNIT_SHARING_ENABLED (build.sbt, as every `*SharingDisabledSpec` has).
  */
class ComputingUnitAsResourceSharingDisabledSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@unit-not-shared.test")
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

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(bob, alice).foreach(users.insert)
  }

  override protected def beforeEach(): Unit = {
    super.beforeEach()
    ctx.deleteFrom(RESOURCE_ACCESS).execute()
    ctx.deleteFrom(RESOURCE).execute()
  }

  override protected def afterAll(): Unit = {
    try shutdownDB()
    finally super.afterAll()
  }

  private def create(name: String, conversation: Integer = null): Integer =
    units
      .createWorkflowComputingUnit(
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
        asBob,
        conversation
      )
      .computingUnit
      .cuid

  private def listedFor(user: SessionUser): Map[Integer, DashboardWorkflowComputingUnit] =
    units.listComputingUnits(user).map(listed => listed.computingUnit.cuid -> listed).toMap

  /** What Bob, its owner, is answered of unit `cuid`, as ever. */
  private def stillBobs(cuid: Integer): Unit = {
    val listed = listedFor(asBob)(cuid)
    (listed.isOwner, listed.accessPrivilege) shouldBe ((true, PrivilegeEnum.WRITE))
    units.getComputingUnitInfo(cuid, asBob).accessPrivilege shouldBe PrivilegeEnum.WRITE
    ComputingUnits.levelOf(ctx, cuid, bob.getUid) shouldBe AccessLevel.Own
  }

  "the test environment" should "not share units" in {
    ComputingUnits.sharingEnabled shouldBe false
  }

  "A unit" should "be its owner's alone, whoever its access list names" in {
    val cuid = create("bobs")
    // A row such as the grant endpoint wrote while units were shared.
    ResourceAccess.grant(ctx, cuid, alice.getUid, PrivilegeEnum.WRITE)

    listedFor(asAlice) shouldBe empty
    a[NotFoundException] should be thrownBy units.getComputingUnitInfo(cuid, asAlice)
    units.renameComputingUnit(cuid, "renamed by alice", asAlice).getStatus shouldBe 403
    ComputingUnits.levelOf(ctx, cuid, alice.getUid) shouldBe AccessLevel.None
    // What the one rule alone would give her.
    ResourceAccess.levelOf(ctx, cuid, alice.getUid) shouldBe AccessLevel.Write
    stillBobs(cuid)
  }

  "A unit made in a conversation" should "be its owner's alone, whoever the conversation is shared with" in {
    val chat = Resources.create(ctx, ResourceKindEnum.CONVERSATION, "chat", bob.getUid)
    val cuid = create("made-in-the-chat", chat)
    ResourceAccess.grant(ctx, chat, alice.getUid, PrivilegeEnum.WRITE)

    listedFor(asAlice) shouldBe empty
    a[NotFoundException] should be thrownBy units.getComputingUnitInfo(cuid, asAlice)
    units.renameComputingUnit(cuid, "renamed by alice", asAlice).getStatus shouldBe 403
    ComputingUnits.levelOf(ctx, cuid, alice.getUid) shouldBe AccessLevel.None
    // The conversation shares what else it made, as on every deployment.
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "made-in-the-chat", createdIn = chat)
    ResourceAccess.levelOf(ctx, wid, alice.getUid, ResourceKindEnum.WORKFLOW) shouldBe
      AccessLevel.Write
    stillBobs(cuid)
  }

  "The id of another kind" should "name no unit, even to the owner of what it names" in {
    val wid = ResourceFixtures.workflow(ctx, bob.getUid, "a workflow")
    a[NotFoundException] should be thrownBy units.getComputingUnitInfo(wid, asBob)
    ComputingUnits.levelOf(ctx, wid, bob.getUid) shouldBe AccessLevel.None
  }
}
