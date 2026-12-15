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
import org.apache.texera.dao.{DatabaseFlatSpec, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables.{DATASET, RESOURCE, RESOURCE_ACCESS}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.AccessLevel
import org.apache.texera.web.resource.dashboard.DashboardResource.{
  DashboardClickableFileEntry,
  SearchQueryParams
}
import org.apache.texera.web.resource.dashboard.VersionedSearchQuerySupport.{
  assertProjection,
  params,
  renderSearch
}
import org.jooq.Record
import org.scalatest.OptionValues

import scala.jdk.CollectionConverters._

/**
  * Pins the rendered visibility and projection rules and hydrates rows fetched through the
  * production builder. SQL assertions catch swapped aliases that translateRecord can reverse
  * during hydration, and distinguish the owner join from a join on the caller's access row.
  *
  * Keyword assertions work under either full-text mode: they match tokens and the shared field
  * expression because usePgroonga is JVM-wide and may have been set by another suite.
  *
  * Who is listed a dataset is the one access rule's (`ResourceAccess.reached`): the builder must
  * ask it for the caller alone, with every public dataset for a caller who is not signed in, and
  * without the public ones when `includePublic` is false. Those are checked against the rows the
  * database returns; the projection and the joins against the rendered SQL.
  *
  * A dataset's size is what the row of its latest version says, and 0 with no version: the query
  * itself selects it, so every dataset a search finds has an entry.
  */
class DatasetSearchQueryBuilderSpec
    extends DatabaseFlatSpec(cleanupBeforeEach = false)
    with OptionValues {

  // A signed-in caller who owns nothing and with whom nothing is shared.
  private val uid: Integer = Integer.valueOf(42)

  // Owner and a second signed-in caller. Both are outside java.lang.Integer's cache (-128..127) so
  // that no comparison of their ids can pass by reference identity.
  private val ownerUid: Integer = Integer.valueOf(9101)
  private val otherUid: Integer = Integer.valueOf(9102)

  // A public dataset with two versions, and one with none.
  private val sizedDid: Integer = Integer.valueOf(9001)
  private val emptyDid: Integer = Integer.valueOf(9002)

  // The owner's private dataset, shared with `otherUid` at READ and with nobody else.
  private val privateDid: Integer = Integer.valueOf(9003)

  /** Every public dataset `beforeAll` seeds, so row-count assertions do not hard-code the fixture size. */
  private val publicDids: Seq[Integer] = Seq(sizedDid, emptyDid)

  // ---------------------------------------------------------------------------------------------
  // Fixture
  // ---------------------------------------------------------------------------------------------

  private def user(u: Integer, name: String): User = {
    val user = new User
    user.setUid(u)
    user.setName(name)
    user.setEmail(s"$name@mail.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private def seedDataset(
      did: Integer,
      name: String,
      isDownloadable: Boolean,
      isPublic: Boolean = true
  ): Unit =
    ResourceFixtures.dataset(
      getDSLContext,
      ownerUid,
      name,
      description = s"description of $name",
      isPublic = isPublic,
      isDownloadable = isDownloadable,
      did = did,
      coverImage = s"$name.png"
    )

  override protected def onBeforeAll(): Unit = {
    val cfg = getDSLContext.configuration()
    new UserDao(cfg)
      .insert(user(ownerUid, "dataset_search_owner"), user(otherUid, "dataset_search_other"))
    // The two public datasets are shared with nobody: `otherUid` sees them purely because they
    // are public, which is what READ and no more comes from.
    seedDataset(sizedDid, "sized_dataset", isDownloadable = false)
    seedDataset(emptyDid, "empty_dataset", isDownloadable = true)
    seedDataset(privateDid, "private_dataset", isDownloadable = true, isPublic = false)
    ResourceFixtures.share(getDSLContext, privateDid, otherUid, PrivilegeEnum.READ)

    // The first version is the larger, so the size the entry carries is the latest version's
    // and neither the largest nor the sum. The private dataset has a version too, of a size no
    // other has: it is no other dataset's.
    ResourceFixtures.datasetVersion(getDSLContext, sizedDid, ownerUid, sizeBytes = 100L)
    ResourceFixtures.datasetVersion(getDSLContext, sizedDid, ownerUid, sizeBytes = 42L)
    ResourceFixtures.datasetVersion(getDSLContext, privateDid, ownerUid, sizeBytes = 7L)
    // As the file service makes a dataset: it names no repository.
    getDSLContext
      .update(DATASET)
      .setNull(DATASET.REPOSITORY_NAME)
      .where(DATASET.DID.eq(sizedDid))
      .execute()
  }

  /** Evaluates `body` with `u` on the access list of dataset `did` at `privilege`, then takes them off it. */
  private def withShare(did: Integer, u: Integer, privilege: PrivilegeEnum)(body: => Unit): Unit = {
    ResourceFixtures.share(getDSLContext, did, u, privilege)
    try body
    finally getDSLContext
      .deleteFrom(RESOURCE_ACCESS)
      .where(RESOURCE_ACCESS.RID.eq(did).and(RESOURCE_ACCESS.UID.eq(u)))
      .execute()
  }

  private def sqlFor(
      uid: Integer,
      includePublic: Boolean,
      p: SearchQueryParams = params()
  ): String =
    renderSearch(getDSLContext, DatasetSearchQueryBuilder, uid, p, includePublic)

  /** One row of the builder's own query, narrowed to a single dataset id. */
  private def rowFor(callerUid: Integer, did: Integer): Record = {
    val p = SearchQueryParams(datasetIds = List(did).asJava)
    val rows = DatasetSearchQueryBuilder.constructQuery(callerUid, p, includePublic = true).fetch()
    rows.size() shouldBe 1
    rows.get(0)
  }

  private def entryFor(callerUid: Integer, did: Integer): DashboardClickableFileEntry =
    DatasetSearchQueryBuilder.toEntry(callerUid, rowFor(callerUid, did))

  /** The datasets a search lists `callerUid`, each with the level the caller is listed it at. */
  private def listedFor(callerUid: Integer, includePublic: Boolean): Map[Integer, AccessLevel] =
    DatasetSearchQueryBuilder
      .constructQuery(callerUid, params(), includePublic)
      .fetch()
      .asScala
      .map(row =>
        row.get("versioned_resource_id", classOf[Integer]) ->
          AccessLevel.ofRank(row.get("access_level", classOf[Integer]).intValue)
      )
      .toMap

  // ---------------------------------------------------------------------------------------------
  // constructQuery: access control
  // ---------------------------------------------------------------------------------------------

  "an anonymous search" should "be restricted to public datasets" in {
    // The private dataset is shared with a user, and with no one who is not signed in.
    listedFor(null, includePublic = true).keySet shouldBe publicDids.toSet
  }

  it should "match no grant rows at all" in {
    // An anonymous caller can never pick up somebody else's access row: a public dataset that is
    // shared with a user at WRITE is theirs to read and no more.
    withShare(emptyDid, otherUid, PrivilegeEnum.WRITE) {
      listedFor(otherUid, includePublic = true)(emptyDid) shouldBe AccessLevel.Write
      listedFor(null, includePublic = true) shouldBe
        Map(sizedDid -> AccessLevel.Read, emptyDid -> AccessLevel.Read)
    }
  }

  it should "ignore includePublic, which only applies to a signed-in caller" in {
    sqlFor(null, includePublic = true) shouldBe sqlFor(null, includePublic = false)
    listedFor(null, includePublic = false).keySet shouldBe publicDids.toSet
  }

  "a signed-in search" should "scope the grant join to that caller" in {
    // Asked for anyone else, or for no one, the access rule's rows would carry ANY user's share
    // row, which would hand the caller every shared dataset in the system.
    listedFor(otherUid, includePublic = false) shouldBe Map(privateDid -> AccessLevel.Read)
    listedFor(uid, includePublic = false) shouldBe empty

    // The rule's rows are joined on the dataset's id, and are those of the caller.
    val sql = sqlFor(uid, includePublic = false)
    sql should include("as reached on reached.rid = texera_db.dataset.did")
    sql should include(s"a.uid = $uid")
    sql should include(s"r.owner_uid = $uid")
  }

  it should "return only explicitly granted datasets when public ones are excluded" in {
    // Both public datasets exist and neither leaks into a list that did not ask for them.
    listedFor(otherUid, includePublic = false).keySet shouldBe Set(privateDid)
    listedFor(uid, includePublic = false) shouldBe empty
  }

  it should "still return the caller's own dataset when they have no grant row" in {
    // An owner has none: owning the dataset is the access.
    getDSLContext.fetchCount(RESOURCE_ACCESS, RESOURCE_ACCESS.UID.eq(ownerUid)) shouldBe 0

    val p = SearchQueryParams(datasetIds = List(sizedDid).asJava)
    DatasetSearchQueryBuilder
      .constructQuery(ownerUid, p, includePublic = false)
      .fetch()
      .size() shouldBe 1
    listedFor(ownerUid, includePublic = false) shouldBe
      Map(sizedDid -> AccessLevel.Own, emptyDid -> AccessLevel.Own, privateDid -> AccessLevel.Own)
  }

  it should "add public datasets to the granted ones when they are included" in {
    listedFor(otherUid, includePublic = true) shouldBe Map(
      privateDid -> AccessLevel.Read,
      sizedDid -> AccessLevel.Read,
      emptyDid -> AccessLevel.Read
    )
    // A caller with nothing of their own is listed the public ones, and the private one stays out.
    listedFor(uid, includePublic = true).keySet shouldBe publicDids.toSet
  }

  it should "find a dataset made in a conversation that is shared with the caller, until the share is revoked" in {
    val chat = ResourceFixtures.conversation(getDSLContext, ownerUid)
    val made = ResourceFixtures.dataset(
      getDSLContext,
      ownerUid,
      "made_in_a_chat",
      createdIn = chat
    )
    try {
      listedFor(otherUid, includePublic = false).keySet shouldBe Set(privateDid)

      // The conversation is shared with the caller at WRITE, and so is what it made.
      ResourceFixtures.share(getDSLContext, chat, otherUid, PrivilegeEnum.WRITE)
      listedFor(otherUid, includePublic = false) shouldBe
        Map(privateDid -> AccessLevel.Read, made -> AccessLevel.Write)

      // The dashboard's search itself: the entry says what the conversation gives the caller.
      val other = new SessionUser(user(otherUid, "dataset_search_other"))
      val found = DashboardResource
        .searchAllResources(other, SearchQueryParams(resourceType = "dataset"))
        .results
        .flatMap(_.dataset)
        .find(_.dataset.did == made)
        .value
      found.accessPrivilege shouldBe PrivilegeEnum.WRITE
      found.isOwner shouldBe false
      found.ownerEmail shouldBe "dataset_search_owner@mail.com"

      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(chat).and(RESOURCE_ACCESS.UID.eq(otherUid)))
        .execute()
      listedFor(otherUid, includePublic = false).keySet shouldBe Set(privateDid)
      DashboardResource
        .searchAllResources(other, SearchQueryParams(resourceType = "dataset"))
        .results
        .flatMap(_.dataset)
        .map(_.dataset.did) should not contain made
    } finally {
      getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.in(made, chat)).execute()
    }
  }

  "the keyword filter" should "split on every character the full-text engine reserves" in {
    // A user pasting `a+b` means two terms, not a literal, and the split set is this file's own —
    // not shared with the other builders. Every character in it needs its own keyword: whatever
    // survives the split is interpolated straight into a plain-SQL condition string
    // (FulltextSearchQueryUtils:56), so a character dropped from the class reaches the rendered
    // predicate intact. `"` is the one that matters most, being a quote inside a raw SQL literal.
    val reserved = Seq('+', '-', '(', ')', '<', '>', '~', '*', '@', '"')

    reserved.zipWithIndex.foreach {
      case (reservedChar, i) =>
        val left = s"lhs$i"
        val right = s"rhs$i"
        val keyword = s"$left$reservedChar$right"
        // Rendered WITHOUT `sqlFor`'s quote-stripping: for `"` that helper would erase the very
        // character under test. Both arms of `usePgroonga` carry the surviving tokens verbatim.
        val sql = getDSLContext
          .renderInlined(
            DatasetSearchQueryBuilder.constructQuery(uid, params(keyword), includePublic = true)
          )
          .toLowerCase

        withClue(s"reserved character '$reservedChar' -> ") {
          sql should include(left)
          sql should include(right)
          sql should not include keyword
        }
    }
  }

  it should "search the dataset's name and its description, not just one of them" in {
    // The keyword tokens land in the predicate's search argument whichever columns are searched, so
    // only this concatenated expression can see the field list shrink to one column — dataset search
    // silently stopping to match descriptions, or names. The expression is built at
    // FulltextSearchQueryUtils:49-51, before the `if (usePgroonga)`, so both arms render it.
    val sql = sqlFor(uid, includePublic = true, params("alpha"))

    // Both are the columns of the dataset's resource row, which one full-text index holds.
    sql should include("coalesce(texera_db.resource.name, '')")
    sql should include("coalesce(texera_db.resource.description, '')")
  }

  "the where clause" should "AND its date, id and keyword filters together" in {
    // The only test that renders more than one non-empty filter at once, and therefore the only one
    // that can see the connectives: jOOQ drops `noCondition()` out of an AND chain AND out of an OR
    // chain, so with a single filter present `.and` and `.or` render identically. Swapping either
    // link turns a dashboard search into a UNION of the filters and hands back rows the caller's
    // filter excluded.
    val p = SearchQueryParams(
      keywords = List("alpha").asJava,
      datasetIds = List(sizedDid).asJava,
      creationStartDate = "2020-01-01",
      creationEndDate = "2020-12-31"
    )
    val sql = sqlFor(uid, includePublic = true, p)

    // The create-date range, on the create-date column, with the bounds in that order. Nothing else
    // in the suite passes a date, so without this the whole `getDateFilter` call is inert: it is
    // satisfied by the modified-date params, or by the two arguments swapped.
    sql should include(
      "texera_db.resource.creation_time between timestamp '2020-01-01 00:00:00.0' " +
        "and timestamp '2020-12-31 23:59:59.999'"
    )
    // ... AND the dataset-id filter ...
    sql should include(s"and texera_db.dataset.did = $sizedDid")
    // ... AND the full-text filter. Matching only the opening paren keeps this independent of which
    // `usePgroonga` arm rendered the predicate itself.
    sql should include(s"texera_db.dataset.did = $sizedDid and (")
  }

  it should "filter on the owner's email, the way the workflow builder does" in {
    val p = SearchQueryParams(owners = List("dataset_search_owner@texera.com").asJava)

    sqlFor(uid, includePublic = true, p) should include(
      "texera_db.user.email = 'dataset_search_owner@texera.com'"
    )
  }

  it should "OR several owners together, and AND them with the other filters" in {
    val p = SearchQueryParams(
      owners = List("a@texera.com", "b@texera.com").asJava,
      datasetIds = List(sizedDid).asJava
    )
    val sql = sqlFor(uid, includePublic = true, p)

    // ORed with each other: ANDing two owners would always return nothing.
    sql should include("texera_db.user.email = 'a@texera.com'")
    sql should include("texera_db.user.email = 'b@texera.com'")
    sql should include("or texera_db.user.email")
    // ... but ANDed with the id filter.
    sql should include(s"texera_db.dataset.did = $sizedDid and (")
  }

  it should "add no owner predicate when the caller selected none" in {
    sqlFor(uid, includePublic = true) should not include "texera_db.user.email ="
  }

  "the query" should "dedupe with selectDistinct rather than a group by" in {
    // getGroupByFields is empty here, unlike the workflow and project builders, so the DISTINCT is
    // the only thing collapsing the rows the access join multiplies out.
    val sql = sqlFor(uid, includePublic = true)

    sql should include("select distinct")
    sql should not include "group by"
  }

  it should "tag its rows as datasets" in {
    // DashboardResource dispatches on this literal with no default branch, so a change here is a
    // MatchError at fetch time rather than a compile error. With its alias: the kind the access
    // rule is asked about renders as the same word.
    sqlFor(uid, includePublic = true) should include("'dataset' as resourcetype")
  }

  it should "project every dataset column under the alias its schema slot names" in {
    val sql = sqlFor(uid, includePublic = true)
    assertProjection(sql, "dataset", "did")
    sql should include("user.email as email")
  }

  it should "stay union-compatible with the workflow branch" in {
    // `DashboardResource.searchAllResources` stacks the three builders with `unionAll` for a
    // resourceType of "" — the dashboard's default view — so every branch must project the same
    // aliases in the same order with types Postgres will unify. A `varchar`-vs-`''` mix in one slot
    // is not itself new: `userName` already has exactly this shape (only the workflow branch
    // projects a real column; dataset and model both project `DSL.inline("")`) and that union runs
    // in production
    // today. What the test buys is that the contract is invisible from inside a single builder —
    // nothing fails to compile, and a genuine mismatch would surface only as a failed query at
    // runtime. This is the only test that executes the union; every other test here renders one
    // branch, or fetches from one.
    val union = WorkflowSearchQueryBuilder
      .constructQuery(uid, params(), includePublic = true)
      .unionAll(DatasetSearchQueryBuilder.constructQuery(uid, params(), includePublic = true))
      .unionAll(ModelSearchQueryBuilder.constructQuery(uid, params(), includePublic = true))

    // The seeded public datasets reach `uid`, and the private one does not; no workflow or model
    // rows are seeded. Derived from the fixture rather than hard-coded, since the count is
    // incidental — that Postgres accepts the union at all is what is under test.
    getDSLContext.fetch(union).size() shouldBe publicDids.size
  }

  it should "join the owner row on the dataset's owner" in {
    // `VersionedResourceTables.hydrate` reads the owner email out of this join. The owner-email
    // tests below now see the
    // value, so they would fail on a join dropped altogether — but not on a join RE-AIMED at a
    // same-typed column, because every seeded dataset shares one owner. Pinning the predicate is
    // what separates `USER.UID.eq(RESOURCE.OWNER_UID)` from a join on the caller's id, which
    // would report the *caller's* email as the owner's on every shared dataset.
    val sql = sqlFor(uid, includePublic = true)

    sql should include("left outer join texera_db.user on texera_db.user.uid = ")
    sql should include("texera_db.user.uid = texera_db.resource.owner_uid")
  }

  // ---------------------------------------------------------------------------------------------
  // toEntry
  // ---------------------------------------------------------------------------------------------

  "toEntry" should "carry every dataset column and the size of its latest version into the entry" in {
    val entry = entryFor(ownerUid, sizedDid)
    entry should not be null

    val dd = entry.dataset.value
    dd.dataset.did shouldBe sizedDid
    dd.dataset.ownerUid shouldBe ownerUid
    dd.dataset.name shouldBe "sized_dataset"
    dd.dataset.description shouldBe "description of sized_dataset"
    // As the file service makes a dataset, it names no repository, and is listed all the same.
    dd.dataset.repositoryName shouldBe null
    dd.dataset.isPublic shouldBe true
    // The fixture flips this away from the column default, so a slot wired to a literal (rather
    // than to a DATASET column) reads back as null here rather than accidentally matching. What it
    // cannot see is a swap with `is_public`: see the projection test for why, and for where that is
    // pinned instead.
    dd.dataset.isDownloadable shouldBe false
    dd.dataset.coverImage shouldBe "sized_dataset.png"
    // DDL-defaulted, so this is null only if the schema stops projecting the column at all.
    dd.dataset.creationTime should not be null
    // What the row of version 2 says, not the 100 of version 1. This is the number the
    // dashboard shows, and the one the file service answers for the dataset.
    dd.size shouldBe 42L
  }

  it should "size each dataset by its own versions" in {
    entryFor(ownerUid, privateDid).dataset.value.size shouldBe 7L
  }

  it should "give a dataset that has no version an entry of 0 bytes" in {
    // A dataset is listed from the moment it is made, before anything is uploaded to it.
    val dd = entryFor(ownerUid, emptyDid).dataset.value
    dd.dataset.did shouldBe emptyDid
    dd.dataset.name shouldBe "empty_dataset"
    dd.size shouldBe 0L
  }

  it should "refuse a row that was listed without the size, and not take it for 0 bytes" in {
    val row = getDSLContext
      .select()
      .from(VersionedResourceTables.DatasetTables.listedFor(ownerUid, withPublic = true))
      .where(DATASET.DID.eq(sizedDid))
      .fetchOne()
    intercept[IllegalArgumentException](VersionedResourceTables.DatasetTables.hydrate(row))
  }

  it should "carry the owner's email address" in {
    // Was null for every dataset in the dashboard until the schema named `userEmail = USER.EMAIL`:
    // the USER join was selected from and never read. Returning a null email here would regress it.
    entryFor(ownerUid, sizedDid).dataset.value.ownerEmail shouldBe "dataset_search_owner@mail.com"
  }

  it should "take the email from the dataset's owner, not from the caller" in {
    // `otherUid` reaches this dataset only because it is public, and has its own address seeded. The
    // entry must still name the owner — this is what the dashboard labels the dataset with, and it
    // is the only assertion here that separates a real owner lookup from one that echoes the
    // signed-in caller back.
    val dd = entryFor(otherUid, sizedDid).dataset.value

    dd.ownerEmail shouldBe "dataset_search_owner@mail.com"
    dd.ownerEmail should not be "dataset_search_other@mail.com"
  }

  it should "set isOwner only for the dataset's own owner" in {
    entryFor(ownerUid, sizedDid).dataset.value.isOwner shouldBe true
    entryFor(otherUid, sizedDid).dataset.value.isOwner shouldBe false
    // An anonymous caller reaches the dataset because it is public, and owns nothing.
    entryFor(null, sizedDid).dataset.value.isOwner shouldBe false
  }

  it should "report the caller's standing: WRITE for the owner, what a share gives, READ for a public dataset" in {
    entryFor(ownerUid, sizedDid).dataset.value.accessPrivilege shouldBe PrivilegeEnum.WRITE
    // `otherUid` is on no access list of this dataset. They read it because it is public, and
    // that is the standing the entry reports: READ, and never a missing privilege.
    entryFor(otherUid, sizedDid).dataset.value.accessPrivilege shouldBe PrivilegeEnum.READ
    entryFor(null, sizedDid).dataset.value.accessPrivilege shouldBe PrivilegeEnum.READ
    // Shared with them at WRITE, they may write it, and are still not its owner.
    withShare(sizedDid, otherUid, PrivilegeEnum.WRITE) {
      val shared = entryFor(otherUid, sizedDid).dataset.value
      shared.accessPrivilege shouldBe PrivilegeEnum.WRITE
      shared.isOwner shouldBe false
    }
  }

  it should "report WRITE for the owner even when their own grant row says READ" in {
    // No request makes such a row; were one there, the owner would own the dataset all the same.
    withShare(sizedDid, ownerUid, PrivilegeEnum.READ) {
      val owned = entryFor(ownerUid, sizedDid).dataset.value
      owned.accessPrivilege shouldBe PrivilegeEnum.WRITE
      owned.isOwner shouldBe true
    }
  }

  it should "tag the entry as a dataset and fill the dataset payload slot" in {
    // `entry.workflow shouldBe None` used to sit here and was vacuous:
    // `DashboardClickableFileEntry` declares it `= None` and this file does not pass it, so no
    // mutation of `toEntryImpl` can falsify it — it asserts another file's case-class default.
    // Only `resourceType` and `dataset` are this file's to set.
    //
    // `resourceType` here has the production constant on the right-hand side, so retargeting the
    // constant's *value* moves both sides together; the inlined-literal assertion in
    // "tag its rows as datasets" is what actually pins the value. The `did` check below is an
    // identity check on the payload — that the entry carries the row it was built from — and is
    // redundant with the column test rather than newly discriminating.
    val entry = entryFor(ownerUid, sizedDid)
    entry.resourceType shouldBe SearchQueryBuilder.DATASET_RESOURCE_TYPE
    entry.dataset should be(defined)
    entry.dataset.value.dataset.did shouldBe sizedDid
  }

  "DashboardResource.searchAllResources" should "list every dataset it finds, each with its size" in {
    val result = DashboardResource.searchAllResources(
      new SessionUser(user(ownerUid, "dataset_search_owner")),
      SearchQueryParams(
        resourceType = SearchQueryBuilder.DATASET_RESOURCE_TYPE,
        datasetIds = Seq(sizedDid, emptyDid, privateDid).asJava
      ),
      includePublic = true
    )

    result.results.flatMap(_.dataset).map(d => d.dataset.did -> d.size).toMap shouldBe
      Map(sizedDid -> 42L, emptyDid -> 0L, privateDid -> 7L)
    result.more shouldBe false
  }

  it should "answer the search of every kind with the datasets' sizes too" in {
    // The dashboard's default view stacks the three builders: the size slot must survive the
    // union, where the workflow branch has nothing in it.
    val result = DashboardResource.searchAllResources(
      new SessionUser(user(ownerUid, "dataset_search_owner")),
      SearchQueryParams(datasetIds = Seq(sizedDid, emptyDid).asJava),
      includePublic = true
    )

    result.results.flatMap(_.dataset).map(d => d.dataset.did -> d.size).toMap shouldBe
      Map(sizedDid -> 42L, emptyDid -> 0L)
  }
}
