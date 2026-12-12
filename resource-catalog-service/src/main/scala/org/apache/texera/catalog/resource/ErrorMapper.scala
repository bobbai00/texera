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

import com.typesafe.scalalogging.LazyLogging
import jakarta.ws.rs.WebApplicationException
import jakarta.ws.rs.core.{MediaType, Response}
import jakarta.ws.rs.ext.{ExceptionMapper, Provider}
import org.glassfish.jersey.server.ParamException
import org.jooq.exception.DataAccessException

/**
  * Answers a refused or failed request in the contract's error shape, `{code, message}`: the
  * code names the kind of refusal in words, and the message is for the person who asked.
  * What is not a refusal is logged and answered without its detail.
  */
@Provider
class ErrorMapper extends ExceptionMapper[Throwable] with LazyLogging {

  override def toResponse(error: Throwable): Response =
    error match {
      // A path that names no kind or no number names nothing; any other value that cannot be
      // read is the caller's mistake.
      case unread: ParamException =>
        unread match {
          case _: ParamException.UriParamException =>
            answer(404, ErrorMapper.codeOf(404), "There is nothing at this address.")
          case _ =>
            answer(
              400,
              ErrorMapper.codeOf(400),
              s"The value of ${unread.getParameterName} cannot be read."
            )
        }
      case refused: WebApplicationException =>
        val status = refused.getResponse.getStatus
        if (status >= 500) logger.error("The request failed.", refused)
        answer(
          status,
          ErrorMapper.codeOf(status),
          Option(refused.getMessage).getOrElse(ErrorMapper.codeOf(status))
        )
      // Two requests that made the same thing at once: the second clashes with the first.
      case clash: DataAccessException if clash.sqlState == "23505" =>
        answer(409, ErrorMapper.codeOf(409), "That is already there: it was made just now.")
      case other =>
        logger.error("The request failed.", other)
        answer(500, ErrorMapper.codeOf(500), "The request could not be answered.")
    }

  private def answer(status: Int, code: String, message: String): Response =
    Response
      .status(status)
      .`type`(MediaType.APPLICATION_JSON_TYPE)
      .entity(java.util.Map.of("code", code, "message", message))
      .build()
}

object ErrorMapper {
  def codeOf(status: Int): String =
    status match {
      case 400           => "bad_request"
      case 401           => "unauthorized"
      case 403           => "forbidden"
      case 404           => "not_found"
      case 405           => "not_allowed"
      case 409           => "conflict"
      case 415           => "unsupported_media_type"
      case 422           => "unprocessable"
      case s if s >= 500 => "failed"
      case _             => "refused"
    }
}
