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
import jakarta.ws.rs.core._
import org.apache.texera.auth.{JwtAuth, SessionUser}
import org.apache.texera.dao.ResourceFixtures
import org.apache.texera.dao.jooq.generated.tables.ModelVersion.MODEL_VERSION
import org.apache.texera.dao.jooq.generated.tables.pojos.{ModelVersion, User}
import org.apache.texera.filespace.VersionPlace
import org.apache.texera.service.util.DownloadTokens

import java.io.ByteArrayOutputStream
import java.util.zip.ZipInputStream

// Covers the model download surface: the links to single files (which
// ModelFileDocument also depends on), the route the links lead to, and the version zip.
class ModelDownloadResourceSpec extends ModelResourceTestSupport("model_download_owner") {

  private val strangerUser: User = mkUser("model_download_stranger")
  override protected def extraUsers: Seq[User] = Seq(strangerUser)

  lazy val strangerSession = new SessionUser(strangerUser)

  // ---------- helpers ----------
  private def newModel(
      isPublic: Boolean = false,
      isDownloadable: Boolean = true
  ): ModelResource.DashboardModel =
    createModelFixture(
      uniqueName("dl-model"),
      "for download tests",
      isPublic = isPublic,
      isDownloadable = isDownloadable
    )

  /** Creates a model holding one file in its first version, returning it with the version. */
  private def modelWithCommittedFile(
      path: String = "model.pt",
      bytes: Array[Byte] = Array.fill[Byte](1024)(0x7),
      isPublic: Boolean = false,
      isDownloadable: Boolean = true
  ): (ModelResource.DashboardModel, ModelVersion) = {
    val model = newModel(isPublic, isDownloadable)
    upload(model.model.mid, path, bytes)
    val version = modelResource.createModelVersion("v", model.model.mid, sessionUser)
    (model, version.modelVersion)
  }

  /** The logical path of a file of a version of a model, as a client names one. */
  private def logicalPath(
      model: ModelResource.DashboardModel,
      version: ModelVersion,
      file: String
  ): String = s"/model/${ownerUser.getEmail}/${model.model.name}/${version.getName}/$file"

  private val DownloadLink = "/api/model/download?token="

  /** The link a presign route answered with. */
  private def linkIn(response: Response): String = {
    response.getStatus shouldEqual 200
    val link = response.getEntity.asInstanceOf[Map[String, String]]("presignedUrl")
    link should startWith(DownloadLink)
    link
  }

  /** A link to a file of a version of a model, as the owner is given one. */
  private def linkTo(
      model: ModelResource.DashboardModel,
      version: ModelVersion,
      file: String
  ): String =
    linkIn(modelResource.getPresignedUrl(urlEnc(logicalPath(model, version, file)), sessionUser))

  /** What a link leads to, as the route it names answers: all of the file, or a range. */
  private def follow(link: String, range: String = null): Response =
    modelResource.downloadFile(link.stripPrefix(DownloadLink), range)

  /** What a response streams, read to its end. */
  private def bodyOf(response: Response): Array[Byte] = {
    val buffer = new ByteArrayOutputStream()
    response.getEntity.asInstanceOf[StreamingOutput].write(buffer)
    buffer.toByteArray
  }

  // ===========================================================================
  // presign-download
  // ===========================================================================
  "getPresignedUrl" should "return a link that serves the file's bytes" in {
    val bytes = Array.tabulate[Byte](1024)(i => (i % 251).toByte)
    val (model, version) = modelWithCommittedFile(bytes = bytes)

    val response =
      modelResource.getPresignedUrl(urlEnc(logicalPath(model, version, "model.pt")), sessionUser)

    // The link leads to this service's own route, with a token in place of the caller's: it
    // says neither who asked nor where the file is, and following it yields what was uploaded.
    val link = linkIn(response)
    link should not include model.model.name
    link should not include "model.pt"
    bodyOf(follow(link)) shouldEqual bytes
  }

  it should "refuse a caller with no access to the model" in {
    val (model, version) = modelWithCommittedFile()

    assertThrows[ForbiddenException] {
      modelResource.getPresignedUrl(
        urlEnc(logicalPath(model, version, "model.pt")),
        strangerSession
      )
    }
  }

