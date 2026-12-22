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

package org.apache.texera.resource

import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, WORKFLOW_EXECUTIONS}
import org.apache.texera.dao.jooq.generated.enums.{ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.resource.Results.{Column, Computed, KeptAs}
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

import java.net.URI

/**
  * The results workflows keep: what a run makes of each one its content keeps, the result made
  * by the first run that computes it, a version for each run that computes it anew, and what
  * finds them again.
  */
class ResultsSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll
    with BeforeAndAfterEach {

  private def newUser(name: String): User = {
    val user = new User
    user.setName(name)
    user.setEmail(s"$name@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private val alice = newUser("alice")
  private val bob = newUser("bob")

  private def ctx = getDSLContext

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    val users = new UserDao(ctx.configuration())
    Seq(alice, bob).foreach(users.insert)
  }

  override protected def beforeEach(): Unit = ctx.deleteFrom(RESOURCE).execute()

  override protected def afterAll(): Unit = shutdownDB()

  // An execution of workflow `wid`, created for `user`. @return its eid
  private def execution(wid: Integer, user: User): Integer = {
    val version = ResourceFixtures.workflowVersion(ctx, wid)
    ctx
      .insertInto(WORKFLOW_EXECUTIONS)
      .set(WORKFLOW_EXECUTIONS.VID, version.getVid)
      .set(WORKFLOW_EXECUTIONS.UID, user.getUid)
      .returning(WORKFLOW_EXECUTIONS.EID)
      .fetchOne()
      .getEid
  }

  private val columns = Seq(Column("region", "string"), Column("spots", "long"))

  // A key as a port has one: a SHA-256, in hexadecimal.
  private def key(name: String): Option[String] = Some(name.padTo(64, '0'))

  private def computed(eid: Integer, user: User, table: String, key: Option[String]) =
    Computed(eid, user.getUid, new URI(s"vfs:///$table"), 12L, columns, None, key)

  private val content =
    """{
      |"versions":[{"id":"version-1","rid":7,"vno":2,"position":{"x":0,"y":0}}],
      |"externalResources":[{"id":"external-resource-1","rid":21,"position":{"x":0,"y":200}}],
      |"results":[
      |  {"id":"scan:output-0","operation":"scan","port":"output-0","kept":true},
      |  {"id":"split:output-0","operation":"split","port":"output-0","kept":false},
      |  {"id":"split:output-1","operation":"split","port":"output-1","kept":true},
      |  {"id":"plot:output-0","operation":"plot","port":"output-0","kept":true},
      |  {"id":"other:output-0","operation":"other","port":"output-0","kept":true}],
      |"operations":[
      |  {"id":"scan","operatorType":"CSVFileScan","name":"Load the spots"},
      |  {"id":"split","operatorType":"Split","name":""},
      |  {"id":"plot","operatorType":"PythonUDFV2","name":"Plot"},
      |  {"id":"other","operatorType":"Limit","name":"Elsewhere"}],
      |"reads":[
      |  {"id":"read-1","resource":"version-1","operation":"scan","port":"setting:fileName"},
      |  {"id":"read-2","resource":"scan:output-0","operation":"split","port":"input-0"},
      |  {"id":"read-3","resource":"split:output-1","operation":"plot","port":"input-0"},
      |  {"id":"read-4","resource":"external-resource-1","operation":"plot","port":"code"}],
      |"notes":[],
      |"settings":{"dataTransferBatchSize":400}
      |}""".stripMargin

  "What a run makes of the results a workflow keeps" should
    "name each after its operation and trace what it was made from" in {
    val kept = Results.keptAs(ctx, 3, WorkflowContents.graphOf(content))
    kept.keySet shouldBe Set(("scan", 0), ("split", 1), ("plot", 0), ("other", 0))
    kept(("scan", 0)) shouldBe KeptAs("scan:output-0", "Load the spots", Set(3, 7))
    // An operation with no name goes by its operator type; one with several results, by its output.
    kept(("split", 1)) shouldBe KeptAs("split:output-1", "Split, output 2", Set(3, 7))
    kept(("plot", 0)) shouldBe KeptAs("plot:output-0", "Plot", Set(3, 7, 21))
    // What reads nothing was made from the workflow alone.
    kept(("other", 0)) shouldBe KeptAs("other:output-0", "Elsewhere", Set(3))
  }

  it should "trace a version of a result read upstream to what that result was made from" in {
    val other = ResourceFixtures.workflow(ctx, alice.getUid, name = "other")
    val dataset = ResourceFixtures.dataset(ctx, alice.getUid)
    val read = Results.keep(
      ctx,
      other,
      KeptAs("count:output-0", "Count", Set(other, dataset)),
      computed(execution(other, alice), alice, "count", key("k1"))
    )
    val reading =
      s"""{
         |"versions":[],"externalResources":[],
         |"results":[
         |  {"id":"filter:output-0","operation":"filter","port":"output-0","kept":false},
         |  {"id":"plot:output-0","operation":"plot","port":"output-0","kept":true}],
         |"resultVersions":[{"id":"result-version-1","rid":${read.rid},"vno":1}],
         |"operations":[
         |  {"id":"filter","operatorType":"Filter"},
         |  {"id":"plot","operatorType":"PythonUDFV2","name":"Plot"}],
         |"reads":[
         |  {"id":"read-1","resource":"result-version-1","operation":"filter","port":"input-0"},
         |  {"id":"read-2","resource":"filter:output-0","operation":"plot","port":"input-0"}],
         |"notes":[],"settings":{}
         |}""".stripMargin
    // Not the result read, whose readers are those who may read what it was made from.
    Results.keptAs(ctx, 3, WorkflowContents.graphOf(reading)) shouldBe
      Map(("plot", 0) -> KeptAs("plot:output-0", "Plot", Set(3, other, dataset)))
  }

  "Keeping what a run computed" should
    "make the result once, owned by whoever ran it first, with a version for each new key" in {
    val wid = ResourceFixtures.workflow(ctx, alice.getUid)
    val dataset = ResourceFixtures.dataset(ctx, alice.getUid)
    val kept = KeptAs("scan:output-0", "Load the spots", Set(wid, dataset))

    val first = Results.keep(ctx, wid, kept, computed(execution(wid, bob), bob, "a", key("k1")))
    val rid = first.rid
    Resources.find(ctx, rid).map(r => (r.getKind, r.getName, r.getOwnerUid)) shouldBe
      Some((ResourceKindEnum.RESULT, "Load the spots", bob.getUid))
    first.vno shouldBe 1
    first.columns shouldBe columns
    first.rowCount shouldBe 12L
    Results.find(ctx, wid, "scan:output-0") shouldBe Some(rid)
    Results.keptBy(ctx, rid) shouldBe Some((wid, "scan:output-0"))
    Results.sources(ctx, rid) shouldBe Set(wid, dataset)

    // The same key again is the version there is; a new key, a new version, whoever runs it.
    val again = Results.keep(ctx, wid, kept, computed(execution(wid, alice), alice, "b", key("k1")))
    again shouldBe first
    val second =
      Results.keep(ctx, wid, kept, computed(execution(wid, alice), alice, "c", key("k2")))
    (second.rid, second.vno, second.creator) shouldBe ((rid, 2, alice.getUid))
    Resources.find(ctx, rid).map(_.getOwnerUid) shouldBe Some(bob.getUid)
    Results.versions(ctx, rid).map(_.vno) shouldBe Seq(2, 1)
    Results.version(ctx, rid, 1) shouldBe Some(first)
  }

  it should "make a new version for each run of a plan with a loop, which has no key" in {
    val wid = ResourceFixtures.workflow(ctx, alice.getUid)
    val kept = KeptAs("loop:output-0", "Loop", Set(wid))
    Results.keep(ctx, wid, kept, computed(execution(wid, alice), alice, "a", None)).vno shouldBe 1
    Results.keep(ctx, wid, kept, computed(execution(wid, alice), alice, "b", None)).vno shouldBe 2
  }

  it should "gather what each of its versions was made from" in {
    val wid = ResourceFixtures.workflow(ctx, alice.getUid)
    val before = ResourceFixtures.dataset(ctx, alice.getUid, name = "before")
    val after = ResourceFixtures.dataset(ctx, alice.getUid, name = "after")
    val eid = execution(wid, alice)
    val first = Results.keep(
      ctx,
      wid,
      KeptAs("n:output-0", "N", Set(wid, before)),
      computed(eid, alice, "a", key("k1"))
    )
    Results.keep(
      ctx,
      wid,
      KeptAs("n:output-0", "N", Set(wid, after)),
      computed(eid, alice, "b", key("k2"))
    )
    Results.sources(ctx, first.rid) shouldBe Set(wid, before, after)
  }

  "The versions of the results a workflow keeps" should "be found by their keys and tables" in {
    val wid = ResourceFixtures.workflow(ctx, alice.getUid)
    val elsewhere = ResourceFixtures.workflow(ctx, alice.getUid, name = "elsewhere")
    val eid = execution(wid, alice)
    val scan = Results.keep(
      ctx,
      wid,
      KeptAs("scan:output-0", "Scan", Set(wid)),
      computed(eid, alice, "scan", key("k1"))
    )
    val plot = Results.keep(
      ctx,
      wid,
      KeptAs("plot:output-0", "Plot", Set(wid)),
      computed(eid, alice, "plot", key("k2"))
    )
    Results.keep(
      ctx,
      elsewhere,
      KeptAs("scan:output-0", "Scan", Set(elsewhere)),
      computed(execution(elsewhere, alice), alice, "other", key("k1"))
    )

    Results.withKeys(ctx, wid, (key("k1") ++ key("k2")).toSet) shouldBe Seq(plot, scan)
    Results.withKeys(ctx, wid, key("k3").toSet) shouldBe empty
    Results.withKeys(ctx, wid, Set.empty) shouldBe empty
    Results.of(ctx, wid) shouldBe Map("scan:output-0" -> scan.rid, "plot:output-0" -> plot.rid)
    Results.named(ctx, Set(new URI("vfs:///scan"), new URI("vfs:///gone"))) shouldBe
      Set(new URI("vfs:///scan"))
  }

  it should "say which of their tables a user may read" in {
    val wid = ResourceFixtures.workflow(ctx, alice.getUid)
    Results.keep(
      ctx,
      wid,
      KeptAs("scan:output-0", "Scan", Set(wid)),
      computed(execution(wid, alice), alice, "scan", key("k1"))
    )
    val tables = Set(new URI("vfs:///scan"), new URI("vfs:///gone"))
    Results.readableBy(ctx, tables, alice.getUid) shouldBe Set(new URI("vfs:///scan"))
    // Bob may read neither the workflow nor the result.
    Results.readableBy(ctx, tables, bob.getUid) shouldBe empty
    Results.readableBy(ctx, Set.empty, alice.getUid) shouldBe empty
  }
}
