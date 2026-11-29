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

# Texera 2.0 Working Branch: Handover

Branch `feat/texera-2-0`, on the fork `bobbai00/texera`. First handed over on November 25, 2026, and brought up to
date on November 29, 2026. Everything below is either in the branch or listed under What Is Left.

## What This Branch Is

1. Purpose: The working branch for Texera 2.0: a chat-centric Texera on one unified resource model, with the
   self-contained Amber engine. Each stage is meant to land on apache/texera later as small PRs under #9483, #9453
   and #5011.
2. Design of record: "Texera 2.0: Design And Plan" (https://claude.ai/artifact/PwbLuVQquDnKjfKcBk23xT, private to its
   author's account). Part 1 is the agent data model, Part 2 the services, Part 3 the Amber engine, Part 4 the
   interface; then the plan in six stages and ten open questions.
3. Base: the self-contained engine branch (local branch `claude/amber-engine-cleanup-review-8bf782`, tip
   `736a3fbfc`), not apache main. Apache main comes in only through the engine branch, which merges it. The engine
   branch's commits are on no remote but this branch.
4. Never merged: the Texera 2.0 prototype (branch `texera-2-0`, 549 conflicting paths). A stage copies the prototype's
   folders by path when it needs them, such as its contract in `api/`.

## Commits

| Commit | What it holds |
| --- | --- |
| `736a3fbfc` and before | The engine branch: one request creates an execution, the engine holds no metadata and checks no token, Envoy is the gateway in Docker and Kubernetes, and each execution gets a namespace and a catalog token |
| `a3b05cdb2` | The React app (`frontend-react/`, from `test/frontend-react-skeleton` at `4c7e75520`) merged |
| `1af562a04` | The React app starts and controls executions through the engine branch's API |
| `f9c98dc43` | The canvas: operator cards, editing in the card, holds, and lineage chips |
| `e351bbec9` | Follow-ups from the review of the stories, the docs and the end-to-end page object, and this handover |
| `bc2f85fc5` | The end-to-end tests on a stack of the branch's own images, behind its Envoy gateway; the execution history asks again while an execution in it is open |
| `0596837c5` | A room of the shared editing service that nobody changed is no longer saved when it is let go |
| `c4ea4b4e9` | Every service single-node runs by default in the test stack; end-to-end tests of the agent and of the notebook migration tool with a real model |
| `b36a0bc8f` | The shared editing service's rooms API: someone who is not in a room, such as the agent, reads it and changes it over HTTP |
| `e8ae9623e` | The agent service: a chat a workflow's people share, the agent editing in the workflow's room, datasets, models and files, and tools from MCP servers |
| `b32b1b337` | The Bio MCP service (`bio-mcp-service/`), from the prototype |
| `fc49c77ee` | The React editor's Agent panel: the chat, cards of datasets and models, files brought to the chat, questions, and the canvas following the agent |
| `f16ac687f` | The prototype's diabetes demo: its data scripts, its end-to-end test as the Playwright project `demo`, and the test stack's stronger model and Bio MCP service |
| `b376ac928` | This handover and the React app's README, brought up to the agent |
| `39d3e6a6a` | A workflow opened after its unit let go of the execution shows the user's last execution, from the services' record |
| The newest commit | This handover, brought up to date |

## Where The Plan Stands

1. Branch: Done. The React app's checks pass on the branch, and its end-to-end tests pass on a stack of the branch's
   own images: 37 of 37 on November 29, 2026, in one run of `yarn test:e2e` (15.7 minutes), with every service
   single-node runs by default. Among them are executing, pausing, resuming and stopping through the Envoy gateway, the agent building,
   changing and executing workflows with a real model, the notebook migration tool, and the diabetes demo in two
   browsers. The engine harness's own scenarios have not been run on the branch.
2. Contract and sign-in: Not started. It waits for open questions 1 (Scala or Go for the catalog), 4 (ids on the
   wire) and 6 (accounts into Keycloak).
3. Catalog: Not started.
4. Executions in the catalog: Not started.
5. Agent: The experience is built on the agent service as it is, ahead of the plan's data model: see
   [The Agent In The Workflow Editor](#the-agent-in-the-workflow-editor). Not started: the conversation, skill, MCP
   server and credential kinds, the Texera MCP Server, the Agent Service on them, and OpenBao. Until then a chat lives
   in the agent service's memory, and the MCP servers are a setting of the deployment.
6. Chat-centric interface: The canvas part is built (`f9c98dc43`), and the chat is in the workflow editor. The chat on
   every other page, the home page as a chat, and the Lineage tab of each resource page are not.

## The Canvas

What Part 4 of the design asks of the canvas, built in `frontend-react/`:

1. Card: An operator is a card in the prototype's look: its picture, its name, its settings in one line (or every
   setting on a line of its own, as the viewer chooses), a status row such as "Completed 5,265 → 3 rows", and three
   buttons: the eye keeps its result, play executes the workflow up to it, the pencil opens it.
2. Editing in the card: The settings are edited inside the card, which grows wider and makes room below it while it
   is open. The floating Properties panel is gone, on the hub too.
3. Holds: A card someone else has open says "Grace is editing". Until she is done, it opens here only to read, and the
   menu and the keys leave it as it is. Its code stays shared text that everyone can type in.
4. Lineage chips: Above an operator are chips of the dataset and model versions it reads, each with a popover of what
   the backend says of it and a link to its page. Below it are chips of the results the execution on screen kept,
   which open in the Execution panel.

Where the code is:

| Concern | Files |
| --- | --- |
| The card and its buttons | `src/features/workflow/components/operator-node.tsx`, `card-canvas.ts`, `operator-name.ts`, `use-card-density.ts` |
| Editing in the card | `operator-node.tsx` (`OpenCard`), `operator-properties.tsx`, `workflow-editor.tsx` (`openCard`, `edit()`), `src/features/workflow/keys.ts` |
| Executing up to an operator | `src/features/execution/use-execution-up-to.ts` |
| Holds | `src/lib/workflow/holds.ts`, `src/lib/workflow/room.ts` (`Collaborator.editing`, `WorkflowRoom.edit`, `RoomState.me`) |
| Paths and what an operator reads | `src/lib/resource-path.ts` (mirrors `FileResolver.scala`), `src/lib/workflow/resources.ts` |
| Places of cards and chips | `src/lib/workflow/layout.ts`, `src/lib/workflow/canvas-geometry.ts` |
| Chips | `src/components/resource/resource-chip.tsx`, its lookup in `src/components/resource/api.ts`, `resource-chip-node.tsx`, `result-chip-node.tsx`, `use-chips-shown.ts` |
| Words | `src/lib/workflow/summary.ts` (settings in a line, `valueText`), `src/lib/format.ts` (`formatRows`) |
| Tests and stories | `workflow-canvas.test.tsx`, `src/routes/_signed-in/workflows/$workflowId.test.tsx`, `workflow-canvas.stories.tsx`, `workflow-editor.stories.tsx`, `src/testing/canvas.ts`, `editing.ts`, `stories.ts` |

Choices made while building, which the design leaves open and nobody has confirmed yet:

1. Size: A card is 248 pixels wide (296 open), and arranging puts columns 320 apart and rows 128 apart. A workflow laid
   out for the Angular app's 60-pixel tiles may need "Arrange the operators".
2. Opening: Enter on an operator selects it and opens its card; a double click and the pencil open it; Done, Escape
   and a click on the empty canvas close it. Opening a card, or adding an operator, stops following someone.
3. Panels: The floating details panel keeps "What changed", Comments and Code.
4. Holds: A hold stops changing, never reading. Holds coordinate people in the app only: undo, redo, restoring a
   version, arranging and pasting are not guarded, and the shared editing service does not check them.
5. Viewer choices: "Show every setting on its card" and "Show datasets, models and results" are kept in the browser.
6. Lookup: A chip's popover finds its dataset or model through the dashboard search, by owner and exact name, or the
   public search when signed out.
7. Two existing bugs were fixed on the way: the dataset picker dropped every path segment named "dataset", and a
   second execution could show the first one's result rows.

## The Agent In The Workflow Editor

The prototype's demo (`bin/texera-2-0/examples/diabetes`, with a README of its own) runs in the React app's workflow
editor. What is built:

1. Chat: The editor has an Agent panel. A chat belongs to its workflow: everyone who may open the workflow sees the
   same messages, each under its author's name, and the agent's answer as it arrives. The agent answers one person at
   a time. A chat lives in the agent service's memory.
2. Cards and picks: The agent shows the datasets and models it finds as cards. A card's button puts it with the next
   message, and the agent receives it as a reference with its owner, version and path.
3. Questions: The agent can end an answer on a question whose choices are buttons, such as which computing unit to
   execute on when the person has several.
4. Editing in the room: With `SHARED_EDITING_ENDPOINT` set, the agent reads the workflow from its room on the shared
   editing service before each step and sends what it changed after each. An operator is on everyone's canvas as soon
   as the agent adds it, the agent is among the people on the workflow, and the editor follows it until the viewer
   moves. The room saves the workflow; the agent no longer saves it through the Dashboard Service.
5. Applying a model: The agent reads the model's file with a File Scan and loads it in a two-input Python UDF. The
   canvas shows the dataset's and the model's chips above the scans, and the execution's results below.
6. A file brought to the chat: The paperclip makes the file a dataset of the user's and puts it with the message.
   "Keep it as a dataset called X" renames it, and the workflow reads it by the new name from then on.
7. Tools from outside: The agent has the tools of the MCP servers named in `AGENT_MCP_SERVERS`. `bio-mcp-service/`
   (from the prototype) is one, with searches of PubMed and other biomedical sources.
8. Computing units: The agent executes on a unit of the person it is answering.

Where the code is:

| Concern | Files |
| --- | --- |
| The chat panel | `frontend-react/src/features/agent/` (`protocol.ts`, `chat-client.ts`, `turns.ts`, `use-agent-chat.ts`, `components/`) |
| The panel in the editor, and following the agent | `frontend-react/src/routes/_signed-in/workflows/$workflowId.tsx`, `workflow-editor.tsx` (`agent`, `guide`) |
| A file as a dataset | `frontend-react/src/features/dataset/file-dataset.ts` |
| The rooms' HTTP API | `frontend-react/shared-editing-service/room-api.ts`, `server.ts` (`onRequest`) |
| Applying only what changed | `frontend-react/src/lib/workflow/document.ts` (`applyChanges`) |
| Chats and their socket | `agent-service/src/chat/` (`workflow-chat.ts`, `chat-routes.ts`), `src/types/chat.ts` |
| The agent in a room | `agent-service/src/agent/texera-agent.ts` (`readFromRoom`, `writeToRoom`, `showInRoom`), `src/api/room-api.ts` |
| Datasets, models, files and units | `agent-service/src/api/resource-api.ts`, `src/agent/tools/resource-tools.ts`, `conversation-tools.ts` |
| What the agent is told | `agent-service/src/agent/prompts.ts` (`CONVERSATION_INSTRUCTIONS`), `src/agent/util/context-utils.ts` |
| MCP servers | `agent-service/src/mcp/mcp-tools.ts`, `bio-mcp-service/` |
| The demo's data | `bin/texera-2-0/examples/diabetes/` (`prepare.py`, `load.py`, `README.md`) |
| The test stack | `frontend-react/e2e/stack/compose.yml`, `litellm-config.yaml` |
| End-to-end test | `frontend-react/e2e/ai/diabetes-demo.spec.ts`, `e2e/support/apps/agent-chat.ts` |

Choices made while building, which nobody has confirmed yet:

1. The routes: A workflow's chats are at `/api/agents/workflows/<wid>/chats`, each with a socket. Every call checks
   that the token's user may open the workflow.
2. The rooms' API: `GET /rooms/<wid>`, `POST /rooms/<wid>/changes` with what the agent started from and what it made,
   and `PUT /rooms/<wid>/presence`. The service makes only the difference, so a person's edit to another operator in
   the meantime stays. A change someone may not make is refused, and the agent is told that the workflow was not
   changed.
3. Placing: In a chat the agent places only the operator it adds, one card-sized step from what feeds it, and leaves
   the rest where people put them.
4. Models: The test stack's LiteLLM lists Claude Sonnet 5.5 and Claude Haiku 4.5, and the chat's first message
   chooses between them.
5. The model's file: A model is read as a file, not as a mounted folder, since a unit mounts resources in Kubernetes
   only.

## The Last Execution When A Workflow Is Opened Later

A computing unit holds a workflow's execution only while someone watches it, and for 30 seconds after
(`workflow-state-cleanup-in-seconds`). Before, a workflow opened later showed no execution on its cards. Now:

1. Which execution: Once the unit has said that it holds none, and with no unit, the page shows the last execution of
   the workflow that the user started and that has ended. The result service names it
   (`GET /api/results/workflows/<wid>/latest-execution`).
2. What is shown: How it ended and why (`/api/executions/<eid>/state`), what each operator did
   (`/api/executions/<wid>/stats/<eid>`), and the results it still keeps, with their pages, from the result service
   (`/api/results/executions/<eid>`, `.../operators/<id>/pages`). The Execution panel says "Your last execution" and
   when it ended.
3. Results expire: The Dashboard service drops an execution's results a day after it ended
   (`result-cleanup.ttl-in-seconds`), and as soon as its unit starts a later execution of the workflow. The cards then
   still say what each operator did, and the panel says "None of its results is kept".
4. No flash of an older execution: A unit tells a socket that opens the state of no execution at once, and what it
   holds more than a second later on the test stack, ending with `ClusterStatusUpdateEvent`. The page waits for that
   event before it takes the unit to hold none (`settled` in the client's snapshot). While a socket that opens anew
   is told what the unit holds, what was shown before stays. An engine that did not send the event would never be
   taken to hold none, and no recorded execution would show beside it. The fake backend of the unit tests told a
   socket everything at once, which hid the flash: it can now take as long as a test says (`db.unitReadsMs`).

Where the code is: `frontend-react/src/features/execution/recorded.ts` (the record as a snapshot),
`use-execution.ts` (when it is shown), `api.ts` (the calls), `components/execution-panel.tsx` (the panel reads its
pages from the result service), `src/lib/execution/client.ts` (`settled`), and the fake backend's result routes in
`src/testing/mock-api/execution.ts`. The end-to-end test is `e2e/workflow/last-execution.spec.ts`.

Choices made while building, which nobody has confirmed yet:

1. Whose execution: The user's own, not the workflow's newest. On the demo's shared workflow the newest was Bob's, and
   the result service refused Alice its results (403), while her own were hers to read.
2. A unit can show a result that the record does not list. On the demo's workflow the unit showed four, the model
   file's among them, and the result service listed three. Why was not looked into: my guess is that the engine
   stores the model file to feed the UDF's second input, and the record lists only the results the workflow keeps.
3. An operator that was still at work when a failed or stopped execution was last sampled is shown as the execution
   ended, "Failed" or "Killed".

## How To Run And Check

From `frontend-react/`, with Node 24 and Yarn 4.14.1 through corepack:

```bash
corepack yarn
```

```bash
corepack yarn test && corepack yarn typecheck && corepack yarn lint && corepack yarn format && corepack yarn build
```

```bash
corepack yarn build-storybook && corepack yarn test:stories
```

```bash
corepack yarn storybook
```

On November 29, 2026, with Node 24, 1,135 unit tests pass (`--maxWorkers=3`), and typecheck, lint, format and the
build are clean. The route's tests (`$workflowId.test.tsx`) are sensitive to a busy machine: with other work going
on, one to three of them fail in a full run and pass alone. With `corepack yarn test --maxWorkers=3`, four of five
full runs passed that day, and one failed a single test, which passed on the next run. That test types a name while
offline and expects it on the canvas, and on a busy machine the connection is back before the typing is over. The 29
story tests and the Storybook build were
last run at `e351bbec9`; the agent's panel has no stories. Storybook shows the canvas without a backend: compact and
detailed cards, status rows, an open card, a held card, the chips and their popover, results, and the dark theme.

From `agent-service/`, with Bun 1.3: `bun test` (466 tests), `bun run typecheck` and `bun run format:check` pass.
From `bio-mcp-service/`: `bun test` (4 tests), `bun run typecheck` and `bun run format:check` pass.

The dev server needs a backend: `TEXERA_GATEWAY` pointing at a gateway, or `TEXERA_LOCAL_DEV=1` with the services of
`bin/local-dev.sh`. The end-to-end tests run on `corepack yarn stack:up` (`frontend-react/e2e/stack`): bin/single-node
as a project of its own, computing unit included, with a front that serves the React app and the shared editing
service before the deployment's Envoy gateway. `IMAGE_REGISTRY` and `IMAGE_TAG` pick the images; the branch's were
built as thin layers on the published ones, by the engine harness's `images/build.sh` with the result service added.
The stack runs every service single-node runs by default. The agent service is built from the checkout, since the
published image starts its executions the old way. The notebook migration service and Jupyter are the published
images: this branch changes nothing of them but the name of a database connection. The tests in `e2e/ai/` need
`ANTHROPIC_API_KEY`, both where the stack starts and where the tests run; without it they are skipped.

The demo needs its data besides: `bin/texera-2-0/examples/diabetes/README.md` says how `prepare.py` makes it and
`load.py` loads it into the stack, as alice with bob on her team. Without it the demo's two tests are skipped. They
take about eight minutes together, and the model's answers differ from run to run. They are a Playwright project of
their own, `demo`, which runs once the others are over: beside the demo's agent, which executes one workflow after
another on the one engine, two of the other tests failed on November 27, 2026 (a stopped execution's record came
late, and Lakekeeper answered an execution "Authorization service is unavailable"). The tests of `agent.spec.ts`
run one after the other, since each ends every test agent: `--repeat-each` runs them side by side and fails them.
The demo alone:

```bash
ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=demo --no-deps
```

To try it by hand, open http://127.0.0.1:18080/alpha/ as alice (`alice-password`), open a workflow, and ask the agent
in the Agent panel. Open the same workflow as bob (`bob-password`) in another browser to work on it together.

The Scala code compiled at `736a3fbfc` with `sbt -batch "compile; Test/compile"`, given the `STORAGE_JDBC_*` and
`STORAGE_ICEBERG_CATALOG_*` settings of a Postgres that holds `sql/texera_ddl.sql` (`texera_db` and
`texera_iceberg_catalog`), and a Python 3.12 environment with amber's three requirement files on the `PATH`.

## What Is Left

1. Review of the stories, docs and end-to-end page object: Its one major finding is fixed. A fixer addressed most of
   its 16 minor findings in `e351bbec9` (the docs' words, the end-to-end row checks, opening the canvas menu on an
   open card, the shared-execution chip check, the story checks, unused helper options), and stopped before it
   reported. Check each against the code.
2. Leftovers of the canvas: one `Size` type for `canvas-geometry.ts` and `components/floating/geometry.ts`;
   `operatorName` moved into `lib/workflow/`, so that the version list names an operator by its type's friendly name
   (`diff.ts`'s `nameOf` and `summaryOf`); pasting and duplicating one card-sized step away (`clipboard.ts` steps 40
   pixels); `patchOperator` deleting a key set to `undefined`; `file-preview.tsx` saying its rows with `formatRows`;
   one tested `chipReach` in `canvas-geometry.ts`; no chips on the minimap; "Selected by" names never under a
   resource chip; a `--presence-foreground` token in place of `text-white` in `presence.ts`; the contrast of the
   result chip's edge; comment lines over 120 columns in `workflow-canvas.tsx` and `workflow-editor.tsx`.
3. A final review of the whole canvas change, for bugs, the design, the rules and the tests, has not run.
4. Engine end to end: the harness (`sce-e2e-harness` on the fork) follows the engine up to `92383e2b6`. Bring it up to
   `736a3fbfc` (a create starts the execution, Envoy in Docker, a namespace and a token per execution) and run its
   gate, for what the React tests do not reach: the debugger, retry, a lost unit, expiry. A unit still calls a
   service in two places: a Python UDF's `DatasetFileDocument` asks the file service with its owner's token, and a
   mount asks the access control service.
5. The agent, after the demo:
   1. Chats are in the agent service's memory: a restart ends them. They become the plan's conversation kind.
   2. The agent's context is rebuilt as one message before each step, as upstream's is. It keeps no tool-call
      history in the model's own format.
   3. Only the test stack sets `SHARED_EDITING_ENDPOINT`. Without it every agent saves through the Dashboard
      Service, as upstream's does, and a room's next save writes over what it saved. With it the Angular app's agents
      (`/api/agents`) edit in the room too. bin/single-node and bin/k8s do not run the React app's shared editing
      service: bin/k8s runs the Angular app's (`shared-editing-server`), which has no rooms API.
   4. A file brought to the chat is a dataset at once, named after the file and the time, whether or not it is kept.
   5. A unit is used by its owner only (`COMPUTING_UNIT_SHARING_ENABLED` is off), so each person the agent answers
      needs a unit of their own.
   6. A unit mounts a model in Kubernetes only: on single-node the agent reads the model's file instead.
   7. `agent-service/LICENSE-binary` does not list the packages that `@modelcontextprotocol/sdk` brings. Fourteen
      source files of `bio-mcp-service/` (its modules, API clients and utilities) have no license header, as on the
      prototype, and the service has no `LICENSE-binary`. Where those files came from must be settled before the
      service goes upstream: the header check would fail on them.
   8. The MCP servers are a setting of the deployment, the same for every user, without a credential per user.
   9. The React chat has no way yet to tell the agent about one operator, as the Angular app's "Send feedback to
      agent about this operator" does, and the agent has no skills.
   10. No review of this change has run: of the code, of the chat's design, or of its words.
   11. The last execution on reopening ([its section](#the-last-execution-when-a-workflow-is-opened-later)) shows
       the user's own. Someone who opens a workflow that only others have executed sees no execution on its cards,
       though its Executions view lists them all: the result service gives an execution's results to whoever started
       it or may use its unit. The dev server with `TEXERA_LOCAL_DEV=1` shows none either, as `bin/local-dev.sh`
       routes no result service. No review of this change has run.
6. Left out by design until a later stage: "Read from" for rows reused from an earlier execution, the columns a model
   reads and adds (no such metadata before the catalog), and the size of text when the canvas is zoomed out.
7. Engine branch: Merge each of its new commits into this branch. While it has work in progress, leave its paths
   alone: `bin/single-node`, `bin/k8s`, `bin/local-dev`, `common/auth`, `common/config`, the storage code of
   `workflow-core`, `access-control-service` and `result-service`.
8. Stages 2 to 6 of the plan, and the design's open questions.