  it should "answer 404 for a model, a version or a file that is not there" in {
    val (model, version) = modelWithCommittedFile(path = "weights/model.pt")
    val inNoModel = s"/model/${ownerUser.getEmail}/model-does-not-exist/v1/model.pt"
    val inNoVersion = logicalPath(model, version, "weights/model.pt")
      .replace(s"/${version.getName}/", "/v9 - nope/")

    Seq(
      inNoModel,
      inNoVersion,
      logicalPath(model, version, "weights/missing.pt"),
      // A folder of the version is no file of it.
      logicalPath(model, version, "weights"),
      // Nor is the version itself.
      s"/model/${ownerUser.getEmail}/${model.model.name}/${version.getName}"
    ).foreach { path =>
      withClue(s"'$path': ") {
        assertThrows[NotFoundException] {
          modelResource.getPresignedUrl(urlEnc(path), sessionUser)
        }
      }
    }
  }

  it should "refuse a path that names a file of a dataset" in {
    val name = uniqueName("dl-dataset")
    val did = ResourceFixtures.dataset(getDSLContext, ownerUser.getUid, name = name)
    stageFile(datasetFolders, did, "data.csv", Array.fill[Byte](8)(0x1))
    val version = publishDatasetVersion(getDSLContext, did, ownerUser.getUid)

    assertThrows[ForbiddenException] {
      modelResource.getPresignedUrl(
        urlEnc(s"/dataset/${ownerUser.getEmail}/$name/${version.getName}/data.csv"),
        sessionUser
      )
    }
  }

  it should "reject a request that names no file" in {
    Seq(null, "").foreach { path =>
      assertThrows[BadRequestException](modelResource.getPresignedUrl(path, sessionUser))
    }
  }

  "getPresignedUrlWithS3" should "resolve the same file as the non-S3 variant" in {
    val bytes = Array.tabulate[Byte](64)(i => i.toByte)
    val (model, version) = modelWithCommittedFile(bytes = bytes)

    val response = modelResource.getPresignedUrlWithS3(
      urlEnc(logicalPath(model, version, "model.pt")),
      sessionUser
    )

    bodyOf(follow(linkIn(response))) shouldEqual bytes
  }

  "getPublicPresignedUrl" should "serve a file of a public model to an anonymous caller" in {
    val bytes = Array.tabulate[Byte](64)(i => (63 - i).toByte)
    val (model, version) = modelWithCommittedFile(bytes = bytes, isPublic = true)

    val response =
      modelResource.getPublicPresignedUrl(urlEnc(logicalPath(model, version, "model.pt")))

    bodyOf(follow(linkIn(response))) shouldEqual bytes
  }

  it should "refuse a file of a private model to an anonymous caller" in {
    val (model, version) = modelWithCommittedFile(isPublic = false)

    assertThrows[ForbiddenException] {
      modelResource.getPublicPresignedUrl(urlEnc(logicalPath(model, version, "model.pt")))
    }
    assertThrows[ForbiddenException] {
      modelResource.getPublicPresignedUrlWithS3(urlEnc(logicalPath(model, version, "model.pt")))
    }
  }

  // ===========================================================================
  // download: the route a link leads to
  // ===========================================================================
  "downloadFile" should "answer the whole file, as bytes to save under the file's name" in {
    val bytes = Array.tabulate[Byte](1024)(i => (i % 251).toByte)
    val (model, version) = modelWithCommittedFile(path = "weights/model.pt", bytes = bytes)

    val response = follow(linkTo(model, version, "weights/model.pt"))

    response.getStatus shouldEqual 200
    bodyOf(response) shouldEqual bytes
    response.getMediaType.toString shouldBe "application/octet-stream"
    response.getHeaderString("Content-Length") shouldBe "1024"
    response.getHeaderString("Accept-Ranges") shouldBe "bytes"
    response.getHeaderString("Content-Range") shouldBe null
    response.getHeaderString("Content-Disposition") shouldBe
      """attachment; filename="model.pt"; filename*=UTF-8''model.pt"""
    // The file comes from the origin of the app: a browser is told to run nothing of it.
    response.getHeaderString("X-Content-Type-Options") shouldBe "nosniff"
    response.getHeaderString("Content-Security-Policy") shouldBe "default-src 'none'; sandbox"
  }

