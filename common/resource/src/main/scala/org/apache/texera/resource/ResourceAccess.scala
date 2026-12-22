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

import jakarta.ws.rs.{BadRequestException, NotFoundException}
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, RESOURCE_ACCESS, RESULT_SOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.{PrivilegeEnum, ResourceKindEnum, UserRoleEnum}
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.dao.jooq.generated.tables.{Resource, ResourceAccess => AccessTable}
import org.jooq.impl.DSL
import org.jooq.{Condition, DSLContext, Field, SelectJoinStep, Table, Record => JooqRecord}

import scala.jdk.CollectionConverters._

/**
  * The one rule for what a user may do with a resource, of any kind. A user's level on a
  * resource is the highest of:
  *
  *  - OWN, when they are its owner, or an administrator and it is the system account's
  *    ([[SystemAccount]]), which they act for;
  *  - WRITE or READ, when its access list has a row for them;
  *  - READ, when it is public;
  *  - the level they have on the conversation the resource was made in, up to WRITE;
  *  - the level they have on the project the resource is in, up to WRITE;
  *  - READ, when it is a result and they may read every resource it was made from.
  *
  * The conversation and the project are how sharing a chat shares what the chat made, and
  * sharing a project what is in it: nothing is copied, so taking the chat or the project back
  * takes the rest back with it. Each reaches one step and no further: the level on the
  * conversation or the project is what the user has on it as its owner, by its access list or as
  * public, never through a third resource. A project is never public: a project is shared with
  * named people only.
  *
  * A result that a workflow keeps (design/workflow-graph.md, "Step 3") is read by whoever may
  * read what it was made from (`result_source`): the workflow it is kept in, and the datasets,
  * models and external resources read upstream of it. It has no access list, is never public and
  * is in no conversation or project, since any of those would show what its sources hold to
  * people who may not read them. Its sources are never results, so this reaches one step too.
  */
object ResourceAccess {

  /**
    * A user's level on a resource.
    *
    * @param through the conversation or the project the level comes through, when it is higher
    *                than what the resource itself gives the user
    */
  case class Standing(level: AccessLevel, through: Option[Integer])

  /** A row of an access list. */
  case class Entry(uid: Integer, name: String, email: String, privilege: PrivilegeEnum)

  // The resource and the user's row in its access list; the conversation it was made in and the
  // user's row in that conversation's access list; the project it is in and the user's row in that
  // project's access list.
  val R = RESOURCE.as("r")
  private val A = RESOURCE_ACCESS.as("a")
  private val C = RESOURCE.as("c")
  private val CA = RESOURCE_ACCESS.as("ca")
  private val P = RESOURCE.as("p")
  private val PA = RESOURCE_ACCESS.as("pa")

  // A source of a result, as a user reaches it: the same joins, under names of their own.
  private val S = RESOURCE.as("s")
  private val SA = RESOURCE_ACCESS.as("sa")
  private val SC = RESOURCE.as("sc")
  private val SCA = RESOURCE_ACCESS.as("sca")
  private val SP = RESOURCE.as("sp")
  private val SPA = RESOURCE_ACCESS.as("spa")

  private val directRank = DSL.name("direct_rank")
  private val conversationRank = DSL.name("conversation_rank")
  private val projectRank = DSL.name("project_rank")

  /** The rank of what `uid` has on a resource as its owner or by a row of its access list. */
  private def rank(
      owner: Field[Integer],
      privilege: Field[PrivilegeEnum],
      uid: Integer
  ): Field[Integer] =
    DSL.greatest(
      DSL.when(owner.eq(uid), DSL.inline(AccessLevel.Own.rank)).otherwise(DSL.inline(0)),
      DSL
        .when(privilege.eq(PrivilegeEnum.WRITE), DSL.inline(AccessLevel.Write.rank))
        .when(privilege.eq(PrivilegeEnum.READ), DSL.inline(AccessLevel.Read.rank))
        .otherwise(DSL.inline(0))
    )

  /** The rank an administrator has on what the system account owns: they act for it. */
  private def systemRank(owner: Field[Integer], uid: Integer): Field[Integer] =
    DSL
      .when(
        owner
          .eq(DSL.inline(SystemAccount.Uid))
          .and(
            DSL.exists(
              DSL
                .selectOne()
                .from(USER)
                .where(USER.UID.eq(uid))
                .and(USER.ROLE.eq(UserRoleEnum.ADMIN))
            )
          ),
        DSL.inline(AccessLevel.Own.rank)
      )
      .otherwise(DSL.inline(0))

  /** The rank a resource gives everyone by being public. */
  private def publicRank(isPublic: Field[java.lang.Boolean]): Field[Integer] =
    DSL.when(isPublic.isTrue, DSL.inline(AccessLevel.Read.rank)).otherwise(DSL.inline(0))

