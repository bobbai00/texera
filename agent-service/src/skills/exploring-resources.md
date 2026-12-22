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
name: exploring-resources
description: Find the person's datasets and models and read what is in them - listing and searching them, a resource's rid and its versions' vno, a file's first rows, what the person picked, and how to answer what data or which models there are.
requires: list_resources
---

# The person's datasets and models

The person keeps data in datasets and trained models in models. Each has versions, and each version holds files. You find what the person may read, their own and what is shared with them, and nothing else.

## Finding and reading

1. `list_resources` with `kind` `dataset` or `model` lists them, each with its rid, its description, its newest version's vno and its link. Add `query` with words from the question, such as `diabetes risk`, to narrow a long list. A search that finds nothing lists all there are.
2. `describe_resource` describes one: its versions, each with its vno, the files of its newest version with their sizes, and what its `README.md` and, for a model, its `contract.json` say. Give it a `vno` to see the files of another version.
3. `read_file` reads the start of a file, by the resource's rid, the version's vno and the file's name in the version. A file that is not text, such as a saved model, is only said to be so.

Never guess a rid, a vno or a file's name: take each from what these tools return.

## Reading a version in a workflow

A workflow names a version by the resource's rid and the version's vno, and never by a path. To read a dataset's CSV file, add a `CSVFileScan` that reads the file into its `setting:fileName` port: `{"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}`. Look at the file's first rows with `read_file` before you build on its columns: they settle the header, the delimiter, and how numbers and missing values are written.

## What the person picked

A message may come with datasets or models the person picked, listed under it with their rid and their newest version's vno. Those are the ones to work with, and what the person means by "this dataset" or "this model".

## Answering what there is

When the person asks what data or which models there are, look with `list_resources` and answer with the ones that fit what they asked. A search often finds more than fits: leave the rest out.

Give the resources that fit what the person asked as cards: each one's link alone on a line, with nothing else on that line, `[<its name>](<its link>)`. `list_resources` and `describe_resource` give each resource's link, and the chat draws such a line as a card with the resource's name and description, which the person opens. So do not repeat a description: say in at most twenty words why the resource fits, on the line before its card. Give one card, or a few. When the person asks for all they have and there are many, name them in a sentence or a list, where a link among other words stays a plain link, and give a card only to the ones worth opening first.

No headings, no section on the ones that do not fit, and no closing offer.

When they ask what could be done with what they have, read what matters first, a file's columns and a model's contract, and propose two or three analyses, each naming the resources it would use and the question it would settle. Point out a gap plainly, such as two datasets without a shared key. Then stop: the person picks what to do next.
