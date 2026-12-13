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

import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  PythonEnvironmentRef
}
import org.apache.texera.common.python.{BuiltinEnvironments, PythonRuntime}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  EnvironmentHardwareEnum,
  ResourceKindEnum
}
import org.apache.texera.dao.jooq.generated.tables.records.{
  EnvironmentRecord,
  EnvironmentVersionRecord
}
import org.apache.texera.resource.{AccessLevel, Environments, ResourceAccess}
import org.jooq.DSLContext

/**
  * Binds what an operator asks for to an environment version of the catalog that user `uid` may
  * use, and to the builds of it a computing unit runs, for this release's pyamber and this
  * cluster's processor: on CPUs, or on GPUs for a version made for GPUs when the unit has a node
  * with a GPU (`gpu`).
  *
  *  - An environment picked for the operator runs its newest version, if `uid` may read it and
  *    it is based on the environment that comes with Texera the operator needs, if it needs one.
  *  - Else the operator runs the newest version of the one it needs.
  *  - Else it runs Default's newest version.
  *
  * A build that is not there is asked for, with the builds under it: a release that changes
  * pyamber's packages builds a version again the first time a run needs it. The run's computing
  * unit waits for a build that is being made; a build that failed is the error of every operator
  * bound to it.
  */
final class CatalogEnvironmentResolver(uid: Integer, gpu: Boolean = false)
    extends PythonEnvironmentResolver {

  // The builds this resolver bound to GPU builds, by the key of the version's own.
  private val onGpuBuilds = java.util.concurrent.ConcurrentHashMap.newKeySet[String]()

  override def onGpu(environment: BoundEnvironment): Boolean =
    onGpuBuilds.contains(environment.top.key)

  override def resolve(requested: PythonEnvironmentRef.Requested): BoundEnvironment = {
    val ctx = SqlServer.getInstance().createDSLContext()
    val needed = requested.required.map(key =>
      Environments
        .builtin(ctx, key)
        .getOrElse(throw PythonEnvironmentNotResolved.noSuchBuiltin(builtinName(key)))
    )
    val (envid, version) = requested.picked match {
      case Some(rid) => picked(ctx, rid, needed)
      case None =>
        val builtin = needed
          .orElse(Environments.builtin(ctx, BuiltinEnvironments.Default))
          .getOrElse(throw PythonEnvironmentNotResolved.noDefault)
        (builtin.getEnvid, newestOf(ctx, builtin.getEnvid))
    }
    val name = nameOf(ctx, envid)
    val title = s"$name, version ${version.getVno}"
    val hardware =
      if (gpu && version.getGpu) EnvironmentHardwareEnum.GPU else EnvironmentHardwareEnum.CPU
    val top = Environments.build(
      ctx,
      version.getEvid,
      hardware,
      PythonRuntime.digest,
      PythonRuntime.arch
    )
    if (hardware == EnvironmentHardwareEnum.GPU) onGpuBuilds.add(top.getBuildKey)
    val builds = Environments.buildChain(ctx, top).map { build =>
      build.getStatus match {
        case EnvironmentBuildStatusEnum.READY =>
          EnvironmentBuild(
            build.getBuildKey,
            Some(build.getArchiveSha256),
            Some(build.getArchiveBytes.longValue)
          )
        case EnvironmentBuildStatusEnum.FAILED =>
          throw PythonEnvironmentNotResolved.notBuilt(
            title,
            Option(build.getError).filter(_.nonEmpty).getOrElse("its build failed.")
          )
        case _ => EnvironmentBuild(build.getBuildKey, None, None)
      }
    }
    BoundEnvironment(name, envid.intValue, version.getVno.intValue, builds)
  }

  /**
    * Environment `rid`, which was picked for an operator, and its newest version.
    *
    * @param needed the built-in environment the operator needs, which the picked one must be
    *               based on
    */
  private def picked(
      ctx: DSLContext,
      rid: Int,
      needed: Option[EnvironmentRecord]
  ): (Integer, EnvironmentVersionRecord) = {
    val envid = Integer.valueOf(rid)
    if (ResourceAccess.levelOf(ctx, envid, uid, ResourceKindEnum.ENVIRONMENT) < AccessLevel.Read) {
      throw PythonEnvironmentNotResolved.noSuchPicked(rid)
    }
    val newest = newestOf(ctx, envid)
    needed.foreach { builtin =>
      if (!Environments.chain(ctx, newest.getEvid).exists(_.getEnvid == builtin.getEnvid)) {
        throw PythonEnvironmentNotResolved.notBasedOn(
          nameOf(ctx, envid),
          nameOf(ctx, builtin.getEnvid)
        )
      }
    }
    (envid, newest)
  }

  // Every environment has a version: it is made with its first.
  private def newestOf(ctx: DSLContext, envid: Integer): EnvironmentVersionRecord =
    Environments
      .newest(ctx, envid)
      .getOrElse(throw new IllegalStateException(s"Environment $envid has no version."))

  private def nameOf(ctx: DSLContext, envid: Integer): String =
    ResourceAccess
      .find(ctx, envid, uid)
      .map(_._1.getName)
      .getOrElse(throw new IllegalStateException(s"Environment $envid is not a resource."))

  // What Texera's list calls a built-in environment, which may be gone from the catalog.
  private def builtinName(key: String): String =
    BuiltinEnvironments.get(key).map(_.name).getOrElse(key)
}
