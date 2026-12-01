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

import jakarta.ws.rs.{BadRequestException, ForbiddenException, NotFoundException}
import org.apache.texera.auth.SessionUser
import org.apache.texera.common.config.ComputingUnitConfig
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.RESOURCE_ACCESS
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.{AccessLevel, ComputingUnits}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/**
  * Spec for [[ComputingUnitAccessResource]] with sharing ENABLED, backed by an embedded
  * Postgres (via [[MockTexeraDB]]). Covers the endpoints — grantAccess, revokeAccess,
  * getComputingUnitAccessList, getOwner — and the level the access rule gives each user of a
  * unit ([[ComputingUnits.levelOf]]).
  *
  * The suite runs with COMPUTING_UNIT_SHARING_ENABLED=true (set in build.sbt), which
  * `ensureSharingIsEnabled()` requires; the first case asserts this so a missing env var
  * fails loudly instead of silently short-circuiting every case with a ForbiddenException.
  * The sharing-DISABLED branch is covered separately by ComputingUnitAccessSharingDisabledSpec,
  * which forks without that env var (the flag is a load-time val).
  */
class ComputingUnitAccessResourceSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private val ownerUser: User = {
    val user = new User
    user.setName("cu_owner")
    user.setEmail("cu_owner@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val granteeUser: User = {
    val user = new User
    user.setName("cu_grantee")
    user.setEmail("cu_grantee@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val strangerUser: User = {
    val user = new User
    user.setName("cu_stranger")
    user.setEmail("cu_stranger@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val nonExistentEmail: String = "nobody@test.com"
  private val nonExistentCuid: Integer = 999999

  lazy val accessResource = new ComputingUnitAccessResource()

  lazy val ownerSession = new SessionUser(ownerUser)
  lazy val strangerSession = new SessionUser(strangerUser)

  private var cuid: Integer = _

  private def accessEmails(cuid: Integer): List[String] =
    accessResource.getComputingUnitAccessList(ownerSession, cuid).map(_.email)

  /** Shares the unit directly, bypassing the grant endpoint, to set up helper tests. */
  private def grantDirectly(uid: Integer, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, cuid, uid, privilege)

  /** Whether the unit's access list has a row for `uid`, whatever it says. */
  private def hasRow(uid: Integer): Boolean =
    getDSLContext.fetchExists(
      RESOURCE_ACCESS,
      RESOURCE_ACCESS.RID.eq(cuid).and(RESOURCE_ACCESS.UID.eq(uid))
    )

  private def levelOf(uid: Integer): AccessLevel = ComputingUnits.levelOf(getDSLContext, cuid, uid)

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()

    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(ownerUser)
    userDao.insert(granteeUser)
    userDao.insert(strangerUser)

    cuid = ResourceFixtures.computingUnit(getDSLContext, ownerUser.getUid, "owned-unit")
  }

  override protected def beforeEach(): Unit = {
    super.beforeEach()
    // every test starts with no explicit grants on the unit
    getDSLContext.deleteFrom(RESOURCE_ACCESS).execute()
  }

  override protected def afterAll(): Unit = {
    try shutdownDB()
    finally super.afterAll()
  }

  "the test environment" should "have computing-unit sharing enabled" in {
    // guards against a silent misconfiguration that would make every case below
    // short-circuit in ensureSharingIsEnabled rather than test the intended paths
    ComputingUnitConfig.sharingComputingUnitEnabled shouldBe true
  }

  // ===========================================================================
  // grantAccess
  // ===========================================================================

  "grantAccess" should "add a grantee that appears in the access list" in {
    accessResource.grantAccess(ownerSession, cuid, granteeUser.getEmail, PrivilegeEnum.READ)

    val entries = accessResource.getComputingUnitAccessList(ownerSession, cuid)
    entries should have size 1
    entries.head.email shouldEqual granteeUser.getEmail
    entries.head.privilege shouldEqual PrivilegeEnum.READ
  }

  it should "reject an unknown email with a 400 instead of crashing" in {
    val ex = intercept[BadRequestException] {
      accessResource.grantAccess(ownerSession, cuid, nonExistentEmail, PrivilegeEnum.READ)
    }
    ex.getResponse.getStatus shouldEqual 400
    ex.getMessage should include("User with the given email does not exist")
    accessEmails(cuid) shouldBe empty
  }

  it should "reject granting to a placeholder account with a 400" in {
    val placeholder = new User
    placeholder.setName("cu_placeholder")
    placeholder.setEmail("cu-placeholder@test.com")
    placeholder.setRole(UserRoleEnum.INACTIVE)
    placeholder.setIsPlaceholder(true)
    new UserDao(getDSLContext.configuration()).insert(placeholder)

    val ex = intercept[BadRequestException] {
      accessResource.grantAccess(ownerSession, cuid, "cu-placeholder@test.com", PrivilegeEnum.READ)
    }
    ex.getResponse.getStatus shouldEqual 400
    accessEmails(cuid) shouldBe empty
  }

  it should "update the privilege in place when re-granting with a different privilege" in {
    accessResource.grantAccess(ownerSession, cuid, granteeUser.getEmail, PrivilegeEnum.READ)
    accessResource.grantAccess(ownerSession, cuid, granteeUser.getEmail, PrivilegeEnum.WRITE)

    val entries = accessResource.getComputingUnitAccessList(ownerSession, cuid)
    entries should have size 1
    entries.head.email shouldEqual granteeUser.getEmail
    entries.head.privilege shouldEqual PrivilegeEnum.WRITE
  }

  it should "refuse to change the owner's privilege" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.WRITE)

    val ex = intercept[ForbiddenException] {
      accessResource.grantAccess(
        new SessionUser(granteeUser),
        cuid,
        ownerUser.getEmail,
        PrivilegeEnum.READ
      )
    }
    ex.getResponse.getStatus shouldEqual 403
    hasRow(ownerUser.getUid) shouldBe false
  }

