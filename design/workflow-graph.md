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

# A Workflow Is A Graph Of Resources And Operations

Design note for Texera 2.0, approved by the user on December 20, 2026: "Let's still keep workflow, but change our
workflow to be with 2 kinds of nodes, and then build everything on top of that. We don't need a new kinds of resource
called a session. Just need workflows." People and agents work on one graph: what a workflow reads and makes are
nodes of it, and so is every operation. Built on branch `claude/session-prototype-87ef29`, cut from `t20/catalog` at
`9cff195ee`.

There is no backward compatibility ("we all in towards a new direction and clean up the old"): nothing converts the
old shape, the old code goes in the step that replaces it, the examples are rewritten, and the database is made new.

## Status

| Step | What it ends in | Status |
|---|---|---|
| 1 | Back to workflows: no session kind; the workflow page has the session page's pieces; no Angular app; a new database | built, December 20, 2026 |
| 2 | The new workflow: two kinds of nodes in the contract, the room, saving, the compiler, the editor, the agent and the examples | built, December 21, 2026: part (a) on December 20, parts (b) and (c) on December 21 (`HANDOVER.md`, "Where Step 2 Stands") |
| 3 | A result is a resource: kept, versioned, read by other workflows, reused | built, December 22, 2026: parts (a), (b) and (c) (`HANDOVER.md`, "Where Step 3 Stands") |
| 4 | An operation is a record: what each run read and made, how, and who asked | built, December 22, 2026: parts (a), (b) and (c) (`HANDOVER.md`, "Where Step 4 Stands") |
| 5 | Agents through the contract: one definition for REST and MCP, approval on runs, an outside agent in a workflow | built, December 23, 2026: parts (a) to (f) (`HANDOVER.md`, "Where Step 5 Stands") |

Each step ends with the app working, the tests passing and the old code gone, and by updating this table.

## The Shape

### Nodes

| Node | What it is | Holds |
|---|---|---|
| Resource | a version of a dataset or a model, an external resource at a revision, or a result | the resource's ids: a version's `rid` and `vno`, an external resource's `rid` and revision; a result holds whether it is kept |
| Operation | an operator | its type, its settings and code, its input ports and output ports, its name |

A resource can be on a workflow with nothing reading it yet: it is simply a node.

### Edges

| Edge | From | To | Holds |
|---|---|---|---|
| reads | a resource | one input port of an operation | the file of a version it reads, if it reads one file |
| makes | one output port of an operation | a result | nothing more |

### Rules

1. Every result is made by exactly one operation. Each output port of an operation makes one result, which comes with
   the operation and goes with it.
2. A resource may be read by many operations. An operation that reads the same resource twice, as a self-join does,
   has two edges, each into its own port.