  /** A rank that comes through a conversation or a project, which gives at most WRITE. */
  private def capped(rank: Field[Integer]): Field[Integer] =
    DSL.least(DSL.inline(AccessLevel.Write.rank), rank)

  /**
    * Every resource, as [[R]], with what `uid` may do with it: a query to narrow, join and order.
    * Read a row's standing with [[standingIn]], and keep to what the user reaches with
    * [[reachable]].
    */
  def standings(ctx: DSLContext, uid: Integer): SelectJoinStep[JooqRecord] =
    ctx
      .select(R.fields(): _*)
      .select(
        DSL
          .greatest(
            rank(R.OWNER_UID, A.PRIVILEGE, uid),
            publicRank(R.IS_PUBLIC),
            systemRank(R.OWNER_UID, uid),
            DSL
              .when(isReadableResult(uid), DSL.inline(AccessLevel.Read.rank))
              .otherwise(DSL.inline(0))
          )
          .as(directRank),
        capped(DSL.greatest(rank(C.OWNER_UID, CA.PRIVILEGE, uid), publicRank(C.IS_PUBLIC)))
          .as(conversationRank),
        // A project is never public, so only its owner and its access list count.
        capped(rank(P.OWNER_UID, PA.PRIVILEGE, uid)).as(projectRank)
      )
      .from(joined(R, A, C, CA, P, PA, uid))

  // A resource as `r`, with `uid`'s row in its access list as `a`, the conversation it was made in
  // and that one's row as `c` and `ca`, and the project it is in and that one's row as `p` and `pa`.
  private def joined(
      r: Resource,
      a: AccessTable,
      c: Resource,
      ca: AccessTable,
      p: Resource,
      pa: AccessTable,
      uid: Integer
  ): Table[JooqRecord] =
    r.leftJoin(a)
      .on(a.RID.eq(r.RID).and(a.UID.eq(uid)))
      .leftJoin(c)
      .on(c.RID.eq(r.CREATED_IN).and(c.KIND.eq(ResourceKindEnum.CONVERSATION)))
      .leftJoin(ca)
      .on(ca.RID.eq(c.RID).and(ca.UID.eq(uid)))
      .leftJoin(p)
      .on(p.RID.eq(r.PROJECT).and(p.KIND.eq(ResourceKindEnum.PROJECT)))
      .leftJoin(pa)
      .on(pa.RID.eq(p.RID).and(pa.UID.eq(uid)))

  /**
    * Whether the row of [[R]] is a result that `uid` may read through what it was made from: they
    * may read each of its sources. One that names no source is nobody's to read this way.
    */
  private def isReadableResult(uid: Integer): Condition = {
    // A new query each time: a query's conditions are added to it in place.
    def sources = DSL.selectOne().from(RESULT_SOURCE).where(RESULT_SOURCE.RID.eq(R.RID))
    R.KIND
      .eq(ResourceKindEnum.RESULT)
      .and(DSL.exists(sources))
      .and(DSL.notExists(sources.and(DSL.not(mayRead(RESULT_SOURCE.SOURCE, uid)))))
  }

  /**
    * Whether `uid` may read the resource whose rid `source` holds, by its owner, its access list,
    * its being public, an administrator acting for the system account, and the conversation and
    * the project it is in: a source of a result is never a result. False for a rid that is no
    * resource's, as one that was deleted.
    */
  private def mayRead(source: Field[Integer], uid: Integer): Condition =
    DSL.exists(
      DSL
        .selectOne()
        .from(joined(S, SA, SC, SCA, SP, SPA, uid))
        .where(S.RID.eq(source))
        .and(
          DSL
            .greatest(
              rank(S.OWNER_UID, SA.PRIVILEGE, uid),
              publicRank(S.IS_PUBLIC),
              systemRank(S.OWNER_UID, uid),
              capped(
                DSL.greatest(rank(SC.OWNER_UID, SCA.PRIVILEGE, uid), publicRank(SC.IS_PUBLIC))
              ),
              capped(rank(SP.OWNER_UID, SPA.PRIVILEGE, uid))
            )
            .ge(DSL.inline(AccessLevel.Read.rank))
        )
    )

  /** The standing a row of [[standings]] holds. */
  def standingIn(row: JooqRecord): Standing = {
    val direct = row.get(directRank, classOf[Integer]).intValue
    val conversation = row.get(conversationRank, classOf[Integer]).intValue
    val project = row.get(projectRank, classOf[Integer]).intValue
    if (conversation > direct && conversation >= project)
      Standing(AccessLevel.ofRank(conversation), Option(row.get(R.CREATED_IN)))
    else if (project > direct) Standing(AccessLevel.ofRank(project), Option(row.get(R.PROJECT)))
    else Standing(AccessLevel.ofRank(direct), None)
  }

