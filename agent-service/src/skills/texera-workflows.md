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
description: Build, change and execute a Texera workflow - choosing operator types and reading their settings, adding operations and what each reads, what the workflow says of itself, and fixing an operation that fails or gives a wrong result.
---

# Texera workflows

A workflow is a graph of two kinds of nodes: resources and operations. An operation is one step of the processing, of an operator type such as a filter or an aggregate. It reads resources into its ports and makes a result for each of its output ports, which the operations after it read. A resource is a result, a version of a dataset or of a model, or the code of an external resource.

The tools that work on a workflow take it by its `rid`, which your instructions or the answer of `start_workflow` give.

## The cycle

1. Read the workflow with `get_workflow` before you change one you have not read in this conversation, and again whenever you need its operations, what they read, or their columns. People may change the workflow between your steps.
2. Call `list_operator_types` once, before you first choose operator types. It names every type with what it does.
3. Call `get_operator_schemas` once for all the types you chose, before you write operations of those types. It gives each type's settings: which are required, and each one's type, allowed values and default; and the ports that reads go into. Write settings by the names the schema gives, exactly.
4. Change the workflow with `edit_workflow`, which takes a batch: the operations to write, new ones and changes to ones that are there, each with what it reads, and what to delete. Write everything that belongs together in one call, such as a whole pipeline from the file it loads to its chart, and not one operation per call.
5. Read what the batch answers for each operation it wrote. One with a `problem` cannot be executed as it is: fix what it says first.
6. Execute with `execute_workflow`: editing executes nothing. Give it `result`, the operation or the result you need, and it executes that one with every operation it is made from; without `result` it executes the whole workflow. `computingUnit` is the rid of the unit to execute on, which the `computing-units` skill says how to choose. Read what the execution gave, as the `reading-results` skill says, before you build on it.

A batch is checked as a whole before anything changes. One with a mistake changes nothing, and its answer names each mistake by its operation: fix them and send the whole batch again. Tell the person if what they asked cannot be built that way.

## Several calls in one step

You may write several tool calls in one step. Calls that only look something up, such as `get_operator_schemas`, `describe_resource` and `read_file`, are then answered at the same time: ask for all you need at once, such as the first rows of the three files you compare. A call that changes something is made alone, in the place you wrote it, so an `execute_workflow` written after an `edit_workflow` executes what the edit made. Write the two together when the batch is one you are sure of.

## Writing operations

- An operation the workflow has is written by its id, without an `operatorType`. An entry with an `operatorType` adds a new operation, named in its batch by a name that nothing on the workflow has, such as `new1`: the other operations of the batch read it by that name, and the answer gives, beside that name, the id it then has on the workflow, which you name it by from then on.
- `reads` says what the operation reads, by port. A data port, `input-0`, `input-1` and so on, reads results: `{"input-0": [{"result": "new1"}]}` reads the first result of `new1`, and a join reads one on each of its two ports. A result is named by its id, as `get_workflow` lists it, or by the operation that makes it. A version of a result another workflow keeps, which a person put on the workflow, is read the same way, by its id as `get_workflow` lists it.
- A version of a dataset or of a model is named by the resource's rid and the version's vno, and read into the port of the setting that takes it: `{"setting:fileName": [{"rid": 12, "vno": 3, "file": "sales.csv"}]}` for the file a scan loads. Never write a path into a setting or a parameter: the workflow reads the version, and the compiler finds its files. A batch is refused where the version is not there, or the person may not read it.
- A UDF's parameter whose type is a dataset or a model takes a version as well: read it into `parameter:<the parameter's name>` by rid and vno, without a file, and leave the parameter's value empty.
- A port reads each thing once: the same result, or the same file of a version, twice into one port is a mistake.
- For an operation that is there, `settings` are merged into the ones it has, one set to null is cleared, and a port given in `reads` reads those in place of what it read; a port left out keeps its reads. Its type stays: to change the type, delete it and write a new operation.
- `name` says what the operation does in at most five words. It is the operation's name on the canvas.
- `delete` names what to remove: operations, with their results and the reads of them, and versions or external resources. A version or an external resource that an operation read before the batch, and that nothing reads after it, is taken off the workflow.

## What get_workflow returns

```
{"workflow": 7,
 "resources": [
  {"id": "...", "kind": "version", "rid": 12, "vno": 3},
  {"id": "...", "kind": "external-resource", "rid": 40, "name": "...", "revision": "<commit>"}],
 "operations": [
  {"id": "Filter-operator-5c1e...", "operatorType": "Filter", "name": "Keep adults",
   "settings": {"predicates": [...]},
   "reads": {"input-0": [{"result": "CSVFileScan-operator-9a2b...:output-0"}]},
   "results": [
    {"id": "Filter-operator-5c1e...:output-0", "kept": true, "columns": [{"name": "age", "type": "integer"}, ...],
     "execution": 57, "rows": 900}]}]}
```

- The operations come each after the ones it reads. `edit_workflow` answers with the operations it wrote in the same words, without their settings.
- `problem` says why an operation cannot be executed as it is, such as a setting it lacks. `notCompiled` says why the columns are missing for the whole workflow.
- `kept` is true for a result the workflow keeps: every execution that computes it stores it as a new version.
- `execution` and `rows` say which execution of the person's has the result as the workflow would make it now, and how many rows it has: read them with `read_execution_result`, with that execution as `eid`. A result without them has none at hand: nothing executed it yet, only its rows were counted, or something it is made from changed since. Execute up to it.
- `disabled` is true for an operation a person turned off on the canvas: executions leave it out.
- An operation that does the work of an external resource's code reads it into `code`, each file with the function or class: `{"code": [{"rid": 40, "file": "src/fit.py", "symbol": "fit"}]}`.

## Working well

- One step per operation: a join, a filter, an aggregate. Make them read one another, and never write one large operation that does everything: you could not tell which part failed, nor look at what is between.
- A batch is as large as what you know. When an operation depends on something you have yet to see, such as the values of a column you filter on, write the batch up to where that shows, execute it, read its result, then write the rest.
- Build on what is there. Read the results of the operations there, and never load again data the workflow already has.
- Fix in place. When an operation fails or gives an unexpected result, change that operation. Do not add an operation after it to patch its result, and do not build the pipeline again. For a wrong result, find the operation whose logic is off, which is often before the one where you noticed.
- When you cannot see why a result is wrong, move the suspect logic into an operation of its own and look at its result.
- Before analysis, look at the column names and a few values: what a column holds decides how it is filtered and read.
- Before grouping or joining on text, look at the key's values. Names come with different delimiters, cases and encodings: make them alike first, and check afterwards that the number of matches is plausible.
- When the question compares groups, load all the data it concerns first, then choose the part.
- A data file may be malformed: another delimiter, a missing or misplaced header, comment lines, several tables in one file. Look at the result of the operation that loads it. If a column's name looks generated, or a value stands where the header should, change that operation's settings.
