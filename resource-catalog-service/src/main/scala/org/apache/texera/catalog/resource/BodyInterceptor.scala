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

import com.fasterxml.jackson.core.{JsonParseException, JsonProcessingException}
import com.fasterxml.jackson.databind.JsonMappingException
import com.fasterxml.jackson.databind.exc.{
  InvalidNullException,
  MismatchedInputException,
  ValueInstantiationException
}
import jakarta.ws.rs.BadRequestException
import jakarta.ws.rs.ext.{Provider, ReaderInterceptor, ReaderInterceptorContext}

import scala.jdk.CollectionConverters._

/**
  * Refuses a body that is not what its route takes, and says where in it the mistake is and what
  * belongs there, so that whoever wrote it, an agent above all, can mend it.
  */
@Provider
class BodyInterceptor extends ReaderInterceptor {
  import BodyInterceptor._

  override def aroundReadFrom(body: ReaderInterceptorContext): AnyRef =
    try body.proceed()
    catch {
      case empty: InvalidNullException =>
        throw refusal(empty, s"${placeOf(empty)} must not be null.")
      case misfit: MismatchedInputException =>
        throw refusal(misfit, s"${placeOf(misfit)} must be ${wordsFor(misfit.getTargetType)}.")
      case unknown: ValueInstantiationException =>
        throw refusal(
          unknown,
          s"${placeOf(unknown)} must be ${wordsFor(unknown.getType.getRawClass)}."
        )
      case broken: JsonProcessingException if isBroken(broken) || isBroken(broken.getCause) =>
        throw refusal(broken, "The body is not whole JSON.")
    }
}

object BodyInterceptor {

  private def refusal(unread: JsonProcessingException, why: String): BadRequestException =
    new BadRequestException(why, unread)

  /** Whether the text is no JSON, rather than JSON of another shape. */
  private def isBroken(error: Throwable): Boolean = error.isInstanceOf[JsonParseException]

  /** Where in the body a mistake is, as code would name the place: `operations[0].reads.input-0`. */
  private def placeOf(mistaken: JsonMappingException): String =
    mistaken.getPath.asScala
      .map(step => Option(step.getFieldName).fold(s"[${step.getIndex}]")(name => s".$name"))
      .mkString
      .stripPrefix(".") match {
      case "" => "The body"
      case at => at
    }

  /** What a place that takes values of this class holds, in words. */
  private def wordsFor(taken: Class[_]): String =
    if (taken.isEnum) taken.getEnumConstants.mkString("one of ", ", ", "")
    else if (classOf[java.util.Collection[_]].isAssignableFrom(taken)) "a list"
    else if (taken == classOf[String]) "text"
    else if (taken == classOf[Integer]) "a whole number"
    else if (taken == classOf[java.lang.Boolean]) "true or false"
    else "an object"
}
