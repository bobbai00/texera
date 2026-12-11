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
import org.apache.texera.dao.{DatabaseFlatSpec, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.RESOURCE_ACCESS
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.{AccessLevel, ComputingUnits}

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
class ComputingUnitAccessResourceSpec extends DatabaseFlatSpec() {

  import ComputingUnitManagingResourceSpec.testUser

  private val ownerUser = testUser("cu_owner", "cu_owner@test.com")
  private val granteeUser = testUser("cu_grantee", "cu_grantee@test.com")
  private val strangerUser = testUser("cu_stranger", "cu_stranger@test.com")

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

  override protected def onBeforeAll(): Unit = {
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(ownerUser)
    userDao.insert(granteeUser)
    userDao.insert(strangerUser)

    cuid = ResourceFixtures.computingUnit(getDSLContext, ownerUser.getUid, "owned-unit")
  }

  // every test starts with no explicit grants on the unit
  override protected def cleanup(): Unit =
    getDSLContext.deleteFrom(RESOURCE_ACCESS).execute()

  private def grant(
      email: String,
      privilege: PrivilegeEnum = PrivilegeEnum.READ,
      caller: SessionUser = ownerSession
  ): Unit =
    accessResource.grantAccess(caller, cuid, email, privilege)

  private def grantedPrivileges: List[(String, org.jooq.EnumType)] =
    accessResource.getComputingUnitAccessList(ownerSession, cuid).map(e => (e.email, e.privilege))

  private def badRequest(request: => Any): BadRequestException = {
    val ex = intercept[BadRequestException](request)
    ex.getResponse.getStatus shouldEqual 400
    ex
  }

  private def forbidden(request: => Any): ForbiddenException = {
    val ex = intercept[ForbiddenException](request)
    ex.getResponse.getStatus shouldEqual 403
    ex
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
    grant(granteeUser.getEmail)

    grantedPrivileges shouldBe List((granteeUser.getEmail, PrivilegeEnum.READ))
  }

  it should "reject an unknown email with a 400 instead of crashing" in {
    val ex = badRequest(grant(nonExistentEmail))
    ex.getMessage should include("User with the given email does not exist")
    accessEmails(cuid) shouldBe empty
  }

  it should "reject granting to a placeholder account with a 400" in {
    val placeholder = testUser("cu_placeholder", "cu-placeholder@test.com", UserRoleEnum.INACTIVE)
    placeholder.setIsPlaceholder(true)
    new UserDao(getDSLContext.configuration()).insert(placeholder)

    badRequest(grant("cu-placeholder@test.com"))
    accessEmails(cuid) shouldBe empty
  }

  it should "update the privilege in place when re-granting with a different privilege" in {
    grant(granteeUser.getEmail)
    grant(granteeUser.getEmail, PrivilegeEnum.WRITE)

    grantedPrivileges shouldBe List((granteeUser.getEmail, PrivilegeEnum.WRITE))
  }

  it should "refuse to change the owner's privilege" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.WRITE)

    forbidden(grant(ownerUser.getEmail, caller = new SessionUser(granteeUser)))
    hasRow(ownerUser.getUid) shouldBe false
  }

  it should "reject a caller without write access with a 403" in {
    val ex = forbidden(grant(granteeUser.getEmail, caller = strangerSession))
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
    grant(granteeUser.getEmail)
    accessEmails(cuid) should contain(granteeUser.getEmail)

    accessResource.revokeAccess(ownerSession, cuid, granteeUser.getEmail)

    accessEmails(cuid) shouldBe empty
  }

  it should "reject an unknown email with a 400 instead of crashing" in {
    val ex = badRequest(accessResource.revokeAccess(ownerSession, cuid, nonExistentEmail))
    ex.getMessage should include("User with the given email does not exist")
  }

  it should "refuse to revoke the owner's access" in {
    grantDirectly(granteeUser.getUid, PrivilegeEnum.WRITE)
    grantDirectly(ownerUser.getUid, PrivilegeEnum.WRITE)

    forbidden(accessResource.revokeAccess(new SessionUser(granteeUser), cuid, ownerUser.getEmail))
    hasRow(ownerUser.getUid) shouldBe true
  }

  it should "reject a caller without write access with a 403" in {
    grant(granteeUser.getEmail)

    val ex = forbidden(accessResource.revokeAccess(strangerSession, cuid, granteeUser.getEmail))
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
    forbidden(accessResource.getComputingUnitAccessList(strangerSession, cuid))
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
