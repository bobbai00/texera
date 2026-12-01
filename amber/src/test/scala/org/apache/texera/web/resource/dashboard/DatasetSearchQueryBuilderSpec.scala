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
import org.apache.texera.web.resource.dashboard.DashboardResource.{
  DashboardClickableFileEntry,
  SearchQueryParams
}
import org.jooq.Record
import org.scalatest.{BeforeAndAfterAll, OptionValues}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import scala.jdk.CollectionConverters._

/**
  * Covers `DatasetSearchQueryBuilder` from both ends: the shape of the SQL it builds, and the
  * `DashboardClickableFileEntry` it turns a fetched row into.
  *
  * == Part 1: which datasets a caller may see ==
  *
  * Every member of the builder is `override protected`, so the query side is reachable only through
  * the trait's `final constructQuery`. Who is listed a dataset is not the builder's to decide: a
  * dataset is a resource, and the builder joins the rows the one access rule gives the caller
  * (`ResourceAccess.reached`, tested where it is defined). What is the builder's, and nothing else
  * tests, is that it asks the rule the right question:
  *
  *   - for the caller and nobody else. Asked for no one, or for someone else, the rule's rows carry
  *     another user's share: a complete sharing bypass;
  *   - with every public dataset for a caller who is not signed in, and nothing else;
  *   - without the public datasets when `includePublic` is false, so that a caller's own list does
  *     not fill with everyone's.
  *
  * Those are asked of the database: the rows a query returns say who is listed what, which the
  * text of the query does not. The filters, the projection and the joins are assertions about the
  * query's *shape*: it is rendered to SQL and inspected without executing it.
  *
  * == Part 2: what a row becomes ==
  *
  * `toEntryImpl` is `override protected` here (the workflow and project siblings widen theirs to
  * `override def`), so it is not directly callable. The route in is the trait's public `toEntry`,
  * which first runs `UnifiedResourceSchema.translateRecord` — so the record handed to it must carry
  * the *aliased* select fields, not raw `DATASET.*` or `RESOURCE.*` fields. Rather than hand-build
  * that record, these tests fetch the builder's own query and pass a real row, which is exactly what
  * `DashboardResource.searchAllResources` does.
  *
  * A record permutation is invisible from this end. `translateRecord` writes each aliased value back
  * to the very column the schema paired it with (`UnifiedResourceSchema:174`), so ANY swap of two
  * same-typed schema assignments — `name`/`description`, `is_public`/`is_downloadable`,
  * `did`/`ownerId` — cancels out exactly and produces a byte-identical entry. What the entry-level
  * column assertions below really pin is that each slot still references *some* column of the
  * dataset or of its resource row (wire a slot to a literal and `translateRecord` drops the field,
  * so the value reads back null).
  * The projections are pinned where a permutation is actually visible: the SQL-shape test
  * "project every dataset column under the alias its schema slot names".
  *
  * `toEntryImpl` also calls `LakeFSStorageClient.retrieveRepositorySize`, which is a live HTTP call
  * with no injectable seam. Two non-obvious things make it testable anyway:
  *
  *   - **The stub binds AT the configured endpoint** (`StorageConfig.lakefsEndpoint`, i.e.
  *     `localhost:8000`) instead of repointing that endpoint at an ephemeral port. This is
  *     deliberate. `LakeFSStorageClient.apiClient` is a `lazy val` that captures the endpoint once
  *     per JVM, and `amber/build.sbt` runs every suite in ONE unforked JVM
  *     (`Tags.limit(Tags.Test, 1)` serializes them but does not isolate them). Mutating the global
  *     `StorageConfig.lakefsEndpoint` here would therefore be order-dependent — any earlier suite
  *     that forced `apiClient` wins — and would leave the client bound to a dead port for every
  *     later suite. Binding at the address the config already names is order-independent and
  *     memoizes nothing wrongly. The price is that the port is machine-global: if something else
  *     holds it (a local `bin/local-dev.sh up` lakeFS, or a sibling worktree running these tests),
  *     the six tests that need a *successful* size `cancel` rather than fail. CI has no lakeFS in
  *     this job, so it is deterministic there.
  *
  *     A cancel is louder than it looks, and the sbt log shows it only as `canceled 6` while the
  *     build stays green. It disarms the whole `toEntry` half of this suite: not just its coverage
  *     (which falls back toward the ~59% this file had before), but every assertion protecting
  *     `toEntryImpl` — the owner-email pair included, so the `new User` mutant this suite otherwise
  *     kills goes unnoticed too. Measured: with the port held, mutating `size` to `0L` in
  *     `VersionedResourceTables.hydrate` leaves `succeeded 18, failed 0, canceled 6` and sbt printing
  *     "All tests passed" at exit 0. The
  *     assertions in the SQL-shape tests are unaffected, because they render rather than fetch and
  *     never call lakeFS — that is the half that stays armed everywhere (verified: with the port
  *     held, breaking a projection or a where-clause connective still fails the build).
  *   - **The `null`-return test needs no stub at all.** Connection-refused, 404 and 501 all surface
  *     as `io.lakefs.clients.sdk.ApiException` (`ApiClient` wraps `IOException` in one, and non-2xx
  *     throws one directly), so that test behaves identically whether the stub bound or not.
  *
  * The stub is `LakeFSRepositoryStub`, which the model's spec shares. It is duplicated in spirit
  * from `common/workflow-core/.../LakeFSStorageClientSpec` and cannot be shared with it:
  * `build.sbt` gives `WorkflowExecutionService` a test->test dependency on `DAO` and `Auth` only, so
  * workflow-core's test tree is not on this module's test classpath.
  *
  * The keyword tests RENDER a full-text predicate (they do not fetch one), and rendering reads the
  * JVM-global `FulltextSearchQueryUtils.usePgroonga`: the `pgroonga_condition(...)` arm while it
  * holds `true`, the `to_tsvector`/`to_tsquery` arm while it holds `false`. That flag is a plain
  * mutable `var` and amber has no `Test / fork`, so its value here is whatever the suites sharing
  * this JVM have left it at — not something this spec controls or should assume. This suite
  * therefore neither touches nor restores it, and every keyword assertion here is deliberately
  * branch-independent. Two things reach both arms: the `coalesce(...) || ' ' || coalesce(...)`
  * expression, built in `FulltextSearchQueryUtils` as `combinedFields` before the `if (usePgroonga)`
  * branch and embedded verbatim by either arm, and each INDIVIDUAL keyword token. Their JOINING does
  * not — the `true` arm space-joins the full keyword list into one literal (rendering
  * `pgroonga_condition('alpha beta', ...)`), while the `false` arm emits one predicate per keyword
  * and joins the words *inside* a keyword with ` & ` (rendering `to_tsquery('english', 'alpha & beta')`).
  * `to_tsquery('english', 'alpha & beta')`). So assert on individual tokens — never on a joined
  * multi-token string, and never on one arm's own output; either would tie this spec's result to
  * whichever other suites wrote the flag first.
  *
  * The `record.into(USER).into(classOf[User]).getEmail` in `VersionedResourceTables.hydrate` used to
  * be executed but unobservable: the dataset schema left `UnifiedResourceSchema`'s `userEmail` at its
  * `DSL.inline("")` default, so the translated record carried no `USER` column,
  * `DashboardDataset.ownerEmail` was ALWAYS null for dataset search results, and the owner
  * `leftJoin(USER)` was a join that was selected from and never read. Replacing that read with a bare
  * `new User` therefore changed nothing. The schema now names `userEmail = USER.EMAIL` and the value
  * is asserted below, which kills that mutant; the owner-email tests are the ones that hold it dead,
  * so a schema slot silently dropped again fails them.
  *
  * The slot now lives in the base rather than here, which is what stops the next versioned resource
  * from repeating the bug: `hydrate` is `final` on `VersionedResourceTables` and reads `USER.EMAIL`
  * for EVERY versioned resource, so `VersionedResourceSearchQueryBuilder` builds the whole projection
  * — `userEmail` included — as a `final lazy val` a subclass cannot replace, and takes only the three
  * columns its descriptor does not already name. A new resource type therefore gets the owner email
  * whether or not its author thinks about it, and the projection assertion below guards the base for
  * every subclass instead of just this one.
  *
  * Not covered, and not coverable from a test:
  *   - `constructFromClause`'s `includePublic: Boolean = false` default. `scalac` emits
  *     `constructFromClause$default$3`, but `constructQuery` always passes all three arguments, so
  *     it has zero call sites and the method is `protected`.
  *   - the `LazyLogging` `logger` lazy-val bitmap on the `object` line, and scala-logging's
  *     `if (underlying.isErrorEnabled)` guard around `logger.error`. Only the enabled arm ever runs.
  *   - `class DatasetSearchQueryBuilder {}` at the bottom of the file: a vestigial empty class with
  *     zero references repo-wide. It should be deleted, not instantiated by a test.
  *
  * Covered but unconstrainable, so no reviewer should count it as pinned behaviour:
  *   - the `.filter(_.nonEmpty)` after the keyword split. `getFullTextSearchFilter` re-applies
  *     `keywords.map(_.trim).filter(_.nonEmpty)` itself (`FulltextSearchQueryUtils:43`), so
  *     dropping it here is an equivalent mutation — no observable differs.
  */
