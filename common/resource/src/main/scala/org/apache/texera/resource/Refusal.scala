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

import jakarta.ws.rs.{
  BadRequestException,
  ClientErrorException,
  ForbiddenException,
  NotFoundException,
  WebApplicationException
}

/**
  * A request the library does not carry out: the HTTP status that says why, and words for the
  * user. `Resources.create`, `Resources.update` and `ResourceAccess.require` raise it as a
  * `jakarta.ws.rs` exception. A service on `javax.ws.rs` cannot build one of those, so it calls
  * `tryCreate`, `tryUpdate` and `check`, which answer with the refusal, and raises its own.
  */
sealed abstract class Refusal(val status: Int) {
  def message: String

  /** The refusal as the exception a `jakarta.ws.rs` service answers with. */
  def exception: WebApplicationException
}

object Refusal {

  /** There is no such resource, or the user may not even read it: the two are told apart to no one. */
  case class NotFound(message: String) extends Refusal(404) {
    override def exception: WebApplicationException = new NotFoundException(message)
  }

  /** The user may read the resource, and may not do what was asked. */
  case class Forbidden(message: String) extends Refusal(403) {
    override def exception: WebApplicationException = new ForbiddenException(message)
  }

  /** What was asked is not something a resource can be or have. */
  case class BadRequest(message: String) extends Refusal(400) {
    override def exception: WebApplicationException = new BadRequestException(message)
  }

  /** What was asked cannot be done while something else stands as it is, which the message names. */
  case class Conflict(message: String) extends Refusal(409) {
    override def exception: WebApplicationException = new ClientErrorException(message, 409)
  }
}
