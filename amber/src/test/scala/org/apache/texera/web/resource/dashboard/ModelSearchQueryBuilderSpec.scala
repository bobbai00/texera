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

package org.apache.texera.web.resource.dashboard

import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.AccessLevel
import org.apache.texera.web.resource.dashboard.DashboardResource.SearchQueryParams
import org.apache.texera.web.resource.dashboard.user.model.ModelResource.DashboardModel
import org.scalatest.{BeforeAndAfterAll, OptionValues}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import scala.jdk.CollectionConverters._

/**
  * `ModelSearchQueryBuilder` is a projection over the shared query logic, so this suite pins what
  * is model-specific: the columns each schema slot carries, that the access rule is asked about
  * the caller's models, and the id list the filter comes from. The filters and the hydration are
  * covered once, in `DatasetSearchQueryBuilderSpec`; the rows the access rule lists a viewer, in
  * `VersionedResourceTablesSpec`.
  *
  * Who is listed which model, at which level, is asked of the database; the rest is rendered and
  * never executed. Keyword assertions stay on the tokens and the
  * `coalesce(...) || ' ' || coalesce(...)` expression, which `FulltextSearchQueryUtils` builds
  * before its pgroonga/tsvector branch — an assertion on either arm would depend on which suites
  * ran earlier in the JVM. An entry is sized by lakeFS, so the tests that read entries serve a
  * repository with `LakeFSRepositoryStub`, and cancel, or skip their entry checks, when the stub
  * cannot hold the port (see `DatasetSearchQueryBuilderSpec`).
  */
