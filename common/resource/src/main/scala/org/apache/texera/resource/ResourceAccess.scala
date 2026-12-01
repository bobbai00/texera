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

import jakarta.ws.rs.{BadRequestException, ForbiddenException, NotFoundException}
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS, USER}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum}
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.jooq.impl.DSL
import org.jooq.{Condition, DSLContext, Field, SelectJoinStep, Record => JooqRecord}

import scala.jdk.CollectionConverters._

/**
  * The one rule for what a user may do with a resource, of any kind. A user's level on a
  * resource is the highest of:
  *
  *  - OWN, when they are its owner;
  *  - WRITE or READ, when its access list has a row for them;
  *  - READ, when it is public;
  *  - the level they have on the conversation the resource was made in, up to WRITE.
  *
  * The last is how sharing a chat shares what the chat made: nothing is copied, so taking the
  * chat back takes the rest back with it. A conversation is not made in a conversation, so the
  * rule reaches one step and no further.
  */
object ResourceAccess {

  /**
    * A user's level on a resource.
    *
    * @param through the conversation the level comes through, when it is higher than what the
    *                resource itself gives the user
    */
  case class Standing(level: AccessLevel, through: Option[Integer])

  /** A row of an access list. */
  case class Entry(uid: Integer, name: String, email: String, privilege: PrivilegeEnum)

  // The resource, the user's row in its access list, the conversation it was made in, and the
  // user's row in that conversation's access list.
  val R = RESOURCE.as("r")
  private val A = RESOURCE_ACCESS.as("a")
  private val C = RESOURCE.as("c")
  private val CA = RESOURCE_ACCESS.as("ca")

  private val directRank = DSL.name("direct_rank")
  private val throughRank = DSL.name("through_rank")

  private def rank(
      owner: Field[Integer],
      privilege: Field[PrivilegeEnum],
      isPublic: Field[java.lang.Boolean],
      uid: Integer
  ): Field[Integer] =
    DSL.greatest(
      DSL.when(owner.eq(uid), DSL.inline(AccessLevel.Own.rank)).otherwise(DSL.inline(0)),
      DSL
        .when(privilege.eq(PrivilegeEnum.WRITE), DSL.inline(AccessLevel.Write.rank))
        .when(privilege.eq(PrivilegeEnum.READ), DSL.inline(AccessLevel.Read.rank))
        .otherwise(DSL.inline(0)),
      DSL.when(isPublic.isTrue, DSL.inline(AccessLevel.Read.rank)).otherwise(DSL.inline(0))
    )

  /**
    * Every resource, as [[R]], with what `uid` may do with it: a query to narrow, join and order.
    * Read a row's standing with [[standingIn]], and keep to what the user reaches with
    * [[reachable]].
    */
  def standings(ctx: DSLContext, uid: Integer): SelectJoinStep[JooqRecord] =
    ctx
      .select(R.fields(): _*)
      .select(
        rank(R.OWNER_UID, A.PRIVILEGE, R.IS_PUBLIC, uid).as(directRank),
        DSL
          .least(
            DSL.inline(AccessLevel.Write.rank),
            rank(C.OWNER_UID, CA.PRIVILEGE, C.IS_PUBLIC, uid)
          )
          .as(throughRank)
      )
      .from(R)
      .leftJoin(A)
      .on(A.RID.eq(R.RID).and(A.UID.eq(uid)))
      .leftJoin(C)
      .on(C.RID.eq(R.CREATED_IN).and(C.KIND.eq(ResourceKindEnum.CONVERSATION)))
      .leftJoin(CA)
      .on(CA.RID.eq(C.RID).and(CA.UID.eq(uid)))

  /** The standing a row of [[standings]] holds. */
  def standingIn(row: JooqRecord): Standing = {
    val direct = row.get(directRank, classOf[Integer]).intValue
    val through = row.get(throughRank, classOf[Integer]).intValue
    if (through > direct) Standing(AccessLevel.ofRank(through), Option(row.get(R.CREATED_IN)))
    else Standing(AccessLevel.ofRank(direct), None)
  }

  /**
    * What `uid` reaches without it being public: what they own, what is shared with them, and
    * what was made in a conversation that is theirs or shared with them. A condition on the
    * rows [[standings]] joins.
    */
  def reachable(uid: Integer): Condition =
    R.OWNER_UID
      .eq(uid)
      .or(A.UID.isNotNull)
      .or(C.RID.isNotNull.and(C.OWNER_UID.eq(uid).or(CA.UID.isNotNull)))

  /** The resource `rid` and what `uid` may do with it; None when there is no such resource. */
  def find(ctx: DSLContext, rid: Integer, uid: Integer): Option[(ResourceRecord, Standing)] =
    Option(standings(ctx, uid).where(R.RID.eq(rid)).fetchOne())
      .map(row => (resourceIn(row), standingIn(row)))

  def levelOf(ctx: DSLContext, rid: Integer, uid: Integer): AccessLevel =
    find(ctx, rid, uid).map(_._2.level).getOrElse(AccessLevel.None)

