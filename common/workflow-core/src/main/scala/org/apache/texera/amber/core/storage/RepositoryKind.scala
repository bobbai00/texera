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

package org.apache.texera.amber.core.storage

import org.apache.texera.dao.jooq.generated.Tables.{DATASET, MODEL, RESOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.{DatasetRecord, ModelRecord}
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.jooq.{DSLContext, Field, Record, Table, TableField}

import java.sql.Timestamp

/**
  * A kind of resource whose files are in a repository of its own: a dataset, a model. The kind's
  * table holds the repository and what else is the kind's own; the name, the description, the
  * owner and whether it is public are its resource row's.
  *
  * @param label how a message names one ("dataset", "model")
  * @param id    the kind's id column, which is the rid of its resource row
  */
abstract class RepositoryKind[R <: Record](
    val kind: ResourceKindEnum,
    val label: String,
    val id: TableField[R, Integer],
    val repositoryName: TableField[R, String]
) {
  val table: Table[R] = id.getTable

  /** Each one's own row beside its resource row. */
  val joined: Table[Record] = table.join(RESOURCE).on(RESOURCE.RID.eq(id))

  /** What `uid` may do with the one `rid` names: NONE when `rid` is not an id of this kind. */
  def levelOf(ctx: DSLContext, rid: Integer, uid: Integer): AccessLevel =
    if (rid == null) AccessLevel.None else ResourceAccess.levelOf(ctx, rid, uid, kind)

  /**
    * The id of the one `ownerEmail` owns under `name`. The paths of its files address it so
    * (`/<kind>/<owner email>/<name>/<version>/<file>`), which is why an owner's names are unique
    * within the kind.
    */
  def idOf(ctx: DSLContext, ownerEmail: String, name: String): Option[Integer] =
    Option(
      ctx
        .select(RESOURCE.RID)
        .from(RESOURCE)
        .join(USER)
        .on(USER.UID.eq(RESOURCE.OWNER_UID))
        .where(RESOURCE.KIND.eq(kind))
        .and(USER.EMAIL.eq(ownerEmail))
        .and(RESOURCE.NAME.eq(name))
        .fetchOne(RESOURCE.RID)
    )

  /** Whether `owner` already has one named `name`, other than `excluding`. */
  def nameTaken(
      ctx: DSLContext,
      owner: Integer,
      name: String,
      excluding: Option[Integer] = None
  ): Boolean =
    ctx.fetchExists(
      RESOURCE,
      excluding.foldLeft(
        RESOURCE.KIND.eq(kind).and(RESOURCE.OWNER_UID.eq(owner)).and(RESOURCE.NAME.eq(name))
      )((named, rid) => named.and(RESOURCE.RID.ne(rid)))
    )

  /** The email of the owner of the one `rid` names, or null when there is none. */
  def ownerEmailOf(ctx: DSLContext, rid: Integer): String =
    ctx
      .select(USER.EMAIL)
      .from(RESOURCE)
      .join(USER)
      .on(USER.UID.eq(RESOURCE.OWNER_UID))
      .where(RESOURCE.RID.eq(rid).and(RESOURCE.KIND.eq(kind)))
      .fetchOne(USER.EMAIL)

  /** Deletes the one `rid` names with everything that refers to it, its resource row included. */
  def delete(ctx: DSLContext, rid: Integer): Unit = Resources.delete(ctx, rid)

  /** The value of `field` in `row`, or null when the row does not hold that very column. */
  protected def read[T](row: Record, field: Field[T]): T = {
    val index = row.fields().indexWhere(_ == field)
    if (index >= 0) row.get(index, field.getType) else null.asInstanceOf[T]
  }
}

/**
  * A dataset as the services answer it: the columns of its own row and the ones every resource
  * shares, under the names they had as columns of one table.
  */
case class DatasetEntry(
    did: Integer = null,
    ownerUid: Integer = null,
    name: String = null,
    repositoryName: String = null,
    isPublic: java.lang.Boolean = null,
    isDownloadable: java.lang.Boolean = null,
    description: String = null,
    creationTime: Timestamp = null,
    coverImage: String = null
)

/** The datasets: resources of the kind DATASET. */
object Datasets
    extends RepositoryKind[DatasetRecord](
      ResourceKindEnum.DATASET,
      "dataset",
      DATASET.DID,
      DATASET.REPOSITORY_NAME
    ) {

  /** The dataset in a row of [[joined]], with null for each column the row does not hold. */
  def entryIn(row: Record): DatasetEntry =
    DatasetEntry(
      did = read(row, DATASET.DID),
      ownerUid = read(row, RESOURCE.OWNER_UID),
      name = read(row, RESOURCE.NAME),
      repositoryName = read(row, DATASET.REPOSITORY_NAME),
      isPublic = read(row, RESOURCE.IS_PUBLIC),
      isDownloadable = read(row, DATASET.IS_DOWNLOADABLE),
      description = read(row, RESOURCE.DESCRIPTION),
      creationTime = read(row, RESOURCE.CREATION_TIME),
      coverImage = read(row, DATASET.COVER_IMAGE)
    )

  def find(ctx: DSLContext, did: Integer): Option[DatasetEntry] =
    if (did == null) None
    else Option(ctx.select().from(joined).where(DATASET.DID.eq(did)).fetchOne()).map(entryIn)

  /** The dataset `ownerEmail` owns under `name`. */
  def find(ctx: DSLContext, ownerEmail: String, name: String): Option[DatasetEntry] =
    idOf(ctx, ownerEmail, name).flatMap(find(ctx, _))

  /**
    * Makes a dataset owned by `owner`, with no repository yet. Call it in a transaction: the
    * dataset is its resource row and its own row together.
    *
    * @param createdIn the conversation it is made in, if any
    * @param project   the project the request names for it, if any (see [[Resources.create]])
    * @return its did
    */
  def create(
      ctx: DSLContext,
      owner: Integer,
      name: String,
      description: String,
      isPublic: Boolean,
      isDownloadable: Boolean,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Integer = {
    val did = Resources.create(
      ctx,
      ResourceKindEnum.DATASET,
      name,
      owner,
      // A dataset's description is text, and an empty one where none is given.
      Some(Option(description).getOrElse("")),
      isPublic,
      createdIn,
      project
    )
    ctx
      .insertInto(DATASET)
      .set(DATASET.DID, did)
      .set(DATASET.IS_DOWNLOADABLE, java.lang.Boolean.valueOf(isDownloadable))
      .execute()
    did
  }
}

/**
  * A model as the services answer it: the columns of its own row and the ones every resource
  * shares, under the names they had as columns of one table.
  */
case class ModelEntry(
    mid: Integer = null,
    ownerUid: Integer = null,
    name: String = null,
    repositoryName: String = null,
    isPublic: java.lang.Boolean = null,
    isDownloadable: java.lang.Boolean = null,
    description: String = null,
    creationTime: Timestamp = null,
    coverImage: String = null,
    framework: String = null,
    format: String = null
)

/** The models: resources of the kind MODEL. */
object Models
    extends RepositoryKind[ModelRecord](
      ResourceKindEnum.MODEL,
      "model",
      MODEL.MID,
      MODEL.REPOSITORY_NAME
    ) {

  /** The model in a row of [[joined]], with null for each column the row does not hold. */
  def entryIn(row: Record): ModelEntry =
    ModelEntry(
      mid = read(row, MODEL.MID),
      ownerUid = read(row, RESOURCE.OWNER_UID),
      name = read(row, RESOURCE.NAME),
      repositoryName = read(row, MODEL.REPOSITORY_NAME),
      isPublic = read(row, RESOURCE.IS_PUBLIC),
      isDownloadable = read(row, MODEL.IS_DOWNLOADABLE),
      description = read(row, RESOURCE.DESCRIPTION),
      creationTime = read(row, RESOURCE.CREATION_TIME),
      coverImage = read(row, MODEL.COVER_IMAGE),
      framework = read(row, MODEL.FRAMEWORK),
      format = read(row, MODEL.FORMAT)
    )

  def find(ctx: DSLContext, mid: Integer): Option[ModelEntry] =
    if (mid == null) None
    else Option(ctx.select().from(joined).where(MODEL.MID.eq(mid)).fetchOne()).map(entryIn)

  /** The model `ownerEmail` owns under `name`. */
  def find(ctx: DSLContext, ownerEmail: String, name: String): Option[ModelEntry] =
    idOf(ctx, ownerEmail, name).flatMap(find(ctx, _))

  /**
    * Makes a model owned by `owner`, with no repository yet. Call it in a transaction: the
    * model is its resource row and its own row together.
    *
    * @param createdIn the conversation it is made in, if any
    * @param project   the project the request names for it, if any (see [[Resources.create]])
    * @return its mid
    */
  def create(
      ctx: DSLContext,
      owner: Integer,
      name: String,
      description: String,
      isPublic: Boolean,
      isDownloadable: Boolean,
      framework: String = null,
      format: String = null,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Integer = {
    val mid = Resources.create(
      ctx,
      ResourceKindEnum.MODEL,
      name,
      owner,
      // A model's description is text, and an empty one where none is given.
      Some(Option(description).getOrElse("")),
      isPublic,
      createdIn,
      project
    )
    ctx
      .insertInto(MODEL)
      .set(MODEL.MID, mid)
      .set(MODEL.IS_DOWNLOADABLE, java.lang.Boolean.valueOf(isDownloadable))
      .set(MODEL.FRAMEWORK, framework)
      .set(MODEL.FORMAT, format)
      .execute()
    mid
  }
}
