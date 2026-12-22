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

import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET_VERSION,
  ENVIRONMENT_VERSION,
  MODEL_VERSION,
  RESULT_VERSION,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.jooq.impl.{DSL, SQLDataType}
import org.jooq.{DSLContext, Field, Table}

import java.sql.Timestamp
import scala.jdk.CollectionConverters._

/**
  * The versions of the kinds that have them: a workflow, a dataset, a model, an environment, a
  * result a workflow keeps. A version is identified by its resource and its number within it,
  * `vno`, numbered from 1 in the order the versions were made. What a version holds is its kind's
  * own service's to answer.
  */
object Versions {

  /** A version as every kind has one. Only a dataset's and a model's have a name. */
  case class Version(vno: Int, creationTime: Timestamp, name: Option[String])

  // A kind's version table: the column that names the resource, and the version's own columns.
  private case class VersionTable(
      table: Table[_],
      resource: Field[Integer],
      vno: Field[Integer],
      creationTime: Field[Timestamp],
      name: Field[String]
  )

  private val tables: Map[ResourceKindEnum, VersionTable] = Map(
    ResourceKindEnum.WORKFLOW -> VersionTable(
      WORKFLOW_VERSION,
      WORKFLOW_VERSION.WID,
      WORKFLOW_VERSION.VNO,
      WORKFLOW_VERSION.CREATION_TIME,
      DSL.castNull(SQLDataType.VARCHAR)
    ),
    ResourceKindEnum.DATASET -> VersionTable(
      DATASET_VERSION,
      DATASET_VERSION.DID,
      DATASET_VERSION.VNO,
      DATASET_VERSION.CREATION_TIME,
      DATASET_VERSION.NAME
    ),
    ResourceKindEnum.MODEL -> VersionTable(
      MODEL_VERSION,
      MODEL_VERSION.MID,
      MODEL_VERSION.VNO,
      MODEL_VERSION.CREATION_TIME,
      MODEL_VERSION.NAME
    ),
    ResourceKindEnum.ENVIRONMENT -> VersionTable(
      ENVIRONMENT_VERSION,
      ENVIRONMENT_VERSION.ENVID,
      ENVIRONMENT_VERSION.VNO,
      ENVIRONMENT_VERSION.CREATION_TIME,
      DSL.castNull(SQLDataType.VARCHAR)
    ),
    ResourceKindEnum.RESULT -> VersionTable(
      RESULT_VERSION,
      RESULT_VERSION.RID,
      RESULT_VERSION.VNO,
      RESULT_VERSION.CREATION_TIME,
      DSL.castNull(SQLDataType.VARCHAR)
    )
  )

  def has(kind: ResourceKindEnum): Boolean = tables.contains(kind)

  /** The versions of resource `rid` of `kind`, newest first. A kind without versions has none. */
  def list(ctx: DSLContext, kind: ResourceKindEnum, rid: Integer): Seq[Version] =
    select(ctx, kind, rid, None)

  def find(ctx: DSLContext, kind: ResourceKindEnum, rid: Integer, vno: Int): Option[Version] =
    select(ctx, kind, rid, Some(vno)).headOption

  private def select(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      rid: Integer,
      vno: Option[Int]
  ): Seq[Version] =
    tables.get(kind) match {
      case None => Seq.empty
      case Some(versions) =>
        ctx
          .select(versions.vno, versions.creationTime, versions.name)
          .from(versions.table)
          .where(versions.resource.eq(rid))
          .and(
            vno.map(number => versions.vno.eq(Integer.valueOf(number))).getOrElse(DSL.noCondition())
          )
          .orderBy(versions.vno.desc())
          .fetch()
          .asScala
          .map(row => Version(row.value1().intValue, row.value2(), Option(row.value3())))
          .toSeq
    }
}