  /**
    * The resource `rid`, when `uid` has `level` on it.
    *
    * @throws jakarta.ws.rs.NotFoundException  when there is no such resource, or `uid` may not
    *                                          even read it: the two are told apart to no one
    * @throws jakarta.ws.rs.ForbiddenException when `uid` may read it and no more than that
    */
  def require(
      ctx: DSLContext,
      rid: Integer,
      uid: Integer,
      level: AccessLevel
  ): (ResourceRecord, Standing) =
    find(ctx, rid, uid) match {
      case Some((resource, standing)) if standing.level >= level => (resource, standing)
      case Some((resource, standing)) if standing.level >= AccessLevel.Read =>
        throw new ForbiddenException(
          s"You need ${wordFor(level)} access to the ${kindWord(resource.getKind)} ${resource.getName}."
        )
      case _ => throw new NotFoundException(s"No resource $rid.")
    }

  /**
    * The resources `uid` reaches, with what they may do with each, newest first.
    *
    * @param withPublic whether every public resource is among them, as a hub lists them, or
    *                   only what is the user's and what is shared with them
    */
  def list(
      ctx: DSLContext,
      uid: Integer,
      where: Condition = DSL.noCondition(),
      withPublic: Boolean = false,
      limit: Int = 100,
      offset: Int = 0
  ): Seq[(ResourceRecord, Standing)] = {
    val reached = if (withPublic) reachable(uid).or(R.IS_PUBLIC.isTrue) else reachable(uid)
    standings(ctx, uid)
      .where(reached.and(where))
      .orderBy(R.CREATION_TIME.desc(), R.RID.desc())
      .limit(limit)
      .offset(offset)
      .fetch()
      .asScala
      .map(row => (resourceIn(row), standingIn(row)))
      .toSeq
  }

  /** The resource a row of [[standings]] holds. */
  def resourceIn(row: JooqRecord): ResourceRecord = row.into(R).into(classOf[ResourceRecord])

  /** The resources made in conversation `cid`, which whoever the conversation is shared with reaches. */
  def madeIn(ctx: DSLContext, cid: Integer): Seq[ResourceRecord] =
    ctx
      .selectFrom(RESOURCE)
      .where(RESOURCE.CREATED_IN.eq(cid))
      .orderBy(RESOURCE.CREATION_TIME.asc(), RESOURCE.RID.asc())
      .fetch()
      .asScala
      .toSeq

  /** Who `rid` is shared with, by name. The owner is not among them. */
  def entries(ctx: DSLContext, rid: Integer): Seq[Entry] =
    ctx
      .select(USER.UID, USER.NAME, USER.EMAIL, RESOURCE_ACCESS.PRIVILEGE)
      .from(RESOURCE_ACCESS)
      .join(USER)
      .on(USER.UID.eq(RESOURCE_ACCESS.UID))
      .where(RESOURCE_ACCESS.RID.eq(rid))
      .orderBy(USER.NAME.asc(), USER.UID.asc())
      .fetch()
      .asScala
      .map(row => Entry(row.value1(), row.value2(), row.value3(), row.value4()))
      .toSeq

  /**
    * Shares `rid` with `grantee` at `privilege`, or changes what they have. The owner's own
    * access is not a row and cannot be made one.
    */
  def grant(ctx: DSLContext, rid: Integer, grantee: Integer, privilege: PrivilegeEnum): Unit = {
    if (privilege == PrivilegeEnum.NONE)
      throw new BadRequestException("Share with READ or WRITE; to take access back, remove it.")
    val resource = Option(ctx.selectFrom(RESOURCE).where(RESOURCE.RID.eq(rid)).fetchOne())
      .getOrElse(throw new NotFoundException(s"No resource $rid."))
    if (resource.getOwnerUid == grantee)
      throw new BadRequestException("The owner already has every access to it.")
    ctx
      .insertInto(RESOURCE_ACCESS)
      .set(RESOURCE_ACCESS.RID, rid)
      .set(RESOURCE_ACCESS.UID, grantee)
      .set(RESOURCE_ACCESS.PRIVILEGE, privilege)
      .onConflict(RESOURCE_ACCESS.RID, RESOURCE_ACCESS.UID)
      .doUpdate()
      .set(RESOURCE_ACCESS.PRIVILEGE, privilege)
      .execute()
  }

  /** Takes back what `uid` was given on `rid`. @return whether there was anything to take back */
  def revoke(ctx: DSLContext, rid: Integer, uid: Integer): Boolean =
    ctx
      .deleteFrom(RESOURCE_ACCESS)
      .where(RESOURCE_ACCESS.RID.eq(rid).and(RESOURCE_ACCESS.UID.eq(uid)))
      .execute() > 0

  private def wordFor(level: AccessLevel): String =
    level match {
      case AccessLevel.Own   => "to own"
      case AccessLevel.Write => "edit"
      case _                 => "view"
    }

  /** A kind as a sentence names it: "computing unit" for COMPUTING_UNIT. */
  def kindWord(kind: ResourceKindEnum): String = kind.getLiteral.toLowerCase.replace('_', ' ')
}