3. A join is one operation with two "reads" in and one "makes" out. No edge has more than two ends.
4. An input port is of one of two sorts. A data port reads rows: it takes results, one or many as the operator allows
   (today's input ports). A setting port stands for a setting that names a version, a file of one or the source of
   the code: a scan's file, a UDF parameter that names a version, the repository an operator's code came from. It
   takes one resource, and the setting is no longer shown in the settings form. The code port takes one external
   resource for each file the code was made from, as an operator can say today.
5. The graph has no cycle: an edit that would make an operation read anything made from its own results is refused.
6. Each node keeps its place, so that everyone sees the same picture and a change moves nothing else. A node that is
   added is placed beside what it reads: an operation to the right of all of it.
7. The notes (today's comment boxes) and the workflow's settings stay as they are.

### In The Contract

The shape is `WorkflowContent` in `api/workflow.tsp`, and every service takes its types from what is generated from
it. Each id is unique in the content.

| Field | Each holds |
|---|---|
| `versions` | `id`, the dataset's or the model's `rid`, the version's `vno`, `position` |
| `externalResources` | `id`, the resource's `rid`, its `name` when it was put on, the `revision`, `position` |
| `results` | `id`, the `operation` and the output `port` that make it (its "makes" edge), whether it is `kept`, `position` |
| `resultVersions` | `id`, the kept result's `rid`, the version's `vno`, `position` (from step 3) |
| `operations` | `id`, `operatorType`, `operatorVersion`, `name`, `settings`, `inputPorts`, `outputPorts`, `disabled`, `position` |
| `reads` | `id`, the `resource`, the `operation` and the `port` it is read into, the `file` read, the code's `symbol` |
| `notes` | `id`, `comments`, `position` |
| `settings` | `dataTransferBatchSize`, `executionMode` |

A read names its port as the operation has it: a data port by its id (`input-0`), a setting by `setting:<key>`
(`setting:fileName`), a UDF parameter by `parameter:<name>`, and the code by `code`. Every file an operation reads
comes through a read of a version: a setting that names a file or a version (`fileName`, `datasetVersionPath`), and a
UDF parameter that takes a version, hold no value of their own. The compiler fills each in from the read into it, and
refuses an operation where one holds a value.

### An Example

```
( NHANES 2017-18 v1 ) ──reads exam.csv──▶ [ CSV File Scan ] ──makes──▶ ▭ 5,265 rows ──reads──▶ [ Python UDF ] ──makes──▶ ▭ 5,265 rows
( CKD-EPI eGFR v1 ) ──reads───────────────────────────────────────────────────────────────▶ [ Python UDF ]   (its model parameter)
```

### What Becomes What

| Today's workflow | The new workflow |
|---|---|
| An operator | An operation node |
| One output port of an operator | A result node, and the "makes" edge to it |
| A link from operator A to operator B | A "makes" from A to a result, and a "reads" from the result into B's port |
| A dataset path in a scan's settings | A dataset version node, by its `rid` and `vno`, and a "reads" into the scan's file port that names the file |
| A UDF parameter that names a version | The version node, and a "reads" into that parameter's port |
| What an operator says its code came from (`derivedFrom`) | The external resource node, and a "reads" into the operator's code port, naming the path and symbol |
| Whether an operator's result is viewed or reused (`viewResult`, `markedForReuse`) | Whether its result node is kept, or reused (step 3) |
| A resource put on a session's draft (part B's `resources`) | A resource node that nothing reads yet |
| `operatorPositions`, comment boxes, settings | Each node's place, notes, settings |

### Loops

Loop Start and Loop End stay operations, and the body between them is drawn as any other part of the graph. The loop's
way back from Loop End to Loop Start is the engine's own and is not an edge, so the graph stays acyclic. A result
inside the body is drawn as a result, but each iteration replaces the last, and it is never kept: it does not become a
resource in step 3. Loop End's result, which gathers every iteration, is the loop's result, and it can be kept.

## The Compiler

The engine's plan (`LogicalPlanPojo`, operators and links) stays as it is, inside the server. One compiler, in
`common/workflow-compiler`, turns a workflow into that plan, and only it knows both shapes:

| In the workflow | In the plan |
|---|---|
| An operation | A logical operator with the same id, its settings, and the settings its setting ports' reads fill: a version's path and file into a scan's file, a version into a UDF parameter |
| A result that an operation reads through a data port | A link from the maker's output port to the reader's input port |
| A kept result | Its maker's output is viewed (`opsToViewResult`) |
| A run up to one result | The plan of the result's maker and the operations it reads from (`WorkflowToPlan.upstreamOf`), which views the target's result and each of theirs that is kept |
| A read of an external resource | Nothing: it says where code came from, and step 4 records it |
| From step 3, a read of a kept result | A read of the stored result |

The compiler is `WorkflowToPlan` in `common/workflow-compiler`; `WorkflowGraph` beside it reads the content as a graph,
checks the rules and refuses a workflow that breaks one, naming the node or edge, and a cycle of reads anywhere in the
workflow, whatever the target. A run then makes operators only for the target's maker and what it reads, so an operation
the run does not need, such as one that reads a version the person may not read, does not refuse it. A version is named
by its ids, so a rename breaks no workflow and no owner's email is copied into one: the compiler finds the path its
operators take (`/dataset/<owner's email>/<name>/<version>`) for whoever compiles (`VersionPathResolver`,
`FileResolver.versionPathsFor`), and refuses a read of a version that does not exist or that the person may not read,
naming the read. An operation's settings are read as the compiling service read an operator before: a setting the
operator does not have is left out. The compiling service takes a workflow wherever it took a plan, and its compile for
the editor (`POST /compile`, `WorkflowToPlan.forEditing`) answers the columns of each result (`resultSchemas`), and why
each operation that does not compile does not (`operatorErrors`); the rest is compiled. The engine, its scheduler and
their tests do not move. The React app and the agent service build no plans.

## How A Run Is Asked For

The app and the agent ask the same way: they send the workflow as it stands in the room, with its settings, and the
target, which is the id of one result node, or none for the whole workflow (`CreateExecutionRequest`: `workflow`,
`target`). The request goes where a plan went: to the Dashboard Service, which creates the execution
(`POST /api/executions`). The person asking must be able to execute the workflow. The Dashboard reads nothing of the
workflow: it has the compiling service compile it with the one compiler for that person (`POST /compile/run`), has the
file service attach the files it reads, and hands the plan to the computing unit, which runs it as it ran a plan
before. A workflow the compiling service refuses, for its shape, its settings (a batch size below 1) or an
operation's errors, closes the execution as failed. What comes back over the unit's socket is what comes back today,
by operation; the app finds each result through the result nodes. Until part (b), the agent executes some operators
by disabling every operation they do not read from, and keeping the result of each one it executes.

The document travels with the request because what runs is then what the person sees, edits not yet saved included,
and no service has to read the room.

## The Record Of What Ran

What ran must be shown as it was, unsaved edits included, so the document a run sends is kept. From step 4 the
Dashboard keeps it as a version of the workflow, unless the newest version already holds it, and the execution's
record points to that version (`workflow_executions.vid`, which today names the newest saved version, whatever
ran); the workflow's own content, which the room saves, is not changed by a run. A version therefore holds a whole
document from step 2 on, rather than the patch back from the next one, so that a run's document can be one without
being the newest. Step 2 makes the request carry the document; step 4 keeps it.

## Step 1: Back To Workflows

1. The session kind goes everywhere: the DDL value, the catalog's sessions and their routes in the contract, the
   generated clients, the app's sessions list, page and sidebar entry, the Dashboard Service's documents that took a
   session's id, part A's corrections for the quota, the hub and public sharing, a session on a lineage, what was made
   in a session, and the chat links to a session.
2. The workflow page becomes what the session page was: what is on it listed on the left (resources and results), the
   graph in the middle, the chat on the right, the people on top, and settings and code in the editor's own panels.
   Putting a resource on it, adding an operation from the graph, executing up to a result, the code panel, the failed
   states, the readable first view and the panels that fold come over from the session page. It still edits today's
   document; step 2 replaces that.
3. The Angular app (`frontend/`) goes, with everything that builds, starts or documents it: its stage in
   `bin/dockerfiles/texera-web-application.dockerfile` (the image still builds), `.github/workflows/build.yml`'s jobs
   for it, `bin/local-dev/` and its tests, and `docs/contribution-guidelines`.
4. The test stack is rebuilt from this branch with a new database, and the demos are loaded again.

### What Step 1 Built

| Piece | Where |
|---|---|
| A workflow's page opens on its graph: what is on it on the left, the chat on the right, the people on top; settings and code in the editor's own panels | `frontend-react/src/features/workflow/components/workflow-editor.tsx`, with `PutResource` and `AddOperation` beside it |
| The operators, until step 2, behind the toolbar's "Operators" switch | the same file (`canvasView`) |
| No SESSION kind: the DDL, the contract and its clients, the catalog, the Dashboard Service's documents, the app | `sql/texera_ddl.sql`, `api/`, `resource-catalog-service/`, `amber/`, `frontend-react/` |
| No Angular app: the Dashboard Service serves the API alone, and the site's address sends people to `/alpha/` | `TexeraWebApplication.scala`; the test stack's `frontend-react/e2e/stack/nginx.conf`; the chart's `templates/routes.yaml` |
| A new database, with the demos loaded again | the test stack, described in `HANDOVER.md` |

What the Angular app had and the React app does not is listed in `HANDOVER.md`, under this work's section.

## Step 2: The New Workflow

The shape is defined once in the API contract (`api/`), and its generated types are used by the React app, the
shared-editing service, the agent service, the MCP service and the compiler. The room's document has the same shape.
On it: saving, versions (whole documents, whose diff ignores places), copying (new ids for nodes and edges), export and
import, `WorkflowLineage` (reads come from the edges), the hub and the lineage pages; the compiler and running through
it; the new canvas as the only editor, where two people at once add and remove resources, add an operation (what it
reads, the operator, its settings), draw a "reads" from a resource or a result into an operation's port, remove
anything, undo and redo; the agent's tools and prompts on the new shape, with today's names; and the 18 example
workflows and their loaders.

It is built in three parts, each ending with the app working:

| Part | What it ends in |
|---|---|
| (a) | The shape in the contract; the compiler; the compiling service and the Dashboard take a workflow where they took a plan; the app, the shared-editing service and the agent send one, made from the document they still hold |
| (b) | The room holds the new shape, and all that reads or writes it moves with it: the editor (the new canvas alone, which refuses a read that would close a cycle or that a port cannot take), saving, versions, copying, export and import, lineage, the hub, the agent's tools and prompts, the examples and their loaders; the old document and the conversions of part (a) go. With it: a version named by its ids, one generated client in the app, the side panels leaving the graph room, the public copy of a workflow on the new canvas, and `bin/single-node` serving the React app |
| (c) | The end-to-end specs rewritten for the new canvas, and two people building and running the diabetes example on a stack built new |

The agent and the examples read and write the room's document, so they move with it in part (b). Between parts (a)
and (b) the app and the agent turn the document they hold into the new shape where they send it; that conversion
holds no resource nodes and goes with the old document.

### What Step 2 Has Built

| Piece | Where |
|---|---|
| The shape in the contract, and its generated clients: the app's one copy, which the shared editing service reads too | `api/workflow.tsp`, `api/scripts/generate.ts`; `frontend-react/src/lib/contract/gen` |
| The compiler: `WorkflowGraph` reads the content as a graph and checks the rules, `WorkflowToPlan` makes the plan, and a version's path is found from its ids for whoever compiles | `common/workflow-compiler/`; `VersionPathResolver` and `FileResolver.versionPathsFor` in `common/workflow-core/` |
| An execution asked for with the workflow itself, which the compiling service compiles | the Dashboard's `POST /api/executions`, the compiling service's `/compile/run` |
| The side panels run from the area's top to its bottom, and an open card stays behind them, clear of the chat; the graph first shows between them, whole where it can be read so and otherwise from its left end at the size it is read at | `frontend-react/src/components/floating/`, `src/lib/resource-graph/view.ts` |
| `bin/single-node` serves the React app at `/alpha/`, as the chart does, and runs the shared editing service | `bin/single-node/docker-compose.yml`, `envoy.yaml` and `.env` |
| Saved workflows on the new shape: a version is the whole workflow, a copy has new ids, lineage comes from the reads; the compiler refuses a path held in a setting | `WorkflowContents` and `WorkflowLineage` in `common/resource/`, `WorkflowVersionResource`, `WorkflowToPlan.heldValueProblem` |
| The new canvas as the only editor: two people at once put on resources, add operations, draw a read into a port, remove anything, undo and redo; a version, a step of a chat and a public workflow are shown on it to read | `frontend-react/src/features/workflow/`, `src/features/resource-graph/` |
| The rules checked where a change is made, as the compiler checks them: the room takes back the part of a change that breaks one and tells its maker why, and the canvas offers no read that a port cannot take or that would close a cycle | `frontend-react/src/lib/workflow/rules.ts` and `document.ts`, `src/lib/resource-graph/edit.ts`, `frontend-react/shared-editing-service/` |
| A run compiles only what it needs, and the editor's compile names why each operation it cannot compile cannot | `WorkflowToPlan.make` and `forEditing` |
| A version is never changed once written, and a save that only moves nodes, or holds them in another order, makes none | `WorkflowVersionResource`, `WorkflowContents.sameButPlaces` |
| The agent's tools and prompts on the new shape, with today's names | `agent-service/src/agent/tools/`, `agent-service/src/agent/prompts.ts` |
| The examples and their loaders on the new shape | `bin/texera-2-0/examples/` |
| The end-to-end tests on the new canvas, which they use as a person does, and the demos, among them two people building and running the diabetes example | `frontend-react/e2e/`, its page object `e2e/support/apps/workflow-editor.ts` |

Left to step 3: the engine's live updates of a result read only an operation's first output (`ExecutionResultService`),
so the tile of an operation's second result shows the first one's rows. A result that is a resource of its own keeps
them apart.

## Step 3: A Result Is A Resource

A result a workflow keeps becomes a resource of the catalog, as a dataset is: it has versions, it stays, other people
and other workflows read it, and a run reads it instead of computing it again.

1. **Keeping.** A result made on a workflow is kept when its node says so (`kept`), which whoever may edit the workflow
   sets from the result's card. A kept result is a resource of the kind RESULT, made by the first run that computes it:
   it is named after its operation (and its output, for an operation with several), it is owned by whoever asked for
   that run, and it belongs to its workflow and its node. Taking `kept` off makes no more versions; the resource stays.
2. **Versions.** A version is what one run computed: its table, its rows and its columns, the run, who asked for it and
   when. A run makes a new version when no version has the key of the result's port, which is the hash of its operation
   and of everything upstream of it, with the files they read (`KeptResults.keysOf`). So changing the operation, or
   anything upstream of it, makes the next run's result a new version, and the old versions stay. A run whose key a
   version has reads that version, and makes none. A plan with a loop has no keys, so each of its runs makes a new
   version of a result it keeps. A version never changes, and nothing expires it.
3. **Who may read it.** Its owner, and whoever may read the workflow it is kept in and every resource its versions were
   made from: the versions of datasets and models and the external resources read upstream of it, and, for a version of
   a kept result read upstream, what that one was made from. The workflow counts as one of them, since its operations
   are how the result was made; without it, a result whose operations read nothing would be anyone's to read. A result
   is not shared or made public on its own, since that would show what its sources hold to people who may not read them.
4. **Reuse.** In place of computing a port, a run reads a version of a result the workflow keeps that has the port's
   key, whoever made it: whoever runs the workflow may read every source of such a version. As before, it also reads a
   result of the person's own earlier run that is not kept. Such a result stays the run's: the person's next run
   replaces it, and it is dropped a day after its run ended. A table is dropped only once no run and no version names
   it.
5. **In another workflow.** A version of a kept result is put on any workflow as a node of its own (`resultVersions`),
   and read into a data port as a result made on the workflow is. The compiler makes that read an operator that reads
   the version's table (`ResultScanSourceOpDesc`), with its columns, found for whoever compiles, and refuses a version
   that does not exist or that the person may not read, naming the read. The Dashboard lets the run's computing unit
   read the tables those operators name.
6. **Operations a run skips.** An operation a run does not execute, because the run reads saved results in its place
   or after it, stands reused: the engine says so (`reusedFromCache`), and its record gives it no worker. Its results
   say the rows of a saved result of it that the run reads, and otherwise that the operation was reused. A result
   never shows 0 rows because its operation did not run.
7. **Each output its own.** The engine's live updates name the output port, so an operation with two outputs shows
   each result's own rows.

On the canvas, a result's card has Keep. A kept result shows its version on its tile, and its card lists its
versions, newest first, with who asked for each, when, and how many rows it holds, and shows the rows of any of them.
The resources dialog has a Results tab, in which a kept result opens its versions, as a dataset does, and one of them
is put on. The list on the left shows the versions of results a workflow reads among its resources.

| Piece | Where |
|---|---|
| The kind, its versions and what they were made from | `RESULT` in `resource_kind_enum`; the tables `result`, `result_version` and `result_source` in `sql/texera_ddl.sql` |
| Who may read a result | `ResourceAccess` in `common/resource` |
| The kind in the contract, and a version of a result on a workflow | `result` in `api/catalog/core.tsp`; `ResultVersionNode` in `api/workflow.tsp` |
| Versions made, reused and kept from being dropped | `KeptResults`, `ExecutionCloser` and `ExecutionExpiry` in the Dashboard Service |
| A version's rows | the result service, `GET /api/results/kept/<rid>/versions/<vno>/pages` |
| A read of a version of a result | `WorkflowToPlan`, `ResultScanSourceOpDesc` |

It is built in three parts, each ending with the app working:

| Part | What it ends in |
|---|---|
| (a) | The kind, its versions and who may read it; the Dashboard makes versions and keeps their tables, and runs reuse them; the result service reads a version's rows |
| (b) | A version of a kept result read on another workflow: the node, the room's rules, the compiler's read of the stored result, the canvas and the dialog's Results tab |
| (c) | Keep and the versions on the card; the rows of operations a run skips; each output its own; the end-to-end tests, and the stack built anew |

A version is made when the service closes the execution that computed it, which it does up to half a minute after the
execution ends (`execution-closing.interval-seconds`): the page asks again then, and the tile and the card show it. The
tile shows the version that holds the rows it shows, under the key the output has now, which the Dashboard tells with
the saved results (`KeptResults.versionsWith`): a result whose operation changed since the execution shows none. Where no
version holds the rows shown, the card offers them first, as "Shown on the canvas"; where nothing is shown, it shows the
newest version.

### What Step 3 Has Built

| Piece | Where |
|---|---|
| A result a workflow keeps is a resource of the kind RESULT, with its versions, what each was made from, and who may read it | `result`, `result_version` and `result_source` in `sql/texera_ddl.sql`; `Results` and `ResourceAccess` in `common/resource/`; `api/catalog/core.tsp` |
| A run's close adds a version of each result the workflow keeps that no version has the key of, and a run reads a version with the key in place of computing the port, from whatever warehouse holds it; a run of the user's that read one is found again as theirs | `KeptResults`, `ExecutionCloser`, `ExecutionCreator` and `ExecutionCatalogAccess` in the Dashboard Service |
| The results a workflow keeps, each with its versions, and a page of a version, for whoever may read it | `ResultResource` in the result service: `GET /api/results/workflows/<wid>/kept`, `GET /api/results/kept/<rid>/versions/<vno>/pages` |
| A version of a kept result read on another workflow: the node, the plan's kept tables, and the Stored Result operator that reads one | `ResultVersionNode` in `api/workflow.tsp`; `inputResults` in `PhysicalPlan` (format v8); `ResultScanSourceOpDesc` |
| A version put on a workflow from the dialog's Results tab, which an agent then reads as any result there | `put-result.tsx` in `frontend-react/src/features/workflow/components/`; `edit-reads.ts` in `frontend-react/shared-editing-service/` |
| Each output's own rows: the engine's live updates name the port | `ExecutionResultService`, `WebResultUpdateEvent`; `resultOf` in `frontend-react/src/lib/execution/client.ts` |
| An operation a run skips says it was reused, never 0 rows | `reusedFromCache` in the engine's statistics; `standingWords` in `frontend-react/src/features/resource-graph/result-words.ts` |
| Keep on a result's card; its version on its tile; its versions on its card, newest first, with the rows of any | `KeepSwitch` in `graph-nodes.tsx` and the canvas's `keeping`; `SavedOperatorResult.version`; `ResultVersions` and `result-pages.tsx` in `frontend-react/src/features/execution/components/` |
| The end-to-end test: Keep from the card, a version for each change, the versions on the card, a run that reads an older version and adds none, and another workflow that reads one | `frontend-react/e2e/workflow/kept-results.spec.ts` |

## Step 4: An Operation Is A Record

Each run writes, for each operation it has, a record in the catalog: what the operation read and made, with their
versions; how, which is the operator with its settings and code, the environment it ran in and the computing unit;
and who asked for the run (a person, or the agent for a person, with the chat message), and who approved it.

1. **What ran is a version.** The document a run sends is kept as a version of the workflow, unless the newest version
   holds it already but for the places of its nodes, and the execution names that version (`workflow_executions.vid`).
   So an operation's operator, settings and code, as they ran, are its node in that version, and what it read are that
   version's reads, which `lineage` lists by version.
2. **An operation's record.** When the Dashboard creates an execution, it writes a row for each operation of the plan
   (`operator_executions`), saying whether the run executes it or reads saved results in its place. An operation the
   plan does not have, being outside what a run up to one result needs, has no row: the run did not touch it. When it
   closes the execution, it writes how each operation ended: completed, failed with the error the engine gave it, or
   stopped. It writes them with the close itself, and just before it counts the rows of the results the run keeps and
   makes the versions of those its workflow keeps, so that no one reads a run as ended without how its operations
   ended or how many rows they made. The rest of the record is where it is kept already:

   | Part of the record | Where |
   |---|---|
   | The operation as it ran: operator, its version, name, settings and code | its node in the version the execution names |
   | What it read of resources: a version of a dataset or a model with the file, an external resource at a revision, a version of a kept result | the version's reads, and `lineage` |
   | What it read of results made on the workflow, and where their rows came from in this run: computed by it, reused from an earlier run, or a version of a kept result | the maker's port in `operator_port_executions` (`reused_from`), and `result_version` |
   | What it made: each output's result, how many rows, and the version of a kept result it became | its ports in `operator_port_executions`, and `result_version`, which keeps the rows once a later run by the same person takes the port's place |
   | Where it ran: the environment and its build, and the computing unit | `execution_environment`, and the execution's unit |
   | Whether it ran or was reused, and how it ended | `operator_executions` |
   | Who asked, who approved, and the chat message | the execution: `uid`, `approver_uid`, and the message by `cid` and `message_seq` |

3. **Who asked.** A person asks for a run from the app. The agent asks for one in a chat, for the person whose message
   it answers, and the request names that message: the chat and the message's place in it. The Dashboard records it
   when that person may write in the chat and the message is theirs. An agent outside Texera asks through the Texera
   MCP Server with a person's token, and is recorded by its name beside that person (step 5).
4. **Who approved.** In manual mode a run that an agent asks for waits until a person approves it, and whoever does is
   recorded with the run (step 5). A run an agent asks for in auto mode was approved by no one, and a person's own run
   needs no approval.
5. **Where it shows.** The catalog answers an operation's records, newest first (`listOperatorExecutions`,
   `GET /api/v1/workflows/{rid}/operators/{operatorId}/executions`), and the history of what one made
   (`getOperatorExecutionHistory`, `GET /api/v1/workflows/{rid}/executions/{eid}/operators/{operatorId}/history`), each
   record an `OperatorExecution`. A history is walked by the catalog, each record before those of what it read, up to
   200 of them. Whoever created a run reads its records, and so does whoever owns the workflow or was given it; seeing a
   public workflow is not enough, since a record names what a run read from private datasets. Within a record, the
   words of the chat message reach only whoever may read the chat, a resource's name only whoever may read the
   resource, and the unit only whoever may see it. On the canvas, an operation's card lists its runs, each with who
   asked, who approved, when and how it ended, and one opens to what it read and made, its settings and code as they
   ran, the environment and the unit. A result's card has its history: the record of the run that made the rows shown,
   and from each result it read, the record of the run that made that one, back to the versions of datasets and models
   it began from, run by run.
