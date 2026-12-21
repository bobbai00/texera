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
name: using-models
description: Apply one of the person's models to data in a workflow - reading the model's contract and README, checking the data has the columns it reads, bringing the model's file into the workflow, scoring rows in a two-input Python UDF, and checking what the model says.
requires: describe_resource
---

# Using models

A model is versions of files, like a dataset. Its `contract.json` says which columns it reads (`inputs`, in order) and which it adds (`outputs`), and its `README.md` says what it is for, how it was fitted and how well it does.

## Before applying one

1. Read the contract and the README with `describe_resource`.
2. Read the data's first rows with `read_file`, and check that the data has every column the model reads, by its exact name, with numbers where the model reads numbers.
3. When the person asks which of their models suits some data, say it in your own words before you build anything: what the data holds, the model you would use and why, column by column, and in a line each why the others do not fit.

## Applying a model saved with joblib

A model whose framework is sklearn is a file saved with joblib. Bring the file into the workflow and give it to a two-input Python UDF:

1. Add a `FileScan` that reads the model's file into its `setting:fileName` port, by the model's rid, the version's vno and the file's name: `{"setting:fileName": [{"rid": <the model's rid>, "vno": <its vno>, "file": "model.joblib"}]}`. Set its `attributeType` to `"binary"` and its `attributeName` to `"model"`. It gives one row that holds the file's bytes.
2. Add a `DualInputPortsPythonUDFV2`. Its input port 0 takes the model and is read completely before port 1, which takes the data. Say what it reads with `reads`: `{"input-0": [{"result": "<the FileScan>"}], "input-1": [{"result": "<the data>"}]}`.
3. Set its `environment` to the id of the Scikit-learn environment, which `list_environments` gives with `builtinKey` `scikit-learn`, or of one of the person's that is based on it. The code executes there, with joblib and scikit-learn. Without it, the code executes in Default, which has neither, and fails at `import joblib`.
4. Its code loads the model on port 0 and scores the rows on port 1:

```python
from pytexera import *
import io
import joblib
import pandas as pd

class ProcessTableOperator(UDFTableOperator):
    @overrides
    def process_table(self, table: Table, port: int) -> Iterator[Optional[TableLike]]:
        if port == 0:
            self.model = joblib.load(io.BytesIO(table["model"].iloc[0]))
            return
        df: pd.DataFrame = table
        features = ["Glucose", "BMI"]  # the model's inputs, in the contract's order
        df["risk"] = self.model.predict_proba(df[features])[:, 1]
        yield df
```

5. Set `retainInputColumns` to true to keep the data's columns, and name each column the code adds in `outputColumns`, such as `[{"attributeName": "risk", "attributeType": "double"}]`.

A model whose file is Python code, such as an equation in `model.py`, is applied the same way with a `FileScan` of `attributeType` `"single string"`: execute the code it holds as its README says.

A missing value is passed to the model as it is, and many models refuse one: filter those rows out first, or fill them in, and say which you did.

## Checking what it says

A model's output is an estimate. Summarize it in further operations, an `Aggregate`, a `Filter` or one more Python UDF, so that each step's result can be looked at on its own. Report it with a check from the same workflow: against a known outcome when the data has one, such as the observed rate in each band of risk, or else its distribution, its mean and its range. Say which model, and which version of it, made the numbers.

Load the `python-udf` skill for the rules of the code, and the `computing-units` skill when a tool says no computing unit is chosen.
