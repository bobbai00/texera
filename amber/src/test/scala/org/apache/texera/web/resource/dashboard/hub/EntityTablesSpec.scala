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

package org.apache.texera.web.resource.dashboard.hub

import org.apache.texera.amber.core.storage.{Datasets, Models}
import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.web.resource.dashboard.VersionedResourceTables
import org.apache.texera.web.resource.dashboard.user.workflow.Workflows
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import javax.ws.rs.BadRequestException

class EntityTablesSpec extends AnyFlatSpec with Matchers {

  // -- BaseEntityTable --------------------------------------------------------

  "EntityTables.BaseEntityTable.apply" should "dispatch Workflow → WorkflowTable" in {
    val descriptor = EntityTables.BaseEntityTable(EntityType.Workflow)
    descriptor shouldBe EntityTables.BaseEntityTable.WorkflowTable
    // A workflow's own row beside its resource row, which is where whether it is public is.
    descriptor.table shouldBe Workflows.joined
    descriptor.isPublicColumn shouldBe RESOURCE.IS_PUBLIC
    descriptor.idColumn shouldBe WORKFLOW.WID
  }

  it should "dispatch Dataset → the dataset's search descriptor" in {
    // Datasets have no BaseEntityTable object: VersionedResourceTables implements it.
    val descriptor = EntityTables.BaseEntityTable(EntityType.Dataset)
    descriptor shouldBe VersionedResourceTables.DatasetTables
    // A dataset's own row beside its resource row, which is where whether it is public is.
    descriptor.table shouldBe Datasets.joined
    descriptor.isPublicColumn shouldBe RESOURCE.IS_PUBLIC
    descriptor.idColumn shouldBe DATASET.DID
  }

  it should "dispatch Model → the model's search descriptor" in {
    val descriptor = EntityTables.BaseEntityTable(EntityType.Model)
    descriptor shouldBe VersionedResourceTables.ModelTables
    // A model's own row beside its resource row, which is where whether it is public is.
    descriptor.table shouldBe Models.joined
    descriptor.isPublicColumn shouldBe RESOURCE.IS_PUBLIC
    descriptor.idColumn shouldBe MODEL.MID
  }

  "BaseEntityTable.WorkflowTable" should "wire up the id column from WORKFLOW and isPublic from its RESOURCE row" in {
    val t = EntityTables.BaseEntityTable.WorkflowTable
    t.idColumn.getName shouldBe "wid"
    t.idColumn.getQualifiedName.qualifier().last() shouldBe "workflow"
    t.isPublicColumn.getName shouldBe "is_public"
    t.isPublicColumn.getQualifiedName.qualifier().last() shouldBe "resource"
  }

  "VersionedResourceTables.DatasetTables" should "wire up the id column from DATASET and isPublic from its RESOURCE row" in {
    val t = VersionedResourceTables.DatasetTables
    t.idColumn.getName shouldBe "did"
    t.idColumn.getQualifiedName.qualifier().last() shouldBe "dataset"
    t.isPublicColumn.getName shouldBe "is_public"
    t.isPublicColumn.getQualifiedName.qualifier().last() shouldBe "resource"
  }

  "VersionedResourceTables.ModelTables" should "wire up the id column from MODEL and isPublic from its RESOURCE row" in {
    val t = VersionedResourceTables.ModelTables
    t.idColumn.getName shouldBe "mid"
    t.idColumn.getQualifiedName.qualifier().last() shouldBe "model"
    t.isPublicColumn.getName shouldBe "is_public"
    t.isPublicColumn.getQualifiedName.qualifier().last() shouldBe "resource"
  }

  // -- LikeTable --------------------------------------------------------------

  "EntityTables.LikeTable.apply" should "dispatch Workflow → WorkflowLikeTable" in {
    val descriptor = EntityTables.LikeTable(EntityType.Workflow)
    descriptor shouldBe EntityTables.LikeTable.WorkflowLikeTable
    descriptor.table shouldBe WORKFLOW_USER_LIKES
    descriptor.uidColumn shouldBe WORKFLOW_USER_LIKES.UID
    descriptor.idColumn shouldBe WORKFLOW_USER_LIKES.WID
  }

  it should "dispatch Dataset → DatasetLikeTable" in {
    val descriptor = EntityTables.LikeTable(EntityType.Dataset)
    descriptor shouldBe EntityTables.LikeTable.DatasetLikeTable
    descriptor.table shouldBe DATASET_USER_LIKES
    descriptor.uidColumn shouldBe DATASET_USER_LIKES.UID
    descriptor.idColumn shouldBe DATASET_USER_LIKES.DID
  }

  it should "dispatch Model → ModelLikeTable" in {
    EntityTables.LikeTable(EntityType.Model) shouldBe
      EntityTables.LikeTable.ModelLikeTable
  }