  it should "answer the part of the file that a Range header asks for" in {
    val bytes = Array.tabulate[Byte](1000)(i => (i % 251).toByte)
    val (model, version) = modelWithCommittedFile(bytes = bytes)
    val link = linkTo(model, version, "model.pt")

    Seq(
      ("bytes=0-99", 0, 99),
      ("bytes=100-", 100, 999),
      ("bytes=-10", 990, 999),
      // More than the file has: what it has.
      ("bytes=990-2000", 990, 999),
      ("bytes=-5000", 0, 999),
      ("bytes=0-0", 0, 0),
      ("bytes=999-999", 999, 999),
      (" bytes=10-19 ", 10, 19)
    ).foreach {
      case (range, first, last) =>
        withClue(s"'$range': ") {
          val response = follow(link, range)
          response.getStatus shouldEqual 206
          bodyOf(response) shouldEqual bytes.slice(first, last + 1)
          response.getHeaderString("Content-Range") shouldBe s"bytes $first-$last/1000"
          response.getHeaderString("Content-Length") shouldBe (last - first + 1).toString
          response.getHeaderString("Accept-Ranges") shouldBe "bytes"
          response.getHeaderString("X-Content-Type-Options") shouldBe "nosniff"
        }
    }
  }

  it should "answer 416 for a range of which the file has no byte" in {
    val (model, version) = modelWithCommittedFile(bytes = Array.fill[Byte](1000)(0x7))
    val link = linkTo(model, version, "model.pt")

    Seq("bytes=1000-", "bytes=1000-1001", "bytes=5000-6000", "bytes=-0").foreach { range =>
      withClue(s"'$range': ") {
        val response = follow(link, range)
        response.getStatus shouldEqual 416
        response.getHeaderString("Content-Range") shouldBe "bytes */1000"
        // No byte of the file, and words of its own (FileServiceHttpSpec has why).
        response.getEntity shouldBe "The file has 1000 bytes, and none of those the request asked for."
        response.getMediaType.toString shouldBe "text/plain"
      }
    }
  }

  it should "answer the whole file for a Range header it does not answer in parts" in {
    val bytes = Array.tabulate[Byte](1000)(i => (i % 251).toByte)
    val (model, version) = modelWithCommittedFile(bytes = bytes)
    val link = linkTo(model, version, "model.pt")

    Seq("", "items=0-1", "bytes=0-1,5-6", "bytes=5-1", "bytes=a-b", "bytes=", "bytes=-", "0-99")
      .foreach { range =>
        withClue(s"'$range': ") {
          val response = follow(link, range)
          response.getStatus shouldEqual 200
          bodyOf(response) shouldEqual bytes
          response.getHeaderString("Content-Range") shouldBe null
        }
      }
  }

  it should "answer an empty file with no byte, and a range of one with 416" in {
    val model = newModel()
    upload(model.model.mid, "empty.bin", Array.emptyByteArray)
    val version = modelResource.createModelVersion("", model.model.mid, sessionUser).modelVersion
    val link = linkTo(model, version, "empty.bin")

    val whole = follow(link)
    whole.getStatus shouldEqual 200
    bodyOf(whole) shouldBe empty
    whole.getHeaderString("Content-Length") shouldBe "0"
    follow(link, "bytes=0-").getStatus shouldEqual 416
    follow(link, "bytes=-1").getStatus shouldEqual 416
  }

  it should "serve what a page shows as what it is, and whatever else as bytes to save" in {
    val model = newModel()
    val served = Seq(
      "cover.PNG" -> "image/png",
      "photos/cat.jpeg" -> "image/jpeg",
      "clip.mp4" -> "video/mp4",
      "sound.mp3" -> "audio/mpeg",
      // What a browser would run as a page of the app's own origin goes out as bytes.
      "page.html" -> "application/octet-stream",
      "drawing.svg" -> "application/octet-stream",
      "script.js" -> "application/octet-stream",
      "report.pdf" -> "application/octet-stream",
      "no-extension" -> "application/octet-stream",
      "ends-with-a-dot." -> "application/octet-stream"
    )
    served.foreach { case (path, _) => upload(model.model.mid, path, Array.fill[Byte](4)(0x1)) }
    val version = modelResource.createModelVersion("", model.model.mid, sessionUser).modelVersion

    served.foreach {
      case (path, mediaType) =>
        withClue(s"'$path': ") {
          val response = follow(linkTo(model, version, path))
          response.getMediaType.toString shouldBe mediaType
          response.getHeaderString("Content-Disposition") should startWith("attachment; ")
          response.getHeaderString("X-Content-Type-Options") shouldBe "nosniff"
        }
    }
  }

