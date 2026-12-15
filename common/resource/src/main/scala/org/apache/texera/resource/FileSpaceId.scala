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

import org.apache.texera.dao.SiteSettings
import org.apache.texera.dao.jooq.generated.Tables.SITE_SETTINGS
import org.jooq.DSLContext

/**
  * The id a database shares with its file space (design/file-space.md). The rows of a database
  * say which folders its file space holds, so the two go together for as long as they live: a
  * service that writes the space checks, each time it starts, that the folder it was given is
  * marked with this id, and refuses a folder marked with another. So a database that was wiped
  * never meets the folders of the one before it, whose ids it would give out again.
  */
object FileSpaceId {

  /** Its key among the site's settings, where it is kept: no page changes it. */
  val SettingKey = "file_space_id"

  /** The id of this database's file space: None for a database that has none yet. */
  def of(ctx: DSLContext): Option[String] =
    Option(
      ctx
        .select(SITE_SETTINGS.VALUE)
        .from(SITE_SETTINGS)
        .where(SITE_SETTINGS.KEY.eq(SettingKey))
        .fetchOne(SITE_SETTINGS.VALUE)
    ).map(_.trim).filter(_.nonEmpty)

  /**
    * Keeps `id` as the file space's unless the database has one, and returns the one it has:
    * of two services that start at once on a new database, both take the same.
    */
  def claim(ctx: DSLContext, id: String): String = {
    SiteSettings.insertIfAbsent(ctx, SettingKey, id, "file-space")
    of(ctx).getOrElse(
      throw new IllegalStateException("The database did not keep the id of its file space.")
    )
  }
}
