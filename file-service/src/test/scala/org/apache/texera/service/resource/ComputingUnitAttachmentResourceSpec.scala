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

import com.fasterxml.jackson.module.scala.DefaultScalaModule
import io.dropwizard.jackson.Jackson
import jakarta.annotation.security.{PermitAll, RolesAllowed}
import jakarta.ws.rs.{BadRequestException, ForbiddenException, HttpMethod, POST, Path => RoutePath}
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.jooq.generated.enums.UserRoleEnum
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.filespace.UnitFolders
import org.apache.texera.service.MockFileSpace
import org.apache.texera.service.resource.ComputingUnitAttachmentResource.AttachRequest
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.nio.charset.StandardCharsets.UTF_8
import java.nio.file.Files

/**
  * Spec for [[ComputingUnitAttachmentResource]]: the route that gives a computing unit files of
  * datasets and of models, and whole versions of them, as the Dashboard service calls it for a
  * run's user. What may be given, and to whom, is
  * [[org.apache.texera.service.util.UnitAttachmentsSpec]]'s.
  */
class ComputingUnitAttachmentResourceSpec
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

  private val owner = user("attach_route_owner")
  private val stranger = user("attach_route_stranger")
  private lazy val resource = new ComputingUnitAttachmentResource()

  private var did: Int = _
  private var cuid: Int = _

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(getDSLContext.configuration())
    Seq(owner, stranger).foreach(users.insert)
    did = ResourceFixtures.dataset(getDSLContext, owner.getUid, "attached-by-route")
    stageFile(datasetFolders, did, "raw/visits.csv", "visits".getBytes(UTF_8))
    stageFile(datasetFolders, did, "raw/labs.csv", "labs".getBytes(UTF_8))
    publishDatasetVersion(getDSLContext, did, owner.getUid)
    cuid = ResourceFixtures.computingUnit(getDSLContext, owner.getUid, "unit-of-route")
    new UnitFolders(fileSpace).make(cuid)
  }

  override protected def afterAll(): Unit =
    try shutdownDB()
    finally super.afterAll()

  private def inUnit(file: String): java.nio.file.Path =
    new UnitFolders(fileSpace).folderOf(cuid).resolve(s"datasets/$did/1/raw/$file")

  // A request as the service reads its body: with Dropwizard's mapper and the module the
  // service registers in it (`FileService.initialize`).
  private def read(body: String): AttachRequest =
    Jackson
      .newObjectMapper()
      .registerModule(DefaultScalaModule)
      .readValue(body, classOf[AttachRequest])

  "The attach route" should "give the unit the files a request names, and answer 204" in {
    val answer =
      resource.attach(
        cuid,
        read(s"""{"files": ["datasets/$did/1/raw/visits.csv"]}"""),
        new SessionUser(owner)
      )

    answer.getStatus shouldBe 204
    answer.hasEntity shouldBe false
    new String(Files.readAllBytes(inUnit("visits.csv")), UTF_8) shouldBe "visits"
    // A file, not its version.
    Files.exists(inUnit("labs.csv")) shouldBe false
  }

  it should "give the unit all of the versions a request names, with or without files beside them" in {
    val answer =
      resource.attach(
        cuid,
        read(s"""{"versions": ["datasets/$did/1"]}"""),
        new SessionUser(owner)
      )

    answer.getStatus shouldBe 204
    new String(Files.readAllBytes(inUnit("labs.csv")), UTF_8) shouldBe "labs"
    resource
      .attach(
        cuid,
        read(s"""{"files": ["datasets/$did/1/raw/visits.csv"], "versions": ["datasets/$did/1"]}"""),
        new SessionUser(owner)
      )
      .getStatus shouldBe 204
    // Lists that name nothing give nothing, to one who may run on the unit.
    resource
      .attach(cuid, read("""{"files": [], "versions": []}"""), new SessionUser(owner))
      .getStatus shouldBe 204
  }

  it should "act for the user the request is of" in {
    for (
      asked <- Seq(
        AttachRequest(List(s"datasets/$did/1/raw/visits.csv"), null),
        AttachRequest(null, List(s"datasets/$did/1"))
      )
    )
      intercept[ForbiddenException](resource.attach(cuid, asked, new SessionUser(stranger)))
  }

  it should "refuse a request that names neither files nor versions" in {
    for (wrong <- Seq(null, AttachRequest(null, null), read("{}"), read("""{"file": ["a"]}""")))
      intercept[BadRequestException](
        resource.attach(cuid, wrong, new SessionUser(owner))
      ).getMessage should
        include("names nothing to attach")
  }

  it should "refuse what is no place of a file or of a version with 400" in {
    intercept[BadRequestException] {
      resource.attach(
        cuid,
        read(s"""{"versions": ["datasets/$did/1/raw/visits.csv"]}"""),
        new SessionUser(owner)
      )
    }.getMessage should include("is not the place of a version")
    intercept[BadRequestException] {
      resource.attach(cuid, read(s"""{"files": ["datasets/$did/1"]}"""), new SessionUser(owner))
    }.getMessage should include("is not the place of a file")
  }

  it should "be a POST of the unit's id, for a user who is logged in" in {
    val route = classOf[ComputingUnitAttachmentResource]
    route.getAnnotation(classOf[RoutePath]).value shouldBe "/attachment"
    route.getAnnotation(classOf[RolesAllowed]).value should contain theSameElementsAs
      Seq("REGULAR", "ADMIN")
    val endpoints = route.getMethods.toSeq
      .filter(_.getAnnotations.exists(_.annotationType.isAnnotationPresent(classOf[HttpMethod])))
    endpoints.map(_.getName) shouldBe Seq("attach")
    endpoints.head.getAnnotation(classOf[POST]) should not be null
    endpoints.head.getAnnotation(classOf[RoutePath]).value shouldBe "/{cuid}"
    endpoints.head.getAnnotation(classOf[PermitAll]) shouldBe null
  }
}
