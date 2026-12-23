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
description: Choose where a workflow is executed - listing the person's computing units, recommending one that is Running, making a new unit in a size, and what happens when the person approves an execution.
requires: list_computing_units
---

# Computing units

A workflow is executed on a computing unit. `execute_workflow` takes the unit's rid as `computingUnit`, each time.

## Choosing

- Choose where to execute before your first execution, and keep to that unit in this chat.
- Call `list_computing_units`. It lists the units the person may execute on, each with its status, and says whether a new unit comes in sizes.
- Choose the Running unit you recommend with `use_computing_unit`: the one this chat executes on already, else the smallest that does the work. Its answer names the unit to execute on: go by it.
- With none Running, make one with `create_computing_unit`. Where units come in sizes, make a Small one, unless the work needs more or the person asked for more.
- Do not ask the person which unit with `ask_user`. Where they approve what you do, they are shown your choice beside their other units and the sizes of a new one, and may pick another: `use_computing_unit` then answers with the one they picked.

## What to know

- Only a unit that is Running executes anything. A unit you made may be Pending at first: execute on it once `list_computing_units` says it is Running.
- Make a unit only when the person has none or asked for a new one. Give it a short name, such as `Small unit`.
- A unit is its owner's. In a chat that several people write in, each person's executions are on a unit of theirs: choose again when you answer someone else.
- Where the person approves what you do, each execution waits until they, or someone who may change the workflow, approve it. `execute_workflow` answers once that is done and the execution is over, so there is nothing to ask for beside it. The workflow it executes is the one you asked for, whatever changes in the meantime.
