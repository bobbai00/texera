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

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import jakarta.ws.rs.{BadRequestException, ClientErrorException, NotFoundException}
import jakarta.ws.rs.core.Response
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.Tables.{CONVERSATION, CONVERSATION_READS, MESSAGE}
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.{
  ConversationReadsRecord,
  ConversationRecord,
  MessageRecord,
  ResourceRecord
}
import org.apache.texera.resource.ResourceAccess.Standing
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.jooq.impl.{DSL, SQLDataType}
import org.jooq.{DSLContext, JSON, JSONB}

import scala.jdk.CollectionConverters._

/**
  * The conversations: a chat with the agent is a resource of the kind CONVERSATION, with its
  * messages in the order they were appended. The stored messages are the ones the model reads,
  * so a chat continues from them wherever the agent service runs.
  *
  * Access is the caller's to check ([[Catalog.require]]): nothing here asks who is
  * calling, except where a method takes the caller to make them the owner or the sender.
  */
object Conversations {

  /** What a new chat is called until its first message names it. */
  val Untitled = "New chat"

  /** How much of a first message becomes the chat's name. */
  private val NameLength = 60

  private val Roles = Set("system", "user", "assistant", "tool")

  private val json = new ObjectMapper()

  /** A conversation with the shared part of it and what the caller may do with it. */
  case class Found(resource: ResourceRecord, standing: Standing, conversation: ConversationRecord)

  /** A message to append: its role, and its content and what the app shows with it, as JSON. */
  case class NewMessage(role: String, content: JsonNode, meta: Option[JsonNode])

  /**
    * Starts a conversation that is `creator`'s.
    *
    * @param workflow the workflow it is opened in, which `creator` must be able to read; or the
    *                 session it is opened in, whose draft is the workflow it works on. A chat of
    *                 a session is made in the session, so `creator` must be able to write in it,
    *                 and whoever the session is shared with reaches the chat
    * @param project  the project it is in, which `creator` must be able to write in; what it
    *                 makes goes into that project too. Without one, a chat of a session is in
    *                 the session's project
    * @return its rid
    */
  def create(
      ctx: DSLContext,
      creator: Integer,
      name: Option[String],
      modelType: String,
      workflow: Option[Integer],
      project: Option[Integer] = None
  ): Integer = {
    if (Option(modelType).forall(_.trim.isEmpty))
      throw new BadRequestException("A conversation needs the model it talks to.")
    SqlServer.withTransaction(ctx) { tx =>
      val about = workflow.map(requireWorkflow(tx, _, creator, orSession = true))
      val cid = Resources.create(
        tx,
        ResourceKindEnum.CONVERSATION,
        name.map(_.trim).filter(_.nonEmpty).getOrElse(Untitled),
        creator,
        createdIn = about.filter(_.getKind == ResourceKindEnum.SESSION).map(_.getRid),
        project = project
      )
      tx.insertInto(CONVERSATION)
        .set(CONVERSATION.CID, cid)
        .set(CONVERSATION.MODEL_TYPE, modelType.trim)
        .set(CONVERSATION.WID, workflow.orNull)
        .execute()
      cid
    }
  }

  /** The conversation `cid` and what `uid` may do with it; None when there is none. */
  def find(ctx: DSLContext, cid: Integer, uid: Integer): Option[Found] =
    for {
      (resource, standing) <- Catalog.find(ctx, cid, uid)
      if resource.getKind == ResourceKindEnum.CONVERSATION
      conversation <- Option(
        ctx.selectFrom(CONVERSATION).where(CONVERSATION.CID.eq(cid)).fetchOne()
      )
    } yield Found(resource, standing, conversation)

  /**
    * The conversation `cid`, when `uid` has `level` on it.
    *
    * @throws jakarta.ws.rs.NotFoundException  when there is none, or `uid` may not read it
    * @throws jakarta.ws.rs.ForbiddenException when `uid` may read it and no more than that
    */
  def require(ctx: DSLContext, cid: Integer, uid: Integer, level: AccessLevel): Found = {
    val (resource, standing) = Catalog.require(ctx, cid, uid, level)
    if (resource.getKind != ResourceKindEnum.CONVERSATION)
      throw new NotFoundException(s"No conversation $cid.")
    Found(
      resource,
      standing,
      ctx.selectFrom(CONVERSATION).where(CONVERSATION.CID.eq(cid)).fetchOne()
    )
  }

