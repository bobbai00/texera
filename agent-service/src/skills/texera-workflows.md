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
description: Build, change and execute a Texera workflow - choosing operator types and reading their properties, adding and linking operators, what the workflow listing says, and fixing an operator that fails or gives a wrong result.
---

# Texera workflows

A workflow is a dataflow: a graph of operators, each one step of the processing. An operator takes a table from each operator linked to its input ports and gives one table, which executing it shows and which the operators after it read.

## The cycle

1. Read the workflow with `get_workflow` before you change one you have not read in this conversation, and again whenever you need its operators, schemas or links. People may change the workflow between your steps.
2. Call `list_operator_types` once, before you first choose operators. It names every type with what it does.
3. Call `get_operator_schema` once for all the types you chose, before you write operators of those types. It gives each type's properties: which are required, and each one's type, allowed values and default. Set properties by the names the schema gives, exactly.
4. Change the workflow with `edit_workflow`, which takes a batch: the operators to write, new ones and changes to ones that are there, and the operators to delete. Write everything that belongs together in one call, such as a whole pipeline from the file it loads to its chart, and not one operator per call.
5. Execute again with `execute_workflow` when you need a result that none of your calls just gave: the whole workflow, or up to the operators you name.

A batch is checked as a whole before anything changes. One with a mistake changes nothing, and its answer names each mistake by its operator: fix them and send the whole batch again.

Where the agent has a computing unit, a batch that writes operators is followed by one execution, of those operators and the ones that read from them. The batch's answer ends with what that execution gave, a line for each operator and the records of the last ones, or with its error. An answer that says the batch was not executed says why, and what to do first.

## Several calls in one step

You may write several tool calls in one step. Calls that only look something up, such as `get_operator_schema`, `describe_resource` and `read_file`, are then answered at the same time: ask for all you need at once, such as the first rows of the three files you compare. A call that changes something is made alone, in the place you wrote it, so a `get_workflow` written after an `edit_workflow` reads what the edit made.

## Writing operators

- An operator's id is `op` and a number, counting up: `op1`, `op2`, `op3`. Read the ids in use with `get_workflow` and go on after the highest. An id the workflow does not have adds an operator, which needs its `operatorType`. An id it has changes that operator.
- `inputs` says what the operator reads from, by input port: `{"0": ["op1"]}` reads `op1` on port 0, and `{"0": ["op1"], "1": ["op2"]}` reads one operator on each of the two ports of an operator such as a join. It may name an operator of the same batch. An operator that loads a file has none.
- For an operator that is there, `properties` are merged into the ones it has, and `inputs`, when given, takes the place of every input it has. Its type stays: to change the type, delete it and write a new operator.
- `summary` says what the operator does in at most five words. It is the operator's name on the canvas.
- `delete` names the operators to remove, with their links.

## What get_workflow returns

```
## Operators

### Operator `<operator_id>` (<operator_type>)
Summary: <what the operator does>
Derived from: <only for an operator derived from an external resource's code>
  resource <rid> (<name>, revision <commit>), path <file>, symbol <function>
Input Schema (port 0): [<attr>: <type>, ...]
Properties:
  <key>: <value>
Output Schema: [<attr>: <type>, ...]
Compilation Error: <message, only if compilation failed>
Result: <whether a result is kept, see below>

## Links
- <source_id> → <target_id>
```

The `Result` line is one of:

- `none kept`: no result of the operator is at hand. Execute it for one.
- `<N> rows, <M> columns`, or `executed, no output table`.
- `failed: <the error's last line>`.
- `outdated, ...`: the operator, or one it reads from, changed after its last execution. Execute it again before you use its result.

The `Derived from` lines name each place of an external resource's code, such as a repository's, that the operator does the work of, by what `derivedFrom` takes: the resource's rid, the file's path and the symbol.

The listing holds no records. The answer of the call that executed an operator has them, for the last operators it executed, and `get_operator_result` returns the result that is kept of any operator, without executing anything.

## Working well

- One operation per operator: a join, a filter, an aggregate. Link them, and never write one large operator that does everything: you could not tell which part failed, nor look at what is between.
- A batch is as large as what you know. When an operator depends on something you have yet to see, such as the values of a column you filter on, write the batch up to where that shows, read its result, then write the rest.
- Build on what is there. Link new operators to existing ones, and never load again data the workflow already has.
- Fix in place. When an operator fails or gives an unexpected result, change that operator. Do not add an operator after it to patch its output, and do not build the pipeline again. For a wrong result, find the operator whose logic is off, which is often before the one where you noticed.
- When you cannot see why a result is wrong, move the suspect logic into an operator of its own and look at its result.
- Before analysis, look at the column names and a few values: what a column holds decides how it is filtered and read.
- Before grouping or joining on text, look at the key's values. Names come with different delimiters, cases and encodings: make them alike first, and check afterwards that the number of matches is plausible.
- When the question compares groups, load all the data it concerns first, then choose the part.
- A data file may be malformed: another delimiter, a missing or misplaced header, comment lines, several tables in one file. Look at the result of the operator that loads it. If a column's name looks generated, or a value stands where the header should, change that operator's properties.
