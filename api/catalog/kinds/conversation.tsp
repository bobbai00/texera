// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

// conversation: a chat with the agent. It is a resource like any other, so it is named,
// shared and deleted through the generic routes too; its own routes add its messages, and
// what it made and read. Its literal paths declare every method the generic path of the
// same shape has (see ../../main.tsp).
import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("A conversation with the agent: a resource with what a chat adds to one.")
model Conversation extends Resource {
  @doc("The model that answers in the conversation, as the deployment names it.")
  modelType: string;

  @doc("The workflow the conversation is about, once it has one.")
  workflow?: ResourceRef;

  @doc("When its last message was appended. Absent while it holds none.")
  lastMessageTime?: utcDateTime;

  @doc("How many messages it holds.")
  messageCount: int32;
}

model ConversationPage is Page<Conversation>;

@doc("A conversation to start.")
model CreateConversation {
  @doc("What to call it. Left out, the service names it.")
  name?: string;

  @doc("The model that answers in the conversation, as the deployment names it.")
  modelType: string;

  @doc("The rid of the workflow the conversation is about, when it starts with one; or of the session it is started in, whose draft it works on. A conversation started in a session is made in it: whoever the session is shared with reaches it, and so does what its agent makes.")
  workflow?: Rid;
}

@doc("What of a conversation to change. A field that is left out stays as it is.")
model UpdateConversation {
  name?: string;
  description?: string;

  @doc("Whether every signed-in user may read the conversation.")
  isPublic?: boolean;

  @doc("The rid of the workflow the conversation is about. A conversation is put on a session only when it is started there.")
  workflow?: Rid;
}

@doc("Who a message is from, as the AI SDK names the roles.")
enum MessageRole {
  system,
  user,
  assistant,
  tool,
}

@doc("One message of a conversation.")
model Message {
  @doc("The message's place in its conversation, starting at 1.")
  seq: int32;

  role: MessageRole;

  @doc("The content, in the AI SDK's own shape for a message of its role (text, or a list of parts), stored as it is.")
  content: unknown;

  @doc("The user who sent the message, for one a person sent.")
  sender?: UserRef;

  @doc("When the message was appended.")
  creationTime: utcDateTime;

  @doc("What is kept beside the content, such as what the model's answer used.")
  meta?: Record<unknown>;
}

@doc("A message to append.")
model NewMessage {
  role: MessageRole;

  @doc("The content, in the AI SDK's own shape for a message of its role, stored as it is.")
  content: unknown;

  @doc("What to keep beside the content.")
  meta?: Record<unknown>;
}

@doc("Messages to append to a conversation, in their order.")
model AppendMessages {
  messages: NewMessage[];

  @doc("The seq of the last message the caller knows of, 0 for none. When given, the messages are appended only if it is still the conversation's last, and refused otherwise.")
  expectedLastSeq?: int32;
}

@doc("Messages of a conversation, in their order.")
model MessagePage {
  items: Message[];

  @doc("The seq of the conversation's last message, 0 while it holds none: a reader who has it has read them all.")
  lastSeq: int32;
}

@doc("A resource that a conversation read.")
model ReadResource {
  resource: Resource;

  @doc("The version it read, where it read one.")
  vno?: Vno;
}

@doc("What a conversation made and what it read.")
model ConversationResources {
  @doc("The resources made in the conversation.")
  created: Resource[];

  @doc("The resources the conversation read.")
  read: ReadResource[];
}

@doc("A resource that a conversation read, to record.")
model RecordRead {
  rid: Rid;

  @doc("The version it read, where it read one.")
  vno?: Vno;
}

@doc("The conversation that a path names.")
model ConversationPath {
  @doc("The rid of the conversation.")
  @path
  rid: Rid;
}

namespace Routes {
  @tag("Conversations")
  @route("/conversations")
  interface ConversationRoutes {
    @doc("Start a conversation, which the caller owns.")
    @operationId("createConversation")
    @post
    @extension("x-texera-permission", "self")
    create(
      @body body: CreateConversation,
      ...ConversationContext,
      ...ProjectContext,
    ): Conversation | Error;

    @doc("List the conversations the caller may read, the one with the newest activity first.")
    @operationId("listConversations")
    @get
    @extension("x-texera-permission", "list")
    list(
      @doc("Only the conversations about one workflow: the rid of that workflow.")
      @query
      workflow?: Rid,

      @doc("Only the conversations in one project: the rid of that project.")
      @query
      project?: Rid,

      ...Paging,
    ): Ok<ConversationPage> | Error;

    @doc("Read one conversation.")
    @operationId("getConversation")
    @get
    @route("/{rid}")
    @extension("x-texera-permission", "read")
    get(...ConversationPath): Conversation | Error;

    @doc("Change a conversation: its name, its description, whether it is public, the workflow it is about.")
    @operationId("updateConversation")
    @patch
    @route("/{rid}")
    @extension("x-texera-permission", "write")
    update(...ConversationPath, @body body: UpdateConversation):
      | Conversation
      | Error;

    @doc("Delete a conversation, with its messages.")
    @operationId("deleteConversation")
    @delete
    @route("/{rid}")
    @extension("x-texera-permission", "own")
    delete(...ConversationPath): void | Error;

    @doc("Read the messages of a conversation, in their order.")
    @operationId("listMessages")
    @get
    @route("/{rid}/messages")
    @extension("x-texera-permission", "read")
    listMessages(
      ...ConversationPath,

      @doc("Only the messages after this seq. Left out for all of them.")
      @query
      after?: int32,

      @doc("The most messages to answer with.")
      @query
      limit?: int32,
    ): Ok<MessagePage> | Error;

    @doc("Append messages to a conversation. The answer holds only the messages appended, as they were stored.")
    @operationId("appendMessages")
    @post
    @route("/{rid}/messages")
    @extension("x-texera-permission", "write")
    appendMessages(...ConversationPath, @body body: AppendMessages):
      | Ok<MessagePage>
      | Error;

    @doc("Read what a conversation made and what it read.")
    @operationId("getConversationResources")
    @get
    @route("/{rid}/resources")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "get_conversation_resources",
        description: "What a chat made and what it read.",
        readOnlyHint: true,
      }
    )
    resources(...ConversationPath): ConversationResources | Error;

    @doc("Record that a conversation read a resource.")
    @operationId("recordRead")
    @post
    @route("/{rid}/reads")
    @extension("x-texera-permission", "write")
    recordRead(...ConversationPath, @body body: RecordRead): void | Error;
  }
}
