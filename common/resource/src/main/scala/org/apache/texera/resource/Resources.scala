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

import jakarta.ws.rs.NotFoundException
import org.apache.texera.dao.jooq.generated.Tables.RESOURCE
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.jooq.DSLContext

/**
  * The part of a resource that every kind shares: the rows of the `resource` table. A kind's
  * own table holds a row with the same id, which whoever creates the kind's row writes in the
  * same transaction as [[create]].
  */
object Resources {

  val MaxNameLength = 256

  /**
    * The header of a request that makes a resource, naming the conversation it is made in: the
    * rid to pass as `createdIn`.
    */
  final val ConversationHeader = "Texera-Conversation"

  /**
    * Makes the shared row of a new resource, owned by `creator`.
    *
    * @param createdIn the conversation the resource is made in, if it is made in one: `creator`
    *                  must be able to write in it, since whoever the conversation is shared with
    *                  reaches what was made in it
    * @return the new resource's rid, which is also the id of its kind's row
    */
  def create(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      name: String,
      creator: Integer,
      description: Option[String] = None,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None
  ): Integer =
    tryCreate(ctx, kind, name, creator, description, isPublic, createdIn)
      .fold(refusal => throw refusal.exception, identity)

  /** As [[create]], answering with the refusal where [[create]] raises it. */
  def tryCreate(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      name: String,
      creator: Integer,
      description: Option[String] = None,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None
  ): Either[Refusal, Integer] =
    for {
      _ <- madeIn(ctx, kind, creator, createdIn)
      trimmed <- named(name)
    } yield ctx
      .insertInto(RESOURCE)
      .set(RESOURCE.KIND, kind)
      .set(RESOURCE.NAME, trimmed)
      .set(RESOURCE.DESCRIPTION, description.orNull)
      .set(RESOURCE.CREATED_BY, creator)
      .set(RESOURCE.OWNER_UID, creator)
      .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.valueOf(isPublic))
      .set(RESOURCE.CREATED_IN, createdIn.orNull)
      .returning(RESOURCE.RID)
      .fetchOne()
      .getRid

  /** Whether `creator` may make a resource of `kind` in the conversation `createdIn`. */
  private def madeIn(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      creator: Integer,
      createdIn: Option[Integer]
  ): Either[Refusal, Unit] =
    createdIn match {
      case None => Right(())
      case Some(cid) =>
        ResourceAccess.check(ctx, cid, creator, AccessLevel.Write).flatMap {
          case (conversation, _) =>
            if (conversation.getKind != ResourceKindEnum.CONVERSATION)
              Left(Refusal.BadRequest(s"Resource $cid is not a conversation."))
            else if (kind == ResourceKindEnum.CONVERSATION)
              Left(Refusal.BadRequest("A conversation is not made in a conversation."))
            else Right(())
        }
    }

  def find(ctx: DSLContext, rid: Integer): Option[ResourceRecord] =
    Option(ctx.selectFrom(RESOURCE).where(RESOURCE.RID.eq(rid)).fetchOne())

  /** The resource `rid` of `kind`. @throws jakarta.ws.rs.NotFoundException when there is none */
  def get(ctx: DSLContext, rid: Integer, kind: ResourceKindEnum): ResourceRecord =
    find(ctx, rid)
      .filter(_.getKind == kind)
      .getOrElse(throw new NotFoundException(s"No ${ResourceAccess.kindWord(kind)} $rid."))

  /**
    * Changes the shared fields that are given, and leaves the others.
    *
    * @param description Some(None) removes the description
    */
  def update(
      ctx: DSLContext,
      rid: Integer,
      name: Option[String] = None,
      description: Option[Option[String]] = None,
      isPublic: Option[Boolean] = None
  ): Unit =
    tryUpdate(ctx, rid, name, description, isPublic).foreach(refusal => throw refusal.exception)

  /** As [[update]], answering with the refusal where [[update]] raises it. */
  def tryUpdate(
      ctx: DSLContext,
      rid: Integer,
      name: Option[String] = None,
      description: Option[Option[String]] = None,
      isPublic: Option[Boolean] = None
  ): Option[Refusal] =
    name.map(named) match {
      case Some(Left(refusal)) => Some(refusal)
      case valid =>
        val changes = new java.util.HashMap[org.jooq.Field[_], Any]()
        valid.foreach(_.foreach(value => changes.put(RESOURCE.NAME, value)))
        description.foreach(value => changes.put(RESOURCE.DESCRIPTION, value.orNull))
        isPublic.foreach(value => changes.put(RESOURCE.IS_PUBLIC, java.lang.Boolean.valueOf(value)))
        if (!changes.isEmpty)
          ctx.update(RESOURCE).set(changes).where(RESOURCE.RID.eq(rid)).execute()
        None
    }

  /** Deletes the shared row, and with it the kind's row and whatever references either. */
  def delete(ctx: DSLContext, rid: Integer): Unit =
    ctx.deleteFrom(RESOURCE).where(RESOURCE.RID.eq(rid)).execute()

  private def named(name: String): Either[Refusal, String] = {
    val trimmed = Option(name).map(_.trim).getOrElse("")
    if (trimmed.isEmpty) Left(Refusal.BadRequest("A resource needs a name."))
    else if (trimmed.length > MaxNameLength)
      Left(Refusal.BadRequest(s"A name is at most $MaxNameLength characters."))
    else Right(trimmed)
  }
}
