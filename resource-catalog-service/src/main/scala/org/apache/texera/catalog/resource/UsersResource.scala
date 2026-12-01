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
import org.apache.texera.catalog.Catalog
import org.apache.texera.catalog.api.UsersApi
import org.apache.texera.catalog.model.UserRef
import org.apache.texera.dao.SqlServer

/** The people a resource can be shared with, found by the email of their account. */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class UsersResource(@Context request: SecurityContext) extends UsersApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  override def getCurrentUser(): UserRef = {
    val user = Views.caller(security)
    new UserRef().uid(user.getUid).name(user.getName).email(user.getEmail)
  }

  /** The user with exactly this email. */
  override def findUser(email: String): UserRef = {
    if (email == null || email.trim.isEmpty)
      throw new BadRequestException("Give the email of the account to find.")
    Catalog
      .personByEmail(SqlServer.getInstance().createDSLContext(), email)
      .map(Views.userRef)
      .getOrElse(throw new NotFoundException(s"No account has the email ${email.trim}."))
  }
}
