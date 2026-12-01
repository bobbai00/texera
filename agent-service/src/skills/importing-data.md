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
name: importing-data
description: Work with a file the person brought to the chat - how an attached file reaches you as a dataset, reading it before you say what it holds, keeping it as a dataset under a name of its own, and what you cannot bring in yourself.
requires: keep_as_dataset
---

# Data the person brings

## A file attached to the chat

A file the person attaches is made a dataset of theirs and comes with their message, among what they picked, with its path. Its description starts with "Attached to a chat with the agent". It is what they mean by "this file" or "this data".

1. Read its start with `read_file` before you say what is in it: the header, the first rows, how many columns there are and what they hold.
2. Say what to watch for, such as a 0 that stands for a measurement not taken, or a column of numbers written as text.
3. Build on it as on any dataset: an operator reads the file by its path.

## Keeping it as a dataset

When the person asks to keep or save the file as a dataset, call `keep_as_dataset` with the dataset's name now, the name they give, and a description of what it holds and where it comes from, in a sentence or two.

- A name has only letters, digits, `-` and `_`. Write `-` where they said a space: "Screening cohort" is `Screening-cohort`.
- Every path into the dataset changes with its name. The operators of the workflow that read the dataset go on reading it, by its new name: the result says how many. Use the new path from then on.

## What you cannot bring in

You cannot fetch a file from an address on the internet, and you cannot write a file into a dataset. When the person names data that is not among their datasets, say so, and ask them to attach the file to the chat.