  it should "reject a caller without write access with a 403" in {
    val ex = intercept[ForbiddenException] {
      accessResource.grantAccess(strangerSession, cuid, granteeUser.getEmail, PrivilegeEnum.READ)
    }
    ex.getResponse.getStatus shouldEqual 403
    ex.getMessage should include("does not have permission to grant access")
  }

  it should "refuse a share at NONE with a 400 and store nothing" in {
    val ex = intercept[BadRequestException] {
      accessResource.grantAccess(ownerSession, cuid, granteeUser.getEmail, PrivilegeEnum.NONE)
    }
    ex.getResponse.getStatus shouldEqual 400
    hasRow(granteeUser.getUid) shouldBe false
  }

  // ===========================================================================
  // revokeAccess
  // ===========================================================================

  "revokeAccess" should "remove the grantee from the access list" in {
    accessResource.grantAccess(ownerSession, cuid, granteeUser.getEmail, PrivilegeEnum.READ)
    accessEmails(cuid) should contain(granteeUser.getEmail)

    accessResource.revokeAccess(ownerSession, cuid, granteeUser.getEmail)

    accessEmails(cuid) shouldBe empty
  }

  it should "reject an unknown email with a 400 instead of crashing" in {
    val ex = intercept[BadRequestException] {
      accessResource.revokeAccess(ownerSession, cuid, nonExistentEmail)
    }
    ex.getResponse.getStatus shouldEqual 400
    ex.getMessage should include("User with the given email does not exist")
  }

