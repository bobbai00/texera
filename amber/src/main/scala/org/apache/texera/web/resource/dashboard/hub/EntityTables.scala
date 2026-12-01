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

import org.apache.texera.dao.jooq.generated.Tables._
import org.apache.texera.dao.jooq.generated.tables.records._
import org.apache.texera.web.resource.dashboard.VersionedResourceTables
import org.apache.texera.web.resource.dashboard.user.workflow.Workflows
import org.jooq._

import javax.ws.rs.BadRequestException

object EntityTables {

  // ==================== THE REGISTRY ====================

  /** Every table one hub entity type owns. A new entity type is one set plus one line in `apply`. */
  sealed trait EntityTableSet {
    val base: BaseEntityTable
    val like: LikeTable
    val viewCount: ViewCountTable

    /**
      * Empty for cloneless entities (datasets, models): callers that can skip cloning read
      * this and report zero, instead of `CloneTable.apply` throwing. Not named `clone`
      * because `Object.clone` owns that name.
      */
    val cloneTable: Option[CloneTable]

    /** Set for LakeFS-backed resources, so the hub can hydrate without a per-type branch. */
    val versionedResource: Option[VersionedResourceTables[_]]
  }

  case object WorkflowTableSet extends EntityTableSet {
    override val base: BaseEntityTable = BaseEntityTable.WorkflowTable
    override val like: LikeTable = LikeTable.WorkflowLikeTable
    override val viewCount: ViewCountTable = ViewCountTable.WorkflowViewCountTable
    override val cloneTable: Option[CloneTable] = Some(CloneTable.WorkflowCloneTable)
    override val versionedResource: Option[VersionedResourceTables[_]] = None
  }

  case object DatasetTableSet extends EntityTableSet {
    override val base: BaseEntityTable = VersionedResourceTables.DatasetTables
    override val like: LikeTable = LikeTable.DatasetLikeTable
    override val viewCount: ViewCountTable = ViewCountTable.DatasetViewCountTable
    override val cloneTable: Option[CloneTable] = None
    override val versionedResource: Option[VersionedResourceTables[_]] = Some(
      VersionedResourceTables.DatasetTables
    )
  }

  case object ModelTableSet extends EntityTableSet {
    override val base: BaseEntityTable = VersionedResourceTables.ModelTables
    override val like: LikeTable = LikeTable.ModelLikeTable
    override val viewCount: ViewCountTable = ViewCountTable.ModelViewCountTable
    override val cloneTable: Option[CloneTable] = None
    override val versionedResource: Option[VersionedResourceTables[_]] = Some(
      VersionedResourceTables.ModelTables
    )
  }

  def apply(entityType: EntityType): EntityTableSet =
    entityType match {
      case null                => throw new BadRequestException("Missing entityType")
      case EntityType.Workflow => WorkflowTableSet
      case EntityType.Dataset  => DatasetTableSet
      case EntityType.Model    => ModelTableSet
    }

  // ==================== BASE TABLE ====================
  // Not sealed: VersionedResourceTables implements it, so id/is_public are named once.
  trait BaseEntityTable {

    /** The entity's rows, with the columns below among theirs. */
    def table: Table[_ <: Record]
    val isPublicColumn: Field[java.lang.Boolean]
    val idColumn: Field[Integer]

    /** The entity joined to its owner's USER row. A def: a val here reads the subclass's fields too early. */
    def joinWithOwner: Table[_ <: Record]
  }

  object BaseEntityTable {

    /** A workflow's own row beside its resource row, which says whose it is and whether it is public. */
    case object WorkflowTable extends BaseEntityTable {
      override def table: Table[_ <: Record] = Workflows.joined
      override val isPublicColumn: Field[java.lang.Boolean] = RESOURCE.IS_PUBLIC
      override val idColumn: Field[Integer] = WORKFLOW.WID
      override def joinWithOwner: Table[_ <: Record] =
        Workflows.joined.join(USER).on(USER.UID.eq(RESOURCE.OWNER_UID))
    }

    def apply(entityType: EntityType): BaseEntityTable = EntityTables(entityType).base
  }

  // ==================== BASE LC (like & clone) TABLE ====================
  sealed trait BaseLCTable {
    type R <: Record
    val table: Table[R]
    val uidColumn: TableField[R, Integer]
    val idColumn: TableField[R, Integer]
  }

