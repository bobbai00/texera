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

package org.apache.texera.catalog

import org.apache.texera.dao.{MockTexeraDB, SqlUpdate}
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.sql.Connection
import java.util.UUID
import scala.collection.mutable.ArrayBuffer
import scala.util.Using

/**
  * Applies `sql/updates/58.sql`, which adds the kind PROJECT and the column of the resource table
  * that names the project a resource is in, to a database made from `sql/texera_ddl.sql` without
  * them, beside the suite's own database, made from the DDL as it is. What the update leaves must
  * be what the DDL makes, and the resources there were stay, in no project.
  */
class ProjectUpdateSpec extends AnyFlatSpec with Matchers with BeforeAndAfterAll with MockTexeraDB {

  private val update = new SqlUpdate(58)

  /** The database as it was before the update. */
  private val before = "texera_db_before_58_" + UUID.randomUUID().toString.replace("-", "")

  /**
    * The kinds the DDL has after this one's, which a database before it lacks: SESSION, which the
    * DDL has had since without an update (Texera 2.0 starts from a fresh database).
    */
  private val laterKinds = Seq("SESSION")

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val ddl = MockTexeraDB.getDDLScript
    val withoutKind = ("PROJECT" +: laterKinds).foldLeft(ddl) { (sql, kind) =>
      s",\\s*'$kind'".r.replaceAllIn(sql, "")
    }
    assert(withoutKind != ddl, "sql/texera_ddl.sql lists PROJECT among the kinds")
    Using.resource(MockTexeraDB.getDBInstance.getPostgresDatabase.getConnection)(
      execute(_, s"CREATE DATABASE $before")
    )
    Using.resource(connectTo(before)) { connection =>
      execute(connection, withoutKind)
      execute(
        connection,
        """ALTER TABLE texera_db.resource DROP COLUMN project;
          |INSERT INTO texera_db."user" (name) VALUES ('update-58-spec');
          |INSERT INTO texera_db.resource (kind, name, owner_uid)
          |  SELECT 'WORKFLOW', 'Neuron count', uid FROM texera_db."user" WHERE uid <> 0;""".stripMargin
      )
    }
  }

  override protected def afterAll(): Unit =
    try closeConnectionPool()
    finally super.afterAll()

  private def connectTo(database: String): Connection =
    MockTexeraDB.getDBInstance.getDatabase("postgres", database).getConnection

  private def execute(connection: Connection, sql: String): Unit =
    Using.resource(connection.createStatement())(_.execute(sql))

  private def applyUpdate(database: String): Unit =
    Using.resource(connectTo(database))(execute(_, update.script))

  private def rows(database: String, query: String): Seq[Seq[AnyRef]] =
    Using.resource(connectTo(database)) { connection =>
      Using.resource(connection.createStatement().executeQuery(query)) { result =>
        val read = ArrayBuffer.empty[Seq[AnyRef]]
        while (result.next())
          read += (1 to result.getMetaData.getColumnCount).map(column => result.getObject(column))
        read.toSeq
      }
    }

  /**
    * What the update is about, in `database`: the kinds in their order; the columns of the
    * resource table with their types, whether they may be null and their defaults; and its
    * constraints and indexes, as the database defines them.
    */
  private def schema(database: String): Seq[Seq[Seq[AnyRef]]] =
    Seq(
      rows(
        database,
        """select e.enumlabel
          |from pg_enum e
          |join pg_type t on t.oid = e.enumtypid
          |join pg_namespace n on n.oid = t.typnamespace
          |where n.nspname = 'texera_db' and t.typname = 'resource_kind_enum'
          |order by e.enumsortorder""".stripMargin
      ),
      rows(
        database,
        """select column_name, data_type, udt_name, is_nullable, column_default
          |from information_schema.columns
          |where table_schema = 'texera_db' and table_name = 'resource'
          |order by ordinal_position""".stripMargin
      ),
      rows(
        database,
        """select c.conname, pg_get_constraintdef(c.oid)
          |from pg_constraint c
          |join pg_class r on r.oid = c.conrelid
          |join pg_namespace n on n.oid = r.relnamespace
          |where n.nspname = 'texera_db' and r.relname = 'resource'
          |order by c.conname""".stripMargin
      ),
      rows(
        database,
        """select indexname, indexdef from pg_indexes
          |where schemaname = 'texera_db' and tablename = 'resource'
          |order by indexname""".stripMargin
      )
    )

  /** What the DDL makes, as far as this update goes: without the kinds it has after this one's. */
  private def ofDdlBeforeLater: Seq[Seq[Seq[AnyRef]]] = {
    val ofDdl = schema(uniqueDbName)
    ofDdl.head.filterNot(row => laterKinds.contains(row.head)) +: ofDdl.tail
  }

  private def resources(database: String): Seq[Seq[AnyRef]] =
    rows(database, "select kind::text, name, project from texera_db.resource order by rid")

  "sql/updates/58.sql" should "add the kind and the column to a database that has neither, as sql/texera_ddl.sql makes them" in {
    val ofDdl = ofDdlBeforeLater
    ofDdl.head.last shouldBe Seq("PROJECT")
    schema(before).head should not contain Seq("PROJECT")

    applyUpdate(before)

    schema(before) shouldBe ofDdl
    resources(before) shouldBe Seq(Seq("WORKFLOW", "Neuron count", null))
  }

  it should "change nothing applied again, or to a database made from the DDL" in {
    val ofDdl = schema(uniqueDbName)

    applyUpdate(before)
    applyUpdate(uniqueDbName)

    schema(before) shouldBe ofDdlBeforeLater
    schema(uniqueDbName) shouldBe ofDdl
  }

  it should "be an update of sql/changelog.xml, after the one before it" in {
    val updates = SqlUpdate.listedInChangelog

    updates should contain inOrder (57, 58)
    updates shouldBe updates.sorted
  }
}
