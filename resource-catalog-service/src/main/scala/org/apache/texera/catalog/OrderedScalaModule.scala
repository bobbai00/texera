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

import com.fasterxml.jackson.module.scala._
import com.fasterxml.jackson.module.scala.deser.ScalaNumberDeserializersModule
import com.fasterxml.jackson.module.scala.introspect.ScalaAnnotationIntrospectorModule

/**
  * jackson-module-scala as [[DefaultScalaModule]] has it, without its reader of untyped values.
  * That reader turns a JSON object of unknown shape into a Scala Map, which keeps no order,
  * and what a message holds (a tool call's arguments above all) must be stored and answered
  * with its keys in the order they came: the model reads back exactly what it wrote. Without
  * it Jackson reads such an object into a LinkedHashMap, which keeps the order.
  */
object OrderedScalaModule
    extends JacksonModule
    with IteratorModule
    with EnumerationModule
    with OptionModule
    with SeqModule
    with IterableModule
    with TupleModule
    with MapModule
    with SetModule
    with ScalaNumberDeserializersModule
    with ScalaAnnotationIntrospectorModule
    with EitherModule
    with SymbolModule {
  override def getModuleName: String = "OrderedScalaModule"
}
