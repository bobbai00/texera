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

package org.apache.texera.common.compiler

import org.apache.texera.amber.core.workflow.{BoundEnvironment, PythonEnvironmentRef}

/**
  * Binds what a Python operator asks for to the environment version the plan's user runs it in,
  * and to the builds of that version a computing unit runs.
  */
trait PythonEnvironmentResolver {

  /**
    * @throws PythonEnvironmentNotResolved if the operator cannot run in what it asks for: why,
    *                                      for the user who runs the workflow
    */
  def resolve(requested: PythonEnvironmentRef.Requested): BoundEnvironment

  /**
    * Whether `environment`, which [[resolve]] bound, runs its GPU build: its operators then run on
    * the nodes of the computing unit that have a GPU.
    */
  def onGpu(environment: BoundEnvironment): Boolean = false
}

/**
  * Why what a Python operator asks for cannot be made part of a plan to run: the error of that
  * operator, in words for the user who runs the workflow.
  */
final class PythonEnvironmentNotResolved(message: String) extends RuntimeException(message)

object PythonEnvironmentNotResolved {

  /** The operator needs the built-in environment `name`, which this Texera does not have. */
  def noSuchBuiltin(name: String): PythonEnvironmentNotResolved =
    new PythonEnvironmentNotResolved(
      s"This operator needs the $name environment, which this Texera does not have: an " +
        "administrator removed it."
    )

  /** The environment picked for the operator is none the plan's user may use. */
  def noSuchPicked(rid: Int): PythonEnvironmentNotResolved =
    new PythonEnvironmentNotResolved(
      s"The environment picked for this operator (id $rid) is not one you can use: it was " +
        "removed, or it is someone else's and is not shared with you. Pick another, or none."
    )

  /** The environment picked for the operator is not based on the one it needs. */
  def notBasedOn(picked: String, needed: String): PythonEnvironmentNotResolved =
    new PythonEnvironmentNotResolved(
      s"$picked is not based on $needed, which this operator needs. Pick an environment based " +
        s"on $needed, or none."
    )

  /** There is no Default yet, which every environment is based on. */
  val noDefault: PythonEnvironmentNotResolved =
    new PythonEnvironmentNotResolved("Default is not there yet, so no Python can run.")

  /** A build of the version the operator is bound to failed. */
  def notBuilt(title: String, error: String): PythonEnvironmentNotResolved =
    new PythonEnvironmentNotResolved(s"$title could not be built: $error")
}
