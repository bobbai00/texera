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
import org.apache.texera.catalog.{Catalog, Sessions}
import org.apache.texera.catalog.api.SessionsApi
import org.apache.texera.catalog.model.{CreateSession, Resource, ResourcePage}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.AccessLevel
import org.jooq.DSLContext

/**
  * The sessions' own routes: making one, and listing them. A session is read, renamed, shared
  * and moved through the generic routes. It is deleted as a workflow is, through the Dashboard
  * Service, which drops what the executions of its draft keep (see [[Sessions]]).
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class SessionsResource(@Context request: SecurityContext) extends SessionsApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  /** Makes a session that the caller owns, private to them until they share it. */
  override def createSession(asked: CreateSession, project: Integer): Resource = {
    if (asked == null) throw new BadRequestException("Name the session.")
    val db = ctx
    val rid = Sessions
      .create(
        db,
        user.getUid,
        asked.getName,
        Option(asked.getDescription).map(_.trim).filter(_.nonEmpty),
        Option(project)
      )
      .fold(refusal => throw refusal.exception, identity)
    Views.resource(db, Catalog.require(db, rid, user.getUid, AccessLevel.Read))
  }

  /** The sessions the caller reaches, newest first. */
  override def listSessions(
      q: String,
      shared: java.lang.Boolean,
      project: Integer,
      limit: Integer,
      cursor: String
  ): ResourcePage =
    ResourcesResource.page(
      ctx,
      user,
      Option(q),
      Some(ResourceKindEnum.SESSION),
      shared,
      createdIn = None,
      project = Option(project),
      limit,
      cursor
    )
}
