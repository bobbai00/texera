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
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.service.MockLakeFS
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.BeforeAndAfterAll

class ModelResourceSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockLakeFS
    with BeforeAndAfterAll {

  private val ownerUser: User = {
    val user = new User
    user.setName("model_user")
    user.setEmail("model_user@test.com")
    user.setRole(UserRoleEnum.ADMIN)
    user
  }

  private val otherUser: User = {
    val user = new User
    user.setName("model_user2")
    user.setEmail("model_user2@test.com")
    user.setRole(UserRoleEnum.ADMIN)
    user
  }

  lazy val modelResource = new ModelResource()

  lazy val sessionUser = new SessionUser(ownerUser)
  lazy val sessionUser2 = new SessionUser(otherUser)

  private def assertStatus(ex: WebApplicationException, status: Int): Unit =
    ex.getResponse.getStatus shouldEqual status

  override protected def beforeAll(): Unit = {
    super.beforeAll()

    initializeDBAndReplaceDSLContext()

    val userDao = new UserDao(getDSLContext.configuration())
    userDao.insert(ownerUser)
    userDao.insert(otherUser)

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

  override protected def afterAll(): Unit = {
    try shutdownDB()
    finally super.afterAll()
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
    // the LakeFS repository is named after the created model's id
    created.model.repositoryName shouldEqual s"model-${created.model.mid}"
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
  "getModel" should "return the dashboard model including its LakeFS repository size" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "get-model",
      modelDescription = "for get",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )
    val created = modelResource.createModel(request, sessionUser)

    val dashboard = modelResource.getModel(created.model.mid, sessionUser)
    dashboard.model.mid shouldEqual created.model.mid
    dashboard.size should be >= 0L
  }

  it should "forbid a stranger from getting a private model" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "private-get-model",
      modelDescription = "private",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )
    val created = modelResource.createModel(request, sessionUser)

    assertThrows[ForbiddenException] {
      modelResource.getModel(created.model.mid, sessionUser2)
    }
  }

  "listModels" should "include models the user owns" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "listed-model",
      modelDescription = "for list",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )
    val created = modelResource.createModel(request, sessionUser)

    val listed = modelResource.listModels(sessionUser)
    listed.map(_.model.mid) should contain(created.model.mid)
  }

  // ===========================================================================
  // deleteModel
  // ===========================================================================
  "deleteModel" should "delete a model successfully if the user owns it" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "delete-model",
      modelDescription = "for delete",
      isModelPublic = false,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )
    val created = modelResource.createModel(request, sessionUser)

    val response = modelResource.deleteModel(created.model.mid, sessionUser)
    response.getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid) shouldBe None
  }

  it should "refuse to delete a model not owned by the user" in {
    val request = ModelResource.CreateModelRequest(
      modelName = "forbidden-delete-model",
      modelDescription = "for forbidden delete",
      isModelPublic = true,
      isModelDownloadable = true,
      framework = "pytorch",
      format = null
    )
    val created = modelResource.createModel(request, sessionUser)

    assertThrows[ForbiddenException] {
      modelResource.deleteModel(created.model.mid, sessionUser2)
    }
    Models.find(getDSLContext, created.model.mid) shouldBe defined
  }

  it should "surface a LakeFS 404 as NotFoundException when deleting a model whose repo is missing" in {
    val mid = ResourceFixtures.model(
      getDSLContext,
      ownerUser.getUid,
      name = "delete-model-no-repo",
      description = "for lakefs 404 mapping test",
      isPublic = true,
      isDownloadable = true,
      repositoryName = "delete-model-no-repo",
      framework = "pytorch"
    )
    // intentionally no repo created in LakeFS

    val ex = intercept[NotFoundException] {
      modelResource.deleteModel(mid, sessionUser)
    }
    assertStatus(ex, 404)
  }

  // ===========================================================================
  // update name / description / publicity / downloadable
  // ===========================================================================
  "updateModelName" should "rename a model the user can write to" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "rename-me",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    val response = modelResource.updateModelName(
      ModelResource.ModelNameModification(created.model.mid, "renamed"),
      sessionUser
    )
    response.getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.name shouldEqual "renamed"
  }

  "updateModelDescription" should "update the description of a model the user can write to" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "describe-me",
        modelDescription = "old",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    val response = modelResource.updateModelDescription(
      ModelResource.ModelDescriptionModification(created.model.mid, "new description"),
      sessionUser
    )
    response.getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.description shouldEqual "new description"
  }

  "toggleModelPublicity" should "flip the public flag for a writer" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "publicity-model",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    modelResource.toggleModelPublicity(created.model.mid, sessionUser).getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.isPublic shouldBe true
  }

  "toggleModelDownloadable" should "flip the downloadable flag for the owner" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "downloadable-model",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    modelResource
      .toggleModelDownloadable(created.model.mid, sessionUser)
      .getStatus shouldEqual 200
    Models.find(getDSLContext, created.model.mid).get.isDownloadable shouldBe false
  }

  it should "forbid a non-owner from toggling downloadable" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "downloadable-forbidden-model",
        modelDescription = "d",
        isModelPublic = true,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    assertThrows[ForbiddenException] {
      modelResource.toggleModelDownloadable(created.model.mid, sessionUser2)
    }
  }

  it should "refuse to rename a model to a name the owner already uses" in {
    modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "dup-target",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )
    val second = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "dup-source",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    assertThrows[BadRequestException] {
      modelResource.updateModelName(
        ModelResource.ModelNameModification(second.model.mid, "dup-target"),
        sessionUser
      )
    }
  }

  it should "forbid a user without write access from renaming or re-describing a model" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "no-write-updates",
        modelDescription = "d",
        isModelPublic = true,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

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
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "public-get-model",
        modelDescription = "d",
        isModelPublic = true,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    val dashboard = modelResource.getPublicModel(created.model.mid)
    dashboard.model.mid shouldEqual created.model.mid
  }

  it should "forbid access to a private model" in {
    val created = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "public-get-private-model",
        modelDescription = "d",
        isModelPublic = false,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser
    )

    assertThrows[ForbiddenException] {
      modelResource.getPublicModel(created.model.mid)
    }
  }

  "listModels" should "omit public models owned by another user" in {
    val othersPublic = modelResource.createModel(
      ModelResource.CreateModelRequest(
        modelName = "others-public-model",
        modelDescription = "d",
        isModelPublic = true,
        isModelDownloadable = true,
        framework = "pytorch",
        format = null
      ),
      sessionUser2
    )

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
}
