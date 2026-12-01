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
name: python-udf
description: Write the code of a Python UDF operator - the tuple API and the table API with their templates, the class names to keep, how fields are read, and how the columns the code adds are declared.
---

# Python UDF operators

A Python UDF operator executes Python code you write. Prefer an operator that does the task without code when there is one: `list_operator_types` names them. Use Python for what none of them does.

`PythonUDFV2` reads one input. `DualInputPortsPythonUDFV2` reads two: its port 0 is read completely before port 1. Read their properties with `get_operator_schema` before you add one, and set only the properties the task needs.

There are two APIs.

## Tuple API

The code gets one tuple at a time, with the port it came from, and yields tuples. Use it for work done row by row: a map, a filter.

```python
from pytexera import *

class ProcessTupleOperator(UDFOperatorV2):
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        yield tuple_
```

Keeping the rows that meet conditions:

```python
from pytexera import *

class ProcessTupleOperator(UDFOperatorV2):
    def process_tuple(self, tuple_: Tuple, port: int) -> Iterator[Optional[TupleLike]]:
        q = tuple_["QUANTITY"]
        oq = tuple_["ORDERED_QUANTITY"]
        p = tuple_["UNIT_PRICE"]
        if q is not None and oq is not None and p is not None:
            if q <= oq and p >= 0:
                yield tuple_
```

## Table API

The code gets the whole table of a port as a pandas DataFrame and yields tables. Use it for work that needs every row at once: a sort, a group, a model.

```python
from pytexera import *

class ProcessTableOperator(UDFTableOperator):
    def process_table(self, table: Table, port: int) -> Iterator[Optional[TableLike]]:
        yield table
```

Keeping the rows that meet conditions:

```python
from pytexera import *
import pandas as pd

class ProcessTableOperator(UDFTableOperator):
    def process_table(self, table: Table, port: int) -> Iterator[Optional[TableLike]]:
        df: pd.DataFrame = table
        m1 = (df["KWMENG"].notna()) & (df["KBMENG"].notna()) & (df["KWMENG"] <= df["KBMENG"])
        m2 = (df["NET_VALUE"].notna()) & (df["NET_VALUE"] >= 0)
        yield df[m1 & m2]
```

## Rules

- Never change the class name: `ProcessTupleOperator` for the tuple API, `ProcessTableOperator` for the table API.
- Import every package the code uses: pandas, numpy and the rest.
- A tuple is read by field name only: `tuple_["field"]`. It has no `.get`, `.set` or `.values`.
- A table is a pandas DataFrame.
- Give results with `yield`.
- A value may be `None`: test for it before you compare or compute.
- Do not cast types.
- One UDF does one task. Split work that has several steps into several operators, so that each result can be looked at.
- The columns the code adds are declared in the operator's properties, each with its name and type, as the schema of the operator type says. Whether the input's columns are kept is a property too.
- When the code fails, the execution's error has the Python traceback. Read its last lines, then change the code with `modify_operator`.
