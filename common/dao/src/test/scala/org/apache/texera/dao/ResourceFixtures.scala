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

package org.apache.texera.dao

import org.apache.texera.dao.jooq.generated.Tables.{
  DATASET,
  DATASET_VERSION,
  MODEL,
  MODEL_VERSION,
  RESOURCE,
  RESOURCE_ACCESS,
  WORKFLOW,
  WORKFLOW_COMPUTING_UNIT,
  WORKFLOW_VERSION
}
import org.apache.texera.dao.jooq.generated.enums.{
  DefaultViewEnum,
  PrivilegeEnum,
  ResourceKindEnum,
  WorkflowComputingUnitTerminationReasonEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.pojos.{
  DatasetVersion,
  ModelVersion,
  WorkflowVersion
}
import org.jooq.DSLContext
import org.jooq.impl.DSL

import java.sql.Timestamp

/**
  * Rows for a spec that needs a resource to exist. Each function writes what a service writes
  * when it makes one of the kind: the kind's own row, and the row of the resource table with
  * the same id. A parameter left at null takes the column's default.
  */
object ResourceFixtures {

  /** The shared row of a resource of `kind`, owned by `owner`. @return its rid */
  def resource(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      owner: Integer,
      name: String,
      description: String = null,
      isPublic: Boolean = false,
      createdIn: Integer = null,
      rid: Integer = null,
      creationTime: Timestamp = null
  ): Integer = {
    val row = ctx.newRecord(RESOURCE)
    if (rid != null) row.setRid(rid)
    row.setKind(kind)
    row.setName(name)
    row.setDescription(description)
    row.setCreatedBy(owner)
    row.setOwnerUid(owner)
    row.setIsPublic(isPublic)
    if (createdIn != null) row.setCreatedIn(createdIn)
    if (creationTime != null) row.setCreationTime(creationTime)
    row.insert()
    row.getRid
  }

  /** A conversation owned by `owner`, as far as the access rule knows one: its shared row. */
  def conversation(ctx: DSLContext, owner: Integer, name: String = "conversation"): Integer =
    resource(ctx, ResourceKindEnum.CONVERSATION, owner, name)

  /** A workflow owned by `owner`, with no version. @return its wid */
  def workflow(
      ctx: DSLContext,
      owner: Integer,
      name: String = "workflow",
      content: String = "{}",
      description: String = null,
      isPublic: Boolean = false,
      createdIn: Integer = null,
      wid: Integer = null,
      creationTime: Timestamp = null,
      lastModifiedTime: Timestamp = null,
      defaultView: DefaultViewEnum = null
  ): Integer = {
    val rid = resource(
      ctx,
      ResourceKindEnum.WORKFLOW,
      owner,
      name,
      description,
      isPublic,
      createdIn,
      wid,
      creationTime
    )
    val row = ctx.newRecord(WORKFLOW)
    row.setWid(rid)
    row.setContent(content)
    if (lastModifiedTime != null) row.setLastModifiedTime(lastModifiedTime)
    if (defaultView != null) row.setDefaultView(defaultView)
    row.insert()
    rid
  }

  /** The next version of workflow `wid`, numbered after the versions it has. */
  def workflowVersion(
      ctx: DSLContext,
      wid: Integer,
      content: String = "[]",
      creationTime: Timestamp = null,
      vid: Integer = null
  ): WorkflowVersion = {
    val row = ctx.newRecord(WORKFLOW_VERSION)
    if (vid != null) row.setVid(vid)
    row.setWid(wid)
    row.setVno(
      ctx
        .select(DSL.coalesce(DSL.max(WORKFLOW_VERSION.VNO), Integer.valueOf(0)).plus(1))
        .from(WORKFLOW_VERSION)
        .where(WORKFLOW_VERSION.WID.eq(wid))
        .fetchOne()
        .value1()
    )
    row.setContent(content)
    if (creationTime != null) row.setCreationTime(creationTime)
    row.insert()
    row.into(classOf[WorkflowVersion])
  }

  /**
    * A dataset owned by `owner`, with no version. Its repository is named as the file service
    * names one, `dataset-<did>`, unless `repositoryName` is given. @return its did
    */
  def dataset(
      ctx: DSLContext,
      owner: Integer,
      name: String = "dataset",
      description: String = "",
      isPublic: Boolean = false,
      isDownloadable: Boolean = true,
      repositoryName: String = null,
      createdIn: Integer = null,
      did: Integer = null,
      creationTime: Timestamp = null,
      coverImage: String = null
  ): Integer = {
    val rid = resource(
      ctx,
      ResourceKindEnum.DATASET,
      owner,
      name,
      description,
      isPublic,
      createdIn,
      did,
      creationTime
    )
    val row = ctx.newRecord(DATASET)
    row.setDid(rid)
    row.setRepositoryName(Option(repositoryName).getOrElse(s"dataset-$rid"))
    row.setIsDownloadable(isDownloadable)
    if (coverImage != null) row.setCoverImage(coverImage)
    row.insert()
    rid
  }

  /**
    * The next version of dataset `did`, numbered after the versions it has and named `v<number>`
    * unless `name` is given. Its row says it holds `sizeBytes` bytes when that is given.
    */
  def datasetVersion(
      ctx: DSLContext,
      did: Integer,
      creator: Integer,
      name: String = null,
      versionHash: String = "hash",
      creationTime: Timestamp = null,
      dvid: Integer = null,
      sizeBytes: java.lang.Long = null
  ): DatasetVersion = {
    val vno = ctx
      .select(DSL.coalesce(DSL.max(DATASET_VERSION.VNO), Integer.valueOf(0)).plus(1))
      .from(DATASET_VERSION)
      .where(DATASET_VERSION.DID.eq(did))
      .fetchOne()
      .value1()
    val row = ctx.newRecord(DATASET_VERSION)
    if (dvid != null) row.setDvid(dvid)
    row.setDid(did)
    row.setVno(vno)
    row.setCreatorUid(creator)
    row.setName(Option(name).getOrElse(s"v$vno"))
    row.setVersionHash(versionHash)
    if (creationTime != null) row.setCreationTime(creationTime)
    if (sizeBytes != null) row.setSizeBytes(sizeBytes)
    row.insert()
    row.into(classOf[DatasetVersion])
  }

  /**
    * A model owned by `owner`, with no version. Its repository is named as the file service
    * names one, `model-<mid>`, unless `repositoryName` is given. @return its mid
    */
  def model(
      ctx: DSLContext,
      owner: Integer,
      name: String = "model",
      description: String = "",
      isPublic: Boolean = false,
      isDownloadable: Boolean = true,
      repositoryName: String = null,
      createdIn: Integer = null,
      mid: Integer = null,
      creationTime: Timestamp = null,
      coverImage: String = null,
      framework: String = null,
      format: String = null
  ): Integer = {
    val rid = resource(
      ctx,
      ResourceKindEnum.MODEL,
      owner,
      name,
      description,
      isPublic,
      createdIn,
      mid,
      creationTime
    )
    val row = ctx.newRecord(MODEL)
    row.setMid(rid)
    row.setRepositoryName(Option(repositoryName).getOrElse(s"model-$rid"))
    row.setIsDownloadable(isDownloadable)
    if (coverImage != null) row.setCoverImage(coverImage)
    if (framework != null) row.setFramework(framework)
    if (format != null) row.setFormat(format)
    row.insert()
    rid
  }

  /**
    * The next version of model `mid`, numbered after the versions it has and named `v<number>`
    * unless `name` is given. Its row says it holds `sizeBytes` bytes when that is given.
    */
  def modelVersion(
      ctx: DSLContext,
      mid: Integer,
      creator: Integer,
      name: String = null,
      versionHash: String = "hash",
      creationTime: Timestamp = null,
      mvid: Integer = null,
      sizeBytes: java.lang.Long = null
  ): ModelVersion = {
    val vno = ctx
      .select(DSL.coalesce(DSL.max(MODEL_VERSION.VNO), Integer.valueOf(0)).plus(1))
      .from(MODEL_VERSION)
      .where(MODEL_VERSION.MID.eq(mid))
      .fetchOne()
      .value1()
    val row = ctx.newRecord(MODEL_VERSION)
    if (mvid != null) row.setMvid(mvid)
    row.setMid(mid)
    row.setVno(vno)
    row.setCreatorUid(creator)
    row.setName(Option(name).getOrElse(s"v$vno"))
    row.setVersionHash(versionHash)
    if (creationTime != null) row.setCreationTime(creationTime)
    if (sizeBytes != null) row.setSizeBytes(sizeBytes)
    row.insert()
    row.into(classOf[ModelVersion])
  }

  /** A computing unit owned by `owner`, local unless `unitType` says otherwise. @return its cuid */
  def computingUnit(
      ctx: DSLContext,
      owner: Integer,
      name: String = "unit",
      unitType: WorkflowComputingUnitTypeEnum = WorkflowComputingUnitTypeEnum.local,
      uri: String = "",
      resourceJson: String = null,
      terminateTime: Timestamp = null,
      terminationReason: WorkflowComputingUnitTerminationReasonEnum = null,
      createdIn: Integer = null,
      cuid: Integer = null,
      creationTime: Timestamp = null
  ): Integer = {
    val rid = resource(
      ctx,
      ResourceKindEnum.COMPUTING_UNIT,
      owner,
      name,
      createdIn = createdIn,
      rid = cuid,
      creationTime = creationTime
    )
    val row = ctx.newRecord(WORKFLOW_COMPUTING_UNIT)
    row.setCuid(rid)
    row.setType(unitType)
    row.setUri(uri)
    if (resourceJson != null) row.setResource(resourceJson)
    row.setTerminateTime(terminateTime)
    row.setTerminationReason(terminationReason)
    row.insert()
    rid
  }

  /** Shares resource `rid` with `uid`, or changes what they have. */
  def share(ctx: DSLContext, rid: Integer, uid: Integer, privilege: PrivilegeEnum): Unit =
    ctx
      .insertInto(RESOURCE_ACCESS)
      .set(RESOURCE_ACCESS.RID, rid)
      .set(RESOURCE_ACCESS.UID, uid)
      .set(RESOURCE_ACCESS.PRIVILEGE, privilege)
      .onConflict(RESOURCE_ACCESS.RID, RESOURCE_ACCESS.UID)
      .doUpdate()
      .set(RESOURCE_ACCESS.PRIVILEGE, privilege)
      .execute()
}