  /**
    * The conversations `uid` reaches, their own and those shared with them, the one written in
    * last first.
    *
    * @param workflow only those that work on this workflow
    * @param project  only those in this project
    */
  def list(
      ctx: DSLContext,
      uid: Integer,
      workflow: Option[Integer],
      limit: Int,
      offset: Int,
      project: Option[Integer] = None
  ): Seq[Found] = {
    val lastWritten = DSL.coalesce(
      CONVERSATION.LAST_MESSAGE_TIME,
      Seq[org.jooq.Field[_]](ResourceAccess.R.CREATION_TIME): _*
    )
    val reached = ResourceAccess
      .standings(ctx, uid)
      .join(CONVERSATION)
      .on(CONVERSATION.CID.eq(ResourceAccess.R.RID))
      .where(
        ResourceAccess
          .reachable(uid)
          .and(workflow.map(wid => CONVERSATION.WID.eq(wid)).getOrElse(DSL.noCondition()))
          .and(project.map(pid => ResourceAccess.R.PROJECT.eq(pid)).getOrElse(DSL.noCondition()))
      )
      .orderBy(lastWritten.desc(), ResourceAccess.R.RID.desc())
      .limit(limit)
      .offset(offset)
      .fetch()
      .asScala
      .map(row => (ResourceAccess.resourceIn(row), ResourceAccess.standingIn(row)))
      .toSeq
    // The query answers the shared rows; each conversation's own row is read by its id.
    val own = ctx
      .selectFrom(CONVERSATION)
      .where(CONVERSATION.CID.in(reached.map(_._1.getRid).asJava))
      .fetch()
      .asScala
      .map(conversation => conversation.getCid -> conversation)
      .toMap
    reached.flatMap {
      case (resource, standing) => own.get(resource.getRid).map(Found(resource, standing, _))
    }
  }

  /**
    * Has conversation `cid` work on `workflow`, which `uid` must be able to read. A chat is put
    * on a session only when it is started there, since it is made in the session then.
    */
  def setWorkflow(ctx: DSLContext, cid: Integer, workflow: Integer, uid: Integer): Unit = {
    requireWorkflow(ctx, workflow, uid, orSession = false)
    ctx
      .update(CONVERSATION)
      .set(CONVERSATION.WID, workflow)
      .where(CONVERSATION.CID.eq(cid))
      .execute()
  }

  /**
    * Appends `messages` to conversation `cid`, in order, as one step: either all of them are
    * stored or none. A person's message is stored with `sender` as who sent it. The first
    * message a person sends names a chat nobody has named.
    *
    * @param expectedLastSeq the seq the caller believes is the last one; when it is not, nothing
    *                        is stored and the append is refused with 409, so that two writers do
    *                        not interleave
    * @return the messages as stored
    */
  def append(
      ctx: DSLContext,
      cid: Integer,
      sender: Integer,
      messages: Seq[NewMessage],
      expectedLastSeq: Option[Int]
  ): Seq[MessageRecord] = {
    messages.foreach { message =>
      if (!Roles.contains(message.role))
        throw new BadRequestException(
          s"""A message's role is one of ${Roles.toSeq.sorted.mkString(", ")}."""
        )
      if (message.content == null || message.content.isNull || message.content.isMissingNode)
        throw new BadRequestException("A message needs its content.")
      // What goes with a message is stored as JSONB, which holds no NUL character.
      if (message.meta.exists(meta => json.writeValueAsString(meta).contains("\\u0000")))
        throw new BadRequestException("What goes with a message cannot hold a NUL character.")
    }
    if (messages.isEmpty) return Seq.empty
    SqlServer.withTransaction(ctx) { tx =>
      // The row is locked for the length of the append, so two appends number their messages
      // one after the other.
      val conversation = Option(
        tx.selectFrom(CONVERSATION).where(CONVERSATION.CID.eq(cid)).forUpdate().fetchOne()
      ).getOrElse(throw new NotFoundException(s"No conversation $cid."))
      val lastSeq = conversation.getMessageCount.intValue
      expectedLastSeq.filter(_ != lastSeq).foreach { expected =>
        throw new ClientErrorException(
          s"Conversation $cid has $lastSeq messages, not $expected: read the new ones first.",
          Response.Status.CONFLICT
        )
      }
      // The database's clock, as for every other time a row holds, so that times compare: the
      // time this transaction started, which every message of one append shares. It is written
      // by the statements themselves, never read into this service and sent back.
      val now = DSL.field("localtimestamp", SQLDataType.TIMESTAMP)
      val stored = messages.zipWithIndex.map {
        case (message, index) =>
          tx.insertInto(MESSAGE)
            .set(MESSAGE.CID, cid)
            .set(MESSAGE.SEQ, Integer.valueOf(lastSeq + index + 1))
            .set(MESSAGE.ROLE, message.role)
            .set(MESSAGE.CONTENT, JSON.json(json.writeValueAsString(message.content)))
            .set(MESSAGE.SENDER_UID, if (message.role == "user") sender else null)
            .set(
              MESSAGE.META,
              message.meta.map(meta => JSONB.jsonb(json.writeValueAsString(meta))).orNull
            )
            .set(MESSAGE.CREATION_TIME, now)
            .returning()
            .fetchOne()
      }
      tx.update(CONVERSATION)
        .set(CONVERSATION.MESSAGE_COUNT, Integer.valueOf(lastSeq + messages.size))
        .set(CONVERSATION.LAST_MESSAGE_TIME, now)
        .where(CONVERSATION.CID.eq(cid))
        .execute()
      if (lastSeq == 0)
        messages.find(_.role == "user").flatMap(message => nameFrom(message.content)).foreach {
          name =>
            if (Resources.find(tx, cid).exists(_.getName == Untitled))
              Resources.update(tx, cid, name = Some(name))
        }
      stored
    }
  }

