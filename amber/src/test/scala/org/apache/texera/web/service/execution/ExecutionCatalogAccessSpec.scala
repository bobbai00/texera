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

package org.apache.texera.web.service.execution

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import org.apache.iceberg.catalog.{Namespace, SupportsNamespaces}
import org.apache.texera.amber.core.storage.{
  DocumentFactory,
  ExecutionLogStore,
  ExecutionNamespace,
  ExecutionTables,
  IcebergCatalogInstance,
  VFSURIFactory
}
import org.apache.texera.amber.core.tuple.{AttributeType, Schema}
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{GlobalPortIdentity, PortIdentity}
import org.apache.texera.common.config.StorageConfig
import org.apache.texera.web.service.execution.RecordingLakekeeper.{
  Granted,
  LookedUp,
  NamespaceDropped,
  TableGranted,
  TableLookedUp,
  UserDeleted,
  UserMade
}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.net.URI
import java.nio.charset.StandardCharsets
import java.util.Base64
import java.util.concurrent.atomic.AtomicInteger

/**
  * What an execution may do in the lake ([[ExecutionCatalogAccess]]): its namespace is made and
  * dropped in the catalog the build's tests use (the Postgres JDBC catalog in CI), and its
  * catalog user and grants go to a Lakekeeper that keeps what it is asked
  * ([[RecordingLakekeeper]]). The executions are this suite's own, by their ids.
  */
class ExecutionCatalogAccessSpec extends AnyFlatSpec with Matchers with BeforeAndAfterAll {

  private val mapper = new ObjectMapper()
  private val nextEid = new AtomicInteger(977100)
  private val sharedWarehouse = StorageConfig.icebergRESTCatalogWarehouseName

  /** A fresh execution: whatever an earlier run of the suite left of it is dropped. */
  private def freshEid(): Long = {
    val eid = nextEid.getAndIncrement().toLong
    ExecutionTables.dropNamespace(eid, None)
    eid
  }

  override protected def afterAll(): Unit =
    try (977100 until nextEid.get()).foreach(eid => ExecutionTables.dropNamespace(eid, None))
    finally super.afterAll()

  private def hasNamespace(eid: Long): Boolean =
    IcebergCatalogInstance
      .getInstance()
      .asInstanceOf[SupportsNamespaces]
      .namespaceExists(Namespace.of(ExecutionNamespace.of(eid)))

  /** The claims of `token`, a JWS in its compact form. */
  private def claimsOf(token: String): JsonNode =
    mapper.readTree(
      new String(Base64.getUrlDecoder.decode(token.split('.')(1)), StandardCharsets.UTF_8)
    )

  private def headerOf(token: String): JsonNode =
    mapper.readTree(
      new String(Base64.getUrlDecoder.decode(token.split('.')(0)), StandardCharsets.UTF_8)
    )

  private def userOf(eid: Long): String = s"oidc~texera-execution-$eid"