  it should "name the file in the answer, whatever characters its name has" in {
    val accented = new String(Character.toChars(0xe9))
    val name = "r" + accented + "sum" + accented + " \"final\".csv"
    val model = newModel()
    upload(model.model.mid, s"reports/$name", Array.fill[Byte](4)(0x1))
    val version = modelResource.createModelVersion("", model.model.mid, sessionUser).modelVersion

    val response = follow(linkTo(model, version, s"reports/$name"))

    response.getStatus shouldEqual 200
    // A plain name for a client that reads no other, and the name itself as RFC 5987 writes one.
    response.getHeaderString("Content-Disposition") shouldBe
      "attachment; filename=\"r_sum_ _final_.csv\"; " +
        "filename*=UTF-8''r%C3%A9sum%C3%A9%20%22final%22.csv"
  }

  it should "refuse a token that is no download link's" in {
    val (model, version) = modelWithCommittedFile()
    val place = VersionPlace("models", model.model.mid, version.getVno)
    val good = DownloadTokens.tokenFor(place, "model.pt")
    modelResource.downloadFile(good, null).getStatus shouldEqual 200

    Seq(
      "none" -> null,
      "an empty one" -> "",
      "no token at all" -> "not-a-token",
      "one that was changed" -> (good.dropRight(4) + "AAAA"),
      "one that has run out" -> DownloadTokens.tokenFor(place, "model.pt", lifetimeMinutes = -1f),
      // What lets a user in lets no one download: a link is not a session.
      "a user's own" -> JwtAuth.jwtToken(JwtAuth.jwtClaims(ownerUser))
    ).foreach {
      case (what, token) =>
        withClue(s"$what: ") {
          val refused = intercept[ForbiddenException](modelResource.downloadFile(token, null))
          refused.getMessage shouldBe "The download link is not valid, or has run out."
        }
    }
  }

  it should "refuse a link to a file of a dataset" in {
    val did = ResourceFixtures.dataset(getDSLContext, ownerUser.getUid, name = uniqueName("dl"))
    stageFile(datasetFolders, did, "data.csv", Array.fill[Byte](8)(0x1))
    val version = publishDatasetVersion(getDSLContext, did, ownerUser.getUid)
    val ofADataset =
      DownloadTokens.tokenFor(VersionPlace("datasets", did, version.getVno), "data.csv")

    // The dataset's own route answers it, and the model's does not.
    new DatasetResource().downloadFile(ofADataset, null).getStatus shouldEqual 200
    assertThrows[ForbiddenException](modelResource.downloadFile(ofADataset, null))
  }

  it should "answer 404 for a file the version does not have, though a token names it" in {
    val (model, version) = modelWithCommittedFile(path = "weights/model.pt")
    val place = VersionPlace("models", model.model.mid, version.getVno)

    Seq("missing.pt", "weights").foreach { path =>
      withClue(s"'$path': ") {
        assertThrows[NotFoundException] {
          modelResource.downloadFile(DownloadTokens.tokenFor(place, path), null)
        }
      }
    }
    assertThrows[NotFoundException] {
      modelResource.downloadFile(
        DownloadTokens.tokenFor(place.copy(version = version.getVno + 1), "weights/model.pt"),
        null
      )
    }
  }

  it should "answer 404 once the model is deleted, though the link has not run out" in {
    val (model, version) = modelWithCommittedFile()
    val link = linkTo(model, version, "model.pt")
    follow(link).getStatus shouldEqual 200

    modelResource.deleteModel(model.model.mid, sessionUser).getStatus shouldEqual 200

    val gone = intercept[NotFoundException](follow(link))
    gone.getMessage shouldBe "The file is no longer there."
  }

  it should "answer 404 for a version that no row names, though its folder is there" in {
    val (model, version) = modelWithCommittedFile()
    val link = linkTo(model, version, "model.pt")
    // The row is what makes a version exist: without it the folder is a leftover.
    getDSLContext.deleteFrom(MODEL_VERSION).where(MODEL_VERSION.MVID.eq(version.getMvid)).execute()
    java.nio.file.Files.isRegularFile(
      modelFolders.fileOf(model.model.mid, version.getVno, "model.pt")
    ) shouldBe true

    assertThrows[NotFoundException](follow(link))
  }

