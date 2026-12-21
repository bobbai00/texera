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

package org.apache.texera.amber.storage

import org.apache.texera.amber.core.executor.InputVersion
import org.apache.texera.amber.core.storage.{
  Datasets,
  FileResolver,
  Models,
  RepositoryKind,
  RepositoryVersionResolver,
  ResourceType,
  VersionedFile
}
import org.apache.commons.vfs2.FileNotFoundException
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures, SqlServer}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.filespace.VersionPlace
import org.apache.texera.resource.ResourceAccess
import org.jooq.ConnectionProvider
import org.jooq.exception.DataAccessException
import org.jooq.impl.DSL
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.BeforeAndAfterAll

import java.nio.file.Paths
import java.sql.{Connection, SQLException}

class FileResolverSpec extends AnyFlatSpec with BeforeAndAfterAll with MockTexeraDB {

  private val testUser: User = {
    val user = new User
    user.setUid(Integer.valueOf(1))
    user.setName("test_user")
    user.setRole(UserRoleEnum.ADMIN)
    user.setEmail("test_user@test.com")
    user
  }

  // `testUser` owns a public dataset `test_dataset` and a public model `test_model`, each with
  // the versions v1 and v2, and a private dataset `private_dataset` and a private model
  // `private_model`, each with the version v1. Their rows are made in beforeAll: the database
  // numbers them, since their ids are one sequence.
  //
  // Three users around the private dataset and the private model: `testUser` owns them,
  // `grantedUser` holds a READ grant on each, `otherUser` holds nothing.
  private def userNamed(uid: Int, name: String): User = {
    val user = new User
    user.setUid(Integer.valueOf(uid))
    user.setName(name)
    user.setRole(UserRoleEnum.REGULAR)
    user.setEmail(s"$name@test.com")
    user
  }

  private val grantedUser: User = userNamed(2, "granted_user")
  private val otherUser: User = userNamed(3, "other_user")

  private val privateDatasetFilePath = "/dataset/test_user@test.com/private_dataset/v1/data.csv"
  private val unprefixedPrivateDatasetFilePath = "/test_user@test.com/private_dataset/v1/data.csv"
  private def privateDatasetFileUri: String = datasetFileUri("private_dataset", 1, "data.csv")

  private val privateModelFilePath = "/model/test_user@test.com/private_model/v1/weights.pt"
  private def privateModelFileUri: String = modelFileUri("private_model", 1, "weights.pt")

  // names nothing: the owner exists, the dataset does not
  private val missingDatasetFilePath = "/dataset/test_user@test.com/no_such_dataset/v1/data.csv"

  private val localCsvFilePath = "common/workflow-core/src/test/resources/country_sales_small.csv"

  private val datasetACsvFilePath = "/dataset/test_user@test.com/test_dataset/v2/directory/a.csv"

  private val dataset1TxtFilePath = "/dataset/test_user@test.com/test_dataset/v1/1.txt"

  private val modelWeightsFilePath = "/model/test_user@test.com/test_model/v2/weights/model.pt"

  private val modelReadmeFilePath = "/model/test_user@test.com/test_model/v1/README.md"

  // Legacy unprefixed form — still resolvable as a dataset (backward compat).
  private val unprefixedDataset1TxtFilePath = "/test_user@test.com/test_dataset/v1/1.txt"

  // Leading segment names no known dataset owner, so this is not resolvable.
  private val unknownResourceTypeFilePath =
    "/notAResourceType/test_user@test.com/test_dataset/v1/1.txt"

  // A model name presented under the dataset prefix must not resolve as a dataset.
  private val modelNameUnderDatasetPrefix = "/dataset/test_user@test.com/test_model/v1/README.md"

  // A dataset name presented under the model prefix must not resolve as a model.
  private val datasetNameUnderModelPrefix = "/model/test_user@test.com/test_dataset/v1/1.txt"

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()

    // add test user
    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(testUser)

    // add test dataset
    val testDatasetDid = ResourceFixtures.dataset(
      getDSLContext,
      testUser.getUid,
      name = "test_dataset",
      description = "dataset for test",
      isPublic = true
    )

    // add test dataset versions
    ResourceFixtures.datasetVersion(getDSLContext, testDatasetDid, testUser.getUid, name = "v1")
    ResourceFixtures.datasetVersion(getDSLContext, testDatasetDid, testUser.getUid, name = "v2")

    // add test model
    val testModelMid = ResourceFixtures.model(
      getDSLContext,
      testUser.getUid,
      name = "test_model",
      description = "model for test",
      isPublic = true
    )

