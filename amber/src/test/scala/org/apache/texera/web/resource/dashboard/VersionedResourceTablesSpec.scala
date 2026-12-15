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

import io.dropwizard.jackson.Jackson
import org.apache.texera.amber.core.storage.{DatasetEntry, Datasets, ModelEntry, Models}
import org.apache.texera.amber.util.JSONUtils
import org.apache.texera.dao.{DatabaseFlatSpec, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET,
  DATASET_VERSION,
  MODEL,
  MODEL_VERSION,
  RESOURCE,
  RESOURCE_ACCESS,
  USER
}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum}
import org.apache.texera.resource.AccessLevel
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.web.resource.dashboard.DashboardResource.SearchQueryParams
import org.apache.texera.web.resource.dashboard.VersionedSearchQuerySupport.renderSql

import scala.jdk.CollectionConverters._

/**
  * The descriptor is the only place a resource's columns are named, so a slot wired to the
  * wrong column still compiles and runs — it just queries the wrong field. Who is listed a
  * dataset or a model is the access rule's to say: that is asked of the database, and the joins
  * are rendered beside. How large one is, is what the row of its latest version says: that is
  * asked of the database too.
  */
class VersionedResourceTablesSpec extends DatabaseFlatSpec(cleanupBeforeEach = false) {

  private val tables = VersionedResourceTables.DatasetTables
  private val modelTables = VersionedResourceTables.ModelTables

  // The users of the datasets and the models `listedFor` is asked about: their owner, a user
  // each private one is shared with at READ and one at WRITE, and a user who has nothing of them.
  private val ownerUid = 471001
  private val readerUid = 471002
  private val writerUid = 471003
  private val strangerUid = 471004
  private val ownerEmail = "owner@versioned-tables.test"
  private var privateDid: Integer = _
  private var publicDid: Integer = _
  private var privateMid: Integer = _
  private var publicMid: Integer = _

  override protected def onBeforeAll(): Unit = {
    Seq(
      ownerUid -> "owner",
      readerUid -> "reader",
      writerUid -> "writer",
      strangerUid -> "stranger"
    )
      .foreach {
        case (uid, name) =>
          getDSLContext
            .insertInto(USER)
            .set(USER.UID, Integer.valueOf(uid))
            .set(USER.NAME, name)
            .set(USER.EMAIL, s"$name@versioned-tables.test")
            .execute()
      }
    privateDid = ResourceFixtures.dataset(getDSLContext, ownerUid, "private-dataset")
    publicDid = ResourceFixtures.dataset(getDSLContext, ownerUid, "public-dataset", isPublic = true)
    ResourceFixtures.share(getDSLContext, privateDid, readerUid, PrivilegeEnum.READ)
    ResourceFixtures.share(getDSLContext, privateDid, writerUid, PrivilegeEnum.WRITE)

    privateMid = ResourceFixtures.model(
      getDSLContext,
      ownerUid,
      "private-model",
      framework = "PyTorch",
      format = "safetensors"
    )
    publicMid = ResourceFixtures.model(getDSLContext, ownerUid, "public-model", isPublic = true)
    ResourceFixtures.share(getDSLContext, privateMid, readerUid, PrivilegeEnum.READ)
    ResourceFixtures.share(getDSLContext, privateMid, writerUid, PrivilegeEnum.WRITE)

    // A resource of another kind, of the same owner and public: it is no dataset or model to list.
    ResourceFixtures.workflow(getDSLContext, ownerUid, "a-workflow", isPublic = true)
  }

  private def model(mid: Int, ownerUid: Int, repositoryName: String): ModelEntry =
    ModelEntry(
      mid = Integer.valueOf(mid),
      ownerUid = Integer.valueOf(ownerUid),
      repositoryName = repositoryName
    )

  private def dataset(did: Int, ownerUid: Int, repositoryName: String): DatasetEntry =
    DatasetEntry(
      did = Integer.valueOf(did),
      ownerUid = Integer.valueOf(ownerUid),
      repositoryName = repositoryName
    )

