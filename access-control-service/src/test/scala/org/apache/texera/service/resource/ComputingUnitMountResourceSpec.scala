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
  InternalServerErrorException,
  ServiceUnavailableException
}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.RESOURCE_ACCESS
import org.apache.texera.dao.jooq.generated.enums.{
  PrivilegeEnum,
  ResourceKindEnum,
  UserRoleEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.service.resource.ComputingUnitMountResource.MountRequest
import org.apache.texera.service.util.{ComputingUnitNodeLocator, MounterClient}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import scala.collection.mutable

class ComputingUnitMountResourceSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val owner: User = {
    val user = new User
    user.setUid(1)
    user.setName("owner")
    user.setEmail("owner@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val reader: User = {
    val user = new User
    user.setUid(2)
    user.setName("reader")
    user.setEmail("reader@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val stranger: User = {
    val user = new User
    user.setUid(3)
    user.setName("stranger")
    user.setEmail("stranger@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  /**
    * A private dataset of `datasetOwner`, with one version, in the repository `dataset-<did>`
    * unless `repository` names another.
    */
  private def insertDataset(
      did: Int,
      name: String,
      datasetOwner: User,
      commit: String,
      createdIn: Integer = null,
      repository: String = null
  ): Unit = {
    ResourceFixtures.dataset(
      getDSLContext,
      datasetOwner.getUid,
      name = name,
      repositoryName = Option(repository).getOrElse(s"dataset-$did"),
      createdIn = createdIn,
      did = Integer.valueOf(did)
    )
    ResourceFixtures.datasetVersion(
      getDSLContext,
      Integer.valueOf(did),
      datasetOwner.getUid,
      name = "v1",
      versionHash = commit
    )
  }

  /**
    * A private model of `modelOwner`, with one version, in the repository `model-<mid>` unless
    * `repository` names another.
    */
  private def insertModel(
      mid: Int,
      name: String,
      modelOwner: User,
      commit: String,
      createdIn: Integer = null,
      repository: String = null
  ): Unit = {
    ResourceFixtures.model(
      getDSLContext,
      modelOwner.getUid,
      name = name,
      repositoryName = Option(repository).getOrElse(s"model-$mid"),
      createdIn = createdIn,
      mid = Integer.valueOf(mid)
    )
    ResourceFixtures.modelVersion(
      getDSLContext,
      Integer.valueOf(mid),
      modelOwner.getUid,
      name = "v1",
      versionHash = commit
    )
  }

  // Two conversations of the stranger's: a dataset is made in one and a model in the other. The
  // ids of the fixture are given, so theirs are too: a generated one would start at 1. A
  // dataset, a model and a conversation are numbered in one sequence, so no two share an id.
  private val strangersConversation = Integer.valueOf(10)
  private val strangersModelConversation = Integer.valueOf(11)

  // The unit, of the owner's. Its id is given like the others', and is none of theirs.
  private val unitCuid = Integer.valueOf(7)

  /** Records what the resource asked the node mounter to do, without any HTTP. */
  /** Records what the resource asked the node mounter to do, without any HTTP. */
  private class RecordingMounter extends MounterClient("/nonexistent-token") {
    val mounts: mutable.Buffer[(String, Int, String, String, String, String, String)] =
      mutable.Buffer()
    var failWith: Option[Throwable] = None

    override def mount(
        nodeIp: String,
        port: Int,
        cuid: String,
        repositoryName: String,
        commitHash: String,
        jwt: String,
        fileServiceBase: String
    ): String = {
      failWith.foreach(throw _)
      mounts += ((nodeIp, port, cuid, repositoryName, commitHash, jwt, fileServiceBase))
      s"/var/lib/texera-mounts/$cuid/$repositoryName/$commitHash"
    }

  }

  private val scheduledOnNode = new ComputingUnitNodeLocator(_ => None) {
    override def nodeIpOf(cuid: Int): Option[String] = Some("10.0.0.4")
  }

  private val notScheduled = new ComputingUnitNodeLocator(_ => None) {
    override def nodeIpOf(cuid: Int): Option[String] = None
  }

  private def resource(
      mounter: MounterClient,
      mounterEnabled: Boolean = true,
      nodeLocator: ComputingUnitNodeLocator = scheduledOnNode,
      mounterPort: Option[Int] = Some(8100),
      fileServiceUrl: Option[String] = Some("http://file-service-svc:9092")
  ) =
    new ComputingUnitMountResource(
      mounterEnabled,
      mounterPort,
      fileServiceUrl,
      nodeLocator,
      mounter
    )

  private def sessionOf(user: User) = new SessionUser(user)

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(owner)
    userDao.insert(reader)
    userDao.insert(stranger)
    ResourceFixtures.computingUnit(
      getDSLContext,
      owner.getUid,
      "test-cu",
      WorkflowComputingUnitTypeEnum.kubernetes,
      cuid = unitCuid
    )
    insertDataset(1, "owned", owner, commit = "abc123")
    // Another user's private dataset: the only fixture whose refusal comes from read access
    // rather than from the repository not existing.
    insertDataset(2, "private", stranger, commit = "def456")
    // Another user's private dataset, made in a conversation of theirs.
    ResourceFixtures.resource(
      getDSLContext,
      ResourceKindEnum.CONVERSATION,
      stranger.getUid,
      "chat",
      rid = strangersConversation
    )
    insertDataset(3, "made-in-chat", stranger, commit = "fed789", createdIn = strangersConversation)
    // Another user's private model, made in another conversation of theirs.
    ResourceFixtures.resource(
      getDSLContext,
      ResourceKindEnum.CONVERSATION,
      stranger.getUid,
      "model chat",
      rid = strangersModelConversation
    )
    insertModel(
      4,
      "trained-in-chat",
      stranger,
      commit = "0dd5ee",
      createdIn = strangersModelConversation
    )
    // A dataset and a model of the owner's whose repositories have one name.
    insertDataset(5, "twice-used-data", owner, commit = "c0ffee", repository = "twice-used")
    insertModel(6, "twice-used-model", owner, commit = "c0ffee", repository = "twice-used")
    ResourceFixtures.share(getDSLContext, unitCuid, reader.getUid, PrivilegeEnum.READ)
    // The reader may read the owned dataset, so only the unit's rule can refuse the reader's
    // mount.
    ResourceFixtures.share(getDSLContext, Integer.valueOf(1), reader.getUid, PrivilegeEnum.READ)
  }

  override protected def afterAll(): Unit = closeConnectionPool()

  "mount" should "forward the request to the mounter on the unit's own node" in {
    val mounter = new RecordingMounter
    val info = resource(mounter).mount(7, MountRequest("dataset-1", "abc123"), sessionOf(owner))

    info.repositoryName shouldBe "dataset-1"
    info.commitHash shouldBe "abc123"
    info.mountPath shouldBe "/var/lib/texera-mounts/7/dataset-1/abc123"

    val (nodeIp, port, cuid, repository, commit, jwt, fileServiceBase) = mounter.mounts.head
    nodeIp shouldBe "10.0.0.4"
    port shouldBe 8100
    cuid shouldBe "7"
    repository shouldBe "dataset-1"
    commit shouldBe "abc123"
    fileServiceBase shouldBe "http://file-service-svc:9092"
    jwt should not be empty
  }

  // Units are shared in this suite's JVM (build.sbt sets COMPUTING_UNIT_SHARING_ENABLED): a
  // read-only sharee may use the unit but not change what it sees, and a sharee at WRITE may.
  // While units are not shared, no sharee reaches the unit at all (AccessControlSharingDisabledSpec).
  it should "refuse whoever the unit is shared with at READ, and mount for a sharee at WRITE" in {
    val mounter = new RecordingMounter
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-1", "abc123"), sessionOf(reader))
    mounter.mounts shouldBe empty

    ResourceFixtures.share(getDSLContext, unitCuid, reader.getUid, PrivilegeEnum.WRITE)
    try {
      resource(mounter)
        .mount(7, MountRequest("dataset-1", "abc123"), sessionOf(reader))
        .mountPath shouldBe "/var/lib/texera-mounts/7/dataset-1/abc123"
      mounter.mounts.map(_._4) shouldBe Seq("dataset-1")
    } finally ResourceFixtures.share(getDSLContext, unitCuid, reader.getUid, PrivilegeEnum.READ)
  }

  it should "refuse a repository the user cannot read" in {
    val mounter = new RecordingMounter
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-2", "def456"), sessionOf(owner))
    // The mounter authorizes nothing, so a refusal has to happen before it is asked.
    mounter.mounts shouldBe empty
  }

  it should "mount a repository of a dataset made in a conversation that is shared with the user, and refuse it once the share is taken back" in {
    val mounter = new RecordingMounter
    def mountIt() =
      resource(mounter).mount(7, MountRequest("dataset-3", "fed789"), sessionOf(owner))

    a[ForbiddenException] should be thrownBy mountIt()
    mounter.mounts shouldBe empty

    // The conversation is shared with the user, at READ: the dataset is theirs to read with it.
    ResourceFixtures.share(getDSLContext, strangersConversation, owner.getUid, PrivilegeEnum.READ)
    mountIt().mountPath shouldBe "/var/lib/texera-mounts/7/dataset-3/fed789"
    mounter.mounts.map(_._4) shouldBe Seq("dataset-3")

    getDSLContext
      .deleteFrom(RESOURCE_ACCESS)
      .where(
        RESOURCE_ACCESS.RID.eq(strangersConversation).and(RESOURCE_ACCESS.UID.eq(owner.getUid))
      )
      .execute()
    a[ForbiddenException] should be thrownBy mountIt()
    mounter.mounts should have size 1
  }

  it should "mount a repository of a model made in a conversation that is shared with the user, and refuse it once the share is taken back" in {
    val mounter = new RecordingMounter
    def mountIt() =
      resource(mounter).mount(7, MountRequest("model-4", "0dd5ee"), sessionOf(owner))

    a[ForbiddenException] should be thrownBy mountIt()
    mounter.mounts shouldBe empty

    // The conversation is shared with the user, at READ: the model is theirs to read with it.
    ResourceFixtures.share(
      getDSLContext,
      strangersModelConversation,
      owner.getUid,
      PrivilegeEnum.READ
    )
    mountIt().mountPath shouldBe "/var/lib/texera-mounts/7/model-4/0dd5ee"
    mounter.mounts.map(_._4) shouldBe Seq("model-4")
    // A commit of a repository they may read too is not a commit of this one.
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("model-4", "abc123"), sessionOf(owner))
    // The other conversation of the stranger's is not shared by sharing this one.
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-3", "fed789"), sessionOf(owner))

    getDSLContext
      .deleteFrom(RESOURCE_ACCESS)
      .where(
        RESOURCE_ACCESS.RID
          .eq(strangersModelConversation)
          .and(RESOURCE_ACCESS.UID.eq(owner.getUid))
      )
      .execute()
    a[ForbiddenException] should be thrownBy mountIt()
    mounter.mounts should have size 1
  }

  it should "refuse a repository name that a dataset and a model both have, even to a user who may read both" in {
    val mounter = new RecordingMounter
    // The owner may read both, and each has a version at this commit: the name alone says
    // neither which to mount.
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("twice-used", "c0ffee"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "refuse a repository that does not exist" in {
    val mounter = new RecordingMounter
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-404", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "refuse a commit that belongs to another repository" in {
    val mounter = new RecordingMounter
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-1", "def456"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "refuse a user with no access to the computing unit" in {
    val mounter = new RecordingMounter
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-1", "abc123"), sessionOf(stranger))
    mounter.mounts shouldBe empty
  }

  it should "refuse a computing unit that does not exist" in {
    val mounter = new RecordingMounter
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(999, MountRequest("dataset-1", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "refuse the id of another kind as a computing unit, though the user owns what it names" in {
    val mounter = new RecordingMounter
    // 1 is the owner's dataset: the ids of every kind are one sequence.
    a[ForbiddenException] should be thrownBy
      resource(mounter).mount(1, MountRequest("dataset-1", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "report a misconfigured port rather than dialling a wrong one" in {
    val mounter = new RecordingMounter
    an[InternalServerErrorException] should be thrownBy
      resource(mounter, mounterPort = None)
        .mount(7, MountRequest("dataset-1", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "report a missing file-service address rather than mounting against nothing" in {
    val mounter = new RecordingMounter
    an[InternalServerErrorException] should be thrownBy
      resource(mounter, fileServiceUrl = None)
        .mount(7, MountRequest("dataset-1", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "answer plainly when the deployment did not enable mounting" in {
    val mounter = new RecordingMounter
    a[ServiceUnavailableException] should be thrownBy
      resource(mounter, mounterEnabled = false)
        .mount(7, MountRequest("dataset-1", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "refuse while the unit's pod is not on a node yet" in {
    val mounter = new RecordingMounter
    a[BadRequestException] should be thrownBy
      resource(mounter, nodeLocator = notScheduled)
        .mount(7, MountRequest("dataset-1", "abc123"), sessionOf(owner))
    mounter.mounts shouldBe empty
  }

  it should "report a rejected path as a bad request rather than a server error" in {
    val mounter = new RecordingMounter
    mounter.failWith = Some(new IllegalArgumentException("repositoryName must be a single segment"))
    val failure = the[BadRequestException] thrownBy
      resource(mounter).mount(7, MountRequest("../evil", "abc123"), sessionOf(owner))
    failure.getMessage should include("repositoryName")
  }

  it should "relay a refusal from the mounter as a bad request" in {
    val mounter = new RecordingMounter
    mounter.failWith = Some(new MounterClient.MounterRequestException(400, "mounter said no"))
    a[BadRequestException] should be thrownBy
      resource(mounter).mount(7, MountRequest("dataset-1", "abc123"), sessionOf(owner))
  }
}
