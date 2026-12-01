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

import com.typesafe.scalalogging.LazyLogging
import org.apache.texera.amber.core.storage.util.LakeFSStorageClient
import org.apache.texera.amber.core.storage.{
  DatasetEntry,
  Datasets,
  ModelEntry,
  Models,
  RepositoryKind
}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.RESOURCE
import org.apache.texera.dao.jooq.generated.enums.PrivilegeEnum
import org.apache.texera.dao.jooq.generated.tables.User.USER
import org.apache.texera.dao.jooq.generated.tables.pojos.User
import org.apache.texera.resource.ResourceAccess.Reached
import org.apache.texera.resource.{AccessLevel, ResourceAccess}
import org.apache.texera.web.resource.dashboard.DashboardResource.{
  DashboardClickableFileEntry,
  SearchQueryParams
}
import org.apache.texera.web.resource.dashboard.hub.EntityTables.BaseEntityTable
import org.apache.texera.web.resource.dashboard.user.dataset.DatasetResource.DashboardDataset
import org.apache.texera.web.resource.dashboard.user.model.ModelResource.DashboardModel
import org.jooq.{Field, Record, Table}

import java.sql.Timestamp

/**
  * Names the rows and the columns of one kind of LakeFS-backed resource (dataset, model) so
  * unified search and the hub are written once. A new kind is one descriptor plus one
  * `EntityTables` entry.
  *
  * A kind's rows are its own beside their resource rows, which hold the name, the description,
  * the owner and whether it is public. Who is listed them, and what each viewer may do with
  * one, is what the one access rule says (`ResourceAccess.reached`).
  *
  * @tparam E what the service answers one of the kind as
  */
abstract class VersionedResourceTables[E](kind: RepositoryKind[_ <: Record])
    extends BaseEntityTable
    with LazyLogging {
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
  def repositoryNameOf(resource: E): String

  def entry(
      resource: E,
      ownerEmail: String,
      accessPrivilege: PrivilegeEnum,
      isOwner: Boolean,
      size: Long
  ): DashboardClickableFileEntry

  /**
    * The entry of a listed row. `None` when LakeFS cannot size the resource; callers drop it and
    * report a mismatch.
    */
  final def hydrate(record: Record): Option[(Integer, DashboardClickableFileEntry)] = {
    val resource = resourceIn(record)
    val (accessPrivilege, isOwner) = accessIn(record)
    repositorySize(resource).map { size =>
      idOf(resource) -> entry(
        resource,
        record.into(USER).into(classOf[User]).getEmail,
        accessPrivilege,
        isOwner,
        size
      )
    }
  }

  final def repositorySize(resource: E): Option[Long] = {
    val repositoryName = repositoryNameOf(resource)
    try {
      Some(LakeFSStorageClient.retrieveRepositorySize(repositoryName))
    } catch {
      case e: io.lakefs.clients.sdk.ApiException =>
        logger.error(
          s"LakeFS ApiException for $resourceType repository '$repositoryName': ${e.getMessage}",
          e
        )
        None
    }
  }
}

object VersionedResourceTables {

  case object DatasetTables extends VersionedResourceTables[DatasetEntry](Datasets) {
    override val resourceType: String = SearchQueryBuilder.DATASET_RESOURCE_TYPE

    override def searchIds(params: SearchQueryParams): java.util.List[Integer] = params.datasetIds

    override def resourceIn(record: Record): DatasetEntry = Datasets.entryIn(record)
    override def idOf(resource: DatasetEntry): Integer = resource.did
    override def repositoryNameOf(resource: DatasetEntry): String = resource.repositoryName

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

    override def resourceIn(record: Record): ModelEntry = Models.entryIn(record)
    override def idOf(resource: ModelEntry): Integer = resource.mid
    override def repositoryNameOf(resource: ModelEntry): String = resource.repositoryName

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