  /** A query of every column of the rows `kind` lists `uid`. */
  private def rowsListed(kind: VersionedResourceTables[_], uid: Integer, withPublic: Boolean) =
    getDSLContext.select().from(kind.listedFor(uid, withPublic))

  /** What `uid` is listed of a kind: each id with the viewer's level and the owner's email. */
  private def listedOf(
      kind: VersionedResourceTables[_],
      uid: Integer,
      withPublic: Boolean
  ): Map[Integer, (AccessLevel, String)] =
    rowsListed(kind, uid, withPublic)
      .fetch()
      .asScala
      .map(row =>
        row
          .get(kind.idColumn) -> ((AccessLevel.ofRank(row.get(Reached.LEVEL)), row.get(USER.EMAIL)))
      )
      .toMap

  private def listed(uid: Integer, withPublic: Boolean) = listedOf(tables, uid, withPublic)

  private def listedModels(uid: Integer, withPublic: Boolean) =
    listedOf(modelTables, uid, withPublic)

  /** The JSON the service's endpoints answer an entry with, read back as a tree. */
  private def answered(entry: DashboardResource.DashboardClickableFileEntry) = {
    val mapper = Jackson.newObjectMapper()
    JSONUtils.registerWorkflowModules(mapper)
    mapper.readTree(mapper.writeValueAsString(entry))
  }

  "DatasetTables" should "name every column the shared query logic reads" in {
    // A dataset's own row beside its resource row, which holds what every resource shares.
    tables.table shouldBe Datasets.joined
    tables.idColumn shouldBe DATASET.DID
    tables.isPublicColumn shouldBe RESOURCE.IS_PUBLIC
    tables.nameColumn shouldBe RESOURCE.NAME
    tables.descriptionColumn shouldBe RESOURCE.DESCRIPTION
    tables.creationTimeColumn shouldBe RESOURCE.CREATION_TIME
    tables.ownerUidColumn shouldBe RESOURCE.OWNER_UID
  }

  it should "tell the viewer's access by the access rule's level" in {
    tables.accessLevelColumn shouldBe Reached.LEVEL
  }

  it should "tag its rows with the resource type DashboardResource dispatches on" in {
    // DashboardResource matches this literal with no default branch.
    tables.resourceType shouldBe SearchQueryBuilder.DATASET_RESOURCE_TYPE
    tables.resourceType shouldBe "dataset"
  }

  it should "read its id filter out of the shared search params" in {
    // A sibling's param list here would silently apply the wrong filter.
    val ids = List(Integer.valueOf(7), Integer.valueOf(9)).asJava
    tables.searchIds(SearchQueryParams(datasetIds = ids)) shouldBe ids
    tables.searchIds(SearchQueryParams()) shouldBe empty
  }

  it should "expose the POJO field the hub de-dupes by" in {
    val d = dataset(11, 22, "dataset-11")
    tables.idOf(d) shouldBe Integer.valueOf(11)
  }

  "sizeColumn" should "size a dataset by the row of its latest version, and one with no version as 0" in {
    def sizes: Map[Integer, Long] =
      getDSLContext
        .select(tables.idColumn, tables.sizeColumn)
        .from(tables.table)
        .where(DATASET.DID.in(privateDid, publicDid))
        .fetch()
        .asScala
        .map(row => row.get(tables.idColumn) -> row.get(tables.sizeColumn).longValue)
        .toMap
    try {
      sizes shouldBe Map(privateDid -> 0L, publicDid -> 0L)

      // The first version is the larger: the size is the latest version's, by its number, and
      // neither the largest nor the sum. The other dataset's versions are its own.
      ResourceFixtures.datasetVersion(getDSLContext, privateDid, ownerUid, sizeBytes = 100L)
      ResourceFixtures.datasetVersion(getDSLContext, privateDid, ownerUid, sizeBytes = 42L)
      ResourceFixtures.datasetVersion(getDSLContext, publicDid, ownerUid, sizeBytes = 7L)
      sizes shouldBe Map(privateDid -> 42L, publicDid -> 7L)
    } finally getDSLContext
      .deleteFrom(DATASET_VERSION)
      .where(DATASET_VERSION.DID.in(privateDid, publicDid))
      .execute()
  }

