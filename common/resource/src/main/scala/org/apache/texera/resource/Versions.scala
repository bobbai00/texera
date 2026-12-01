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

import org.apache.texera.dao.jooq.generated.Tables.RESOURCE
import org.jooq.impl.DSL
import org.jooq.{DSLContext, Record, TableField}

/**
  * The versions of a resource are weak entities: a version is identified by its resource and
  * its number, and a resource's versions are numbered 1, 2, 3 and so on in the order they are
  * made. Each kind that has versions keeps them in a table of its own, with the resource's id
  * and the number among its columns.
  */
object Versions {

  /**
    * The number the next version of resource `rid` takes: one more than the highest it has.
    *
    * It locks the resource's row until the transaction ends, so two versions made at once take
    * two numbers: call it in the transaction that inserts the version. The lock is the one an
    * update of the row takes, and no stronger: what refers to the resource, such as a share of
    * it, is still made meanwhile.
    *
    * @param resource the column of the version table that holds the resource's id
    * @param number   the column of the version table that holds the version's number
    */
  def next[V <: Record](
      ctx: DSLContext,
      rid: Integer,
      resource: TableField[V, Integer],
      number: TableField[V, Integer]
  ): Integer = {
    ctx.select(RESOURCE.RID).from(RESOURCE).where(RESOURCE.RID.eq(rid)).forNoKeyUpdate().fetch()
    ctx
      .select(DSL.coalesce(DSL.max(number), Integer.valueOf(0)).plus(1))
      .from(number.getTable)
      .where(resource.eq(rid))
      .fetchOne()
      .value1()
  }
}
