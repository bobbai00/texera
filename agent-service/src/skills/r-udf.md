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
name: r-udf
description: Write the code of an R UDF operator - the table API and the tuple API with their templates, how missing values are handled, and how the output's columns are kept in line with the operator's properties.
---

# R UDF operators

An R UDF operator (`RUDF`) executes R code you write. Prefer an operator that does the task without code when there is one: `list_operator_types` names them. Read the operator's properties with `get_operator_schema` before you add one.

There are two APIs.

## Table API

The code is a function that gets the whole input as an R data frame, with the port it came from, and returns a data frame.

```r
function(table, port) {
  return(table)
}
```

Keeping the rows whose quantities agree and whose value is valid:

```r
function(table, port) {
  valid_qty <- !is.na(table$KWMENG) & !is.na(table$KBMENG) & table$KWMENG <= table$KBMENG
  valid_value <- !is.na(table$NET_VALUE) & table$NET_VALUE >= 0
  valid_rows <- valid_qty & valid_value
  return(table[valid_rows, , drop = FALSE])
}
```

## Tuple API

The code is a generator that gets one tuple at a time, as a list, and yields tuples.

```r
library(coro)

coro::generator(function(tuple, port) {
  yield(tuple)
})
```

Giving on the tuples whose status marks a problem:

```r
library(coro)

coro::generator(function(tuple, port) {
  status <- tuple$STATUS
  if (!is.null(status) && status == "ERROR") {
    yield(tuple)
  }
})
```

## Rules

- For the table API the code is a `function(table, port)`. For the tuple API it is `coro::generator(function(tuple, port) { ... })`.
- Load every library the code uses with `library()`.
- Test for `NA` with `is.na()` before you compare.
- In a generator, give each tuple with `yield()`.
- Keep the output's columns in line with the operator's properties: whether the input's columns are kept, and the columns the code adds.
- One script does one task.
- Change the code, and leave the operator's other properties as they are unless the task needs them changed.
