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
name: reading-results
description: Read, check and report what an execution gave - what an execution's result holds, why a sample of rows is not the table, what to check before trusting a number, what a failed execution says, and how to word the answer.
---

# Reading results

## What an execution gives

`edit_workflow` executes the workflow up to the result of the last operation its batch wrote, and `execute_workflow` executes the whole workflow or up to the result you name. An execution's answer reads:

```
Executed 2 operations, up to Filter-operator-5c1e…:output-0:
- CSVFileScan-operator-9a2b… (Load the cohort): 1200 rows, not kept
- Filter-operator-5c1e… (Keep adults): 900 rows, 4 columns (patient_id, age, glucose, outcome)

Records of Filter-operator-5c1e…:
	patient_id	age	glucose	outcome
0	P-001	52	148	1
1	P-002	31	85	0
...	...	...	...	...
899	P-900	47	121	0
```

- There is a line for each operation the execution executed, with the rows and the columns of its result. Compare the lines to see where rows were lost or a column went missing. An operation whose result the workflow does not keep is only counted: its line says `not kept`, and its columns and records are not at hand.
- The records follow for the result the execution was for, or for the last operations of a workflow executed whole whose results it keeps. An execution gives the records of an operation's first result alone: for another result of an operation that makes several, the answer says so, and the records are of its first. `get_operator_result` gives the latest result of any operation the execution kept.
- The records are a sample, within a size limit: rows from the table's start and from its end. The first column is each row's position in the table. Where the positions jump, rows were left out, and a row of `...` may mark the place.
- A missing value reads `NaN`. A chart's content reads `<skipped: visualization content>`: the person sees the chart on the workflow's page.
- Lines that start with `WARNING:` are what the operation warned of.

`get_operator_result` returns the latest result of an operation, by the operation's id, without executing anything. It says when none is at hand, when only its rows were counted, and when the result is outdated because the operation, or one it reads from, changed since: then execute up to its result again.

## A sample is not the table

- A count, a sum, a mean, a share, the top rows: compute it in an operation (an aggregate; a sort, then a limit) and read that operation's result. Never work it out from the sample, and never from memory.
- Every number in your answer, ratios and differences too, is in a tool result of this conversation. If it is not, compute it before you say it.
- Keep the precision the result has. Round only when you write the answer, and say so when it matters.

## Before trusting a number

Check what could mislead: rows lost in a join whose keys do not all match, keys that repeat, a zero or missing denominator, numbers kept as text, a header with spaces, values such as `None` or `NA` that are text and not missing, a group of rows that changed between two operations. Compare the shapes before and after the step that could lose rows.

## A failed execution

The error names the operation and says whether the workflow did not compile or the operation failed while it executed. Read the whole error, and the result of the operation that feeds the failing one, then change the failing operation. If the same error comes back, look at what it reads again before you change the code once more.

## Answering

Lead with the answer, in the form, units and precision the person asked for. Then say in a sentence or two how it was computed: which data, which filters, which assumptions. When the question allows two readings, choose the usual one and say which you chose. Do not list the steps you took, and do not paste whole tables: the person sees each operation's result on the workflow's page.