    // add test model versions
    ResourceFixtures.modelVersion(getDSLContext, testModelMid, testUser.getUid, name = "v1")
    ResourceFixtures.modelVersion(getDSLContext, testModelMid, testUser.getUid, name = "v2")

    // add the private dataset and model, and the two users who do not own them
    userDao.insert(grantedUser)
    userDao.insert(otherUser)
    val privateDatasetDid = ResourceFixtures.dataset(
      getDSLContext,
      testUser.getUid,
      name = "private_dataset",
      description = "private dataset for test"
    )
    ResourceFixtures.datasetVersion(getDSLContext, privateDatasetDid, testUser.getUid, name = "v1")
    val privateModelMid = ResourceFixtures.model(
      getDSLContext,
      testUser.getUid,
      name = "private_model",
      description = "private model for test"
    )
    ResourceFixtures.modelVersion(getDSLContext, privateModelMid, testUser.getUid, name = "v1")

    ResourceFixtures.share(getDSLContext, privateDatasetDid, grantedUser.getUid, PrivilegeEnum.READ)
    ResourceFixtures.share(getDSLContext, privateModelMid, grantedUser.getUid, PrivilegeEnum.READ)
  }

  // ---------------------------------------------------------------------------
  // versionPathOf
  // ---------------------------------------------------------------------------

  private def ridOf(kind: RepositoryKind[_], name: String): Int =
    kind.idOf(getDSLContext, testUser.getEmail, name).get.intValue

  "versionPathOf" should "write the path operators name a version by, from its ids" in {
    assert(
      FileResolver
        .versionPathOf(ridOf(Datasets, "test_dataset"), 2, otherUser.getUid)
        .contains("/dataset/test_user@test.com/test_dataset/v2")
    )
    assert(
      FileResolver
        .versionPathOf(ridOf(Models, "test_model"), 1, otherUser.getUid)
        .contains("/model/test_user@test.com/test_model/v1")
    )
  }

  it should "find a private version for those who may read it, and for no one else" in {
    val did = ridOf(Datasets, "private_dataset")
    val path = Some("/dataset/test_user@test.com/private_dataset/v1")
    assert(FileResolver.versionPathOf(did, 1, testUser.getUid) == path)
    assert(FileResolver.versionPathOf(did, 1, grantedUser.getUid) == path)
    assert(FileResolver.versionPathOf(did, 1, otherUser.getUid).isEmpty)
    assert(FileResolver.versionPathOf(ridOf(Models, "private_model"), 1, otherUser.getUid).isEmpty)
  }

  it should "find nothing of a version or a resource that does not exist" in {
    assert(FileResolver.versionPathOf(ridOf(Datasets, "test_dataset"), 9, testUser.getUid).isEmpty)
    assert(FileResolver.versionPathOf(Int.MaxValue, 1, testUser.getUid).isEmpty)
  }

  // ---------------------------------------------------------------------------
  // resolveVersionedResource
  // ---------------------------------------------------------------------------

  "resolveVersionedResource" should "resolve dataset file correctly" in {
    val datasetACsvUri = FileResolver.resolveVersionedResource(datasetACsvFilePath)
    val dataset1TxtUri = FileResolver.resolveVersionedResource(dataset1TxtFilePath)

    assert(
      datasetACsvUri.toString == datasetFileUri("test_dataset", 2, "directory/a.csv")
    )
    assert(
      dataset1TxtUri.toString == datasetFileUri("test_dataset", 1, "1.txt")
    )
  }

  it should "resolve model file correctly" in {
    val modelWeightsUri = FileResolver.resolveVersionedResource(modelWeightsFilePath)
    val modelReadmeUri = FileResolver.resolveVersionedResource(modelReadmeFilePath)

    assert(
      modelWeightsUri.toString == modelFileUri("test_model", 2, "weights/model.pt")
    )
    assert(
      modelReadmeUri.toString == modelFileUri("test_model", 1, "README.md")
    )
  }

  it should "still resolve a legacy unprefixed dataset path" in {
    val dataset1TxtUri = FileResolver.resolveVersionedResource(unprefixedDataset1TxtFilePath)

    assert(
      dataset1TxtUri.toString == datasetFileUri("test_dataset", 1, "1.txt")
    )
  }

  it should "resolve a private dataset or model without a user scope" in {
    assert(
      FileResolver
        .resolveVersionedResource(privateDatasetFilePath)
        .toString == privateDatasetFileUri
    )
    assert(
      FileResolver.resolveVersionedResource(privateModelFilePath).toString == privateModelFileUri
    )
  }

  it should "not resolve a path whose leading segment names no dataset" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(unknownResourceTypeFilePath)
    }
  }

  it should "keep datasets and models isolated by prefix" in {
    // a real dataset name under the models prefix is not a model, and vice-versa
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(datasetNameUnderModelPrefix)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(modelNameUnderDatasetPrefix)
    }
  }

  it should "throw not found exception when a prefixed path has too few segments" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource("/dataset/test_user@test.com/test_dataset")
    }
  }

  it should "throw not found exception" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource("some/random/path")
    }
  }

  it should "not resolve a file on the local disk, even one that exists" in {
    assert(Paths.get(localCsvFilePath).toFile.exists())
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(localCsvFilePath)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(Paths.get(localCsvFilePath).toAbsolutePath.toString)
    }
  }

  it should "not accept a name that is already a URI" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(privateDatasetFileUri)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource(Paths.get(localCsvFilePath).toUri.toString)
    }
  }

  it should "not pass a missing Windows path through as a URI" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedResource("C:/x/y.txt")
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser("C:/x/y.txt", testUser.getUid)
    }
  }

  // ---------------------------------------------------------------------------
  // resolveForUser
  // ---------------------------------------------------------------------------

  "resolveForUser" should "resolve a private dataset file for its owner" in {
    assert(
      FileResolver.resolveForUser(privateDatasetFilePath, testUser.getUid).toString
        == privateDatasetFileUri
    )
  }

  it should "resolve a private dataset file for a user who was granted read access" in {
    assert(
      FileResolver.resolveForUser(privateDatasetFilePath, grantedUser.getUid).toString
        == privateDatasetFileUri
    )
  }

  it should "not resolve a private dataset file for any other user" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(privateDatasetFilePath, otherUser.getUid)
    }
  }

  it should "resolve a public dataset file for a user with no grant on it" in {
    assert(
      FileResolver.resolveForUser(dataset1TxtFilePath, otherUser.getUid).toString ==
        datasetFileUri("test_dataset", 1, "1.txt")
    )
  }

  it should "apply the same rule to a legacy unprefixed dataset path" in {
    assert(
      FileResolver.resolveForUser(unprefixedPrivateDatasetFilePath, testUser.getUid).toString
        == privateDatasetFileUri
    )
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(unprefixedPrivateDatasetFilePath, otherUser.getUid)
    }
  }

  it should "resolve a private model file for its owner and for a user who was granted read access" in {
    assert(
      FileResolver.resolveForUser(privateModelFilePath, testUser.getUid).toString
        == privateModelFileUri
    )
    assert(
      FileResolver.resolveForUser(privateModelFilePath, grantedUser.getUid).toString
        == privateModelFileUri
    )
  }

  it should "not resolve a private model file for any other user" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(privateModelFilePath, otherUser.getUid)
    }
  }

  it should "resolve a public model file for a user with no grant on it" in {
    assert(
      FileResolver.resolveForUser(modelReadmeFilePath, otherUser.getUid).toString ==
        modelFileUri("test_model", 1, "README.md")
    )
  }

  it should "throw FileNotFoundException with the input path when the dataset is not readable or missing" in {
    val unreadable = intercept[FileNotFoundException] {
      FileResolver.resolveForUser(privateDatasetFilePath, otherUser.getUid)
    }
    val missing = intercept[FileNotFoundException] {
      FileResolver.resolveForUser(missingDatasetFilePath, otherUser.getUid)
    }
    assert(
      unreadable.getMessage.replace(privateDatasetFilePath, "<path>")
        == missing.getMessage.replace(missingDatasetFilePath, "<path>")
    )
    assert(unreadable.getCause == null && missing.getCause == null)
  }

  it should "not resolve a file on the local disk" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(localCsvFilePath, testUser.getUid)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(
        Paths.get(localCsvFilePath).toAbsolutePath.toString,
        testUser.getUid
      )
    }
  }

  it should "not accept a name that is already a URI" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(privateDatasetFileUri, testUser.getUid)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(Paths.get(localCsvFilePath).toUri.toString, testUser.getUid)
    }
  }

  "forUser" should "resolve names on behalf of the user it was built for" in {
    assert(
      FileResolver.forUser(grantedUser.getUid).resolve(privateDatasetFilePath).toString
        == privateDatasetFileUri
    )
    assertThrows[FileNotFoundException] {
      FileResolver.forUser(otherUser.getUid).resolve(privateDatasetFilePath)
    }
  }

  "A dataset made in a conversation" should
    "resolve for whoever the conversation is shared with, and no longer once the share is revoked" in {
    val ctx = getDSLContext
    val chat = ResourceFixtures.conversation(ctx, testUser.getUid)
    val did = ResourceFixtures.dataset(
      ctx,
      testUser.getUid,
      name = "made_in_chat",
      createdIn = chat
    )
    ResourceFixtures.datasetVersion(ctx, did, testUser.getUid, name = "v1")
    val versionPath = "/dataset/test_user@test.com/made_in_chat/v1"
    val filePath = s"$versionPath/data.csv"
    val fileUri = s"${FileResolver.DATASET_FILE_URI_SCHEME}:///$did/1/data.csv"

    // The dataset is private and shared with nobody: only its owner reads it.
    assert(FileResolver.resolveForUser(filePath, testUser.getUid).toString == fileUri)
    assertThrows[FileNotFoundException](FileResolver.resolveForUser(filePath, otherUser.getUid))
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(versionPath, otherUser.getUid)
    }

    // Sharing the conversation shares what it made, and nothing of the dataset itself changes.
    ResourceAccess.grant(ctx, chat, otherUser.getUid, PrivilegeEnum.READ)
    assert(FileResolver.resolveForUser(filePath, otherUser.getUid).toString == fileUri)
    assert(FileResolver.forUser(otherUser.getUid).resolve(filePath).toString == fileUri)
    assert(
      FileResolver.resolveVersion(versionPath, otherUser.getUid) == VersionPlace("datasets", did, 1)
    )
    // The conversation is not shared with this user, so the dataset is still not theirs to read.
    assertThrows[FileNotFoundException](FileResolver.resolveForUser(filePath, grantedUser.getUid))

    // Taking the conversation back takes the dataset back with it.
    assert(ResourceAccess.revoke(ctx, chat, otherUser.getUid))
    assertThrows[FileNotFoundException](FileResolver.resolveForUser(filePath, otherUser.getUid))
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(versionPath, otherUser.getUid)
    }
    assert(FileResolver.resolveForUser(filePath, testUser.getUid).toString == fileUri)
  }

  "A model made in a conversation" should
    "resolve for whoever the conversation is shared with, and no longer once the share is revoked" in {
    val ctx = getDSLContext
    val chat = ResourceFixtures.conversation(ctx, testUser.getUid)
    val mid = ResourceFixtures.model(
      ctx,
      testUser.getUid,
      name = "trained_in_chat",
      createdIn = chat
    )
    ResourceFixtures.modelVersion(ctx, mid, testUser.getUid, name = "v1")
    val versionPath = "/model/test_user@test.com/trained_in_chat/v1"
    val filePath = s"$versionPath/weights.pt"
    val fileUri = s"${FileResolver.MODEL_FILE_URI_SCHEME}:///$mid/1/weights.pt"

    // The model is private and shared with nobody: only its owner reads it.
    assert(FileResolver.resolveForUser(filePath, testUser.getUid).toString == fileUri)
    assertThrows[FileNotFoundException](FileResolver.resolveForUser(filePath, otherUser.getUid))
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(versionPath, otherUser.getUid)
    }

    // Sharing the conversation shares what it made, and nothing of the model itself changes.
    ResourceAccess.grant(ctx, chat, otherUser.getUid, PrivilegeEnum.READ)
    assert(FileResolver.resolveForUser(filePath, otherUser.getUid).toString == fileUri)
    assert(FileResolver.forUser(otherUser.getUid).resolve(filePath).toString == fileUri)
    assert(
      FileResolver.resolveVersion(versionPath, otherUser.getUid) == VersionPlace("models", mid, 1)
    )
    // The conversation is not shared with this user, so the model is still not theirs to read.
    assertThrows[FileNotFoundException](FileResolver.resolveForUser(filePath, grantedUser.getUid))
    // It is a model, and a path that asks for a dataset of its name finds none.
    assertThrows[FileNotFoundException] {
      FileResolver.resolveForUser(
        "/dataset/test_user@test.com/trained_in_chat/v1/weights.pt",
        otherUser.getUid
      )
    }

    // Taking the conversation back takes the model back with it.
    assert(ResourceAccess.revoke(ctx, chat, otherUser.getUid))
    assertThrows[FileNotFoundException](FileResolver.resolveForUser(filePath, otherUser.getUid))
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(versionPath, otherUser.getUid)
    }
    assert(FileResolver.resolveForUser(filePath, testUser.getUid).toString == fileUri)
  }

  /** Runs `body` with the resolver pointed at a database it cannot reach. */
  private def whileDatabaseUnreachable(body: => Unit): Unit = {
    val unreachable = getDSLContext
      .configuration()
      .derive(new ConnectionProvider {
        override def acquire(): Connection = throw new SQLException("database unavailable")
        override def release(connection: Connection): Unit = ()
      })
    SqlServer.getInstance().replaceDSLContext(DSL.using(unreachable))
    try body
    finally SqlServer.getInstance().replaceDSLContext(getDSLContext)
  }

  "A lookup the database does not answer" should
    "be thrown as it is, not as a file that is not there" in {
    whileDatabaseUnreachable {
      Seq[() => Any](
        () => FileResolver.resolveForUser(privateDatasetFilePath, testUser.getUid),
        () => FileResolver.resolveForUser(privateModelFilePath, testUser.getUid),
        () => FileResolver.forUser(testUser.getUid).resolve(privateDatasetFilePath),
        () => FileResolver.resolveVersionedResource(dataset1TxtFilePath)
      ).foreach { lookup =>
        val failure = intercept[DataAccessException](lookup())
        val causes = Iterator.iterate[Throwable](failure)(_.getCause).takeWhile(_ != null).toList
        assert(causes.exists(_.getMessage == "database unavailable"), causes)
        assert(!causes.exists(_.isInstanceOf[FileNotFoundException]))
      }
    }
  }

  "A name that is no versioned file's" should "be not found, without asking the database" in {
    whileDatabaseUnreachable {
      Seq(privateDatasetFileUri, "some/random/path", "/dataset/test_user@test.com", "a\u0000b", "")
        .foreach { name =>
          val notFound = intercept[FileNotFoundException] {
            FileResolver.resolveForUser(name, testUser.getUid)
          }
          assert(notFound.getMessage.contains(name), notFound.getMessage)
        }
    }
  }

  "isFileResolved" should "return true when the path has a multi-letter scheme" in {
    assert(FileResolver.isFileResolved("s3://bucket/key"))
    assert(
      FileResolver.isFileResolved(s"${FileResolver.DATASET_FILE_URI_SCHEME}:///7/3/file.csv")
    )
    assert(FileResolver.isFileResolved("file:///C:/x/y.txt"))
    assert(FileResolver.isFileResolved("file:/tmp/y.txt"))
    assert(FileResolver.isFileResolved("vfs:///repo/hash/file.csv"))
    assert(FileResolver.isFileResolved("https://example.com/y.txt"))
  }

  it should "return false when the path has no scheme" in {
    assert(!FileResolver.isFileResolved("some/random/path"))
    assert(!FileResolver.isFileResolved("/test_user@test.com/test_dataset/v1/1.txt"))
  }

  it should "return false for an absolute Windows path" in {
    // `java.net.URI` parses the drive letter as a one-letter scheme
    assert(!FileResolver.isFileResolved("C:/x/y.txt"))
    assert(!FileResolver.isFileResolved("c:/x/y.txt"))
    // a backslash is illegal in a URI, so this form never parsed as one
    assert(!FileResolver.isFileResolved("C:\\x\\y.txt"))
  }

  it should "return false for a malformed URI" in {
    // a space is illegal in a URI and makes the java.net.URI constructor throw
    assert(!FileResolver.isFileResolved("has a space"))
  }

  "parseDatasetOwnerAndName" should "extract owner email and dataset name from a valid path" in {
    assert(
      FileResolver.parseDatasetOwnerAndName("/dataset/test_user@test.com/test_dataset/v1/1.txt")
        == Some(("test_user@test.com", "test_dataset"))
    )
    // extra segments beyond the file-relative path are ignored
    assert(
      FileResolver.parseDatasetOwnerAndName("/dataset/owner@x.com/ds/v2/directory/nested/a.csv")
        == Some(("owner@x.com", "ds"))
    )
  }

  it should "still extract owner and name from a legacy unprefixed path" in {
    assert(
      FileResolver.parseDatasetOwnerAndName(unprefixedDataset1TxtFilePath)
        == Some(("test_user@test.com", "test_dataset"))
    )
  }

  it should "return None when the prefixed path has too few segments" in {
    assert(FileResolver.parseDatasetOwnerAndName("/dataset/owner@x.com/ds").isEmpty)
    assert(FileResolver.parseDatasetOwnerAndName("owner/dataset").isEmpty)
  }

  it should "return None for a null path" in {
    assert(FileResolver.parseDatasetOwnerAndName(null).isEmpty)
  }

  // ---------------------------------------------------------------------------
  // resolveVersion
  // ---------------------------------------------------------------------------

  private val privateDatasetVersionPath = "/dataset/test_user@test.com/private_dataset/v1"
  private val privateModelVersionPath = "/model/test_user@test.com/private_model/v1"
  private def privateDatasetVersion: VersionPlace =
    VersionPlace("datasets", didOf("private_dataset"), 1)
  private def privateModelVersion: VersionPlace =
    VersionPlace("models", midOf("private_model"), 1)

  "resolveVersion" should "resolve a dataset version path to the version's place in the file space" in {
    assert(
      FileResolver.resolveVersion("/dataset/test_user@test.com/test_dataset/v2", testUser.getUid)
        == VersionPlace("datasets", didOf("test_dataset"), 2)
    )
  }

  it should "resolve a model version path to the version's place in the file space" in {
    assert(
      FileResolver.resolveVersion("/model/test_user@test.com/test_model/v1", testUser.getUid)
        == VersionPlace("models", midOf("test_model"), 1)
    )
  }

  it should "resolve a legacy unprefixed dataset version path" in {
    assert(
      FileResolver.resolveVersion("/test_user@test.com/test_dataset/v1", testUser.getUid)
        == VersionPlace("datasets", didOf("test_dataset"), 1)
    )
  }

  it should "resolve a private version for its owner and for a user granted read access" in {
    for (reader <- Seq(testUser, grantedUser)) {
      assert(
        FileResolver.resolveVersion(privateDatasetVersionPath, reader.getUid)
          == privateDatasetVersion
      )
      assert(
        FileResolver.resolveVersion(privateModelVersionPath, reader.getUid)
          == privateModelVersion
      )
    }
  }

  it should "refuse a private version to any other user, as if it did not exist" in {
    for (versionPath <- Seq(privateDatasetVersionPath, privateModelVersionPath)) {
      val unreadable = intercept[FileNotFoundException] {
        FileResolver.resolveVersion(versionPath, otherUser.getUid)
      }
      assert(unreadable.getMessage.contains(versionPath), unreadable.getMessage)
    }
    // The refusal reads like a missing version, so it does not tell the user the version exists.
    val unreadable = intercept[FileNotFoundException] {
      FileResolver.resolveVersion(privateDatasetVersionPath, otherUser.getUid)
    }
    val missingPath = "/dataset/test_user@test.com/no_such_dataset/v1"
    val missing = intercept[FileNotFoundException] {
      FileResolver.resolveVersion(missingPath, otherUser.getUid)
    }
    assert(
      unreadable.getMessage.replace(privateDatasetVersionPath, "<path>")
        == missing.getMessage.replace(missingPath, "<path>")
    )
  }

  it should "apply the same rule to a legacy unprefixed dataset version path" in {
    val unprefixed = "/test_user@test.com/private_dataset/v1"
    assert(FileResolver.resolveVersion(unprefixed, grantedUser.getUid) == privateDatasetVersion)
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(unprefixed, otherUser.getUid)
    }
  }

  it should "resolve a public version for a user with no grant on it" in {
    assert(
      FileResolver.resolveVersion("/dataset/test_user@test.com/test_dataset/v1", otherUser.getUid)
        == VersionPlace("datasets", didOf("test_dataset"), 1)
    )
    assert(
      FileResolver.resolveVersion("/model/test_user@test.com/test_model/v2", otherUser.getUid)
        == VersionPlace("models", midOf("test_model"), 2)
    )
  }

  it should "refuse a reader who is not a user" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(privateDatasetVersionPath, null)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(privateDatasetVersionPath, Integer.valueOf(999))
    }
  }

  it should "reject a path that names a file rather than a version" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion(dataset1TxtFilePath, testUser.getUid)
    }
  }

  it should "reject a path that stops short of a version" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion("/dataset/test_user@test.com/test_dataset", testUser.getUid)
    }
  }

  it should "reject an empty or null path" in {
    assertThrows[FileNotFoundException](FileResolver.resolveVersion("", testUser.getUid))
    assertThrows[FileNotFoundException](FileResolver.resolveVersion(null, testUser.getUid))
  }

  it should "reject a version that does not exist" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion("/dataset/test_user@test.com/test_dataset/v99", testUser.getUid)
    }
  }

  it should "not resolve a model under the dataset prefix" in {
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersion("/dataset/test_user@test.com/test_model/v1", testUser.getUid)
    }
  }

  // ---------------------------------------------------------------------------
  // resolveInputVersion
  // ---------------------------------------------------------------------------

  "resolveInputVersion" should "give a version under the path it was named by, with its place in the file space" in {
    assert(
      FileResolver.resolveInputVersion(
        "/dataset/test_user@test.com/test_dataset/v2",
        testUser.getUid
      ) == InputVersion(
        "/dataset/test_user@test.com/test_dataset/v2",
        s"datasets/${didOf("test_dataset")}/2"
      )
    )
    assert(
      FileResolver.resolveInputVersion("/model/test_user@test.com/test_model/v1", testUser.getUid)
        == InputVersion(
          "/model/test_user@test.com/test_model/v1",
          s"models/${midOf("test_model")}/1"
        )
    )
  }

  it should "name a version by its path with its kind in front, however the path was written" in {
    val named = InputVersion(
      "/dataset/test_user@test.com/test_dataset/v1",
      s"datasets/${didOf("test_dataset")}/1"
    )
    Seq(
      // a legacy path, which names a dataset
      "/test_user@test.com/test_dataset/v1",
      "dataset/test_user@test.com/test_dataset/v1",
      "/dataset/test_user@test.com/test_dataset/v1/",
      "  /dataset/test_user@test.com/test_dataset/v1  ",
      "/dataset//test_user@test.com/test_dataset/v1"
    ).foreach { written =>
      withClue(s"'$written': ") {
        assert(FileResolver.resolveInputVersion(written, testUser.getUid) == named)
      }
    }
  }

  it should "give a place the file space reads as that version's" in {
    Seq(
      privateDatasetVersionPath -> privateDatasetVersion,
      privateModelVersionPath -> privateModelVersion
    )
      .foreach {
        case (versionPath, version) =>
          val resolved = FileResolver.resolveInputVersion(versionPath, testUser.getUid)
          assert(VersionPlace.parse(resolved.place).contains(version))
      }
  }

  it should "resolve a version for whoever resolveVersion resolves it for, and refuse it to the rest alike" in {
    for (versionPath <- Seq(privateDatasetVersionPath, privateModelVersionPath)) {
      for (reader <- Seq(testUser, grantedUser)) {
        assert(
          FileResolver.resolveInputVersion(versionPath, reader.getUid).place ==
            FileResolver.resolveVersion(versionPath, reader.getUid).toString
        )
      }
      val unreadable = intercept[FileNotFoundException] {
        FileResolver.resolveInputVersion(versionPath, otherUser.getUid)
      }
      val refused = intercept[FileNotFoundException] {
        FileResolver.resolveVersion(versionPath, otherUser.getUid)
      }
      assert(unreadable.getMessage == refused.getMessage)
    }
    assertThrows[FileNotFoundException] {
      FileResolver.resolveInputVersion(privateDatasetVersionPath, null)
    }
  }

  it should "reject what names no version: a file, a path that stops short, nothing, a version that is not there" in {
    Seq(
      dataset1TxtFilePath,
      "/dataset/test_user@test.com/test_dataset",
      "",
      null,
      "/dataset/test_user@test.com/test_dataset/v99",
      "/dataset/test_user@test.com/test_model/v1"
    ).foreach { path =>
      withClue(s"'$path': ") {
        assertThrows[FileNotFoundException] {
          FileResolver.resolveInputVersion(path, testUser.getUid)
        }
      }
    }
  }

  "RepositoryVersionResolver.forUser" should "resolve versions on behalf of the user it was built for" in {
    assert(
      RepositoryVersionResolver.forUser(grantedUser.getUid).resolve(privateModelVersionPath) ==
        InputVersion(privateModelVersionPath, privateModelVersion.toString)
    )
    assertThrows[FileNotFoundException] {
      RepositoryVersionResolver.forUser(otherUser.getUid).resolve(privateModelVersionPath)
    }
  }

  // ---------------------------------------------------------------------------
  // resolveVersionedFile
  // ---------------------------------------------------------------------------

  private def didOf(name: String): Int =
    Datasets.find(getDSLContext, "test_user@test.com", name).get.did

  private def midOf(name: String): Int =
    Models.find(getDSLContext, "test_user@test.com", name).get.mid

  /** The URI a file of `testUser`'s dataset resolves to: its id, the version's number, the file. */
  private def datasetFileUri(dataset: String, version: Int, file: String): String =
    s"${FileResolver.DATASET_FILE_URI_SCHEME}:///${didOf(dataset)}/$version/$file"

  /** As [[datasetFileUri]], for a model of `testUser`'s. */
  private def modelFileUri(model: String, version: Int, file: String): String =
    s"${FileResolver.MODEL_FILE_URI_SCHEME}:///${midOf(model)}/$version/$file"

  "resolveVersionedFile" should "name a dataset's file by the dataset's id and the version's number" in {
    assert(
      FileResolver.resolveVersionedFile(datasetACsvFilePath, None) ==
        VersionedFile(ResourceType.Dataset, didOf("test_dataset"), 2, "directory/a.csv")
    )
    assert(
      FileResolver.resolveVersionedFile(dataset1TxtFilePath, None) ==
        VersionedFile(ResourceType.Dataset, didOf("test_dataset"), 1, "1.txt")
    )
  }

  it should "name a model's file by the model's id and the version's number" in {
    assert(
      FileResolver.resolveVersionedFile(modelWeightsFilePath, None) ==
        VersionedFile(ResourceType.Model, midOf("test_model"), 2, "weights/model.pt")
    )
  }

  it should "still resolve a legacy unprefixed dataset path" in {
    assert(
      FileResolver.resolveVersionedFile(unprefixedDataset1TxtFilePath, None) ==
        VersionedFile(ResourceType.Dataset, didOf("test_dataset"), 1, "1.txt")
    )
  }

  it should "keep a file's names as they are written, not encoded for a URI" in {
    val named = "/dataset/test_user@test.com/test_dataset/v1/my folder/100%25 a+b.csv"

    assert(
      FileResolver.resolveVersionedFile(named, None).path == "my folder/100%25 a+b.csv"
    )
  }

  it should "resolve a name to the URI of the file it names, which reads back to that file" in {
    val named = "/dataset/test_user@test.com/test_dataset/v1/my folder/100%25 a+b ü.csv"
    val file = FileResolver.resolveVersionedFile(named, None)
    val uri = FileResolver.resolveVersionedResource(named)

    assert(uri == file.uri)
    assert(VersionedFile.of(uri) == file)
    // Each name of the file's path is one name of the URI's, encoded.
    assert(
      uri.toString == datasetFileUri(
        "test_dataset",
        1,
        "my+folder/100%252525+a%252Bb+%25C3%25BC.csv"
      )
    )
    assert(FileResolver.resolveForUser(named, otherUser.getUid) == uri)
    // And its place in the file space is the path itself.
    assert(file.place == s"datasets/${didOf("test_dataset")}/1/my folder/100%25 a+b ü.csv")
  }

  it should "not resolve a path with a name that leads out of the folder it is in" in {
    Seq(
      "/dataset/test_user@test.com/test_dataset/v1/../v2/directory/a.csv",
      "/dataset/test_user@test.com/test_dataset/v1/directory/../1.txt",
      "/dataset/test_user@test.com/test_dataset/v1/..",
      "/dataset/test_user@test.com/test_dataset/v1/./1.txt",
      "/test_user@test.com/test_dataset/v1/../v1/1.txt",
      "/model/test_user@test.com/test_model/v1/../v2/weights/model.pt"
    ).foreach { name =>
      withClue(s"$name: ") {
        Seq[() => Any](
          () => FileResolver.resolveVersionedFile(name, None),
          () => FileResolver.resolveVersionedFile(name, Some(testUser.getUid)),
          () => FileResolver.resolveVersionedResource(name),
          () => FileResolver.resolveForUser(name, testUser.getUid)
        ).foreach { resolve =>
          val notFound = intercept[FileNotFoundException](resolve())
          assert(notFound.getMessage.contains(name), notFound.getMessage)
        }
      }
    }
  }

  it should "resolve a private file for its owner, for a user granted read access, and without a user scope" in {
    val expected =
      VersionedFile(ResourceType.Dataset, didOf("private_dataset"), 1, "data.csv")

    assert(
      FileResolver.resolveVersionedFile(privateDatasetFilePath, Some(testUser.getUid)) == expected
    )
    assert(
      FileResolver
        .resolveVersionedFile(privateDatasetFilePath, Some(grantedUser.getUid)) == expected
    )
    assert(FileResolver.resolveVersionedFile(privateDatasetFilePath, None) == expected)
    assert(
      FileResolver.resolveVersionedFile(privateModelFilePath, Some(grantedUser.getUid)) ==
        VersionedFile(ResourceType.Model, midOf("private_model"), 1, "weights.pt")
    )
  }

  it should "not resolve a private file for any other user, and name the path it was given" in {
    val refused = intercept[FileNotFoundException] {
      FileResolver.resolveVersionedFile(privateDatasetFilePath, Some(otherUser.getUid))
    }
    assert(refused.getMessage.contains(privateDatasetFilePath))
    assertThrows[FileNotFoundException] {
      FileResolver.resolveVersionedFile(privateModelFilePath, Some(otherUser.getUid))
    }
  }

  it should "not resolve what names no file of a version" in {
    Seq(
      missingDatasetFilePath, // no such dataset
      "/dataset/test_user@test.com/test_dataset/v9/1.txt", // no such version
      "/dataset/test_user@test.com/test_dataset/v1", // a version, and no file
      modelNameUnderDatasetPrefix, // a model under the dataset prefix
      unknownResourceTypeFilePath,
      "dataset:///test_dataset/v1/1.txt", // a URI already
      "dataset:///7/3/1.txt",
      localCsvFilePath,
      "",
      null
    ).foreach { name =>
      assertThrows[FileNotFoundException](FileResolver.resolveVersionedFile(name, None))
    }
  }

  override protected def afterAll(): Unit = {
    closeConnectionPool()
  }

}