6. **The lineage pages** are built from the records: an arrow is executed when a shown execution recorded an
   operation it joins as completed, computed or reused, or as failed; the names and what feeds what are those of the
   version that ran; and each execution says who asked and who approved. A read of a version of a kept result is a row
   of `lineage` too, so a result's sources show on its lineage, drawn as the canvas draws a kept result. A result on a
   lineage page opens its history beside the graph.
7. **What a run makes** records the workflow it was made in and the chat message that asked for it: a version of a
   kept result names the run that made it (`result_version.eid`), and the run names its version of the workflow and
   its message. The version's card says so.

| Piece | Where |
|---|---|
| What ran is a version | `WorkflowVersionResource`, `ExecutionCreator` |
| The record of each operation of a run, and who asked and approved | `operator_executions` and `workflow_executions` in `sql/texera_ddl.sql`; `ExecutionCreator` and `ExecutionCloser` |
| A run an agent asks for names the message it answers | the `Texera-Conversation` and `Texera-Message` headers of `execute_workflow` (step 5) |
| An operation's records | the contract (`api/catalog/`) and the catalog's routes |
| An operation's runs on its card, and a result's history | `frontend-react/src/features/` |

It is built in three parts, each ending with the app working:

| Part | What it ends in |
|---|---|
| (a) | What ran is a version; the record of each operation, and who asked and approved, written as runs are created and closed; the agent asks before it executes in manual mode and names the message it answers |
| (b) | The records in the contract and served by the catalog; an operation's runs on its card; a result's history, run by run |
| (c) | The lineage pages built from the records; the end-to-end tests, and the stack built anew |

