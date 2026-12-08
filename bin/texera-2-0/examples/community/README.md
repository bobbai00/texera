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

# What other people share: placeholders

A few more people for a deployment that has only the other examples' alice and bob, so that its lists show more than
two names: charlie, dana and erin, with five small datasets and six small models between them. Nothing here is a
demo of its own.

## What it loads

| Whose | Dataset | Model |
| --- | --- | --- |
| Charlie Rivera | Clinic lipid panel; Home glucose meter readings | Estimated average glucose (ADAG); Friedewald LDL cholesterol |
| Dana Whitfield | Kidney clinic follow-up; Dialysis session log (private) | Cockcroft-Gault creatinine clearance; Albuminuria category (KDIGO) (private) |
| Erin Park | Community health screening | TyG insulin resistance index; BMI and weight class |

1. **The datasets** are made-up numbers, written by the loader, the same on every run: no real person is in them. Each
   is one CSV file of 96 to 504 rows, with a README that says what each column is.
2. **The models** are published equations, the files of `equations/`, computed as written. Each reads columns that a
   dataset of the same person has, so a workflow can put the two together.
3. **Who sees them.** Each is shared with alice and bob, whose lists then say who shared it, by name. All but the two
   marked private are also public, for everyone to find and read. None is in a project, so someone who works in one
   project sees them once they look at all projects.

## Loading it

```bash
python3 bin/texera-2-0/examples/community/load.py --gw http://127.0.0.1:18280
```

1. It registers charlie, dana and erin where an administrator signs in (`--admin-user`, `--admin-password`), and prints
   the password each signs in with.
2. A second run adds only what is missing; `--replace` makes everything again.
3. `--remove` deletes the eleven datasets and models, and leaves the three accounts.

## Files

| File | What it is |
| --- | --- |
| `load.py` | The people, what each shares, the made-up rows, and the loading |
| `equations/*.py` | One published equation each: `load(directory)` and `predict(model, frame)`, as a model's `model.py` |
| `../loading.py` | What the examples' loaders share |
