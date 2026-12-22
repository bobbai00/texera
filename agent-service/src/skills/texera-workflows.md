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
name: texera-workflows
description: Build, change and execute a Texera workflow - choosing operator types and reading their settings, adding operations and what each reads, what the workflow listing says, and fixing an operation that fails or gives a wrong result.
---

# Texera workflows

A workflow is a graph of two kinds of nodes: resources and operations. An operation is one step of the processing, of an operator type such as a filter or an aggregate. It reads resources into its ports and makes a result for each of its output ports, which the operations after it read. A resource is a result, a version of a dataset or of a model, or the code of an external resource.

## The cycle

1. Read the workflow with `get_workflow` before you change one you have not read in this conversation, and again whenever you need its operations, what they read, or their columns. People may change the workflow between your steps.
2. Call `list_operator_types` once, before you first choose operator types. It names every type with what it does.
3. Call `get_operator_schema` once for all the types you chose, before you write operations of those types. It gives each type's settings: which are required, and each one's type, allowed values and default; and the ports that reads go into. Write settings by the names the schema gives, exactly.
4. Change the workflow with `edit_workflow`, which takes a batch: the operations to write, new ones and changes to ones that are there, each with what it reads, and what to delete. Write everything that belongs together in one call, such as a whole pipeline from the file it loads to its chart, and not one operation per call.
5. Execute again with `execute_workflow` when you need a result that none of your calls just gave: the whole workflow, or up to one result.

A batch is checked as a whole before anything changes. One with a mistake changes nothing, and its answer names each mistake by its operation: fix them and send the whole batch again. When the workflow's room refuses a change, as one whose reads would go in a circle, the answer says why: fix the batch, and tell the person if what they asked cannot be built that way.

Where the agent has a computing unit, a batch that writes operations is followed by one execution, up to the first result of the batch's last operation: the last written of those that no other operation of the batch reads from, directly or through others. The batch's answer ends with what that execution gave, a line for each operation and the columns and records of that result, or with its error. An answer that says the batch was not executed says why, and what to do first.

## Several calls in one step

You may write several tool calls in one step. Calls that only look something up, such as `get_operator_schema`, `describe_resource` and `read_file`, are then answered at the same time: ask for all you need at once, such as the first rows of the three files you compare. A call that changes something is made alone, in the place you wrote it, so a `get_workflow` written after an `edit_workflow` reads what the edit made.

## Writing operations

- An operation the workflow has is written by its id, without an `operatorType`. An entry with an `operatorType` adds a new operation, named in its batch by a name that nothing on the workflow has, such as `new1`: the other operations of the batch read it by that name, and the answer gives the id it then has on the workflow, which you name it by from then on.
- `reads` says what the operation reads, by port. A data port, `input-0`, `input-1` and so on, reads results: `{"input-0": [{"result": "new1"}]}` reads the first result of `new1`, and a join reads one on each of its two ports. A result is named by its id, as `get_workflow` lists it, or by the operation that makes it. A version of a result another workflow keeps, which a person put on the workflow, is read the same way, by its id as `get_workflow` lists it.
- A version of a dataset or of a model is named by the resource's rid and the version's vno, and read into the port of the setting that takes it: `{"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}` for the file a scan loads. Never write a path into a setting or a parameter: the workflow reads the version, and the compiler finds its files. A batch is refused where the version is not there, or the person may not read it.
- A UDF's parameter whose type is a dataset or a model takes a version as well: read it into `parameter:<the parameter's name>` by rid and vno, without a file, and leave the parameter's value empty. A batch that gives a UDF such a parameter reads a version into it.
- A port reads each thing once: the same result, or the same file of a version, twice into one port is a mistake.
- For an operation that is there, `settings` are merged into the ones it has, and a port given in `reads` reads those in place of what it read; a port left out keeps its reads. Its type stays: to change the type, delete it and write a new operation.
- `name` says what the operation does in at most five words. It is the operation's name on the canvas.
- `delete` names what to remove: operations, with their results and the reads of them, and versions or external resources. A version or an external resource that an operation read before the batch, and that nothing reads after it, is taken off the workflow.

## What get_workflow returns

```
## Resources

- Version `<version id>`: rid <rid> vno <vno>
- External resource `<id>`: rid <rid> (<name>, revision <commit>)

## Operations

### Operation `<operation id>` (<operator type>)
Name: <what the operation does>
Reads:
  <port> ← <a result's id, or a version: rid <rid> vno <vno>, file <file>> [<attr>: <type>, ...]
Settings:
  <key>: <value>
Makes:
  `<result id>` (kept): [<attr>: <type>, ...]
Compilation Error: <message, only if compilation failed>
Result: <whether a result is at hand, see below>
```

The operations come each after the ones it reads. A result marked `(kept)` is one the workflow keeps: an execution stores it, as it does the result it is executed up to.

The `Result` line is one of:

- `none at hand`: no execution of this conversation gave a result of the operation. Execute up to its result for one.
- `<N> rows, <M> columns`, or `executed, no output table`.
- `<N> rows, not kept`: the execution counted its rows, and its records are not at hand. Execute up to its result to see them.
- `failed: <the error's last line>`.
- `outdated, ...`: the operation, or one it reads from, changed after its last execution. Execute it again before you use its result.

An operation that does the work of an external resource's code reads it into `code`, each file with the function or class: `code ← rid <rid> (<name>, revision <commit>), file <file>, symbol <function>`.

The listing holds no records. The answer of the call that executed an operation has them, for the result it was executed up to, and `get_operator_result` returns the latest result of any operation, without executing anything.

## Working well

- One step per operation: a join, a filter, an aggregate. Make them read one another, and never write one large operation that does everything: you could not tell which part failed, nor look at what is between.
- A batch is as large as what you know. When an operation depends on something you have yet to see, such as the values of a column you filter on, write the batch up to where that shows, read its result, then write the rest.
- Build on what is there. Read the results of the operations there, and never load again data the workflow already has.
- Fix in place. When an operation fails or gives an unexpected result, change that operation. Do not add an operation after it to patch its result, and do not build the pipeline again. For a wrong result, find the operation whose logic is off, which is often before the one where you noticed.
- When you cannot see why a result is wrong, move the suspect logic into an operation of its own and look at its result.
- Before analysis, look at the column names and a few values: what a column holds decides how it is filtered and read.
- Before grouping or joining on text, look at the key's values. Names come with different delimiters, cases and encodings: make them alike first, and check afterwards that the number of matches is plausible.
- When the question compares groups, load all the data it concerns first, then choose the part.
- A data file may be malformed: another delimiter, a missing or misplaced header, comment lines, several tables in one file. Look at the result of the operation that loads it. If a column's name looks generated, or a value stands where the header should, change that operation's settings.
