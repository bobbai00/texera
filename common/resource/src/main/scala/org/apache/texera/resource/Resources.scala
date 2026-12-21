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
    * The header of a request that makes a resource, naming the project it goes into: the rid to
    * pass as `project`.
    */
  final val ProjectHeader = "Texera-Project"

  /**
    * Makes the shared row of a new resource, owned by `creator`.
    *
    * @param createdIn the conversation or the session the resource is made in, if it is made in
    *                  one: `creator` must be able to write in it, since whoever it is shared with
    *                  reaches what was made in it. What a chat of a session makes is made in the
    *                  session (see [[madeIn]])
    * @param project   the project the request names for it, if it names one. The resource goes
    *                  into that project, else into the project of what it is made in, else into
    *                  none; `creator` must be able to write in the project it goes into, since
    *                  whoever the project is shared with reaches what is in it
    * @return the new resource's rid, which is also the id of its kind's row
    */
  def create(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      name: String,
      creator: Integer,
      description: Option[String] = None,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Integer =
    tryCreate(ctx, kind, name, creator, description, isPublic, createdIn, project)
      .fold(refusal => throw refusal.exception, identity)

  /** As [[create]], answering with the refusal where [[create]] raises it. */
  def tryCreate(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      name: String,
      creator: Integer,
      description: Option[String] = None,
      isPublic: Boolean = false,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None
  ): Either[Refusal, Integer] =
    for {
      container <- madeIn(ctx, kind, creator, createdIn)
      in <- projectFor(
        ctx,
        kind,
        creator,
        project.orElse(container.flatMap(c => Option(c.getProject)))
      )
      _ <- notPublic(kind, isPublic).toLeft(())
      trimmed <- named(name)
    } yield ctx
      .insertInto(RESOURCE)
      .set(RESOURCE.KIND, kind)
      .set(RESOURCE.NAME, trimmed)
      .set(RESOURCE.DESCRIPTION, description.orNull)
      .set(RESOURCE.CREATED_BY, creator)
      .set(RESOURCE.OWNER_UID, creator)
      .set(RESOURCE.IS_PUBLIC, java.lang.Boolean.valueOf(isPublic))
      .set(RESOURCE.CREATED_IN, container.map(_.getRid).orNull)
      .set(RESOURCE.PROJECT, in.orNull)
      .returning(RESOURCE.RID)
      .fetchOne()
      .getRid

  /**
    * Whether `creator` may make a resource of `kind` in `createdIn`, a conversation or a session,
    * and what it is made in then. What a chat of a session makes is made in the session, where the
    * creator may write in it: whoever the session is shared with reaches it then, one step from the
    * session, as they reach the chat itself.
    *
    * @return what it is made in, when it is made in something
    */
  private def madeIn(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      creator: Integer,
      createdIn: Option[Integer]
  ): Either[Refusal, Option[ResourceRecord]] =
    createdIn match {
      case None => Right(None)
      case Some(cid) =>
        ResourceAccess.check(ctx, cid, creator, AccessLevel.Write).flatMap {
          case (container, _) =>
            val word = container.getKind.getLiteral
            if (!ResourceAccess.Containers.contains(container.getKind))
              Left(Refusal.BadRequest(s"Resource $cid is not a conversation or a session."))
            else if (kind == container.getKind)
              Left(Refusal.BadRequest(s"A $word is not made in a $word."))
            // Through the container, its people would reach the project, but not what is in it.
            else if (kind == ResourceKindEnum.PROJECT)
              Left(Refusal.BadRequest(s"A project is not made in a $word."))
            else Right(Some(sessionOf(ctx, container, creator).getOrElse(container)))
        }
    }

  /** The session a conversation was made in, where `creator` may write in it. */
  private def sessionOf(
      ctx: DSLContext,
      conversation: ResourceRecord,
      creator: Integer
  ): Option[ResourceRecord] =
    Option(conversation.getCreatedIn)
      .filter(_ => conversation.getKind == ResourceKindEnum.CONVERSATION)
      .flatMap(sid => ResourceAccess.find(ctx, sid, creator))
      .collect {
        case (session, standing)
            if session.getKind == ResourceKindEnum.SESSION && standing.level >= AccessLevel.Write =>
          session
      }

  /**
    * Whether `uid` may put a resource of `kind` into the project `project`: it must be a project,
    * which `uid` may write in, and a project goes into no project.
    *
    * @return the project's rid, or None for no project
    */
  def projectFor(
      ctx: DSLContext,
      kind: ResourceKindEnum,
      uid: Integer,
      project: Option[Integer]
  ): Either[Refusal, Option[Integer]] =
    project match {
      case None => Right(None)
      case Some(_) if kind == ResourceKindEnum.PROJECT =>
        Left(Refusal.BadRequest("A project is not put in a project."))
      case Some(pid) =>
        ResourceAccess.check(ctx, pid, uid, AccessLevel.Write).flatMap {
          case (found, _) =>
            if (found.getKind != ResourceKindEnum.PROJECT)
              Left(Refusal.BadRequest(s"Resource $pid is not a project."))
            else Right(Some(pid))
        }
    }

  /**
    * The kinds that are never public, each with why: they are shared with named people only. What a
    * public session would be is not decided (design/session.md).
    */
  private final val NeverPublic: Map[ResourceKindEnum, String] = Map(
    ResourceKindEnum.PROJECT -> "A project is shared with named people only, never made public.",
    ResourceKindEnum.SESSION -> "A session is shared with named people only, never made public."
  )

  /** The refusal of making a resource of `kind` public, when it would be made so. */
  private def notPublic(kind: ResourceKindEnum, isPublic: Boolean): Option[Refusal] =
    if (isPublic) NeverPublic.get(kind).map(Refusal.BadRequest(_)) else None

  /**
    * Puts `resource` into the project `project`, out of the one it was in, or, with None, takes
    * it out of its project. Whoever asks must be able to write in the project it goes into; that
    * they own the resource is the caller's to check, as only its owner moves it.
    */
  def move(
      ctx: DSLContext,
      resource: ResourceRecord,
      project: Option[Integer],
      uid: Integer
  ): Unit =
    tryMove(ctx, resource, project, uid).foreach(refusal => throw refusal.exception)

  /** As [[move]], answering with the refusal where [[move]] raises it. */
  def tryMove(
      ctx: DSLContext,
      resource: ResourceRecord,
      project: Option[Integer],
      uid: Integer
  ): Option[Refusal] =
    projectFor(ctx, resource.getKind, uid, project) match {
      case Left(refusal) => Some(refusal)
      // Whoever the project is shared with would write in it.
      case Right(Some(_)) if SystemAccount.owns(resource.getOwnerUid) =>
        Some(Refusal.BadRequest(SystemAccount.NotShared))
      case Right(in) =>
        ctx
          .update(RESOURCE)
          .set(RESOURCE.PROJECT, in.orNull)
          .where(RESOURCE.RID.eq(resource.getRid))
          .execute()
        None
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
        val refused =
          if (isPublic.contains(true))
            find(ctx, rid).flatMap(found => notPublic(found.getKind, true))
          else None
        if (refused.isEmpty) {
          val changes = new java.util.HashMap[org.jooq.Field[_], Any]()
          valid.foreach(_.foreach(value => changes.put(RESOURCE.NAME, value)))
          description.foreach(value => changes.put(RESOURCE.DESCRIPTION, value.orNull))
          isPublic.foreach(value =>
            changes.put(RESOURCE.IS_PUBLIC, java.lang.Boolean.valueOf(value))
          )
          if (!changes.isEmpty)
            ctx.update(RESOURCE).set(changes).where(RESOURCE.RID.eq(rid)).execute()
        }
        refused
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
