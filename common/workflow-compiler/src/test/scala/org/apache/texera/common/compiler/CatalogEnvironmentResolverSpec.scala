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
import org.apache.texera.common.python.{BuiltinEnvironments, PythonRuntime}
import org.apache.texera.dao.DatabaseFlatSpec
import org.apache.texera.dao.jooq.generated.Tables.{ENVIRONMENT_BUILD, RESOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  EnvironmentHardwareEnum,
  PrivilegeEnum,
  UserRoleEnum
}
import org.apache.texera.dao.jooq.generated.tables.records.EnvironmentBuildRecord
import org.apache.texera.resource.{Environments, ResourceAccess}

/**
  * What `CatalogEnvironmentResolver` binds what an operator asks for to, in a catalog with the
  * environments that come with Texera: the version, for the user who runs the workflow, and the
  * builds of it a computing unit runs.
  */
class CatalogEnvironmentResolverSpec extends DatabaseFlatSpec() {

  private var owner: Integer = _
  private var other: Integer = _

  private def user(name: String): Integer =
    getDSLContext
      .insertInto(USER)
      .set(USER.NAME, name)
      .set(USER.EMAIL, s"$name@example.com")
      .set(USER.ROLE, UserRoleEnum.REGULAR)
      .returning(USER.UID)
      .fetchOne()
      .getUid

  override protected def onBeforeAll(): Unit = {
    owner = user("resolver-owner")
    other = user("resolver-other")
  }

  /** Every environment goes, each before the ones it is based on, and the built-ins come back. */
  override protected def onBeforeEach(): Unit = {
    removeEnvironments()
    Environments.syncBuiltins(getDSLContext)
  }

  private def removeEnvironments(): Unit =
    Iterator
      .continually(
        getDSLContext.execute(
          """DELETE FROM texera_db.resource r
            |WHERE r.kind = 'ENVIRONMENT' AND NOT EXISTS (
            |  SELECT 1 FROM texera_db.environment_version v
            |  JOIN texera_db.environment_version b ON b.evid = v.base_evid
            |  WHERE b.envid = r.rid AND v.envid <> r.rid)""".stripMargin
        )
      )
      .takeWhile(_ > 0)
      .foreach(_ => ())

  /** Every build goes, each before the ones it stacks on, as no release built any yet. */
  private def removeBuilds(): Unit =
    Iterator
      .continually(
        getDSLContext.execute(
          """DELETE FROM texera_db.environment_build b
            |WHERE NOT EXISTS (
            |  SELECT 1 FROM texera_db.environment_build c WHERE c.base_bid = b.bid)""".stripMargin
        )
      )
      .takeWhile(_ > 0)
      .foreach(_ => ())

  private def resolve(
      uid: Integer,
      picked: Option[Int] = None,
      required: Option[String] = None
  ): BoundEnvironment =
    new CatalogEnvironmentResolver(uid).resolve(PythonEnvironmentRef.Requested(picked, required))

  private def refusal(
      uid: Integer,
      picked: Option[Int] = None,
      required: Option[String] = None
  ): String =
    intercept[PythonEnvironmentNotResolved](resolve(uid, picked, required)).getMessage

  /**
    * `owner`'s environment `name`, on the newest version of `base`, or of Default; made for GPUs
    * too when `gpu`.
    */
  private def environment(name: String, base: Option[Int] = None, gpu: Boolean = false): Int =
    Environments
      .create(
        getDSLContext,
        owner,
        name,
        None,
        base.map(rid => Environments.Base(Integer.valueOf(rid), None)),
        Seq("tabulate==0.9.0"),
        gpu = gpu
      )
      .fold(refusal => fail(refusal.message), identity)
      .intValue

  private def builtin(key: String): Int =
    Environments.builtin(getDSLContext, key).get.getEnvid.intValue

  /** Where a build of version `version` of environment `rid` is, for this cluster's processor. */
  private def placeOf(rid: Int, version: Int, hardware: String, key: String): String =
    s"$rid/$version/$hardware-${PythonRuntime.arch}-${key.take(12)}"

  private def buildOf(key: String): EnvironmentBuildRecord =
    getDSLContext
      .selectFrom(ENVIRONMENT_BUILD)
      .where(ENVIRONMENT_BUILD.BUILD_KEY.eq(key))
      .fetchOne()

