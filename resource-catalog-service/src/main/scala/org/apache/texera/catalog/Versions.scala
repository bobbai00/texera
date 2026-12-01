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

import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.jooq.DSLContext

import java.sql.Timestamp
import scala.jdk.CollectionConverters._

/**
  * The versions of the kinds that have them: a workflow, a dataset, a model. A version is
  * identified by its resource and its number within it, `vno`, counted from 1 in the order the
  * versions were made. What a version holds is its kind's own service's to answer.
  */
object Versions {

  /** A version as every kind has one. Only a dataset's and a model's have a name. */
  case class Version(vno: Int, creationTime: Timestamp, name: Option[String])

  // Each kind's version table, the column that names its resource, and the column its versions
  // are ordered by. `vno` is counted here from that order.
  private val tables: Map[ResourceKindEnum, (String, String, String, Boolean)] = Map(
    ResourceKindEnum.WORKFLOW -> (("workflow_version", "wid", "vid", false)),
    ResourceKindEnum.DATASET -> (("dataset_version", "did", "dvid", true)),
    ResourceKindEnum.MODEL -> (("model_version", "mid", "mvid", true))
  )

  def has(kind: ResourceKindEnum): Boolean = tables.contains(kind)

  /** The versions of resource `rid` of `kind`, newest first. A kind without versions has none. */
  def list(ctx: DSLContext, kind: ResourceKindEnum, rid: Integer): Seq[Version] =
    tables.get(kind) match {
      case None => Seq.empty
      case Some((table, resource, order, named)) =>
        val name = if (named) "name" else "NULL::varchar"
        ctx
          .resultQuery(
            s"""SELECT row_number() OVER (ORDER BY $order) AS vno, creation_time, $name AS name
               |FROM $table WHERE $resource = ? ORDER BY $order DESC""".stripMargin,
            rid
          )
          .fetch()
          .asScala
          .map(row =>
            Version(
              row.get("vno", classOf[java.lang.Long]).intValue,
              row.get("creation_time", classOf[Timestamp]),
              Option(row.get("name", classOf[String]))
            )
          )
          .toSeq
    }

  def find(ctx: DSLContext, kind: ResourceKindEnum, rid: Integer, vno: Int): Option[Version] =
    list(ctx, kind, rid).find(_.vno == vno)
}
