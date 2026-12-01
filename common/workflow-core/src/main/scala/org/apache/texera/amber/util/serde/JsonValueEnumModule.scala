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

package org.apache.texera.amber.util.serde

import com.fasterxml.jackson.core.JsonParser
import com.fasterxml.jackson.databind.deser.std.StdDeserializer
import com.fasterxml.jackson.databind.deser.{
  BeanDeserializerFactory,
  ContextualDeserializer,
  Deserializers
}
import com.fasterxml.jackson.databind.module.SimpleModule
import com.fasterxml.jackson.databind.{
  BeanDescription,
  BeanProperty,
  DeserializationConfig,
  DeserializationContext,
  JsonDeserializer,
  Module
}

/**
  * Reads an enum that declares its JSON value with `@JsonValue` by that value, as Jackson does on
  * its own, and as the engine does through `JSONUtils.objectMapper`.
  *
  * Dropwizard's mappers carry its `FuzzyEnumModule`, which matches every enum loosely on the
  * constants' names and steps aside only for a `@JsonCreator` or Jackson annotations on the
  * constants, not for a `@JsonValue`: it refuses a hash join's "left outer" for `LEFT_OUTER`.
  * Jackson asks the module registered last first, so registered after Dropwizard's, this one takes
  * these enums back; every other enum it leaves to the modules before it.
  */
class JsonValueEnumModule extends SimpleModule("JsonValueEnumModule") {

  override def setupModule(context: Module.SetupContext): Unit = {
    super.setupModule(context)
    context.addDeserializers(new Deserializers.Base {
      override def findEnumDeserializer(
          enumClass: Class[_],
          config: DeserializationConfig,
          beanDesc: BeanDescription
      ): JsonDeserializer[_] =
        if (beanDesc.findJsonValueAccessor() == null) null
        else new JsonValueEnumModule.JacksonEnumDeserializer(beanDesc)
    })
  }
}

object JsonValueEnumModule {

  /**
    * Turns into the deserializer Jackson builds for the enum when no module steps in, once
    * Jackson contextualizes it: building that one takes the context `findEnumDeserializer` lacks.
    */
  private final class JacksonEnumDeserializer(beanDesc: BeanDescription)
      extends StdDeserializer[AnyRef](beanDesc.getType)
      with ContextualDeserializer {

    override def createContextual(
        ctxt: DeserializationContext,
        property: BeanProperty
    ): JsonDeserializer[_] =
      ctxt.handleSecondaryContextualization(
        // A factory with no modules has no module's deserializers to choose: it builds Jackson's.
        BeanDeserializerFactory.instance.createEnumDeserializer(ctxt, beanDesc.getType, beanDesc),
        property,
        beanDesc.getType
      )

    override def deserialize(p: JsonParser, ctxt: DeserializationContext): AnyRef =
      createContextual(ctxt, null).deserialize(p, ctxt).asInstanceOf[AnyRef]
  }
}