  // ===========================================================================
  // versionZip
  // ===========================================================================
  "getModelVersionZip" should "stream a zip holding every file of the version" in {
    val model = newModel()
    val mid = model.model.mid
    upload(mid, "model.pt", Array.fill[Byte](512)(0x1))
    upload(mid, "tokenizer/vocab.txt", Array.fill[Byte](64)(0x2))
    val version = modelResource.createModelVersion("v1", mid, sessionUser)

    val response =
      modelResource.getModelVersionZip(mid, version.modelVersion.getMvid, null, sessionUser)

    response.getStatus shouldEqual 200
    response.getHeaderString("Content-Disposition") should include(".zip")

    val buffer = new ByteArrayOutputStream()
    response.getEntity.asInstanceOf[StreamingOutput].write(buffer)

    val zip = new ZipInputStream(new java.io.ByteArrayInputStream(buffer.toByteArray))
    val entries = Iterator
      .continually(zip.getNextEntry)
      .takeWhile(_ != null)
      .map(_.getName)
      .toList
    zip.close()

    entries should contain allOf ("model.pt", "tokenizer/vocab.txt")
  }

  it should "accept latest=true instead of an explicit version id" in {
    val (model, _) = modelWithCommittedFile()

    modelResource
      .getModelVersionZip(model.model.mid, null, java.lang.Boolean.TRUE, sessionUser)
      .getStatus shouldEqual 200
  }

  it should "reject being given both a version id and latest=true" in {
    val (model, version) = modelWithCommittedFile()

    assertThrows[BadRequestException] {
      modelResource.getModelVersionZip(
        model.model.mid,
        version.getMvid,
        java.lang.Boolean.TRUE,
        sessionUser
      )
    }
  }

  it should "reject being given neither a version id nor latest=true" in {
    val (model, _) = modelWithCommittedFile()

    assertThrows[BadRequestException] {
      modelResource.getModelVersionZip(model.model.mid, null, null, sessionUser)
    }
  }

  it should "report not-found for a version whose files were all deleted" in {
    // Deleting the only file is itself a staged change, so a genuinely empty
    // version can be committed — the zip of it has nothing to stream.
    val model = newModel()
    val mid = model.model.mid
    upload(mid, "only.pt", Array.fill[Byte](64)(0x1))
    modelResource.createModelVersion("v1", mid, sessionUser)
    modelResource.deleteModelFile(mid, urlEnc("only.pt"), sessionUser).getStatus shouldEqual 200
    val emptyVersion = modelResource.createModelVersion("v2-empty", mid, sessionUser)

    val response =
      modelResource.getModelVersionZip(mid, emptyVersion.modelVersion.getMvid, null, sessionUser)

    response.getStatus shouldEqual Response.Status.NOT_FOUND.getStatusCode
  }

  it should "report not-found for a model that has no version yet" in {
    val model = newModel()

    assertThrows[NotFoundException] {
      modelResource.getModelVersionZip(
        model.model.mid,
        null,
        java.lang.Boolean.TRUE,
        sessionUser
      )
    }
  }

  it should "refuse a caller with no access to the model" in {
    val (model, _) = modelWithCommittedFile()

    assertThrows[ForbiddenException] {
      modelResource.getModelVersionZip(
        model.model.mid,
        null,
        java.lang.Boolean.TRUE,
        strangerSession
      )
    }
  }

  it should "refuse a non-owner when the model is not downloadable" in {
    // readable because it is public, but the owner disabled downloads
    val (model, _) = modelWithCommittedFile(isPublic = true, isDownloadable = false)

    assertThrows[ForbiddenException] {
      modelResource.getModelVersionZip(
        model.model.mid,
        null,
        java.lang.Boolean.TRUE,
        strangerSession
      )
    }
  }

  it should "reject latest=false instead of treating it as latest" in {
    val (model, _) = modelWithCommittedFile()

    assertThrows[BadRequestException] {
      modelResource.getModelVersionZip(
        model.model.mid,
        null,
        java.lang.Boolean.FALSE,
        sessionUser
      )
    }
  }

  it should "still let the owner download a model that is not downloadable" in {
    val (model, _) = modelWithCommittedFile(isPublic = false, isDownloadable = false)

    modelResource
      .getModelVersionZip(model.model.mid, null, java.lang.Boolean.TRUE, sessionUser)
      .getStatus shouldEqual 200
  }
}
