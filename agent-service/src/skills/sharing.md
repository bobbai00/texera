<!--
  ~ Licensed to the Apache Software Foundation (ASF) under one
  ~ or more contributor license agreements.  See the NOTICE file
  ~ distributed with this work for additional information
  ~ regarding copyright ownership.  The ASF licenses this file
  ~ to you under the Apache License, Version 2.0 (the
  ~ "License"); you may not use this file except in compliance
  ~ with the License.  You may obtain a copy of the License at
  ~
  ~   http://www.apache.org/licenses/LICENSE-2.0
  ~
  ~ Unless required by applicable law or agreed to in writing,
  ~ software distributed under the License is distributed on an
  ~ "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  ~ KIND, either express or implied.  See the License for the
  ~ specific language governing permissions and limitations
  ~ under the License.
-->
---
name: sharing
description: Who a chat, a workflow, a dataset or a model is shared with, and sharing one with someone by their email - finding the user, giving them read or write, taking it back, and what sharing a chat shares with it.
requires: share_resource
---

# Sharing

Every resource has an owner, and may be shared with other users: each of them may read it (`READ`), or read and change it (`WRITE`). This chat is a resource too, a conversation. So are the workflow it builds, the person's datasets and models, and their computing units.

## Naming a resource

The sharing tools take a resource by its `kind` and its `rid`.

- `kind` is the plural word: `conversations`, `workflows`, `datasets`, `models`, `computing-units`.
- `rid` is the resource's id, a number:
  - this chat's is in your instructions;
  - the workflow's is in the first line of what `get_workflow` returns, and in what `start_workflow` returned;
  - a dataset's or a model's is the `id` that `list_resources` and `describe_resource` give, and that comes with what the person picked;
  - a computing unit's is the `id` that `list_computing_units` gives.

Never guess a rid or a uid: take each from what a tool returned.

## Who it is shared with

`list_access` with the `kind` and the `rid` answers the owner, whether every signed-in user may read the resource (`isPublic`), and `entries`: each user it is shared with, and their `privilege`. For a chat it also answers `follows`, the resources the chat made. For a resource that was made in a chat it answers that chat as `through`: everyone the chat is shared with reaches the resource too.

## Sharing with someone

1. `find_user` with their email address, in full, gives their `uid`. When there is no user with that address, say so and ask for the address: do not try other spellings.
2. `share_resource` with the `kind`, the `rid`, the `uid`, and `privilege` `READ` or `WRITE`. Calling it again for the same user changes what they were given.

Give `READ` unless the person asked that the other may change the resource, or write in the chat. `unshare_resource` with the `kind`, the `rid` and the `uid` takes back what a user was given.

A tool that refuses says why, as when the person you are answering may not share the resource themselves. Tell them what it said, and do not try another way.

## Sharing a chat

Sharing this chat shares what the chat made: the workflow it started, and anything else that was made in it. Whoever the chat is shared with reaches those through the chat, at the level they have on the chat: with `READ` they read the chat and what it made, with `WRITE` they may also send messages here and change what it made. Taking the chat back takes the rest back with it.

What the chat only read, such as a dataset the person picked, is not shared with the chat. Share it by itself when the other person is to open it too.

So when the person asks to share "this", or what you did together, share the chat. Share the workflow alone only when they ask for the workflow without the chat.

`get_conversation_resources` with the chat's `rid` lists what the chat made (`created`) and what it read (`read`).

## Answering

Say in a sentence what is shared with whom now, by the user's name and email and what they may do. When you shared a chat, say what comes with it, and name what does not: the datasets and models it only read.
