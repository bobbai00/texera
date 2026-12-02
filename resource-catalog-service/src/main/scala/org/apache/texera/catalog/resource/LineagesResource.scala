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

package org.apache.texera.catalog.resource

import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{Context, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.LineageApi
import org.apache.texera.catalog.model.Lineage
import org.apache.texera.catalog.{Catalog, Lineages}
import org.apache.texera.dao.SqlServer
import org.apache.texera.resource.AccessLevel

/**
  * The lineage of a resource of any kind: what it came from and what came of it, version by
  * version ([[Lineages]]), as the caller may see it.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class LineagesResource(@Context request: SecurityContext) extends LineageApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  override def getLineage(rid: Integer): Lineage = {
    val db = SqlServer.getInstance().createDSLContext()
    val (resource, _) = Catalog.require(db, rid, user.getUid, AccessLevel.Read)
    Lineages.of(db, resource, user.getUid)
  }
}
