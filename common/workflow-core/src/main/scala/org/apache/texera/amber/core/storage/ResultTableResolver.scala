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

package org.apache.texera.amber.core.storage

import org.apache.texera.amber.core.tuple.{Attribute, AttributeType, Schema}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Results}

import java.net.URI

/** The table a version of a result holds: where it is, and its columns. */
final case class ResultTable(uri: URI, schema: Schema)

/**
  * Finds the table a version of a result a workflow keeps holds, from the ids a workflow names
  * it by: the result's id and the version's number (design/workflow-graph.md, step 3).
  */
trait ResultTableResolver {

  /**
    * The table of version `vno` of the result `rid`: none where there is no such version, or
    * where whoever the resolver is for may not read the result.
    */
  def resolve(rid: Int, vno: Int): Option[ResultTable]
}

object ResultTableResolver {

  /** Finds the tables of the versions `uid` may read. */
  def forUser(uid: Integer): ResultTableResolver = (rid, vno) => tableOf(rid, vno, uid)

  /**
    * The table of version `vno` of the result `rid`, for `reader`: None where `rid` is no
    * result, where it has no version `vno`, or where `reader` may not read it.
    *
    * @throws IllegalStateException if the version names a column of a type no table has
    */
  def tableOf(rid: Int, vno: Int, reader: Integer): Option[ResultTable] =
    withTransaction(SqlServer.getInstance().createDSLContext()) { ctx =>
      val result = Integer.valueOf(rid)
      Option
        .when(
          ResourceAccess.levelOf(ctx, result, reader, ResourceKindEnum.RESULT) >= AccessLevel.Read
        )(())
        .flatMap(_ => Results.version(ctx, result, vno))
        .map(version => ResultTable(version.uri, schemaOf(version.columns)))
    }

  private def schemaOf(columns: Seq[Results.Column]): Schema =
    Schema(columns.map { column =>
      val attributeType = AttributeType.values
        .find(_.getName == column.attributeType)
        .getOrElse(
          throw new IllegalStateException(
            s"Column ${column.attributeName} is of the type ${column.attributeType}, which no " +
              "table has."
          )
        )
      new Attribute(column.attributeName, attributeType)
    }.toList)
}
