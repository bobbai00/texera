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

import jakarta.annotation.Priority
import jakarta.ws.rs.container.{ContainerRequestContext, ContainerRequestFilter}
import jakarta.ws.rs.ext.Provider
import jakarta.ws.rs.{InternalServerErrorException, NotFoundException, Priorities}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.Permissions
import org.apache.texera.catalog.api.Permissions.Permission
import org.apache.texera.catalog.model.KindPlural
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.resource.{AccessLevel, ResourceAccess}
import org.glassfish.jersey.server.ExtendedUriInfo

import scala.jdk.CollectionConverters._
import scala.util.Try

/**
  * Checks, before a handler runs, the level the contract says its operation needs
  * ([[Permissions]], generated from `x-texera-permission`). An operation on one resource needs
  * `read`, `write` or `own` on the resource its path names; `list` and `self` need only a
  * signed-in caller, which the token filter has already seen to. A handler may ask for more
  * than its operation's level, never for less.
  *
  * A route under /v1 that the contract does not hold is refused, so that a handler cannot be
  * added without saying who may call it.
  */
@Provider
@Priority(Priorities.AUTHORIZATION + 100)
class PermissionFilter extends ContainerRequestFilter {

  override def filter(request: ContainerRequestContext): Unit = {
    val route = PermissionFilter.routeOf(request)
    if (!route.startsWith("/v1")) return
    val permission = Option(Permissions.BY_ROUTE.get(s"${request.getMethod} $route")).getOrElse(
      throw new InternalServerErrorException(s"The contract has no ${request.getMethod} $route.")
    )
    val parameters = request.getUriInfo.getPathParameters
    // A path that names a kind names one of the kinds there are: as `{kind}`, or as a kind's own
    // routes do, `/v1/environments/{rid}`.
    val kind = Option(parameters.getFirst("kind"))
      .map(plural =>
        Try(KindPlural.fromValue(plural))
          .map(KindNames.ofPlural)
          .getOrElse(throw new NotFoundException(s"There is no kind of resource called $plural."))
      )
      .orElse(PermissionFilter.kindNamedBy(route))
    PermissionFilter.levelOf(permission).foreach { level =>
      val rid = Option(parameters.getFirst("rid"))
        .flatMap(text => Try(Integer.valueOf(text)).toOption)
        .getOrElse(throw new NotFoundException("No such resource."))
      val caller = request.getSecurityContext.getUserPrincipal.asInstanceOf[SessionUser]
      val (resource, _) =
        ResourceAccess
          .require(SqlServer.getInstance().createDSLContext(), rid, caller.getUid, level)
      // And a resource of that kind.
      kind
        .filter(_ != resource.getKind)
        .foreach(named =>
          throw new NotFoundException(s"No ${ResourceAccess.kindWord(named)} $rid.")
        )
    }
  }
}

object PermissionFilter {

  /** The level an operation on one resource needs; None for an operation on none. */
  def levelOf(permission: Permission): Option[AccessLevel] =
    permission match {
      case Permission.READ  => Some(AccessLevel.Read)
      case Permission.WRITE => Some(AccessLevel.Write)
      case Permission.OWN   => Some(AccessLevel.Own)
      case _                => None
    }

  /** The kind a kind's own route names by its plural: `/v1/environments/{rid}` names ENVIRONMENT. */
  def kindNamedBy(route: String): Option[ResourceKindEnum] =
    route.split('/').filter(_.nonEmpty).toList match {
      case "v1" :: plural :: _ if !plural.startsWith("{") =>
        Try(KindNames.ofPlural(KindPlural.fromValue(plural))).toOption
      case _ => None
    }

  /** The route a request matched, as the contract spells it: `/v1/{kind}/{rid}`. */
  def routeOf(request: ContainerRequestContext): String =
    request.getUriInfo match {
      case matched: ExtendedUriInfo =>
        // The templates come last matched first: the method's, then its class's.
        val joined = matched.getMatchedTemplates.asScala.reverse.map(_.getTemplate).mkString("/")
        "/" + joined.split('/').filter(_.nonEmpty).mkString("/")
      case _ => ""
    }
}
