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

import jakarta.ws.rs.{
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
  WebApplicationException
}
import jakarta.ws.rs.core.Response
import org.apache.texera.common.config.{EnvironmentalVariable, StorageConfig}
import org.apache.texera.auth.SessionUser
import org.apache.texera.common.config.KubernetesConfig.maxNumOfRunningComputingUnitsPerUser
import org.apache.texera.dao.{DatabaseFlatSpec, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, WORKFLOW_COMPUTING_UNIT}
import org.apache.texera.dao.jooq.generated.enums.{
  PrivilegeEnum,
  UserRoleEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.{UserDao, WorkflowComputingUnitDao}
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.filespace.{FileSpace, Folders, UnitFolders}
import org.apache.texera.resource.{ComputingUnitEntry, ComputingUnits, Resources}
import org.apache.texera.service.resource.ComputingUnitManagingResource.{
  WorkerNodeParams,
  WorkflowComputingUnitCreationParams,
  WorkflowComputingUnitMetrics,
  WorkflowComputingUnitResourceLimit,
  checkNodeLimits,
  workerNodesOf
}

import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import scala.collection.mutable.ListBuffer

// Drives the per-user computing-unit endpoints against the embedded database using
// local units (so no Kubernetes calls are made).
class ComputingUnitManagingResourceSpec extends DatabaseFlatSpec() {

  import ComputingUnitManagingResourceSpec.testUser

  private val uid = 800
  private lazy val user: SessionUser =
    new SessionUser(testUser("owner", "owner@example.com", uid = uid, avatar = "owner-avatar"))

  // Fixtures for the terminate tests. The units acted on are owned by "victim" (uid 901), not by
  // `user` (uid 800), so they never show up in listComputingUnits(user)'s exact-set assertion.
  private def makeUser(id: Int, name: String, role: UserRoleEnum): User =
    testUser(name, s"$name@example.com", role, id)

  private lazy val adminUser: SessionUser =
    new SessionUser(makeUser(900, "admin", UserRoleEnum.ADMIN))
  private lazy val strangerUser: SessionUser =
    new SessionUser(makeUser(902, "stranger", UserRoleEnum.REGULAR))
  private lazy val victimUser: SessionUser =
    new SessionUser(makeUser(901, "victim", UserRoleEnum.REGULAR))
  // Dedicated owner for the create tests, so the units they create never show up in
  // listComputingUnits(user)'s exact-set assertion.
  private lazy val creatorUser: SessionUser =
    new SessionUser(makeUser(903, "creator", UserRoleEnum.REGULAR))

  /** A local unit of `ownerUid` with the id `cuid`, terminated at `terminateTime` if one is given. */
  private def insertLocalUnit(
      cuid: Int,
      ownerUid: Int,
      name: String,
      terminateTime: java.sql.Timestamp = null
  ): Unit =
    ResourceFixtures.computingUnit(
      getDSLContext,
      ownerUid,
      name,
      terminateTime = terminateTime,
      cuid = cuid
    )

  private def isTerminated(cuid: Int): Boolean =
    new WorkflowComputingUnitDao(getDSLContext.configuration())
      .fetchOneByCuid(cuid)
      .getTerminateTime != null

  private def unitName(cuid: Int): String =
    ComputingUnits.find(getDSLContext, cuid).get.name

  private def runningUnitCountOwnedBy(ownerUid: Int): Int =
    getDSLContext.fetchCount(
      ComputingUnits.joined,
      RESOURCE.OWNER_UID
        .eq(Integer.valueOf(ownerUid))
        .and(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME.isNull)
    )

  /** Shares a unit directly, bypassing the grant endpoint, to set up the rename tests. */
  private def grantAccess(cuid: Int, granteeUid: Int, privilege: PrivilegeEnum): Unit =
    ResourceFixtures.share(getDSLContext, cuid, granteeUid, privilege)

  // The cpu/memory/gpu/jvm/shm quantities are ignored for local units, so the create tests only
  // vary the fields the local branch actually reads: name, unitType and uri.
  private def localCreationParams(
      name: String,
      uri: Option[String]
  ): WorkflowComputingUnitCreationParams =
    WorkflowComputingUnitCreationParams(
      name = name,
      unitType = "local",
      cpuLimit = "NaN",
      memoryLimit = "NaN",
      gpuLimit = "NaN",
      jvmMemorySize = "NaN",
      shmSize = "NaN",
      uri = uri
    )

  override protected def onBeforeAll(): Unit = {
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(user.getUser)
    userDao.insert(adminUser.getUser)
    userDao.insert(victimUser.getUser)
    userDao.insert(strangerUser.getUser)
    userDao.insert(creatorUser.getUser)
    insertLocalUnit(800, uid, "cu-a")
    insertLocalUnit(801, uid, "cu-b")
  }

  // A no-op notifier, so these tests never send real mail when SMTP is configured.
  private val resource = new ComputingUnitManagingResource((_, _) => ())

  "getComputingUnitInfo" should "return the owner's local unit with WRITE access and Running status" in {
    val info = resource.getComputingUnitInfo(800, user)

    info.computingUnit.cuid shouldBe 800
    info.status shouldBe "Running"
    info.metrics shouldBe WorkflowComputingUnitMetrics("NaN", "NaN")
    info.isOwner shouldBe true
    info.accessPrivilege shouldBe PrivilegeEnum.WRITE
    info.ownerName shouldBe "owner"
    info.ownerAvatar shouldBe "owner-avatar"
  }

  it should "report READ access for a grantee holding READ access" in {
    insertLocalUnit(cuid = 950, ownerUid = 901, name = "shared-info-cu")
    grantAccess(950, granteeUid = 902, PrivilegeEnum.READ)

    val info = resource.getComputingUnitInfo(950, strangerUser)

    info.computingUnit.cuid.intValue() shouldBe 950
    info.isOwner shouldBe false
    info.accessPrivilege shouldBe PrivilegeEnum.READ
    info.ownerName shouldBe "victim"
  }

  it should "report WRITE for the owner even when an access row says READ" in {
    insertLocalUnit(cuid = 9510, ownerUid = user.getUid, name = "owner-with-row-cu")
    grantAccess(9510, granteeUid = user.getUid, PrivilegeEnum.READ)
    try {
      resource.getComputingUnitInfo(9510, user).accessPrivilege shouldBe PrivilegeEnum.WRITE
    } finally {
      // Kept out of the owner's unit listing, which the tests below count. Its share and its own
      // row go with its resource row.
      ComputingUnits.delete(getDSLContext, 9510)
    }
  }

  it should "throw NotFoundException for a nonexistent unit" in {
    a[NotFoundException] should be thrownBy resource.getComputingUnitInfo(99999, user)
  }

  "getComputingUnitMetricsEndpoint" should "return NaN metrics for an owned local unit" in {
    resource.getComputingUnitMetricsEndpoint("800", user) shouldBe
      WorkflowComputingUnitMetrics("NaN", "NaN")
  }

  it should "reject a non-owner with BadRequestException" in {
    a[BadRequestException] should be thrownBy
      resource.getComputingUnitMetricsEndpoint("800", strangerUser)
  }

  "listComputingUnits" should "return the caller's owned, non-terminated units" in {
    val result = resource.listComputingUnits(user)

    result.map(_.computingUnit.cuid.intValue()) should contain theSameElementsAs Seq(800, 801)
    all(result.map(_.isOwner)) shouldBe true
    all(result.map(_.accessPrivilege)) shouldBe PrivilegeEnum.WRITE
    all(result.map(_.status)) shouldBe "Running"
  }

  it should "exclude terminated owned or shared units and preserve WRITE precedence when both owned and shared" in {
    val lister = new SessionUser(makeUser(904, "lister", UserRoleEnum.REGULAR))
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(lister.getUser)

    val now = new java.sql.Timestamp(System.currentTimeMillis())
    insertLocalUnit(960, lister.getUid, "active-owned")
    insertLocalUnit(961, lister.getUid, "terminated-owned", terminateTime = now)
    insertLocalUnit(962, victimUser.getUid, "active-shared")
    insertLocalUnit(963, victimUser.getUid, "terminated-shared", terminateTime = now)
    // Grant READ on both the shared unit and the caller's own unit (owned WRITE must win).
    grantAccess(960, granteeUid = lister.getUid, PrivilegeEnum.READ)
    grantAccess(962, granteeUid = lister.getUid, PrivilegeEnum.READ)
    grantAccess(963, granteeUid = lister.getUid, PrivilegeEnum.READ)

    val entries = resource
      .listComputingUnits(lister)
      .map(e => (e.computingUnit.cuid.intValue(), e.isOwner, e.accessPrivilege))
    entries should contain theSameElementsAs Seq(
      (960, true, PrivilegeEnum.WRITE),
      (962, false, PrivilegeEnum.READ)
    )
  }

  private def checkTermination(cuid: Int, caller: SessionUser)(
      status: Int,
      terminated: Boolean
  ): Unit = {
    resource.terminateComputingUnit(cuid, caller).getStatus shouldBe status
    isTerminated(cuid) shouldBe terminated
  }

  "terminateComputingUnit" should "throw NotFoundException when terminating a missing unit" in {
    a[NotFoundException] should be thrownBy resource.terminateComputingUnit(99999, strangerUser)
    a[NotFoundException] should be thrownBy resource.terminateComputingUnit(99999, adminUser)
  }

  it should "let an admin terminate a unit it does not own" in {
    insertLocalUnit(cuid = 910, ownerUid = 901, name = "victim-cu")

    checkTermination(910, adminUser)(200, terminated = true)
  }

  it should "reject a non-admin acting on a unit it does not own with 400 and not terminate it" in {
    insertLocalUnit(cuid = 911, ownerUid = 901, name = "victim-cu-2")

    checkTermination(911, strangerUser)(400, terminated = false)
  }

  it should "let an owner terminate its own unit" in {
    insertLocalUnit(cuid = 912, ownerUid = 902, name = "stranger-own-cu")

    checkTermination(912, strangerUser)(200, terminated = true)
  }

  it should "reject a WRITE grantee with 400 and not terminate the unit" in {
    // Unlike rename, terminate requires strict ownership (or the ADMIN role), so
    // even a WRITE grantee is rejected.
    insertLocalUnit(cuid = 913, ownerUid = 901, name = "grantee-cannot-terminate")
    grantAccess(913, granteeUid = 902, PrivilegeEnum.WRITE)

    checkTermination(913, strangerUser)(400, terminated = false)
  }

  it should "return 404 when an admin terminates a nonexistent unit" in {
    a[NotFoundException] should be thrownBy resource.terminateComputingUnit(99999, adminUser)
  }

  // Records each notification and whether the termination had committed (cuids 914-919).
  private class RecordingNotifier extends ((ComputingUnitEntry, User) => Unit) {
    val notified = ListBuffer.empty[(ComputingUnitEntry, User)]
    var committedWhenNotified = false
    override def apply(unit: ComputingUnitEntry, owner: User): Unit = {
      committedWhenNotified = isTerminated(unit.cuid)
      notified += ((unit, owner))
    }
    def terminate(cuid: Int, by: SessionUser): Response =
      new ComputingUnitManagingResource(this).terminateComputingUnit(cuid, by)
  }

  it should "notify the owner after the commit when an admin terminates their unit" in {
    insertLocalUnit(cuid = 914, ownerUid = 901, name = "victim-cu-notified")
    val notifier = new RecordingNotifier

    notifier.terminate(914, adminUser).getStatus shouldBe 200

    notifier.notified.map(_._1.cuid.intValue()) shouldBe Seq(914)
    notifier.notified.head._1.terminateTime should not be null
    notifier.notified.head._2.getEmail shouldBe "victim@example.com"
    notifier.committedWhenNotified shouldBe true
  }

  it should "still answer 200 when notifying the owner fails" in {
    insertLocalUnit(cuid = 918, ownerUid = 901, name = "victim-cu-notify-fails")
    val failing =
      new ComputingUnitManagingResource((_, _) => throw new RuntimeException("notifier down"))

    failing.terminateComputingUnit(918, adminUser).getStatus shouldBe 200
    isTerminated(918) shouldBe true
  }

  it should "not notify anyone when the caller owns the unit, admin or not" in {
    insertLocalUnit(cuid = 915, ownerUid = 902, name = "stranger-own-cu-2")
    insertLocalUnit(cuid = 916, ownerUid = 900, name = "admin-own-cu")
    val notifier = new RecordingNotifier

    notifier.terminate(915, strangerUser)
    notifier.terminate(916, adminUser)

    isTerminated(915) shouldBe true
    isTerminated(916) shouldBe true
    notifier.notified shouldBe empty
  }

  it should "not notify anyone when the termination is rejected or the unit is missing" in {
    insertLocalUnit(cuid = 917, ownerUid = 901, name = "victim-cu-rejected")
    val notifier = new RecordingNotifier

    notifier.terminate(917, strangerUser).getStatus shouldBe 400
    a[NotFoundException] should be thrownBy notifier.terminate(99999, adminUser)

    notifier.notified shouldBe empty
  }

  it should "not notify anyone when an admin terminates a unit its owner already terminated" in {
    // The admin page polls, so an admin can act on a row its owner removed seconds earlier.
    insertLocalUnit(cuid = 919, ownerUid = 901, name = "victim-cu-already-gone")
    resource.terminateComputingUnit(919, victimUser).getStatus shouldBe 200
    val notifier = new RecordingNotifier

    notifier.terminate(919, adminUser)

    notifier.notified shouldBe empty
  }

  // The kubernetes type is disabled in the test JVM (kubernetes.conf's enabled flag defaults to
  // false and is a load-time val), so createWorkflowComputingUnit rejects it at the supported-type
  // gate. The kubernetes-only validation behind that gate (cpu/memory/gpu limit options, shm
  // parsing and bounds, JVM-heap bound, and the running-unit quota throw) is unreachable here.

  private def checkCreationRejected(
      params: WorkflowComputingUnitCreationParams,
      message: String
  ): Unit = {
    val ex = the[ForbiddenException] thrownBy
      resource.createWorkflowComputingUnit(params, creatorUser)
    ex.getMessage should include(message)
  }

  "createWorkflowComputingUnit" should "create a local unit and report it as owned, Running and writable" in {
    val uri = "http://localhost:8085"

    val created =
      resource.createWorkflowComputingUnit(localCreationParams("local-cu", Some(uri)), creatorUser)

    val cuid = created.computingUnit.cuid
    cuid.intValue() should be > 0
    created.computingUnit.uid.intValue() shouldBe 903
    created.computingUnit.name shouldBe "local-cu"
    created.computingUnit.`type` shouldBe WorkflowComputingUnitTypeEnum.local
    created.computingUnit.uri shouldBe uri
    created.computingUnit.resource should include(s""""nodeAddresses":["$uri"]""")
    created.computingUnit.resource should include(""""cpuLimit":"NaN"""")
    created.status shouldBe "Running"
    created.metrics shouldBe WorkflowComputingUnitMetrics("NaN", "NaN")
    created.isOwner shouldBe true
    created.accessPrivilege shouldBe PrivilegeEnum.WRITE
    created.ownerName shouldBe "creator"
    // makeUser sets no avatar, so the owner-avatar lookup resolves to null
    created.ownerAvatar shouldBe null

    // The unit is persisted, not just echoed back
    unitName(cuid) shouldBe "local-cu"
  }

  it should "record a local unit as one node, its master, whose size nobody told Texera" in {
    val created = resource.createWorkflowComputingUnit(
      localCreationParams("local-nodes-cu", Some("http://localhost:8085")),
      creatorUser
    )
    val cuid = created.computingUnit.cuid

    val nodes = resource.getComputingUnitNodes(cuid, creatorUser)
    nodes.map(_.node.role) shouldBe List("MASTER")
    nodes.map(node => (node.node.cpu, node.node.memory, node.node.gpu, node.node.podName)) shouldBe
      List(("NaN", "NaN", 0, None))
    // The machine at its URI is the unit, up while the unit is.
    nodes.map(_.phase) shouldBe List("Running")

    resource.terminateComputingUnit(cuid, creatorUser).getStatus shouldBe 200
    val released = resource.getComputingUnitNodes(cuid, creatorUser)
    released.map(_.phase) shouldBe List("Gone")
    released.flatMap(_.node.released) should have size 1
  }

  // ---- the unit's folder in the file space ----

  /** Runs `body` with a file space in a folder of its own, and the routes of a service that has it. */
  private def withFileSpace[T](body: (FileSpace, ComputingUnitManagingResource) => T): T = {
    val root = Files.createTempDirectory("unit-folders-")
    try {
      val space = FileSpace.open(root)
      body(space, new ComputingUnitManagingResource((_, _) => (), Some(new UnitFolders(space))))
    } finally Folders.remove(root)
  }

  it should "make the unit's folder in the file space with the unit, and leave it when the unit ends" in
    withFileSpace { (space, withSpace) =>
      val created = withSpace.createWorkflowComputingUnit(
        localCreationParams("with-folder", Some("http://localhost:8085")),
        creatorUser
      )
      val cuid = created.computingUnit.cuid

      val folder = space.mounts.resolve(cuid.toString)
      Files.isDirectory(folder) shouldBe true
      Folders.names(folder) shouldBe empty
      // All may read and enter it, as the unit does: it runs as another user.
      PosixFilePermissions.toString(Files.getPosixFilePermissions(folder)) shouldBe "rwxr-xr-x"

      // It is the file service, which writes into the folder, that removes it.
      withSpace.terminateComputingUnit(cuid, creatorUser).getStatus shouldBe 200
      Files.isDirectory(folder) shouldBe true
    }

  it should "make a folder for the unit alone, whatever other units have" in
    withFileSpace { (space, withSpace) =>
      val first = withSpace
        .createWorkflowComputingUnit(
          localCreationParams("folder-one", Some("http://localhost:8085")),
          creatorUser
        )
        .computingUnit
        .cuid
      val second = withSpace
        .createWorkflowComputingUnit(
          localCreationParams("folder-two", Some("http://localhost:8086")),
          creatorUser
        )
        .computingUnit
        .cuid

      Folders.numbered(space.mounts) shouldBe Seq(first.intValue, second.intValue).sorted
    }

  it should "make no unit when its folder cannot be made" in
    withFileSpace { (space, withSpace) =>
      val before = Files.getPosixFilePermissions(space.mounts)
      Files.setPosixFilePermissions(space.mounts, PosixFilePermissions.fromString("r-xr-xr-x"))
      try {
        val refused = the[WebApplicationException] thrownBy withSpace.createWorkflowComputingUnit(
          localCreationParams("no-folder", Some("http://localhost:8085")),
          creatorUser
        )

        refused.getResponse.getStatus shouldBe 500
        refused.getMessage should include("folder in the file space could not be made")
        getDSLContext.fetchCount(RESOURCE, RESOURCE.NAME.eq("no-folder")) shouldBe 0
        Folders.names(space.mounts) shouldBe empty
      } finally Files.setPosixFilePermissions(space.mounts, before)
    }

  it should "make no folder where the deployment has no file space" in {
    // As every other test here makes its units: nothing is asked of a file space.
    val created = resource.createWorkflowComputingUnit(
      localCreationParams("without-file-space", Some("http://localhost:8085")),
      creatorUser
    )
    created.status shouldBe "Running"
  }

  it should "answer the nodes of a unit the caller may not use as a unit that is not there" in {
    insertLocalUnit(cuid = 9918, ownerUid = 901, name = "victim-cu-nodes")
    a[NotFoundException] should be thrownBy resource.getComputingUnitNodes(9918, strangerUser)
  }

  it should "refuse worker nodes for a local unit, which is the one machine at its URI" in {
    val worker = WorkerNodeParams("1", "1Gi", "0", "1G", Some(2))
    checkCreationRejected(
      localCreationParams("local-with-workers", Some("http://localhost:8085"))
        .copy(workers = Some(List(worker))),
      "has no worker nodes"
    )
  }

  "workerNodesOf" should "make one pod of each row's count, counted from 1, one when no count is given" in {
    val small = WorkerNodeParams("1", "1Gi", "0", "1G", Some(2))
    val big = WorkerNodeParams("4", "4Gi", "1", "2G")
    val params = localCreationParams("rows", None).copy(workers = Some(List(small, big)))

    workerNodesOf(params) shouldBe List((1, small), (2, small), (3, big))
    workerNodesOf(params.copy(workers = None)) shouldBe empty
  }

  "checkNodeLimits" should "name the worker node whose limits are not among the options" in {
    val thrown = the[ForbiddenException] thrownBy
      checkNodeLimits("Worker node 2: ", "999", "1Gi", "0", "1G")
    thrown.getMessage should startWith("Worker node 2: CPU quantity '999' is not allowed.")

    val heap = the[ForbiddenException] thrownBy checkNodeLimits("", "1", "1Gi", "0", "2G")
    heap.getMessage should include("JVM memory size (2G) cannot exceed")
  }

  it should "reject a whitespace-only name with ForbiddenException and store nothing" in {
    val before = runningUnitCountOwnedBy(903)
    checkCreationRejected(
      localCreationParams("   ", Some("http://localhost:8085")),
      "name cannot be empty"
    )
    runningUnitCountOwnedBy(903) shouldBe before
  }

  it should "reject an unknown unit type with ForbiddenException" in {
    val params = localCreationParams("unknown-type-cu", Some("http://localhost:8085"))
      .copy(unitType = "quantum")

    checkCreationRejected(params, "Unit type 'quantum' is not allowed")
  }

  it should "reject the kubernetes type while it is disabled in the configuration" in {
    val params = localCreationParams("k8s-cu", None).copy(unitType = "kubernetes")

    checkCreationRejected(params, "Unit type 'kubernetes' is not allowed")
  }

  it should "reject a local unit without a URI" in {
    checkCreationRejected(localCreationParams("no-uri-cu", None), "URI is required")
  }

  it should "reject a local unit whose URI is blank" in {
    checkCreationRejected(localCreationParams("blank-uri-cu", Some("   ")), "URI is required")
  }

  it should "not apply the kubernetes running-unit quota to local units" in {
    // Fill the creator's quota with directly inserted local units (cuids in the 930s)
    val base = runningUnitCountOwnedBy(903)
    ((base + 1) to maxNumOfRunningComputingUnitsPerUser).foreach { i =>
      insertLocalUnit(cuid = 930 + i, ownerUid = 903, name = s"quota-filler-$i")
    }
    runningUnitCountOwnedBy(903) should be >= maxNumOfRunningComputingUnitsPerUser

    val created = resource.createWorkflowComputingUnit(
      localCreationParams("over-quota-local", Some("http://localhost:8085")),
      creatorUser
    )

    created.computingUnit.name shouldBe "over-quota-local"
    unitName(created.computingUnit.cuid) shouldBe "over-quota-local"
  }

  // Fixtures for the rename tests live in the 920s and are owned by "victim" (901) or
  // "stranger" (902), so they never show up in listComputingUnits(user)'s exact-set assertion.

  private def checkRename(cuid: Int, requestedName: String, caller: SessionUser)(
      status: Int,
      storedName: String
  ): Unit = {
    resource.renameComputingUnit(cuid, requestedName, caller).getStatus shouldBe status
    unitName(cuid) shouldBe storedName
  }

  "renameComputingUnit" should "let the owner rename its unit" in {
    insertLocalUnit(cuid = 920, ownerUid = 902, name = "before-rename")

    checkRename(920, "after-rename", strangerUser)(200, "after-rename")
  }

  it should "reject a non-owner without granted access with 403 and keep the name" in {
    insertLocalUnit(cuid = 921, ownerUid = 901, name = "victim-name")

    checkRename(921, "hijacked", strangerUser)(403, "victim-name")
  }

  it should "reject a grantee holding only READ access with 403 and keep the name" in {
    insertLocalUnit(cuid = 922, ownerUid = 901, name = "read-only-name")
    grantAccess(922, granteeUid = 902, PrivilegeEnum.READ)

    checkRename(922, "hijacked", strangerUser)(403, "read-only-name")
  }

  it should "let a grantee holding WRITE access rename the unit" in {
    insertLocalUnit(cuid = 923, ownerUid = 901, name = "shared-name")
    grantAccess(923, granteeUid = 902, PrivilegeEnum.WRITE)

    checkRename(923, "renamed-by-grantee", strangerUser)(200, "renamed-by-grantee")
  }

  it should "reject a blank name with 400 and keep the name" in {
    insertLocalUnit(cuid = 924, ownerUid = 902, name = "keep-me")

    checkRename(924, "   ", strangerUser)(400, "keep-me")
  }

  it should "reject an admin who neither owns nor was granted access with 403" in {
    // Unlike terminate, rename has no ADMIN bypass: the role is never consulted.
    insertLocalUnit(cuid = 951, ownerUid = 901, name = "admin-cannot-rename")

    checkRename(951, "hijacked", adminUser)(403, "admin-cannot-rename")
  }

  it should "return 404 for a nonexistent unit" in {
    a[NotFoundException] should be thrownBy
      resource.renameComputingUnit(99999, "new-name", strangerUser)
  }

  it should "refuse a name longer than a resource's name with 400 and keep the name" in {
    insertLocalUnit(cuid = 925, ownerUid = 902, name = "short-name")
    val oversized = "x" * (Resources.MaxNameLength + 1)

    val response = resource.renameComputingUnit(925, oversized, strangerUser)

    response.getStatus shouldBe 400
    unitName(925) shouldBe "short-name"
    // What a resource's name may be: up to its length, trimmed.
    val longest = "y" * Resources.MaxNameLength
    resource.renameComputingUnit(925, s"  $longest ", strangerUser).getStatus shouldBe 200
    unitName(925) shouldBe longest
  }

  "getComputingUnitTypes" should "list exactly the local type while kubernetes is disabled" in {
    resource.getComputingUnitTypes(user).typeOptions shouldBe List("local")
  }

  "getComputingUnitLimitOptions" should "return the configured cpu, memory and gpu options" in {
    // The values are kubernetes.conf's defaults; the test JVM does not override them.
    val options = resource.getComputingUnitLimitOptions(user)

    options.cpuLimitOptions shouldBe List("1", "2", "4")
    options.memoryLimitOptions shouldBe List("1Gi", "2Gi", "4Gi")
    options.gpuLimitOptions shouldBe List("0", "1", "2")
  }

  "getComputingUnitResourceLimit" should "return NaN limits for an owned local unit" in {
    resource.getComputingUnitResourceLimit("800", user) shouldBe
      WorkflowComputingUnitResourceLimit("NaN", "NaN", "NaN")
  }

  it should "reject a non-owner with BadRequestException" in {
    a[BadRequestException] should be thrownBy
      resource.getComputingUnitResourceLimit("800", strangerUser)
  }

  it should "throw NotFoundException for a nonexistent unit" in {
    a[NotFoundException] should be thrownBy
      resource.getComputingUnitResourceLimit("99999", user)
  }

  // Mirrors the private production list, so a name added or dropped there fails the all-set
  // case.
  private val requiredEnvNames = Seq(
    EnvironmentalVariable.ENV_FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT
  )

  private val payloadSize = EnvironmentalVariable.ENV_MAX_WORKFLOW_WEBSOCKET_REQUEST_PAYLOAD_SIZE_KB

  // Spelled out rather than taken from EnvironmentalVariable, so changing the name the constant
  // holds (the one application.conf reads) fails here.
  private val stateCleanup = "WEB_SERVER_WORKFLOW_STATE_CLEANUP_IN_SECONDS"

  // Mirrors the private production list too: the payload size, how long a unit keeps a
  // workflow's state, where a unit has its folder of the file space and how long an operator
  // waits for a file to show there, how long a run waits for a build of an environment, how
  // long its calls to the Iceberg REST catalog wait, and how often it commits an execution's
  // record.
  private val optionalEnvNames = Seq(
    payloadSize,
    stateCleanup,
    EnvironmentalVariable.ENV_FILE_SPACE_UNITS_MOUNTS,
    EnvironmentalVariable.ENV_FILE_SPACE_UNITS_WAIT_SECONDS,
    EnvironmentalVariable.ENV_ENVIRONMENTS_UNIT_WAIT_MINUTES,
    EnvironmentalVariable.ENV_ICEBERG_CATALOG_REST_CONNECTION_TIMEOUT_MS,
    EnvironmentalVariable.ENV_ICEBERG_CATALOG_REST_SOCKET_TIMEOUT_MS,
    EnvironmentalVariable.ENV_ICEBERG_TABLE_COMMIT_INTERVAL_MS
  )

  // What this service is deployed with: every name its chart or its `.env` sets, answered.
  private def deployed(name: String): Option[String] = Some(s"value-$name")

  "computingUnitEnvironment" should "give a unit no login to the Texera database, nor its address" in {
    val env = ComputingUnitManagingResource.computingUnitEnvironment(deployed)

    env.keySet should contain noneOf (
      EnvironmentalVariable.ENV_JDBC_URL,
      EnvironmentalVariable.ENV_JDBC_USERNAME,
      EnvironmentalVariable.ENV_JDBC_PASSWORD
    )
    // By its name, whatever constant names it: nothing of the database's settings.
    env.keySet.filter(_.startsWith("STORAGE_JDBC")) shouldBe empty
    // Nor its address by its value, under another name.
    env.values.map(_.toString) should not contain StorageConfig.jdbcUrl
  }

  // A unit verifies no token, and runs its users' code, which reads whatever the unit is given.
  it should "give a unit no secret to verify tokens with, although this service holds one" in {
    val env = ComputingUnitManagingResource.computingUnitEnvironment(deployed)

    env.keySet should not contain EnvironmentalVariable.ENV_AUTH_JWT_SECRET
    env.keySet.filter(_.startsWith("AUTH_")) shouldBe empty
    // Nor its value, under another name.
    env.values.map(_.toString) should not contain
      deployed(EnvironmentalVariable.ENV_AUTH_JWT_SECRET).get
  }

  it should "give a unit the lake, the object store, and what a unit reads of this service's own" in {
    val env = ComputingUnitManagingResource.computingUnitEnvironment(deployed)

    val lake = env.keySet.filter(_.startsWith("STORAGE_ICEBERG_CATALOG"))
    lake should contain(EnvironmentalVariable.ENV_ICEBERG_CATALOG_TYPE)
    val objectStore = Set(
      EnvironmentalVariable.ENV_S3_ENDPOINT,
      EnvironmentalVariable.ENV_S3_REGION,
      EnvironmentalVariable.ENV_S3_AUTH_USERNAME,
      EnvironmentalVariable.ENV_S3_AUTH_PASSWORD
    )
    // Nothing else: every name is one of these.
    env.keySet shouldBe lake ++ objectStore ++ requiredEnvNames ++ optionalEnvNames
    requiredEnvNames.foreach(name => env(name) shouldBe s"value-$name")
  }

  // The services' own key reaches every bucket, the lake's tables among them; a unit's reaches
  // only the large-binaries bucket, and the lake only through the catalog.
  it should "give a unit the object store's key for units, not this service's own" in {
    val env = ComputingUnitManagingResource.computingUnitEnvironment(deployed)

    // This test JVM is given a key for units of its own (build.sbt), unlike the services' key.
    StorageConfig.s3UnitUsername should not be StorageConfig.s3Username
    env(EnvironmentalVariable.ENV_S3_AUTH_USERNAME) shouldBe "texera-unit-in-tests"
    env(EnvironmentalVariable.ENV_S3_AUTH_PASSWORD) shouldBe "unit-password-in-tests"
  }

  it should "forward no setting that nothing on a unit reads: where results are uploaded, and LakeFS" in {
    val env = ComputingUnitManagingResource.computingUnitEnvironment(deployed)

    // Results are exported by the Dashboard service, and a run reads its files in the unit's
    // folder of the file space.
    env.keySet should contain noneOf (
      EnvironmentalVariable.ENV_FILE_SERVICE_UPLOAD_ONE_FILE_TO_DATASET_ENDPOINT,
      EnvironmentalVariable.ENV_LAKEFS_ENDPOINT
    )
    env.keySet.filter(_.startsWith("STORAGE_LAKEFS")) shouldBe empty
  }

  it should "refuse to make an environment while a variable a unit needs is unset" in {
    a[ServiceUnavailableException] should be thrownBy
      ComputingUnitManagingResource.computingUnitEnvironment(_ => None)
  }

  "requiredComputingUnitEnv" should "return every variable when all are set" in {
    val env = ComputingUnitManagingResource.requiredComputingUnitEnv(name => Some(s"value-$name"))
    env.keySet shouldBe requiredEnvNames.toSet
    env.values.foreach(_ should startWith("value-"))
  }

  // USER_SYS_ENABLED and SCHEDULE_GENERATOR_ENABLE_COST_BASED_SCHEDULE_GENERATOR lost their
  // conf keys (#3831, #3542); the payload size defaults to 1024 in application.conf; where
  // results are uploaded is read by the Dashboard service, which exports them; and the secret
  // tokens are signed with is of no use to a unit, which verifies none. None of the five stops
  // a unit from starting, so none may refuse to create one.
  it should "not require a variable the unit does not need" in {
    val notNeeded = Seq(
      EnvironmentalVariable.ENV_USER_SYS_ENABLED,
      EnvironmentalVariable.ENV_SCHEDULE_GENERATOR_ENABLE_COST_BASED_SCHEDULE_GENERATOR,
      EnvironmentalVariable.ENV_FILE_SERVICE_UPLOAD_ONE_FILE_TO_DATASET_ENDPOINT,
      EnvironmentalVariable.ENV_AUTH_JWT_SECRET,
      payloadSize
    )
    val env = ComputingUnitManagingResource.requiredComputingUnitEnv(name =>
      if (notNeeded.contains(name)) None else Some("set")
    )
    notNeeded.foreach(name => env.keySet should not contain name)
  }

  it should "name the missing variable, and none that is set or that a unit is not given" in {
    val absent = EnvironmentalVariable.ENV_FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT
    val thrown = intercept[ServiceUnavailableException] {
      ComputingUnitManagingResource.requiredComputingUnitEnv(name =>
        if (name == absent) None else Some("set")
      )
    }
    thrown.getMessage should include(absent)
    (optionalEnvNames :+ EnvironmentalVariable.ENV_AUTH_JWT_SECRET)
      .foreach(name => thrown.getMessage should not include name)
  }

  // The chart renders every value as "{{ .value }}", so an unset one arrives as "".
  it should "treat a blank variable as missing" in {
    val blank = EnvironmentalVariable.ENV_FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT
    val thrown = intercept[ServiceUnavailableException] {
      ComputingUnitManagingResource.requiredComputingUnitEnv(name =>
        if (name == blank) Some("   ") else Some("set")
      )
    }
    thrown.getMessage should include(blank)
  }

  // The endpoint is trimmed by its own reader on the unit, so it needs nothing here.
  it should "hand on the value untrimmed" in {
    val env = ComputingUnitManagingResource.requiredComputingUnitEnv(_ =>
      Some(" http://file-service:9092/api/dataset/presign-download ")
    )
    env(EnvironmentalVariable.ENV_FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT) shouldBe
      " http://file-service:9092/api/dataset/presign-download "
  }

  // The variable is there in the pod's env, so calling it "missing" would read as wrong.
  it should "say unset or blank rather than missing" in {
    val thrown = intercept[ServiceUnavailableException] {
      ComputingUnitManagingResource.requiredComputingUnitEnv(_ => Some(" "))
    }
    thrown.getMessage should include("Unset or blank environment variable(s)")
  }

  it should "name every missing variable at once" in {
    val thrown = intercept[ServiceUnavailableException] {
      ComputingUnitManagingResource.requiredComputingUnitEnv(_ => None)
    }
    requiredEnvNames.foreach(name => thrown.getMessage should include(name))
  }

  "optionalComputingUnitEnv" should "forward every override that is set" in {
    ComputingUnitManagingResource.optionalComputingUnitEnv(name => Some(s"value-$name")) shouldBe
      optionalEnvNames.map(name => name -> s"value-$name").toMap
  }

  // A deployment that sets how often an execution's record is committed means its units: they
  // are what commits it.
  it should "hand a unit the interval at which it commits an execution's record" in {
    val set = Map(EnvironmentalVariable.ENV_ICEBERG_TABLE_COMMIT_INTERVAL_MS -> "5000")
    ComputingUnitManagingResource.optionalComputingUnitEnv(set.get) shouldBe set
  }

  // A deployment that has units see their folders of the file space elsewhere says so to this
  // service, which mounts them there, and so to the units, or they look for their files where
  // none is: nothing else needs setting with it.
  it should "forward the one override a deployment sets, and no other" in {
    val set = Map(EnvironmentalVariable.ENV_FILE_SPACE_UNITS_MOUNTS -> "/mnt/texera/mounts")
    ComputingUnitManagingResource.optionalComputingUnitEnv(set.get) shouldBe set
  }

  // HOCON refuses " 2048" as an int, and the unit then dies at startup naming nothing.
  it should "trim what it forwards" in {
    ComputingUnitManagingResource.optionalComputingUnitEnv(_ => Some(" 2048\n")) shouldBe
      optionalEnvNames.map(_ -> "2048").toMap
  }

  // Each has a default in the unit's configuration; forwarding "" would override the default
  // with a value HOCON cannot read as an int, or with no namespace or directory at all.
  it should "forward nothing when unset or blank" in {
    ComputingUnitManagingResource.optionalComputingUnitEnv(_ => None) shouldBe empty
    ComputingUnitManagingResource.optionalComputingUnitEnv(_ => Some("  ")) shouldBe empty
  }

  "observabilityComputingUnitEnv" should "forward collector settings and give the unit its own instance id when enabled" in {
    val enabled = Map(
      EnvironmentalVariable.ENV_OTEL_SDK_DISABLED -> "false",
      EnvironmentalVariable.ENV_OTEL_EXPORTER_OTLP_ENDPOINT -> "http://texera-otel-collector:4317",
      EnvironmentalVariable.ENV_TEXERA_OTEL_ALLOWED_HOSTS -> "texera-otel-collector",
      EnvironmentalVariable.ENV_OTEL_METRIC_EXPORT_INTERVAL -> "30000"
    )
    val env = ComputingUnitManagingResource.observabilityComputingUnitEnv(7, enabled.get)
    env(EnvironmentalVariable.ENV_OTEL_SDK_DISABLED) shouldBe "false"
    env(EnvironmentalVariable.ENV_OTEL_EXPORTER_OTLP_ENDPOINT) shouldBe
      "http://texera-otel-collector:4317"
    env(EnvironmentalVariable.ENV_OTEL_RESOURCE_ATTRIBUTES) shouldBe
      "service.instance.id=computing-unit-7"
  }

  // Each unit must be distinguishable, so a unit never inherits the manager's instance id.
  it should "replace an inherited service.instance.id with the unit's own, keeping other attributes" in {
    val lookup: String => Option[String] = Map(
      EnvironmentalVariable.ENV_OTEL_EXPORTER_OTLP_ENDPOINT -> "http://texera-otel-collector:4317",
      EnvironmentalVariable.ENV_OTEL_RESOURCE_ATTRIBUTES ->
        "deployment.environment=staging,service.instance.id=manager,service.namespace=texera"
    ).get
    val attrs = ComputingUnitManagingResource
      .observabilityComputingUnitEnv(8, lookup)(EnvironmentalVariable.ENV_OTEL_RESOURCE_ATTRIBUTES)
    attrs should include("deployment.environment=staging")
    attrs should include("service.namespace=texera")
    attrs should include("service.instance.id=computing-unit-8")
    attrs should not include "service.instance.id=manager"
  }

  // Telemetry stays opt-in: with no collector endpoint the unit is left default-off.
  it should "forward nothing when no collector endpoint is configured" in {
    ComputingUnitManagingResource.observabilityComputingUnitEnv(1, _ => None) shouldBe empty
    val blankEndpoint = Map(EnvironmentalVariable.ENV_OTEL_EXPORTER_OTLP_ENDPOINT -> "   ")
    ComputingUnitManagingResource.observabilityComputingUnitEnv(1, blankEndpoint.get) shouldBe empty
  }

}

object ComputingUnitManagingResourceSpec {

  // No credentials: they live in auth_provider now, and these specs exercise computing units
  // rather than login, so the users need none.
  private[service] def testUser(
      name: String,
      email: String,
      role: UserRoleEnum = UserRoleEnum.REGULAR,
      uid: Integer = null,
      avatar: String = null
  ): User = {
    val user = new User()
    user.setUid(uid)
    user.setName(name)
    user.setEmail(email)
    user.setRole(role)
    user.setAvatar(avatar)
    user
  }
}