  /**
    * What `uid` reaches without it being public: what they own, what is shared with them, what
    * was made in a conversation that is theirs or shared with them, what is in a project that is
    * theirs or shared with them, and a result whose every source they may read. A condition on
    * the rows [[standings]] joins.
    */
  def reachable(uid: Integer): Condition =
    R.OWNER_UID
      .eq(uid)
      .or(A.UID.isNotNull)
      .or(C.RID.isNotNull.and(C.OWNER_UID.eq(uid).or(CA.UID.isNotNull)))
      .or(P.RID.isNotNull.and(P.OWNER_UID.eq(uid).or(PA.UID.isNotNull)))
      .or(isReadableResult(uid))

  /** The resource `rid` and what `uid` may do with it; None when there is no such resource. */
  def find(ctx: DSLContext, rid: Integer, uid: Integer): Option[(ResourceRecord, Standing)] =
    Option(standings(ctx, uid).where(R.RID.eq(rid)).fetchOne())
      .map(row => (resourceIn(row), standingIn(row)))

  def levelOf(ctx: DSLContext, rid: Integer, uid: Integer): AccessLevel =
    find(ctx, rid, uid).map(_._2.level).getOrElse(AccessLevel.None)

  /**
    * What `uid` may do with `rid` as a resource of `kind`: NONE when it is of another kind, so
    * that an endpoint of one kind never acts on a resource of another.
    */
  def levelOf(ctx: DSLContext, rid: Integer, uid: Integer, kind: ResourceKindEnum): AccessLevel =
    find(ctx, rid, uid).filter(_._1.getKind == kind).map(_._2.level).getOrElse(AccessLevel.None)

  /**
    * Whether `uid` reaches `rid` as theirs or as shared with them, and not only because it is
    * public: what tells a collaborator from a passer-by on a public resource.
    */
  def reaches(ctx: DSLContext, rid: Integer, uid: Integer): Boolean =
    ctx.fetchExists(standings(ctx, uid).where(R.RID.eq(rid).and(reachable(uid))))

  /**
    * The resource `rid` when `uid` has `level` on it, and otherwise why not: not found when
    * there is no such resource or `uid` may not even read it (the two are told apart to no
    * one), forbidden when `uid` may read it and no more than that.
    */
  def check(
      ctx: DSLContext,
      rid: Integer,
      uid: Integer,
      level: AccessLevel
  ): Either[Refusal, (ResourceRecord, Standing)] =
    find(ctx, rid, uid) match {
      case Some((resource, standing)) if standing.level >= level            => Right((resource, standing))
      case Some((resource, standing)) if standing.level >= AccessLevel.Read =>
        // The name is put in quotes by joining: the formatter breaks an escaped quote inside an
        // interpolated string.
        val named = "\"" + resource.getName + "\""
        Left(
          Refusal.Forbidden(
            s"You need ${wordFor(level)} access to ${kindWord(resource.getKind)} $named."
          )
        )
      case _ => Left(Refusal.NotFound(s"No resource $rid."))
    }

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
    check(ctx, rid, uid, level).fold(refusal => throw refusal.exception, identity)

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

  /** The columns of [[reached]]. */
  object Reached {
    private[resource] val alias = "reached"

    /** The resource. */
    val RID: Field[Integer] = DSL.field(DSL.name(alias, "rid"), classOf[Integer])

    /** The rank of the level the user has on it ([[AccessLevel.ofRank]]). */
    val LEVEL: Field[Integer] = DSL.field(DSL.name(alias, "level"), classOf[Integer])

    /**
      * The conversation or the project the level comes through, when it is higher than what the
      * resource gives.
      */
    val THROUGH: Field[Integer] = DSL.field(DSL.name(alias, "through"), classOf[Integer])

    /** Whether the user reaches it as theirs or as shared with them, and not only as public. */
    val SHARED: Field[java.lang.Boolean] =
      DSL.field(DSL.name(alias, "shared"), classOf[java.lang.Boolean])

    /** The standing in a row that holds [[LEVEL]] and [[THROUGH]]. */
    def standing(row: JooqRecord): Standing =
      Standing(AccessLevel.ofRank(row.get(LEVEL).intValue), Option(row.get(THROUGH)))
  }

