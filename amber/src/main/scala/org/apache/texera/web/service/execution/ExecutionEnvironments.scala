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

import org.apache.texera.amber.core.virtualidentity.ExecutionIdentity
import org.apache.texera.amber.core.workflow.{BoundEnvironment, PhysicalPlan, PythonEnvironmentRef}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{
  ENVIRONMENT_BUILD,
  ENVIRONMENT_VERSION,
  EXECUTION_ENVIRONMENT
}
import org.jooq.impl.DSL

import scala.jdk.CollectionConverters._

/**
  * What each Python operator of an execution ran in: the environment version a compile for the
  * run bound it to, and the build of that version its computing unit fetched (the table
  * `execution_environment`). The Dashboard service writes the rows when it creates the
  * execution, from the plan it hands the unit, as a unit writes no row.
  */
object ExecutionEnvironments {

  /**
    * What an operator of an execution ran in, as its history shows it.
    *
    * @param operatorId      the operator's id in the workflow
    * @param environmentId   the environment's id in the catalog; None once it is deleted
    * @param environmentName what the environment was called when the execution was created
    * @param version         the version's number
    * @param buildKey        what names the build; None once it is deleted
    * @param python          the Python the build runs, exactly ("3.12.11"); None while it is
    *                        being built, and once it is deleted
    * @param hardware        "CPU" or "GPU"; None once the build is deleted
    */
  case class OperatorEnvironment(
      operatorId: String,
      environmentId: Option[Int],
      environmentName: String,
      version: Int,
      buildKey: Option[String],
      python: Option[String],
      hardware: Option[String]
  )

  private def context = SqlServer.getInstance().createDSLContext()

  /**
    * The environment version each operator of `plan` is bound to, by the operator's id in the
    * workflow: the operators that run Python, once each. The physical operators of one operator
    * ask for the same environment, so they are bound to the same version.
    */
  def boundIn(plan: PhysicalPlan): Seq[(String, BoundEnvironment)] =
    plan.operators.toSeq
      .sortBy(_.id.toString)
      .collect {
        case op if op.pythonEnvironment.isInstanceOf[PythonEnvironmentRef.Bound] =>
          op.id.logicalOpId.id ->
            op.pythonEnvironment.asInstanceOf[PythonEnvironmentRef.Bound].environment
      }
      .distinctBy(_._1)

  /**
    * Records what each operator of `plan`, the plan of execution `eid`, runs in: a row for each
    * operator bound to an environment version ([[boundIn]]), with the version and the version's
    * own build, the first the plan names, which stacks on the others. A version or build the
    * catalog no longer has, deleted with its environment since the compile, is recorded by the
    * environment's name and the version's number alone.
    */
  def record(eid: ExecutionIdentity, plan: PhysicalPlan): Unit = {
    val bound = boundIn(plan)
    if (bound.nonEmpty) {
      val table = EXECUTION_ENVIRONMENT
      bound
        .foldLeft(
          context.insertInto(
            table,
            table.EID,
            table.OPERATOR_ID,
            table.EVID,
            table.BID,
            table.ENVIRONMENT_NAME,
            table.VNO
          )
        ) {
          case (insert, (operatorId, environment)) =>
            insert.values(
              DSL.value(Integer.valueOf(Math.toIntExact(eid.id))),
              DSL.value(operatorId),
              DSL.field(
                DSL
                  .select(ENVIRONMENT_VERSION.EVID)
                  .from(ENVIRONMENT_VERSION)
                  .where(
                    ENVIRONMENT_VERSION.ENVID
                      .eq(Integer.valueOf(environment.rid))
                      .and(ENVIRONMENT_VERSION.VNO.eq(Integer.valueOf(environment.version)))
                  )
              ),
              DSL.field(
                DSL
                  .select(ENVIRONMENT_BUILD.BID)
                  .from(ENVIRONMENT_BUILD)
                  .where(ENVIRONMENT_BUILD.BUILD_KEY.eq(environment.top.key))
              ),
              DSL.value(environment.name),
              DSL.value(Integer.valueOf(environment.version))
            )
        }
        .execute()
    }
  }

  /** What each operator of execution `eid` ran in, by the operator's id. */
  def of(eid: Long): Seq[OperatorEnvironment] =
    context
      .select(
        EXECUTION_ENVIRONMENT.OPERATOR_ID,
        ENVIRONMENT_VERSION.ENVID,
        EXECUTION_ENVIRONMENT.ENVIRONMENT_NAME,
        EXECUTION_ENVIRONMENT.VNO,
        ENVIRONMENT_BUILD.BUILD_KEY,
        ENVIRONMENT_BUILD.PYTHON_FULL,
        ENVIRONMENT_BUILD.HARDWARE
      )
      .from(EXECUTION_ENVIRONMENT)
      .leftJoin(ENVIRONMENT_VERSION)
      .on(ENVIRONMENT_VERSION.EVID.eq(EXECUTION_ENVIRONMENT.EVID))
      .leftJoin(ENVIRONMENT_BUILD)
      .on(ENVIRONMENT_BUILD.BID.eq(EXECUTION_ENVIRONMENT.BID))
      .where(EXECUTION_ENVIRONMENT.EID.eq(Integer.valueOf(Math.toIntExact(eid))))
      .orderBy(EXECUTION_ENVIRONMENT.OPERATOR_ID)
      .fetch()
      .asScala
      .map { row =>
        OperatorEnvironment(
          operatorId = row.value1(),
          environmentId = Option(row.value2()).map(_.intValue()),
          environmentName = row.value3(),
          version = row.value4().intValue(),
          buildKey = Option(row.value5()),
          python = Option(row.value6()),
          hardware = Option(row.value7()).map(_.getLiteral)
        )
      }
      .toSeq
}