### What Step 4 Has Built

| Piece | Where |
|---|---|
| Every run keeps the document it ran as a version, which the execution names | `WorkflowVersionResource`, `ExecutionCreator` in the Dashboard Service |
| A row for each operation of a run's plan, written as the run is created, with how it ended written with the close; a log row names the operator each error came from | `operator_executions` in `sql/texera_ddl.sql`; `OperatorExecutions`, `ExecutionCreator`, `ExecutionCloser` and `ExecutionRecords` in the Dashboard Service; `operatorErrors` in `ExecutionLogStore` |
| Who asked and who approved: a run names the chat message it answers, which the Dashboard checks, and whoever approved it | `cid`, `message_seq` and `approver_uid` of `workflow_executions`; `agent.askedIn` of the execution request, and since step 5 its approval |
| An operation's records and the history of what one made, for whoever may read them | `OperatorExecution` in `api/catalog/operator-executions.tsp`; `OperatorExecutions` in `resource-catalog-service/` |
| An operation's card lists its executions, and one opens to all it recorded; a result's card, and each version on it, has its history | `operator-executions.tsx`, `result-history.tsx` and `result-versions.tsx` in `frontend-react/src/features/execution/components/` |
| A lineage built from the records: executed as they say, named as the version that ran named it, who asked and who approved, the versions of kept results a workflow reads, and among an execution's results the versions it made | `Lineages` in `resource-catalog-service/`; `WorkflowLineage` in `common/resource/`; `api/catalog/lineage.tsp`; `frontend-react/src/features/lineage/` |
| A result on a lineage page opens its history beside the graph | `lineage-result-history.tsx` in `frontend-react/src/app/`, and the lineage routes |
| The end-to-end tests: an operation's records, a result's history and the lineage's, and a run the agent asks for in manual mode with who approved it | `frontend-react/e2e/workflow/operation-records.spec.ts` |