  it should "size a model by its own versions, not by a dataset's" in {
    try {
      ResourceFixtures.datasetVersion(getDSLContext, privateDid, ownerUid, sizeBytes = 11L)
      ResourceFixtures.modelVersion(getDSLContext, privateMid, ownerUid, sizeBytes = 2048L)
      ResourceFixtures.modelVersion(getDSLContext, privateMid, ownerUid, sizeBytes = 4096L)
      val sizes = getDSLContext
        .select(modelTables.idColumn, modelTables.sizeColumn)
        .from(modelTables.table)
        .where(MODEL.MID.in(privateMid, publicMid))
        .fetch()
        .asScala
        .map(row => row.get(modelTables.idColumn) -> row.get(modelTables.sizeColumn).longValue)
        .toMap
      sizes shouldBe Map(privateMid -> 4096L, publicMid -> 0L)
    } finally {
      getDSLContext.deleteFrom(DATASET_VERSION).where(DATASET_VERSION.DID.eq(privateDid)).execute()
      getDSLContext.deleteFrom(MODEL_VERSION).where(MODEL_VERSION.MID.eq(privateMid)).execute()
    }
  }

  "hydrate" should "make the entry of a listed row, with the size the row was listed with" in {
    try {
      ResourceFixtures.datasetVersion(getDSLContext, privateDid, ownerUid, sizeBytes = 512L)
      val listed = tables.listedFor(Integer.valueOf(readerUid), withPublic = false)
      val row = getDSLContext
        .select((listed.fields().toSeq :+ tables.sizeColumn): _*)
        .from(listed)
        .fetchOne()

      val (id, entry) = tables.hydrate(row)
      id shouldBe privateDid
      entry.resourceType shouldBe SearchQueryBuilder.DATASET_RESOURCE_TYPE
      val listedDataset = entry.dataset.get
      listedDataset.dataset.did shouldBe privateDid
      listedDataset.dataset.name shouldBe "private-dataset"
      listedDataset.ownerEmail shouldBe ownerEmail
      // Shared with the reader at READ, who is not its owner.
      listedDataset.accessPrivilege shouldBe PrivilegeEnum.READ
      listedDataset.isOwner shouldBe false
      listedDataset.size shouldBe 512L
    } finally getDSLContext
      .deleteFrom(DATASET_VERSION)
      .where(DATASET_VERSION.DID.eq(privateDid))
      .execute()
  }

  it should "refuse a row that was listed without its size, and not take it for 0 bytes" in {
    val row = rowsListed(tables, Integer.valueOf(readerUid), withPublic = false).fetchOne()
    intercept[IllegalArgumentException](tables.hydrate(row))
  }

  it should "read a row's dataset from its own columns and its resource row's" in {
    val row = rowsListed(tables, Integer.valueOf(readerUid), withPublic = false).fetchOne()
    tables.resourceIn(row) shouldBe DatasetEntry(
      did = privateDid,
      ownerUid = Integer.valueOf(ownerUid),
      name = "private-dataset",
      repositoryName = s"dataset-$privateDid",
      isPublic = false,
      isDownloadable = true,
      description = "",
      creationTime = row.get(RESOURCE.CREATION_TIME),
      coverImage = null
    )
  }

  "accessIn" should "read the privilege and the ownership from the level in the row" in {
    def row(level: AccessLevel) = {
      val record = getDSLContext.newRecord(Reached.LEVEL)
      record.set(Reached.LEVEL, Integer.valueOf(level.rank))
      record
    }
    // An owner may write, and is the only one flagged as owning it.
    tables.accessIn(row(AccessLevel.Own)) shouldBe ((PrivilegeEnum.WRITE, true))
    tables.accessIn(row(AccessLevel.Write)) shouldBe ((PrivilegeEnum.WRITE, false))
    tables.accessIn(row(AccessLevel.Read)) shouldBe ((PrivilegeEnum.READ, false))
  }

