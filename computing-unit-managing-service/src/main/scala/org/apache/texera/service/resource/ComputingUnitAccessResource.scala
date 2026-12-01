/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

package org.apache.texera.service.resource

import io.dropwizard.auth.Auth
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs.core.MediaType
import jakarta.ws.rs._
import org.apache.texera.auth.SessionUser
import org.apache.texera.auth.util.OwnerAccess
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.SqlServer.withTransaction
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.resource.{AccessLevel, ComputingUnits, ResourceAccess}
import org.apache.texera.service.resource.ComputingUnitAccessResource._
import org.jooq.{DSLContext, EnumType}

object ComputingUnitAccessResource {
  private def context: DSLContext =
    SqlServer
      .getInstance()
      .createDSLContext()

  case class AccessEntry(email: String, name: String, privilege: EnumType) {}

}

/**
  * Who a computing unit is shared with, by email: the access list every resource has, kept by the
  * one access rule ([[ComputingUnits.levelOf]]). None of it is open while the deployment does not
  * let units be shared.
  */
@Produces(Array(MediaType.APPLICATION_JSON))
@RolesAllowed(Array("REGULAR", "ADMIN"))
@Path("/access")
class ComputingUnitAccessResource {
  private def ensureSharingIsEnabled(): Unit = {
    if (!ComputingUnits.sharingEnabled) {
      throw new ForbiddenException(
        "The computing unit sharing feature is disabled by the administrator."
      )
    }
  }

  /**
    * Resolves an email to its user id, throwing a JAX-RS BadRequestException (400) when no
    * account matches — the service registers no ExceptionMapper for IllegalArgumentException,
    * so that would otherwise surface as an opaque HTTP 500. Shared by grant/revoke.
    */
  private def resolveUidByEmail(ctx: DSLContext, email: String): Integer =
    OwnerAccess
      .registeredUid(ctx, email)
      .getOrElse(throw new BadRequestException("User with the given email does not exist"))

  /** Refuses, with `refusal`, whoever may not change the unit, its access list included. */
  private def requireWriteAccess(
      ctx: DSLContext,
      cuid: Integer,
      uid: Integer,
      refusal: String
  ): Unit =
    if (ComputingUnits.levelOf(ctx, cuid, uid) < AccessLevel.Write) {
      throw new ForbiddenException(refusal)
    }

  /** Refuses any change to what the owner of the unit may do with it. */
  private def requireNotOwner(ctx: DSLContext, cuid: Integer, uid: Integer): Unit =
    OwnerAccess.requireNotOwner(ComputingUnits.levelOf(ctx, cuid, uid) == AccessLevel.Own)

  /** Who the unit is shared with. Its owner is not among them: owning it is no row of the list. */
  @GET
  @Produces(Array(MediaType.APPLICATION_JSON))
  @Path("/computing-unit/list/{cuid}")
  def getComputingUnitAccessList(
      @Auth user: SessionUser,
      @PathParam("cuid") cuid: Integer
  ): List[AccessEntry] = {
    ensureSharingIsEnabled()
    withTransaction(context) { ctx =>
      if (ComputingUnits.levelOf(ctx, cuid, user.getUid) < AccessLevel.Read) {
        throw new ForbiddenException(s"You do not have access to computing unit $cuid")
      }
      ResourceAccess
        .entries(ctx, cuid)
        .map(entry => AccessEntry(entry.email, entry.name, entry.privilege))
        .toList
    }
  }

  /** Shares the unit with the registered user of `email` at READ or WRITE, or changes what they have. */
  @PUT
  @Path("/computing-unit/grant/{cuid}/{email}/{privilege}")
  def grantAccess(
      @Auth user: SessionUser,
      @PathParam("cuid") cuid: Integer,
      @PathParam("email") email: String,
      @PathParam("privilege") privilege: PrivilegeEnum
  ): Unit = {
    ensureSharingIsEnabled()
    withTransaction(context) { ctx =>
      requireWriteAccess(ctx, cuid, user.getUid, "User does not have permission to grant access")
      val granteeId = resolveUidByEmail(ctx, email)
      requireNotOwner(ctx, cuid, granteeId)
      ResourceAccess.grant(ctx, cuid, granteeId, privilege)
    }
  }

  /** Takes back what the user of `email` was given; nothing happens when they were given nothing. */
  @DELETE
  @Path("/computing-unit/revoke/{cuid}/{email}")
  def revokeAccess(
      @Auth user: SessionUser,
      @PathParam("cuid") cuid: Integer,
      @PathParam("email") email: String
  ): Unit = {
    ensureSharingIsEnabled()
    withTransaction(context) { ctx =>
      requireWriteAccess(ctx, cuid, user.getUid, "User does not have permission to revoke access")
      val granteeId = resolveUidByEmail(ctx, email)
      requireNotOwner(ctx, cuid, granteeId)
      ResourceAccess.revoke(ctx, cuid, granteeId)
    }
  }

  /** The email of the unit's owner. A unit the caller may not use is one that is not there. */
  @GET
  @Path("/computing-unit/owner/{cuid}")
  def getOwner(
      @Auth user: SessionUser,
      @PathParam("cuid") cuid: Integer
  ): String = {
    ensureSharingIsEnabled()

    withTransaction(context) { ctx =>
      if (ComputingUnits.levelOf(ctx, cuid, user.getUid) < AccessLevel.Read) {
        // JAX-RS exception so it maps to 404: the service registers no ExceptionMapper
        // for IllegalArgumentException, which would otherwise surface as an HTTP 500.
        // Message style matches ComputingUnitManagingResource's nonexistent-unit error.
        throw new NotFoundException(s"Computing unit with cuid=$cuid does not exist.")
      }
      ctx
        .select(USER.EMAIL)
        .from(RESOURCE)
        .join(USER)
        .on(USER.UID.eq(RESOURCE.OWNER_UID))
        .where(RESOURCE.RID.eq(cuid))
        .fetchOne(USER.EMAIL)
    }
  }
}
