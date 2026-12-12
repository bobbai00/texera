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

package org.apache.texera.catalog

import jakarta.ws.rs.NotFoundException
import org.apache.texera.dao.jooq.generated.Tables.{RESOURCE, USER}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.ResourceRecord
import org.apache.texera.resource.ResourceAccess.Standing
import org.apache.texera.resource.{AccessLevel, ComputingUnits, ResourceAccess}
import org.jooq.impl.DSL
import org.jooq.{Condition, DSLContext}

import java.util.Locale

import scala.jdk.CollectionConverters._

/** What the catalog reads across kinds: the resources a user reaches, and the names that go with them. */
object Catalog {

  /** A user as an answer names them. */
  case class Person(uid: Integer, name: String, email: String)

  /** The most a list answers in one page, whatever is asked for. */
  val MaxPage = 200
  val DefaultPage = 50

  /**
    * The resources `uid` reaches that match, newest first.
    *
    * @param words     what the name or the description must contain, whatever the case
    * @param shared    only what others own and `uid` reaches, when true
    * @param createdIn only what this conversation made
    * @param project   only what is in this project
    */
  def search(
      ctx: DSLContext,
      uid: Integer,
      words: Option[String] = None,
      kind: Option[ResourceKindEnum] = None,
      shared: Boolean = false,
      createdIn: Option[Integer] = None,
      project: Option[Integer] = None,
      limit: Int = DefaultPage,
      offset: Int = 0,
      withPublic: Boolean = false
  ): Seq[(ResourceRecord, Standing)] = {
    val r = ResourceAccess.R
    val matching: Seq[Condition] = Seq(
      kind.map(r.KIND.eq(_)),
      words.map(_.trim).filter(_.nonEmpty).map { text =>
        val pattern = "%" + text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        r.NAME.likeIgnoreCase(pattern, '\\').or(r.DESCRIPTION.likeIgnoreCase(pattern, '\\'))
      },
      Option.when(shared)(r.OWNER_UID.ne(uid)),
      createdIn.map(r.CREATED_IN.eq(_)),
      project.map(r.PROJECT.eq(_)),
      Option.when(!ComputingUnits.sharingEnabled)(
        r.KIND.ne(ResourceKindEnum.COMPUTING_UNIT).or(r.OWNER_UID.eq(uid))
      )
    ).flatten
    ResourceAccess.list(
      ctx,
      uid,
      where = matching.foldLeft(DSL.noCondition())(_.and(_)),
      withPublic = withPublic,
      limit = pageSize(limit),
      offset = math.max(offset, 0)
    )
  }

  def pageSize(asked: Int): Int = if (asked <= 0) DefaultPage else math.min(asked, MaxPage)

  /**
    * Whether the deployment keeps `uid` from `resource` beyond the one access rule: while computing
    * units are not shared ([[ComputingUnits.sharingEnabled]]), a unit is its owner's alone,
    * whatever its access list or the conversation it was made in says.
    */
  def withheld(resource: ResourceRecord, uid: Integer): Boolean =
    resource.getKind == ResourceKindEnum.COMPUTING_UNIT && !ComputingUnits.sharingEnabled &&
      resource.getOwnerUid != uid

  /** [[ResourceAccess.find]], without what the deployment withholds. */
  def find(ctx: DSLContext, rid: Integer, uid: Integer): Option[(ResourceRecord, Standing)] =
    ResourceAccess.find(ctx, rid, uid).filterNot { case (resource, _) => withheld(resource, uid) }

  /**
    * [[find]] of each of `rids`, in one query, by rid: a rid of no resource, or of one the
    * deployment withholds, is left out. What `uid` may do with each is in its standing, which may
    * be no access at all.
    */
  def findAll(
      ctx: DSLContext,
      rids: Iterable[Integer],
      uid: Integer
  ): Map[Integer, (ResourceRecord, Standing)] = {
    val wanted = rids.filter(_ != null).toSet
    if (wanted.isEmpty) Map.empty
    else
      ResourceAccess
        .standings(ctx, uid)
        .where(ResourceAccess.R.RID.in(wanted.asJava))
        .fetch()
        .asScala
        .map(row => (ResourceAccess.resourceIn(row), ResourceAccess.standingIn(row)))
        .filterNot { case (resource, _) => withheld(resource, uid) }
        .map(found => found._1.getRid -> found)
        .toMap
  }

  /** [[ResourceAccess.require]], with what the deployment withholds answered as not there. */
  def require(
      ctx: DSLContext,
      rid: Integer,
      uid: Integer,
      level: AccessLevel
  ): (ResourceRecord, Standing) = {
    val found = ResourceAccess.require(ctx, rid, uid, level)
    if (withheld(found._1, uid)) throw new NotFoundException(s"No resource $rid.")
    found
  }

  /** The people with these uids, by uid. A uid nobody has is left out. */
  def people(ctx: DSLContext, uids: Iterable[Integer]): Map[Integer, Person] = {
    val wanted = uids.filter(_ != null).toSet
    if (wanted.isEmpty) Map.empty
    else
      ctx
        .select(USER.UID, USER.NAME, USER.EMAIL)
        .from(USER)
        .where(USER.UID.in(wanted.asJava))
        .fetch()
        .asScala
        .map(row => row.value1() -> Person(row.value1(), row.value2(), row.value3()))
        .toMap
  }

  /**
    * The person with this email, when it is the email of an account that can be shared with.
    * Matched ignoring case, as every share endpoint matches it: if two accounts differ only in
    * case, the exact match wins.
    */
  def personByEmail(ctx: DSLContext, email: String): Option[Person] = {
    val typed = email.trim
    Option(
      ctx
        .select(USER.UID, USER.NAME, USER.EMAIL)
        .from(USER)
        .where(
          DSL.lower(USER.EMAIL).eq(typed.toLowerCase(Locale.ROOT)).and(USER.IS_PLACEHOLDER.isFalse)
        )
        .orderBy(DSL.when(USER.EMAIL.eq(typed), 0).otherwise(1))
        .limit(1)
        .fetchOne()
    ).map(row => Person(row.value1(), row.value2(), row.value3()))
  }

  /** The shared rows of these resources, by rid. */
  def resources(ctx: DSLContext, rids: Iterable[Integer]): Map[Integer, ResourceRecord] = {
    val wanted = rids.filter(_ != null).toSet
    if (wanted.isEmpty) Map.empty
    else
      ctx
        .selectFrom(RESOURCE)
        .where(RESOURCE.RID.in(wanted.asJava))
        .fetch()
        .asScala
        .map(r => r.getRid -> r)
        .toMap
  }
}