  "entry" should "wrap the resource in the slot the frontend reads it from" in {
    val d = dataset(11, 22, "dataset-11")
    val entry = tables.entry(d, "owner@test.com", PrivilegeEnum.READ, isOwner = true, size = 512L)

    entry.resourceType shouldBe "dataset"
    entry.workflow shouldBe None
    val dashboardDataset = entry.dataset.getOrElse(fail("expected a dataset entry"))
    dashboardDataset.dataset shouldBe d
    dashboardDataset.ownerEmail shouldBe "owner@test.com"
    dashboardDataset.accessPrivilege shouldBe PrivilegeEnum.READ
    dashboardDataset.isOwner shouldBe true
    dashboardDataset.size shouldBe 512L
  }

  it should "answer a dataset with the fields the dataset table had as columns" in {
    val row = rowsListed(tables, Integer.valueOf(readerUid), withPublic = false).fetchOne()
    val entry = tables.entry(
      tables.resourceIn(row),
      ownerEmail,
      PrivilegeEnum.READ,
      isOwner = false,
      size = 512L
    )
    val answer = answered(entry).get("dataset")

    answer.fieldNames().asScala.toSet shouldBe
      Set("dataset", "ownerEmail", "accessPrivilege", "isOwner", "size")
    answer.get("accessPrivilege").asText shouldBe "READ"
    val dataset = answer.get("dataset")
    dataset.fieldNames().asScala.toSet shouldBe Set(
      "did",
      "ownerUid",
      "name",
      "repositoryName",
      "isPublic",
      "isDownloadable",
      "description",
      "creationTime",
      "coverImage"
    )
    dataset.get("did").asInt shouldBe privateDid.intValue
    dataset.get("ownerUid").asInt shouldBe ownerUid
    dataset.get("name").asText shouldBe "private-dataset"
    dataset.get("repositoryName").asText shouldBe s"dataset-$privateDid"
    dataset.get("isPublic").asBoolean shouldBe false
    dataset.get("isDownloadable").asBoolean shouldBe true
    dataset.get("description").asText shouldBe ""
    dataset.get("creationTime").isNumber shouldBe true
    dataset.get("coverImage").isNull shouldBe true
  }

  "listedFor" should "join a dataset's row to its resource row, to the access rule's rows and to its owner" in {
    // Rendered in a query, where the access rule's rows are spelled out, and not as a table by
    // itself, which names them only. Rendered names are schema-qualified (texera_db.dataset.did),
    // hence the regex.
    val sql = renderSql(
      getDSLContext.renderInlined(rowsListed(tables, Integer.valueOf(42), withPublic = false))
    )

    sql should include regex "resource\\.rid = [\\w.]*dataset\\.did"
    sql should include regex "reached\\.rid = [\\w.]*dataset\\.did"
    sql should include regex "user\\.uid = [\\w.]*resource\\.owner_uid"
    // The rule's rows are those of the datasets, for the viewer.
    sql should include("'dataset'")
    sql should include("a.uid = 42")
  }

  it should "list a viewer what is theirs and what is shared with them, each with their own level" in {
    listed(Integer.valueOf(ownerUid), withPublic = false) shouldBe Map(
      privateDid -> ((AccessLevel.Own, ownerEmail)),
      publicDid -> ((AccessLevel.Own, ownerEmail))
    )
    // One row for a dataset that is shared with two users, with the viewer's level and not
    // the other's.
    listed(Integer.valueOf(readerUid), withPublic = false) shouldBe
      Map(privateDid -> ((AccessLevel.Read, ownerEmail)))
    listed(Integer.valueOf(writerUid), withPublic = false) shouldBe
      Map(privateDid -> ((AccessLevel.Write, ownerEmail)))
    listed(Integer.valueOf(strangerUid), withPublic = false) shouldBe empty
  }

