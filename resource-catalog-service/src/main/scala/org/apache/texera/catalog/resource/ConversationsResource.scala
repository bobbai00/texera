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

import com.fasterxml.jackson.databind.{JsonNode, ObjectMapper}
import com.fasterxml.jackson.module.scala.DefaultScalaModule
import jakarta.annotation.security.RolesAllowed
import jakarta.ws.rs._
import jakarta.ws.rs.core.{Context, SecurityContext}
import org.apache.texera.auth.SessionUser
import org.apache.texera.catalog.api.ConversationsApi
import org.apache.texera.catalog.model.{
  AppendMessages,
  Conversation,
  ConversationPage,
  ConversationResources,
  CreateConversation,
  Message,
  MessagePage,
  MessageRole,
  ReadResource,
  RecordRead,
  UpdateConversation
}
import org.apache.texera.catalog.{Catalog, Conversations}
import org.apache.texera.dao.SqlServer
import org.apache.texera.dao.jooq.generated.enums.ResourceKindEnum
import org.apache.texera.dao.jooq.generated.tables.records.MessageRecord
import org.apache.texera.resource.{AccessLevel, ResourceAccess, Resources}
import org.jooq.{DSLContext, JSONB}

import scala.jdk.CollectionConverters._

/**
  * The conversations: a chat with the agent, its messages, and what it made and read. Reading
  * a chat lets a person open it; writing lets them send messages in it.
  */
@Path("/")
@RolesAllowed(Array("REGULAR", "ADMIN"))
class ConversationsResource(@Context request: SecurityContext) extends ConversationsApi {

  // Kept apart from the constructor's parameter, which alone carries @Context: a field that
  // carried it would be injected a second time.
  private val security: SecurityContext = request

  // What a message holds arrives as whatever the service's own mapper reads it into, Scala
  // collections among them, so the mapper that stores it knows those too.
  private val json = new ObjectMapper().registerModule(DefaultScalaModule)

  // What is stored is answered as plain Java values, which any mapper writes as they were.
  private val stored = new ObjectMapper()

  private def user: SessionUser = Views.caller(security)

  private def ctx: DSLContext = SqlServer.getInstance().createDSLContext()

  /** Starts a conversation, which is the caller's. */
  override def createConversation(
      asked: CreateConversation,
      conversation: Integer
  ): Conversation = {
    if (asked == null) throw new BadRequestException("Say which model the conversation talks to.")
    val db = ctx
    val cid =
      Conversations.create(
        db,
        user.getUid,
        Option(asked.getName),
        asked.getModelType,
        Option(asked.getWorkflow)
      )
    view(db, Seq(Conversations.require(db, cid, user.getUid, AccessLevel.Read))).head
  }

  /** The conversations the caller reaches, the one written in last first. */
  override def listConversations(
      workflow: Integer,
      limit: Integer,
      cursor: String
  ): ConversationPage = {
    val db = ctx
    val size = Catalog.pageSize(Option(limit).map(_.intValue).getOrElse(0))
    val offset = Views.offsetOf(cursor)
    val found = Conversations.list(db, user.getUid, Option(workflow), size, offset)
    new ConversationPage()
      .items(view(db, found).asJava)
      .nextCursor(Views.nextCursor(offset, size, found.size))
  }

  override def getConversation(rid: Integer): Conversation = {
    val db = ctx
    view(db, Seq(Conversations.require(db, rid, user.getUid, AccessLevel.Read))).head
  }

  /** Changes what is given: the shared fields, and the workflow the conversation works on. */
  override def updateConversation(rid: Integer, changes: UpdateConversation): Conversation = {
    if (changes == null) throw new BadRequestException("Say what to change.")
    val db = ctx
    Conversations.require(db, rid, user.getUid, AccessLevel.Write)
    ResourcesResource.update(
      db,
      ResourceKindEnum.CONVERSATION,
      rid,
      user,
      Option(changes.getName),
      Option(changes.getDescription),
      Option(changes.getIsPublic)
    )
    Option(changes.getWorkflow).foreach(Conversations.setWorkflow(db, rid, _, user.getUid))
    view(db, Seq(Conversations.require(db, rid, user.getUid, AccessLevel.Read))).head
  }

  /** Deletes a conversation with its messages, which is its owner's to do. What it made stays. */
  override def deleteConversation(rid: Integer): Unit = {
    val db = ctx
    Conversations.require(db, rid, user.getUid, AccessLevel.Own)
    Resources.delete(db, rid)
  }

  /** The messages after `after`, in the order they were appended. */
  override def listMessages(rid: Integer, after: Integer, limit: Integer): MessagePage = {
    val db = ctx
    val found = Conversations.require(db, rid, user.getUid, AccessLevel.Read)
    val asked =
      Option(limit).map(_.intValue).filter(_ > 0).getOrElse(ConversationsResource.MessagesAtOnce)
    val rows = Conversations.messages(
      db,
      rid,
      Option(after).map(_.intValue).getOrElse(0),
      math.min(asked, ConversationsResource.MessagesAtOnce)
    )
    new MessagePage().items(messages(db, rows).asJava).lastSeq(found.conversation.getMessageCount)
  }

