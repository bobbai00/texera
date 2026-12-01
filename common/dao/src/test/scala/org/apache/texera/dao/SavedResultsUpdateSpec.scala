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

package org.apache.texera.dao

import org.apache.texera.dao.jooq.generated.Tables.{
  OPERATOR_PORT_EXECUTIONS,
  USER,
  WORKFLOW,
  WORKFLOW_EXECUTIONS,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.OutputModeEnum
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import scala.jdk.CollectionConverters._
import scala.util.Using

/**
  * Applies `sql/updates/55.sql`, which gives the row of a result an execution keeps the key a
  * later execution finds it by and the execution that wrote its table, to a database that has
  * neither: the suite's own database, made from `sql/texera_ddl.sql`, with what the update adds
  * taken away. What the update leaves must be what the DDL makes.
  */
class SavedResultsUpdateSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val update = new SqlUpdate(55)

  private val added = Seq("cache_key_hash", "reused_from")
  private val addedIndexes =
    Seq("idx_operator_port_executions_cache_key", "idx_operator_port_executions_result_uri")

  private val port = "(logicalOpId=scan,layerName=main,portId=0,isInternal=false,isInput=false)"

  /** The schema as the DDL makes it, read before anything is taken away. */
  private var schemaOfDdl: Schema = _

  /** Two executions that exist when the update is applied; the first keeps a result. */
  private var eid: Integer = _
  private var otherEid: Integer = _

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    schemaOfDdl = schema()

    val uid = getDSLContext
      .insertInto(USER, USER.NAME)
      .values("saved-results-update-spec")
      .returning(USER.UID)
      .fetchOne()
      .getUid
    val wid = getDSLContext
      .insertInto(WORKFLOW, WORKFLOW.NAME, WORKFLOW.CONTENT)
      .values("saved-results-update-spec", "{}")
      .returning(WORKFLOW.WID)
      .fetchOne()
      .getWid
    val vid = getDSLContext
      .insertInto(WORKFLOW_VERSION, WORKFLOW_VERSION.WID, WORKFLOW_VERSION.CONTENT)
      .values(wid, "{}")
      .returning(WORKFLOW_VERSION.VID)
      .fetchOne()
      .getVid
    val Seq(first, second) = (1 to 2).map { _ =>
      getDSLContext
        .insertInto(WORKFLOW_EXECUTIONS)
        .set(WORKFLOW_EXECUTIONS.VID, vid)
        .set(WORKFLOW_EXECUTIONS.UID, uid)
        .set(WORKFLOW_EXECUTIONS.ENVIRONMENT_VERSION, "test")
        .returning(WORKFLOW_EXECUTIONS.EID)
        .fetchOne()
        .getEid
    }
    eid = first
    otherEid = second

    // The database as it was before the update: a row of a kept result, as executions were
    // given them, and neither column, with the indexes and the reference that go with them.
    execute(
      addedIndexes.map(index => s"DROP INDEX texera_db.$index;") ++
        added.map(column =>
          s"ALTER TABLE texera_db.operator_port_executions DROP COLUMN $column;"
        ) :+
        s"""INSERT INTO texera_db.operator_port_executions
           |  (workflow_execution_id, global_port_id, result_uri, output_mode)
           |VALUES ($eid, '$port', 'vfs:///wid/$wid/eid/$eid/globalportid/$port/result',
           |  'SET_SNAPSHOT');""".stripMargin
    )
  }

  override protected def afterAll(): Unit =
    try closeConnectionPool()
    finally super.afterAll()

  /** Runs `statements` on a connection of its own: what it sets for its session ends with it. */
  private def execute(statements: Seq[String]): Unit =
    Using.resource(newRawConnection()) { connection =>
      Using.resource(connection.createStatement())(_.execute(statements.mkString("\n")))
    }

  private def applyUpdate(): Unit = execute(Seq(update.script))

  /**
    * What the schema of `operator_port_executions` is made of here: each column with its type,
    * its length, whether it may be null and its default; each index, as the database defines
    * it; and each reference to another table, with what a delete there does here.
    */
  private case class Schema(
      columns: Seq[Seq[AnyRef]],
      indexes: Seq[Seq[AnyRef]],
      references: Seq[Seq[AnyRef]]
  )

  private def rows(query: String): Seq[Seq[AnyRef]] =
    getDSLContext.fetch(query).asScala.map(_.intoList().asScala.toSeq).toSeq

  private def schema(): Schema =
    Schema(
      rows(
        """select column_name, data_type, character_maximum_length, is_nullable, column_default
          |from information_schema.columns
          |where table_schema = 'texera_db' and table_name = 'operator_port_executions'
          |order by column_name""".stripMargin
      ),
      rows(
        """select indexname, indexdef from pg_indexes
          |where schemaname = 'texera_db' and tablename = 'operator_port_executions'
          |order by indexname""".stripMargin
      ),
      rows(
        """select c.constraint_name, k.column_name, r.delete_rule
          |from information_schema.table_constraints c
          |join information_schema.key_column_usage k
          |  on k.constraint_schema = c.constraint_schema and k.constraint_name = c.constraint_name
          |join information_schema.referential_constraints r
          |  on r.constraint_schema = c.constraint_schema and r.constraint_name = c.constraint_name
          |where c.table_schema = 'texera_db' and c.table_name = 'operator_port_executions'
          |  and c.constraint_type = 'FOREIGN KEY'
          |order by c.constraint_name""".stripMargin
      )
    )

  /** The rows of kept results: whose, of which port, where, and how many rows. */
  private def keptResults(): Seq[Seq[AnyRef]] =
    rows(
      """select workflow_execution_id, global_port_id, result_uri, output_mode::text, result_count
        |from texera_db.operator_port_executions
        |order by workflow_execution_id, global_port_id""".stripMargin
    )

  "sql/updates/55.sql" should "add, to a database that has neither, the key of a kept result and the execution that wrote its table" in {
    val before = schema()

    before.columns.map(_.head) should contain noElementsOf added
    before.indexes.map(_.head) should contain noElementsOf addedIndexes
    before.references.map(_(1)) shouldBe Seq("workflow_execution_id")
    schemaOfDdl.columns.map(_.head) should contain allElementsOf added
    schemaOfDdl.indexes.map(_.head) should contain allElementsOf addedIndexes
    // The key is a SHA-256 in hexadecimal; a row may have none, and may name no execution.
    schemaOfDdl.columns.filter(column => added.contains(column.head)) shouldBe Seq(
      Seq("cache_key_hash", "character", Int.box(64), "YES", null),
      Seq("reused_from", "integer", null, "YES", null)
    )
    // Deleting the execution that wrote a table leaves the rows that name the table.
    schemaOfDdl.references.map(reference => (reference(1), reference(2))) should contain(
      ("reused_from", "SET NULL")
    )
  }

  it should "leave the schema as sql/texera_ddl.sql makes it, and every kept result as it was" in {
    val before = keptResults()
    before should have size 1

    applyUpdate()

    schema() shouldBe schemaOfDdl
    keptResults() shouldBe before
    // A row that was there has no key and no count: no execution reuses its result.
    rows(
      """select cache_key_hash, reused_from, result_count
        |from texera_db.operator_port_executions""".stripMargin
    ) shouldBe Seq(Seq(null, null, null))
  }

  it should "change nothing applied again, or to a database made from the DDL" in {
    val before = keptResults()

    applyUpdate()
    applyUpdate()

    schema() shouldBe schemaOfDdl
    keptResults() shouldBe before
  }

  it should "have a row name the execution that wrote its table until that execution is deleted, and stay" in {
    val key = "c" * 64
    getDSLContext
      .insertInto(OPERATOR_PORT_EXECUTIONS)
      .set(OPERATOR_PORT_EXECUTIONS.WORKFLOW_EXECUTION_ID, otherEid)
      .set(OPERATOR_PORT_EXECUTIONS.GLOBAL_PORT_ID, port)
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_URI, s"vfs:///wid/1/eid/$eid/globalportid/$port/result")
      .set(OPERATOR_PORT_EXECUTIONS.OUTPUT_MODE, OutputModeEnum.SET_SNAPSHOT)
      .set(OPERATOR_PORT_EXECUTIONS.RESULT_COUNT, java.lang.Long.valueOf(40L))
      .set(OPERATOR_PORT_EXECUTIONS.CACHE_KEY_HASH, key)
      .set(OPERATOR_PORT_EXECUTIONS.REUSED_FROM, eid)
      .execute() shouldBe 1
    def reusing(): Seq[Seq[AnyRef]] =
      rows(
        s"""select cache_key_hash, reused_from, result_count
           |from texera_db.operator_port_executions
           |where workflow_execution_id = $otherEid""".stripMargin
      )
    reusing() shouldBe Seq(Seq(key, eid, java.lang.Long.valueOf(40L)))

    getDSLContext
      .deleteFrom(WORKFLOW_EXECUTIONS)
      .where(WORKFLOW_EXECUTIONS.EID.eq(eid))
      .execute() shouldBe 1

    // The rows of the deleted execution went with it; the row that named it stays.
    reusing() shouldBe Seq(Seq(key, null, java.lang.Long.valueOf(40L)))
    keptResults().map(_.head) shouldBe Seq(otherEid)
  }

  it should "be an update of sql/changelog.xml, after the one that leaves this table the Dashboard service's" in {
    val updates = SqlUpdate.listedInChangelog

    updates should contain inOrder (54, 55)
    updates shouldBe updates.sorted
  }
}
