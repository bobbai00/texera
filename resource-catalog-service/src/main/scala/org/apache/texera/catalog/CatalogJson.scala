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

package org.apache.texera.catalog

import com.fasterxml.jackson.annotation.JsonInclude.Include.{ALWAYS, NON_ABSENT}
import com.fasterxml.jackson.annotation.{JsonInclude, JsonSetter, Nulls}
import com.fasterxml.jackson.databind.introspect.{
  Annotated,
  AnnotatedMethod,
  NopAnnotationIntrospector
}
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.databind.{JavaType, Module, ObjectMapper, SerializationFeature}

/**
  * The contract's JSON, as the service reads and writes it: a date-time is a string, and a field
  * that is absent is left out. What is open in the contract keeps every entry it has, in its
  * order, those that hold nothing included: a cell of a row that has no value, or a setting that
  * a batch of changes clears. An entry of any other list or map is what the contract says it is,
  * and never null.
  */
object CatalogJson {
  def configure(mapper: ObjectMapper): ObjectMapper =
    mapper
      .registerModule(OrderedScalaModule)
      .registerModule(NoNullEntries)
      .disable(SerializationFeature.WRITE_DATES_AS_TIMESTAMPS)
      .setDefaultPropertyInclusion(JsonInclude.Value.construct(NON_ABSENT, ALWAYS))

  /** Refuses a null in a list or a map, unless what it holds is open in the contract. */
  private object NoNullEntries extends SimpleModule {
    override def setupModule(context: Module.SetupContext): Unit =
      context.insertAnnotationIntrospector(new NopAnnotationIntrospector {
        override def findSetterInfo(property: Annotated): JsonSetter.Value = {
          val held = property match {
            case setter: AnnotatedMethod if setter.getParameterCount == 1 =>
              setter.getParameterType(0)
            case other => other.getType
          }
          if (held.isContainerType && !isOpen(held)) JsonSetter.Value.forContentNulls(Nulls.FAIL)
          else JsonSetter.Value.empty()
        }
      })

    /** Whether what the contract leaves open, read as plain objects, is anywhere in a type. */
    private def isOpen(held: JavaType): Boolean =
      held.isJavaLangObject || Option(held.getContentType).exists(isOpen)
  }
}
