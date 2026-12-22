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

package org.apache.texera.catalog.resource

import com.fasterxml.jackson.databind.ObjectMapper
import jakarta.ws.rs.core.SecurityContext
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.Catalog
import org.apache.texera.catalog.Catalog.Person
import org.apache.texera.catalog.api.Kinds
import org.apache.texera.catalog.model.{
  KindPlural,
  Message,
  MessageRole,
  Resource,
  ResourceKind,
  ResourceRef,
  UserRef,
  AccessLevel => AccessLevelModel
}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.{MessageRecord, ResourceRecord}
import org.apache.texera.resource.AccessLevel
import org.apache.texera.resource.ResourceAccess.Standing
import org.jooq.DSLContext

import java.sql.Timestamp
import java.time.{OffsetDateTime, ZoneOffset}

/** The kinds as the contract names them (`computing-unit`) and as the tables do (COMPUTING_UNIT). */
object KindNames {

  def model(kind: ResourceKindEnum): ResourceKind =
    ResourceKind.fromValue(kind.getLiteral.toLowerCase.replace('_', '-'))

  def stored(kind: ResourceKind): ResourceKindEnum =
    ResourceKindEnum.valueOf(kind.toString.toUpperCase.replace('-', '_'))

  /** The kind a path's `{kind}` names. */
  def ofPlural(plural: KindPlural): ResourceKindEnum = stored(Kinds.of(plural).kind())

  def versioned(kind: ResourceKindEnum): Boolean = Kinds.of(model(kind)).versioned()
}

/** Turns what the tables hold into what the contract answers. */
object Views {

  // What a message holds is read into plain Java values, which keep the order of an object's keys,
  // and is answered in that order.
  private val json = new ObjectMapper()

  /** The caller, whom the token filter has put in the request's security context. */
  def caller(security: SecurityContext): SessionUser =
    security.getUserPrincipal.asInstanceOf[SessionUser]

  def time(stored: Timestamp): OffsetDateTime = stored.toInstant.atOffset(ZoneOffset.UTC)

  def level(level: AccessLevel): AccessLevelModel = AccessLevelModel.fromValue(level.name)

  def userRef(person: Person): UserRef =
    new UserRef().uid(person.uid).name(person.name).email(person.email)

  /** Whoever no longer has an account, named so that an answer still holds an owner. */
  def gone(uid: Integer): UserRef = new UserRef().uid(uid).name("Former user")

  /** Messages of a conversation as they are stored, each with who sent it. */
  def messages(ctx: DSLContext, rows: Seq[MessageRecord]): Seq[Message] = {
    val senders = Catalog.people(ctx, rows.map(_.getSenderUid))
    rows.map(row =>
      new Message()
        .seq(row.getSeq)
        .role(MessageRole.fromValue(row.getRole))
        .content(json.readValue(row.getContent.data(), classOf[Object]))
        .sender(Option(row.getSenderUid).flatMap(senders.get).map(userRef).orNull)
        .creationTime(time(row.getCreationTime))
        // What the app shows with a message is left out when there is none.
        .meta(
          Option(row.getMeta)
            .map(meta => json.readValue(meta.data(), classOf[java.util.Map[String, Object]]))
            .orNull
        )
    )
  }

  def resourceRef(resource: ResourceRecord): ResourceRef =
    new ResourceRef()
      .rid(resource.getRid)
      .kind(KindNames.model(resource.getKind))
      .name(resource.getName)

  /**
    * Fills the shared fields of `into`, which is a Resource or one of its kinds, from a row of
    * the resource table and the caller's standing on it.
    *
    * @param related the conversations the resources were made in and the projects they are in
    */
  def fill[T <: Resource](
      into: T,
      resource: ResourceRecord,
      standing: Standing,
      people: Map[Integer, Person],
      related: Map[Integer, ResourceRecord]
  ): T = {
    into
      .rid(resource.getRid)
      .kind(KindNames.model(resource.getKind))
      .name(resource.getName)
      .description(resource.getDescription)
      .creationTime(time(resource.getCreationTime))
      .createdBy(Option(resource.getCreatedBy).flatMap(people.get).map(userRef).orNull)
      .owner(people.get(resource.getOwnerUid).map(userRef).getOrElse(gone(resource.getOwnerUid)))
      .isPublic(resource.getIsPublic)
      .createdIn(Option(resource.getCreatedIn).flatMap(related.get).map(resourceRef).orNull)
      .project(Option(resource.getProject).flatMap(related.get).map(resourceRef).orNull)
      .accessLevel(level(standing.level))
      .sharedThrough(standing.through.flatMap(related.get).map(resourceRef).orNull)
    into
  }

  /**
    * The names that go with these resources: their people, and the conversations they were made
    * in and the projects they are in.
    */
  def names(
      ctx: DSLContext,
      resources: Seq[ResourceRecord]
  ): (Map[Integer, Person], Map[Integer, ResourceRecord]) =
    (
      Catalog.people(ctx, resources.flatMap(r => Seq(r.getOwnerUid, r.getCreatedBy))),
      Catalog.resources(ctx, resources.flatMap(r => Seq(r.getCreatedIn, r.getProject)))
    )

  /** The resources as the contract answers them, with their names read once for all of them. */
  def resources(ctx: DSLContext, rows: Seq[(ResourceRecord, Standing)]): Seq[Resource] = {
    val (people, related) = names(ctx, rows.map(_._1))
    rows.map {
      case (resource, standing) => fill(new Resource(), resource, standing, people, related)
    }
  }

  def resource(ctx: DSLContext, row: (ResourceRecord, Standing)): Resource =
    resources(ctx, Seq(row)).head

  /** The cursor of the page after the one that starts at `offset`, when that page was full. */
  def nextCursor(offset: Int, limit: Int, returned: Int): String =
    if (returned >= limit) (offset + returned).toString else null

  /** Where the page a cursor names starts. A cursor that is not one starts at the beginning. */
  def offsetOf(cursor: String): Int =
    Option(cursor).flatMap(_.toIntOption).filter(_ >= 0).getOrElse(0)
}