  /**
    * What [[list]] holds for `uid`, as a table for a query to join to a kind's own: a list
    * that filters, orders or pages by the kind's columns joins it on [[Reached.RID]], and so
    * holds what the rule says and nothing else. Its columns are those of [[Reached]].
    *
    * @param where a condition on [[R]], such as the kind
    */
  def reached(
      ctx: DSLContext,
      uid: Integer,
      where: Condition = DSL.noCondition(),
      withPublic: Boolean = false
  ): Table[_ <: JooqRecord] = {
    val reach = if (withPublic) reachable(uid).or(R.IS_PUBLIC.isTrue) else reachable(uid)
    val sharedWith = DSL.name("shared_with")
    val standing = standings(ctx, uid).where(reach.and(where)).getQuery
    // Nobody is who a resource is shared with: for a viewer who is not signed in, the condition
    // is unknown and not false.
    standing.addSelect(
      DSL.coalesce(DSL.field(reachable(uid)), java.lang.Boolean.FALSE).as(sharedWith)
    )
    val rows = standing.asTable("standings")
    val direct = rows.field(directRank, classOf[Integer])
    val conversation = rows.field(conversationRank, classOf[Integer])
    val project = rows.field(projectRank, classOf[Integer])
    // As standingIn tells the standing of a row.
    DSL
      .select(
        rows.field(R.RID).as(Reached.RID),
        DSL.greatest(direct, conversation, project).as(Reached.LEVEL),
        DSL
          .when(conversation.gt(direct).and(conversation.ge(project)), rows.field(R.CREATED_IN))
          .when(project.gt(direct), rows.field(R.PROJECT))
          .as(Reached.THROUGH),
        rows.field(sharedWith, classOf[java.lang.Boolean]).as(Reached.SHARED)
      )
      .from(rows)
      .asTable(Reached.alias)
  }

  /**
    * The people who reach each of `rids` as theirs or as shared with them: its owner, its
    * access list, the owner and the access list of the conversation it was made in, and the
    * owner and the access list of the project it is in. That a resource is public adds nobody.
    */
  def people(ctx: DSLContext, rids: Seq[Integer]): Map[Integer, Seq[Integer]] =
    if (rids.isEmpty) Map.empty
    else {
      val madeIn = R
        .join(C)
        .on(C.RID.eq(R.CREATED_IN).and(C.KIND.eq(ResourceKindEnum.CONVERSATION)))
      val inProject = R
        .join(P)
        .on(P.RID.eq(R.PROJECT).and(P.KIND.eq(ResourceKindEnum.PROJECT)))
      ctx
        .select(R.RID, R.OWNER_UID)
        .from(R)
        .where(R.RID.in(rids: _*))
        .union(DSL.select(A.RID, A.UID).from(A).where(A.RID.in(rids: _*)))
        .union(DSL.select(R.RID, C.OWNER_UID).from(madeIn).where(R.RID.in(rids: _*)))
        .union(
          DSL
            .select(R.RID, CA.UID)
            .from(madeIn.join(CA).on(CA.RID.eq(C.RID)))
            .where(R.RID.in(rids: _*))
        )
        .union(DSL.select(R.RID, P.OWNER_UID).from(inProject).where(R.RID.in(rids: _*)))
        .union(
          DSL
            .select(R.RID, PA.UID)
            .from(inProject.join(PA).on(PA.RID.eq(P.RID)))
            .where(R.RID.in(rids: _*))
        )
        .fetch()
        .asScala
        .groupMap(_.value1())(_.value2())
        .view
        .mapValues(_.toSeq.sortBy(_.intValue))
        .toMap
    }

  /** The resources made in conversation `cid`, which whoever the conversation is shared with reaches. */
  def madeIn(ctx: DSLContext, cid: Integer): Seq[ResourceRecord] =
    ctx
      .selectFrom(RESOURCE)
      .where(RESOURCE.CREATED_IN.eq(cid))
      .orderBy(RESOURCE.CREATION_TIME.asc(), RESOURCE.RID.asc())
      .fetch()
      .asScala
      .toSeq

  /**
    * Who `rid` is shared with, by name. The owner is not among them, even where a row of the
    * list names them: they own it whatever the row says.
    */
  def entries(ctx: DSLContext, rid: Integer): Seq[Entry] =
    ctx
      .select(USER.UID, USER.NAME, USER.EMAIL, RESOURCE_ACCESS.PRIVILEGE)
      .from(RESOURCE_ACCESS)
      .join(USER)
      .on(USER.UID.eq(RESOURCE_ACCESS.UID))
      .join(RESOURCE)
      .on(RESOURCE.RID.eq(RESOURCE_ACCESS.RID))
      .where(RESOURCE_ACCESS.RID.eq(rid))
      .and(RESOURCE_ACCESS.UID.ne(RESOURCE.OWNER_UID))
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
    if (resource.getKind == ResourceKindEnum.RESULT)
      throw new BadRequestException(Resources.ResultNotShared)
    if (resource.getOwnerUid == grantee)
      throw new BadRequestException("The owner already has every access to it.")
    if (SystemAccount.owns(resource.getOwnerUid) || SystemAccount.owns(grantee))
      throw new BadRequestException(SystemAccount.NotShared)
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
