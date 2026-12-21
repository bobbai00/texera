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

# A diabetes research team: the demo

This is the demo of the Texera 2.0 prototype (branch `texera-2-0`, same folder), on the working branch. The data and
the story are the prototype's. What differs is where it happens: here the whole demo runs in the React app's
workflow editor, with the agent in a panel beside the canvas. [What differs from the prototype](#what-differs-from-the-prototype)
lists the rest.

## What this is about

1. **The domain** is type 2 diabetes screening. Diabetes often develops silently for years, so clinics try to find
   people at high risk early. A risk model answers: from measurements taken at a routine visit, how likely is this
   person to be diagnosed within the next five years?
2. **The story.** A research team keeps its datasets and its models in Texera. A researcher wants to know which of the
   team's models suits some data, to apply it, and to see how well it does. A teammate joins her on the same workflow.
3. **The team** is two people: Alice, who owns everything, and Bob, who may read it.

What the team has, as `prepare.py` makes it and `load.py` loads it:

| Kind | What |
| --- | --- |
| 12 datasets | The Pima diabetes cohort (614 women), NHANES 2017-18 metabolic panel (5,265 US adults), hospital diabetes encounters (101,766), CDC health indicators, early-stage symptoms, retinopathy features, diabetes progression, adolescent CGM readings, chronic kidney disease patients, a hepatitis C panel, a biliary cirrhosis trial, and beta-cell gene expression |
| 9 fitted models | scikit-learn pipelines saved with joblib, each with a README and a `contract.json` that names the columns it reads and adds: diabetes onset risk (AUC 0.847), undiagnosed diabetes risk (0.722), 30-day readmission risk (0.663), and six more |
| 6 published equations | CKD-EPI eGFR, kidney failure risk, FIB-4, HOMA, Fatty Liver Index and the Mayo PBC score, each as a Python file |
| 15 workflows | The prototype's, rebuilt as Texera's (`workflows/`): each reads one of the datasets and sums it up, such as the onset rate by pregnancies or readmission by HbA1c result; five apply a published equation first, which a Python UDF reads from its model's file |
| A file to bring | `uploads/screening_cohort.csv`: 154 women the onset-risk model never saw. It is not loaded: the demo attaches it |

Names in Texera have letters, digits, `-` and `_` only, so "Pima diabetes cohort" is `Pima-diabetes-cohort`.

## Set it up

The data comes from the sources' own sites, and the models are fitted with scikit-learn. A saved model loads only
under the versions that saved it, so the three packages are pinned to what the Scikit-learn environment that comes
with Texera holds (`amber/requirements.txt`, Default's, and `amber/environments/scikit-learn.txt`). A workflow that
applies one of them executes its Python there: its UDF's environment is Scikit-learn.

```bash
uv venv ~/texera-diabetes-prep
```

```bash
VIRTUAL_ENV=~/texera-diabetes-prep uv pip install numpy==2.1.0 pandas==2.2.3 scikit-learn==1.7.2 joblib openpyxl
```

```bash
~/texera-diabetes-prep/bin/python prepare.py --out ~/texera-diabetes
```

Then load it into a running stack, such as the React app's end-to-end stack (`frontend-react/README.md`). It needs only
the standard library, and it is safe to run twice.

```bash
python3 load.py --data ~/texera-diabetes --gw http://127.0.0.1:18080
```

`load.py` registers alice and bob (passwords `alice-password` and `bob-password`), lets them in as the administrator
where the deployment is invite-only, and makes alice's project **Diabetes research**, which bob may read. Everything
goes into it: each dataset and model with all its files in one version, and the fifteen workflows.

The agent needs a model: start the stack with `ANTHROPIC_API_KEY` set. The stack lists two, and a chat uses the first
unless another is picked (`frontend-react/e2e/stack/litellm-config.yaml`).

### How a workflow file names its data

Each file of `workflows/` holds a workflow's name, its description and its content, as `WorkflowContent` in
`api/workflow.tsp` has it: the versions of datasets and models it reads, its operations, the result each operation
makes, and what each operation reads. A deployment gives a dataset or a model and each of its versions an id when it
makes them, so a file writes a version's ids by the resource's kind and name, and `load.py` fills them in with numbers,
which replace the quotes too:

| In the file | Loaded as |
| --- | --- |
| `"rid": "{{rid:dataset:<name>}}"` (or `model`) | the id of alice's dataset (or model) of that name, its `did` (or `mid`) |
| `"vno": "{{vno:dataset:<name>}}"` (or `model`) | the number of its newest version |
| `"environment": "{{environment:<key>}}"` | the id of the environment of that key that comes with Texera, such as `scikit-learn`; none of these workflows names one, as their Python runs in Default |

A scan reads one file of the version, through a read into its `setting:fileName` whose `file` is the file's path in
the version:

```json
"versions": [{"id": "version-…", "rid": "{{rid:dataset:Pima-diabetes-cohort}}", "vno": "{{vno:dataset:Pima-diabetes-cohort}}", "position": {"x": -224, "y": 80}}],
"reads": [{"id": "read-…", "resource": "version-…", "operation": "op1", "port": "setting:fileName", "file": "pima_cohort.csv"}]
```

## The demo

Sign in to the React app as alice (`http://127.0.0.1:18080/alpha/`), pick **Diabetes research** at the top of the
sidebar, so that what she and the agent make goes into the project, then make a workflow and open it. The canvas is
empty, and the **Agent** panel is docked on the right.

### Part 1: what there is, and an inference (alice)

1. Ask: *"What models do we have for screening people for diabetes?"* The ones that fit come back as cards.
2. Ask: *"What data do we have on US adults that I could use one of them on?"* Cards again.
3. Press **+** on **Undiagnosed-diabetes-risk** and on **NHANES-2017-18-metabolic-panel**: each card is marked and
   stands above the message box. Say: *"Build a workflow that applies this model to this dataset. I want to know how
   many people it flags as high risk, and whether that agrees with their HbA1c."*
4. If alice has several computing units, the agent asks where to run and she picks one. With one unit it uses that one.
5. Watch the canvas. The agent is among the people on the workflow ("TA" in the toolbar), and the canvas follows it:
   each operation arrives as it adds it, after the version of the dataset or the model it reads, with the result it
   makes after it. Do anything on the canvas to stop following.
6. It answers with the numbers. The **Executions** and **Versions** views on the left hold every execution it ran and
   every version it saved.

### Part 2: together (a second browser, signed in as bob)

Alice shares the workflow with bob (from the workflow list, with write access).

7. Bob opens the workflow. The chat is there as alice left it, her messages under her name, with the cards. Each
   sees the other in the toolbar, and the other's pointer on the canvas.
8. Bob asks: *"What share of these people does it put above a 20% risk?"* Alice sees his words under his name, and
   that the agent is answering him. The answer arrives on both screens.
9. Bob adds an operation from the menu of operators: it appears on alice's canvas at once.

### Bring a file (alice, a new workflow)

10. Press the paperclip and choose `~/texera-diabetes/uploads/screening_cohort.csv`. Say: *"Can you check what's in
    this data? I want to analyze it using the models in our project. Which model do you think works best? Please go
    ahead and run it."* The agent reads the file, says which model fits and why, and applies it.
11. Ask: *"How does that compare with what has been published on models like this? Cite what you find."* It searches
    PubMed and cites what it found, with each paper's PubMed id.
12. Say: *"Please keep this file as a dataset called Screening cohort."* The dataset is named `Screening-cohort`, and
    the workflow reads it by that name from then on.

## Run it as a test

`frontend-react/e2e/ai/diabetes-demo.spec.ts` runs both stories through the real model, the first in two browsers. It
skips itself where the data is not loaded or there is no model key.

```bash
ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=demo --no-deps
```

## What differs from the prototype

1. **Where it happens.** The prototype has a project page, a chat page and a graph of what a chat made. Here there is
   the workflow editor: the chat is a panel in it, and the canvas shows what the prototype's graph showed: the
   versions of the datasets and models, the operations that read them, and the results they make.
2. **Whose chat it is.** A chat belongs to a workflow. Everyone who may open the workflow reads it and writes in it,
   so sharing the workflow shares its chats. The agent answers each message in the name of whoever wrote it.
3. **Applying a model.** The prototype has a `predict` operator. Here the agent reads the model's file with a File
   Scan and gives it to a two-input Python UDF, which works on every deployment. A UDF can also take a model's
   version as a parameter and find it mounted, but only a computing unit on Kubernetes can mount.
4. **A file brought to the chat** becomes a dataset of the user's at once, named after the file, so that a workflow
   can read it. Keeping it gives it a name and a description. The prototype keeps it out of every list until then.
5. **Computing units.** Each person executes on a unit of their own, since sharing units is off unless the deployment
   turns it on (`COMPUTING_UNIT_SHARING_ENABLED`). On single-node every unit is the deployment's one engine, so there
   are no sizes to pick.
6. **Chats are kept in memory** by the Agent Service, and are gone when it restarts.
7. **Left out:** the project's brand, the team's own operators, and `verify.py`, `clean.py` and `scenario.py`.
   The fifteen workflows are Texera's here: the one that used the team's CGM operator counts and averages the
   readings with Aggregate instead.

## Sources

- Smith JW, Everhart JE, Dickson WC, Knowler WC, Johannes RS. Using the ADAP learning algorithm to forecast the
  onset of diabetes mellitus. Proc Annu Symp Comput Appl Med Care 1988:261-265.
- Strack B, DeShazo JP, Gennings C, et al. Impact of HbA1c measurement on hospital readmission rates: analysis of
  70,000 clinical database patient records. BioMed Research International 2014:781670. doi:10.1155/2014/781670.
  Data: UCI Machine Learning Repository, CC BY 4.0.
- Efron B, Hastie T, Johnstone I, Tibshirani R. Least angle regression. Annals of Statistics 2004;32(2):407-499.
- Cronin A, Dunne T, O'Gorman C, Cremona A. Supplemental data for: Mapping lifestyle factors in blood glucose
  variability in adolescents with type 1 diabetes mellitus, a pilot study. University of Limerick, 2024. Zenodo,
  doi:10.5281/zenodo.13749141. CC BY-NC 4.0.
- The other sources are named in `prepare.py`, beside the code that reads each.