  /** The messages of conversation `cid` after seq `after`, in order, at most `limit`. */
  def messages(ctx: DSLContext, cid: Integer, after: Int, limit: Int): Seq[MessageRecord] =
    ctx
      .selectFrom(MESSAGE)
      .where(MESSAGE.CID.eq(cid).and(MESSAGE.SEQ.gt(Integer.valueOf(after))))
      .orderBy(MESSAGE.SEQ.asc())
      .limit(limit)
      .fetch()
      .asScala
      .toSeq

  /**
    * Records that conversation `cid` read resource `rid`, at version `vno` where its kind has
    * versions. Reading it again records nothing new.
    */
  def recordRead(ctx: DSLContext, cid: Integer, rid: Integer, vno: Option[Int]): Unit =
    ctx
      .insertInto(CONVERSATION_READS)
      .set(CONVERSATION_READS.CID, cid)
      .set(CONVERSATION_READS.RID, rid)
      .set(CONVERSATION_READS.VNO, Integer.valueOf(vno.getOrElse(0)))
      .onConflictDoNothing()
      .execute()

  /** What conversation `cid` read, in the order it first read each. */
  def reads(ctx: DSLContext, cid: Integer): Seq[ConversationReadsRecord] =
    ctx
      .selectFrom(CONVERSATION_READS)
      .where(CONVERSATION_READS.CID.eq(cid))
      .orderBy(CONVERSATION_READS.FIRST_READ_TIME.asc(), CONVERSATION_READS.RID.asc())
      .fetch()
      .asScala
      .toSeq

  /**
    * The workflow `wid` a chat works on, which `uid` must be able to read; with `orSession`, a
    * session's too, whose draft is the workflow the chat works on.
    */
  private def requireWorkflow(
      ctx: DSLContext,
      wid: Integer,
      uid: Integer,
      orSession: Boolean
  ): ResourceRecord = {
    val (resource, _) = Catalog.require(ctx, wid, uid, AccessLevel.Read)
    val kinds =
      if (orSession) Set(ResourceKindEnum.WORKFLOW, ResourceKindEnum.SESSION)
      else Set(ResourceKindEnum.WORKFLOW)
    if (!kinds.contains(resource.getKind))
      throw new BadRequestException(
        s"Resource $wid is not a workflow${if (orSession) " or a session" else ""}."
      )
    resource
  }

  /**
    * A chat's name from its first message: the start of its text, cut at a word. The content is
    * a text, or a list of parts of which the text ones count.
    */
  private[catalog] def nameFrom(content: JsonNode): Option[String] = {
    val text =
      if (content.isTextual) content.asText()
      else if (content.isArray)
        content
          .elements()
          .asScala
          .filter(part => part.path("type").asText() == "text")
          .map(_.path("text").asText(""))
          .mkString(" ")
      else ""
    // A name is one line of plain text: no control character of the message is in it.
    val words = text.replaceAll("\\p{Cntrl}", " ").trim.replaceAll("\\s+", " ")
    if (words.isEmpty) None
    else if (words.length <= NameLength) Some(words)
    else {
      val cut = words.take(NameLength)
      val atWord = cut.lastIndexOf(' ')
      Some((if (atWord > NameLength / 2) cut.take(atWord) else cut) + "…")
    }
  }
}
