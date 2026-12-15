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

import io.dropwizard.auth.Auth
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{MediaType, Response}
import org.apache.texera.auth.SessionUser
import org.apache.texera.service.resource.ComputingUnitAttachmentResource.AttachRequest
import org.apache.texera.service.util.{FileSpaceInstance, UnitAttachments}

object ComputingUnitAttachmentResource {

  /**
    * What to give a unit. A request names at least one of the two lists; one it leaves out
    * names nothing.
    *
    * @param files    the files to give the unit, each by its place in the file space:
    *                 `datasets/7/3/raw/visits.csv`
    * @param versions the versions to give the unit whole, each by its place: `models/9/1`
    */
  case class AttachRequest(files: List[String], versions: List[String])
}

/**
  * What a computing unit is given of datasets and of models (design/file-space.md). A run reads
  * such files in its unit's folder of the file space, so whoever starts a run asks here for the
  * files its plan names, and for the versions its operators' code reads as folders, before it
  * hands the unit the plan, with the token of the user the run is for: the user must be one who
  * may run on the unit and read each version ([[UnitAttachments]]).
  */
@Path("/attachment")
@RolesAllowed(Array("REGULAR", "ADMIN"))
@Consumes(Array(MediaType.APPLICATION_JSON))
@Produces(Array(MediaType.APPLICATION_JSON))
class ComputingUnitAttachmentResource {

  /**
    * Gives computing unit `cuid` the files the request names, and every file of the versions it
    * names. Asked again, it leaves what the unit has and adds what it lacks.
    *
    * @return 204 once the unit has them; 400 for a request that names neither list, or a file
    *         or a version by what is no place of one; 403 when the user may not run on the
    *         unit, or may not read a version or it is not there; 404 for a file its version
    *         does not have; 409 when the unit has ended, or has no folder in the file space;
    *         503 when the unit stayed busy for as long as an attach waits, to be asked again
    */
  @POST
  @Path("/{cuid}")
  def attach(
      @PathParam("cuid") cuid: Int,
      request: AttachRequest,
      @Auth user: SessionUser
  ): Response = {
    val files = Option(request).flatMap(asked => Option(asked.files))
    val versions = Option(request).flatMap(asked => Option(asked.versions))
    if (files.isEmpty && versions.isEmpty)
      throw new BadRequestException(
        "The request names nothing to attach: {\"files\": [...], \"versions\": [...]}."
      )
    new UnitAttachments(FileSpaceInstance.getInstance())
      .attach(cuid, user.getUid, files.getOrElse(Nil), versions.getOrElse(Nil))
    Response.noContent().build()
  }
}
