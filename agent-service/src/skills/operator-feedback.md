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
name: operator-feedback
description: Change an operation when a message is about it - doing what the person asked and nothing else, changing an operation that feeds it only when it must, keeping the code it reads, executing it again, and saying in a sentence or two what changed.
---

# Feedback on an operation

A person may pick an operation on the canvas and write about it, such as "Also give the density of both sides together". Their message then says which operation of the chat's workflow it is about, by its name and its id. The request is about that operation: change it.

1. Read the workflow with `get_workflow`, and find the operation by its id: its settings, its code if it has some, what it reads into each port and the columns of what it makes.
2. Change it with `edit_workflow`, written by its id, to do what was asked, and nothing else: its other settings, columns, names and reads stay as they are. In code, change the lines the request is about and keep the rest. Declare a column the code adds in the operation's settings, as the `python-udf` skill says.
3. Keep the operation: never delete it or write another operation in its place, not even one of another type. When it needs a column that what it reads does not give, change what feeds it, as below.
4. Keep the code it reads: leave its `code` port out of the batch's `reads`, and it keeps what it reads there. Give `code` only when the change replaces the code the operation came from: the files of the code it does now, or an empty list when that is none.
5. Execute the workflow up to the operation with `execute_workflow`, its id as `result`. Read its result, and check that the change is there, such as a new column with plausible values. When the execution fails, fix the same operation.
6. Say in a sentence or two what changed, with a number from the result.

When what was asked needs an operation that feeds this one to change as well, such as a column this operation does not get from what it reads, change that one in the same batch, and only in what this one needs from it; then say which other operation changed and why. Never change an operation that comes after this one, or one that does not lead to it.
