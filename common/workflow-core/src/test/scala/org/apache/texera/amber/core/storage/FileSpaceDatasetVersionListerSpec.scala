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

package org.apache.texera.amber.core.storage

import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.filespace.VersionPlace
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.IOException
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files
import scala.collection.mutable.ArrayBuffer

/**
  * Spec for [[FileSpaceDatasetVersionLister]]: the version it lists, for whom, and what it
  * reads of the file space.
  *
  * The file space is a temporary folder with versions published in it as the file service
  * publishes one ([[FileSpaceFixture]]). The datasets and who may read them are rows of
  * `MockTexeraDB`, for the cases that list as a user; the others are handed a resolver of
  * their own.
  */
class FileSpaceDatasetVersionListerSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private var space: FileSpaceFixture = _

  // Three users around two datasets of `owner`'s, each with a version v1: `granted` holds a READ
  // grant on the private one, `stranger` holds nothing.
  private val owner = userNamed(1, "ada")
  private val granted = userNamed(2, "grace")
  private val stranger = userNamed(3, "edsger")

  private def userNamed(uid: Int, name: String): User = {
    val user = new User
    user.setUid(Integer.valueOf(uid))
    user.setName(name)
    user.setRole(UserRoleEnum.REGULAR)
    user.setEmail(s"$name@texera.io")
    user
  }

  private def insertDataset(did: Int, name: String, isPublic: Boolean): Unit = {
    ResourceFixtures.dataset(
      getDSLContext,
      owner.getUid,
      name = name,
      isPublic = isPublic,
      did = Integer.valueOf(did)
    )
    ResourceFixtures.datasetVersion(getDSLContext, Integer.valueOf(did), owner.getUid, name = "v1")
  }

  private val lettersPath = "/dataset/ada@texera.io/letters/v1"
  private val letters = VersionPlace("datasets", 12, 1)
  private val large = VersionPlace("datasets", 14, 2)
  private val holdsNone = VersionPlace("datasets", 15, 1)

  override def beforeAll(): Unit = {
    super.beforeAll()
    space = new FileSpaceFixture
    space.publish(
      ResourceType.Dataset,
      12,
      1,
      "données/été.csv" -> "é",
      "a.txt" -> "a",
      "2024/q1/sales report.csv" -> "sales"
    )
    space.publish(ResourceType.Dataset, 13, 1, "public.txt" -> "public!")
    space.publish(
      ResourceType.Dataset,
      14,
      2,
      (0 until 2500).map(i => f"part-$i%04d.csv" -> i.toString): _*
    )
    space.publish(ResourceType.Dataset, 15, 1)
    // A model of the same numbers as the letters: no listing of a dataset may show its file.
    space.publish(ResourceType.Model, 12, 1, "weights.pt" -> "w")

    initializeDBAndReplaceDSLContext()
    val userDao = new UserDao(getDSLContext.configuration())
    Seq(owner, granted, stranger).foreach(userDao.insert)
    insertDataset(12, "letters", isPublic = false)
    insertDataset(13, "almanac", isPublic = true)
    ResourceFixtures.share(getDSLContext, Integer.valueOf(12), granted.getUid, PrivilegeEnum.READ)
  }

  override def afterAll(): Unit = {
    try {
      space.close()
      closeConnectionPool()
    } finally super.afterAll()
  }

  /** A lister that takes every version path for `version`, and lists the paths it was asked. */
  private def listerOf(
      version: VersionPlace,
      asked: ArrayBuffer[String] = ArrayBuffer.empty
  ): FileSpaceDatasetVersionLister =
    new FileSpaceDatasetVersionLister(
      space.root,
      versionPath => {
        asked += versionPath
        version
      }
    )

  "FileSpaceDatasetVersionLister" should
    "list the files of a version, each by its logical path, with its place in the file space" in {
    val listed = listerOf(letters).list(lettersPath, atMost = 100)

    // In the order of the files' paths, as the version's manifest keeps them.
    listed shouldBe Seq(
      ListedFile(
        s"$lettersPath/2024/q1/sales report.csv",
        "datasets/12/1/2024/q1/sales report.csv"
      ),
      ListedFile(s"$lettersPath/a.txt", "datasets/12/1/a.txt"),
      ListedFile(s"$lettersPath/données/été.csv", "datasets/12/1/données/été.csv")
    )
    // Each is a file that is there, at its place.
    listed.foreach { file =>
      Files.isRegularFile(space.root.resolve(file.place)) shouldBe true
    }
  }

  it should "list a version that holds no file as an empty listing" in {
    listerOf(holdsNone).list(lettersPath, atMost = 100) shouldBe empty
  }

  it should "list the first files of a version that holds more than it is asked for" in {
    val listed = listerOf(large).list(lettersPath, atMost = 1201)

    listed.map(_.logicalPath) shouldBe (0 until 1201).map(i => f"$lettersPath/part-$i%04d.csv")
    listed.map(_.place) shouldBe (0 until 1201).map(i => f"datasets/14/2/part-$i%04d.csv")
    // All of it, when it is asked for more than there is; and none, when asked for none.
    listerOf(large).list(lettersPath, atMost = Int.MaxValue) should have size 2500
    listerOf(large).list(lettersPath, atMost = 0) shouldBe empty
  }

  it should "name the files under the version's own path, however the version was named" in {
    Seq(
      // Without the prefix, as paths stored before it existed.
      "/ada@texera.io/letters/v1",
      // With what follows the version dropped.
      "/dataset/ada@texera.io/letters/v1/",
      "/dataset/ada@texera.io/letters/v1/2024/q1",
      "dataset/ada@texera.io/letters/v1"
    ).foreach { versionPath =>
      withClue(s"$versionPath: ") {
        val asked = ArrayBuffer.empty[String]

        val listed = listerOf(letters, asked).list(versionPath, atMost = 100)

        // The version is found, and so its reader checked, by the same path.
        asked.toList shouldBe List(lettersPath)
        listed.map(_.logicalPath).head shouldBe s"$lettersPath/2024/q1/sales report.csv"
      }
    }
  }

  it should "refuse a path that names no dataset version, asking nothing about it" in {
    val asked = ArrayBuffer.empty[String]
    Seq(
      // Stops short of a version, with the prefix and without.
      "/dataset/ada@texera.io/letters",
      "/ada@texera.io/letters",
      // Another kind of resource's.
      "/model/ada@texera.io/letters/v1",
      "/model/ada@texera.io/letters",
      "",
      "/",
      null
    ).foreach { versionPath =>
      withClue(s"$versionPath: ") {
        val thrown = intercept[FileNotFoundException] {
          listerOf(letters, asked).list(versionPath, atMost = 100)
        }

        thrown.getMessage should include(
          s"Invalid dataset version path '$versionPath'; expected " +
            "/dataset/ownerEmail/datasetName/versionName"
        )
      }
    }
    asked shouldBe empty
  }

  it should "take an unknown first segment for the owner of a path with no prefix" in {
    val asked = ArrayBuffer.empty[String]

    listerOf(letters, asked).list("/notAResourceType/ada/letters", atMost = 1)

    asked.toList shouldBe List("/dataset/notAResourceType/ada/letters")
  }

  it should "refuse a version its resolver does not find, as the resolver does" in {
    val notReadable = new FileNotFoundException(lettersPath)
    val lister = new FileSpaceDatasetVersionLister(space.root, _ => throw notReadable)

    val thrown = intercept[FileNotFoundException](lister.list(lettersPath, atMost = 100))

    thrown should be theSameInstanceAs notReadable
  }

  it should "say that the file space is not there, for a version that has no manifest in it" in {
    // Its resolver found the version's row, so the folder that was read is not the file space,
    // or not all of it: a version that may well be there is never reported as not found.
    val unpublished = VersionPlace("datasets", 12, 9)
    intercept[IllegalStateException](
      listerOf(unpublished).list(lettersPath, atMost = 100)
    ).getMessage shouldBe
      s"datasets/12/9 has no manifest in the file space at ${space.root}: is the file space " +
        "mounted there?"

    val nowhere =
      new FileSpaceDatasetVersionLister(space.root.resolve("not-mounted"), _ => letters)
    intercept[IllegalStateException](
      nowhere.list(lettersPath, atMost = 100)
    ).getMessage should include("is the file space mounted there?")
  }

  it should "throw what is no manifest where a version's is as it is" in {
    val broken = VersionPlace("datasets", 16, 1)
    Files.createDirectories(broken.in(space.root))
    Files.write(broken.manifestIn(space.root), "not a manifest".getBytes(UTF_8))

    intercept[IOException](listerOf(broken).list(lettersPath, atMost = 100))
  }

  it should "list a dataset's version from its own folder, whatever a model of the same numbers holds" in {
    listerOf(letters).list(lettersPath, atMost = 100).map(_.place) should
      contain noElementsOf Seq("models/12/1/weights.pt", "datasets/12/1/weights.pt")
  }

  "The lister of a user" should "list a private dataset's version for its owner and for a user granted read access" in {
    Seq(owner, granted).foreach { reader =>
      withClue(s"${reader.getName}: ") {
        val listed = FileSpaceDatasetVersionLister
          .forUser(reader.getUid, space.root)
          .list(lettersPath, atMost = 100)

        listed shouldBe Seq(
          ListedFile(
            s"$lettersPath/2024/q1/sales report.csv",
            "datasets/12/1/2024/q1/sales report.csv"
          ),
          ListedFile(s"$lettersPath/a.txt", "datasets/12/1/a.txt"),
          ListedFile(s"$lettersPath/données/été.csv", "datasets/12/1/données/été.csv")
        )
      }
    }
  }

  it should "refuse a private dataset's version to any other user" in {
    val forStranger = FileSpaceDatasetVersionLister.forUser(stranger.getUid, space.root)

    intercept[FileNotFoundException](forStranger.list(lettersPath, atMost = 100))
    // By any spelling of its path.
    intercept[FileNotFoundException](forStranger.list("/ada@texera.io/letters/v1", atMost = 100))
    intercept[FileNotFoundException] {
      FileSpaceDatasetVersionLister.forUser(null, space.root).list(lettersPath, atMost = 100)
    }
  }

  it should "list a public dataset's version for a user with no grant on it" in {
    val listed = FileSpaceDatasetVersionLister
      .forUser(stranger.getUid, space.root)
      .list("/dataset/ada@texera.io/almanac/v1", atMost = 100)

    listed shouldBe Seq(
      ListedFile("/dataset/ada@texera.io/almanac/v1/public.txt", "datasets/13/1/public.txt")
    )
  }

  it should "refuse a version, a dataset or an owner that does not exist" in {
    Seq(
      "/dataset/ada@texera.io/letters/v9",
      "/dataset/ada@texera.io/no-such-dataset/v1",
      "/dataset/nobody@texera.io/letters/v1"
    ).foreach { versionPath =>
      withClue(s"$versionPath: ") {
        intercept[FileNotFoundException] {
          FileSpaceDatasetVersionLister
            .forUser(owner.getUid, space.root)
            .list(versionPath, atMost = 100)
        }
      }
    }
  }

  "A version's place, as a user's version path resolves to it" should
    "be that of the dataset's id and the version's number" in {
    FileResolver.resolveVersion(lettersPath, owner.getUid) shouldBe letters
    FileResolver.resolveVersion("/dataset/ada@texera.io/almanac/v1", stranger.getUid) shouldBe
      VersionPlace("datasets", 13, 1)
    // Nothing may follow the version: a longer path names a file, a different request.
    intercept[FileNotFoundException] {
      FileResolver.resolveVersion(s"$lettersPath/a.txt", owner.getUid)
    }
    intercept[FileNotFoundException](FileResolver.resolveVersion(lettersPath, stranger.getUid))
  }
}
