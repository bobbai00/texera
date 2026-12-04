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

import org.apache.texera.common.config.ComputingUnitConfig
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, WORKFLOW_COMPUTING_UNIT}
import org.apache.texera.dao.jooq.generated.enums.{
  ResourceKindEnum,
  WorkflowComputingUnitTerminationReasonEnum,
  WorkflowComputingUnitTypeEnum
}
import org.jooq.{DSLContext, Field, Record, Table}

import java.sql.Timestamp

/**
  * A computing unit as the services answer it: the columns of its own row and the ones every
  * resource shares, under the names they had as columns of one table. `uid` is its owner.
  */
case class ComputingUnitEntry(
    cuid: Integer = null,
    uid: Integer = null,
    name: String = null,
    creationTime: Timestamp = null,
    terminateTime: Timestamp = null,
    terminationReason: WorkflowComputingUnitTerminationReasonEnum = null,
    `type`: WorkflowComputingUnitTypeEnum = null,
    uri: String = null,
    resource: String = null
)

/**
  * The computing units: resources of the kind COMPUTING_UNIT. A unit is a row of the
  * workflow_computing_unit table and the row of the resource table with the same id, made and
  * deleted together.
  *
  * What a user may do with a unit is what the one rule ([[ResourceAccess]]) gives, with the
  * unit's own rule on top: while the deployment does not let units be shared
  * (`computing-unit.sharing.enabled`), a unit is its owner's alone, whatever its access list or
  * the conversation it was made in says. Every service asks [[levelOf]], so none uses a unit the
  * rule keeps from the user.
  */
object ComputingUnits {
  private def context: DSLContext = SqlServer.getInstance().createDSLContext()

  /** Whether this deployment lets a unit be used by others than its owner. */
  def sharingEnabled: Boolean = ComputingUnitConfig.sharingComputingUnitEnabled

  /** Each unit's own row beside its resource row. */
  val joined: Table[Record] =
    WORKFLOW_COMPUTING_UNIT.join(RESOURCE).on(RESOURCE.RID.eq(WORKFLOW_COMPUTING_UNIT.CUID))

  /**
    * What `uid` may do with the unit `cuid`: NONE when `cuid` is not a unit's id, and NONE for
    * all but its owner while units are not shared.
    */
  def levelOf(
      ctx: DSLContext,
      cuid: Integer,
      uid: Integer,
      sharing: Boolean = sharingEnabled
  ): AccessLevel =
    if (cuid == null) AccessLevel.None
    else {
      val level = ResourceAccess.levelOf(ctx, cuid, uid, ResourceKindEnum.COMPUTING_UNIT)
      if (sharing || level == AccessLevel.Own) level else AccessLevel.None
    }

  def levelOf(cuid: Integer, uid: Integer): AccessLevel = levelOf(context, cuid, uid)

  /**
    * The units `uid` may use, as a table for a query to join to [[joined]] on
    * [[ResourceAccess.Reached.RID]]: what the one rule lists of the kind for them, and only
    * their own while units are not shared. Its columns are those of [[ResourceAccess.Reached]].
    */
  def reached(
      ctx: DSLContext,
      uid: Integer,
      sharing: Boolean = sharingEnabled
  ): Table[_ <: Record] = {
    val units = ResourceAccess.R.KIND.eq(ResourceKindEnum.COMPUTING_UNIT)
    ResourceAccess.reached(
      ctx,
      uid,
      if (sharing) units else units.and(ResourceAccess.R.OWNER_UID.eq(uid))
    )
  }

  /** The value of `field` in `row`, or null when the row does not hold that very column. */
  private def read[T](row: Record, field: Field[T]): T = {
    val index = row.fields().indexWhere(_ == field)
    if (index >= 0) row.get(index, field.getType) else null.asInstanceOf[T]
  }

  /** The unit in a row of [[joined]], with null for each column the row does not hold. */
  def entryIn(row: Record): ComputingUnitEntry =
    ComputingUnitEntry(
      cuid = read(row, WORKFLOW_COMPUTING_UNIT.CUID),
      uid = read(row, RESOURCE.OWNER_UID),
      name = read(row, RESOURCE.NAME),
      creationTime = read(row, RESOURCE.CREATION_TIME),
      terminateTime = read(row, WORKFLOW_COMPUTING_UNIT.TERMINATE_TIME),
      terminationReason = read(row, WORKFLOW_COMPUTING_UNIT.TERMINATION_REASON),
      `type` = read(row, WORKFLOW_COMPUTING_UNIT.TYPE),
      uri = read(row, WORKFLOW_COMPUTING_UNIT.URI),
      resource = read(row, WORKFLOW_COMPUTING_UNIT.RESOURCE)
    )

  def find(ctx: DSLContext, cuid: Integer): Option[ComputingUnitEntry] =
    if (cuid == null) None
    else
      Option(ctx.select().from(joined).where(WORKFLOW_COMPUTING_UNIT.CUID.eq(cuid)).fetchOne())
        .map(entryIn)

  /**
    * Makes a unit owned by `owner`. Call it in a transaction: the unit is its resource row and
    * its own row together.
    *
    * @param createdIn the conversation it is made in, if any
    * @param project   the project the request names for it, if any (see [[Resources.create]])
    * @return its cuid
    */
  def create(
      ctx: DSLContext,
      owner: Integer,
      name: String,
      unitType: WorkflowComputingUnitTypeEnum,
      uri: String,
      resource: String,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Integer = {
    val cuid = Resources.create(
      ctx,
      ResourceKindEnum.COMPUTING_UNIT,
      name,
      owner,
      createdIn = createdIn,
      project = project
    )
    ctx
      .insertInto(WORKFLOW_COMPUTING_UNIT)
      .set(WORKFLOW_COMPUTING_UNIT.CUID, cuid)
      .set(WORKFLOW_COMPUTING_UNIT.TYPE, unitType)
      .set(WORKFLOW_COMPUTING_UNIT.URI, uri)
      .set(WORKFLOW_COMPUTING_UNIT.RESOURCE, resource)
      .execute()
    cuid
  }

  /**
    * Deletes the unit with everything that refers to it, its resource row and the executions
    * made on it included. Ending a unit is not this: a terminated unit keeps its row.
    */
  def delete(ctx: DSLContext, cuid: Integer): Unit = Resources.delete(ctx, cuid)
}
