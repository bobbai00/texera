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

package org.apache.texera.web.resource.dashboard

import org.apache.texera.amber.core.storage.{
  DatasetEntry,
  Datasets,
  ModelEntry,
  Models,
  RepositoryKind
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{DATASET_VERSION, MODEL_VERSION, RESOURCE}
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.User.USER
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Versions}
import org.apache.texera.web.resource.dashboard.DashboardResource.{
  DashboardClickableFileEntry,
  SearchQueryParams
}
import org.apache.texera.web.resource.dashboard.hub.EntityTables.BaseEntityTable
import org.apache.texera.web.resource.dashboard.user.dataset.DatasetResource.DashboardDataset
import org.apache.texera.web.resource.dashboard.user.model.ModelResource.DashboardModel
import org.jooq.{Field, Record, Table, TableField}

import java.sql.Timestamp

/**
  * Names the rows and the columns of one kind of resource that has versions of files (dataset,
  * model) so unified search and the hub are written once. A new kind is one descriptor plus one
  * `EntityTables` entry.
  *
  * A kind's rows are its own beside their resource rows, which hold the name, the description,
  * the owner and whether it is public. Who is listed them, and what each viewer may do with
  * one, is what the one access rule says (`ResourceAccess.reached`). How large one is, is what
  * the row of its latest version says ([[sizeColumn]]).
  *
  * @tparam E what the service answers one of the kind as
  */
abstract class VersionedResourceTables[E](kind: RepositoryKind[_ <: Record])
    extends BaseEntityTable {
  val resourceType: String

  override def table: Table[_ <: Record] = kind.joined
  override val idColumn: Field[Integer] = kind.id
  override val isPublicColumn: Field[java.lang.Boolean] = RESOURCE.IS_PUBLIC
  val nameColumn: Field[String] = RESOURCE.NAME
  val descriptionColumn: Field[String] = RESOURCE.DESCRIPTION
  val creationTimeColumn: Field[Timestamp] = RESOURCE.CREATION_TIME
  val ownerUidColumn: Field[Integer] = RESOURCE.OWNER_UID

  /** In the rows of [[listedFor]], the rank of the viewer's level (`AccessLevel.ofRank`). */
  val accessLevelColumn: Field[Integer] = Reached.LEVEL

  /** In the kind's table of versions: whose a version is, its number, and the bytes it holds. */
  protected val versionResourceColumn: TableField[_ <: Record, Integer]
  protected val versionNumberColumn: TableField[_ <: Record, Integer]
  protected val versionSizeColumn: TableField[_ <: Record, java.lang.Long]

  /**
    * The size of the resource of a row of the kind, to select beside the row's own columns:
    * the bytes of its latest version, and 0 with no version (`Versions.latestSize`), which is
    * the size the file service answers. [[hydrate]] reads it, so whatever lists rows to
    * hydrate selects it. `lazy`: the three columns above are a descriptor's own `val`s, still
    * null while this class's constructor runs.
    */
  lazy val sizeColumn: Field[java.lang.Long] =
    Versions
      .latestSize(kind.id, versionResourceColumn, versionNumberColumn, versionSizeColumn)
      .as("latest_version_size")

  final override def joinWithOwner: Table[_ <: Record] =
    kind.joined.join(USER).on(USER.UID.eq(RESOURCE.OWNER_UID))

  /**
    * The rows a viewer is listed, each beside its owner's USER row and the viewer's level.
    *
    * @param uid        the viewer, or null for one who is not signed in
    * @param withPublic whether every public one is among them, or only what is the viewer's and
    *                   what is shared with them
    */
  final def listedFor(uid: Integer, withPublic: Boolean): Table[_ <: Record] =
    kind.joined
      .join(
        ResourceAccess.reached(
          SqlServer.getInstance().createDSLContext(),
          uid,
          ResourceAccess.R.KIND.eq(kind.kind),
          withPublic
        )
      )
      .on(Reached.RID.eq(kind.id))
      .leftJoin(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))

  /**
    * What the viewer may do with the resource of a listed row, in the words of an access list,
    * and whether they own it.
    */
  final def accessIn(record: Record): (PrivilegeEnum, Boolean) = {
    val level = AccessLevel.ofRank(record.get(accessLevelColumn).intValue)
    (level.privilege, level == AccessLevel.Own)
  }

  def searchIds(params: SearchQueryParams): java.util.List[Integer]

  /** The resource in a row that holds the kind's own columns and its resource row's. */
  def resourceIn(record: Record): E
  def idOf(resource: E): Integer

  def entry(
      resource: E,
      ownerEmail: String,
      accessPrivilege: PrivilegeEnum,
      isOwner: Boolean,
      size: Long
  ): DashboardClickableFileEntry

  /**
    * The resource of a listed row with its entry: the row's own columns, its owner's, the
    * viewer's level and [[sizeColumn]].
    *
    * @throws IllegalArgumentException if the row was listed without [[sizeColumn]]
    */
  final def hydrate(record: Record): (Integer, DashboardClickableFileEntry) = {
    val resource = resourceIn(record)
    val (accessPrivilege, isOwner) = accessIn(record)
    idOf(resource) -> entry(
      resource,
      record.into(USER).into(classOf[User]).getEmail,
      accessPrivilege,
      isOwner,
      record.get(sizeColumn).longValue
    )
  }
}