  /** Appends messages, all of them or none. @return the appended messages, as stored */
  override def appendMessages(rid: Integer, asked: AppendMessages): MessagePage = {
    if (asked == null || asked.getMessages == null)
      throw new BadRequestException("Give the messages to append.")
    val db = ctx
    Conversations.require(db, rid, user.getUid, AccessLevel.Write)
    val stored = Conversations.append(
      db,
      rid,
      user.getUid,
      asked.getMessages.asScala.toSeq.map { message =>
        if (message == null || message.getRole == null)
          throw new BadRequestException("A message needs its role.")
        Conversations.NewMessage(
          message.getRole.toString,
          json.valueToTree[JsonNode](message.getContent),
          Option(message.getMeta).filterNot(_.isEmpty).map(meta => json.valueToTree[JsonNode](meta))
        )
      },
      Option(asked.getExpectedLastSeq).map(_.intValue)
    )
    val last = stored.lastOption
      .map(_.getSeq)
      .getOrElse(
        Conversations.require(db, rid, user.getUid, AccessLevel.Read).conversation.getMessageCount
      )
    new MessagePage().items(messages(db, stored).asJava).lastSeq(last)
  }

  /** What the conversation made, and what it read, as far as the caller may see each. */
  override def getConversationResources(rid: Integer): ConversationResources = {
    val db = ctx
    Conversations.require(db, rid, user.getUid, AccessLevel.Read)
    val created = Catalog.search(db, user.getUid, createdIn = Some(rid), limit = Catalog.MaxPage)
    val reads = Conversations.reads(db, rid)
    // What the conversation read is not shared by sharing the conversation, so a reader of the
    // conversation sees of it only what they can read themselves.
    val readable = reads
      .map(_.getRid)
      .distinct
      .flatMap(read => ResourceAccess.find(db, read, user.getUid))
      .filter(_._2.level >= AccessLevel.Read)
    val views = Views.resources(db, readable).map(view => view.getRid -> view).toMap
    new ConversationResources()
      .created(Views.resources(db, created).asJava)
      .read(
        reads
          .flatMap(read =>
            views
              .get(read.getRid)
              .map(view =>
                new ReadResource()
                  .resource(view)
                  .vno(Option(read.getVno).filter(_.intValue > 0).orNull)
              )
          )
          .asJava
      )
  }

  /** Records that the conversation read a resource the caller can read. */
  override def recordRead(rid: Integer, read: RecordRead): Unit = {
    if (read == null || read.getRid == null)
      throw new BadRequestException("Name the resource that was read.")
    val db = ctx
    Conversations.require(db, rid, user.getUid, AccessLevel.Write)
    ResourceAccess.require(db, read.getRid, user.getUid, AccessLevel.Read)
    Conversations.recordRead(db, rid, read.getRid, Option(read.getVno).map(_.intValue))
  }

  private def view(db: DSLContext, found: Seq[Conversations.Found]): Seq[Conversation] = {
    val (people, conversations) = Views.names(db, found.map(_.resource))
    val workflows = Catalog.resources(db, found.map(_.conversation.getWid))
    found.map { each =>
      val conversation =
        Views.fill(new Conversation(), each.resource, each.standing, people, conversations)
      conversation
        .modelType(each.conversation.getModelType)
        .workflow(
          Option(each.conversation.getWid).flatMap(workflows.get).map(Views.resourceRef).orNull
        )
        .lastMessageTime(Option(each.conversation.getLastMessageTime).map(Views.time).orNull)
        .messageCount(each.conversation.getMessageCount)
    }
  }

  private def messages(db: DSLContext, rows: Seq[MessageRecord]): Seq[Message] = {
    val senders = Catalog.people(db, rows.map(_.getSenderUid))
    rows.map(row =>
      new Message()
        .seq(row.getSeq)
        .role(MessageRole.fromValue(row.getRole))
        .content(plain(row.getContent))
        .sender(Option(row.getSenderUid).flatMap(senders.get).map(Views.userRef).orNull)
        .creationTime(Views.time(row.getCreationTime))
        // What the app shows with a message is left out when there is none.
        .meta(
          Option(row.getMeta)
            .map(meta => stored.readValue(meta.data(), classOf[java.util.Map[String, Object]]))
            .orNull
        )
    )
  }

  /** What was stored, as the plain values it is answered as. */
  private def plain(content: JSONB): Object = stored.readValue(content.data(), classOf[Object])
}

object ConversationsResource {

  /** The most messages one read answers. A longer conversation is read in steps, by `after`. */
  val MessagesAtOnce = 1000
}
