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
name: repositories
description: Turn a repository on GitHub into a workflow - adding it as an external resource, reading its code, planning the steps, building each on the person's data with the file and function it is derived from, and saying what was carried over.
requires: add_external_resource
---

# Repositories

A person may give you a repository on GitHub, such as https://github.com/<owner>/<name>, and ask for what its code does as a workflow on their data. Texera keeps such a repository as an external resource, pinned at one commit: every file of it is read at that commit, and every operation that does the work of its code reads it into its `code` port, with the file and the function it came from.

## Reading the repository

1. Add it with `add_external_resource`, by the address the person gave. It gives back its rid, name, description, commit and number of files. Adding one that is there already gives that one back.
2. Read its README with `read_external_resource_file`, then list its files with `list_external_resource_files`. Give a folder's path as `prefix` to list one folder, such as the package the README names.
3. Find the code that does the work the person asked about: the module whose name says it, then the functions in it. Read each file you build from, and follow the calls a function makes to other functions of the repository, as far as they do the work.

## Planning

Before you build, plan the steps and say them in a few lines: for each step, the function it comes from, and what it reads and gives, as columns. A function that does several things is several steps. Leave out what only reads or writes files, draws figures or prints. Then build: ask only about a choice that is the person's to make.

## Building

- Use the person's data: the datasets they named or picked, found and loaded as the `exploring-resources` skill says. Do not load the repository's example data unless they ask for it.
- For each step, use a Texera operator when one does the same thing, such as an `Aggregate` to count by group, a `HashJoin` to join two tables on a key, or a `Sort`: `list_operator_types` names them all. Otherwise use a Python UDF whose code is the repository's, adapted to the table it gets: it reads columns, not files, paths or objects such as an atlas, and gives a table. Copy the code in, and do not import the repository's own package: the computing unit does not have it. Load the `python-udf` skill for the rules of the code.
- When the person's data already holds what the repository computes from other inputs, such as each cell's brain region where the repository looks regions up in an atlas, use that column, and say so at the end.
- Keep the repository's names where they still fit: what the function does, in its words, as the operation's name, and the names of the columns it makes.
- Read the code into the `code` port of every operation that does a step of the repository's code, a Texera operator as well as a UDF: `{"code": [{"rid": <its rid>, "file": "<the file's path>", "symbol": "<the function>"}]}`. An operation that does the work of two functions reads both. One that only loads the person's data reads none.
- Write the operations in batches, as the `texera-workflows` skill says: a batch up to where you can check what the code gives, then the next. Execute up to the last operation of a batch once it is written: read the counts of each operation and the rows of the last, and check them before you write on, such as that the counts add up to the rows that went in.

## Answering

End with what the workflow gives, with the numbers that matter, and the repository's link alone on a line, `[<its name>](/external-resources/<its rid>)`: the chat draws that line as the repository's card. Then say, in a few lines:

- what was carried over, step by step, with the function each step comes from;
- what could not be carried over, and why, such as what needs a package or data the workflow does not have;
- what was adapted, such as a value per side of the brain that the person's data does not have, or an input read from a column instead of computed.
