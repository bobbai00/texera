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

package org.apache.texera.amber.operator

import com.fasterxml.jackson.annotation.{JsonIgnore, JsonProperty, JsonPropertyDescription}
import com.kjetland.jackson.jsonSchema.annotations.{JsonSchemaInject, JsonSchemaTitle}
import org.apache.texera.amber.core.workflow.PythonEnvironmentRef
import org.apache.texera.amber.operator.metadata.annotations.UIWidget

/**
  * An operator whose workers run Python, in the environment version a compile for a run binds
  * it to: the newest version of the environment its user picks, which must be based on the
  * environment that comes with Texera the operator needs, if it needs one; else the newest
  * version of that one; else Default's.
  */
trait RunsInEnvironment {

  @JsonProperty(value = "environment", required = false)
  @JsonSchemaTitle("Environment")
  @JsonPropertyDescription(
    "The Python environment to run in. Without one, it runs in the one it needs, or in Default"
  )
  @JsonSchemaInject(json = UIWidget.UIWidgetEnvironment)
  var environment: Integer = null

  /**
    * The key of the environment that comes with Texera this operator needs, as
    * [[org.apache.texera.common.python.BuiltinEnvironments]] names it; None for none.
    */
  @JsonIgnore
  def requiredEnvironment: Option[String] = None

  /** What this operator asks for, as its physical operators carry it. */
  @JsonIgnore
  def requestedEnvironment: PythonEnvironmentRef.Requested =
    PythonEnvironmentRef.Requested(Option(environment).map(_.intValue), requiredEnvironment)
}