## Step 5: Agents Through The Contract

An agent works on a workflow as a person does: in its room, through the routes of the contract. Its edits are drafts
that everyone there sees at once, and a run it asks for waits until a person approves it. The app's own agent and an
agent outside Texera use the same tools and keep the same rules.

1. **One definition.** The contract has the routes of a workflow's graph and of its executions
   (`api/catalog/kinds/workflow.tsp`, `execution.tsp`), and each is one MCP tool by its `x-mcp`, so REST and MCP
   cannot differ:

   | Route | Tool | What it does |
   |---|---|---|
   | `GET /workflows/{rid}/graph` | `get_workflow` | the operations, what each reads and makes, the columns, and what is wrong with it |
   | `PATCH /workflows/{rid}/graph` | `edit_workflow` | one batch: operations to write, new or there already, each with what it reads, and what to delete |
   | `GET /operator-types` | `list_operator_types` | the types an operation can have |
   | `GET /operator-schemas` | `get_operator_schemas` | the settings and the ports of the types asked for |
   | `POST /workflows/{rid}/executions` | `execute_workflow` | executes the workflow, or what one result needs, on a computing unit, and waits a while for it |
   | `GET /workflows/{rid}/executions/{eid}` | `get_execution` | how an execution stands or ended, operation by operation, with each error |
   | `GET /workflows/{rid}/executions/{eid}/results/{result}` | `read_execution_result` | the rows of one result |
   | the two of step 4 | `list_operator_executions`, `get_operator_execution_history` | an operation's records, and what a result was made from |

   An operation is read in the shape it is written in: its type, name and settings, and its reads by port, each naming
   a result, a version by `rid` and `vno`, or an external resource by `rid`. A result says its columns, and the
   caller's newest execution that still holds for it. An edit is answered with the operations as they now stand,
   compiled, what it took off, and the version it became; it executes nothing.
