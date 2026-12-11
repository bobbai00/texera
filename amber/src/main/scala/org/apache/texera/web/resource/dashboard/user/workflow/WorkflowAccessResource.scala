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

package org.apache.texera.web.resource.dashboard.user.workflow

import io.dropwizard.auth.Auth
import org.apache.texera.auth.SessionUser
import org.apache.texera.auth.util.OwnerAccess
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum}
import org.apache.texera.resource.{AccessLevel, ResourceAccess}
import org.apache.texera.web.model.common.AccessEntry
import org.apache.texera.web.resource.dashboard.user.workflow.WorkflowAccessResource.context
import org.jooq.DSLContext

import java.util
import javax.annotation.security.RolesAllowed
import javax.ws.rs._
import javax.ws.rs.core.MediaType
import scala.jdk.CollectionConverters._

object WorkflowAccessResource {
  private def context: DSLContext =
    SqlServer
      .getInstance()
      .createDSLContext()
}

/**
  * Who a workflow is shared with, by email. The access list is the resource's, kept by
  * [[ResourceAccess]]; these endpoints name people by email and answer as they always have.
  */
@Produces(Array(MediaType.APPLICATION_JSON))
@RolesAllowed(Array("REGULAR", "ADMIN"))
@Path("/access/workflow")
class WorkflowAccessResource() {

  /** The uid of the workflow's owner, or None when `wid` is not a workflow's id. */
  private def ownerUid(wid: Integer): Option[Integer] =
    Option(
      context
        .select(RESOURCE.OWNER_UID)
        .from(RESOURCE)
        .where(RESOURCE.RID.eq(wid).and(RESOURCE.KIND.eq(ResourceKindEnum.WORKFLOW)))
        .fetchOne(RESOURCE.OWNER_UID)
    )

  /**
    * This method returns the owner of a workflow
    *
    * @param wid ,  workflow id
    * @return ownerEmail,  the owner's email
    */
  @GET
  @Path("/owner/{wid}")
  def getOwner(@PathParam("wid") wid: Integer): String = {
    val owner = ownerUid(wid).getOrElse(throw new NotFoundException(s"Workflow $wid not found"))
    context.select(USER.EMAIL).from(USER).where(USER.UID.eq(owner)).fetchOne(USER.EMAIL)
  }

  /**
    * Returns information about all current shared access of the given workflow, to whoever may
    * read it.
    *
    * @param wid workflow id
    * @return a List of email/name/permission
    */
  @GET
  @Path("/list/{wid}")
  def getAccessList(
      @PathParam("wid") wid: Integer,
      @Auth user: SessionUser
  ): util.List[AccessEntry] = {
    if (Workflows.levelOf(wid, user.getUid) < AccessLevel.Read) {
      throw new ForbiddenException(s"You do not have access to workflow $wid")
    }
    ResourceAccess
      .entries(context, wid)
      .map(entry => AccessEntry(entry.email, entry.name, entry.privilege))
      .asJava
  }

  /**
    * This method shares a workflow to a user with a specific access type
    *
    * @param wid       the given workflow
    * @param email     the email which the access is given to
    * @param privilege the type of Access given to the target user: READ or WRITE
    * @return rejection if user not permitted to share the workflow or Success Message
    */
  @PUT
  @Path("/grant/{wid}/{email}/{privilege}")
  def grantAccess(
      @PathParam("wid") wid: Integer,
      @PathParam("email") email: String,
      @PathParam("privilege") privilege: String,
      @Auth user: SessionUser
  ): Unit = {
    val granteeUid = OwnerAccess.registeredUid(context, email)
    val isModifyingOwnAccess = granteeUid.contains(user.getUid)
    val level = Workflows.levelOf(wid, user.getUid)

    // Users can only modify their own access if they already have access
    if (isModifyingOwnAccess && level == AccessLevel.None) {
      throw new BadRequestException("You cannot grant access to yourself!")
    }

    // Must have write access to modify access levels (including your own)
    if (level < AccessLevel.Write) {
      throw new ForbiddenException(s"You do not have permission to modify workflow $wid")
    }

    val granted = PrivilegeEnum.lookupLiteral(privilege)
    if (granted != PrivilegeEnum.READ && granted != PrivilegeEnum.WRITE) {
      throw new BadRequestException(
        s"Share with READ or WRITE, not $privilege; to take access back, revoke it."
      )
    }
    val userUid =
      granteeUid.getOrElse(throw new BadRequestException(s"No registered user with email $email"))
    if (ownerUid(wid).contains(userUid)) {
      // amber is on javax JAX-RS, so it raises its own ForbiddenException with the shared message.
      throw new ForbiddenException(OwnerAccess.ownerChangeRefused)
    }

    ResourceAccess.grant(context, wid, userUid, granted)
  }

  /**
    * This method identifies the user access level of the given workflow
    *
    * @param wid   the given workflow
    * @param email the email of the use whose access is about to be removed
    * @return message indicating a success message
    */
  @DELETE
  @Path("/revoke/{wid}/{email}")
  def revokeAccess(
      @PathParam("wid") wid: Integer,
      @PathParam("email") email: String,
      @Auth user: SessionUser
  ): Unit = {
    val targetUserUid = OwnerAccess
      .registeredUid(context, email)
      .getOrElse(throw new BadRequestException(s"User $email Not Found!"))

    // Prevent owner from revoking their own access
    if (ownerUid(wid).contains(targetUserUid)) {
      throw new ForbiddenException("The owner cannot revoke their own access")
    }

    // Allow if: (1) user has WRITE access, OR (2) user is revoking their own access
    val isRevokingOwnAccess = targetUserUid == user.getUid
    if (Workflows.levelOf(wid, user.getUid) < AccessLevel.Write && !isRevokingOwnAccess) {
      throw new ForbiddenException(s"You do not have permission to modify workflow $wid")
    }

    // A wid that is not a workflow's id reaches here only as the caller's own revocation: the
    // access list of a resource of another kind is not this endpoint's to change.
    if (ownerUid(wid).isDefined) {
      ResourceAccess.revoke(context, wid, targetUserUid)
    }
  }
}
