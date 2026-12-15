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

import jakarta.ws.rs.ForbiddenException
import org.apache.texera.amber.core.executor.{
  ExecutorInputs,
  InputFile,
  InputVersion,
  OperatorInputs
}
import org.apache.texera.amber.core.storage.{
  FileResolver,
  FileSpaceDatasetVersionLister,
  FileSpaceInputFileLocator,
  ListedFile,
  RepositoryVersionResolver,
  ResourceType,
  VersionedFile
}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.filespace.{UnitFolders, VersionPlace}
import org.apache.texera.service.MockFileSpace
import org.apache.texera.service.resource.ComputingUnitAttachmentResource
import org.apache.texera.service.resource.ComputingUnitAttachmentResource.AttachRequest
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.FileNotFoundException
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}
import java.time.Duration
import scala.jdk.CollectionConverters._

/**
  * A dataset's files, located, given to a computing unit and read as a run reads them, in a
  * file space in a temporary folder (design/file-space.md): the compiling service's half
  * ([[FileResolver]]: the file a name is of, for a user; [[FileSpaceInputFileLocator]]: the
  * file's place in the space; [[FileSpaceDatasetVersionLister]]: the files of a version, each
  * with its place; [[RepositoryVersionResolver]]: the version a parameter of a UDF's code
  * names, with its place), the file service's half ([[ComputingUnitAttachmentResource]]: the
  * files at the places a request names, and all of the versions it names, given to a unit) and
  * the computing unit's half ([[ExecutorInputs]]: a file's bytes, in the unit's own folder
  * alone; a version's folder there, as code is given it).
  */