  "LikeTable variants" should "expose uid and the per-entity id column" in {
    import EntityTables.LikeTable._
    Seq(WorkflowLikeTable -> "wid", DatasetLikeTable -> "did", ModelLikeTable -> "mid").foreach {
      case (table, id) =>
        table.uidColumn.getName shouldBe "uid"
        table.idColumn.getName shouldBe id
    }
  }

  // -- CloneTable -------------------------------------------------------------

  "EntityTables.CloneTable.apply" should "dispatch Workflow → WorkflowCloneTable" in {
    val descriptor = EntityTables.CloneTable(EntityType.Workflow)
    descriptor shouldBe EntityTables.CloneTable.WorkflowCloneTable
    descriptor.table shouldBe WORKFLOW_USER_CLONES
    descriptor.uidColumn shouldBe WORKFLOW_USER_CLONES.UID
    descriptor.idColumn shouldBe WORKFLOW_USER_CLONES.WID
  }

  private def assertCloneless(entityType: EntityType): Unit = {
    val ex = intercept[IllegalArgumentException](EntityTables.CloneTable(entityType))
    ex.getMessage should include("Unsupported entity type")
    ex.getMessage should include("clone")
  }

  it should "throw IllegalArgumentException for Model, which is cloneless like Dataset" in {
    assertCloneless(EntityType.Model)
  }

  it should "throw IllegalArgumentException for Dataset because there is no DatasetClone table" in {
    assertCloneless(EntityType.Dataset)
  }

  // -- the registry -----------------------------------------------------------

  "EntityTables.apply" should "expose every table an entity type owns" in {
    val workflow = EntityTables(EntityType.Workflow)
    workflow.base shouldBe EntityTables.BaseEntityTable.WorkflowTable
    workflow.like shouldBe EntityTables.LikeTable.WorkflowLikeTable
    workflow.viewCount shouldBe EntityTables.ViewCountTable.WorkflowViewCountTable
    workflow.cloneTable shouldBe Some(EntityTables.CloneTable.WorkflowCloneTable)
    workflow.versionedResource shouldBe None

    val dataset = EntityTables(EntityType.Dataset)
    dataset.base shouldBe VersionedResourceTables.DatasetTables
    dataset.like shouldBe EntityTables.LikeTable.DatasetLikeTable
    dataset.viewCount shouldBe EntityTables.ViewCountTable.DatasetViewCountTable
    dataset.cloneTable shouldBe None
    dataset.versionedResource shouldBe Some(VersionedResourceTables.DatasetTables)

    val model = EntityTables(EntityType.Model)
    model.base shouldBe VersionedResourceTables.ModelTables
    model.like shouldBe EntityTables.LikeTable.ModelLikeTable
    model.viewCount shouldBe EntityTables.ViewCountTable.ModelViewCountTable
    model.cloneTable shouldBe None
    model.versionedResource shouldBe Some(VersionedResourceTables.ModelTables)
  }

  it should "reject a missing entity type" in {
    val error = intercept[BadRequestException](EntityTables(null))
    error.getMessage shouldBe "Missing entityType"
  }

  // -- ViewCountTable ---------------------------------------------------------

  "EntityTables.ViewCountTable.apply" should "dispatch Workflow → WorkflowViewCountTable" in {
    val descriptor = EntityTables.ViewCountTable(EntityType.Workflow)
    descriptor shouldBe EntityTables.ViewCountTable.WorkflowViewCountTable
    descriptor.table shouldBe WORKFLOW_VIEW_COUNT
    descriptor.idColumn shouldBe WORKFLOW_VIEW_COUNT.WID
    descriptor.viewCountColumn shouldBe WORKFLOW_VIEW_COUNT.VIEW_COUNT
  }

  it should "dispatch Dataset → DatasetViewCountTable" in {
    val descriptor = EntityTables.ViewCountTable(EntityType.Dataset)
    descriptor shouldBe EntityTables.ViewCountTable.DatasetViewCountTable
    descriptor.table shouldBe DATASET_VIEW_COUNT
    descriptor.idColumn shouldBe DATASET_VIEW_COUNT.DID
    descriptor.viewCountColumn shouldBe DATASET_VIEW_COUNT.VIEW_COUNT
  }

  it should "dispatch Model → ModelViewCountTable" in {
    EntityTables.ViewCountTable(EntityType.Model) shouldBe
      EntityTables.ViewCountTable.ModelViewCountTable
  }

  "ViewCountTable variants" should "expose id and view_count columns" in {
    import EntityTables.ViewCountTable._
    Seq(
      WorkflowViewCountTable -> "wid",
      DatasetViewCountTable -> "did",
      ModelViewCountTable -> "mid"
    ).foreach {
      case (table, id) =>
        table.idColumn.getName shouldBe id
        table.viewCountColumn.getName shouldBe "view_count"
    }
  }
}
