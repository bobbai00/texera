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

import org.apache.texera.web.resource.dashboard.DashboardResource.SearchQueryParams
import org.jooq.DSLContext
import org.scalatest.matchers.should.Matchers

import scala.jdk.CollectionConverters._

private[dashboard] object VersionedSearchQuerySupport extends Matchers {
  def params(keywords: String*): SearchQueryParams =
    SearchQueryParams(keywords = keywords.toList.asJava)

  def renderSearch(
      context: DSLContext,
      builder: SearchQueryBuilder,
      uid: Integer,
      params: SearchQueryParams,
      includePublic: Boolean
  ): String = renderSql(context.renderInlined(builder.constructQuery(uid, params, includePublic)))

  def renderSql(sql: String): String = sql.toLowerCase.replace("\"", "")

  // Compare against literals independent of the production projection. Hydration alone cannot
  // detect an alias swap that translateRecord reverses when it recreates the original columns.
  def assertProjection(sql: String, table: String, id: String): Unit = {
    // What every resource shares comes from its resource row.
    val resourceAliases = Seq(
      "name" -> "resourcename",
      "description" -> "resourcedescription",
      "creation_time" -> "resourcecreationtime",
      "owner_uid" -> "resourceownerid",
      "is_public" -> "is_versioned_resource_public"
    )
    // The id, download and cover slots are shared with the other versioned resources, so their
    // aliases are resource-neutral while the columns feeding them are the kind's own.
    val kindAliases = Seq(
      id -> "versioned_resource_id",
      "is_downloadable" -> "is_versioned_resource_downloadable",
      "cover_image" -> "versioned_resource_cover_image"
    )
    resourceAliases.foreach {
      case (column, alias) =>
        withClue(s"resource.$column: ") {
          sql should include(s"texera_db.resource.$column as $alias")
        }
    }
    kindAliases.foreach {
      case (column, alias) =>
        withClue(s"$table.$column: ") {
          sql should include(s"$table.$column as $alias")
        }
    }
    // Its size is asked of the kind's own versions, for the row's own resource: the bytes of
    // the one with the highest number, and 0 for a resource that has none.
    val versions = s"texera_db.${table}_version"
    withClue(s"$versions: ") {
      sql should include(s"coalesce((select $versions.size_bytes from $versions ")
      sql should include(s"where $versions.$id = texera_db.$table.$id order by $versions.vno desc")
      sql should include regex """ 0\) as versioned_resource_size[, ]"""
    }
    // What the caller may do with it is the level the access rule gives them.
    sql should include("reached.level as access_level")
  }
}