2. **The room does the work.** The catalog checks the caller, and that a request is written as the contract says, and
   hands these routes to the shared editing service, as it does those of executions, because that service has the
   workflow as it is being edited. A batch is checked there as a whole and made in one change, with the app's own
   library: what the editor calls a mistake is one for an agent, and a refusal names every mistake of the batch. A body
   of another shape is refused with where in it the mistake is and what belongs there. An operation left without a
   setting or a read it needs is no mistake, as it is none for a person: its problem says what it lacks. What a batch
   names in the catalog is looked up first, so nothing can change between the check and the change. A change that was
   made is never answered as an error.
3. **The app's agent uses the same tools**, as the Texera MCP Server lists them. The agent service keeps the chats, the
   loop with the model, the skills, and its tools for units, datasets and sharing, and the one that starts a chat's
   workflow, which it offers while the chat has none. Its other workflow tools are gone, with its copy of the workflow,
   its compiling and its results, and so is the agents API only the Angular app called. The chat names an operation by
   what the tools' answers call it, never by its id.
4. **Approval is on runs.** An edit asks for nothing. A run that an agent asks for in manual mode is an execution that
   waits: a row of `workflow_executions` with its version kept, so that what is approved is what runs, whatever is
   edited meanwhile. Its state is `waiting`. Whoever may change the workflow, or the person it is asked for, approves
   or declines it, with their own sign-in, at a route of the Dashboard that is not in the contract, so no agent has a
   tool for it. Approved, the run is created as the person the agent works for, on the unit it named, and records who
   approved it. Declined, it is closed as stopped and says by whom. An agent has one run waiting on a workflow for a
   person: a newer one takes its place, and one that nobody answers is closed after a day. In auto mode a run starts at
   once, approved by no one.