class DatasetSearchQueryBuilderSpec
    extends AnyFlatSpec
    with Matchers
    with OptionValues
    with BeforeAndAfterAll
    with MockTexeraDB {

  // A signed-in caller who owns nothing and with whom nothing is shared.
  private val uid: Integer = Integer.valueOf(42)

  // Owner and a second signed-in caller. Both are outside java.lang.Integer's cache (-128..127) so
  // that no comparison of their ids can pass by reference identity.
  private val ownerUid: Integer = Integer.valueOf(9101)
  private val otherUid: Integer = Integer.valueOf(9102)

  private val sizedDid: Integer = Integer.valueOf(9001)
  private val goneDid: Integer = Integer.valueOf(9002)

  // The owner's private dataset, shared with `otherUid` at READ and with nobody else.
  private val privateDid: Integer = Integer.valueOf(9003)

  /** Every public dataset `beforeAll` seeds, so row-count assertions do not hard-code the fixture size. */
  private val publicDids: Seq[Integer] = Seq(sizedDid, goneDid)

  private val sizedRepo = "texera-ds-sized"
  private val goneRepo = "texera-ds-gone"

  // ---------------------------------------------------------------------------------------------
  // lakeFS loopback stub, bound at the endpoint the config already names (see the class comment).
  // ---------------------------------------------------------------------------------------------

  /**
    * Two objects, 10 + 32 bytes, so the size the entry carries is a value nothing else produces.
    * Every other repository — `goneRepo` included — is one lakeFS does not have.
    */
  private val lakefs = new LakeFSRepositoryStub(Map(sizedRepo -> Seq(10L, 32L)))

  private def stubBound: Boolean = lakefs.bound

  /**
    * Tests that need `retrieveRepositorySize` to *succeed* can only run if the stub owns the
    * configured port. Cancelling is the documented environmental skip; it is not a failure.
    */
  private def requireStub(): Unit = lakefs.requireBound()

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
      repositoryName: String,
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
      repositoryName = repositoryName,
      did = did,
      coverImage = s"$name.png"
    )

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()

    val cfg = getDSLContext.configuration()
    new UserDao(cfg)
      .insert(user(ownerUid, "dataset_search_owner"), user(otherUid, "dataset_search_other"))
    // The two public datasets are shared with nobody: `otherUid` sees them purely because they
    // are public, which is what READ and no more comes from.
    seedDataset(sizedDid, "sized_dataset", sizedRepo, isDownloadable = false)
    seedDataset(goneDid, "gone_dataset", goneRepo, isDownloadable = true)
    seedDataset(privateDid, "private_dataset", "texera-ds-private", isDownloadable = true, false)
    ResourceFixtures.share(getDSLContext, privateDid, otherUid, PrivilegeEnum.READ)

    lakefs.start()
  }

  override protected def afterAll(): Unit = {
    try lakefs.stop()
    finally shutdownDB()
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

  private def params(keywords: String*): SearchQueryParams =
    SearchQueryParams(keywords = keywords.toList.asJava)

  /**
    * The query rendered with its bind values inlined, lower-cased and with the identifier quoting
    * stripped, so assertions read as `resource.is_public` rather than
    * `"texera_db"."resource"."is_public"`.
    */
  private def sqlFor(
      callerUid: Integer,
      includePublic: Boolean,
      p: SearchQueryParams = params()
  ): String =
    getDSLContext
      .renderInlined(DatasetSearchQueryBuilder.constructQuery(callerUid, p, includePublic))
      .toLowerCase
      .replace("\"", "")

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
    withShare(goneDid, otherUid, PrivilegeEnum.WRITE) {
      listedFor(otherUid, includePublic = true)(goneDid) shouldBe AccessLevel.Write
      listedFor(null, includePublic = true) shouldBe
        Map(sizedDid -> AccessLevel.Read, goneDid -> AccessLevel.Read)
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
      Map(sizedDid -> AccessLevel.Own, goneDid -> AccessLevel.Own, privateDid -> AccessLevel.Own)
  }

  it should "add public datasets to the granted ones when they are included" in {
    listedFor(otherUid, includePublic = true) shouldBe Map(
      privateDid -> AccessLevel.Read,
      sizedDid -> AccessLevel.Read,
      goneDid -> AccessLevel.Read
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
      repositoryName = sizedRepo,
      createdIn = chat
    )
    try {
      listedFor(otherUid, includePublic = false).keySet shouldBe Set(privateDid)

      // The conversation is shared with the caller at WRITE, and so is what it made.
      ResourceFixtures.share(getDSLContext, chat, otherUid, PrivilegeEnum.WRITE)
      listedFor(otherUid, includePublic = false) shouldBe
        Map(privateDid -> AccessLevel.Read, made -> AccessLevel.Write)

      if (stubBound) {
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
      }

      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.eq(chat).and(RESOURCE_ACCESS.UID.eq(otherUid)))
        .execute()
      listedFor(otherUid, includePublic = false).keySet shouldBe Set(privateDid)
      if (stubBound) {
        val other = new SessionUser(user(otherUid, "dataset_search_other"))
        DashboardResource
          .searchAllResources(other, SearchQueryParams(resourceType = "dataset"))
          .results
          .flatMap(_.dataset)
          .map(_.dataset.did) should not contain made
      }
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
    // `toEntry` cannot see a mistake here at all. `UnifiedResourceSchema.translateRecord` writes
    // every alias back to the column the schema paired it with, so swapping ANY two same-typed
    // assignments — name/description, is_public/is_downloadable, did/ownerId — cancels out by the
    // time `toEntryImpl` reads the record and yields a byte-identical entry. The rendered SELECT is
    // the only place a permutation is visible.
    //
    // A permutation is not harmless downstream. `DashboardResource.getOrderFields` sorts on
    // `resourceName` (its "Name" case, DashboardResource:168) and on `resourceCreationTime` (its
    // "CreateTime" case), both by alias, so a swap silently re-points dashboard sorting. It is NOT
    // the frontend that reads these aliases: `searchAllResources` consumes each record into a
    // `DashboardClickableFileEntry` and returns those, so no alias survives into the HTTP response.
    // `resourceDescription` in fact has no production reader at all today —
    // `UnifiedResourceSchema.resourceDescriptionField` is referenced nowhere and `getColumnField`
    // has no "Description" case — which is worth an issue of its own; it is pinned here anyway
    // because the schema slot is what a copy-paste between builders gets wrong.
    val sql = sqlFor(uid, includePublic = true)

    // What every resource shares comes from the dataset's resource row.
    sql should include("texera_db.resource.name as resourcename")
    sql should include("texera_db.resource.description as resourcedescription")
    sql should include("texera_db.resource.creation_time as resourcecreationtime")
    sql should include("texera_db.resource.owner_uid as resourceownerid")
    sql should include("dataset.repository_name as repository_name")
    // The id/publicity/cover slots are shared with the other versioned resources, so their
    // aliases are resource-neutral while the columns feeding them are the dataset's.
    sql should include("dataset.did as versioned_resource_id")
    sql should include("texera_db.resource.is_public as is_versioned_resource_public")
    sql should include("dataset.is_downloadable as is_versioned_resource_downloadable")
    sql should include("dataset.cover_image as versioned_resource_cover_image")
    // What the caller may do with it is the level the access rule gives them.
    sql should include("reached.level as access_level")
    // The one projected column that is neither the dataset's nor its resource row's, and the one
    // this schema used to leave at its `DSL.inline("")` default. It gets an assertion of its own
    // rather than trusting the entry-level test because it is now the base class's slot, not this
    // builder's: dropping it from `VersionedResourceSearchQueryBuilder` renders `'' as email` for
    // every versioned resource, and this names the missing slot instead of surfacing as a null
    // three layers downstream.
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

  "toEntry" should "carry every dataset column and the lakeFS repository size into the entry" in {
    requireStub()

    val entry = entryFor(ownerUid, sizedDid)
    entry should not be null

    val dd = entry.dataset.value
    dd.dataset.did shouldBe sizedDid
    dd.dataset.ownerUid shouldBe ownerUid
    dd.dataset.name shouldBe "sized_dataset"
    dd.dataset.description shouldBe "description of sized_dataset"
    dd.dataset.repositoryName shouldBe sizedRepo
    dd.dataset.isPublic shouldBe true
    // The fixture flips this away from the column default, so a slot wired to a literal (rather
    // than to a DATASET column) reads back as null here rather than accidentally matching. What it
    // cannot see is a swap with `is_public`: see the projection test for why, and for where that is
    // pinned instead.
    dd.dataset.isDownloadable shouldBe false
    dd.dataset.coverImage shouldBe "sized_dataset.png"
    // DDL-defaulted, so this is null only if the schema stops projecting the column at all.
    dd.dataset.creationTime should not be null
    // 10 + 32 across the newest commit's two objects. This is the number the dashboard shows.
    dd.size shouldBe 42L
  }

  it should "carry the owner's email address" in {
    requireStub()

    // Was null for every dataset in the dashboard until the schema named `userEmail = USER.EMAIL`:
    // the USER join was selected from and never read. This is also the assertion that kills the
    // `record.into(USER).into(classOf[User])` -> `new User` mutant in
    // `VersionedResourceTables.hydrate`, which survived the whole suite while the value was null.
    entryFor(ownerUid, sizedDid).dataset.value.ownerEmail shouldBe "dataset_search_owner@mail.com"
  }

  it should "take the email from the dataset's owner, not from the caller" in {
    requireStub()

    // `otherUid` reaches this dataset only because it is public, and has its own address seeded. The
    // entry must still name the owner — this is what the dashboard labels the dataset with, and it
    // is the only assertion here that separates a real owner lookup from one that echoes the
    // signed-in caller back.
    val dd = entryFor(otherUid, sizedDid).dataset.value

    dd.ownerEmail shouldBe "dataset_search_owner@mail.com"
    dd.ownerEmail should not be "dataset_search_other@mail.com"
  }

  it should "set isOwner only for the dataset's own owner" in {
    requireStub()

    entryFor(ownerUid, sizedDid).dataset.value.isOwner shouldBe true
    entryFor(otherUid, sizedDid).dataset.value.isOwner shouldBe false
    // An anonymous caller reaches the dataset because it is public, and owns nothing.
    entryFor(null, sizedDid).dataset.value.isOwner shouldBe false
  }

  it should "report the caller's standing: WRITE for the owner, what a share gives, READ for a public dataset" in {
    requireStub()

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
    requireStub()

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
    requireStub()

    val entry = entryFor(ownerUid, sizedDid)
    entry.resourceType shouldBe SearchQueryBuilder.DATASET_RESOURCE_TYPE
    entry.dataset should be(defined)
    entry.dataset.value.dataset.did shouldBe sizedDid
  }

  it should "drop the row entirely when lakeFS rejects the repository" in {
    // No `requireStub()`: a 404 from the stub, a 404 from a real lakeFS and a refused connection all
    // arrive as io.lakefs.clients.sdk.ApiException, so this holds however the port is occupied.
    //
    // The null is load-bearing. DashboardResource filters these rows out and raises `hasMismatch`
    // from them; without it a dataset whose repository is gone is shown to the user as 0 bytes.
    DatasetSearchQueryBuilder.toEntry(ownerUid, rowFor(ownerUid, goneDid)) shouldBe null
  }
}
