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

import org.apache.texera.amber.core.workflow.PythonEnvironment
import org.apache.texera.common.python.PythonRequirements
import org.apache.texera.dao.SqlServer
import org.apache.texera.resource.Environments

/**
  * Resolves the name an operator gives its Python environment to an environment of the catalog
  * that user `uid` may read ([[Environments.named]]): their own of that name, else a built-in
  * one, else one shared with them. What the plan carries is what the environment's newest
  * version adds, with what the versions under it add, short of Default, whose packages a
  * computing unit's Python already has.
  *
  * A computing unit installs those packages when the run starts, until runs use the
  * environment's build instead.
  */
final class CatalogEnvironmentResolver(uid: Integer) extends PythonEnvironmentResolver {

  override def resolve(name: String): PythonEnvironment = {
    val ctx = SqlServer.getInstance().createDSLContext()
    val newest = Environments
      .named(ctx, uid, name)
      .flatMap(environment => Environments.newest(ctx, environment.getRid))
      .getOrElse(throw PythonEnvironmentNotResolved.noSuchEnvironment(name))
    // Base first; Default's versions, which are based on none, add nothing here.
    val added = Environments
      .chain(ctx, newest.getEvid)
      .filter(_.getBaseEvid != null)
      .reverse
      .flatMap(_.getRequirements.toSeq)
    PythonRequirements.canonicalLines(added) match {
      case Right(lines)  => PythonEnvironment(name, lines)
      case Left(problem) => throw PythonEnvironmentNotResolved.notInstallable(name, problem)
    }
  }
}