  // ==================== LIKE TABLE ====================
  sealed trait LikeTable extends BaseLCTable

  object LikeTable {
    case object WorkflowLikeTable extends LikeTable {
      override type R = WorkflowUserLikesRecord
      override val table: Table[WorkflowUserLikesRecord] = WORKFLOW_USER_LIKES
      override val uidColumn: TableField[WorkflowUserLikesRecord, Integer] =
        WORKFLOW_USER_LIKES.UID
      override val idColumn: TableField[WorkflowUserLikesRecord, Integer] = WORKFLOW_USER_LIKES.WID
    }

    case object DatasetLikeTable extends LikeTable {
      override type R = DatasetUserLikesRecord
      override val table: Table[DatasetUserLikesRecord] = DATASET_USER_LIKES
      override val uidColumn: TableField[DatasetUserLikesRecord, Integer] =
        DATASET_USER_LIKES.UID
      override val idColumn: TableField[DatasetUserLikesRecord, Integer] = DATASET_USER_LIKES.DID
    }

    case object ModelLikeTable extends LikeTable {
      override type R = ModelUserLikesRecord
      override val table: Table[ModelUserLikesRecord] = MODEL_USER_LIKES
      override val uidColumn: TableField[ModelUserLikesRecord, Integer] = MODEL_USER_LIKES.UID
      override val idColumn: TableField[ModelUserLikesRecord, Integer] = MODEL_USER_LIKES.MID
    }

    def apply(entityType: EntityType): LikeTable = EntityTables(entityType).like
  }

  // ==================== CLONE TABLE ====================
  sealed trait CloneTable extends BaseLCTable

  object CloneTable {
    case object WorkflowCloneTable extends CloneTable {
      override type R = WorkflowUserClonesRecord
      override val table: Table[WorkflowUserClonesRecord] = WORKFLOW_USER_CLONES
      override val uidColumn: TableField[WorkflowUserClonesRecord, Integer] =
        WORKFLOW_USER_CLONES.UID
      override val idColumn: TableField[WorkflowUserClonesRecord, Integer] =
        WORKFLOW_USER_CLONES.WID
    }

    /** For callers that cannot proceed without one; see `EntityTableSet.cloneTable`. */
    def apply(entityType: EntityType): CloneTable =
      EntityTables(entityType).cloneTable.getOrElse(
        throw new IllegalArgumentException(s"Unsupported entity type: $entityType for clone")
      )
  }

  // ==================== VIEW COUNT TABLE ====================
  sealed trait ViewCountTable {
    type R <: Record
    val table: Table[R]
    val idColumn: TableField[R, Integer]
    val viewCountColumn: TableField[R, Integer]
  }

  object ViewCountTable {
    case object WorkflowViewCountTable extends ViewCountTable {
      override type R = WorkflowViewCountRecord
      override val table: Table[WorkflowViewCountRecord] = WORKFLOW_VIEW_COUNT
      override val idColumn: TableField[WorkflowViewCountRecord, Integer] = WORKFLOW_VIEW_COUNT.WID
      override val viewCountColumn: TableField[WorkflowViewCountRecord, Integer] =
        WORKFLOW_VIEW_COUNT.VIEW_COUNT
    }

    case object DatasetViewCountTable extends ViewCountTable {
      override type R = DatasetViewCountRecord
      override val table: Table[DatasetViewCountRecord] = DATASET_VIEW_COUNT
      override val idColumn: TableField[DatasetViewCountRecord, Integer] = DATASET_VIEW_COUNT.DID
      override val viewCountColumn: TableField[DatasetViewCountRecord, Integer] =
        DATASET_VIEW_COUNT.VIEW_COUNT
    }

    case object ModelViewCountTable extends ViewCountTable {
      override type R = ModelViewCountRecord
      override val table: Table[ModelViewCountRecord] = MODEL_VIEW_COUNT
      override val idColumn: TableField[ModelViewCountRecord, Integer] = MODEL_VIEW_COUNT.MID
      override val viewCountColumn: TableField[ModelViewCountRecord, Integer] =
        MODEL_VIEW_COUNT.VIEW_COUNT
    }

    def apply(entityType: EntityType): ViewCountTable = EntityTables(entityType).viewCount
  }
}
