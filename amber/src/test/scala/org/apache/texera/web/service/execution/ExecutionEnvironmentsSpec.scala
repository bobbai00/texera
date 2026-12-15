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

package org.apache.texera.web.service.execution

import org.apache.texera.amber.core.executor.OpExecInitInfo
import org.apache.texera.amber.core.virtualidentity.{
  ExecutionIdentity,
  OperatorIdentity,
  PhysicalOpIdentity,
  WorkflowIdentity
}
import org.apache.texera.amber.core.workflow.{
  BoundEnvironment,
  EnvironmentBuild,
  PhysicalOp,
  PhysicalPlan,
  PythonEnvironmentRef
}
import org.apache.texera.dao.jooq.generated.Tables.{
  ENVIRONMENT,
  ENVIRONMENT_BUILD,
  ENVIRONMENT_VERSION,
  EXECUTION_ENVIRONMENT,
  RESOURCE,
  WORKFLOW_EXECUTIONS
}
import org.apache.texera.dao.jooq.generated.enums.{
  EnvironmentBuildStatusEnum,
  EnvironmentHardwareEnum,
  ResourceKindEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.web.service.execution.ExecutionEnvironments.OperatorEnvironment
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.UUID
import scala.jdk.CollectionConverters._

/**
  * [[ExecutionEnvironments]] on real rows, in `MockTexeraDB`: what an execution records of the
  * environment each Python operator of its plan is bound to, and what its history reads back,
  * also once the environment is deleted.
  */
class ExecutionEnvironmentsSpec
    extends AnyFlatSpec
    with Matchers
    with BeforeAndAfterAll
    with MockTexeraDB {

  private val uid = 9901
  private val wid = 990100
  private var vid: Integer = _

  // Default, which brings Python, and nlp, based on it: a version each, and a ready build each,
  // nlp's stacking on Default's.
  private val defaultKey = "d" * 64
  private val nlpKey = "a" * 64
  private var defaultRid: Int = _
  private var defaultEvid: Integer = _
  private var defaultBid: Integer = _

  override protected def beforeAll(): Unit = {
    super.beforeAll()
    initializeDBAndReplaceDSLContext()
    val user = new User
    user.setUid(uid)
    user.setName("execution-environments-spec")
    user.setEmail(s"execution-environments-${UUID.randomUUID()}@example.com")
    new UserDao(getDSLContext.configuration()).insert(user)
    ResourceFixtures.workflow(getDSLContext, uid, "execution-environments-spec", wid = wid)
    vid = ResourceFixtures.workflowVersion(getDSLContext, wid, "{}").getVid
    val (rid, evid, bid) = environment("Default", base = None, defaultKey, python = Some("3.12"))
    defaultRid = rid
    defaultEvid = evid
    defaultBid = bid
  }

  override protected def afterAll(): Unit =
    try closeConnectionPool()
    finally super.afterAll()

  // --- rows ---

  /**
    * An environment of the spec's user named `name`, with version 1, based on `base` (a version
    * and its build) or bringing `python`, and a ready CPU build of it keyed `key`.
    *
    * @return its rid, the version's evid and the build's bid
    */
  private def environment(
      name: String,
      base: Option[(Integer, Integer)],
      key: String,
      python: Option[String] = None
  ): (Int, Integer, Integer) = {
    val rid = ResourceFixtures.resource(getDSLContext, ResourceKindEnum.ENVIRONMENT, uid, name)
    getDSLContext.insertInto(ENVIRONMENT).set(ENVIRONMENT.ENVID, rid).execute()
    val evid = getDSLContext
      .insertInto(ENVIRONMENT_VERSION)
      .set(ENVIRONMENT_VERSION.ENVID, rid)
      .set(ENVIRONMENT_VERSION.VNO, Integer.valueOf(1))
      .set(ENVIRONMENT_VERSION.BASE_EVID, base.map(_._1).orNull)
      .set(ENVIRONMENT_VERSION.PYTHON, python.orNull)
      .set(ENVIRONMENT_VERSION.REQUIREMENTS, Array(s"$name-package==1.0"))
      .returning(ENVIRONMENT_VERSION.EVID)
      .fetchOne()
      .getEvid
    val bid = getDSLContext
      .insertInto(ENVIRONMENT_BUILD)
      .set(ENVIRONMENT_BUILD.EVID, evid)
      .set(ENVIRONMENT_BUILD.RUNTIME_DIGEST, "0" * 64)
      .set(ENVIRONMENT_BUILD.HARDWARE, EnvironmentHardwareEnum.CPU)
      .set(ENVIRONMENT_BUILD.ARCH, "x86_64")
      .set(ENVIRONMENT_BUILD.BASE_BID, base.map(_._2).orNull)
      .set(ENVIRONMENT_BUILD.STATUS, EnvironmentBuildStatusEnum.READY)
      .set(ENVIRONMENT_BUILD.BUILD_KEY, key)
      .set(ENVIRONMENT_BUILD.PYTHON_FULL, "3.12.11")
      .set(ENVIRONMENT_BUILD.PACKAGES, Array(s"$name-package==1.0"))
      .set(ENVIRONMENT_BUILD.ARCHIVE_SHA256, "1" * 64)
      .set(ENVIRONMENT_BUILD.ARCHIVE_BYTES, java.lang.Long.valueOf(1024L))
      .returning(ENVIRONMENT_BUILD.BID)
      .fetchOne()
      .getBid
    (rid.intValue(), evid, bid)
  }

  /** A new execution of the spec's workflow. */
  private def execution(): ExecutionIdentity =
    ExecutionIdentity(
      getDSLContext
        .insertInto(WORKFLOW_EXECUTIONS)
        .set(WORKFLOW_EXECUTIONS.VID, vid)
        .set(WORKFLOW_EXECUTIONS.UID, Integer.valueOf(uid))
        .returning(WORKFLOW_EXECUTIONS.EID)
        .fetchOne()
        .getEid
        .longValue()
    )

  // At a place a build of that key may have: what is recorded is found by the key.
  private def build(key: String): EnvironmentBuild =
    EnvironmentBuild(key, s"1/1/cpu-x86_64-${key.take(12)}")

  /** A physical operator of operator `operator`, in layer `layer`, bound to `environment`. */
  private def op(
      operator: String,
      environment: Option[BoundEnvironment],
      layer: String = "main"
  ): PhysicalOp =
    PhysicalOp
      .oneToOnePhysicalOp(
        PhysicalOpIdentity(OperatorIdentity(operator), layer),
        WorkflowIdentity(wid.toLong),
        ExecutionIdentity(1),
        OpExecInitInfo.Empty
      )
      .copy(pythonEnvironment =
        environment.fold[PythonEnvironmentRef](PythonEnvironmentRef.Default)(bound =>
          PythonEnvironmentRef.Bound(bound)
        )
      )

  private def plan(ops: PhysicalOp*): PhysicalPlan = PhysicalPlan(ops.toSet, Set.empty)

  /** The rows execution `eid` has, as they are kept: operator, evid, bid, name and number. */
  private def rows(eid: ExecutionIdentity): Seq[(String, Integer, Integer, String, Integer)] =
    getDSLContext
      .selectFrom(EXECUTION_ENVIRONMENT)
      .where(EXECUTION_ENVIRONMENT.EID.eq(Integer.valueOf(eid.id.toInt)))
      .orderBy(EXECUTION_ENVIRONMENT.OPERATOR_ID)
      .fetch()
      .asScala
      .map(row => (row.getOperatorId, row.getEvid, row.getBid, row.getEnvironmentName, row.getVno))
      .toSeq

  // --- cases ---

  "record" should "keep, for each operator that runs Python, its version and the version's own build" in {
    val (nlpRid, nlpEvid, nlpBid) =
      environment("nlp", base = Some((defaultEvid, defaultBid)), nlpKey)
    val nlp = BoundEnvironment("nlp", nlpRid, 1, Seq(build(nlpKey), build(defaultKey)))
    val default = BoundEnvironment("Default", defaultRid, 1, Seq(build(defaultKey)))
    val eid = execution()

    ExecutionEnvironments.record(
      eid,
      plan(
        op("scan", None),
        op("udf", Some(nlp)),
        // Another physical operator of the same operator: one row for the operator.
        op("udf", Some(nlp), layer = "second"),
        op("chart", Some(default))
      )
    )

    rows(eid) shouldBe Seq(
      ("chart", defaultEvid, defaultBid, "Default", Integer.valueOf(1)),
      ("udf", nlpEvid, nlpBid, "nlp", Integer.valueOf(1))
    )
    ExecutionEnvironments.of(eid.id) shouldBe Seq(
      OperatorEnvironment(
        "chart",
        Some(defaultRid),
        "Default",
        1,
        Some(defaultKey),
        Some("3.12.11"),
        Some("CPU")
      ),
      OperatorEnvironment("udf", Some(nlpRid), "nlp", 1, Some(nlpKey), Some("3.12.11"), Some("CPU"))
    )
  }

  it should "keep nothing for a plan that runs no Python" in {
    val eid = execution()
    ExecutionEnvironments.record(eid, plan(op("scan", None), op("limit", None)))
    rows(eid) shouldBe empty
    ExecutionEnvironments.of(eid.id) shouldBe empty
  }

  it should "keep by its name and number a version the catalog no longer has" in {
    // Deleted with its environment between the compile and the record.
    val gone = BoundEnvironment("gone", 987654, 3, Seq(build("e" * 64)))
    val eid = execution()

    ExecutionEnvironments.record(eid, plan(op("udf", Some(gone))))

    rows(eid) shouldBe Seq(("udf", null, null, "gone", Integer.valueOf(3)))
    ExecutionEnvironments.of(eid.id) shouldBe
      Seq(OperatorEnvironment("udf", None, "gone", 3, None, None, None))
  }

  "of" should "still say what ran once its environment is deleted" in {
    val key = "b" * 64
    val (rid, _, _) = environment("short-lived", base = Some((defaultEvid, defaultBid)), key)
    val eid = execution()
    ExecutionEnvironments.record(
      eid,
      plan(
        op("udf", Some(BoundEnvironment("short-lived", rid, 1, Seq(build(key), build(defaultKey)))))
      )
    )

    getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.eq(Integer.valueOf(rid))).execute()

    ExecutionEnvironments.of(eid.id) shouldBe
      Seq(OperatorEnvironment("udf", None, "short-lived", 1, None, None, None))
  }

  it should "say nothing of another execution's operators" in {
    val default = BoundEnvironment("Default", defaultRid, 1, Seq(build(defaultKey)))
    val (first, second) = (execution(), execution())
    ExecutionEnvironments.record(first, plan(op("udf", Some(default))))

    ExecutionEnvironments.of(second.id) shouldBe empty
    ExecutionEnvironments.of(first.id).map(_.operatorId) shouldBe Seq("udf")
  }
}
