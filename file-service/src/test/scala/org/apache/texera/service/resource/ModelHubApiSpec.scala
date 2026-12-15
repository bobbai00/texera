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
import jakarta.ws.rs.core.Response
import org.apache.texera.amber.core.storage.Models
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.Model.MODEL
import org.apache.texera.dao.jooq.generated.tables.pojos.{ModelVersion, User}
import org.apache.texera.resource.Resources
import org.apache.texera.service.util.CoverImageUtils

import java.util.Optional

// What a model page needs beyond the owner's dashboard: the cover image a card
// renders, and the anonymous halves of version browsing.
class ModelHubApiSpec extends ModelResourceTestSupport("model_hub_owner") {

  private val readerUser: User = mkUser("model_hub_reader")
  private val strangerUser: User = mkUser("model_hub_stranger")
  override protected def extraUsers: Seq[User] = Seq(readerUser, strangerUser)

  lazy val readerSession = new SessionUser(readerUser)
  lazy val strangerSession = new SessionUser(strangerUser)

  // ---------- helpers ----------
  private def newModel(isPublic: Boolean): ModelResource.DashboardModel =
    createModelFixture(uniqueName("hub-model"), "for model hub api tests", isPublic = isPublic)

  /** Commits `cover.jpg` plus a weights file, returning the generated version. */
  private def commitVersionWithCover(mid: Integer): ModelVersion = {
    upload(mid, "cover.jpg", Array.fill[Byte](512)(0xff.toByte))
    upload(mid, "model.pt", Array.fill[Byte](64)(0x1))
    modelResource.createModelVersion("init", mid, sessionUser).modelVersion
  }

  /** Sets the cover image of model `mid` to `path` as `user`. */
  private def setCover(mid: Integer, path: String, user: SessionUser = sessionUser): Response =
    modelResource.updateModelCoverImage(mid, CoverImageUtils.CoverImageRequest(path), user)

  private def urlOf(response: Response): Option[String] =
    Option(
      response.getEntity.asInstanceOf[Map[String, String]]("url")
    )

  private val DownloadLink = "/api/model/download?token="

  /** What a link to a cover leads to: the download route's answer. */
  private def follow(link: String): Response = {
    link should startWith(DownloadLink)
    modelResource.downloadFile(link.stripPrefix(DownloadLink), null)
  }

  /** The answer is the cover `commitVersionWithCover` uploads, as an image a page shows. */
  private def shouldBeTheCover(cover: Response): Unit = {
    cover.getStatus shouldEqual 200
    cover.getMediaType.toString shouldBe "image/jpeg"
    cover.getHeaderString("Content-Length") shouldBe "512"
    val bytes = new java.io.ByteArrayOutputStream()
    cover.getEntity.asInstanceOf[jakarta.ws.rs.core.StreamingOutput].write(bytes)
    bytes.toByteArray.toSeq shouldBe Seq.fill[Byte](512)(0xff.toByte)
  }

  private def setPublic(mid: Integer, isPublic: Boolean): Unit =
    Resources.update(getDSLContext, mid, isPublic = Some(isPublic))