object VersionedResourceTables {

  case object DatasetTables extends VersionedResourceTables[DatasetEntry](Datasets) {
    override val resourceType: String = SearchQueryBuilder.DATASET_RESOURCE_TYPE

    override def searchIds(params: SearchQueryParams): java.util.List[Integer] = params.datasetIds

    override protected val versionResourceColumn: TableField[_ <: Record, Integer] =
      DATASET_VERSION.DID
    override protected val versionNumberColumn: TableField[_ <: Record, Integer] =
      DATASET_VERSION.VNO
    override protected val versionSizeColumn: TableField[_ <: Record, java.lang.Long] =
      DATASET_VERSION.SIZE_BYTES

    override def resourceIn(record: Record): DatasetEntry = Datasets.entryIn(record)
    override def idOf(resource: DatasetEntry): Integer = resource.did

    override def entry(
        resource: DatasetEntry,
        ownerEmail: String,
        accessPrivilege: PrivilegeEnum,
        isOwner: Boolean,
        size: Long
    ): DashboardClickableFileEntry =
      DashboardClickableFileEntry(
        resourceType = resourceType,
        dataset = Some(DashboardDataset(resource, ownerEmail, accessPrivilege, isOwner, size))
      )
  }

  case object ModelTables extends VersionedResourceTables[ModelEntry](Models) {
    override val resourceType: String = SearchQueryBuilder.MODEL_RESOURCE_TYPE

    override def searchIds(params: SearchQueryParams): java.util.List[Integer] = params.modelIds

    override protected val versionResourceColumn: TableField[_ <: Record, Integer] =
      MODEL_VERSION.MID
    override protected val versionNumberColumn: TableField[_ <: Record, Integer] =
      MODEL_VERSION.VNO
    override protected val versionSizeColumn: TableField[_ <: Record, java.lang.Long] =
      MODEL_VERSION.SIZE_BYTES

    override def resourceIn(record: Record): ModelEntry = Models.entryIn(record)
    override def idOf(resource: ModelEntry): Integer = resource.mid

    override def entry(
        resource: ModelEntry,
        ownerEmail: String,
        accessPrivilege: PrivilegeEnum,
        isOwner: Boolean,
        size: Long
    ): DashboardClickableFileEntry =
      DashboardClickableFileEntry(
        resourceType = resourceType,
        model = Some(DashboardModel(resource, ownerEmail, accessPrivilege, isOwner, size))
      )
  }
}
