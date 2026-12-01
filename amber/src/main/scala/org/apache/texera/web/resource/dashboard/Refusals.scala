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

package org.apache.texera.web.resource.dashboard

import org.apache.texera.resource.Refusal

import javax.ws.rs.{BadRequestException, ForbiddenException, NotFoundException}

/**
  * A refusal of the resource library as this service answers it. This service is on
  * `javax.ws.rs` and the library raises `jakarta.ws.rs` exceptions, which cannot be built here:
  * so this service calls the library's functions that answer with the refusal, and raises it as
  * its own exception.
  */
object Refusals {

  def raise(refusal: Refusal): Nothing =
    throw (refusal match {
      case Refusal.NotFound(message)   => new NotFoundException(message)
      case Refusal.Forbidden(message)  => new ForbiddenException(message)
      case Refusal.BadRequest(message) => new BadRequestException(message)
    })

  /** The answer, when the library gave one. */
  def orRaise[T](answer: Either[Refusal, T]): T = answer.fold(raise, identity)
}