  // ===========================================================================
  // cover image: setting it
  // ===========================================================================
  "updateModelCoverImage" should "store the normalized path and echo it back" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)
    val coverPath = s"${version.getName}/cover.jpg"

    val response = setCover(mid, coverPath)

    response.getStatus shouldEqual 200
    response.getEntity.asInstanceOf[Map[String, String]]("coverImage") shouldEqual coverPath
    Models.find(getDSLContext, mid).get.coverImage shouldEqual coverPath
  }

  it should "reject a non-image extension" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)

    assertThrows[BadRequestException] {
      setCover(mid, s"${version.getName}/model.pt")
    }
  }

  it should "reject an empty path" in {
    val mid = newModel(isPublic = false).model.mid

    assertThrows[BadRequestException] {
      setCover(mid, "")
    }
  }

  it should "reject a bare file name, which builds a path FileResolver cannot parse" in {
    val mid = newModel(isPublic = false).model.mid
    commitVersionWithCover(mid)

    assertThrows[BadRequestException] {
      setCover(mid, "cover.jpg")
    }
  }

  it should "reject a well-formed path pointing at a version that does not exist" in {
    val mid = newModel(isPublic = false).model.mid
    commitVersionWithCover(mid)

    assertThrows[BadRequestException] {
      setCover(mid, "v9 - nope/cover.jpg")
    }
  }

  it should "reject a well-formed path pointing at a file the version does not have" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)

    assertThrows[BadRequestException] {
      setCover(mid, s"${version.getName}/missing.jpg")
    }
    Models.find(getDSLContext, mid).get.coverImage shouldBe null
  }

  it should "reject a caller with only read access" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)
    grantAccess(mid, readerUser.getUid, PrivilegeEnum.READ)

    assertThrows[ForbiddenException] {
      setCover(mid, s"${version.getName}/cover.jpg", readerSession)
    }
  }

  // ===========================================================================
  // cover image: reading it
  // ===========================================================================
  "getModelCover" should "redirect a logged-out visitor to a link to the cover of a public model" in {
    val mid = newModel(isPublic = true).model.mid
    val version = commitVersionWithCover(mid)
    setCover(mid, s"${version.getName}/cover.jpg")

    val response = modelResource.getModelCover(mid, Optional.empty())

    response.getStatus shouldEqual 307
    shouldBeTheCover(follow(response.getHeaderString("Location")))
  }

  it should "return 404 when no cover image is set" in {
    val mid = newModel(isPublic = true).model.mid

    assertThrows[NotFoundException] {
      modelResource.getModelCover(mid, Optional.of(sessionUser))
    }
  }

  it should "forbid a logged-out visitor on a private model" in {
    val mid = newModel(isPublic = false).model.mid

    assertThrows[ForbiddenException] {
      modelResource.getModelCover(mid, Optional.empty())
    }
  }

  it should "forbid a signed-in user with no grant on a private model" in {
    val mid = newModel(isPublic = false).model.mid

    assertThrows[ForbiddenException] {
      modelResource.getModelCover(mid, Optional.of(strangerSession))
    }
  }

  "getModelCoverUrl" should "return a link to the cover to the owner of a private model" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)
    setCover(mid, s"${version.getName}/cover.jpg")

    val response = modelResource.getModelCoverUrl(mid, Optional.of(sessionUser))

    response.getStatus shouldEqual 200
    // The link is what lets its holder read: a page shows the cover from it with no token.
    shouldBeTheCover(follow(urlOf(response).get))
  }

  it should "return a link to the cover to a read-grantee of a private model" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)
    setCover(mid, s"${version.getName}/cover.jpg")
    grantAccess(mid, readerUser.getUid, PrivilegeEnum.READ)

    urlOf(modelResource.getModelCoverUrl(mid, Optional.of(readerSession))) shouldBe defined
  }

  // Used to be an unmapped IOException: a 500 on every card render, not one bad request.
  it should "report no cover, not fail, when the stored path no longer resolves" in {
    val mid = newModel(isPublic = true).model.mid
    val version = commitVersionWithCover(mid)
    setCover(mid, s"${version.getName}/cover.jpg")

    // Point the stored cover at a version that never existed.
    getDSLContext
      .update(MODEL)
      .set(MODEL.COVER_IMAGE, "v9 - deleted/cover.jpg")
      .where(MODEL.MID.eq(mid))
      .execute()

    val response = modelResource.getModelCoverUrl(mid, Optional.of(sessionUser))
    response.getStatus shouldEqual 200
    urlOf(response) shouldBe empty

    assertThrows[NotFoundException] {
      modelResource.getModelCover(mid, Optional.of(sessionUser))
    }
  }

  it should "return a null url rather than 404 when no cover image is set" in {
    val mid = newModel(isPublic = true).model.mid

    val response = modelResource.getModelCoverUrl(mid, Optional.of(sessionUser))

    response.getStatus shouldEqual 200
    urlOf(response) shouldBe empty
  }

  it should "forbid a signed-in user with no grant on a private model" in {
    val mid = newModel(isPublic = false).model.mid

    assertThrows[ForbiddenException] {
      modelResource.getModelCoverUrl(mid, Optional.of(strangerSession))
    }
  }

  // ===========================================================================
  // anonymous version browsing
  // ===========================================================================
  "getPublicModelVersionList" should "list versions of a public model without authentication" in {
    val mid = newModel(isPublic = true).model.mid
    val version = commitVersionWithCover(mid)

    modelResource.getPublicModelVersionList(mid).map(_.getMvid) shouldEqual List(version.getMvid)
  }

  it should "return an empty list for a public model with no versions" in {
    modelResource.getPublicModelVersionList(newModel(isPublic = true).model.mid) shouldBe empty
  }

  it should "forbid listing versions of a private model" in {
    val mid = newModel(isPublic = false).model.mid

    assertThrows[ForbiddenException] {
      modelResource.getPublicModelVersionList(mid)
    }
  }

  it should "reject an unknown model id" in {
    assertThrows[NotFoundException] {
      modelResource.getPublicModelVersionList(999999)
    }
  }

  it should "stop listing once the model is unpublished" in {
    val mid = newModel(isPublic = true).model.mid
    commitVersionWithCover(mid)
    modelResource.getPublicModelVersionList(mid) should have size 1

    setPublic(mid, isPublic = false)

    assertThrows[ForbiddenException] {
      modelResource.getPublicModelVersionList(mid)
    }
  }

  "retrievePublicModelVersionRootFileNodes" should "return the file tree of a public model version" in {
    val mid = newModel(isPublic = true).model.mid
    val version = commitVersionWithCover(mid)

    val response = modelResource.retrievePublicModelVersionRootFileNodes(mid, version.getMvid)

    response.fileNodes.map(_.getName) should contain allOf ("cover.jpg", "model.pt")
    response.size shouldEqual 512 + 64
  }

  it should "forbid the file tree of a private model version" in {
    val mid = newModel(isPublic = false).model.mid
    val version = commitVersionWithCover(mid)

    assertThrows[ForbiddenException] {
      modelResource.retrievePublicModelVersionRootFileNodes(mid, version.getMvid)
    }
  }

  it should "reject an unknown version id on a public model" in {
    val mid = newModel(isPublic = true).model.mid

    assertThrows[NotFoundException] {
      modelResource.retrievePublicModelVersionRootFileNodes(mid, 999999)
    }
  }

  it should "agree with the authenticated endpoint on the same version" in {
    val mid = newModel(isPublic = true).model.mid
    val version = commitVersionWithCover(mid)

    val anonymous = modelResource.retrievePublicModelVersionRootFileNodes(mid, version.getMvid)
    val authenticated =
      modelResource.retrieveModelVersionRootFileNodes(mid, version.getMvid, sessionUser)

    anonymous.fileNodes.map(_.getName).sorted shouldEqual
      authenticated.fileNodes.map(_.getName).sorted
    anonymous.size shouldEqual authenticated.size
  }
}
