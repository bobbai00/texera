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

import org.apache.texera.dao.MockTexeraDB
import org.apache.texera.dao.jooq.generated.enums.{
  ComputingUnitNodeRoleEnum,
  UserRoleEnum,
  WorkflowComputingUnitTypeEnum
}
import org.apache.texera.dao.jooq.generated.tables.daos.UserDao
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.scalatest.BeforeAndAfterAll
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.sql.Timestamp

class ComputingUnitNodesSpec
    extends AnyFlatSpec
    with Matchers
    with MockTexeraDB
    with BeforeAndAfterAll {

  private val owner = {
    val user = new User
    user.setName("owner")
    user.setEmail("owner@test.com")
    user.setRole(UserRoleEnum.REGULAR)
    user
  }

  private def ctx = getDSLContext

  override protected def beforeAll(): Unit = {
    initializeDBAndReplaceDSLContext()
    new UserDao(ctx.configuration()).insert(owner)
  }

  override protected def afterAll(): Unit = shutdownDB()

  private def unit(name: String): Integer =
    ComputingUnits.create(
      ctx,
      owner.getUid,
      name,
      WorkflowComputingUnitTypeEnum.kubernetes,
      "",
      "{}"
    )

  "ComputingUnitNodes" should "list a unit's nodes, its master first, each as it was recorded" in {
    val cuid = unit("spread")
    val worker =
      ComputingUnitNodes.add(
        ctx,
        cuid,
        ComputingUnitNodeRoleEnum.WORKER,
        "2",
        "2Gi",
        1,
        None,
        Some("computing-unit-1-worker-1")
      )
    val master =
      ComputingUnitNodes.add(
        ctx,
        cuid,
        ComputingUnitNodeRoleEnum.MASTER,
        "4",
        "4Gi",
        0,
        None,
        Some("computing-unit-1")
      )

    val nodes = ComputingUnitNodes.of(ctx, cuid)

    nodes.map(node =>
      (node.nid, node.role, node.cpu, node.memory, node.gpu, node.podName)
    ) shouldBe Seq(
      (master, "MASTER", "4", "4Gi", 0, Some("computing-unit-1")),
      (worker, "WORKER", "2", "2Gi", 1, Some("computing-unit-1-worker-1"))
    )
    nodes.map(_.released) shouldBe Seq(None, None)
    // Another unit's nodes are its own.
    ComputingUnitNodes.of(ctx, unit("empty")) shouldBe empty
  }

  it should "say whether a unit has a GPU on a node it still holds" in {
    val withGpu = unit("gpu")
    ComputingUnitNodes.add(
      ctx,
      withGpu,
      ComputingUnitNodeRoleEnum.MASTER,
      "2",
      "2Gi",
      0,
      None,
      None
    )
    ComputingUnitNodes.add(
      ctx,
      withGpu,
      ComputingUnitNodeRoleEnum.WORKER,
      "2",
      "2Gi",
      1,
      None,
      None
    )
    val cpuOnly = unit("cpu")
    ComputingUnitNodes.add(
      ctx,
      cpuOnly,
      ComputingUnitNodeRoleEnum.MASTER,
      "2",
      "2Gi",
      0,
      None,
      None
    )

    ComputingUnitNodes.hasGpu(ctx, withGpu) shouldBe true
    ComputingUnitNodes.hasGpu(ctx, cpuOnly) shouldBe false
    // Released with its unit, its GPU is not the unit's any more.
    ComputingUnitNodes.release(ctx, Seq(withGpu), new Timestamp(System.currentTimeMillis()))
    ComputingUnitNodes.hasGpu(ctx, withGpu) shouldBe false
  }

  it should "release the nodes of the units it is given once, and no other unit's" in {
    val first = unit("first")
    val second = unit("second")
    ComputingUnitNodes.add(ctx, first, ComputingUnitNodeRoleEnum.MASTER, "2", "2Gi", 0, None, None)
    ComputingUnitNodes.add(ctx, second, ComputingUnitNodeRoleEnum.MASTER, "2", "2Gi", 0, None, None)
    val at = Timestamp.valueOf("2026-12-13 10:00:00")

    ComputingUnitNodes.release(ctx, Seq(first), at)
    // Released again later, it keeps when it was first let go.
    ComputingUnitNodes.release(ctx, Seq(first), Timestamp.valueOf("2026-12-14 10:00:00"))

    ComputingUnitNodes.of(ctx, first).map(_.released) shouldBe Seq(Some(at))
    ComputingUnitNodes.of(ctx, second).map(_.released) shouldBe Seq(None)
  }
}
