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

package org.apache.texera.service

import io.dropwizard.core.setup.Environment
import io.dropwizard.testing.{DropwizardTestSupport, ResourceHelpers}
import org.apache.texera.auth.JwtAuth
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.filespace.{UnitFolders, VersionPlace}
import org.apache.texera.service.util.DownloadTokens
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.ByteArrayInputStream
import java.net.URI
import java.net.URLEncoder
import java.net.http.HttpResponse.BodyHandlers
import java.net.http.{HttpClient, HttpRequest, HttpResponse}
import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.{Files, Path}
import java.util.zip.{GZIPInputStream, ZipInputStream}
import scala.jdk.CollectionConverters._
import scala.jdk.OptionConverters._

/**
  * The file service as it answers, without what its start reads from the deployment: its
  * routes, and who may call each, on the database and the file space a spec provides.
  */
class FileServiceRoutesOnly extends FileService {
  override def run(configuration: FileServiceConfiguration, environment: Environment): Unit =
    registerRoutes(configuration, environment)
}

/**
  * What a browser, an agent or a worker gets from the file service over HTTP when it follows a
  * download link: the resource specs call the routes' methods, and what the server makes of an
  * answer (its length, its headers, a redirect, who is let in) shows only here.
  */
class FileServiceHttpSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with MockFileSpace
    with BeforeAndAfterAll {

  private val service = new DropwizardTestSupport[FileServiceConfiguration](
    classOf[FileServiceRoutesOnly],
    ResourceHelpers.resourceFilePath("file-service-http-spec.yaml")
  )
  // A redirect is read, not followed.
  private val http = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build()

  private val owner: User = {
    val user = new User
    user.setName("http_spec_owner")
    user.setEmail("http_spec_owner@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val accented = new String(Character.toChars(0xe9))
  private val named = s"r${accented}sum$accented final.csv"

  // Bytes that tell where in the file they are, and that a compressor would make fewer.
  private val content: Array[Byte] = Array.tabulate(100000)(i => ((i / 100) % 251).toByte)
  private val text: Array[Byte] = ("visits,day\n" + "12,monday\n" * 2000).getBytes(UTF_8)
  private val cover: Array[Byte] = Array.fill(512)(0xff.toByte)

  private var did: Integer = _
  private var publicDid: Integer = _

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    new UserDao(getDSLContext.configuration()).insert(owner)

    did = ResourceFixtures.dataset(
      getDSLContext,
      owner.getUid,
      name = "over-http",
      coverImage = "v1/cover.jpg"
    )
    stageFile(datasetFolders, did, "raw/data.bin", content)
    stageFile(datasetFolders, did, "raw/visits.csv", text)
    stageFile(datasetFolders, did, named, text)
    stageFile(datasetFolders, did, "cover.jpg", cover)
    stageFile(datasetFolders, did, "empty.bin", Array.emptyByteArray)
    publishDatasetVersion(getDSLContext, did, owner.getUid)

    publicDid = ResourceFixtures.dataset(
      getDSLContext,
      owner.getUid,
      name = "over-http-public",
      isPublic = true,
      coverImage = "v1/cover.jpg"
    )
    stageFile(datasetFolders, publicDid, "cover.jpg", cover)
    stageFile(datasetFolders, publicDid, "raw/data.bin", content)
    publishDatasetVersion(getDSLContext, publicDid, owner.getUid)

    service.before()
  }

  override protected def afterAll(): Unit =
    try {
      service.after()
      closeConnectionPool()
    } finally super.afterAll()

  // ---- requests ----

  private def get(path: String, headers: (String, String)*): HttpResponse[Array[Byte]] =
    send("GET", path, headers: _*)

  private def send(
      method: String,
      path: String,
      headers: (String, String)*
  ): HttpResponse[Array[Byte]] = {
    val request = HttpRequest
      .newBuilder(URI.create(s"http://localhost:${service.getLocalPort}$path"))
      .method(method, HttpRequest.BodyPublishers.noBody())
    headers.foreach { case (name, value) => request.header(name, value) }
    http.send(request.build(), BodyHandlers.ofByteArray())
  }

  private def post(
      path: String,
      body: Array[Byte],
      contentType: String,
      headers: (String, String)*
  ): HttpResponse[Array[Byte]] = {
    val request = HttpRequest
      .newBuilder(URI.create(s"http://localhost:${service.getLocalPort}$path"))
      .POST(HttpRequest.BodyPublishers.ofByteArray(body))
      .header("Content-Type", contentType)
    headers.foreach { case (name, value) => request.header(name, value) }
    http.send(request.build(), BodyHandlers.ofByteArray())
  }

  private def header(response: HttpResponse[_], name: String): Option[String] =
    response.headers().firstValue(name).toScala

  private def textOf(response: HttpResponse[Array[Byte]]): String = new String(response.body, UTF_8)

  /** The files under `folder`, each by its path in it. */
  private def filesUnder(folder: Path): Set[String] = {
    val walk = Files.walk(folder)
    try walk
      .iterator()
      .asScala
      .filter(Files.isRegularFile(_))
      .map(file => folder.relativize(file).toString)
      .toSet
    finally walk.close()
  }

  private def loggedIn: (String, String) =
    "Authorization" -> s"Bearer ${JwtAuth.jwtToken(JwtAuth.jwtClaims(owner))}"

  /** The link to a file of version 1 of the private dataset, as the service writes one. */
  private def linkTo(file: String, of: Integer = null): String = {
    val version = VersionPlace("datasets", Option(of).getOrElse(did).intValue, 1)
    s"/api/dataset/download?token=${DownloadTokens.tokenFor(version, file)}"
  }

  private def encoded(text: String): String = URLEncoder.encode(text, UTF_8)

  /** The link in the answer of a route that gives one. */
  private def linkIn(response: HttpResponse[Array[Byte]]): String =
    """presignedUrl":"([^"]+)""".r
      .findFirstMatchIn(textOf(response))
      .map(_.group(1))
      .getOrElse(fail(s"no link in ${textOf(response)}"))

  // ---- a download link ----

  "A download link" should "give the file to whoever holds it, with no login" in {
    val response = get(linkTo("raw/data.bin"))

    response.statusCode shouldBe 200
    response.body shouldBe content
    header(response, "Content-Length") shouldBe Some(content.length.toString)
    header(response, "Content-Type") shouldBe Some("application/octet-stream")
    header(response, "Accept-Ranges") shouldBe Some("bytes")
    header(response, "Content-Disposition") shouldBe
      Some("""attachment; filename="data.bin"; filename*=UTF-8''data.bin""")
    header(response, "X-Content-Type-Options") shouldBe Some("nosniff")
    header(response, "Content-Security-Policy") shouldBe Some("default-src 'none'; sandbox")
    header(response, "Transfer-Encoding") shouldBe None
  }

  it should "give a part of the file to a request for a range of it" in {
    val response = get(linkTo("raw/data.bin"), "Range" -> "bytes=1000-1999")

    response.statusCode shouldBe 206
    response.body shouldBe content.slice(1000, 2000)
    header(response, "Content-Range") shouldBe Some(s"bytes 1000-1999/${content.length}")
    header(response, "Content-Length") shouldBe Some("1000")
    header(response, "Accept-Ranges") shouldBe Some("bytes")
    header(response, "Transfer-Encoding") shouldBe None

    val last = get(linkTo("raw/data.bin"), "Range" -> "bytes=-10")
    last.statusCode shouldBe 206
    last.body shouldBe content.takeRight(10)
    header(last, "Content-Range") shouldBe
      Some(s"bytes ${content.length - 10}-${content.length - 1}/${content.length}")
  }

  it should "refuse a range the file has no byte of, and say how long the file is" in {
    val response = get(linkTo("raw/data.bin"), "Range" -> s"bytes=${content.length}-")

    response.statusCode shouldBe 416
    header(response, "Content-Range") shouldBe Some(s"bytes */${content.length}")
    header(response, "Accept-Ranges") shouldBe Some("bytes")
    // In the service's own words, and not a page of the server's.
    header(response, "Content-Type") shouldBe Some("text/plain")
    textOf(response) shouldBe
      s"The file has ${content.length} bytes, and none of those the request asked for."
  }

  it should "give an empty file, and refuse a range of one" in {
    val whole = get(linkTo("empty.bin"))
    whole.statusCode shouldBe 200
    whole.body shouldBe empty
    header(whole, "Content-Length") shouldBe Some("0")

    val first = get(linkTo("empty.bin"), "Range" -> "bytes=0-99")
    first.statusCode shouldBe 416
    header(first, "Content-Range") shouldBe Some("bytes */0")
  }

  it should "answer a HEAD with the file's length and no body" in {
    val response = send("HEAD", linkTo("raw/data.bin"))

    response.statusCode shouldBe 200
    response.body shouldBe empty
    header(response, "Content-Length") shouldBe Some(content.length.toString)
    header(response, "Accept-Ranges") shouldBe Some("bytes")
  }

  it should "send the bytes as they are stored to a client that takes compressed answers" in {
    // The length is the file's and a range is of the file's own bytes: an answer compressed on
    // its way has neither.
    val whole = get(linkTo("raw/visits.csv"), "Accept-Encoding" -> "gzip")
    whole.statusCode shouldBe 200
    header(whole, "Content-Encoding") shouldBe None
    header(whole, "Content-Length") shouldBe Some(text.length.toString)
    whole.body shouldBe text

    val part =
      get(linkTo("raw/visits.csv"), "Accept-Encoding" -> "gzip", "Range" -> "bytes=0-999")
    part.statusCode shouldBe 206
    header(part, "Content-Encoding") shouldBe None
    header(part, "Content-Length") shouldBe Some("1000")
    part.body shouldBe text.take(1000)
  }

  it should "name a file whose name has other than plain characters" in {
    val response = get(linkTo(named))

    response.statusCode shouldBe 200
    response.body shouldBe text
    header(response, "Content-Disposition") shouldBe Some(
      """attachment; filename="r_sum_ final.csv"; filename*=UTF-8''r%C3%A9sum%C3%A9%20final.csv"""
    )
  }

  it should "say what an image is, and nothing of what a page is" in {
    val image = get(linkTo("cover.jpg"))
    image.statusCode shouldBe 200
    header(image, "Content-Type") shouldBe Some("image/jpeg")
    header(image, "X-Content-Type-Options") shouldBe Some("nosniff")

    header(get(linkTo("raw/visits.csv")), "Content-Type") shouldBe Some("application/octet-stream")
  }

  it should "be refused when its token is not one, with why" in {
    Seq(
      "/api/dataset/download",
      "/api/dataset/download?token=",
      "/api/dataset/download?token=not-a-token",
      // A user's own token is no download token.
      s"/api/dataset/download?token=${JwtAuth.jwtToken(JwtAuth.jwtClaims(owner))}",
      // A dataset's link does not open at the models' route.
      linkTo("raw/data.bin").replace("/api/dataset/", "/api/model/")
    ).foreach { link =>
      withClue(s"$link: ") {
        val response = get(link)
        response.statusCode shouldBe 403
        textOf(response) should include("The download link is not valid, or has run out.")
      }
    }
  }

  it should "be a 404 when the version has no such file" in {
    val response = get(linkTo("raw/another.bin"))

    response.statusCode shouldBe 404
    textOf(response) should include("The file is no longer there.")
  }

  it should "not be followed with a login that is not valid" in {
    // As at every route: a token that is sent and is wrong is never taken for no token.
    val response = get(linkTo("raw/data.bin"), "Authorization" -> "Bearer not-a-token")

    response.statusCode shouldBe 401
  }

  // ---- asking for a link ----

  "Asking for a download link" should "need a login, and give a link that needs none" in {
    val path = encoded(s"/dataset/${owner.getEmail}/over-http/v1/raw/data.bin")
    val route = s"/api/dataset/presign-download?filePath=$path"

    val anonymous = get(route)
    anonymous.statusCode shouldBe 401
    header(anonymous, "WWW-Authenticate") shouldBe Some("Bearer realm=\"texera\"")

    val response = get(route, loggedIn)
    response.statusCode shouldBe 200
    header(response, "Content-Type") shouldBe Some("application/json")
    val link = linkIn(response)
    link should startWith("/api/dataset/download?token=")

    get(link).body shouldBe content
  }

  it should "give a link to a public dataset's file to anyone, and to a private one's to no one" in {
    val ofPublic = encoded(s"/dataset/${owner.getEmail}/over-http-public/v1/raw/data.bin")
    val response = get(s"/api/dataset/public-presign-download?filePath=$ofPublic")
    response.statusCode shouldBe 200
    textOf(response) should include("/api/dataset/download?token=")

    val ofPrivate = encoded(s"/dataset/${owner.getEmail}/over-http/v1/raw/data.bin")
    get(s"/api/dataset/public-presign-download?filePath=$ofPrivate").statusCode shouldBe 403
  }

  // ---- uploading ----

  "A file" should "be read back as it was sent, uploaded in one request or in parts" in {
    val uploads = ResourceFixtures.dataset(getDSLContext, owner.getUid, name = "over-http-upload")
    val whom = s"ownerEmail=${encoded(owner.getEmail)}&datasetName=over-http-upload"
    // A path is encoded by who sends it, and once more as every value of a query is.
    def asPath(path: String): String = encoded(encoded(path))

    // In one request.
    val small = "a,b\n1,2\n".getBytes(UTF_8)
    val inOne = s"/api/dataset/$uploads/upload?filePath=${asPath("in one/a file.csv")}"
    post(inOne, small, "application/octet-stream").statusCode shouldBe 401
    post(inOne, small, "application/octet-stream", loggedIn).statusCode shouldBe 200

    // In two parts: the first of the least size a part that is not the last may have.
    val first = Array.tabulate(5 * 1024 * 1024)(i => (i % 253).toByte)
    val last = Array.tabulate(1000)(i => (i % 7).toByte)
    val file = s"filePath=${asPath("in parts/big.bin")}"
    val begun = post(
      s"/api/dataset/multipart-upload?type=init&$whom&$file" +
        s"&fileSizeBytes=${first.length + last.length}&partSizeBytes=${first.length}",
      Array.emptyByteArray,
      "application/json",
      loggedIn
    )
    withClue(textOf(begun))(begun.statusCode shouldBe 200)
    val part = s"/api/dataset/multipart-upload/part?$whom&$file&partNumber="
    // Out of order: a part goes to its own place in the file.
    post(part + 2, last, "application/octet-stream", loggedIn).statusCode shouldBe 200
    post(part + 1, first, "application/octet-stream", loggedIn).statusCode shouldBe 200
    val finished = post(
      s"/api/dataset/multipart-upload?type=finish&$whom&$file",
      Array.emptyByteArray,
      "application/json",
      loggedIn
    )
    withClue(textOf(finished))(finished.statusCode shouldBe 200)

    stagedBytes(datasetFolders, uploads, "in one/a file.csv").map(_.toSeq) shouldBe Some(
      small.toSeq
    )

    // A version of the two, and each read back through a link.
    val made =
      post(s"/api/dataset/$uploads/version/create", Array.emptyByteArray, "text/plain", loggedIn)
    withClue(textOf(made))(made.statusCode shouldBe 200)
    def read(path: String): Array[Byte] = {
      val logical = encoded(s"/dataset/${owner.getEmail}/over-http-upload/v1/$path")
      val answer = get(s"/api/dataset/presign-download?filePath=$logical", loggedIn)
      withClue(textOf(answer))(answer.statusCode shouldBe 200)
      get(linkIn(answer)).body
    }
    read("in one/a file.csv") shouldBe small
    val big = read("in parts/big.bin")
    big.length shouldBe first.length + last.length
    java.util.Arrays.equals(big, first ++ last) shouldBe true
  }

  // ---- a cover ----

  "A dataset's cover" should "redirect to a link the browser follows where it asked" in {
    val response = get(s"/api/dataset/$publicDid/cover")

    response.statusCode shouldBe 307
    // A path, and not this server's own address: behind a gateway the two differ.
    val location = header(response, "Location").getOrElse(fail("no Location"))
    location should startWith("/api/dataset/download?token=")

    val image = get(location)
    image.statusCode shouldBe 200
    image.body shouldBe cover
    header(image, "Content-Type") shouldBe Some("image/jpeg")
  }

  it should "be given to one who may read the dataset, and to no one else" in {
    get(s"/api/dataset/$did/cover").statusCode shouldBe 403
    get(s"/api/dataset/$did/cover", loggedIn).statusCode shouldBe 307

    val asJson = get(s"/api/dataset/$did/cover-url", loggedIn)
    asJson.statusCode shouldBe 200
    textOf(asJson) should include("""{"url":"/api/dataset/download?token=""")
  }

  // ---- what else is compressed ----

  it should "send a model's file as it is stored too" in {
    val mid = ResourceFixtures.model(getDSLContext, owner.getUid, name = "over-http-model")
    stageFile(modelFolders, mid, "weights.txt", text)
    publishModelVersion(getDSLContext, mid, owner.getUid)
    val link =
      s"/api/model/download?token=${DownloadTokens.tokenFor(VersionPlace("models", mid, 1), "weights.txt")}"

    val response = get(link, "Accept-Encoding" -> "gzip", "Range" -> "bytes=11-20")

    response.statusCode shouldBe 206
    header(response, "Content-Encoding") shouldBe None
    header(response, "Content-Range") shouldBe Some(s"bytes 11-20/${text.length}")
    response.body shouldBe text.slice(11, 21)
  }

  "A version as one zip" should "need a login, and come as the archive it is" in {
    val route = s"/api/dataset/$did/versionZip?dvid=${versionIdOf(did)}"
    get(route).statusCode shouldBe 401

    val response = get(route, loggedIn, "Accept-Encoding" -> "gzip")

    response.statusCode shouldBe 200
    header(response, "Content-Type") shouldBe Some("application/zip")
    // An archive is compressed already.
    header(response, "Content-Encoding") shouldBe None
    val zip = new ZipInputStream(new ByteArrayInputStream(response.body))
    Iterator.continually(zip.getNextEntry).takeWhile(_ != null).map(_.getName).toSet shouldBe
      Set("raw/data.bin", "raw/visits.csv", named, "cover.jpg", "empty.bin")
  }

  "An answer that is no file" should "still be compressed for a client that takes it so" in {
    // The files' route is the exception, not the service.
    val response = get(
      s"/api/dataset/$publicDid/publicVersion/${versionIdOf(publicDid)}/rootFileNodes",
      "Accept-Encoding" -> "gzip"
    )

    response.statusCode shouldBe 200
    header(response, "Content-Encoding") shouldBe Some("gzip")
    new String(
      new GZIPInputStream(new ByteArrayInputStream(response.body)).readAllBytes(),
      UTF_8
    ) should include("data.bin")
  }

  // ---- giving a computing unit files ----

  "The attach route" should "need a login, and give the unit of the user's the files asked for" in {
    val cuid = ResourceFixtures.computingUnit(getDSLContext, owner.getUid, "over-http-unit")
    val units = new UnitFolders(fileSpace)
    units.make(cuid)
    val route = s"/api/attachment/$cuid"
    val asked = s"""{"files": ["datasets/$did/1/raw/visits.csv"]}""".getBytes(UTF_8)

    val anonymous = post(route, asked, "application/json")
    anonymous.statusCode shouldBe 401
    Files.exists(units.folderOf(cuid).resolve("datasets")) shouldBe false

    val response = post(route, asked, "application/json", loggedIn)

    response.statusCode shouldBe 204
    response.body shouldBe empty
    Files.readAllBytes(
      units.folderOf(cuid).resolve(s"datasets/$did/1/raw/visits.csv")
    ) shouldBe text
  }

  it should "give the unit a version whole, beside the files asked for of another" in {
    val cuid = ResourceFixtures.computingUnit(getDSLContext, owner.getUid, "over-http-unit-3")
    val units = new UnitFolders(fileSpace)
    units.make(cuid)
    val mid = ResourceFixtures.model(getDSLContext, owner.getUid, name = "over-http-whole")
    stageFile(modelFolders, mid, "weights.txt", text)
    stageFile(modelFolders, mid, "labels/classes.txt", cover)
    publishModelVersion(getDSLContext, mid, owner.getUid)
    val asked =
      s"""{"files": ["datasets/$did/1/raw/visits.csv"], "versions": ["models/$mid/1"]}"""

    val response =
      post(s"/api/attachment/$cuid", asked.getBytes(UTF_8), "application/json", loggedIn)

    response.statusCode shouldBe 204
    val folder = units.folderOf(cuid)
    // Every file of the model's version, in its folders, and the version's files alone.
    val model = folder.resolve(s"models/$mid/1")
    filesUnder(model) shouldBe Set("weights.txt", "labels/classes.txt")
    Files.readAllBytes(model.resolve("weights.txt")) shouldBe text
    Files.readAllBytes(model.resolve("labels/classes.txt")) shouldBe cover
    // Of the dataset's version, the one file asked for.
    filesUnder(folder.resolve(s"datasets/$did/1")) shouldBe Set("raw/visits.csv")

    // A request may name versions alone.
    val only = post(
      s"/api/attachment/$cuid",
      s"""{"versions": ["datasets/$did/1"]}""".getBytes(UTF_8),
      "application/json",
      loggedIn
    )
    only.statusCode shouldBe 204
    filesUnder(folder.resolve(s"datasets/$did/1")) shouldBe
      Set("raw/data.bin", "raw/visits.csv", named, "cover.jpg", "empty.bin")
  }

  it should "say why it gives nothing" in {
    val cuid = ResourceFixtures.computingUnit(getDSLContext, owner.getUid, "over-http-unit-2")
    new UnitFolders(fileSpace).make(cuid)
    def answerTo(route: String, body: String): HttpResponse[Array[Byte]] =
      post(route, body.getBytes(UTF_8), "application/json", loggedIn)

    val noPlace = answerTo(s"/api/attachment/$cuid", """{"files": ["../../etc/passwd"]}""")
    noPlace.statusCode shouldBe 400
    textOf(noPlace) should include("is not the place of a file")

    val noList = answerTo(s"/api/attachment/$cuid", "{}")
    noList.statusCode shouldBe 400
    textOf(noList) should include("names nothing to attach")

    // A version is named by its place, whole: not by a dataset, and not by a file of one.
    Seq(s"datasets/$did", s"datasets/$did/1/raw/visits.csv", "../../etc").foreach { place =>
      val noVersionPlace = answerTo(s"/api/attachment/$cuid", s"""{"versions": ["$place"]}""")
      withClue(place) {
        noVersionPlace.statusCode shouldBe 400
        textOf(noVersionPlace) should include("is not the place of a version")
      }
    }

    val noWholeVersion =
      answerTo(s"/api/attachment/$cuid", s"""{"versions": ["datasets/$did/9"]}""")
    noWholeVersion.statusCode shouldBe 403
    textOf(noWholeVersion) should include(
      s"Version 9 of dataset $did is not there, or you may not read it."
    )

    val noUnit =
      answerTo("/api/attachment/987654", s"""{"files": ["datasets/$did/1/raw/visits.csv"]}""")
    noUnit.statusCode shouldBe 403
    textOf(noUnit) should include("You may not run workflows on computing unit 987654.")

    val noVersion =
      answerTo(s"/api/attachment/$cuid", s"""{"files": ["datasets/$did/9/raw/visits.csv"]}""")
    noVersion.statusCode shouldBe 403
    textOf(noVersion) should include(
      s"Version 9 of dataset $did is not there, or you may not read it."
    )

    val noFile =
      answerTo(s"/api/attachment/$cuid", s"""{"files": ["datasets/$did/1/raw/nope.csv"]}""")
    noFile.statusCode shouldBe 404
    textOf(noFile) should include("nope.csv")

    // What is no unit's id is no route.
    answerTo("/api/attachment/abc", """{"files": []}""").statusCode shouldBe 404
  }

  private def versionIdOf(dataset: Integer): Integer = {
    import org.apache.texera.dao.jooq.generated.tables.DatasetVersion.DATASET_VERSION
    getDSLContext
      .select(DATASET_VERSION.DVID)
      .from(DATASET_VERSION)
      .where(DATASET_VERSION.DID.eq(dataset))
      .fetchOne(DATASET_VERSION.DVID)
  }
}
