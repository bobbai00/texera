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
import org.apache.texera.catalog.Catalog
import org.apache.texera.catalog.api.ProjectsApi
import org.apache.texera.catalog.model.{CreateProject, Resource, ResourcePage}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.{AccessLevel, Resources}
import org.jooq.DSLContext

/**
  * The projects' own routes: making one, and listing them. A project is a resource and nothing
  * more, so it is read, renamed, shared and deleted through the generic routes, and what is in it
  * is listed with their `project` filter.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class ProjectsResource(@Context request: SecurityContext) extends ProjectsApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  /** Makes a project that the caller owns, private to them until they share it. */
  override def createProject(asked: CreateProject): Resource = {
    if (asked == null) throw new BadRequestException("Name the project.")
    val db = ctx
    val pid = Resources.create(
      db,
      ResourceKindEnum.PROJECT,
      asked.getName,
      user.getUid,
      description = Option(asked.getDescription).map(_.trim).filter(_.nonEmpty)
    )
    Views.resource(db, Catalog.require(db, pid, user.getUid, AccessLevel.Read))
  }

  /** The projects the caller reaches, newest first. */
  override def listProjects(
      q: String,
      shared: java.lang.Boolean,
      limit: Integer,
      cursor: String
  ): ResourcePage =
    ResourcesResource.page(
      ctx,
      user,
      Option(q),
      Some(ResourceKindEnum.PROJECT),
      shared,
      createdIn = None,
      project = None,
      limit,
      cursor
    )
}
