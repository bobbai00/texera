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
description: Change an operator when a message is about it - doing what the person asked and nothing else, changing an operator that feeds it only when it must, keeping what it was derived from, executing it again, and saying in a sentence or two what changed.
---

# Feedback on an operator

A person may pick an operator on the canvas and write about it, such as "Also give the density of both sides together". Their message then says which operator of the chat's workflow it is about, by its name and its id. The request is about that operator: change it.

1. Read the workflow with `get_workflow`, and find the operator by its id: its properties, its code if it has some, its input and output schemas, and what it was derived from.
2. Change it with `edit_workflow`, written by its id, to do what was asked, and nothing else: its other properties, columns, names and links stay as they are. In code, change the lines the request is about and keep the rest. Declare a column the code adds in the operator's properties, as the `python-udf` skill says.
3. Keep the operator: never delete it or write another operator in its place, not even one of another type. When it needs a column that its input does not give, change what feeds it, as below.
4. Keep what it was derived from: leave `derivedFrom` out of the call, and the operator keeps it. Give `derivedFrom` only when the change replaces the code the operator came from: the places of the code it does now, or an empty list when that is none.
5. The batch executes the operator again, with the ones that read from it. Read its result, and check that the change is there, such as a new column with plausible values. When the execution fails, fix the same operator.
6. Say in a sentence or two what changed, with a number from the result.

When what was asked needs an operator that feeds this one to change as well, such as a column this operator does not get from its input, change that one in the same batch, and only in what this one needs from it; then say which other operator changed and why. Never change an operator that comes after this one, or one that does not lead to it.
