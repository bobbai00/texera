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

package org.apache.texera.web

import org.apache.texera.dao.{MockTexeraDB, ResourceFixtures}
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.{
  ResourceKindEnum,
  UserRoleEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.{
  UserDao,
  WorkflowComputingUnitDao,
  WorkflowDao,
  WorkflowExecutionsDao
}
import org.apache.texera.dao.jooq.generated.tables.pojos.{
  User,
  Workflow,
  WorkflowComputingUnit,
  WorkflowExecutions,
  WorkflowVersion
}

import java.sql.Timestamp

/**
  * Shared `MockTexeraDB` row builders and reverse-FK cleanup helpers for execution-backed suites.
  */
trait ExecutionDatabaseTestSupport { this: MockTexeraDB =>

  protected def workflowExecutionsDao: WorkflowExecutionsDao =
    new WorkflowExecutionsDao(getDSLContext.configuration())

  protected def insertUser(
      uid: Int,
      name: String,
      email: String,
      role: Option[UserRoleEnum] = None
  ): User = {
    val user = new User
    user.setUid(uid)
    user.setName(name)
    user.setEmail(email)
    role.foreach(user.setRole)
    new UserDao(getDSLContext.configuration()).insert(user)
    user
  }

  /** A workflow with the id `wid`, owned by `ownerUid`, whose user row must exist. */
  protected def insertWorkflow(
      wid: Int,
      ownerUid: Int,
      name: String,
      content: String = "{}",
      description: String = "",
      withTimestamps: Boolean = true
  ): Workflow = {
    val now = if (withTimestamps) new Timestamp(System.currentTimeMillis()) else null
    ResourceFixtures.workflow(
      getDSLContext,
      ownerUid,
      name,
      content,
      description,
      wid = wid,
      creationTime = now,
      lastModifiedTime = now
    )
    new WorkflowDao(getDSLContext.configuration()).fetchOneByWid(wid)
  }

  protected def insertWorkflowVersion(
      wid: Int,
      vidOpt: Option[Int] = None,
      content: String = "{}",
      withTimestamp: Boolean = true
  ): WorkflowVersion =
    ResourceFixtures.workflowVersion(
      getDSLContext,
      wid,
      content,
      creationTime = if (withTimestamp) new Timestamp(System.currentTimeMillis()) else null,
      vid = vidOpt.map(vid => Integer.valueOf(vid)).orNull
    )

  /** A computing unit owned by `uid`, whose user row must exist. */
  protected def insertComputingUnit(
      uid: Int,
      name: String,
      cuidOpt: Option[Int] = None,
      unitType: Option[WorkflowComputingUnitTypeEnum] = Some(WorkflowComputingUnitTypeEnum.local),
      uri: Option[String] = Some("local://test"),
      resource: Option[String] = Some("{}")
  ): WorkflowComputingUnit = {
    val cuid = ResourceFixtures.computingUnit(
      getDSLContext,
      uid,
      name,
      unitType.orNull,
      uri.getOrElse(""),
      resource.orNull,
      cuid = cuidOpt.map(id => Integer.valueOf(id)).orNull
    )
    new WorkflowComputingUnitDao(getDSLContext.configuration()).fetchOneByCuid(cuid)
  }

  protected def insertWorkflowExecution(
      vid: Int,
      uid: Int,
      eidOpt: Option[Int] = None,
      cuidOpt: Option[Int] = None,
      name: String = "execution",
      envVersion: String = "test-env",
      logLocation: Option[String] = None,
      bookmarked: Option[Boolean] = Some(false),
      startOffsetMillis: Option[Long] = Some(0L)
  ): WorkflowExecutions = {
    val execution = new WorkflowExecutions
    eidOpt.foreach(id => execution.setEid(id))
    execution.setVid(vid)
    execution.setUid(uid)
    cuidOpt.foreach(id => execution.setCuid(id))
    logLocation.foreach(execution.setLogLocation)
    val now = System.currentTimeMillis()
    startOffsetMillis.foreach(offset => execution.setStartingTime(new Timestamp(now - offset)))
    bookmarked.foreach(b => execution.setBookmarked(b))
    if (name.nonEmpty) execution.setName(name)
    execution.setEnvironmentVersion(envVersion)
    workflowExecutionsDao.insert(execution)
    execution
  }

  protected def cleanupExecutionsForVersion(vid: Int): Unit = {
    val vids = org.jooq.impl.DSL
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.VID.eq(vid))
    deleteExecutionsForVersions(vids)
  }

  private def deleteExecutionsForVersions(
      vids: org.jooq.SelectConditionStep[org.jooq.Record1[Integer]]
  ): Unit =
    getDSLContext.deleteFrom(WORKFLOW_EXECUTIONS).where(WORKFLOW_EXECUTIONS.VID.in(vids)).execute()

  protected def cleanupWorkflowRecords(
      wids: Seq[Int],
      uids: Seq[Int] = Seq.empty,
      includeUserAccess: Boolean = false,
      includeComputingUnits: Boolean = false
  ): Unit = {
    val boxedWids = wids.map(Integer.valueOf)
    val vids = getDSLContext
      .select(WORKFLOW_VERSION.VID)
      .from(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.in(boxedWids: _*))
    deleteExecutionsForVersions(vids)
    if (includeUserAccess) {
      getDSLContext
        .deleteFrom(RESOURCE_ACCESS)
        .where(RESOURCE_ACCESS.RID.in(boxedWids: _*))
        .execute()
    }
    getDSLContext
      .deleteFrom(WORKFLOW_VERSION)
      .where(WORKFLOW_VERSION.WID.in(boxedWids: _*))
      .execute()
    // A workflow's own row goes with its resource row, which holds its id.
    getDSLContext.deleteFrom(RESOURCE).where(RESOURCE.RID.in(boxedWids: _*)).execute()
    if (uids.nonEmpty) {
      val boxedUids = uids.map(Integer.valueOf)
      if (includeComputingUnits) {
        // A unit's own row goes with its resource row.
        getDSLContext
          .deleteFrom(RESOURCE)
          .where(
            RESOURCE.KIND
              .eq(ResourceKindEnum.COMPUTING_UNIT)
              .and(RESOURCE.OWNER_UID.in(boxedUids: _*))
          )
          .execute()
      }
      getDSLContext.deleteFrom(USER).where(USER.UID.in(boxedUids: _*)).execute()
    }
  }
}