  it should "add every public dataset when asked to, at READ for whoever has nothing more" in {
    listed(Integer.valueOf(strangerUid), withPublic = true) shouldBe
      Map(publicDid -> ((AccessLevel.Read, ownerEmail)))
    listed(Integer.valueOf(readerUid), withPublic = true) shouldBe Map(
      privateDid -> ((AccessLevel.Read, ownerEmail)),
      publicDid -> ((AccessLevel.Read, ownerEmail))
    )
    listed(Integer.valueOf(ownerUid), withPublic = true).view.mapValues(_._1).toMap shouldBe
      Map(privateDid -> AccessLevel.Own, publicDid -> AccessLevel.Own)
  }

  it should "list a viewer who is not signed in what is public, and nothing that is shared" in {
    listed(null, withPublic = true) shouldBe Map(publicDid -> ((AccessLevel.Read, ownerEmail)))
    listed(null, withPublic = false) shouldBe empty
  }

  it should "list a dataset made in a conversation for whoever the conversation is shared with" in {
    val chat = ResourceFixtures.conversation(getDSLContext, ownerUid)
    val made = ResourceFixtures.dataset(getDSLContext, ownerUid, "made-in-chat", createdIn = chat)
    try {
      listed(Integer.valueOf(strangerUid), withPublic = false) shouldBe empty
      ResourceFixtures.share(getDSLContext, chat, strangerUid, PrivilegeEnum.WRITE)
      listed(Integer.valueOf(strangerUid), withPublic = false).view.mapValues(_._1).toMap shouldBe
        Map(made -> AccessLevel.Write)
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(chat).and(RESOURCE_ACCESS.UID.eq(strangerUid)))
        .execute()
      listed(Integer.valueOf(strangerUid), withPublic = false) shouldBe empty
    } finally {
      getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.in(made, chat)).execute()
    }
  }

  "joinWithOwner" should "join each dataset to its owner alone, whoever it is shared with" in {
    val owners = getDSLContext
      .select(DATASET.DID, USER.EMAIL)
      .from(tables.joinWithOwner)
      .where(RESOURCE.KIND.eq(ResourceKindEnum.DATASET))
      .fetch()
      .asScala
      .map(row => row.value1() -> row.value2())
    owners should contain theSameElementsAs Seq(privateDid -> ownerEmail, publicDid -> ownerEmail)
  }

  it should "join each model to its owner alone, whoever it is shared with" in {
    val owners = getDSLContext
      .select(MODEL.MID, USER.EMAIL)
      .from(modelTables.joinWithOwner)
      .fetch()
      .asScala
      .map(row => row.value1() -> row.value2())
    // The model's table joins only models: no other kind of the same owner is among them.
    owners should contain theSameElementsAs Seq(privateMid -> ownerEmail, publicMid -> ownerEmail)
  }

  "ModelTables" should "name every column the shared query logic reads" in {
    // A model's own row beside its resource row, which holds what every resource shares.
    modelTables.table shouldBe Models.joined
    modelTables.idColumn shouldBe MODEL.MID
    modelTables.isPublicColumn shouldBe RESOURCE.IS_PUBLIC
    modelTables.nameColumn shouldBe RESOURCE.NAME
    modelTables.descriptionColumn shouldBe RESOURCE.DESCRIPTION
    modelTables.creationTimeColumn shouldBe RESOURCE.CREATION_TIME
    modelTables.ownerUidColumn shouldBe RESOURCE.OWNER_UID
  }

  it should "tell the viewer's access by the access rule's level" in {
    modelTables.accessLevelColumn shouldBe Reached.LEVEL
  }

  it should "tag its rows with the resource type DashboardResource dispatches on" in {
    modelTables.resourceType shouldBe SearchQueryBuilder.MODEL_RESOURCE_TYPE
    modelTables.resourceType shouldBe "model"
  }

  it should "read its id filter out of modelIds, not the dataset's list" in {
    val modelIds = List(Integer.valueOf(3)).asJava
    val datasetIds = List(Integer.valueOf(4)).asJava
    val params = SearchQueryParams(datasetIds = datasetIds, modelIds = modelIds)

    modelTables.searchIds(params) shouldBe modelIds
    tables.searchIds(params) shouldBe datasetIds
  }

  it should "expose the POJO field the hub de-dupes by" in {
    val m = model(31, 42, "model-31")
    modelTables.idOf(m) shouldBe Integer.valueOf(31)
  }

  it should "read a row's model from its own columns and its resource row's" in {
    val row = rowsListed(modelTables, Integer.valueOf(readerUid), withPublic = false).fetchOne()
    modelTables.resourceIn(row) shouldBe ModelEntry(
      mid = privateMid,
      ownerUid = Integer.valueOf(ownerUid),
      name = "private-model",
      repositoryName = s"model-$privateMid",
      isPublic = false,
      isDownloadable = true,
      description = "",
      creationTime = row.get(RESOURCE.CREATION_TIME),
      coverImage = null,
      framework = "PyTorch",
      format = "safetensors"
    )
  }

  it should "wrap the model in the model slot, leaving the dataset slot empty" in {
    val m = model(31, 42, "model-31")
    val entry =
      modelTables.entry(m, "owner@test.com", PrivilegeEnum.WRITE, isOwner = false, size = 2048L)

    entry.resourceType shouldBe "model"
    entry.workflow shouldBe None
    entry.dataset shouldBe None
    val dashboardModel = entry.model.getOrElse(fail("expected a model entry"))
    dashboardModel.model shouldBe m
    dashboardModel.ownerEmail shouldBe "owner@test.com"
    dashboardModel.accessPrivilege shouldBe PrivilegeEnum.WRITE
    dashboardModel.isOwner shouldBe false
    dashboardModel.size shouldBe 2048L
  }

  it should "answer a model with the fields the model table had as columns" in {
    val row = rowsListed(modelTables, Integer.valueOf(writerUid), withPublic = false).fetchOne()
    val entry = modelTables.entry(
      modelTables.resourceIn(row),
      ownerEmail,
      PrivilegeEnum.WRITE,
      isOwner = false,
      size = 2048L
    )
    val answer = answered(entry).get("model")

    answer.fieldNames().asScala.toSet shouldBe
      Set("model", "ownerEmail", "accessPrivilege", "isOwner", "size")
    answer.get("accessPrivilege").asText shouldBe "WRITE"
    val model = answer.get("model")
    model.fieldNames().asScala.toSet shouldBe Set(
      "mid",
      "ownerUid",
      "name",
      "repositoryName",
      "isPublic",
      "isDownloadable",
      "description",
      "creationTime",
      "coverImage",
      "framework",
      "format"
    )
    model.get("mid").asInt shouldBe privateMid.intValue
    model.get("ownerUid").asInt shouldBe ownerUid
    model.get("name").asText shouldBe "private-model"
    model.get("repositoryName").asText shouldBe s"model-$privateMid"
    model.get("isPublic").asBoolean shouldBe false
    model.get("isDownloadable").asBoolean shouldBe true
    model.get("description").asText shouldBe ""
    model.get("creationTime").isNumber shouldBe true
    model.get("coverImage").isNull shouldBe true
    model.get("framework").asText shouldBe "PyTorch"
    model.get("format").asText shouldBe "safetensors"
  }

  it should "join a model's row to its resource row, to the access rule's rows and to its owner" in {
    val sql = renderSql(
      getDSLContext.renderInlined(rowsListed(modelTables, Integer.valueOf(42), withPublic = false))
    )

    sql should include regex "resource\\.rid = [\\w.]*model\\.mid"
    sql should include regex "reached\\.rid = [\\w.]*model\\.mid"
    sql should include regex "user\\.uid = [\\w.]*resource\\.owner_uid"
    // The rule's rows are those of the models, for the viewer.
    sql should include("'model'")
    sql should include("a.uid = 42")
  }

  it should "list a viewer the models that are theirs and those shared with them, each with their own level" in {
    // An owner is on no access list: owning the model is the access.
    listedModels(Integer.valueOf(ownerUid), withPublic = false) shouldBe Map(
      privateMid -> ((AccessLevel.Own, ownerEmail)),
      publicMid -> ((AccessLevel.Own, ownerEmail))
    )
    // One row for a model that is shared with two users, with the viewer's level and not the
    // other's.
    listedModels(Integer.valueOf(readerUid), withPublic = false) shouldBe
      Map(privateMid -> ((AccessLevel.Read, ownerEmail)))
    listedModels(Integer.valueOf(writerUid), withPublic = false) shouldBe
      Map(privateMid -> ((AccessLevel.Write, ownerEmail)))
    listedModels(Integer.valueOf(strangerUid), withPublic = false) shouldBe empty
  }

  it should "add every public model when asked to, at READ for whoever has nothing more" in {
    listedModels(Integer.valueOf(strangerUid), withPublic = true) shouldBe
      Map(publicMid -> ((AccessLevel.Read, ownerEmail)))
    listedModels(Integer.valueOf(readerUid), withPublic = true) shouldBe Map(
      privateMid -> ((AccessLevel.Read, ownerEmail)),
      publicMid -> ((AccessLevel.Read, ownerEmail))
    )
  }

  it should "list a viewer who is not signed in the public models, and nothing that is shared" in {
    listedModels(null, withPublic = true) shouldBe
      Map(publicMid -> ((AccessLevel.Read, ownerEmail)))
    listedModels(null, withPublic = false) shouldBe empty
  }

  it should "report WRITE for the owner and for a share at WRITE, READ for a share at READ or a public model" in {
    def accessOf(uid: Integer, mid: Integer) =
      modelTables.accessIn(
        rowsListed(modelTables, uid, withPublic = true).where(MODEL.MID.eq(mid)).fetchOne()
      )

    accessOf(Integer.valueOf(ownerUid), privateMid) shouldBe ((PrivilegeEnum.WRITE, true))
    accessOf(Integer.valueOf(readerUid), privateMid) shouldBe ((PrivilegeEnum.READ, false))
    accessOf(Integer.valueOf(writerUid), privateMid) shouldBe ((PrivilegeEnum.WRITE, false))
    // On no access list of the public model, a user reads it because it is public, and a viewer
    // who is not signed in owns nothing.
    accessOf(Integer.valueOf(strangerUid), publicMid) shouldBe ((PrivilegeEnum.READ, false))
    accessOf(null, publicMid) shouldBe ((PrivilegeEnum.READ, false))

    // The owner owns the model even when a row of the access list says READ for them.
    ResourceFixtures.share(getDSLContext, publicMid, ownerUid, PrivilegeEnum.READ)
    try accessOf(Integer.valueOf(ownerUid), publicMid) shouldBe ((PrivilegeEnum.WRITE, true))
    finally getDSLContext
      .deleteFrom(RESOURCE_ACCESS)
      .where(RESOURCE_ACCESS.RID.eq(publicMid).and(RESOURCE_ACCESS.UID.eq(ownerUid)))
      .execute()
  }

  it should "list a model made in a conversation for whoever the conversation is shared with" in {
    val chat = ResourceFixtures.conversation(getDSLContext, ownerUid)
    val made = ResourceFixtures.model(getDSLContext, ownerUid, "made-in-chat", createdIn = chat)
    try {
      listedModels(Integer.valueOf(strangerUid), withPublic = false) shouldBe empty
      ResourceFixtures.share(getDSLContext, chat, strangerUid, PrivilegeEnum.WRITE)
      listedModels(Integer.valueOf(strangerUid), withPublic = false) shouldBe
        Map(made -> ((AccessLevel.Write, ownerEmail)))
      // A conversation shared at READ gives READ, and no more, on what it made.
      ResourceFixtures.share(getDSLContext, chat, strangerUid, PrivilegeEnum.READ)
      listedModels(Integer.valueOf(strangerUid), withPublic = false) shouldBe
        Map(made -> ((AccessLevel.Read, ownerEmail)))
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(chat).and(RESOURCE_ACCESS.UID.eq(strangerUid)))
        .execute()
      listedModels(Integer.valueOf(strangerUid), withPublic = false) shouldBe empty
    } finally {
      getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.in(made, chat)).execute()
    }
  }
}
