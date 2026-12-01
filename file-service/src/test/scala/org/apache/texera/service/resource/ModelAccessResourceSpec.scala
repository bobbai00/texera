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

package org.apache.texera.service.resource

import jakarta.ws.rs.core.Response
import org.apache.texera.amber.core.storage.Models
import org.apache.texera.auth.SessionUser
import org.apache.texera.dao.ResourceFixtures
import org.apache.texera.service.resource.ResourceSharing.AccessEntry

class ModelAccessResourceSpec extends AccessResourceBehaviors(Models) {

  private lazy val accessResource = new ModelAccessResource()

  override protected def insertResource(
      name: String,
      description: String,
      isPublic: Boolean,
      ownerUid: Integer
  ): Integer =
    ResourceFixtures.model(
      getDSLContext,
      ownerUid,
      name,
      description,
      isPublic,
      repositoryName = name,
      framework = "pytorch"
    )

  override protected def isPublicOf(id: Integer): Option[java.lang.Boolean] =
    Models.find(getDSLContext, id).map(_.isPublic)

  override protected def grant(
      id: Integer,
      email: String,
      privilege: String,
      user: SessionUser
  ): Response =
    accessResource.grantAccess(id, email, privilege, user)

  override protected def revoke(id: Integer, email: String, user: SessionUser): Response =
    accessResource.revokeAccess(id, email, user)

  override protected def accessListOf(
      id: Integer,
      user: SessionUser
  ): java.util.List[AccessEntry] =
    accessResource.getAccessList(id, user)

  override protected def ownerEmail(id: Integer, user: SessionUser): String =
    accessResource.getOwnerEmailOfModel(id, user)
}
