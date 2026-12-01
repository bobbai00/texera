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

import jakarta.ws.rs.core.Response
import jakarta.ws.rs.{BadRequestException, ForbiddenException}
import org.apache.texera.amber.core.storage.RepositoryKind
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.Tables.RESOURCE_ACCESS
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.AccessLevel
import org.apache.texera.service.resource.ResourceSharing.AccessEntry
import org.jooq.{DSLContext, Record}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import scala.jdk.CollectionConverters._

/**
  * The share endpoints of a dataset and of a model, and what the access rule says of one of
  * their kind, case by case for both: [[DatasetAccessResourceSpec]] and
  * [[ModelAccessResourceSpec]]. Each is a resource: its owner and whether it is public are in
  * its resource row, who it is shared with is the access list every resource has, and what a
  * user may do with it is what the one access rule says ([[RepositoryKind.levelOf]]). A subclass
  * makes one of its kind, reads one as its kind answers it, and binds the cases to its endpoints.
  *
  * @param kind the kind of the resources the endpoints serve
  */
abstract class AccessResourceBehaviors(kind: RepositoryKind[_ <: Record])
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private val label: String = kind.label
  private val Label: String = label.capitalize

  /** Inserts one resource owned by `ownerUid` and returns its id. */
  protected def insertResource(
      name: String,
      description: String,
      isPublic: Boolean,
      ownerUid: Integer
  ): Integer

  /** Whether the one `id` names is public, as its kind reads it; None when it names none. */
  protected def isPublicOf(id: Integer): Option[java.lang.Boolean]

  // the resource's endpoints
  protected def grant(id: Integer, email: String, privilege: String, user: SessionUser): Response
  protected def revoke(id: Integer, email: String, user: SessionUser): Response
  protected def accessListOf(id: Integer, user: SessionUser): java.util.List[AccessEntry]
  protected def ownerEmail(id: Integer, user: SessionUser): String

  // what a user may do with the resource
  private def levelOf(id: Integer, uid: Integer): AccessLevel =
    kind.levelOf(getDSLContext, id, uid)

  // The standing in the words of an access list, which is what the endpoints answer.
  private def userPrivilege(ctx: DSLContext, id: Integer, uid: Integer): PrivilegeEnum =
    kind.levelOf(ctx, id, uid).privilege

  private def userCanRead(ctx: DSLContext, id: Integer, uid: Integer): Boolean =
    kind.levelOf(ctx, id, uid) >= AccessLevel.Read

  private def userCanWrite(ctx: DSLContext, id: Integer, uid: Integer): Boolean =
    kind.levelOf(ctx, id, uid) >= AccessLevel.Write

  // the rows of the resource's access list
  private def grantDirectly(id: Integer, uid: Integer, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, id, uid, privilege)

  /** The privilege on the user's row of the access list, or null when they have none. */
  private def explicitPrivilege(id: Integer, uid: Integer): PrivilegeEnum =
    getDSLContext
      .select(RESOURCE_ACCESS.PRIVILEGE)
      .from(RESOURCE_ACCESS)
      .where(RESOURCE_ACCESS.RID.eq(id).and(RESOURCE_ACCESS.UID.eq(uid)))
      .fetchOneInto(classOf[PrivilegeEnum])

  private def regularUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val ownerUser: User = regularUser(s"${label}_owner")
  private val readGranteeUser: User = regularUser("read_grantee")
  private val writeGranteeUser: User = regularUser("write_grantee")
  private val strangerUser: User = regularUser("stranger")

  private var privateId: Integer = _
  private var publicId: Integer = _
  private val nonExistentId: Integer = 999999

  private lazy val ownerSession = new SessionUser(ownerUser)
  private lazy val writeGranteeSession = new SessionUser(writeGranteeUser)
  private lazy val readGranteeSession = new SessionUser(readGranteeUser)
  private lazy val strangerSession = new SessionUser(strangerUser)

  // An owner with no email, and a private resource they own; inserted on first use.
  private lazy val emaillessOwner: User = {
    val user = new User
    user.setName(s"${label}_emailless_owner")
    user.setRole(UserRoleEnum.REGULAR)
    new UserDao(getDSLContext.configuration()).insert(user)
    user
  }
  private lazy val emaillessOwnedId: Integer = insertResource(
    s"emailless-$label",
    s"$label whose owner has no email",
    isPublic = false,
    emaillessOwner.getUid
  )

  private def accessList(id: Integer, user: SessionUser = ownerSession): List[AccessEntry] =
    accessListOf(id, user).asScala.toList

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()

    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(ownerUser)
    userDao.insert(readGranteeUser)
    userDao.insert(writeGranteeUser)
    userDao.insert(strangerUser)

    privateId = insertResource(
      s"private-$label",
      s"private $label for access tests",
      isPublic = false,
      ownerUser.getUid
    )
    publicId = insertResource(
      s"public-$label",
      s"public $label for access tests",
      isPublic = true,
      ownerUser.getUid
    )
  }

  override protected def beforeEach(): Unit = {
    super.beforeEach()
    // every test starts with no explicit grants
    getDSLContext.deleteFrom(RESOURCE_ACCESS).execute()
  }

  override protected def afterAll(): Unit = {
    try shutdownDB()
    finally super.afterAll()
  }

  // ===========================================================================
  // grantAccess / getAccessList
  // ===========================================================================

  "grantAccess" should "add a grantee that appears in the access list with the granted privilege" in {
    val response = grant(privateId, readGranteeUser.getEmail, "READ", ownerSession)
    response.getStatus shouldEqual 200

    val entries = accessList(privateId)
    entries should have size 1
    entries.head.email shouldEqual readGranteeUser.getEmail
    entries.head.name shouldEqual readGranteeUser.getName
    entries.head.privilege shouldEqual PrivilegeEnum.READ
  }

  it should "reject granting to a placeholder account" in {
    val placeholderEmail = s"$label-placeholder@test.com"
    val placeholder = new User
    placeholder.setName(s"${label}_placeholder")
    placeholder.setEmail(placeholderEmail)
    placeholder.setRole(UserRoleEnum.INACTIVE)
    placeholder.setIsPlaceholder(true)
    new UserDao(getDSLContext.configuration()).insert(placeholder)

    assertThrows[BadRequestException] {
      grant(privateId, placeholderEmail, "READ", ownerSession)
    }
    accessList(privateId) shouldBe empty
  }

  it should "reject granting to an unknown email" in {
    assertThrows[BadRequestException] {
      grant(privateId, "nobody@test.com", "READ", ownerSession)
    }
    accessList(privateId) shouldBe empty
  }

  it should "update the privilege in place when re-granting with a different privilege" in {
    grant(privateId, readGranteeUser.getEmail, "READ", ownerSession)
    grant(privateId, readGranteeUser.getEmail, "WRITE", ownerSession)

    val entries = accessList(privateId)
    entries should have size 1
    entries.head.email shouldEqual readGranteeUser.getEmail
    entries.head.privilege shouldEqual PrivilegeEnum.WRITE
  }

  it should s"allow a WRITE grantee to share the $label" in {
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    val response = grant(privateId, strangerUser.getEmail, "READ", writeGranteeSession)
    response.getStatus shouldEqual 200

    userCanRead(getDSLContext, privateId, strangerUser.getUid) shouldBe true
  }

  it should "be forbidden for a user without write access" in {
    val ex = intercept[ForbiddenException] {
      grant(privateId, readGranteeUser.getEmail, "READ", strangerSession)
    }
    ex.getResponse.getStatus shouldEqual 403
    ex.getMessage should include(s"You do not have permission to modify $label $privateId")
  }

  it should "be forbidden for a READ grantee" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    assertThrows[ForbiddenException] {
      grant(privateId, strangerUser.getEmail, "READ", readGranteeSession)
    }
  }

  "getAccessList" should "return an empty list when no access has been granted" in {
    accessList(privateId) shouldBe empty
  }

  it should "list multiple grantees with their respective privileges" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    val entries = accessList(privateId)
    entries should have size 2
    val privilegeByEmail = entries.map(entry => entry.email -> entry.privilege).toMap
    privilegeByEmail(readGranteeUser.getEmail) shouldEqual PrivilegeEnum.READ
    privilegeByEmail(writeGranteeUser.getEmail) shouldEqual PrivilegeEnum.WRITE
  }

  // ===========================================================================
  // revokeAccess
  // ===========================================================================

  "revokeAccess" should "remove the grantee from the access list and drop their access" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    val response = revoke(privateId, readGranteeUser.getEmail, ownerSession)
    response.getStatus shouldEqual 200

    accessList(privateId) shouldBe empty
    userPrivilege(getDSLContext, privateId, readGranteeUser.getUid) shouldEqual PrivilegeEnum.NONE
    userCanRead(getDSLContext, privateId, readGranteeUser.getUid) shouldBe false
  }

  it should "allow a WRITE grantee to revoke another user's access" in {
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    val response = revoke(privateId, readGranteeUser.getEmail, writeGranteeSession)
    response.getStatus shouldEqual 200

    userCanRead(getDSLContext, privateId, readGranteeUser.getUid) shouldBe false
  }

  it should "succeed as a no-op when the target user has no explicit grant" in {
    val response = revoke(privateId, strangerUser.getEmail, ownerSession)
    response.getStatus shouldEqual 200
    accessList(privateId) shouldBe empty
  }

  it should "be forbidden for a user without write access" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    assertThrows[ForbiddenException] {
      revoke(privateId, readGranteeUser.getEmail, strangerSession)
    }
  }

  // ===========================================================================
  // getOwnerEmailOf<Resource>
  // ===========================================================================

  s"getOwnerEmailOf$Label" should "return the owner's email" in {
    ownerEmail(privateId, ownerSession) shouldEqual ownerUser.getEmail
  }

  it should "be readable by a READ grantee" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    ownerEmail(privateId, readGranteeSession) shouldEqual ownerUser.getEmail
  }

  it should s"be forbidden for a user with no access to a private $label" in {
    assertThrows[ForbiddenException] {
      ownerEmail(privateId, strangerSession)
    }
  }

  it should s"be readable by anyone for a public $label" in {
    ownerEmail(publicId, strangerSession) shouldEqual ownerUser.getEmail
  }

  it should "return null, not an empty string, for an owner without an email" in {
    ownerEmail(emaillessOwnedId, new SessionUser(emaillessOwner)) shouldBe null
  }

  it should s"be forbidden for a nonexistent $label" in {
    assertThrows[ForbiddenException] {
      ownerEmail(nonExistentId, ownerSession)
    }
  }

  // ===========================================================================
  // getAccessList -- read guard
  // ===========================================================================

  "getAccessList" should s"be forbidden for a user with no access to a private $label" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    assertThrows[ForbiddenException] {
      accessList(privateId, strangerSession)
    }
  }

  it should "be readable by a READ grantee" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    accessList(privateId, readGranteeSession).map(_.email) should contain(
      readGranteeUser.getEmail
    )
  }

  // ===========================================================================
  // What the access rule says of one of the kind
  // ===========================================================================

  s"A $label" should "be public or private as its resource row says" in {
    isPublicOf(publicId) shouldBe Some(java.lang.Boolean.TRUE)
    isPublicOf(privateId) shouldBe Some(java.lang.Boolean.FALSE)
  }

  it should "be owned by its owner only" in {
    levelOf(privateId, ownerUser.getUid) shouldBe AccessLevel.Own
    levelOf(privateId, strangerUser.getUid) shouldBe AccessLevel.None
  }

  s"What a user may do with a $label" should "be nothing for a user it is not shared with" in {
    levelOf(privateId, strangerUser.getUid) shouldBe AccessLevel.None
    userPrivilege(getDSLContext, privateId, strangerUser.getUid) shouldEqual PrivilegeEnum.NONE
  }

  it should "be what a grantee was granted" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    levelOf(privateId, readGranteeUser.getUid) shouldBe AccessLevel.Read
    levelOf(privateId, writeGranteeUser.getUid) shouldBe AccessLevel.Write
    userPrivilege(getDSLContext, privateId, readGranteeUser.getUid) shouldEqual PrivilegeEnum.READ
    userPrivilege(getDSLContext, privateId, writeGranteeUser.getUid) shouldEqual PrivilegeEnum.WRITE
  }

  "the owner" should s"have both read and write access to the $label" in {
    userCanRead(getDSLContext, privateId, ownerUser.getUid) shouldBe true
    userCanWrite(getDSLContext, privateId, ownerUser.getUid) shouldBe true
    // Owning it is the access: the owner is on no access list.
    explicitPrivilege(privateId, ownerUser.getUid) shouldBe null
  }

  "a READ grantee" should "have read but not write access" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    userCanRead(getDSLContext, privateId, readGranteeUser.getUid) shouldBe true
    userCanWrite(getDSLContext, privateId, readGranteeUser.getUid) shouldBe false
  }

  "a WRITE grantee" should "have both read and write access" in {
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    userCanRead(getDSLContext, privateId, writeGranteeUser.getUid) shouldBe true
    userCanWrite(getDSLContext, privateId, writeGranteeUser.getUid) shouldBe true
  }

  "a user with no grant" should s"have no access to a private $label" in {
    userCanRead(getDSLContext, privateId, strangerUser.getUid) shouldBe false
    userCanWrite(getDSLContext, privateId, strangerUser.getUid) shouldBe false
  }

  it should s"have read but not write access to a public $label" in {
    userCanRead(getDSLContext, publicId, strangerUser.getUid) shouldBe true
    userCanWrite(getDSLContext, publicId, strangerUser.getUid) shouldBe false
  }

  it should s"read a public $label without a row in its access list" in {
    // reading comes from it being public, not from a row of the access list
    levelOf(publicId, strangerUser.getUid) shouldBe AccessLevel.Read
    explicitPrivilege(publicId, strangerUser.getUid) shouldBe null
  }

  s"an explicit WRITE grant on a public $label" should "give a non-owner write access" in {
    grantDirectly(publicId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    userCanWrite(getDSLContext, publicId, writeGranteeUser.getUid) shouldBe true
  }

  s"an id that names no $label" should "be private, unowned, and ungranted" in {
    isPublicOf(nonExistentId) shouldBe None
    levelOf(nonExistentId, ownerUser.getUid) shouldBe AccessLevel.None
    userPrivilege(getDSLContext, nonExistentId, ownerUser.getUid) shouldEqual PrivilegeEnum.NONE
    userCanRead(getDSLContext, nonExistentId, ownerUser.getUid) shouldBe false
    userCanWrite(getDSLContext, nonExistentId, ownerUser.getUid) shouldBe false
  }

  it should "be so for the id of a resource of another kind, whoever owns it" in {
    val workflow = ResourceFixtures.workflow(getDSLContext, ownerUser.getUid, s"not a $label")
    isPublicOf(workflow) shouldBe None
    levelOf(workflow, ownerUser.getUid) shouldBe AccessLevel.None
    assertThrows[ForbiddenException](ownerEmail(workflow, ownerSession))
    assertThrows[ForbiddenException](accessList(workflow, ownerSession))
    assertThrows[ForbiddenException] {
      grant(workflow, readGranteeUser.getEmail, "READ", ownerSession)
    }
    assertThrows[ForbiddenException](revoke(workflow, readGranteeUser.getEmail, ownerSession))
    explicitPrivilege(workflow, readGranteeUser.getUid) shouldBe null
  }

  "The owner's email" should s"be the email of the $label's owner" in {
    kind.ownerEmailOf(getDSLContext, privateId) shouldEqual ownerUser.getEmail
  }

  it should s"be null for an id that names no $label" in {
    kind.ownerEmailOf(getDSLContext, nonExistentId) shouldBe null
  }

  it should "be null for an owner without an email" in {
    kind.ownerEmailOf(getDSLContext, emaillessOwnedId) shouldBe null
  }

  // ===========================================================================
  // The owner, who is on no access list
  // ===========================================================================

  "grantAccess" should "refuse to change what the owner may do, and write no row for them" in {
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    val ex = intercept[ForbiddenException] {
      grant(privateId, ownerUser.getEmail, "READ", writeGranteeSession)
    }
    ex.getResponse.getStatus shouldEqual 403
    explicitPrivilege(privateId, ownerUser.getUid) shouldBe null
    levelOf(privateId, ownerUser.getUid) shouldBe AccessLevel.Own
  }

  it should "refuse a privilege that is neither READ nor WRITE, and leave the access list as it was" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    Seq("NONE", "OWN", "read").foreach { privilege =>
      val ex = intercept[BadRequestException] {
        grant(privateId, readGranteeUser.getEmail, privilege, ownerSession)
      }
      ex.getResponse.getStatus shouldEqual 400
    }
    explicitPrivilege(privateId, readGranteeUser.getUid) shouldEqual PrivilegeEnum.READ
  }

  "getAccessList" should "never list the owner, who has no row in it" in {
    grantDirectly(privateId, readGranteeUser.getUid, PrivilegeEnum.READ)

    val entries = accessList(privateId)
    entries should have size 1
    entries.head.email shouldEqual readGranteeUser.getEmail
    explicitPrivilege(privateId, ownerUser.getUid) shouldBe null
  }

  "revokeAccess" should "refuse to take anything from the owner" in {
    grantDirectly(privateId, writeGranteeUser.getUid, PrivilegeEnum.WRITE)

    val ex = intercept[ForbiddenException] {
      revoke(privateId, ownerUser.getEmail, writeGranteeSession)
    }
    ex.getResponse.getStatus shouldEqual 403
    levelOf(privateId, ownerUser.getUid) shouldBe AccessLevel.Own
  }

  it should "answer 400 for an email that is nobody's" in {
    val ex = intercept[BadRequestException] {
      revoke(privateId, "nobody@test.com", ownerSession)
    }
    ex.getResponse.getStatus shouldEqual 400
  }
}