class ModelSearchQueryBuilderSpec
    extends AnyFlatSpec
    with Matchers
    with OptionValues
    with BeforeAndAfterAll
    with MockTexeraDB {

  // A signed-in caller who owns nothing and with whom nothing is shared.
  private val callerUid: Integer = Integer.valueOf(9201)
  // The owner of the models, and a user the private one is shared with at READ.
  private val ownerUid: Integer = Integer.valueOf(9202)
  private val otherUid: Integer = Integer.valueOf(9203)

  private val sizedRepo = "texera-md-sized"
  private val lakefs = new LakeFSRepositoryStub(Map(sizedRepo -> Seq(10L, 32L)))

  // The owner's public model, whose repository the stub sizes, and their private one, shared
  // with `otherUid` at READ.
  private var publicMid: Integer = _
  private var privateMid: Integer = _

  private def user(uid: Integer, name: String): User = {
    val user = new User
    user.setUid(uid)
    user.setName(name)
    user.setEmail(s"$name@mail.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    new UserDao(getDSLContext.configuration()).insert(
      user(callerUid, "model_search_caller"),
      user(ownerUid, "model_search_owner"),
      user(otherUid, "model_search_other")
    )
    publicMid = ResourceFixtures.model(
      getDSLContext,
      ownerUid,
      "public_model",
      description = "description of public_model",
      isPublic = true,
      // Away from the column's default, so a slot that reads no column cannot match it.
      isDownloadable = false,
      repositoryName = sizedRepo,
      coverImage = "public_model.png",
      framework = "PyTorch",
      format = "safetensors"
    )
    privateMid = ResourceFixtures.model(
      getDSLContext,
      ownerUid,
      "private_model",
      repositoryName = "md-private"
    )
    ResourceFixtures.share(getDSLContext, privateMid, otherUid, PrivilegeEnum.READ)

    lakefs.start()
  }

  override protected def afterAll(): Unit = {
    try lakefs.stop()
    finally shutdownDB()
  }

  private def params(keywords: String*): SearchQueryParams =
    SearchQueryParams(keywords = keywords.toList.asJava)

  private def sqlFor(
      uid: Integer,
      includePublic: Boolean,
      p: SearchQueryParams = params()
  ): String =
    getDSLContext
      .renderInlined(ModelSearchQueryBuilder.constructQuery(uid, p, includePublic))
      .toLowerCase
      .replace("\"", "")

  /** The models a search lists `uid`, each with the level the caller is listed it at. */
  private def listedFor(uid: Integer, includePublic: Boolean): Map[Integer, AccessLevel] =
    ModelSearchQueryBuilder
      .constructQuery(uid, params(), includePublic)
      .fetch()
      .asScala
      .map(row =>
        row.get("versioned_resource_id", classOf[Integer]) ->
          AccessLevel.ofRank(row.get("access_level", classOf[Integer]).intValue)
      )
      .toMap

  /** The models the dashboard's own search answers `uid` with. */
  private def searchedBy(uid: Integer, name: String): Seq[DashboardModel] =
    DashboardResource
      .searchAllResources(
        new SessionUser(user(uid, name)),
        SearchQueryParams(resourceType = "model")
      )
      .results
      .flatMap(_.model)

  /** Evaluates `body` with `uid` on the access list of model `mid` at `privilege`, then takes them off it. */
  private def withShare(mid: Integer, uid: Integer, privilege: PrivilegeEnum)(
      body: => Unit
  ): Unit = {
    ResourceFixtures.share(getDSLContext, mid, uid, privilege)
    try body
    finally getDSLContext
      .deleteFrom(RESOURCE_ACCESS)
      .where(RESOURCE_ACCESS.RID.eq(mid).and(RESOURCE_ACCESS.UID.eq(uid)))
      .execute()
  }

  "the projection" should "carry every model column under the alias its schema slot names" in {
    val sql = sqlFor(callerUid, includePublic = true)

    sql should include("'model' as resourcetype")
    // What every resource shares comes from the model's resource row.
    sql should include("texera_db.resource.name as resourcename")
    sql should include("texera_db.resource.description as resourcedescription")
    sql should include("texera_db.resource.creation_time as resourcecreationtime")
    sql should include("texera_db.resource.owner_uid as resourceownerid")
    sql should include("model.repository_name as repository_name")
    // Shared with the other versioned resources, hence the resource-neutral aliases.
    sql should include("model.mid as versioned_resource_id")
    sql should include("texera_db.resource.is_public as is_versioned_resource_public")
    sql should include("model.is_downloadable as is_versioned_resource_downloadable")
    sql should include("model.cover_image as versioned_resource_cover_image")
    // What the caller may do with it is the level the access rule gives them.
    sql should include("reached.level as access_level")
  }

  it should "carry framework and format, which no other resource projects" in {
    val sql = sqlFor(callerUid, includePublic = true)

    sql should include("model.framework as model_framework")
    sql should include("model.format as model_format")
  }

  it should "leave the workflow and dataset-only slots null" in {
    // The union requires all builders to project the same columns in the same order.
    val sql = sqlFor(callerUid, includePublic = true)

    sql should include("cast(null as int) as wid")
    sql should include("cast(null as varchar) as dataset_storage_path")
    sql should include("cast(null as varchar) as workflow_cover_image")
  }

  "access scoping" should "ask the access rule about the caller's models" in {
    val sql = sqlFor(callerUid, includePublic = true)

    sql should include("from texera_db.model")
    // The rule's rows are joined on the model's id, are those of the models, and are the
    // caller's: asked for anyone else, or for no one, they would carry another user's share.
    sql should include("as reached on reached.rid = texera_db.model.mid")
    sql should include("r.kind = cast('model' as")
    sql should include(s"a.uid = $callerUid")
    sql should include(s"r.owner_uid = $callerUid")
  }

  it should "restrict an anonymous caller to public models" in {
    // The private model is shared with a user, and with no one who is not signed in.
    listedFor(null, includePublic = false) shouldBe Map(publicMid -> AccessLevel.Read)
  }

  it should "match no grant rows at all for an anonymous caller" in {
    // An anonymous caller can never pick up somebody else's access row: a public model that is
    // shared with a user at WRITE is theirs to read and no more.
    withShare(publicMid, otherUid, PrivilegeEnum.WRITE) {
      listedFor(otherUid, includePublic = true)(publicMid) shouldBe AccessLevel.Write
      listedFor(null, includePublic = true) shouldBe Map(publicMid -> AccessLevel.Read)
    }
  }

  it should "ignore includePublic for an anonymous caller, to whom only public models are listed" in {
    sqlFor(null, includePublic = true) shouldBe sqlFor(null, includePublic = false)
    listedFor(null, includePublic = true) shouldBe Map(publicMid -> AccessLevel.Read)
  }

  it should "return only the caller's and the shared models when public ones are excluded" in {
    listedFor(otherUid, includePublic = false) shouldBe Map(privateMid -> AccessLevel.Read)
    listedFor(callerUid, includePublic = false) shouldBe empty
    // An owner is on no access list: owning the model is the access.
    listedFor(ownerUid, includePublic = false) shouldBe
      Map(publicMid -> AccessLevel.Own, privateMid -> AccessLevel.Own)
  }

  it should "add public models to the shared ones when they are included" in {
    listedFor(otherUid, includePublic = true) shouldBe
      Map(privateMid -> AccessLevel.Read, publicMid -> AccessLevel.Read)
    // A caller with nothing of their own is listed the public one, and the private one stays out.
    listedFor(callerUid, includePublic = true) shouldBe Map(publicMid -> AccessLevel.Read)
  }

  it should "find a model made in a conversation that is shared with the caller, until the share is revoked" in {
    val chat = ResourceFixtures.conversation(getDSLContext, ownerUid)
    val made = ResourceFixtures.model(
      getDSLContext,
      ownerUid,
      "made_in_a_chat",
      repositoryName = sizedRepo,
      createdIn = chat
    )
    try {
      listedFor(otherUid, includePublic = false) shouldBe Map(privateMid -> AccessLevel.Read)

      // The conversation is shared with the caller at WRITE, and so is what it made.
      ResourceFixtures.share(getDSLContext, chat, otherUid, PrivilegeEnum.WRITE)
      listedFor(otherUid, includePublic = false) shouldBe
        Map(privateMid -> AccessLevel.Read, made -> AccessLevel.Write)

      if (lakefs.bound) {
        // The dashboard's search itself: the entry says what the conversation gives the caller.
        val found = searchedBy(otherUid, "model_search_other").find(_.model.mid == made).value
        found.accessPrivilege shouldBe PrivilegeEnum.WRITE
        found.isOwner shouldBe false
        found.ownerEmail shouldBe "model_search_owner@mail.com"
        found.model.name shouldBe "made_in_a_chat"
      }

      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(chat).and(RESOURCE_ACCESS.UID.eq(otherUid)))
        .execute()
      listedFor(otherUid, includePublic = false) shouldBe Map(privateMid -> AccessLevel.Read)
      if (lakefs.bound) {
        searchedBy(otherUid, "model_search_other").map(_.model.mid) should not contain made
      }
    } finally {
      getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.in(made, chat)).execute()
    }
  }

  "the id filter" should "come from modelIds, and ignore datasetIds" in {
    val sql = sqlFor(
      callerUid,
      includePublic = true,
      SearchQueryParams(
        modelIds = List(Integer.valueOf(77)).asJava,
        datasetIds = List(Integer.valueOf(88)).asJava
      )
    )

    // jOOQ collapses a single-element IN to an equality.
    sql should include("model.mid = 77")
    sql should not include "88"
  }

  "the keyword filter" should "search the model's name and its description" in {
    val sql = sqlFor(callerUid, includePublic = true, params("resnet"))

    sql should include("resnet")
    // Both are the columns of the model's resource row, which one full-text index holds.
    sql should include regex
      "coalesce\\(texera_db\\.resource\\.name, ''\\).*coalesce\\(texera_db\\.resource\\.description, ''\\)"
  }

  it should "not filter at all when no keyword is given" in {
    // The access rule's rows have a coalesce of their own; the keyword filter's is over the
    // resource's name.
    sqlFor(callerUid, includePublic = true) should not include "coalesce(texera_db.resource."
  }

  "the query" should "dedupe with selectDistinct rather than a group by" in {
    val sql = sqlFor(callerUid, includePublic = true)

    sql should include("select distinct")
    sql should not include "group by"
  }

  "toEntry" should "carry every model column, framework and format included, and the lakeFS size" in {
    lakefs.requireBound()

    val rows = ModelSearchQueryBuilder
      .constructQuery(
        ownerUid,
        SearchQueryParams(modelIds = List(publicMid).asJava),
        includePublic = true
      )
      .fetch()
    rows.size() shouldBe 1
    val entry = ModelSearchQueryBuilder.toEntry(ownerUid, rows.get(0))

    entry.resourceType shouldBe SearchQueryBuilder.MODEL_RESOURCE_TYPE
    val found = entry.model.value
    found.model.mid shouldBe publicMid
    found.model.ownerUid shouldBe ownerUid
    found.model.name shouldBe "public_model"
    found.model.description shouldBe "description of public_model"
    found.model.repositoryName shouldBe sizedRepo
    found.model.isPublic shouldBe true
    found.model.isDownloadable shouldBe false
    found.model.coverImage shouldBe "public_model.png"
    found.model.framework shouldBe "PyTorch"
    found.model.format shouldBe "safetensors"
    found.model.creationTime should not be null
    found.ownerEmail shouldBe "model_search_owner@mail.com"
    found.accessPrivilege shouldBe PrivilegeEnum.WRITE
    found.isOwner shouldBe true
    // 10 + 32 across the newest commit's two objects.
    found.size shouldBe 42L
  }
}