5. **Where a run is approved.** The workflow's page shows it over the canvas to everyone who has the page open, with
   who asks, for whom, up to which result and on which unit; the chat it was asked in shows it too. The room tells the
   open pages that a run waits, and they ask the Dashboard for it. Approved, it shows live on the page of whoever may
   use its unit, which is everyone on the workflow where all units are one engine, as in Docker Compose. Everyone has it
   in the list of executions, with who approved it, and its results are the person's it was asked for.
6. **Who the agent is.** A request says so in headers, which are never arguments of a tool: `Texera-Agent`, its name;
   `Texera-Agent-Mode`, `auto` or `manual`, and manual when left out; and `Texera-Conversation` with `Texera-Message`,
   the message it answers. The MCP server passes them on, and names an agent by what its client called itself when it
   connected. The execution records the agent beside the person it works for, and so do its operations' records and the
   lineage. Without `Texera-Agent` a request is a person's own. So approval is a rule that agents are held to and not a
   lock: whoever holds a person's token can ask as that person.
7. **An agent is seen.** Each agent that calls on a workflow is in its room, by its name and whom it works for, with
   the operations it last wrote selected, and leaves two minutes after its last call. It has no pointer: one would lie
   on a result for as long as it stays. Two agents are two collaborators, and a person can follow either. The canvas
   follows the person's own agent, the app's or one outside, once it has written something, and until the person goes
   their own way.
