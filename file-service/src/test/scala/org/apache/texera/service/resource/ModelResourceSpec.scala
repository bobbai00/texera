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

import jakarta.ws.rs._
import org.apache.texera.amber.core.storage.Models
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.ResourceFixtures
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.pojos.User

import java.nio.file.Files

class ModelResourceSpec extends ModelResourceTestSupport("model_user") {

  private val otherUser: User = mkUser("model_user2")
  override protected def extraUsers: Seq[User] = Seq(otherUser)

  lazy val sessionUser2 = new SessionUser(otherUser)

  private def assertStatus(ex: WebApplicationException, status: Int): Unit =
    ex.getResponse.getStatus shouldEqual status

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    ResourceFixtures.model(
      getDSLContext,
      ownerUser.getUid,
      name = "test-model",
      description = "model for test",
      isPublic = true,
      isDownloadable = true,
      repositoryName = "test-model",
      framework = "pytorch"
    )
  }

  // ===========================================================================
  // createModel
  // ===========================================================================
  "createModel" should "create a model successfully if the user has no model with the same name" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "new-model",
      modelDescription = "description for new model",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = "torchscript"
    )

    val created = modelResource.createModel(request, sessionUser)
    created.model.name shouldEqual "new-model"
    created.model.description shouldEqual "description for new model"
    created.model.isPublic shouldBe false
    created.model.isDownloadable shouldBe true
    created.model.framework shouldEqual "pytorch"
    created.model.format shouldEqual "torchscript"
    // nothing is made for it in the file space until a file is uploaded to it
    created.size shouldEqual 0
    modelFolders.all should not contain created.model.mid.intValue
  }

  it should "default the framework to pytorch when none is provided" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "framework-default-model",
      modelDescription = "no framework provided",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "",
      format = null
    )

    val created = modelResource.createModel(request, sessionUser)
    created.model.framework shouldEqual "pytorch"
  }

  it should "refuse to create a model if the user already has one with the same name" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "test-model",
      modelDescription = "duplicate name",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )

    assertThrows[BadRequestException] {
      modelResource.createModel(request, sessionUser)
    }
  }

  it should "create a model successfully if another user has one with the same name" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "test-model",
      modelDescription = "same name, different owner",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )

    val created = modelResource.createModel(request, sessionUser2)
    created.model.name shouldEqual "test-model"
  }

  it should "reject an invalid model name" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "bad name!",
      modelDescription = "invalid name",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )

    assertThrows[BadRequestException] {
      modelResource.createModel(request, sessionUser)
    }
  }

  it should "return a DashboardModel with owner email, WRITE privilege, isOwner=true and size 0" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "dashboard-model",
      modelDescription = "dashboard properties",
      isModelPublic = true,
      isModelDownloadable = false,
      framework = "pytorch",
      format = null
    )

    val dashboard = modelResource.createModel(request, sessionUser)
    dashboard.ownerEmail shouldEqual ownerUser.getEmail
    dashboard.accessPrivilege shouldEqual PrivilegeEnum.WRITE
    dashboard.isOwner shouldBe true
    dashboard.size shouldEqual 0
  }

  // ===========================================================================
  // getModel / listModels
  // ===========================================================================
  "getModel" should "return the dashboard model with the size of its latest version" in {
    val created = createModelFixture("get-model", "for get")
    val mid = created.model.mid
    // A model that has no version has no size, whatever is staged for it.
    upload(mid, "model.pt", Array.fill[Byte](10)(1))
    modelResource.getModel(mid, sessionUser).size shouldEqual 0L

    upload(mid, "tokenizer/vocab.txt", Array.fill[Byte](32)(2))
    modelResource.createModelVersion("", mid, sessionUser)
    val dashboard = modelResource.getModel(mid, sessionUser)
    dashboard.model.mid shouldEqual mid
    dashboard.size shouldEqual 42L

    // The next version leaves one file out and takes a new one.
    modelResource.deleteModelFile(mid, urlEnc("model.pt"), sessionUser)
    upload(mid, "model.onnx", Array.fill[Byte](100)(3))
    modelResource.createModelVersion("", mid, sessionUser)
    modelResource.getModel(mid, sessionUser).size shouldEqual 132L
    modelResource.listModels(sessionUser).find(_.model.mid == mid).map(_.size) shouldBe Some(132L)
  }

  it should "forbid a stranger from getting a private model" in {
    val created = createModelFixture("private-get-model", "private", isPublic = false)

    assertThrows[ForbiddenException] {
      modelResource.getModel(created.model.mid, sessionUser2)
    }
  }

  "listModels" should "include models the user owns" in {
    val created = createModelFixture("listed-model", "for list")

    val listed = modelResource.listModels(sessionUser)
    listed.map(_.model.mid) should contain(created.model.mid)
  }

  // ===========================================================================
  // deleteModel
  // ===========================================================================
  "deleteModel" should "delete a model successfully if the user owns it" in {
    val created = createModelFixture("delete-model", "for delete")
    val mid = created.model.mid
    // A version of it, and a file staged for the next.
    upload(mid, "model.pt", Array.fill[Byte](10)(1))
    modelResource.createModelVersion("", mid, sessionUser)
    upload(mid, "waiting.pt", Array.fill[Byte](10)(2))
    modelFolders.all should contain(mid.intValue)

    val response = modelResource.deleteModel(mid, sessionUser)
    response.getStatus shouldEqual 200
    Models.find(getDSLContext, mid) shouldBe None
    // Its folders went with it: the versions, and what was staged.
    modelFolders.all should not contain mid.intValue
    Files.exists(modelFolders.folderOf(mid, 1)) shouldBe false
    Files.exists(stagedFile(modelFolders, mid, "waiting.pt")) shouldBe false
  }

  it should "refuse to delete a model not owned by the user" in {
    val created =
      createModelFixture("forbidden-delete-model", "for forbidden delete", isPublic = true)

    assertThrows[ForbiddenException] {
      modelResource.deleteModel(created.model.mid, sessionUser2)
    }
    Models.find(getDSLContext, created.model.mid) shouldBe defined
  }

  it should "delete a model that has no file" in {
    val mid = ResourceFixtures.model(
      getDSLContext,
      ownerUser.getUid,
      name = "delete-model-no-file",
      description = "for the delete of a model nothing was uploaded to",
      isPublic = true,
      isDownloadable = true,
      repositoryName = "delete-model-no-file",
      framework = "pytorch"
    )
    // Nothing was staged for it, so it has no folder in the file space.
    modelFolders.all should not contain mid.intValue

    modelResource.deleteModel(mid, sessionUser).getStatus shouldEqual 200

    Models.find(getDSLContext, mid) shouldBe None
  }

  it should "answer 404 for a model that is not there" in {
    val ex = intercept[NotFoundException] {
      modelResource.deleteModel(Integer.valueOf(Int.MaxValue), sessionUser)
    }
    assertStatus(ex, 404)
  }

  // ===========================================================================
  // update name / description / publicity / downloadable
  // ===========================================================================
  "updateModelName" should "rename a model the user can write to" in {
    val created = createModelFixture("rename-me", "d")

    val response = modelResource.updateModelName(
      ModelResource.ModelNameModification(created.model.mid, "renamed"),
      sessionUser
    )
    response.getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.name shouldEqual "renamed"
  }

  "updateModelDescription" should "update the description of a model the user can write to" in {
    val created = createModelFixture("describe-me", "old")

    val response = modelResource.updateModelDescription(
      ModelResource.ModelDescriptionModification(created.model.mid, "new description"),
      sessionUser
    )
    response.getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.description shouldEqual "new description"
  }

  "toggleModelPublicity" should "flip the public flag for a writer" in {
    val created = createModelFixture("publicity-model", "d", isPublic = false)

    modelResource.toggleModelPublicity(created.model.mid, sessionUser).getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.isPublic shouldBe true
  }

  "toggleModelDownloadable" should "flip the downloadable flag for the owner" in {
    val created = createModelFixture("downloadable-model", "d", isDownloadable = true)

    modelResource
      .toggleModelDownloadable(created.model.mid, sessionUser)
      .getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.isDownloadable shouldBe false
  }

  it should "forbid a non-owner from toggling downloadable" in {
    val created = createModelFixture("downloadable-forbidden-model", "d", isPublic = true)

    assertThrows[ForbiddenException] {
      modelResource.toggleModelDownloadable(created.model.mid, sessionUser2)
    }
  }

  it should "refuse to rename a model to a name the owner already uses" in {
    createModelFixture("dup-target", "d")
    val second = createModelFixture("dup-source", "d")

    assertThrows[BadRequestException] {
      modelResource.updateModelName(
        ModelResource.ModelNameModification(second.model.mid, "dup-target"),
        sessionUser
      )
    }
  }

  it should "forbid a user without write access from renaming or re-describing a model" in {
    val created = createModelFixture("no-write-updates", "d", isPublic = true)

    assertThrows[ForbiddenException] {
      modelResource.updateModelName(
        ModelResource.ModelNameModification(created.model.mid, "hijacked"),
        sessionUser2
      )
    }
    assertThrows[ForbiddenException] {
      modelResource.updateModelDescription(
        ModelResource.ModelDescriptionModification(created.model.mid, "hijacked"),
        sessionUser2
      )
    }
  }

  // ===========================================================================
  // getPublicModel / listModels public merge
  // ===========================================================================
  "getPublicModel" should "return a public model without authentication" in {
    val created = createModelFixture("public-get-model", "d", isPublic = true)

    val dashboard = modelResource.getPublicModel(created.model.mid)
    dashboard.model.mid shouldEqual created.model.mid
  }

  it should "forbid access to a private model" in {
    val created = createModelFixture("public-get-private-model", "d", isPublic = false)

    assertThrows[ForbiddenException] {
      modelResource.getPublicModel(created.model.mid)
    }
  }

  "listModels" should "omit public models owned by another user" in {
    val othersPublic =
      createModelFixture("others-public-model", "d", isPublic = true, user = sessionUser2)

    // /model/list backs the "Your Work" page, so it lists only what the caller was granted.
    // Public models are discovered through the hub and fetched with getPublicModel.
    modelResource
      .listModels(sessionUser)
      .find(_.model.mid == othersPublic.model.mid) shouldBe empty
    modelResource
      .getPublicModel(othersPublic.model.mid)
      .model
      .mid shouldEqual othersPublic.model.mid
  }

  it should "include public models owned by another user when includePublic is set" in {
    val othersPublic = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "others-public-model-for-picker",
        modelDescription = "d",
        isModelPublic = true,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser2
    )
    val othersPrivate = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "others-private-model-for-picker",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser2
    )

    // The UDF model picker offers public models to mount, as the dataset picker does.
    val listed = modelResource.listModels(sessionUser, includePublic = true)
    val entry = listed.find(_.model.mid == othersPublic.model.mid)
    entry should not be empty
    entry.get.isOwner shouldBe false
    entry.get.accessPrivilege shouldEqual PrivilegeEnum.READ
    listed.find(_.model.mid == othersPrivate.model.mid) shouldBe empty
  }
}