class DatasetFileInUnitFolderSpec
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

  private val owner = user("unit_folder_owner")
  private val reader = user("unit_folder_reader")
  // The dataset is never shared with this one.
  private val stranger = user("unit_folder_stranger")

  private val fileRelativePath = "2026/people & places.csv"
  private val content = "id,name\n1,Ada\n2,Grace\n" * 4099
  private val notesRelativePath = "notes.txt"
  private val notes = "kept beside the people"

  private var did: Int = _
  // Four units of the owner's, one of the reader's and one of the stranger's.
  private var cuid: Int = _
  private var notGivenCuid: Int = _
  private var listedCuid: Int = _
  private var wholeCuid: Int = _
  private var readerCuid: Int = _
  private var strangerCuid: Int = _

  private lazy val unitFolders = new UnitFolders(fileSpace)
  private lazy val locator = new FileSpaceInputFileLocator(fileSpaceRoot)
  private lazy val attachments = new ComputingUnitAttachmentResource()

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(getDSLContext.configuration())
    Seq(owner, reader, stranger).foreach(users.insert)
    did = ResourceFixtures.dataset(getDSLContext, owner.getUid, "people")
    Seq(fileRelativePath -> content, notesRelativePath -> notes).foreach {
      case (file, text) => stageFile(datasetFolders, did, file, text.getBytes(UTF_8))
    }
    publishDatasetVersion(getDSLContext, did, owner.getUid)
    def unit(of: User, name: String): Int = {
      val made = ResourceFixtures.computingUnit(getDSLContext, of.getUid, name)
      unitFolders.make(made)
      made
    }
    cuid = unit(owner, "unit-given-a-file")
    notGivenCuid = unit(owner, "unit-given-nothing")
    listedCuid = unit(owner, "unit-given-a-listing")
    wholeCuid = unit(owner, "unit-given-a-version")
    readerCuid = unit(reader, "unit-of-the-reader")
    strangerCuid = unit(stranger, "unit-of-the-stranger")
  }

  override protected def afterAll(): Unit =
    try shutdownDB()
    finally super.afterAll()

  /** A version of the dataset as a File Lister names it, and a file of it as a scan does. */
  private def versionPath(version: Int = 1): String =
    s"/dataset/${owner.getEmail}/people/v$version"
  private def nameOf(file: String, version: Int = 1): String = s"${versionPath(version)}/$file"

  /** Where the compiling service finds the file a scan of `user`'s names `name`. */
  private def placeOf(name: String, user: User = owner): String =
    locator.locate(FileResolver.resolveForUser(name, user.getUid))

  /** Gives `unit` the files at `places`, as the Dashboard service asks for a run of `user`'s. */
  private def give(unit: Int, places: Seq[String], user: User = owner): Unit =
    attachments
      .attach(unit, AttachRequest(places.toList, null), new SessionUser(user))
      .getStatus shouldBe 204

  /** Gives `unit` all of the versions at `places`, as it is asked for the code of a run's UDFs. */
  private def giveWhole(unit: Int, places: Seq[String], user: User = owner): Unit =
    attachments
      .attach(unit, AttachRequest(null, places.toList), new SessionUser(user))
      .getStatus shouldBe 204

  /** The folder code on `unit` is given for the version at `place`, as the unit makes it. */
  private def folderIn(unit: Int, place: String): Path =
    VersionPlace.parse(place).get.in(folderOf(unit))

  /** The files under `folder`, each by its path in it. */
  private def filesIn(folder: Path): Seq[String] = {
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

  private def folderOf(unit: Int): Path = unitFolders.folderOf(unit)

  /** What an operator on `unit` reads of the file its plan names `name`, at `place`. */
  private def readOn(unit: Int, name: String, place: String): String = {
    val inputs = new ExecutorInputs(
      OperatorInputs(files = Seq(InputFile(name, place))),
      Some(folderOf(unit)),
      Duration.ZERO
    )
    val stream = inputs.open(name).asInputStream()
    try new String(stream.readAllBytes(), UTF_8)
    finally stream.close()
  }

  private def notGiven(name: String, place: String): String =
    s"$name is not in this computing unit's folder of the file space ($place): the unit was " +
      "not given it, or what gave it was taken back. Run the workflow again."

  "A dataset's file" should
    "be found at its place in its version's folder, by the name a scan gives it" in {
    val resolved = FileResolver.resolveForUser(nameOf(fileRelativePath), owner.getUid)

    VersionedFile
      .of(resolved) shouldBe VersionedFile(ResourceType.Dataset, did, 1, fileRelativePath)
    val place = locator.locate(resolved)
    // The names as they are, whatever a URI makes of them.
    place shouldBe s"datasets/$did/1/2026/people & places.csv"
    new String(Files.readAllBytes(fileSpaceRoot.resolve(place)), UTF_8) shouldBe content
  }

  it should "be read by an operator of a unit that was given it, in the unit's own folder" in {
    val name = nameOf(fileRelativePath)
    val place = placeOf(name)

    give(cuid, Seq(place))

    readOn(cuid, name, place) shouldBe content
    // The unit's file is the version's own, under one more name: nothing was copied.
    Files.isSameFile(folderOf(cuid).resolve(place), fileSpaceRoot.resolve(place)) shouldBe true
    // And the unit has that file alone.
    Files.exists(folderOf(cuid).resolve(s"datasets/$did/1/$notesRelativePath")) shouldBe false
  }

  it should "not be read on a unit that was not given it" in {
    val name = nameOf(fileRelativePath)
    val place = placeOf(name)

    intercept[FileNotFoundException](readOn(notGivenCuid, name, place)).getMessage shouldBe
      notGiven(name, place)
  }

  it should "be neither found for a user who may not read it nor given to their unit, until it is shared with them" in {
    val name = nameOf(fileRelativePath)
    // A place is no secret: whoever knows it is given nothing for it.
    val place = placeOf(name)

    intercept[org.apache.commons.vfs2.FileNotFoundException](placeOf(name, reader))
    intercept[ForbiddenException](
      attachments.attach(readerCuid, AttachRequest(List(place), null), new SessionUser(reader))
    ).getMessage shouldBe s"Version 1 of dataset $did is not there, or you may not read it."
    intercept[FileNotFoundException](readOn(readerCuid, name, place)).getMessage shouldBe
      notGiven(name, place)

    ResourceFixtures.share(getDSLContext, did, reader.getUid, PrivilegeEnum.READ)

    placeOf(name, reader) shouldBe place
    give(readerCuid, Seq(place), reader)
    readOn(readerCuid, name, place) shouldBe content
  }

  it should "not be found where its version does not hold it" in {
    val missing = FileResolver.resolveForUser(nameOf("2026/no such file.csv"), owner.getUid)

    intercept[org.apache.commons.vfs2.FileNotFoundException](
      locator.locate(missing)
    ).getMessage should include(missing.toString)
  }

  "A listing of a dataset version" should "hold each file of the version, with its place" in {
    val lister = FileSpaceDatasetVersionLister.forUser(owner.getUid, fileSpaceRoot)

    val listed = lister.list(versionPath(), atMost = 100)

    // In the order of the files' paths, each named under the version's path.
    listed shouldBe Seq(
      ListedFile(nameOf(fileRelativePath), s"datasets/$did/1/$fileRelativePath"),
      ListedFile(nameOf(notesRelativePath), s"datasets/$did/1/$notesRelativePath")
    )
    // Where the file is found when asked for by itself.
    listed.map(_.place) shouldBe Seq(fileRelativePath, notesRelativePath).map(file =>
      placeOf(nameOf(file))
    )
    // Asked for fewer files than the version holds, it lists the first.
    lister.list(versionPath(), atMost = 1) shouldBe listed.take(1)
  }

  it should "give each file a place that a unit given the files listed reads the file's bytes at" in {
    val listed = FileSpaceDatasetVersionLister
      .forUser(owner.getUid, fileSpaceRoot)
      .list(versionPath(), atMost = 100)

    give(listedCuid, listed.map(_.place))

    listed.map(file => readOn(listedCuid, file.logicalPath, file.place)) shouldBe
      Seq(content, notes)
  }

  "A version of the dataset that a parameter of a UDF's code names" should
    "be pinned to its place, where a unit given it whole has every file of it" in {
    val pinned = RepositoryVersionResolver.forUser(owner.getUid).resolve(versionPath())

    pinned shouldBe InputVersion(versionPath(), s"datasets/$did/1")
    giveWhole(wholeCuid, Seq(pinned.place))

    // The folder the unit's code is given holds the version's files, by their paths in it.
    val folder = folderIn(wholeCuid, pinned.place)
    folder shouldBe folderOf(wholeCuid).resolve(s"datasets/$did/1")
    filesIn(folder) shouldBe Seq(fileRelativePath, notesRelativePath).sorted
    new String(Files.readAllBytes(folder.resolve(fileRelativePath)), UTF_8) shouldBe content
    new String(Files.readAllBytes(folder.resolve(notesRelativePath)), UTF_8) shouldBe notes
    // Each is the version's own file, under one more name.
    Files.isSameFile(
      folder.resolve(fileRelativePath),
      fileSpaceRoot.resolve(s"datasets/$did/1/$fileRelativePath")
    ) shouldBe true
    // A file of it that a scan names is read there too, as a file the unit was given.
    readOn(wholeCuid, nameOf(notesRelativePath), placeOf(nameOf(notesRelativePath))) shouldBe notes
  }

  it should "be no folder of a unit that was not given it" in {
    Files.exists(folderIn(notGivenCuid, s"datasets/$did/1")) shouldBe false
  }

  it should "be neither pinned for a user who may not read it nor given to their unit" in {
    intercept[org.apache.commons.vfs2.FileNotFoundException] {
      RepositoryVersionResolver.forUser(stranger.getUid).resolve(versionPath())
    }
    // A place is no secret: whoever knows it is given nothing for it.
    intercept[ForbiddenException] {
      attachments.attach(
        strangerCuid,
        AttachRequest(null, List(s"datasets/$did/1")),
        new SessionUser(stranger)
      )
    }.getMessage shouldBe s"Version 1 of dataset $did is not there, or you may not read it."
    Files.exists(folderIn(strangerCuid, s"datasets/$did/1")) shouldBe false
    // Nor to a unit of the owner's, by one who may not run on it.
    intercept[ForbiddenException] {
      attachments.attach(
        notGivenCuid,
        AttachRequest(null, List(s"datasets/$did/1")),
        new SessionUser(stranger)
      )
    }
    Files.exists(folderIn(notGivenCuid, s"datasets/$did/1")) shouldBe false
  }

  "A later version of the dataset" should
    "be another folder, which changes nothing that a unit was given of an earlier one" in {
    val earlier = nameOf(notesRelativePath)
    val earlierPlace = placeOf(earlier)
    give(listedCuid, Seq(earlierPlace))

    stageFile(datasetFolders, did, notesRelativePath, "rewritten".getBytes(UTF_8))
    publishDatasetVersion(getDSLContext, did, owner.getUid)

    val later = nameOf(notesRelativePath, version = 2)
    val laterPlace = placeOf(later)
    earlierPlace shouldBe s"datasets/$did/1/$notesRelativePath"
    laterPlace shouldBe s"datasets/$did/2/$notesRelativePath"
    // What the unit has is the earlier version's file, as it was; the later one's it has not.
    readOn(listedCuid, earlier, earlierPlace) shouldBe notes
    intercept[FileNotFoundException](readOn(listedCuid, later, laterPlace)).getMessage shouldBe
      notGiven(later, laterPlace)

    give(listedCuid, Seq(laterPlace))

    readOn(listedCuid, later, laterPlace) shouldBe "rewritten"
    readOn(listedCuid, earlier, earlierPlace) shouldBe notes
    // The file both versions hold is one file of the space, under both.
    Files.isSameFile(
      fileSpaceRoot.resolve(s"datasets/$did/1/$fileRelativePath"),
      fileSpaceRoot.resolve(s"datasets/$did/2/$fileRelativePath")
    ) shouldBe true
  }

  it should "be pinned to a folder of its own, beside the earlier one a unit was given whole" in {
    val later = RepositoryVersionResolver.forUser(owner.getUid).resolve(versionPath(2))

    later shouldBe InputVersion(versionPath(2), s"datasets/$did/2")
    // The unit that was given version 1 whole has nothing of version 2 yet.
    Files.exists(folderIn(wholeCuid, later.place)) shouldBe false

    giveWhole(wholeCuid, Seq(later.place))

    val rewritten = folderIn(wholeCuid, later.place).resolve(notesRelativePath)
    new String(Files.readAllBytes(rewritten), UTF_8) shouldBe "rewritten"
    // What code that reads version 1 is given is as it was.
    new String(
      Files.readAllBytes(folderIn(wholeCuid, s"datasets/$did/1").resolve(notesRelativePath)),
      UTF_8
    ) shouldBe notes
  }
}