  /** Marks build `key` made, as the unit manager does when its builder is done. */
  private def made(key: String, sha256: String, bytes: Long): Unit =
    getDSLContext
      .update(ENVIRONMENT_BUILD)
      .set(ENVIRONMENT_BUILD.STATUS, EnvironmentBuildStatusEnum.READY)
      .set(ENVIRONMENT_BUILD.PYTHON_FULL, "3.12.11")
      .set(ENVIRONMENT_BUILD.PACKAGES, Array("numpy==2.1.0"))
      .set(ENVIRONMENT_BUILD.ARCHIVE_SHA256, sha256)
      .set(ENVIRONMENT_BUILD.ARCHIVE_BYTES, java.lang.Long.valueOf(bytes))
      .where(ENVIRONMENT_BUILD.BUILD_KEY.eq(key))
      .execute()

  /** Marks build `key` failed, with `error`, as the unit manager does. */
  private def failed(key: String, error: String): Unit =
    getDSLContext
      .update(ENVIRONMENT_BUILD)
      .set(ENVIRONMENT_BUILD.STATUS, EnvironmentBuildStatusEnum.FAILED)
      .set(ENVIRONMENT_BUILD.ERROR, error)
      .where(ENVIRONMENT_BUILD.BUILD_KEY.eq(key))
      .execute()

  private val Plotting = Some(BuiltinEnvironments.Plotting)

  "CatalogEnvironmentResolver" should
    "bind an operator that asks for nothing to Default's newest version, on its build for this release" in {
    val bound = resolve(owner)

    (bound.name, bound.rid, bound.version) shouldBe (("Default", builtin("default"), 1))
    bound.builds should have size 1
    // Not made yet: the unit that runs the plan waits for it at its place, which is under its
    // environment and its version.
    bound.top.place shouldBe placeOf(builtin("default"), 1, "cpu", bound.top.key)
    val build = buildOf(bound.top.key)
    build.getStatus shouldBe EnvironmentBuildStatusEnum.PENDING
    build.getHardware shouldBe EnvironmentHardwareEnum.CPU
    build.getRuntimeDigest shouldBe PythonRuntime.digest
    build.getArch shouldBe PythonRuntime.arch
    // Each operator that asks for it is bound to the same build.
    resolve(other) shouldBe bound
  }

  it should "bind an operator that needs an environment that comes with Texera to its newest version, on Default's build" in {
    val bound = resolve(owner, required = Plotting)

    (bound.name, bound.rid, bound.version) shouldBe (("Plotting", builtin("plotting"), 1))
    bound.builds.map(_.key) shouldBe Seq(bound.top.key, resolve(owner).top.key)
    buildOf(bound.top.key).getBaseBid shouldBe buildOf(bound.builds(1).key).getBid
    // Each build is under its own environment: Plotting's, then Default's.
    bound.builds.map(_.place) shouldBe Seq(
      placeOf(builtin("plotting"), 1, "cpu", bound.top.key),
      placeOf(builtin("default"), 1, "cpu", bound.builds(1).key)
    )
  }

  it should "ask for the builds that are not there, as after a release that changed pyamber's packages" in {
    removeBuilds()

    val bound = resolve(owner, required = Plotting)

    bound.builds.map(build => buildOf(build.key).getStatus) shouldBe
      Seq(EnvironmentBuildStatusEnum.PENDING, EnvironmentBuildStatusEnum.PENDING)
    getDSLContext.fetchCount(ENVIRONMENT_BUILD) shouldBe 2
  }

  it should "bind the environment picked for an operator to its newest version, on the builds under it" in {
    val nlp = environment("nlp")

    val first = resolve(owner, picked = Some(nlp))

    (first.name, first.rid, first.version) shouldBe (("nlp", nlp, 1))
    first.builds.map(_.key).tail shouldBe Seq(resolve(owner).top.key)
    Environments
      .addVersion(getDSLContext, owner, nlp, None, Some(Seq("tabulate==0.9.0", "rich")), None, None)
      .fold(refusal => fail(refusal.message), identity)
    val second = resolve(owner, picked = Some(nlp))
    second.version shouldBe 2
    second.top.key should not be first.top.key
    // A version's builds are in its own folder of the environment's.
    first.top.place shouldBe placeOf(nlp, 1, "cpu", first.top.key)
    second.top.place shouldBe placeOf(nlp, 2, "cpu", second.top.key)
  }