8. **A run an agent asks for ends at the first error.** When an operator raises an error the engine pauses the run, so
   that a person can change the operator and go on. An agent has nothing to go on with, so its plan says that the run
   fails there (`failsOnOperatorError`, plan format v9), and the execution tells the operator's error, with the
   traceback of Python code.
9. **The demo is one workflow.** The diabetes demo runs from finding the data to an outside agent's chart in one
   workflow: the agent builds, a person approves the run, a second person joins and changes it, a file is brought in,
   an agent outside Texera adds to it over MCP, and the result's history says who did what.

It was built in six parts, each ending with the app working:

| Part | What it ends in |
|---|---|
| (a) | A run that waits, and who may approve it, in the Dashboard |
| (b) | The workflow tools in the contract, done in the room, and the MCP server says which agent calls |
| (c) | Approval over the canvas and in the chat |
| (d) | The app's agent uses the contract's tools, and its own are gone |
| (e) | An outside agent over MCP: named, seen, followed, its edits live and its runs approved |
| (f) | The diabetes demo in one workflow; the end-to-end tests, and the stack built anew |

### What Step 5 Has Built

| Piece | Where |
|---|---|
| A run that waits for a person: asked for, approved or declined, replaced by a newer one, and closed after a day | `agent`, `target` and `awaits_approval` of `workflow_executions` in `sql/texera_ddl.sql`; `ExecutionApprovals`, `ExecutionCreator` and `ExecutionCloser` in the Dashboard Service; `POST /api/executions/{eid}/approval` |
| The routes and the tools, one definition | `api/catalog/kinds/workflow.tsp` and `execution.tsp`; `SharedEditingResource` in `resource-catalog-service/` |
| A body of another shape refused in words, on every route of the contract | `BodyInterceptor` and `CatalogJson` there |
| A workflow's graph read, and changed by a batch, in its room | `graph-api.ts`, `workflow-graph.ts` and `edit.ts` with its steps `edit-*.ts` in `frontend-react/shared-editing-service/` |
| Its executions asked for, told and read, with what each operation did | `execution-api.ts` and `executions.ts` there |
| The agents at work, in the rooms | `agents.ts` there; `presence.ts` in `frontend-react/src/lib/workflow/` |
| Who calls: the name an MCP client gives, the mode and the message, passed on | `caller.ts` in `mcp-service/`; `mcp-service/README.md`, "An Agent Outside Texera" |
| The approval over the canvas and in the chat, one card for both; who approved, in the list of executions | `execution-approval.tsx`, `use-agent-executions.ts` and `execution-history.tsx` in `frontend-react/src/features/execution/`; `approval-card.tsx` in `src/components/feedback/` |
| An agent named with whom it works for, and the canvas that follows the person's own | `use-following.ts` in `frontend-react/src/features/workflow/` |
| The app's agent on the same tools | `agent-tools.ts` in `agent-service/src/agent/tools/`; `texera-mcp.ts` in `agent-service/src/mcp/` |
| A run that fails at an operator's error, and the error with its traceback | `failsOnOperatorError` in `ExecutionPlan`; `WorkflowExecutionService`, `ExecutionConsoleService` and `ErrorUtils` |
| The end-to-end tests: an agent outside Texera that edits and has its run approved, the app's agent in manual mode, and the demo from end to end | `outside-agent.spec.ts` and `operation-records.spec.ts` in `frontend-react/e2e/workflow/`; `diabetes-demo.spec.ts` in `frontend-react/e2e/ai/` |

## What Is Removed

| Step | What goes |
|---|---|
| 1 | The SESSION kind and all that serves it; the Angular app and what builds, starts and documents it; the stack's old database |
| 2 | The old document (operators, links, `operatorPositions`, part B's `resources`); `lib/workflow/plan.ts` and the agent service's plan building; the operator canvas and the Operators/Resources switch; the old examples; a version's path written by the app (`ResourceChip`, `lib/resource-path.ts`); a version's importance and the newest version rewritten by a move; `fast-json-patch` and `zjsonpatch`; the route that told who owns each dataset a workflow reads; `LogicalPlanPojo.upstreamOf` |
| 3 | A kept result's expiry after a day (a result that is not kept still goes a day after its run); "0 rows" on an operation a run skips; the first output's rows shown for every output; the column statistics the live result updates carried, which only the Angular app read |
| 4 | A lineage's guess of what ran from the results an execution kept, and its names and what feeds what from the workflow as it is now |
| 5 | The agent service's own workflow tools, with its copy of the workflow, its layout, its checks, its compiling and its results; its approval of edits; the agents API and the operator recommender, which only the Angular app called; the rooms' own API for an agent (`room-api.ts`); a computing unit's route that executed a workflow and waited for it (`SyncExecutionResource`); `approverUid` of the execution request |

## Where This Comes From

Stage 1 drew any workflow as a graph of resources behind an Operators/Resources switch; that canvas is the base of the
new editor. Stage 2 built a session kind, a page for it and its chat (design note `design/session.md`, now this note);
step 1 removes the kind and keeps the page's pieces on the workflow page. Two questions of how things look are the
user's and stay as they are: whether a plain load is drawn folded into its resource, and whether an operation is a
round mark or a labelled pill.
