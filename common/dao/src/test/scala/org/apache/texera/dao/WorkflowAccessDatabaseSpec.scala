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

import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.{BeforeAndAfterAll, BeforeAndAfterEach}

/**
  * A workflow with its owner, a user it is shared with at WRITE and one at READ, for the specs
  * of who may do what with a workflow.
  */
abstract class WorkflowAccessDatabaseSpec(withTargetUser: Boolean)
    extends AnyFlatSpec
    with BeforeAndAfterAll
    with BeforeAndAfterEach
    with MockTexeraDB {

  protected val ownerUid = 1000 + scala.util.Random.nextInt(1000)
  protected val userWithWriteUid = 2000 + scala.util.Random.nextInt(1000)
  protected val userWithReadUid = 3000 + scala.util.Random.nextInt(1000)
  protected val targetUserUid = if (withTargetUser) 4000 + scala.util.Random.nextInt(1000) else 0
  protected val testWorkflowWid = 5000 + scala.util.Random.nextInt(1000)
  protected val newGranteeUid = 6000 + scala.util.Random.nextInt(1000)

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
  }

  protected def newUser(uid: Int, name: String, email: String): User = {
    val user = new User
    user.setUid(uid)
    user.setName(name)
    user.setEmail(email)
    user
  }

  /** The workflow, owned by `ownerUid` and shared with the two grantees. Its users must exist. */
  protected def seedWorkflowWithOwnerAndGrantees(): Unit = {
    ResourceFixtures.workflow(
      getDSLContext,
      ownerUid,
      name = "test_workflow",
      description = "test description",
      wid = testWorkflowWid
    )
    ResourceFixtures.share(getDSLContext, testWorkflowWid, userWithWriteUid, PrivilegeEnum.WRITE)
    ResourceFixtures.share(getDSLContext, testWorkflowWid, userWithReadUid, PrivilegeEnum.READ)
  }

  override protected def afterEach(): Unit = {
    cleanupTestData()
  }

  protected def cleanupTestData(): Unit = {
    // The workflow's own row and its access list go with its resource row.
    getDSLContext
      .deleteFrom(RESOURCE)
      .where(RESOURCE.RID.eq(testWorkflowWid))
      .execute()

    val userIds = Seq(ownerUid, userWithWriteUid, userWithReadUid) ++
      (if (withTargetUser) Seq(targetUserUid) else Seq.empty) :+ newGranteeUid
    getDSLContext
      .deleteFrom(USER)
      .where(USER.UID.in(userIds.map(Int.box): _*))
      .execute()
  }

  override protected def afterAll(): Unit = {
    closeConnectionPool()
  }
}