  it should "bind a version made for GPUs to its GPU builds on a unit with a GPU, and to its CPU builds on any other" in {
    val torch = environment("torch", gpu = true)
    val nlp = environment("nlp")
    def hardwareOf(bound: BoundEnvironment) =
      bound.builds.map(build => buildOf(build.key).getHardware)

    val onGpuUnit = new CatalogEnvironmentResolver(owner, gpu = true)
    val onGpu = onGpuUnit.resolve(PythonEnvironmentRef.Requested(Some(torch), None))
    // On the GPU build of each version under it too.
    hardwareOf(onGpu) shouldBe Seq(EnvironmentHardwareEnum.GPU, EnvironmentHardwareEnum.GPU)
    onGpuUnit.onGpu(onGpu) shouldBe true
    onGpu.builds.map(_.place) shouldBe Seq(
      placeOf(torch, 1, "gpu", onGpu.top.key),
      placeOf(builtin("default"), 1, "gpu", onGpu.builds(1).key)
    )
    // A version not made for GPUs runs its CPU build there.
    val plain = onGpuUnit.resolve(PythonEnvironmentRef.Requested(Some(nlp), None))
    hardwareOf(plain) shouldBe Seq(EnvironmentHardwareEnum.CPU, EnvironmentHardwareEnum.CPU)
    onGpuUnit.onGpu(plain) shouldBe false

    // On a unit with no GPU, the version made for GPUs runs its CPU build, on any node.
    val onCpuUnit = new CatalogEnvironmentResolver(owner)
    val onCpu = onCpuUnit.resolve(PythonEnvironmentRef.Requested(Some(torch), None))
    hardwareOf(onCpu) shouldBe Seq(EnvironmentHardwareEnum.CPU, EnvironmentHardwareEnum.CPU)
    onCpuUnit.onGpu(onCpu) shouldBe false
    onCpu.top.key should not be onGpu.top.key
    // The two builds of the one version are side by side in its folder.
    onCpu.top.place shouldBe placeOf(torch, 1, "cpu", onCpu.top.key)
  }

  it should "refuse an environment picked that its user may not read, or that is not there" in {
    val nlp = environment("nlp")
    val notYours =
      s"The environment picked for this operator (id $nlp) is not one you can use: it was " +
        "removed, or it is someone else's and is not shared with you. Pick another, or none."

    refusal(other, picked = Some(nlp)) shouldBe notYours
    refusal(owner, picked = Some(nlp + 1000)) should include(s"(id ${nlp + 1000})")
    // Shared with them, it is theirs to run in.
    ResourceAccess.grant(getDSLContext, nlp, other, PrivilegeEnum.READ)
    resolve(other, picked = Some(nlp)).name shouldBe "nlp"
  }

  it should "refuse an environment picked that is not based on the one the operator needs" in {
    val nlp = environment("nlp")
    val charts = environment("charts", base = Some(builtin("plotting")))
    val more = environment("more charts", base = Some(charts))

    refusal(owner, picked = Some(nlp), required = Plotting) shouldBe
      "nlp is not based on Plotting, which this operator needs. Pick an environment based on " +
        "Plotting, or none."
    // One based on it, directly or through another, runs the operator, on the builds of each.
    resolve(owner, picked = Some(charts), required = Plotting).builds should have size 3
    val deeper = resolve(owner, picked = Some(more), required = Plotting)
    deeper.name shouldBe "more charts"
    deeper.builds.map(_.key).drop(2) shouldBe resolve(owner, required = Plotting).builds.map(_.key)
  }

  it should "refuse an operator that needs an environment that comes with Texera which is not there" in {
    // An administrator removed it, and nothing is based on it.
    getDSLContext
      .deleteFrom(RESOURCE)
      .where(RESOURCE.RID.eq(Integer.valueOf(builtin("reddit"))))
      .execute()
    val removed = "This operator needs the Reddit environment, which this Texera does not have: " +
      "an administrator removed it."

    refusal(owner, required = Some(BuiltinEnvironments.Reddit)) shouldBe removed
    refusal(
      owner,
      picked = Some(environment("nlp")),
      required = Some(BuiltinEnvironments.Reddit)
    ) shouldBe
      removed
  }

  it should "refuse every operator when there is no Default yet" in {
    removeEnvironments()

    refusal(owner) shouldBe "Default is not there yet, so no Python can run."
    refusal(owner, required = Plotting) should startWith(
      "This operator needs the Plotting environment"
    )
  }

  it should "give a build one place, before it is made and after: where a unit finds it" in {
    val before = resolve(owner, required = Plotting)
    made(before.builds(1).key, "ab" * 32, 61234567L)

    resolve(owner, required = Plotting) shouldBe before
  }

  it should "refuse an operator bound to a version a build of which failed, with the builder's reason" in {
    val plotting = resolve(owner, required = Plotting)
    failed(plotting.builds(1).key, "Because pandas==9 was not found, Default cannot be built.")

    refusal(owner, required = Plotting) shouldBe
      "Plotting, version 1 could not be built: Because pandas==9 was not found, Default cannot " +
        "be built."
    failed(plotting.top.key, "")
    refusal(owner, required = Plotting) shouldBe
      "Plotting, version 1 could not be built: its build failed."
  }
}