  /**
    * Where execution `eid` stores the result and the state of the port of `operator`, in
    * warehouse `in`.
    */
  private def portTablesOf(
      eid: Long,
      operator: String = "scan",
      in: Option[String] = None
  ): (URI, URI) = {
    val base = VFSURIFactory.createPortBaseURI(
      WorkflowIdentity(9771),
      ExecutionIdentity(eid),
      GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity(operator), "main"), PortIdentity()),
      in
    )
    (VFSURIFactory.resultURI(base), VFSURIFactory.stateURI(base))
  }

  private def table(uri: URI): URI = {
    DocumentFactory.createDocument(uri, Schema().add("line", AttributeType.STRING))
    uri
  }

  /** The id [[RecordingLakekeeper]] answers for the table at `uri`, in the shared warehouse. */
  private def tableIdOf(uri: URI): String = {
    val (namespace, name) = ExecutionTables.nameOf(uri)
    RecordingLakekeeper.tableIdOf(sharedWarehouse, namespace, name)
  }

  // --- open ---

  "ExecutionCatalogAccess.open" should "make the execution's namespace, its catalog user granted on it, and answer its token" in {
    val lakekeeper = new RecordingLakekeeper()
    val eid = freshEid()

    val token = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
      .open(eid, None)

    hasNamespace(eid) shouldBe true
    lakekeeper.calls shouldBe Seq(
      // Whatever user of the same id the catalog holds goes first, with all it was granted.
      UserDeleted(userOf(eid)),
      LookedUp(sharedWarehouse, s"execution-$eid"),
      UserMade(userOf(eid), s"execution $eid"),
      Granted(
        RecordingLakekeeper.idOf(sharedWarehouse, s"execution-$eid"),
        userOf(eid),
        Seq("create", "modify", "select")
      )
    )
    // The token names the execution's user, for the catalog's audience.
    token shouldBe defined
    headerOf(token.get).get("alg").asText() shouldBe "ES256"
    val claims = claimsOf(token.get)
    claims.get("sub").asText() shouldBe s"texera-execution-$eid"
    claims.get("iss").asText() shouldBe StorageConfig.icebergRESTCatalogTokenIssuer
    claims.get("aud").asText() shouldBe StorageConfig.icebergRESTCatalogTokenAudience
    claims.get("exp").asLong() - claims.get("iat").asLong() shouldBe
      StorageConfig.icebergRESTCatalogTokenExecutionTtlSeconds
  }

  it should "make the namespace in the warehouse the execution writes into, and look its id up there" in {
    val lakekeeper = new RecordingLakekeeper()
    val eid = freshEid()

    new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
      .open(eid, Some("user-7-3"))

    lakekeeper.calls.collect { case looked: LookedUp => looked } shouldBe
      Seq(LookedUp("user-7-3", s"execution-$eid"))
    lakekeeper.calls.collect { case granted: Granted => granted.namespaceId } shouldBe
      Seq(RecordingLakekeeper.idOf("user-7-3", s"execution-$eid"))
  }

  it should "make the catalog ready first, and make nothing in a catalog that is not" in {
    val lakekeeper = new RecordingLakekeeper()
    val eid = freshEid()
    val notReady = new IllegalStateException("the catalog is not set up")

    the[IllegalStateException] thrownBy new ExecutionCatalogAccess(
      lakekeeper,
      rest = true,
      setup = () => throw notReady
    ).open(eid, None) shouldBe notReady

    hasNamespace(eid) shouldBe false
    lakekeeper.calls shouldBe empty
  }

  it should "replace a namespace already there, a stale one, with its tables and its user" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    val eid = freshEid()
    access.open(eid, None)
    // What an execution of the same id left: a database made afresh beside a kept catalog.
    val staleLog = ExecutionLogStore.logUri(WorkflowIdentity(9772), ExecutionIdentity(eid), None)
    ExecutionLogStore.create(staleLog, System.currentTimeMillis(), 30000L)

    val again = access.open(eid, None)

    hasNamespace(eid) shouldBe true
    ExecutionTables.exists(staleLog) shouldBe false
    claimsOf(again.get).get("sub").asText() shouldBe s"texera-execution-$eid"
    lakekeeper.calls.collect {
      case made: UserMade            => s"made ${made.id}"
      case deleted: UserDeleted      => s"deleted ${deleted.id}"
      case dropped: NamespaceDropped => s"dropped ${dropped.namespace}"
    } shouldBe Seq(
      s"deleted ${userOf(eid)}",
      s"made ${userOf(eid)}",
      s"deleted ${userOf(eid)}",
      s"dropped execution-$eid",
      s"made ${userOf(eid)}"
    )
  }

  it should "fail, and grant nothing, when the catalog has no id for the namespace it made" in {
    val lakekeeper = new RecordingLakekeeper {
      override def namespaceIdOf(warehouseName: String, namespace: String): Option[String] = {
        super.namespaceIdOf(warehouseName, namespace)
        None
      }
    }
    val eid = freshEid()

    val failure = intercept[IllegalStateException] {
      new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ()).open(eid, None)
    }

    failure.getMessage shouldBe s"Namespace execution-$eid of warehouse $sharedWarehouse was " +
      "made, and the catalog has no id for it."
    lakekeeper.calls shouldBe Seq(
      UserDeleted(userOf(eid)),
      LookedUp(sharedWarehouse, s"execution-$eid")
    )
  }

  it should "let the execution's user read the result and the state table of each result it reuses, and no other table of the execution that wrote them" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    val (writer, reader) = (freshEid(), freshEid())
    access.open(writer, None)
    val (result, state) = portTablesOf(writer)
    Seq(result, state).foreach(table)
    // What else the writer keeps: its log, and the result of another port.
    ExecutionLogStore.create(
      ExecutionLogStore.logUri(WorkflowIdentity(9771), ExecutionIdentity(writer), None),
      System.currentTimeMillis(),
      30000L
    )
    table(portTablesOf(writer, "search")._1)

    // Named twice, as by two ports that read it: granted once.
    val token = access.open(reader, None, reused = Seq(result, result))

    token shouldBe defined
    val (namespace, resultName) = ExecutionTables.nameOf(result)
    namespace shouldBe s"execution-$writer"
    lakekeeper.calls.dropWhile(_ != UserDeleted(userOf(reader))) shouldBe Seq(
      UserDeleted(userOf(reader)),
      LookedUp(sharedWarehouse, s"execution-$reader"),
      UserMade(userOf(reader), s"execution $reader"),
      Granted(
        RecordingLakekeeper.idOf(sharedWarehouse, s"execution-$reader"),
        userOf(reader),
        Seq("create", "modify", "select")
      ),
      TableLookedUp(sharedWarehouse, namespace, resultName),
      TableGranted(sharedWarehouse, tableIdOf(result), userOf(reader), Seq("select")),
      TableLookedUp(sharedWarehouse, namespace, ExecutionTables.nameOf(state)._2),
      TableGranted(sharedWarehouse, tableIdOf(state), userOf(reader), Seq("select"))
    )
    lakekeeper.tableGrantsOf(userOf(reader)) shouldBe
      Map(tableIdOf(result) -> Seq("select"), tableIdOf(state) -> Seq("select"))
    // Nothing of the writer's namespace as a whole, and nothing for the writer's own user.
    lakekeeper.calls
      .collect { case granted: Granted if granted.user == userOf(reader) => granted }
      .map(_.namespaceId) shouldBe Seq(
      RecordingLakekeeper.idOf(sharedWarehouse, s"execution-$reader")
    )
    lakekeeper.tableGrantsOf(userOf(writer)) shouldBe empty
  }

  it should "let the execution read a result it reuses in the warehouse that holds it" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    val (writer, reader) = (freshEid(), freshEid())
    // Another user's run, which wrote into that user's warehouse.
    val elsewhere = "user-9771-1"
    access.open(writer, Some(elsewhere))
    val (result, state) = portTablesOf(writer, in = Some(elsewhere))
    Seq(result, state).foreach(table)

    access.open(reader, None, reused = Seq(result)) shouldBe defined

    val (namespace, resultName) = ExecutionTables.nameOf(result)
    val stateName = ExecutionTables.nameOf(state)._2
    lakekeeper.calls.collect { case looked: TableLookedUp => looked } shouldBe Seq(
      TableLookedUp(elsewhere, namespace, resultName),
      TableLookedUp(elsewhere, namespace, stateName)
    )
    lakekeeper.tableGrantsOf(userOf(reader)) shouldBe Map(
      RecordingLakekeeper.tableIdOf(elsewhere, namespace, resultName) -> Seq("select"),
      RecordingLakekeeper.tableIdOf(elsewhere, namespace, stateName) -> Seq("select")
    )
  }

  it should "fail when a table of a result the execution reuses is not there" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    val (writer, reader) = (freshEid(), freshEid())
    access.open(writer, None)
    // The result is there, and the state of its port is not.
    val (result, state) = portTablesOf(writer)
    table(result)

    val failure = intercept[IllegalStateException] {
      access.open(reader, None, reused = Seq(result))
    }

    val (namespace, stateName) = ExecutionTables.nameOf(state)
    failure.getMessage shouldBe s"Execution $reader reuses a result whose table " +
      s"$namespace.$stateName of warehouse $sharedWarehouse is not there."
    lakekeeper.tableGrantsOf(userOf(reader)).keySet shouldBe Set(tableIdOf(result))
  }

  it should "look no table up for the results an execution reuses on a catalog that is not a REST one" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = false, setup = () => ())
    val (writer, reader) = (freshEid(), freshEid())
    access.open(writer, None)

    access.open(reader, None, reused = Seq(table(portTablesOf(writer)._1))) shouldBe None

    hasNamespace(reader) shouldBe true
    lakekeeper.calls shouldBe empty
  }

  it should "make only the namespace, and answer no token, on a catalog that is not a REST one" in {
    val lakekeeper = new RecordingLakekeeper()
    val eid = freshEid()
    var setUp = 0

    new ExecutionCatalogAccess(lakekeeper, rest = false, setup = () => setUp += 1)
      .open(eid, None) shouldBe None

    hasNamespace(eid) shouldBe true
    setUp shouldBe 1
    lakekeeper.calls shouldBe empty
  }

  // --- revoke ---

  "ExecutionCatalogAccess.revoke" should "delete the execution's catalog user, and leave its namespace" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    val eid = freshEid()
    access.open(eid, None)

    access.revoke(eid)

    lakekeeper.calls.last shouldBe UserDeleted(userOf(eid))
    hasNamespace(eid) shouldBe true
  }

  it should "ask nothing on a catalog that is not a REST one" in {
    val lakekeeper = new RecordingLakekeeper()

    new ExecutionCatalogAccess(lakekeeper, rest = false, setup = () => ()).revoke(freshEid())

    lakekeeper.calls shouldBe empty
  }

  // --- drop ---

  "ExecutionCatalogAccess.drop" should "delete the execution's catalog user first, then have the catalog drop the namespace with all it holds" in {
    var namespaceAtRevoke: Option[Boolean] = None
    val eid = freshEid()
    val lakekeeper = new RecordingLakekeeper {
      override def deleteUser(id: String): Unit = {
        namespaceAtRevoke = Some(hasNamespace(eid))
        super.deleteUser(id)
      }
    }
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    access.open(eid, None)
    val wid = WorkflowIdentity(9771)
    val log = ExecutionLogStore.logUri(wid, ExecutionIdentity(eid), None)
    ExecutionLogStore.create(log, System.currentTimeMillis(), 30000L)
    val result = VFSURIFactory.resultURI(
      VFSURIFactory.createPortBaseURI(
        wid,
        ExecutionIdentity(eid),
        GlobalPortIdentity(PhysicalOpIdentity(OperatorIdentity("scan"), "main"), PortIdentity())
      )
    )
    DocumentFactory.createDocument(result, Schema().add("line", AttributeType.STRING))

    access.drop(eid, None)

    hasNamespace(eid) shouldBe false
    Seq(log, result).foreach(uri =>
      withClue(s"$uri: ") { ExecutionTables.exists(uri) shouldBe false }
    )
    // The catalog drops the namespace itself, with what the execution's token may have made
    // there besides tables (views, namespaces), protected or not.
    lakekeeper.calls.takeRight(2) shouldBe Seq(
      UserDeleted(userOf(eid)),
      NamespaceDropped(sharedWarehouse, s"execution-$eid")
    )
    // Revoked while the namespace was still there: a unit can make no table while it empties.
    namespaceAtRevoke shouldBe Some(true)
  }

  it should "leave the tables it is to keep, alone in the namespace, with the execution's catalog user deleted" in {
    Seq(true, false).foreach { rest =>
      withClue(s"rest = $rest: ") {
        val lakekeeper = new RecordingLakekeeper()
        val access = new ExecutionCatalogAccess(lakekeeper, rest = rest, setup = () => ())
        val eid = freshEid()
        access.open(eid, None)
        val (result, state) = portTablesOf(eid)
        val log = ExecutionLogStore.logUri(WorkflowIdentity(9771), ExecutionIdentity(eid), None)
        ExecutionLogStore.create(log, System.currentTimeMillis(), 30000L)
        val (otherResult, otherState) = portTablesOf(eid, "search")
        val others = Seq(log, table(otherResult), table(otherState))
        Seq(result, state).foreach(table)

        access.drop(eid, None, keep = Set(result, state))

        hasNamespace(eid) shouldBe true
        Seq(result, state).foreach(uri =>
          withClue(s"$uri: ") { ExecutionTables.exists(uri) shouldBe true }
        )
        others.foreach(uri => withClue(s"$uri: ") { ExecutionTables.exists(uri) shouldBe false })
        ExecutionTables.namespaceIsEmpty(eid, None) shouldBe false
        // The namespace is not the catalog's to drop whole: its other tables went one by one.
        lakekeeper.calls.collect { case dropped: NamespaceDropped => dropped } shouldBe empty
        lakekeeper.calls.lastOption shouldBe Option.when(rest)(UserDeleted(userOf(eid)))

        // Once the last of them is gone, the namespace goes when asked.
        access.dropEmptied(eid, None) shouldBe false
        hasNamespace(eid) shouldBe true
        Seq(result, state).foreach(ExecutionTables.drop)
        access.dropEmptied(eid, None) shouldBe true
        hasNamespace(eid) shouldBe false
        // One that is not there is dropped.
        access.dropEmptied(eid, None) shouldBe true
      }
    }
  }

  it should "change nothing of an execution with no namespace, as often as asked" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = true, setup = () => ())
    val eid = freshEid()

    access.drop(eid, None)
    access.drop(eid, None)

    hasNamespace(eid) shouldBe false
    lakekeeper.calls shouldBe Seq
      .fill(2)(
        Seq(UserDeleted(userOf(eid)), NamespaceDropped(sharedWarehouse, s"execution-$eid"))
      )
      .flatten
  }

  it should "drop the namespace with its tables itself on a catalog that is not a REST one" in {
    val lakekeeper = new RecordingLakekeeper()
    val access = new ExecutionCatalogAccess(lakekeeper, rest = false, setup = () => ())
    val eid = freshEid()
    access.open(eid, None)
    val log = ExecutionLogStore.logUri(WorkflowIdentity(9773), ExecutionIdentity(eid), None)
    ExecutionLogStore.create(log, System.currentTimeMillis(), 30000L)

    access.drop(eid, None)

    hasNamespace(eid) shouldBe false
    ExecutionTables.exists(log) shouldBe false
    lakekeeper.calls shouldBe empty
  }

  "ExecutionCatalogAccess.userOf" should "name the user the execution's token is for" in {
    ExecutionCatalogAccess.userOf(42L) shouldBe "oidc~texera-execution-42"
  }
}
