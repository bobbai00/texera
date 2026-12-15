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

package org.apache.texera.service.util

import jakarta.ws.rs.{
  BadRequestException,
  ClientErrorException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException
}
import org.apache.texera.dao.jooq.generated.Tables.{
  COMPUTING_UNIT_ATTACHMENT,
  WORKFLOW_COMPUTING_UNIT
}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.filespace.{Attacher, FileSpace, HardLinks, UnitFolders, VersionPlace}
import org.apache.texera.resource.{ResourceAccess, Resources}
import org.apache.texera.service.MockFileSpace
import org.apache.texera.service.util.UnitAttachments.Swept
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.attribute.{FileTime, PosixFilePermissions}
import java.nio.file.{Files, Path}
import java.sql.{Connection, Timestamp}
import java.time.{Duration, Instant}
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger
import scala.concurrent.duration.DurationInt
import scala.concurrent.{Await, ExecutionContext, Future}
import scala.jdk.CollectionConverters._

/**
  * Spec for [[UnitAttachments]] and [[AttachmentSweepJob]] (design/file-space.md): what a
  * computing unit is given of datasets and of models, who may give it, and what a sweep takes
  * away again.
  */
class UnitAttachmentsSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockFileSpace
    with BeforeAndAfterAll {

  private def user(name: String): User = {
    val made = new User
    made.setName(name)
    made.setEmail(s"$name@test.com")
    made.setRole(UserRoleEnum.REGULAR)
    made
  }

  private val owner = user("attach_owner")
  private val reader = user("attach_reader")
  private val stranger = user("attach_stranger")

  private val names = new AtomicInteger()
  private def named(what: String): String = s"$what-${names.incrementAndGet()}"

  private def ctx = getDSLContext
  private def units = new UnitFolders(fileSpace)

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(owner, reader, stranger).foreach(users.insert)
  }

  override protected def afterAll(): Unit =
    try shutdownDB()
    finally super.afterAll()

  // ---- what a test starts from ----

  private def attachments(
      sharing: Boolean = false,
      leftAfter: Duration = UnitAttachments.LeftAfter,
      waitsFor: Duration = UnitAttachments.WaitsFor,
      linking: FileSpace => Attacher = new HardLinks(_)
  ): UnitAttachments = new UnitAttachments(fileSpace, sharing, leftAfter, waitsFor, linking)

  /** A dataset of `of` with one version, which holds `files`: each a path and its text. */
  private def dataset(of: User, isPublic: Boolean, files: (String, String)*): Int = {
    val did = ResourceFixtures.dataset(ctx, of.getUid, named("dataset"), isPublic = isPublic)
    addVersion(did, of, files: _*)
    did
  }

  private def dataset(of: User, files: (String, String)*): Int =
    dataset(of, isPublic = false, files: _*)

  /** The next version of dataset `did`: what the one before holds, and `files`. */
  private def addVersion(did: Int, by: User, files: (String, String)*): Unit = {
    files.foreach {
      case (path, text) => stageFile(datasetFolders, did, path, text.getBytes(UTF_8))
    }
    publishDatasetVersion(ctx, did, by.getUid)
  }

  /** A model of `of` with one version, which holds `files`. */
  private def model(of: User, files: (String, String)*): Int = {
    val mid = ResourceFixtures.model(ctx, of.getUid, named("model"))
    files.foreach { case (path, text) => stageFile(modelFolders, mid, path, text.getBytes(UTF_8)) }
    publishModelVersion(ctx, mid, of.getUid)
    mid
  }

  /** A unit of `of` that runs, with its folder in the file space, as its maker makes it. */
  private def unit(of: User): Int = {
    val cuid = ResourceFixtures.computingUnit(ctx, of.getUid, named("unit"))
    units.make(cuid)
    cuid
  }

  private def end(cuid: Int): Unit =
    ctx
      .update(WORKFLOW_COMPUTING_UNIT)
      .set(WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME, new Timestamp(System.currentTimeMillis()))
      .where(WORKFLOW_COMPUTING_UNIT.CUID.eq(Integer.valueOf(cuid)))
      .execute()

  // ---- what a test looks at ----

  /** Where unit `cuid` reads the file at `place`. */
  private def inUnit(cuid: Int, place: String): Path = units.folderOf(cuid).resolve(place)

  /** The file at `place` in the file space. */
  private def kept(place: String): Path = fileSpace.root.resolve(place)

  /** The rows of unit `cuid`: the resource, the version and who asked, in order. */
  private def rows(cuid: Int): Seq[(Int, Int, Int)] =
    ctx
      .select(
        COMPUTING_UNIT_ATTACHMENT.RID,
        COMPUTING_UNIT_ATTACHMENT.VNO,
        COMPUTING_UNIT_ATTACHMENT.UID
      )
      .from(COMPUTING_UNIT_ATTACHMENT)
      .where(COMPUTING_UNIT_ATTACHMENT.CUID.eq(Integer.valueOf(cuid)))
      .orderBy(
        COMPUTING_UNIT_ATTACHMENT.RID,
        COMPUTING_UNIT_ATTACHMENT.VNO,
        COMPUTING_UNIT_ATTACHMENT.UID
      )
      .fetch()
      .asScala
      .map(row => (row.value1().intValue, row.value2().intValue, row.value3().intValue))
      .toSeq

  /** The versions unit `cuid` was given whole, by resource, version and who asked, in order. */
  private def wholes(cuid: Int): Seq[(Int, Int, Int)] =
    ctx
      .select(
        COMPUTING_UNIT_ATTACHMENT.RID,
        COMPUTING_UNIT_ATTACHMENT.VNO,
        COMPUTING_UNIT_ATTACHMENT.UID
      )
      .from(COMPUTING_UNIT_ATTACHMENT)
      .where(COMPUTING_UNIT_ATTACHMENT.CUID.eq(Integer.valueOf(cuid)))
      .and(COMPUTING_UNIT_ATTACHMENT.WHOLE.isTrue)
      .orderBy(
        COMPUTING_UNIT_ATTACHMENT.RID,
        COMPUTING_UNIT_ATTACHMENT.VNO,
        COMPUTING_UNIT_ATTACHMENT.UID
      )
      .fetch()
      .asScala
      .map(row => (row.value1().intValue, row.value2().intValue, row.value3().intValue))
      .toSeq

  /** Everything under unit `cuid`'s folder, by its path in it: none for a unit with no folder. */
  private def has(cuid: Int): Seq[String] = {
    val folder = units.folderOf(cuid)
    if (!Files.isDirectory(folder)) Seq.empty
    else {
      val walk = Files.walk(folder)
      try walk
        .iterator()
        .asScala
        .filter(Files.isRegularFile(_))
        .map(folder.relativize(_).toString)
        .toSeq
        .sorted
      finally walk.close()
    }
  }

  private def status(refused: ClientErrorException): Int = refused.getResponse.getStatus

  /**
    * Holds unit `cuid` on a connection of its own, which is none of the service's: with others
    * as an attach that records does (`pg_advisory_lock_shared`), or alone as a sweep of the
    * unit does (`pg_advisory_lock`). Closing the connection lets go.
    */
  private def holding(how: String, cuid: Int): Connection = {
    val connection = newRawConnection()
    val lock = connection.prepareStatement(s"SELECT $how(?, ?)")
    lock.setInt(1, UnitAttachments.LockClass)
    lock.setInt(2, cuid)
    lock.execute()
    lock.close()
    connection
  }

  /** Returns once something waits to hold unit `cuid`. */
  private def awaitWaiter(cuid: Int): Unit = {
    def waiters: Int =
      ctx
        .fetchOne(
          "select count(*) from pg_locks where locktype = 'advisory' and not granted " +
            "and classid = ? and objid = ?",
          Int.box(UnitAttachments.LockClass),
          Int.box(cuid)
        )
        .get(0, classOf[java.lang.Long])
        .intValue
    val until = System.nanoTime() + 30.seconds.toNanos
    while (waiters == 0) {
      if (System.nanoTime() > until) fail(s"nothing came to wait for computing unit $cuid")
      Thread.sleep(20)
    }
  }

  // ---- attaching ----

  "An attach" should "give a unit the files it names, as links to the version's own" in {
    val did = dataset(owner, "a.csv" -> "a", "raw/b.csv" -> "b", "raw/c.csv" -> "c")
    val cuid = unit(owner)

    attachments().attach(
      cuid,
      owner.getUid,
      Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/raw/b.csv")
    )

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/raw/b.csv")
    new String(Files.readAllBytes(inUnit(cuid, s"datasets/$did/1/raw/b.csv")), UTF_8) shouldBe "b"
    // One file under two names: nothing is copied.
    Files.isSameFile(
      inUnit(cuid, s"datasets/$did/1/a.csv"),
      kept(s"datasets/$did/1/a.csv")
    ) shouldBe true
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
    // The unit has some of the version's files, not the version.
    wholes(cuid) shouldBe empty
  }

  it should "give a unit every file of a version it names whole, as links to the version's own" in {
    val did = dataset(owner, "a.csv" -> "a", "raw/b.csv" -> "b", "raw/deep/c.csv" -> "c")
    val mid = model(owner, "config.json" -> "{}", "weights/m.pt" -> "w")
    val cuid = unit(owner)

    attachments().attach(cuid, owner.getUid, Seq.empty, Seq(s"models/$mid/1", s"datasets/$did/1"))

    has(cuid) shouldBe Seq(
      s"datasets/$did/1/a.csv",
      s"datasets/$did/1/raw/b.csv",
      s"datasets/$did/1/raw/deep/c.csv",
      s"models/$mid/1/config.json",
      s"models/$mid/1/weights/m.pt"
    )
    new String(Files.readAllBytes(inUnit(cuid, s"models/$mid/1/weights/m.pt")), UTF_8) shouldBe "w"
    Files.isSameFile(
      inUnit(cuid, s"datasets/$did/1/raw/deep/c.csv"),
      kept(s"datasets/$did/1/raw/deep/c.csv")
    ) shouldBe true
    rows(cuid) should contain theSameElementsAs
      Seq((did, 1, owner.getUid.intValue), (mid, 1, owner.getUid.intValue))
    wholes(cuid) shouldBe rows(cuid)
  }

  it should "give only the version it names whole, not the versions before or after it" in {
    val did = dataset(owner, "a.csv" -> "one")
    addVersion(did, owner, "b.csv" -> "two")
    addVersion(did, owner, "c.csv" -> "three")
    val cuid = unit(owner)

    attachments().attach(cuid, owner.getUid, Seq.empty, Seq(s"datasets/$did/2"))

    // Version 2 holds what version 1 held and its own file; version 3's file is not in it.
    has(cuid) shouldBe Seq(s"datasets/$did/2/a.csv", s"datasets/$did/2/b.csv")
    wholes(cuid) shouldBe Seq((did, 2, owner.getUid.intValue))
  }

  it should "give whole versions and files of other versions at once" in {
    val did = dataset(owner, "a.csv" -> "a", "b.csv" -> "b")
    val mid = model(owner, "m.pt" -> "w", "tokenizer/vocab.txt" -> "v")
    val cuid = unit(owner)

    attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/b.csv"), Seq(s"models/$mid/1"))

    has(cuid) shouldBe Seq(
      s"datasets/$did/1/b.csv",
      s"models/$mid/1/m.pt",
      s"models/$mid/1/tokenizer/vocab.txt"
    )
    wholes(cuid) shouldBe Seq((mid, 1, owner.getUid.intValue))
  }

  it should "give all of a version that is named whole and by some of its files too" in {
    val did = dataset(owner, "a.csv" -> "a", "b.csv" -> "b")
    val cuid = unit(owner)

    attachments().attach(
      cuid,
      owner.getUid,
      Seq(s"datasets/$did/1/a.csv"),
      Seq(s"datasets/$did/1", s"datasets/$did/1")
    )

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/b.csv")
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
    wholes(cuid) shouldBe rows(cuid)
  }

  it should "add the rest of a version a unit has files of, once it is named whole, and keep it whole after" in {
    val did = dataset(owner, "a.csv" -> "a", "b.csv" -> "b")
    val cuid = unit(owner)
    val once = attachments()
    once.attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    val first = Files.readAttributes(inUnit(cuid, s"datasets/$did/1/a.csv"), "unix:ino")
    wholes(cuid) shouldBe empty

    once.attach(cuid, owner.getUid, Seq.empty, Seq(s"datasets/$did/1"))

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/b.csv")
    // The file it had is left as it was.
    Files.readAttributes(inUnit(cuid, s"datasets/$did/1/a.csv"), "unix:ino") shouldBe first
    wholes(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))

    // Asked again for a file of it, or for all of it: the unit has the version, and still does.
    once.attach(cuid, owner.getUid, Seq(s"datasets/$did/1/b.csv"))
    once.attach(cuid, owner.getUid, Seq.empty, Seq(s"datasets/$did/1"))
    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/b.csv")
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
    wholes(cuid) shouldBe rows(cuid)
  }

  it should "say who named a version whole, apart from who named files of it" in {
    val did = dataset(owner, "a.csv" -> "a", "b.csv" -> "b")
    ResourceFixtures.share(ctx, did, reader.getUid, PrivilegeEnum.READ)
    val cuid = unit(owner)
    ResourceFixtures.share(ctx, cuid, reader.getUid, PrivilegeEnum.WRITE)

    attachments(sharing = true).attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    attachments(sharing = true).attach(cuid, reader.getUid, Seq.empty, Seq(s"datasets/$did/1"))

    rows(cuid) should contain theSameElementsAs Seq(
      (did, 1, owner.getUid.intValue),
      (did, 1, reader.getUid.intValue)
    )
    wholes(cuid) shouldBe Seq((did, 1, reader.getUid.intValue))
  }

  it should "give a unit the folder of a whole version that holds no file" in {
    val mid = model(owner)
    val cuid = unit(owner)

    attachments().attach(cuid, owner.getUid, Seq.empty, Seq(s"models/$mid/1"))

    // Code that lists the version finds a folder with nothing in it, not a missing one.
    Files.isDirectory(inUnit(cuid, s"models/$mid/1")) shouldBe true
    has(cuid) shouldBe empty
    wholes(cuid) shouldBe Seq((mid, 1, owner.getUid.intValue))
  }

  it should "refuse what is not the place of a version, and give nothing then" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)

    for (
      wrong <- Seq(
        null,
        "",
        s"datasets/$did",
        s"datasets/$did/1/",
        s"datasets/$did/1/a.csv",
        s"datasets/$did/../$did/1",
        s"/datasets/$did/1",
        s"environments/$did/1",
        s"mounts/$cuid",
        s"datasets/$did/v1",
        s"datasets/$did/01",
        "/etc"
      )
    )
      withClue(s"'$wrong'") {
        val refused = intercept[BadRequestException] {
          attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"), Seq(wrong))
        }
        refused.getMessage should include("is not the place of a version")
      }

    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "refuse a whole version the user may not read, as it refuses one that is not there" in {
    val hidden = dataset(stranger, "a.csv" -> "a")
    val mine = dataset(owner, "a.csv" -> "a")
    val mid = model(owner, "m.pt" -> "w")
    val cuid = unit(owner)

    def refusedFor(version: String): String =
      intercept[ForbiddenException] {
        attachments().attach(cuid, owner.getUid, Seq(s"datasets/$mine/1/a.csv"), Seq(version))
      }.getMessage

    // In the words a file of it is refused in.
    refusedFor(s"datasets/$hidden/1") shouldBe
      s"Version 1 of dataset $hidden is not there, or you may not read it."
    refusedFor(s"datasets/$mine/2") shouldBe
      s"Version 2 of dataset $mine is not there, or you may not read it."
    refusedFor("models/987654/1") shouldBe
      "Version 1 of model 987654 is not there, or you may not read it."
    // A model is no dataset.
    refusedFor(s"datasets/$mid/1") shouldBe
      s"Version 1 of dataset $mid is not there, or you may not read it."

    // Nothing is given of a request that is refused, the files the user may read included.
    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "refuse a whole version to a user who may not run on the unit, and to a unit that has ended" in {
    val did = dataset(owner, isPublic = true, "a.csv" -> "a")
    val cuid = unit(owner)
    val version = Seq(s"datasets/$did/1")

    val refused = intercept[ForbiddenException] {
      attachments().attach(cuid, stranger.getUid, Seq.empty, version)
    }
    refused.getMessage shouldBe s"You may not run workflows on computing unit $cuid."
    end(cuid)
    val over = intercept[ClientErrorException] {
      attachments().attach(cuid, owner.getUid, Seq.empty, version)
    }
    status(over) shouldBe 409

    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "give files of several versions, of datasets and of models, at once" in {
    val did = dataset(owner, "a.csv" -> "one")
    addVersion(did, owner, "b.csv" -> "two")
    val mid = model(owner, "weights/m.pt" -> "w")
    val cuid = unit(owner)

    attachments().attach(
      cuid,
      owner.getUid,
      Seq(s"datasets/$did/2/b.csv", s"models/$mid/1/weights/m.pt", s"datasets/$did/1/a.csv")
    )

    has(cuid) shouldBe Seq(
      s"datasets/$did/1/a.csv",
      s"datasets/$did/2/b.csv",
      s"models/$mid/1/weights/m.pt"
    )
    rows(cuid) should contain theSameElementsAs Seq(
      (did, 1, owner.getUid.intValue),
      (did, 2, owner.getUid.intValue),
      (mid, 1, owner.getUid.intValue)
    )
  }

  it should "leave what the unit has when asked again, and add what it lacks" in {
    val did = dataset(owner, "a.csv" -> "a", "b.csv" -> "b")
    val cuid = unit(owner)
    val once = attachments()
    once.attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    val first = Files.readAttributes(inUnit(cuid, s"datasets/$did/1/a.csv"), "unix:ino")

    once.attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/a.csv"))
    once.attach(cuid, owner.getUid, Seq(s"datasets/$did/1/b.csv"))

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/b.csv")
    Files.readAttributes(inUnit(cuid, s"datasets/$did/1/a.csv"), "unix:ino") shouldBe first
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
  }

  it should "record each user who asks for a version" in {
    val did = dataset(owner, "a.csv" -> "a")
    ResourceFixtures.share(ctx, did, reader.getUid, PrivilegeEnum.READ)
    val cuid = unit(owner)
    ResourceFixtures.share(ctx, cuid, reader.getUid, PrivilegeEnum.WRITE)

    attachments(sharing = true).attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    attachments(sharing = true).attach(cuid, reader.getUid, Seq(s"datasets/$did/1/a.csv"))

    rows(cuid) should contain theSameElementsAs Seq(
      (did, 1, owner.getUid.intValue),
      (did, 1, reader.getUid.intValue)
    )
  }

  it should "give nothing for an empty list, to one who may run on the unit" in {
    val cuid = unit(owner)

    attachments().attach(cuid, owner.getUid, Seq.empty)

    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
    intercept[ForbiddenException](attachments().attach(cuid, stranger.getUid, Seq.empty))
  }

  it should "refuse what is not the place of a file, and give nothing then" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)

    for (
      wrong <- Seq(
        null,
        "",
        s"datasets/$did/1",
        s"datasets/$did/1/",
        s"datasets/$did/1/../1/a.csv",
        s"/datasets/$did/1/a.csv",
        s"environments/$did/1/a.csv",
        s"datasets/$did/v1/a.csv",
        "/etc/passwd"
      )
    )
      withClue(s"'$wrong'") {
        val refused = intercept[BadRequestException] {
          attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv", wrong))
        }
        refused.getMessage should include("is not the place of a file")
      }

    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "refuse a user who may not run on the unit" in {
    val did = dataset(owner, isPublic = true, "a.csv" -> "a")
    val cuid = unit(owner)
    val place = Seq(s"datasets/$did/1/a.csv")

    val refused = intercept[ForbiddenException](attachments().attach(cuid, stranger.getUid, place))
    refused.getMessage shouldBe s"You may not run workflows on computing unit $cuid."
    // A unit that is not there is answered as one that is not the user's.
    intercept[ForbiddenException](attachments().attach(987654, owner.getUid, place))
    intercept[ForbiddenException](attachments().attach(0, owner.getUid, place))
    intercept[ForbiddenException](attachments().attach(-3, owner.getUid, place))
    // A dataset is no unit.
    intercept[ForbiddenException](attachments().attach(did, owner.getUid, place))

    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "follow the unit's own rule: shared only where units are shared, and to write" in {
    val did = dataset(owner, isPublic = true, "a.csv" -> "a")
    val cuid = unit(owner)
    val place = Seq(s"datasets/$did/1/a.csv")

    ResourceFixtures.share(ctx, cuid, reader.getUid, PrivilegeEnum.READ)
    intercept[ForbiddenException](attachments(sharing = true).attach(cuid, reader.getUid, place))

    ResourceFixtures.share(ctx, cuid, reader.getUid, PrivilegeEnum.WRITE)
    intercept[ForbiddenException](attachments(sharing = false).attach(cuid, reader.getUid, place))
    rows(cuid) shouldBe empty

    attachments(sharing = true).attach(cuid, reader.getUid, place)
    rows(cuid) shouldBe Seq((did, 1, reader.getUid.intValue))
  }

  it should "refuse a version the user may not read, as it refuses one that is not there" in {
    val hidden = dataset(stranger, "a.csv" -> "a")
    val mine = dataset(owner, "a.csv" -> "a")
    val mid = model(owner, "m.pt" -> "w")
    val cuid = unit(owner)

    def refusedFor(place: String): String =
      intercept[ForbiddenException] {
        attachments().attach(cuid, owner.getUid, Seq(s"datasets/$mine/1/a.csv", place))
      }.getMessage

    refusedFor(s"datasets/$hidden/1/a.csv") shouldBe
      s"Version 1 of dataset $hidden is not there, or you may not read it."
    refusedFor(s"datasets/$mine/2/a.csv") shouldBe
      s"Version 2 of dataset $mine is not there, or you may not read it."
    refusedFor("datasets/987654/1/a.csv") shouldBe
      "Version 1 of dataset 987654 is not there, or you may not read it."
    // A model is no dataset, and a dataset no model.
    refusedFor(s"datasets/$mid/1/m.pt") shouldBe
      s"Version 1 of dataset $mid is not there, or you may not read it."
    refusedFor(s"models/$mine/1/a.csv") shouldBe
      s"Version 1 of model $mine is not there, or you may not read it."

    // Nothing is given of a request that is refused, the versions the user may read included.
    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "give what the user reads through a share, and what all may read" in {
    val shared = dataset(stranger, "a.csv" -> "shared")
    ResourceFixtures.share(ctx, shared, owner.getUid, PrivilegeEnum.READ)
    val open = dataset(stranger, isPublic = true, "a.csv" -> "open")
    val cuid = unit(owner)

    attachments().attach(
      cuid,
      owner.getUid,
      Seq(s"datasets/$shared/1/a.csv", s"datasets/$open/1/a.csv")
    )

    has(cuid) shouldBe Seq(s"datasets/$open/1/a.csv", s"datasets/$shared/1/a.csv").sorted
  }

  it should "refuse a unit that has ended, and one that has no folder" in {
    val did = dataset(owner, "a.csv" -> "a")
    val place = Seq(s"datasets/$did/1/a.csv")
    val ended = unit(owner)
    end(ended)
    val bare = ResourceFixtures.computingUnit(ctx, owner.getUid, named("unit"))

    val over = intercept[ClientErrorException](attachments().attach(ended, owner.getUid, place))
    status(over) shouldBe 409
    over.getMessage shouldBe s"Computing unit $ended has ended."
    val none = intercept[ClientErrorException](attachments().attach(bare, owner.getUid, place))
    status(none) shouldBe 409
    none.getMessage should include(s"Computing unit $bare has no folder in the file space")

    has(ended) shouldBe empty
    rows(ended) shouldBe empty
    rows(bare) shouldBe empty
    // No folder is made for a unit here: whoever makes the unit makes it.
    Files.exists(units.folderOf(bare)) shouldBe false
  }

  it should "refuse a file its version does not have, and give nothing of that version" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)

    val missing = intercept[NotFoundException] {
      attachments().attach(
        cuid,
        owner.getUid,
        Seq(s"datasets/$did/1/a.csv", s"datasets/$did/1/nope.csv")
      )
    }

    missing.getMessage should include(s"A file to attach to computing unit $cuid is not there")
    missing.getMessage should include("nope.csv")
    has(cuid) shouldBe empty
  }

  it should "say the unit has no folder when the folder goes as it links: the unit ended" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    // The unit ends, and a sweep removes its folder, once the attach has recorded.
    val asTheUnitEnds: FileSpace => Attacher = space =>
      new Attacher {
        override def attach(unit: Int, version: VersionPlace, files: Option[Seq[String]]): Unit = {
          units.remove(unit)
          new HardLinks(space).attach(unit, version, files)
        }
        override def detach(unit: Int, version: VersionPlace): Unit = fail("nothing to detach")
        override def attached(unit: Int): Seq[VersionPlace] = Seq.empty
      }

    val none = intercept[ClientErrorException] {
      attachments(linking = asTheUnitEnds)
        .attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    }

    status(none) shouldBe 409
    none.getMessage should include(s"Computing unit $cuid has no folder in the file space")
    Files.exists(units.folderOf(cuid)) shouldBe false
  }

  it should "record what it gives a unit only once no sweep of the unit is under way" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    val sweeping = holding("pg_advisory_lock", cuid)
    try {
      val attaching = Future {
        attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
      }(ExecutionContext.global)
      Thread.sleep(500)
      attaching.isCompleted shouldBe false
      rows(cuid) shouldBe empty
      has(cuid) shouldBe empty

      sweeping.close()
      Await.result(attaching, 30.seconds)
    } finally sweeping.close()

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv")
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
  }

  it should "give up, with nothing recorded, when a sweep holds the unit for too long" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    val sweeping = holding("pg_advisory_lock", cuid)
    try {
      val gaveUp = intercept[ServiceUnavailableException] {
        attachments(waitsFor = Duration.ofMillis(300))
          .attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
      }

      gaveUp.getResponse.getStatus shouldBe 503
      gaveUp.getMessage should include(s"Computing unit $cuid is busy")
      gaveUp.getResponse.getHeaderString("Retry-After") shouldBe "1"
    } finally sweeping.close()

    rows(cuid) shouldBe empty
    has(cuid) shouldBe empty
  }

  it should "hold none of the service's connections while it waits for a sweep" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    val place = s"datasets/$did/1/a.csv"
    // More attaches than the service has connections, all to the unit a sweep holds.
    val many = MockTexeraDB.MaxPoolSize + 4
    val threads = Executors.newFixedThreadPool(many)
    val sweeping = holding("pg_advisory_lock", cuid)
    try {
      val waiting = ExecutionContext.fromExecutorService(threads)
      val attaching =
        Seq.fill(many)(Future(attachments().attach(cuid, owner.getUid, Seq(place)))(waiting))
      Thread.sleep(500)
      attaching.exists(_.isCompleted) shouldBe false

      // The rest of the service still reaches its database.
      Await.result(Future(rows(cuid))(ExecutionContext.global), 5.seconds) shouldBe empty

      sweeping.close()
      attaching.foreach(Await.result(_, 30.seconds))
    } finally {
      sweeping.close()
      threads.shutdownNow()
    }

    has(cuid) shouldBe Seq(place)
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
  }

  it should "not go ahead of a sweep that waits for the unit" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    // One attach records, a sweep waits for it to be done, and another attach comes.
    val recording = holding("pg_advisory_lock_shared", cuid)
    try {
      val sweeping = Future(attachments().sweep())(ExecutionContext.global)
      awaitWaiter(cuid)
      val attaching = Future {
        attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
      }(ExecutionContext.global)
      Thread.sleep(500)
      sweeping.isCompleted shouldBe false
      // Were it to record now, sweeps could be kept waiting for as long as attaches come.
      attaching.isCompleted shouldBe false
      rows(cuid) shouldBe empty

      recording.close()
      Await.result(sweeping, 30.seconds).errors shouldBe 0
      Await.result(attaching, 30.seconds)
    } finally recording.close()

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv")
  }

  // ---- sweeping ----

  "A sweep" should "leave what a unit was given, while who asked may read it" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))

    val swept = attachments().sweep()

    swept.errors shouldBe 0
    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv")
    rows(cuid) shouldBe Seq((did, 1, owner.getUid.intValue))
  }

  it should "take a version from a unit once who asked may no longer read it" in {
    val did = dataset(stranger, "a.csv" -> "a")
    ResourceFixtures.share(ctx, did, owner.getUid, PrivilegeEnum.READ)
    val mine = dataset(owner, "b.csv" -> "b")
    val cuid = unit(owner)
    attachments().attach(
      cuid,
      owner.getUid,
      Seq(s"datasets/$did/1/a.csv", s"datasets/$mine/1/b.csv")
    )

    ResourceAccess.revoke(ctx, did, owner.getUid)
    attachments().sweep()

    has(cuid) shouldBe Seq(s"datasets/$mine/1/b.csv")
    rows(cuid) shouldBe Seq((mine, 1, owner.getUid.intValue))
    // The version itself is as it was.
    Files.isRegularFile(kept(s"datasets/$did/1/a.csv")) shouldBe true
  }

  it should "take a version a unit was given whole, with its folder, once who asked may no longer read it" in {
    val mid = model(stranger, "m.pt" -> "w", "tokenizer/vocab.txt" -> "v")
    ResourceFixtures.share(ctx, mid, owner.getUid, PrivilegeEnum.READ)
    val mine = dataset(owner, "b.csv" -> "b")
    val cuid = unit(owner)
    attachments().attach(cuid, owner.getUid, Seq.empty, Seq(s"models/$mid/1", s"datasets/$mine/1"))
    attachments().sweep()
    has(cuid) shouldBe Seq(
      s"datasets/$mine/1/b.csv",
      s"models/$mid/1/m.pt",
      s"models/$mid/1/tokenizer/vocab.txt"
    )

    ResourceAccess.revoke(ctx, mid, owner.getUid)
    val swept = attachments().sweep()

    swept.versionsTaken should be >= 1
    has(cuid) shouldBe Seq(s"datasets/$mine/1/b.csv")
    Files.exists(inUnit(cuid, s"models/$mid")) shouldBe false
    wholes(cuid) shouldBe Seq((mine, 1, owner.getUid.intValue))
    // The version itself is as it was.
    Files.isRegularFile(kept(s"models/$mid/1/tokenizer/vocab.txt")) shouldBe true
  }

  it should "leave a version that another who asked may still read" in {
    val did = dataset(stranger, "a.csv" -> "a")
    ResourceFixtures.share(ctx, did, owner.getUid, PrivilegeEnum.READ)
    ResourceFixtures.share(ctx, did, reader.getUid, PrivilegeEnum.READ)
    val cuid = unit(owner)
    ResourceFixtures.share(ctx, cuid, reader.getUid, PrivilegeEnum.WRITE)
    attachments(sharing = true).attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    attachments(sharing = true).attach(cuid, reader.getUid, Seq(s"datasets/$did/1/a.csv"))

    ResourceAccess.revoke(ctx, did, owner.getUid)
    attachments(sharing = true).sweep()

    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv")
    rows(cuid) shouldBe Seq((did, 1, reader.getUid.intValue))
  }

  it should "take what a user asked for once they may no longer run on the unit" in {
    val did = dataset(reader, "a.csv" -> "a")
    val cuid = unit(owner)
    ResourceFixtures.share(ctx, cuid, reader.getUid, PrivilegeEnum.WRITE)
    attachments(sharing = true).attach(cuid, reader.getUid, Seq(s"datasets/$did/1/a.csv"))

    ResourceAccess.revoke(ctx, cuid, reader.getUid)
    attachments(sharing = true).sweep()

    has(cuid) shouldBe empty
    rows(cuid) shouldBe empty
  }

  it should "take the versions of a dataset that was deleted" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))

    Resources.delete(ctx, did)
    // Its rows went with it, and the unit still has the links.
    rows(cuid) shouldBe empty
    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv")
    val swept = attachments().sweep()

    swept.versionsTaken should be >= 1
    has(cuid) shouldBe empty
    Files.isDirectory(units.folderOf(cuid)) shouldBe true
  }

  it should "take what an attach that was cut off left: links that no row names" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    new HardLinks(fileSpace).attach(cuid, VersionPlace("datasets", did, 1), None)
    has(cuid) shouldBe Seq(s"datasets/$did/1/a.csv")

    attachments().sweep()

    has(cuid) shouldBe empty
  }

  it should "remove the folder of a unit that has ended, with its rows" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))

    end(cuid)
    val swept = attachments().sweep()

    swept.unitsRemoved should be >= 1
    Files.exists(units.folderOf(cuid)) shouldBe false
    rows(cuid) shouldBe empty
    Files.isRegularFile(kept(s"datasets/$did/1/a.csv")) shouldBe true
  }

  it should "delete the rows of a unit that ended without a folder" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    attachments().attach(cuid, owner.getUid, Seq(s"datasets/$did/1/a.csv"))
    units.remove(cuid)

    end(cuid)
    attachments().sweep()

    rows(cuid) shouldBe empty
  }

  it should "leave the folder of a unit that is being made, and remove one no unit has" in {
    // A unit's folder is made before its row can be read: no row, and a folder made just now.
    val making = 700001
    val never = 700002
    units.make(making)
    units.make(never)
    Files.setLastModifiedTime(
      units.folderOf(never),
      FileTime.from(Instant.now().minus(Duration.ofHours(2)))
    )

    attachments().sweep()

    Files.isDirectory(units.folderOf(making)) shouldBe true
    Files.exists(units.folderOf(never)) shouldBe false

    attachments(leftAfter = Duration.ZERO).sweep()
    Files.exists(units.folderOf(making)) shouldBe false
  }

  it should "wait for what is being recorded for a unit" in {
    val cuid = unit(owner)
    val recording = holding("pg_advisory_lock_shared", cuid)
    try {
      val sweeping = Future(attachments().sweep())(ExecutionContext.global)
      Thread.sleep(500)
      sweeping.isCompleted shouldBe false

      recording.close()
      Await.result(sweeping, 30.seconds).errors shouldBe 0
    } finally recording.close()
  }

  it should "leave as it is a unit whose folder went meanwhile, as another of the service swept it" in {
    // No row and no folder: what the other left of a folder that was no unit's.
    attachments().sweepUnit(700009) shouldBe Swept()
    // And of a unit that runs.
    val cuid = ResourceFixtures.computingUnit(ctx, owner.getUid, named("unit"))
    attachments().sweepUnit(cuid) shouldBe Swept()
    Files.exists(units.folderOf(cuid)) shouldBe false
  }

  it should "go on to the other units when one cannot be swept" in {
    val did = dataset(owner, "a.csv" -> "a")
    val broken = unit(owner)
    val fine = unit(owner)
    new HardLinks(fileSpace).attach(fine, VersionPlace("datasets", did, 1), None)
    // The version's folder cannot be taken out of the folder it is in, in the broken unit.
    new HardLinks(fileSpace).attach(broken, VersionPlace("datasets", did, 1), None)
    val holds = units.folderOf(broken).resolve("datasets").resolve(did.toString)
    val before = Files.getPosixFilePermissions(holds)
    Files.setPosixFilePermissions(holds, PosixFilePermissions.fromString("r-xr-xr-x"))
    try {
      val swept = attachments().sweep()

      swept.errors should be >= 1
      has(fine) shouldBe empty
      Files.isDirectory(holds.resolve("1")) shouldBe true
    } finally Files.setPosixFilePermissions(holds, before)
    // And it is swept the next time.
    attachments().sweep().errors shouldBe 0
    has(broken) shouldBe empty
  }

  // ---- the job ----

  "The sweep job" should "sweep each time it is run" in {
    val did = dataset(owner, "a.csv" -> "a")
    val cuid = unit(owner)
    new HardLinks(fileSpace).attach(cuid, VersionPlace("datasets", did, 1), None)

    new AttachmentSweepJob(attachments = () => attachments()).runScheduledTick()

    has(cuid) shouldBe empty
  }

  it should "outlive a round that fails, so the next is run" in {
    var rounds = 0
    val job = new AttachmentSweepJob(
      attachments = () => {
        rounds += 1
        throw new IllegalStateException("The file service has not opened its file space.")
      }
    )

    job.runScheduledTick()
    job.runScheduledTick()

    rounds shouldBe 2
  }

  it should "refuse an interval that is no time" in {
    intercept[IllegalArgumentException](new AttachmentSweepJob(intervalSeconds = 0))
    intercept[IllegalArgumentException](new AttachmentSweepJob(intervalSeconds = -5))
  }

  it should "start and stop with the service" in {
    val job = new AttachmentSweepJob(intervalSeconds = 3600, attachments = () => attachments())
    job.stop()
    job.start()
    job.stop()
  }

  "What a sweep did" should "add up" in {
    Swept(1, 2, 3, 4) + Swept(10, 20, 30, 40) shouldBe Swept(11, 22, 33, 44)
    Swept() shouldBe Swept(0, 0, 0, 0)
  }
}
