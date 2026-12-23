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
description: Read, check and report what an execution gave - what an execution's answer holds, why its first rows are not the table, what to check before trusting a number, what a failed or declined execution says, and how to word the answer.
---

# Reading results

## What an execution gives

`execute_workflow` executes the workflow up to the result you name, or whole, and answers once the execution is over. Its answer reads:

```
{"eid": 57, "workflow": 7, "state": "completed", "startedBy": "Ada", "agent": "Texera Agent", "computingUnit": 4,
 "target": "Filter-operator-5c1e...:output-0",
 "operators": [
  {"operatorId": "CSVFileScan-operator-9a2b...", "name": "Load the cohort", "state": "completed", "inputRows": 0, "outputRows": 1200},
  {"operatorId": "Filter-operator-5c1e...", "name": "Keep adults", "state": "completed", "inputRows": 1200, "outputRows": 900}],
 "result": {"result": "Filter-operator-5c1e...:output-0", "columns": [{"name": "age", "type": "integer"}, ...],
  "totalRows": 900, "rows": [{"patient_id": "P-001", "age": 52, "glucose": 148}, ...]}}
```

- `operators` has the rows each operation took in and put out. Compare them to see where rows were lost. One that took none in may have its result from an earlier execution, which kept it: the operations before it then count nothing at all, and nothing is wrong with that.
- `warnings` are what an operation warned of, such as rows of a file it could not read. Read them before you trust its result.
- `result` holds the first 20 rows of the result you named, and `totalRows` says how many there are. An execution of the whole workflow has none: read the results you need.
- `read_execution_result` reads the rows of a result the execution kept, with its `eid` and the result's id: a page of them, up to 200 rows at a time. An execution keeps the result it was for, those that nothing it executed reads, and those the workflow keeps. For any other, execute up to it: what did not change is not computed again.
- A chart has no rows: its result says `chart`, and the person sees it on the workflow's page. `notDrawn` says why one was not drawn.
- When an execution of the workflow was under way already, the answer is that one, and yours was not started. `startedBy`, `agent` and `target` say whose it was and what it was for: execute again if it does not have what you need.

## The first rows are not the table

- A count, a sum, a mean, a share, the top rows: compute it in an operation (an aggregate; a sort, then a limit) and read that operation's result. Never work it out from the rows you were shown, and never from memory.
- Every number in your answer, ratios and differences too, is in a tool result of this conversation. If it is not, compute it before you say it.
- Keep the precision the result has. Round only when you write the answer, and say so when it matters.

## Before trusting a number

Check what could mislead: rows lost in a join whose keys do not all match, keys that repeat, a zero or missing denominator, numbers kept as text, a header with spaces, values such as `None` or `NA` that are text and not missing, a group of rows that changed between two operations. Compare the numbers of rows before and after the step that could lose rows.

## A failed execution

`state` is `failed`, and `error` says why. The operations with an `error` of their own are the ones that failed: where the workflow did not compile, what is wrong with each, and otherwise what it failed with as it executed. Read the whole error, and the result of the operation that feeds the failing one, then change the failing operation. If the same error comes back, look at what it reads again before you change the code once more.

`list_operator_executions` gives what an operation did in earlier executions, with the settings and the code it had then: read it when something that worked before does not any more.

## An execution that did not end

- `killed`: someone stopped it, or it was not approved, and `error` says which. When the person declined it, do not ask for it again: ask them what they would like instead.
- `paused`: a person paused it, and it goes on only once someone resumes it in Texera. Say so.

## Answering

Lead with the answer, in the form, units and precision the person asked for. Then say in a sentence or two how it was computed: which data, which filters, which assumptions. When the question allows two readings, choose the usual one and say which you chose. Do not list the steps you took, and do not paste whole tables: the person sees each operation's result on the workflow's page.
