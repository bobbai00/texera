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

package org.apache.texera.resource

import org.apache.texera.dao.jooq.generated.Tables.COMPUTING_UNIT_NODE
import org.apache.texera.dao.jooq.generated.enums.ComputingUnitNodeRoleEnum
import org.jooq.DSLContext

import java.sql.Timestamp
import scala.jdk.CollectionConverters._

/**
  * A node of a computing unit, as the services answer it: on Kubernetes a pod, the master's or
  * a worker's; for a local unit, the one machine it is, whose size nobody told Texera ("NaN").
  *
  * @param role     MASTER or WORKER
  * @param gpu      how many GPUs it was given
  * @param podName  its pod's name; None for a local unit
  * @param released when it was let go, with its unit; None while the unit is up
  */
case class ComputingUnitNodeEntry(
    nid: Int,
    role: String,
    cpu: String,
    memory: String,
    gpu: Int,
    podName: Option[String],
    started: Timestamp,
    released: Option[Timestamp]
)

/**
  * The nodes of computing units (the computing_unit_node table). Every unit has one MASTER, which
  * runs its engine's coordinator and its web server; a unit on Kubernetes may have WORKER nodes
  * besides, each a pod that joins the master's cluster and runs workers of the operators.
  */
object ComputingUnitNodes {

  /** What a unit's local machine is said to have: nobody told Texera. */
  val Unknown: String = "NaN"

  /**
    * Records a node of unit `cuid`. Call it in the transaction that makes the unit.
    *
    * @return its nid
    */
  def add(
      ctx: DSLContext,
      cuid: Integer,
      role: ComputingUnitNodeRoleEnum,
      cpu: String,
      memory: String,
      gpu: Int,
      iid: Option[Int],
      podName: Option[String]
  ): Int =
    ctx
      .insertInto(COMPUTING_UNIT_NODE)
      .set(COMPUTING_UNIT_NODE.CUID, cuid)
      .set(COMPUTING_UNIT_NODE.ROLE, role)
      .set(COMPUTING_UNIT_NODE.CPU, cpu)
      .set(COMPUTING_UNIT_NODE.MEMORY, memory)
      .set(COMPUTING_UNIT_NODE.GPU, Integer.valueOf(gpu))
      .set(COMPUTING_UNIT_NODE.IID, iid.map(Integer.valueOf).orNull)
      .set(COMPUTING_UNIT_NODE.POD_NAME, podName.orNull)
      .returning(COMPUTING_UNIT_NODE.NID)
      .fetchOne()
      .getNid
      .intValue

  /** The nodes of unit `cuid`, its master first, then its workers in the order they were made. */
  def of(ctx: DSLContext, cuid: Integer): Seq[ComputingUnitNodeEntry] =
    ctx
      .selectFrom(COMPUTING_UNIT_NODE)
      .where(COMPUTING_UNIT_NODE.CUID.eq(cuid))
      .orderBy(COMPUTING_UNIT_NODE.ROLE.asc(), COMPUTING_UNIT_NODE.NID.asc())
      .fetch()
      .asScala
      .map(node =>
        ComputingUnitNodeEntry(
          node.getNid.intValue,
          node.getRole.getLiteral,
          node.getCpu,
          node.getMemory,
          node.getGpu.intValue,
          Option(node.getPodName),
          node.getStartedAt,
          Option(node.getReleasedAt)
        )
      )
      .toSeq

  /** Whether a node of unit `cuid` that is still up has a GPU. */
  def hasGpu(ctx: DSLContext, cuid: Integer): Boolean =
    ctx.fetchExists(
      ctx
        .selectOne()
        .from(COMPUTING_UNIT_NODE)
        .where(
          COMPUTING_UNIT_NODE.CUID
            .eq(cuid)
            .and(COMPUTING_UNIT_NODE.GPU.gt(0))
            .and(COMPUTING_UNIT_NODE.RELEASED_AT.isNull)
        )
    )

  /** Lets go of the nodes of the units `cuids` that are still up, at `at`. */
  def release(ctx: DSLContext, cuids: Seq[Integer], at: Timestamp): Unit =
    if (cuids.nonEmpty) {
      ctx
        .update(COMPUTING_UNIT_NODE)
        .set(COMPUTING_UNIT_NODE.RELEASED_AT, at)
        .where(COMPUTING_UNIT_NODE.CUID.in(cuids: _*).and(COMPUTING_UNIT_NODE.RELEASED_AT.isNull))
        .execute()
    }
}
