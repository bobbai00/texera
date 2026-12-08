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
name: computing-units
description: Choose where a workflow is executed - listing the person's computing units, choosing the one that is Running, when to ask the person and what to offer, and making a new unit in a size.
requires: list_computing_units
---

# Computing units

A workflow is executed on a computing unit. A tool that executes says so when none is chosen for this chat's executions: then choose one before you execute again.

## Choosing

- Call `list_computing_units`. It lists the units the person may execute on, each with its status, marks the one chosen now, and says whether a new unit comes in sizes.
- With exactly one Running unit, choose it with `use_computing_unit` and go on.
- With several, or when a new one could be made in a size, ask the person where to execute with `ask_user`: offer each Running unit by its name and, where units come in sizes, a new Small, Medium or Large one. Then do as they pick: `use_computing_unit` for an existing unit, `create_computing_unit` for a new one.
- With none, make one with `create_computing_unit` where it comes in no sizes. Where it does, ask which size.

## What to know

- Only a unit that is Running executes anything. A unit you made may be Pending at first: choose it with `use_computing_unit` once `list_computing_units` says it is Running.
- Make a unit only when the person has none or asked for a new one. Give it a short name, such as `Small unit`.
- A unit is its owner's. In a chat that several people write in, each person's executions are on a unit of theirs: a tool may say none is chosen for the person you are answering though you chose one for someone else. Choose again, for them.
- After you chose a unit, do again what could not be executed: `execute_workflow`, up to the operators you were at.