  it should "refuse to revoke the owner's access" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.WRITE)
    grantDirectly(ownerUser.getUid, PrivilegeEnum.WRITE)

    val ex = intercept[ForbiddenException] {
      accessResource.revokeAccess(new SessionUser(granteeUser), cuid, ownerUser.getEmail)
    }
    ex.getResponse.getStatus shouldEqual 403
    hasRow(ownerUser.getUid) shouldBe true
  }

  it should "reject a caller without write access with a 403" in {
    accessResource.grantAccess(ownerSession, cuid, granteeUser.getEmail, PrivilegeEnum.READ)

    val ex = intercept[ForbiddenException] {
      accessResource.revokeAccess(strangerSession, cuid, granteeUser.getEmail)
    }
    ex.getResponse.getStatus shouldEqual 403
    ex.getMessage should include("does not have permission to revoke access")
  }

  // ===========================================================================
  // getComputingUnitAccessList
  // ===========================================================================

  "getComputingUnitAccessList" should "return an empty list when nothing is granted" in {
    accessResource.getComputingUnitAccessList(ownerSession, cuid) shouldBe empty
  }

  it should "leave out a row held by the owner" in {
    grantDirectly(ownerUser.getUid, PrivilegeEnum.READ)
    grantDirectly(granteeUser.getUid, PrivilegeEnum.READ)

    accessEmails(cuid) shouldBe List(granteeUser.getEmail)
  }

  it should "be forbidden for a user who cannot see the unit" in {
    val ex = intercept[ForbiddenException] {
      accessResource.getComputingUnitAccessList(strangerSession, cuid)
    }
    ex.getResponse.getStatus shouldEqual 403
  }

  it should "be forbidden for a unit that does not exist" in {
    assertThrows[ForbiddenException] {
      accessResource.getComputingUnitAccessList(ownerSession, nonExistentCuid)
    }
  }

  it should "be readable by a READ grantee" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.READ)

    accessResource
      .getComputingUnitAccessList(new SessionUser(granteeUser), cuid)
      .map(_.email) shouldBe List(granteeUser.getEmail)
  }

  it should "list every grantee with their email, name, and privilege" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.READ)
    grantDirectly(strangerUser.getUid, PrivilegeEnum.WRITE)

    val entries = accessResource.getComputingUnitAccessList(ownerSession, cuid)
    entries should have size 2

    val byEmail = entries.map(entry => entry.email -> entry).toMap
    byEmail(granteeUser.getEmail).name shouldEqual granteeUser.getName
    byEmail(granteeUser.getEmail).privilege shouldEqual PrivilegeEnum.READ
    byEmail(strangerUser.getEmail).privilege shouldEqual PrivilegeEnum.WRITE
  }

  // ===========================================================================
  // The level the access rule gives each user of the unit
  // ===========================================================================

  "the owner" should "own the unit, and own nothing else" in {
    levelOf(ownerUser.getUid) shouldBe AccessLevel.Own
    levelOf(strangerUser.getUid) shouldBe AccessLevel.None
    ComputingUnits.levelOf(getDSLContext, nonExistentCuid, ownerUser.getUid) shouldBe
      AccessLevel.None
  }

  it should "own the unit whatever a row of its access list says" in {
    grantDirectly(ownerUser.getUid, PrivilegeEnum.READ)
    levelOf(ownerUser.getUid) shouldBe AccessLevel.Own
  }

  "a READ grantee" should "read but not write the unit" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.READ)
    levelOf(granteeUser.getUid) shouldBe AccessLevel.Read
  }

  "a WRITE grantee" should "read and write the unit" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.WRITE)
    levelOf(granteeUser.getUid) shouldBe AccessLevel.Write
  }

  "a user with no grant" should "neither read nor write the unit" in {
    levelOf(strangerUser.getUid) shouldBe AccessLevel.None
  }

  // ===========================================================================
  // getOwner
  // ===========================================================================

  "getOwner" should "reject a nonexistent computing unit with a 404 instead of crashing" in {
    val ex = intercept[NotFoundException] {
      accessResource.getOwner(ownerSession, nonExistentCuid)
    }
    ex.getResponse.getStatus shouldEqual 404
    ex.getMessage should include(s"Computing unit with cuid=$nonExistentCuid does not exist")
  }

  it should "return the owner's email for an existing unit" in {
    accessResource.getOwner(ownerSession, cuid) shouldEqual ownerUser.getEmail
  }

  it should "return it to whoever the unit is shared with" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.READ)
    accessResource.getOwner(new SessionUser(granteeUser), cuid) shouldEqual ownerUser.getEmail
  }

  it should "answer a user the unit is not shared with as for a unit that is not there" in {
    val ex = intercept[NotFoundException] {
      accessResource.getOwner(strangerSession, cuid)
    }
    ex.getResponse.getStatus shouldEqual 404
    ex.getMessage should include(s"Computing unit with cuid=$cuid does not exist")
  }
}
