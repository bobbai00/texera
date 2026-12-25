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

Branch `t20/catalog` (December 1, 2026, on the fork `bobbai00/texera`) builds on it, from `e7faefd22`: one resource table and
one access rule, a Resource Catalog Service and a Texera MCP Server generated from one contract, chats stored and
shared as resources, the agent on native messages and skills, and a result cache. See
[Unified Resources, Shared Chats And The Result Cache](#unified-resources-shared-chats-and-the-result-cache); `git log
--first-parent e7faefd22..t20/catalog` lists its commits. Unlike `feat/texera-2-0`, it takes apache main directly:
main at `93d2f1e27` was merged on December 3, 2026 (`9de171877`), and main at `7744677e3` on December 11
(`1e4dc2b12`). Each merge's message says what of main was taken and what the branch kept.

## What This Branch Is

1. Purpose: The working branch for Texera 2.0: a chat-centric Texera on one unified resource model, with the
   self-contained Amber engine. Each stage is meant to land on apache/texera later as small PRs under #9483, #9453
   and #5011.
2. Design of record: "Texera 2.0: Design And Plan" (https://claude.ai/artifact/PwbLuVQquDnKjfKcBk23xT, private to its
   author's account). Part 1 is the agent data model, Part 2 the services, Part 3 the Amber engine, Part 4 the
   interface; then the plan in six stages and ten open questions. The storage layer has its own design note in this
   repository, [`design/file-space.md`](design/file-space.md): one file space for datasets, models and
   environments, how a storage plugs in, and its plan in five stages.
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
| `51287d67e` | The brain-imaging demo: its project in `bin/texera-2-0/examples/brain-imaging`, the loader the two demos share, and its end-to-end test as the Playwright project `brain-imaging-demo` |
| The newest commit | This handover and the React app's README, brought up to date |

## Where The Plan Stands

1. Branch: Done. The React app's checks pass on the branch, and its end-to-end tests pass on a stack of the branch's
   own images: 37 of 37 on November 29, 2026, in one run of `yarn test:e2e` (15.7 minutes), with every service
   single-node runs by default. Among them are executing, pausing, resuming and stopping through the Envoy gateway, the agent building,
   changing and executing workflows with a real model, the notebook migration tool, and the diabetes demo in two
   browsers. The engine harness's own scenarios have not been run on the branch.
2. Contract: Done on `t20/catalog` for the catalog's routes, in TypeSpec (`api/`), with Scala as the catalog's
   language and numeric ids on the wire. Sign-in is unchanged: the Dashboard Service's tokens.
3. Catalog: Done on `t20/catalog`: workflows, datasets, models, computing units and environments are resources.
   Creation stays in each kind's own service this round, except for environments, which the catalog makes
   ([Environments](#environments-builds-and-what-each-execution-ran-in)).
4. Executions in the catalog: Not started. The result cache keeps its rows with the executions.
5. Agent: On `t20/catalog`, native messages, skills, chats stored as conversations of the catalog, and the Texera MCP
   Server's tools. Not started: the skill, MCP server and credential kinds, and OpenBao; the other MCP servers are
   still a setting of the deployment.
6. Chat-centric interface: The canvas part is built (`f9c98dc43`), and the chat is in the workflow editor; on
   `t20/catalog` the chats are in the sidebar and are shared from the chat. The chat on every other page and the
   Lineage tab of each resource page are not built.

## The Canvas

Since step 2 of [`design/workflow-graph.md`](design/workflow-graph.md) (December 21, 2026), a workflow's canvas is
its graph of resources and operations, and the only editor; the operator canvas, its cards and chips, and the
"Operators | Resources" switch are gone. Built in `frontend-react/`:

1. Nodes: each version of a dataset or a model the workflow reads, named from the catalog by its ids (a dashed
   capsule, "A version you may not read", for whoever may not), each external resource at its commit, each operation
   as a mark with its name, the result each of its output ports makes as a tile after it, and the notes. Each node
   stands where the workflow keeps it, which is where everyone sees it; a node that is added is placed beside what it
   reads, and nothing else moves. "Arrange the workflow", in the workflow's menu and the canvas's, places everything
   anew.
2. Lines: "reads" from a resource into an operation, "makes" from an operation to its result. A line drawn from a
   resource to an operation asks into which input or setting it goes, where several can take it, and which file of a
   version; a setting that names a file or a version is filled only so, never typed in its card. The "+" on a version
   or a result adds an operation that reads it.
3. Refusals: a change that would break a rule of the shape, as a read that closes a cycle or goes into a port that
   cannot take it, is refused, from this canvas or from anyone in the room, the agent too (the shared editing service
   takes it back), and the canvas says why over it until it is closed.
4. Cards: an operation's mark opens its card: what it reads, its settings and its code. Holds are as before: whoever
   opened a card first holds it, the others open it only to read and see who is editing, and code stays anyone's to
   type in.
5. Results: a result's outline says where it stands in the execution shown, and its tile opens its rows. The canvas's
   menu keeps results, leaves operations out of executions, copies, cuts, pastes, duplicates and deletes.

Where the code is:

| Concern | Files |
| --- | --- |
| The canvas, its nodes and lines | `src/features/resource-graph/components/resource-graph-canvas.tsx`, `graph-nodes.tsx`, `resource-capsule.tsx`, `result-tile.tsx`, `operation-mark.tsx`, `src/features/resource-graph/graph-elements.ts` |
| What changes the workflow from it | `src/features/workflow/use-graph-changes.ts`, `use-canvas-commands.ts`, `components/read-into.tsx`, `add-operation.tsx`, `version-files.tsx`, `canvas-menu.tsx`, `put-resource.tsx` |
| The editor around it | `src/features/workflow/components/workflow-editor.tsx`, `editor-toolbar.tsx`, `editor-notice.tsx`, `resources-shown.ts` (what the editor gives the canvas) |
| A card's reads and settings | `src/features/workflow/components/operation-reads.tsx`, `operator-properties.tsx`, `property-form.tsx`, `udf-parameters.tsx` |
| The shape, its rules and the room | `src/lib/workflow/model.ts`, `rules.ts`, `graph.ts`, `document.ts`; `src/lib/resource-graph/edit.ts` (where a node goes, which ports can read what), `layout.ts` (Arrange) |
| A version named by its ids | `src/components/resource/version-node.ts` |
| Holds | `src/lib/workflow/holds.ts`, `src/lib/workflow/room.ts` |
| The public copy | `src/features/workflow/components/workflow-view.tsx`, `public-workflow-page.tsx` |

Choices made while building, which the design leaves open and nobody has confirmed yet:

1. First view: the graph first shows between the side panels, whole where its names can still be read (at 12/14 of
   their size), and otherwise at that size from its left end; the fit button shows it whole down to a fifth.
2. An operation and the one result it makes move together.
3. Delete and Backspace remove what is selected, but for operations someone else holds; a result goes only with its
   operation.
4. A version put on a workflow that has it already is shown, not put on twice.
5. A refusal the room recorded before the page opened is not shown.

## The Agent In The Workflow Editor

The prototype's demo (`bin/texera-2-0/examples/diabetes`, with a README of its own) runs in the React app's workflow
editor. What is built:

1. Chat: The editor has an Agent panel. A chat is a conversation of the catalog
   ([Unified Resources](#unified-resources-shared-chats-and-the-result-cache)): its creator's until they share it.
   Those it is shared with see the same messages, each under its author's name, and the agent's answer as it arrives,
   and whoever may write in it asks too. The agent answers one person at a time. A chat can also start on the start
   page, with no workflow ([Starting From A Chat](#starting-from-a-chat)), and becomes the workflow's when the agent
   starts one.
2. Cards and picks: The agent shows the datasets and models it finds as cards. A card's button puts it with the next
   message, and the agent receives it as a reference with its owner, version and path.
3. Questions: The agent can end an answer on a question whose choices are buttons, such as which computing unit to
   execute on when the person has several.
4. Editing in the room: Since step 5 of the new workflow ([Where Step 5 Stands](#where-step-5-stands)) the agent reads,
   changes and executes a workflow with the contract's tools, which the shared editing service does in the workflow's
   room. An operation is on everyone's canvas as soon as the agent adds it, the agent is among the people on the
   workflow, and the editor of the person it works for follows it until they move. The room saves the workflow.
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
| The panel in the editor, and following the agent | `frontend-react/src/routes/_anyone/workflows/$workflowId.tsx`, `workflow-editor.tsx` (`agent`), `use-following.ts` |
| A file as a dataset | `frontend-react/src/features/dataset/file-dataset.ts` |
| What the shared editing service does for an agent | `frontend-react/shared-editing-service/api.ts`, with `graph-api.ts`, `execution-api.ts` and `operator-types.ts` |
| Applying only what changed | `frontend-react/src/lib/workflow/document.ts` (`applyChanges`) |
| Chats and their socket | `agent-service/src/chat/` (`chat.ts`, `chat-routes.ts`), `src/types/chat.ts` |
| The start page and its move | `frontend-react/src/features/agent/components/start-chat.tsx`, `start-deck.tsx`, `chat-body.tsx`, `use-own-chat.ts`; `src/routes/_signed-in/_dashboard/index.tsx` |
| Starting a workflow | `agent-service/src/agent/tools/conversation-tools.ts` (`start_workflow`), `texera-agent.ts` (`startWorkflow`) |
| The agents at work in a room | `frontend-react/shared-editing-service/agents.ts` |
| Datasets, models, files and units | `agent-service/src/api/resource-api.ts`, `src/agent/tools/resource-tools.ts`, `conversation-tools.ts` |
| What the agent is told | `agent-service/src/agent/prompts.ts`, `src/skills/`, `src/agent/util/context-utils.ts` |
| MCP servers | `agent-service/src/mcp/mcp-tools.ts`, `bio-mcp-service/` |
| The demo's data | `bin/texera-2-0/examples/diabetes/` (`prepare.py`, `load.py`, `README.md`) |
| The test stack | `frontend-react/e2e/stack/compose.yml`, `litellm-config.yaml` |
| End-to-end test | `frontend-react/e2e/ai/diabetes-demo.spec.ts`, `e2e/support/apps/agent-chat.ts` |

Choices made while building, which nobody has confirmed yet:

1. The routes: Each chat has a socket at the agent service, `/api/agents/chats/<rid>/socket`, its only route. Who may
   read a chat and write in it is the catalog's to say.
2. A change of the agent's makes only the difference, so a person's edit to another operation in the meantime stays. A
   change someone may not make is refused, and the agent is told that the workflow was not changed.
3. Placing: Only the operation the agent adds is placed, one step from what it reads, and the rest stays where people
   put it.
4. Models: The test stack's LiteLLM lists Claude Haiku 5.5, Claude Sonnet 5.5 and Claude Haiku 4.5, and the chat's
   first message chooses among them; the first is the one a chat has unless it chooses.
5. The model's file: The agent reads a model as a file, with a `FileScan`, as its skill says (`using-models.md`). A
   parameter of a UDF's code can give the code the model's folder instead, on Docker too
   ([The File Space](#the-file-space), item 12); the agent's skills do not use that yet.

## The Last Execution When A Workflow Is Opened Later

A computing unit holds a workflow's execution only while someone watches it, and for 30 seconds after
(`workflow-state-cleanup-in-seconds`). Before, a workflow opened later showed no execution on its cards. Now:

1. Which execution: Once the unit has said that it holds none, and with no unit, the page shows the last execution of
   the workflow that the user started and that has ended. The result service names it
   (`GET /api/results/workflows/<wid>/latest-execution`).
2. What is shown: How it ended and why (`/api/executions/<eid>/state`), what each operator did
   (`/api/executions/<wid>/stats/<eid>`), and the results it still keeps, with their pages, from the result service
   (`/api/results/executions/<eid>`, `.../operators/<id>/pages`). The Execution panel and each result's card say
   "Your last execution" and when it ended.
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

## The Brain-Imaging Demo

The demo in neuroscience (`bin/texera-2-0/examples/brain-imaging`, with a README of its own). It follows the use case
of Ding et al., "Brain image data processing using collaborative data workflows on Texera" (Frontiers in Neural
Circuits 2024, doi:10.3389/fncir.2024.1398884), and adds a machine-learning step to it. Nothing of the product was
changed for it: it is data and a test.

Made simpler on November 30, 2026, as asked: an easier dataset and question, three resources with plain names, and
the start in a chat ([Starting From A Chat](#starting-from-a-chat)). The brain, the model that finds its neurons, and
the count by brain region are the same as before.

1. The use case: A lab wants to know which parts of a mouse brain send signals to CA1, a spot in the hippocampus. A
   virus made every neuron that does glow red, and a scan of the brain found 21,715 bright spots. Most are not
   neurons but dust, blood vessels, the seams between the microscope's tiles, and the tissue's edge. A model tells
   the neurons apart, and they are counted in each brain region. The paper does no machine learning; it names
   counting cells as what comes next.
2. The data: The paper's images are not public. `prepare.py` downloads the real Allen atlas (CCFv3, 100 um) and
   simulates four brains in it, with as many neurons in each region as the connection strengths that Sun et al.
   published (Cell Reports 2014) give, among the junk. It fits the one model. Each card says "Simulated" first.
3. What is loaded: `load.py` loads three things as bob's, with alice reading, the people of the diabetes demo, and
   gives each of them a computing unit (single-node's one engine, or a pod of the smallest size on Kubernetes) and a
   warehouse. It shares its code with the diabetes demo's loader in `bin/texera-2-0/examples/loading.py`.

| Kind | Name | What it is |
| --- | --- | --- |
| dataset | Mouse-brain-spots | The 21,715 bright spots of the brain to study: where each is, its brain region, and its size, shape and colour |
| dataset | Checked-spots | 10,000 spots of two other brains, each checked by eye: a neuron or not. The model learned from them |
| model | Neuron-finder | Whether a spot is a neuron, from its size, shape and colour. On a brain it never saw, it finds 95% of the neurons, and 97% of what it calls a neuron is one |

4. The scenario:
   1. Bob signs in and lands in the chat. He asks "Which models and data are related to brain imaging?": the agent
      searches the datasets and models he may read, and the ones it finds come back as cards.
   2. He picks Mouse-brain-spots and Neuron-finder, and asks: "Use this model to find the real neurons among these
      spots. How many are there, and which brain region has the most?"
   3. The agent starts the workflow, and the page moves to its canvas with the chat on the right. The agent builds
      and executes it, and answers: 5,909 neurons, the most of them in CA3 (3,075), the next part of the hippocampus.
   4. He shares the workflow with Alice in the app. She opens it, finds the chat, and asks: "Show the ten regions
      with the most neurons as a bar chart." The chart's operators arrive on both canvases. She executes the
      workflow herself and opens the chart.
   5. Alice adds an operator herself, which arrives on his canvas.
5. More to try, in the README: a fourth brain's spots as a file to bring to the chat, `uploads/another_brain_spots.csv`
   (4,624 neurons of 17,103 spots, CA3 first with 2,757).
6. The test: `frontend-react/e2e/ai/brain-imaging-demo.spec.ts`, the Playwright project `brain-imaging-demo`, which
   runs after `demo`. It skips itself without the data or without a model key. It passed on November 30, 2026, in 3.8
   and in 4.0 minutes on Haiku 5.5 (a run between them failed: item 8). In the first, the agent named the workflow "Real neurons in Mouse-brain-spots" and built it of six
   operators (the spots, the model, scoring, keeping the neurons, counting by region, sorting). It answered that 5,909
   of the 21,715 spots are neurons, CA3 the most with 3,075, then CA1 with 1,852, and said the spots are simulated. For
   the second person it added a horizontal bar chart of the ten regions with the most. Those runs had the people
   nora and dan, before the user asked for Alice and Bob.
7. Taken out to make it simpler, and in the branch's history at `51287d67e`: the atlas's regions and the published
   strengths as datasets, the tiles and the sections, the models of starter cells and of tile quality, the two
   formulas, the two saved workflows, and the first look at a dataset's page. The video of that version,
   `demo-videos/brain-imaging-demo.mp4` (84 seconds, not in the branch), shows Dan's plot of the neurons seen from
   the front.
8. What running it showed, on November 30, 2026:
   - The bar chart leaves its optional Category Column at its default, "No Selection", and the React app marked
     the operator red: `The input has no column "No Selection"`. It now takes the default of a column property that
     may be left out as naming no column, and offers it as a choice, as the Angular app does (`extraChoices` in
     `frontend-react/src/lib/workflow/property-schema.ts`).
   - In one of two runs the agent, after executing the chart, executed the workflow again only up to the operator
     before it, to read the numbers for its answer. The canvas shows the last execution, so the chart's result was
     gone. The test now has the second person execute the whole workflow before opening the chart.

What the fuller demo showed about the product, none of it changed here:

1. A result belongs to who executed: The agent executes for whoever asks, on that person's unit. In the recording the
   executions for the plot were Dan's, on his unit, and the result service refuses Nora their results (403): a
   workflow she opens again shows her own last execution, without the plot. It is the rule that item 5.11 of What Is
   Left names. While both had the workflow open she did see the plot arrive. Her token does not open the socket of
   his unit (tried), so my reading is that the socket of her own unit told her: on the test stack every local unit
   is the one engine. With an engine for each unit, as in Kubernetes, she would then not see it; that was not tried.
2. A plot needs about 560 pixels of height. Its result's card opens 540 tall since December 8, so the plot is whole
   in it; the Execution panel, which used to show it 300 tall, no longer holds results.
3. The agent executes the workflow after each operator it adds. Its seven-operator answer on the 43,120 tiles took
   eight and a half minutes on the test stack, and the finished workflow executes in a minute and a half.
4. When the second person asked, the first step of the agent's answer, "Chose a computing unit", failed, and stands
   in red in the chat's list of steps on both screens. It then looked for computing units and chose one. My reading
   is that it first tried the unit the chat already executed on, which is the first person's.
5. A recording lost what a page painted last: Chrome's screencast sends no frame until the one before is taken, and
   a page that then stops painting sends none. The dataset page's README showed only when the pointer next moved.
   The recorder now keeps a dot in the corner changing five times a second (`demo-videos/tools/lib/recorder.mjs`).

Choices made while building, which nobody has confirmed yet:

1. The people: first nora and dan, so that their lists held only neuroscience. On November 30, 2026 the user asked
   for Alice and Bob, the diabetes demo's people, with Bob building and sharing with Alice, and for a first question
   that names a domain, so that the agent searches. On a stack with both demos each reads the other's resources too,
   and the search tells them apart.
2. The classifier works on measured features of each spot, not on images. A pipeline on real brains classifies
   image cubes with a deep network (Tyson et al. 2021).
3. Three numbers the paper of Sun et al. does not give are assumptions of `prepare.py`, marked there: how the
   entorhinal cortex and the septum split into their parts, and a strength for the three sources the paper calls weak.
4. The simpler version's names ("spots", Mouse-brain-spots, Checked-spots, Neuron-finder) and its choice of the three
   resources and of the bar chart are mine (November 30, 2026). The data and the model's numbers did not change.

## Starting From A Chat

Asked on November 30, 2026: after signing in, people land in a chat; they find their data and models there, pick
what they want, and ask for a workflow; once the agent starts building it, the chat moves to the right and the canvas
takes the page. The demo that goes with it is the brain-imaging demo, made simpler the same day
([The Brain-Imaging Demo](#the-brain-imaging-demo)). The design doc ("Texera 2.0: Design And Plan") is in another
organization than the session that built this, so it does not have this yet.

Built and checked on November 30, 2026: agent service 473 tests, React app 1,177, lint, format and types clean, and
all 38 end-to-end tests on Haiku 5.5: the 35 of the projects `react` and `angular` in 1.6 minutes, the diabetes demo's
two in 5.0, and the brain-imaging demo in 4.0.

1. Landing: The app opens on a chat: Texera's logo over four cards that roll through the person's datasets, models,
   workflows and recent chats, as the prototype's start page does, and the chat box under them.
2. A chat without a workflow: The first message starts a chat that only its creator sees. The agent lists datasets
   and models as cards, and a card's button takes it with the next message.
3. Starting the workflow: Asked to build, the agent first calls `start_workflow` with a name. The new workflow is the
   creator's, and the chat belongs to it from then on, like a chat started in the editor.
4. The move: The page goes to the workflow's editor in one view transition: the chat becomes the editor's Agent panel
   on the right, and the canvas takes the page, where each operator appears as the agent adds it.
5. Coming back: The landing page lists the person's recent chats. A chat that has a workflow opens in its editor.

| Chat | Who reads and writes in it | Where it opens |
| --- | --- | --- |
| Without a workflow | its creator | the start page, `/?chat=<id>` |
| With a workflow | everyone who may open the workflow | the workflow's editor, in its Agent panel |

The chats were one collection of the agent service then. They are conversations of the catalog now (the next part), and
the agent service has only their sockets, `/api/agents/chats/<rid>/socket`.

## Unified Resources, Shared Chats And The Result Cache

On branch `t20/catalog`. The design, with the reasons for each choice, is the page "Texera 2.0: Unified Resources,
Shared Chats, Agent And Result Cache" (https://claude.ai/artifact/SjHWKReWKrew3AmHCwcc4K, private to its author's
account).

1. Data model: the table `resource` (`rid`, `kind`, `name`, `description`, `creation_time`, `created_by`, `owner_uid`,
   `is_public`, `created_in`) and `resource_access` (`rid`, `uid`, READ or WRITE). A kind's row has its resource's id:
   `workflow.wid`, `dataset.did`, `model.mid` and `workflow_computing_unit.cuid` reference `resource(rid)`, and the
   per-kind ownership and access tables are gone. A version of a workflow, dataset or model is numbered `vno` within its resource. A conversation is a
   kind too, with its messages in `message`.
2. One access rule, in `common/resource` (`org.apache.texera.resource.ResourceAccess`): a user's level on a resource is
   the highest of Own (its owner), the access row, Read when it is public, and their level on the conversation it was
   made in (`created_in`), at most Write. Sharing a chat therefore shares what it made, with nothing copied. Every
   service asks this rule; the per-kind implementations are deleted. A computing unit has one more rule on top: while
   `COMPUTING_UNIT_SHARING_ENABLED` is off, it is its owner's alone (`ComputingUnits`), in every service and in the
   catalog.
3. Resource Catalog Service (`resource-catalog-service/`, Scala, port 9097, `/api/v1`): the resources of every kind,
   who has access, users by email, conversations and their messages, what a chat made and read, versions. Texera MCP
   Server (`mcp-service/`, port 9099, `/api/mcp`): tools generated from the same contract, each called with the
   caller's token. Both run behind the gateway in single-node and in the Kubernetes layer.
4. Contract: `api/` (TypeSpec). `cd api && bun install && bun run generate` writes the server interfaces, the
   TypeScript clients, the MCP tool table and the permission table; `bun run check-drift` fails when they are stale.
5. Agent: native messages (#9494), operator lookup (#9496), skills in `agent-service/src/skills/`, and the Texera MCP
   Server's tools. A chat is a conversation of the catalog, so it survives a restart and is shared like any resource:
   a reader watches, a writer may ask. The Agent Service keeps only the socket `/api/agents/chats/{rid}/socket`; the
   workflow a chat starts is made in it (the `Texera-Conversation` header).
6. React app: the chats in the sidebar under "New chat", one share dialog for every kind through `/api/v1`, and
   "Made in the chat" or "Shared with you through the chat" on what a chat made.
7. Result cache: a result is a row of `operator_port_executions`, found by `cache_key_hash` (a hash of the operator
   and everything upstream of it). The Dashboard Service finds the same user's newest counted result for each port and
   hands it to the unit in the plan, which skips the parts that are saved. A create first closes that user's ended
   executions of the workflow, so the agent's next execution reuses them. A result table is dropped only when no row
   names it. Not reused: another user's results, a workflow with a loop, an execution that writes a replay log.
8. What the old endpoints answer differently: whoever reaches a resource only because it is public is answered READ
   (was NONE); lists and searches hold what a chat shared with the user made; a grant other than READ or WRITE is a
   400.
9. Database: no update script takes an existing database to this one, since the kinds' ids overlap there. Load
   `sql/texera_ddl.sql` into a fresh database and load the demos again.
10. Images: `bin/texera-2-0/build-images.sh [--skip-angular] [--only <names>] <registry>/<tag>` builds every image of
    the stack from the checkout. sbt reads the database `STORAGE_JDBC_URL` names to generate its classes; the script
    refuses an unset one or port 5432.
11. Checked on December 1, 2026: Resource 40 tests, DAO 75, catalog 18, ResultService 40, AccessControlService 97,
    computing-unit service 349, the Dashboard Service and scheduler 2,223, file service 515, agent service 647, React
    1,257. On the local stack with Haiku 5.5: the `brain-imaging-demo` test, in which Bob shares the chat and Alice
    gets it and the workflow it made and draws a chart, passes in 2.1 minutes. Live: a chat survived a restart of the
    Agent Service; an unchanged execution took 0.5 s instead of 5.5 s; each step the agent added reused the step
    before it.

## External Resources, Model Pages And Feedback On An Operator

On branch `t20/catalog`, December 1, 2026. The design is in the same design page, under "External Resources, Model
Pages And Operator Feedback".

1. A model has the React app's own page, the dataset's: datasets and models share one page for their versions,
   files, previews, new versions, sharing and deleting. Nothing of a model opens the Angular app.
2. A new kind, `external-resource`: a public GitHub repository that Texera refers to at one commit. The catalog adds
   one by its address (GitHub's API; `GITHUB_TOKEN`, when set, raises its rate limit), keeps its files' list in
   `external_resource`, and reads a file at the pinned commit (raw files, up to 256 KiB). Its routes are in the
   contract; `add_external_resource`, `list_external_resource_files` and `read_external_resource_file` are tools of
   the Texera MCP Server, which the agent has. `sql/updates/56.sql` brings an existing database there.
3. An operator may carry `derivedFrom` beside its settings: the external resource, the commit, the file and the
   function it was made from. The agent sets it with `edit_workflow` (the service fills in the
   name and commit from the catalog); the engine never sees it; the canvas draws it as a chip above the operator,
   which opens the repository's page on the file, at the function.
4. "Ask the agent about this" on an operator's menu puts the operator above the chat's box; the message is sent with
   it as a reference, and the agent changes that operator, and an operator that feeds it only when the change needs
   it (skill `operator-feedback`). Skill `repositories` says how to turn a repository into a workflow.
5. The use case is Part 3 of `bin/texera-2-0/examples/brain-imaging/README.md`; the Playwright project
   `external-resource-demo` plays it with a real model. On the local cluster (`bin/texera-2-0/k8s/local/up.sh`),
   with `E2E_GATEWAY=http://127.0.0.1:18280 E2E_UNIT=kubernetes`, it passes in about 2.6 minutes.

## Lineage Pages And The Chat

On branch `t20/catalog`, December 2, 2026. The design is in the same design page, under "Lineage View And Chat
Changes".

1. A table, `lineage`, has a row for each source a workflow version names, with the operator that names it: a dataset
   or model version it reads (the canvas's chip rule, by property name: `fileName`, `datasetVersionPath`, a UDF's
   `uiParameters`), or a repository it was made from (each `derivedFrom` entry, with the file and the function).
   `WorkflowLineage` in `common/resource` writes them in `WorkflowVersionResource.insertVersion`, in the version's
   transaction. When the Dashboard Service starts, `WorkflowLineage.backfill` records the newest version of each
   workflow saved before the table, from `workflow.content`. `sql/updates/57.sql` brings an existing database there;
   on the local cluster it was applied by hand with `psql` in `texera-postgresql-0`. Since step 2 of
   [`design/workflow-graph.md`](design/workflow-graph.md) (December 21, 2026), the rows come from a version's
   "reads" edges, with no property names, and there is no backfill.
2. The catalog builds a resource's lineage, `GET /api/v1/resources/{rid}/lineage` (`Lineages.scala`): versions,
   executions (the newest three of each version) with their unit, kept results, and arrows from each source into the
   version that names it. An arrow is executed when a shown execution of that version kept a result, computed or
   reused, of the operator or of one after it in `workflow.content`. Names and operator order come from the current
   content too. A dataset, a model or a repository has only what came of it: the arrows out of it, and of each
   execution's results the ones of an operator that names it or of one after it, which are also the ones the execution
   counts. What else those workflows read is on their own lineage. A source the caller may not read stands unnamed on a
   workflow's lineage; a workflow they may not read is left out.
3. The React app draws it at `/<kind>/<id>/lineage` for workflows, datasets, models and repositories
   (`features/lineage/`), in the first prototype's look: Data, Model, Code, Workflow, Execution and Result columns,
   Resources and Versions levels, zoom and fit. A box with more than four versions folds the earlier ones into one
   row that opens them. The **Lineage** button is on the dataset, model and repository pages and in the editor's
   toolbar.
4. The chat on its own page is 1024 px wide with 16 px text; while the agent works, a line under its answer says the
   step under way, or "Thinking", with a running light and the time since the message. The chat beside the canvas
   maximizes over it, at the page's size (`maximizable` in `components/floating`).
5. `bin/texera-2-0/build-images.sh` now unzips the dists afresh on every build. Before, a second build with the same
   tag put the first build's code into the Scala images.
6. The sidebar has the user's own work, their chats, and for an administrator the administration pages
   (`app/navigation.ts`). Its hub entries were merged into the kind pages later (see Resource Lists).

## Projects

On branch `t20/catalog`, December 4, 2026. The design is the page "Texera 2.0: Projects"
(https://claude.ai/artifact/6Wp7FdnXT4Pt87vmr1EXKb, private to its author's account).

1. Data model: a project is a kind of resource, `project`, with no table of its own. A resource is in at most one,
   `resource.project` (deleting a project leaves what was in it in none). `sql/updates/58.sql` brings an existing
   database there; on the local cluster it was applied by hand with `psql` in `texera-postgresql-0`.
2. Access: the rule in `common/resource` has one more source, the user's level on the resource's project, at most
   Write. A project is shared like any resource, with named people only, never made public.
3. Where new things go: a request carries the project in the `Texera-Project` header, and its caller must be able to
   write there. The Dashboard Service, the file service, the computing-unit service and the catalog read it. Without
   it, what a chat makes goes into the chat's project. Only a resource's owner moves it
   (`PUT`/`DELETE /api/v1/{kind}/{rid}/project`), and what a chat made stays where it is when the chat moves.
4. Lists: the catalog's lists take `project`, and so do the Dashboard's search (`/api/dashboard/search?project=`) and
   the computing-unit list.
5. React app: the picker at the top of the sidebar ("All", the user's projects, "New project") sets the working
   project, which the Dashboard Service keeps among the user's settings (`/api/user/config/working_project`). Every
   list shows what is in it, and its "New" buttons and the chats started then make things there. A project's page has
   its name and description, its members with what each may do, everything in it, and "Share". A resource's page
   says its project beside its owner, and its owner moves it there, in place.
6. Checked on December 4, 2026: the Resource library, the catalog, the file service's and the computing-unit
   service's resource specs, and the Dashboard Service's `org.apache.texera.web.resource.dashboard` specs (792); React
   1,424; agent service 720; Texera MCP Server 25. On the local cluster (images `t20/*:u10`, the Dashboard Service's
   `u11`, built with the Angular app, which the agent's tests drive), the projects `react` and `angular` pass 36 of
   37, `e2e/project/projects.spec.ts` among them (its own two accounts, which global-setup registers). The one left,
   `notebook-to-workflow`, needs the notebook tool, which the cluster has off, as before.
7. The diabetes demo is a project: `bin/texera-2-0/examples/diabetes/load.py` makes alice's project Diabetes
   research, shares it with bob to read, and makes everything in it with the `Texera-Project` header. What alice had
   already is moved in, so bob reads it all through the project, with nothing shared with him one by one.
   `loading.py` takes the project (`load_team`); the brain-imaging demo names none and shares each thing, as before.
   On December 8, 2026 it was loaded on the local cluster in 10 seconds. The project's rid is 746, with 12 datasets,
   15 models and 15 workflows. A second load changed nothing. The project's page shows all 42 to bob, as "Can view".
   The demo's answers, worked out in alice's unit pod (scikit-learn 1.7.2, pandas 2.2.3 and numpy 2.1.0, the
   versions the models were saved with): Undiagnosed-diabetes-risk on the 5,265 adults of
   NHANES-2017-18-metabolic-panel flags none at its 50% cutoff. It puts 102 (1.9%) above a 20% risk, 38 of whom have
   an HbA1c of 6.5% or more, of the 745 who do. Among the 4,262 never told of diabetes, 47 (1.1%) are above 20%, 6 of
   whom have that HbA1c, of 150.

## Resource Lists

On branch `t20/catalog`, December 6, 2026. The design is the page "Texera 2.0: Resource Lists"
(https://claude.ai/artifact/7DJrLRjbwPuYgimMpEDzhD, private to its author's account), with screenshots of the build.

1. One page per kind: Workflows, Datasets and Models list everything the user may open, which is their own, what is
   shared with them, and everyone's public ones. The Hub group of the sidebar, `/hub` and `/hub/workflows/{id}` are
   gone. The Angular app keeps its hub, and the settings keep their Hub switches, which now say which of the three
   pages a guest has (`listsPublic` in `app/navigation.ts`).
2. The filter: All, Public and Private above the list of those three kinds, as each row's badge says. It opens on All
   and is not kept. While the user works in a project, the page lists what is in it, and the filter narrows that.
   `GET /api/dashboard/search` takes `isPublic=true|false` (`SearchQueryBuilder`), and a workflow in its answer says
   `isPublic`.
3. Guests: whoever reads a page is a `Reader` (`lib/session.ts`), the user or a guest. A guest has the same three
   pages (`routes/_anyone/`) with the public ones alone, no filter, and nothing that makes or changes a resource. An
   account that is not active reads as a guest. Signing out on one of these pages stays there as a guest, and "Sign
   in" there comes back to the page.
4. One address per workflow, `/workflows/{id}`: the editor for its owner and the people it is shared with, the public
   copy with "Like" and "Make a copy" for everyone else. `GET /api/workflow/{wid}` says `publicCopy: true` when it
   answers with the public copy, and the shared editing service refuses such a person the room (`Backend.open`), over
   the socket and over its HTTP API alike.
5. Views: one switch above every list of resources (a kind's page, a project's contents, the administrator's
   computing units), one choice that the browser keeps (`use-resource-view.ts`), and one table of views
   (`resource-views.ts`), each a layout of the parts in `resource-item.tsx`.
6. Checked on December 6, 2026: the Dashboard Service's `org.apache.texera.web.resource.dashboard` specs (794); React
   1,440, the shared editing service's among them, and its 49 stories. On the local cluster (the Dashboard Service,
   built with the Angular app, the React app and the shared editing service at `t20/*:u12`, the rest as before), the
   projects `react` and `angular` passed 35 of 37. One was the new `e2e/public/public-workflows.spec.ts`, whose guest
   started signed in as the admin; fixed, it passes, with `e2e/project/projects.spec.ts` beside it. The other,
   `notebook-to-workflow`, needs the notebook tool, which the cluster has off, as before.

## Agent Chat, Batch Edits, Kept Results And Replay

On branch `t20/catalog`, December 7, 2026, committed on December 8 as `ebdc23cb5a`. The design is the page
"Texera 2.0: Agent Chat, Batch Edits, Kept Results And Replay" (https://claude.ai/artifact/GPvNfMvxDqNs15n5qCfPiw,
private to its author's account), from five points the user raised that day.

1. Cards for what the agent recommends: the chat draws a resource's card only where a line of the answer is a link to
   it and nothing else, a list's item too (`answerParts` in `frontend-react/src/features/agent/turns.ts`); a link
   inside a sentence stays a link. What a search found and what the agent added draw no card of their own. The rules
   (`CHAT_RULES` in `agent-service/src/agent/prompts.ts`) and the skills `exploring-resources.md` and
   `repositories.md` tell the agent to give the one or few resources that fit what was asked as such lines, never
   everything a search found, and each external resource it adds.
2. The chat follows its end: while an answer grows, its newest line stays in view, in the landing chat and in the
   Agent panel alike (`frontend-react/src/components/use-follow-end.ts`). Only the reader stops that, by scrolling up,
   and "Latest" brings the end back; a new message is always brought into view.
3. Batch edits and parallel tool calls: the agent changes the workflow with `edit_workflow`, one batch checked as a
   whole and made as one change, each operator written with the ports it reads from, and the batch was executed once
   (since step 5 of the new workflow an edit executes nothing); `execute_workflow` executes the workflow as it is.
   Lookups written in one step are executed at the same time, and a change alone, in the place it was written
   (`agent-service/src/agent/tools/call-order.ts`). Both tools answer each operator's rows and columns and the records
   of the last or named operators. A long result is shown in part, and the rules tell the agent to sort or filter in
   the workflow to see rows it was not shown, and never to answer from them.
4. Earlier results stay while they hold: `POST /api/executions/saved-results` in the Dashboard Service
   (`SavedResultLookup`) answers which of the user's kept results their next execution would reuse, by the rule an
   execution reuses them by (`KeptResults.keysOf`, `KeptResults.find`). The editor asks it once the workflow has not
   changed for 700 ms, and only when the execution shown lacks a result of one of the operators
   (`frontend-react/src/features/execution/earlier-results.ts`). Such a result is drawn as an earlier execution's: a
   dashed, dimmed chip with a clock, and "From an earlier execution" above its rows in the card the chip opens.
   Changing its operator, one upstream of it or a file one of those reads takes it away.
5. Replay: the Replay button beside an answer's steps plays the chat again from that turn, step by step, in a bar in
   the message box's place, with "Back to the chat" to leave (`frontend-react/src/features/agent/replay.ts`,
   `components/replay-bar.tsx`). The canvas shows the workflow as it was at each step, with what the step changed
   marked: an `edit_workflow` answer names the version it saved, which is matched with `vNo` in the Dashboard's
   version list. A step line, opened, shows what its tool was given and what it answered.
6. Found only live, with every unit spec green:
   1. The saved-results lookup asked `/compile/run` for a plan of execution 0, which the compiling service refuses, so
      every lookup failed with 400. It asks under `WorkflowContext.DEFAULT_EXECUTION_ID` now, and the specs' stand-in
      for the compiling service (`FixtureCompilingService`) refuses what the endpoint refuses.
   2. The editor decided whether to ask by the workflow as it was at that moment, and asked about it as it was when it
      last stopped changing; both use the latter now.
   3. The agent copied the rules' example link into a sentence, and once listed every dataset a search found, in bold
      and without links: no card was drawn either time. The rules give placeholders now, and say "alone on a line,
      with nothing else on that line".
   4. In one run of the brain-imaging demo the agent named the region with the most neurons from the rows it was
      shown, which were not all of them; the rule on long results (point 3) came from it.
   5. With no card for what the agent adds, `e2e/ai/external-resource-demo.spec.ts` looks for the repository's card in
      the agent's answer.
   6. Asked on one operator for each side's density, the agent deleted that operator and wrote a two-input one in its
      place, since an operator keeps its type. The `operator-feedback` skill now says to keep the operator, and to
      change what feeds it when it needs a column its input does not give.
   7. In one run of `react` and `angular`, the earlier result of the Limit in `earlier-results.spec.ts` never showed:
      the next execution closed the one that kept it, and its rows were not counted. Its unit had logged the end of
      the run before the Limit's last statistics, which it then did not store, so they showed the Limit at work
      still, and the Dashboard counted only what the statistics said completed. A workflow executed whole and then in
      part, through the API, did so in 3 rounds of 24. The Dashboard now counts every result an execution that
      completed keeps without reading its statistics (`ExecutionCloser`); they decide only for one that failed or
      was stopped.
7. Checked on December 7, 2026: React 1,490 and its 52 stories; the agent service 725; the Dashboard Service's
   `org.apache.texera.web.resource.dashboard` and `org.apache.texera.web.service.execution` specs, with the four
   others that use the stand-in compiling service, 1,207; `CatalogApiSpec` 10; eslint, prettier and tsc clean in both
   TypeScript projects. `scalafmtCheck` fails only on two files of the main merge (`9de171877`),
   `PythonWorkflowWorker.scala` and `AdminExecutionResourceSpec.scala`, left as they are. On December 8, with the
   counting of item 6.7, the Dashboard Service's 1,207 passed again.
8. On the local cluster, with the Dashboard Service (built with the Angular app) at `t20/*:u16`, the React app at
   `u15` and the agent service at `u18`, the rest as before:
   1. At `u15`, before the agent's last three changes, `react` and `angular` passed 36 of 38, the new
      `e2e/workflow/earlier-results.spec.ts` among them. `notebook-to-workflow` needs the notebook tool, which the
      cluster has off, as before. `download-file` failed when RustFS was killed for memory, and passed alone. At agent
      `u18` they passed 36 of 38 again: `notebook-to-workflow`, and `earlier-results.spec.ts`, which failed as item
      6.7 tells. At Dashboard `u16`, `earlier-results.spec.ts` passed 3 of 3, and the rounds of item 6.7 found the
      Limit's earlier result in 24 of 24, 3 of them with the statistics late. A full run at `u16` was stopped on
      December 8 at the user's request.
   2. The demos, each alone on the one engine: the brain-imaging demo passed 3 of 3 at agent `u17` (`u18` changes only
      the feedback skill, which it does not use). The repository demo passed at `u16`, failed on the feedback at `u17`
      (item 6.6), and passed 2 of 2 at `u18`. The diabetes demo (`demo`) was not run: its data was loaded on
      December 8, as a project ([Projects](#projects), item 7), after the runs were stopped.
   3. The five points, live, from the landing chat into the Agent panel: point 4 in every run, the last with the
      cluster as it is now: the earlier result's chip dashed and dimmed, its rows shown, gone after a change upstream.
      All five again at agent `u18`. Points 1, 2, 3 and 5 at agent `u15` and `u16`: one card, for the dataset
      recommended of the six a search found; the chat at its end, within 24 pixels, in every sample while the answer
      grew past the panel; one `edit_workflow` batch of three operators, two of them linked, after lookups executed
      together; a replay of all ten steps, the canvas empty until the batch and then showing it, and "Back to the
      chat" back to the chat.
9. Memory: the kind node holds about 10.6 GiB of the Docker VM's 16, and its pods ask for none, so when the VM runs
   out the kernel kills one of them: RustFS, the Dashboard Service and LiteLLM on December 7. While LiteLLM restarts,
   its callers get "Bad Gateway": the agent's model calls fail, and a chat cannot start. Free memory in the VM before
   an end-to-end run, and give each run the whole cluster.

## Manual And Auto Mode, Panel Edges And Whose Each Resource Is

On branch `t20/catalog`, December 8, 2026. From three points the
user raised that day, after the diabetes demo chose the unit "Small" by itself: the agent asks before it makes or
changes something, in a mode the person switches; the result panel is made taller; and the lists under "Your work"
say whose each resource is, without external resources for now.

1. Manual and auto mode: the mode is a message's. The React app sends it with each message, and a change of it
   reaches the answer under way, when the answer is to a message of the person's own
   (`frontend-react/src/features/agent/mode.ts`, `chat-client.ts`). The browser keeps the choice (`texera.agent.mode`),
   and it is manual until the person chooses auto. A message with no mode is answered in auto. The end-to-end tests'
   signed-in storage state sets auto (`e2e/support/fixtures.ts`).
2. What is asked in manual mode (`agent-service/src/agent/approvals.ts`, one thing at a time): the tool waits, the
   chat tells what it waits for (`ChatInfo.asking`: a question, lines of detail, options, the first being what the
   agent would do), and the person's pick comes back as `decide`. Switching to auto takes the first option of what is
   waited for. A stop ends the wait.
   1. Where to execute, when the agent chooses a unit or makes one (`use_computing_unit`, `create_computing_unit` in
      `tools/conversation-tools.ts`), unless the person settled on that unit before: its choice first, beside the
      person's other Running units and a new unit of each size the deployment makes.
   2. `start_workflow`: "Start a new workflow named …?", Approve or Decline.
   3. Every other tool that makes or shares something, as keeping a file as a dataset: "Go on with …?" with what it
      was given.
   4. Never asked: lookups, `edit_workflow`, whose changes are drafts everyone on the workflow sees, and `ask_user`.
      What is declined answers the model with an error that tells it to ask the person.
   5. What it executes waits as an execution, over the canvas and in the chat, until a person approves it (step 5 of
      the new workflow).
3. In the chat (`chat-thread.tsx`, `chat-composer.tsx`): what is waited for is a card at the end of the answer under
   way, its first option the primary button, in place of the line that says what the agent is at. The mode is a menu
   in the box ([the next round](#the-chat-in-its-window-cards-from-a-line-and-the-prompt-box)); it works while the
   agent answers.
4. External resources are off for now, by two switches. `AGENT_EXTERNAL_RESOURCES` (default `false`,
   `agent-service/src/config/env.ts`) leaves the agent without the Texera MCP Server's external-resource tools, and so
   without the `repositories` skill. `unlistedKinds` (`frontend-react/src/components/resource/kinds.tsx`) leaves the
   kind out of the sidebar and of a project's contents. The pages, the routes and the code stay.
5. Floating panels (`frontend-react/src/components/floating/`): the Execution panel could be resized all along, but
   its only vertical handle was an invisible 6-pixel strip inside the top edge, over the header that moves the panel.
   Each edge is now a 12-pixel strip that straddles the border and shows a line under the pointer, and the edge across
   from the dock, the top of the Execution panel, always shows a grip.
6. Lists (`components/resource/resource-item.tsx`, `ResourceByline`): each item shows Public or Private, the owner's
   avatar with "Yours" or "Shared by Alice Liddell", through the project or chat it reached the user by, and when it
   was made and changed. The Computing units, Projects and guest lists use the same part.
7. Checked: the agent service's specs (738), the React app's unit tests (1,495), both typechecks, eslint and prettier
   on the changed files. Live on the local cluster as Bob, with agent `u20` and React `u16`: the unit card first with
   "Small" recommended, the workflow's approval on the start page, the batch's approval in the Agent panel with its
   two operators, then "Auto" took the batch and the agent built, executed and answered; the Execution panel's top
   edge dragged it taller; the Workflows list showed "Yours" and "Shared by Alice Liddell through …"; no external
   resources in the sidebar. The chat and the workflow made for the check were deleted. Agent `u21` only leaves out
   sizes of a new unit that are the same as a smaller one: the local cluster makes one size.
8. A new unit of a cluster, made by the agent (`createComputingUnit` in `agent-service/src/api/resource-api.ts`):
   the request now carries the engine's memory (1G of a gibibyte or less, 2G of more) and the shared memory (64Mi),
   the defaults of the React app's dialog. It carried "NaN" for both, which the unit manager takes only of a unit
   that is not a cluster's: every new unit the agent made on a cluster was refused with a 500
   (`NumberFormatException` in `ComputingUnitManagingResource`). The user met it on the card's "A new Small unit".
   Agent `u22`. Tried live on December 8, once the VM had the memory for one more unit (item 9.6): the agent's own
   function made a unit as Alice, and its pod had the 2Gi limit, 64Mi of shared memory and `-Xmx2G`. The unit was
   ended and its catalog row deleted.
9. To do:
   1. No end-to-end run: the user asked for none. `projects.spec.ts` and `brain-imaging-demo.spec.ts` read the
      lists' new wording, unrun. `external-resource-demo.spec.ts` needs both switches of item 4 on.
   2. A pick leaves no mark in the chat once it is made: the card goes, and the step that follows says what was done.
   3. In a chat several people write in, anyone who may write can take the pick; the mode is changed only by the one
      whose message is answered.
   4. The Angular app has no switch and no card: its chats are answered in auto.
   5. The design page of the round before does not say any of this.
   6. Done on December 8, at the user's word: the Docker VM has 24 GiB (OrbStack's `memory_mib` 24576; the Mac has
      48). It had 16, with 15 used and 8 more swapped while four units were Running, and LiteLLM, which reserves no
      memory, was the first killed: 13 times, once during an answer ("Bad Gateway" in the chat) and once during an
      image build. Now the node has about 10 GiB available and nothing swapped. To restart OrbStack: `orbctl stop`,
      then `orbctl start` once `orbctl status` says Stopped (a start in the same second fails). The kind nodes and
      the Compose stacks that restart by themselves come back; `t20-build-pg`, `pr9278-postgres` and
      `pr9278-litellm` need `docker start`. The cluster's pods were ready two minutes later.
   7. The unit manager answers 500, not a refusal that says why, when a size it is given is not one
      (`Quantity.compareTo` outside the `try`, the engine's memory read with `toInt`).
   8. The Python language server never starts on the local cluster: `exec /usr/src/app/run_pylsp.sh: exec format
      error`, 1,517 restarts in a week. The image (`texera/pylsp:latest`) is built for this machine, so it is the
      script that cannot be executed. The editor of a Python operator has no completion there.
   9. An ended unit stays in the catalog: `GET /api/v1/computing-units` still lists it, while the apps' list of
      units (`GET /api/computing-unit`) leaves it out.

## The Chat In Its Window, Cards From A Line And The Prompt Box

On branch `t20/catalog`, December 8, 2026. From three points the
user raised on a chat of Alice's (rid 797, theirs: it stays): a model's card was not drawn, the chat on the start page
grew past the window, and the mode and model controls looked dated.

1. Cards (`frontend-react/src/features/agent/turns.ts`, `answerParts`): a card is drawn for a line that is a
   resource's link, and also for a line that begins with one and goes on after a colon or a dash, as
   `- [Name](/models/759): what it predicts`. What follows is a sentence under the card. The agent's rules still say
   to put the link alone on a line; Haiku 5.5 did not in that chat's first answer, so its five models were plain
   links.
2. The start page fills the window: its route asks for it (`staticData: { fullPage: true }` in
   `routes/_signed-in/_dashboard/index.tsx`, read by `app/dashboard-shell.tsx`; `Shell` takes `fullPage`). Before,
   the page grew with the chat and the window scrolled, so the list that follows its end
   (`components/use-follow-end.ts`) had nothing to scroll. Now only the messages scroll, across the page's width, and
   the box stays under them; the messages and the box are read in one column of 48rem in the page's middle. An empty
   chat's greeting scrolls from its top in a window too short for it.
3. "Latest" (`chat-thread.tsx`): a round button with an arrow over the list's end, shown while the reader is
   scrolled up. It floats over the messages, as in other chat apps, which the user asked to go by.
4. The prompt box (`chat-composer.tsx`): one rounded box that holds the picked resources, the words, and a row with
   attach and the mode at the left, the model and send (or stop) at the right. The mode (`mode-choice.tsx`) and the
   model (`model-choice.tsx`) are menus that open upward. The model is chosen for a new chat only: a chat that is
   there shows its model as words. The Agent panel's header no longer holds the model.
5. The list of messages is `relative` (`chat-thread.tsx`): what is placed out of the flow inside it, as the labels
   only a screen reader gets, is placed in the list and scrolls with it. Placed by the box around the list, which is
   `relative` for the "Latest" button, such a label made the Agent panel's body longer than the panel: a second
   scrollbar, with nothing under the chat. The user found it in workflow 790's chat.
6. Checked: the React app's unit tests (1,498), its stories' tests (53), the typecheck, eslint and prettier on the
   changed files. Live on the local cluster as Bob, with React `u20`: chat 797's first answer shows its five models
   as cards; the window does not scroll and the list does, opened at its end; "Latest" shows after scrolling up; the
   start page's box has both menus, and a chat that is there shows its model as words; in workflow 790's Agent panel
   only the list scrolls.
7. To do:
   1. No message was sent on the start page after the change, and no end-to-end run was made: that the list follows
      an answer as it grows there rests on the story `FollowsItsEnd` and on the list being bounded.
   2. The Angular app's chat is as it was.

## Results At Their Chips And Two-Line Cards

On branch `t20/catalog`, December 8, 2026. From two points the
user raised on the workflow editor. Their words: the result panel "floats basically everywhere... I have to drag and
move it to a proper location", and they want the result "co-located with that operator or location, maybe dashed from
the port"; operator names and descriptions "are all one line, so they're never shown completely", and should show
"multiple lines, while maybe hiding lines beyond two by default".

1. A result opens where it is (`features/workflow/components/result-chip-node.tsx`, `result-card.tsx`): a click on a
   result's chip opens a card that hangs under the chip on a dashed stem. The dashed line from the operator's output
   to the chip takes the card's color while it is open, and the chip is lit.
   1. The card is drawn in a layer in front of the canvas and of the panels that float over it
      (`components/floating/floating-front.tsx`, which the canvas stands with in one positioned box), at the place its
      chip has on the screen (`UnderChip`): as large at any zoom, it goes where the chip goes, and no panel covers it,
      wherever the user moved one. The layer is one place in front of the frontmost panel (`backPanel` in
      `area-context.ts` is where panels are stacked from), lets the pointer through, and cuts the card at the
      canvas's edges; a maximized panel hides it with the canvas.
   2. One result is open at a time. Its chip, its close button, Escape in the card or on the chip, and a click on the
      empty canvas close it, and so does the execution shown no longer having the result. It does not reopen by itself.
   3. The canvas slides, at the same zoom, until the chip and the card are where no docked panel covers them
      (`slideIntoView` in `workflow-canvas.tsx`, which `slideToShow` now uses too).
   4. The viewer resizes it by its right and bottom edges; it stays centered under the chip. A table's card starts
      520 by 400 and a visualization's 560 by 540, so that a chart 450 tall is whole; the browser keeps one size for
      each kind (`texera.workflowCanvas.resultCard.<kind>`).
   5. What is pressed, scrolled or copied in the card is its own: it is not in the canvas's element, its keys are
      kept from the canvas (`nokey`), and the chip's `chipEvents` keep the rest.
2. The seam between the features: the canvas takes `result?: (operatorId) => ReactNode` in place of `onShowResult`,
   as it takes `card` for an open operator, and keeps which result is open itself. The route gives it
   `ResultView` (`features/execution/components/result-view.tsx`), the rows a page at a time or the visualization,
   moved out of the Execution panel with its "From an earlier execution" and "Your last execution" line. The
   editor's `onSelect` went with the panel's need of it.
3. The Execution panel (`execution-panel.tsx`) keeps the Console and the Errors only, under a new id
   (`workflow-execution-output`, so a placement kept for the old panel is not read). It is minimized to a button
   that says how the execution stands until the user shows it (`startsMinimized` in `use-floating-panel.ts`), and a
   failure brings it up on the errors until the user minimizes it or the execution is no longer the one shown. Its
   header says of the user's last execution that none of its results is kept, or that they could not be read.
4. The card (`operator-node.tsx`, `lib/workflow/summary.ts`): the name takes up to two lines. Under the picture and
   the name, every setting side by side at the card's whole width, up to two lines (`summaryOf`, which replaced the
   first two settings of `summaryLine`). What is cut is said whole to whoever points at it: the name, and each
   setting on a line of its own (`settingsText`). The card's three buttons moved to a small strip on its top edge, at
   the right, so nothing on the card moves or is covered when they show.
5. A card that says its settings is now taller than the layout counts a card (64): 86 with one line of settings, 104
   with two, and 31 more with its status row. `operatorCard.height` and the kept places are as they were; the rows
   are drawn further apart for it (`rowSpread`), as they were for chips.
6. Checked: the React app's unit tests (1,515), its stories' tests (53), the typecheck, eslint and prettier on the
   changed files. Live on the local cluster as Bob (looked at only), with React `u22` on workflow 790: the names and
   the settings in two lines; the buttons on the top edge under the pointer; the chart's result in its card under
   its chip, whole, with the lit line and the stem, after the canvas slid; Escape closed it and gave the keyboard
   back to the chip; the panel minimized as "Execution Completed". With React `u23` on workflow 460, with the Agent
   panel moved off its dock: a table's card (20 rows a page, its pager at the card's bottom, the earlier execution's
   line) under its chip and in front of the Agent panel, whole after the canvas slid. The browser pane runs in the
   background, where a slide of 200 ms takes seconds: measure after it ends.
7. My choices, not the user's: one result open at a time; the card in front of every floating panel; the Execution
   panel without results and minimized unless an execution failed; the buttons on the card's top edge; every setting
   in the summary, not the first two; a size kept per kind of result.
8. To do:
   1. Done on December 11, after the merge of main: the end-to-end page object and specs that open a result by its
      chip (`openResult`, `result`, `executionState` for the minimized panel) were run, and two of their expectations
      were wrong. The minimized panel's button is named "Execution" alone, because a status inside a button is not
      part of its name. And a Projection after a Limit of 1 keeps "1 row". With both fixed, on the stack of
      `t20/*:m1`, 34 passed and the 4 that need a model were skipped.
   2. A wide table scrolls sideways inside the table, whose scrollbar is under its last row: the card's own
      scrolling shows it only at the bottom of a page. As it was in the panel.
   3. That an execution's results could not be read is said only in the Execution panel's header, which is minimized.
   4. The design page does not say any of this yet.

## Other People's Datasets And Models

On branch `t20/catalog`, December 8, 2026. From the user's ask for
"some more data, like models and maybe a few more datasets", by a creator other than alice and bob: "just some
placeholders to make it look more interesting".

1. `bin/texera-2-0/examples/community/load.py` registers charlie (Charlie Rivera), dana (Dana Whitfield) and erin
   (Erin Park), and loads five datasets and six models of theirs; its README lists them. The datasets are made-up
   rows the loader writes, the same on every run; the models are published equations (`equations/*.py`), each
   reading columns that a dataset of the same person has. Only the standard library; nothing is prepared first.
   `--replace` makes them again, and `--remove` deletes the eleven and leaves the accounts.
2. Each is shared with alice and bob, and nine of the eleven are also public. None is in a project.
3. `examples/loading.py` for it: a card may say `"public": true`; `load` takes no reader; `deployment_arguments` and
   `sign_team_in` are what `arguments` and `load_team` had inside them.
4. Loaded on the local cluster (`--gw http://127.0.0.1:18280`): eleven made. Checked: the six equations on worked
   examples and on the made-up rows, with the pandas of the main clone's `amber/venv`; the search as alice and as
   bob, with no project, finds 21 datasets and 24 models, the eleven among them; the catalog names the three owners
   to both; a second run of the diabetes loader still makes nothing.
5. Found on the way:
   1. alice and bob both have Diabetes research as their working project, so their lists show only what is in it:
      the eleven show once they look at all projects.
   2. The Models page was not in the sidebar on this cluster: a new install has the site setting
      `models_enabled` off (`default.conf`), though the page opens at `/alpha/models`. Switched on at the user's
      yes, as the administrator: `PUT /api/config/settings/models_enabled` with `{"value": "true"}`, which is
      what the Models switch under "Your work" on the administrator's Settings page sends. It stays over
      restarts, since the seeding at startup adds only the settings that are missing; a new database starts
      with it off again.
   3. A public dataset or model that was not shared with its reader says its owner by email ("Shared by
      charlie@example.com"), to a guest too: the Dashboard Service's search answers `ownerEmail` alone, and the
      catalog names the owners only of what was shared (`shared=true`). This is why each of the eleven is also
      shared with alice and bob.
6. To do: the user's word on putting the eleven into the project; the owner's name in the search's answer, so
   that a public resource says whose it is by name.

## Executing A Workflow From An Agent Outside Texera

On branch `t20/catalog`, built December 8, 2026. From the user's thought of "another sort of demo to show
how you can plug in Claude to Texera resources", with "whatever else accepts the MCP protocol", and the shape agreed
for a long call: one call that executes and waits a short while, and one that reads the execution and may wait.

Since step 5 of the new workflow ([Where Step 5 Stands](#where-step-5-stands)) an outside agent also reads and changes a
workflow, is seen at work on it by its name, and has what it executes approved by a person. This part is how executing
one was built, with what has changed since.

1. Three operations in the contract (`api/catalog/kinds/execution.tsp`, tag `Executions`), each a tool of the Texera
   MCP Server:
   1. `execute_workflow` (`POST /api/v1/workflows/{rid}/executions`, with `computingUnit` and `waitSeconds`, from 0
      to 50, 30 when left out) answers the execution: its eid, its state, who started it, and what each operator
      did, in flow order. It waits for the execution to end, and answers one that is still under way as it stands.
      A workflow that does not compile is answered as its failed execution, whose operators say what is wrong.
   2. `get_execution` (`GET …/executions/{eid}`, with `waitSeconds`) reads it again, at once or after waiting.
   3. `read_execution_result` (`GET …/executions/{eid}/results/{result}`, with `page` and `limit`, 20 rows when left
      out and 200 at most) reads the rows of a result it kept. A chart is refused with 409.
2. No second execution: while an execution of the workflow is under way (created, initializing, running or paused),
   `execute_workflow` creates none and answers that one, whoever started it. A unit has one place per workflow and
   gives it to the newer execution, so a second start would kill the first. This also makes a start that is sent
   again harmless. The check and the create are two requests: two starts in the same instant can both create.
3. Who answers them: the Resource Catalog Service, as it answers every route of the contract. The user, December
   8: the catalog "should be supporting all the resource-related semantics". It checks the caller and hands the
   request to the shared editing service, inside the cluster, which does the work.
   1. The catalog's handler (`resource/SharedEditingResource.scala`) implements the generated `ExecutionsApi`. The
      permission filter has checked that the caller may read the resource, and the handler checks that it is a
      workflow. `backend/SharedEditingService.scala` makes the call:
      1. As the caller, with the caller's token, which the Dashboard Service and the result service still check.
      2. To `SHARED_EDITING_ENDPOINT`, with 120 seconds for the answer, and over HTTP/1.1 alone: the service takes
         an offer to switch protocols, which Java's client makes by default, as the opening of a room's socket.
      3. It answers what the service answers, read into the contract's shapes. A refusal keeps the service's
         status and words. A service that cannot be reached, or that answers something else, is 502, and one that
         does not answer in time is 504.
      4. A row keeps a cell that holds nothing (`KeepsEmptyCells`), where the catalog otherwise leaves out what is
         absent.
   2. The shared editing service (`frontend-react/shared-editing-service/execution-api.ts`) does the work at
      `/rooms/{workflow}/executions…`, beside a workflow's graph. The gateway sends it nothing but the rooms' sockets.
      It holds the workflow as it stands in its room, saved or not, and makes the plan with the app's own
      `logicalPlan`, so the tool executes what the Run button would. It cannot tell the catalog from another
      caller inside the cluster, so it still opens the workflow as the person whose token the request carries.
   3. Behind it, the Dashboard Service creates the execution, sends its plan to the computing unit, which executes
      it, and says how it stands. The result service reads what it kept.
   4. The gateway has one rule for these paths (`routes.yaml`): to the catalog, with 180 seconds to answer where
      Envoy gives 15.
   5. The service takes the contract's shapes from types generated for the app's shared code (`src/lib/contract/gen/`,
      types alone, since step 2 of the new plan): it may import from the app only what `lib/` holds. `api/README.md` has the steps ("An Operation
      Another Service Does The Work Of").
   6. `http.ts` holds what the service's HTTP APIs share, and `api.ts` sends a request to the one it is for.
   7. The service reaches the backend through the gateway (`TEXERA_GATEWAY=http://gateway-svc`, in the chart and on
      the cluster): the Dashboard Service's own address has no result service behind it.
   8. Not done: the design has the catalog send an execution's plan to the computing unit. On the branch the
      Dashboard Service still makes the execution and sends the plan (`ExecutionCreator`), so a request goes
      catalog, shared editing service, Dashboard Service, unit. Moving that into the catalog is "What Is Left"
      9.1, for executions.
4. Warehouses (my choice): where the deployment keeps results in warehouses, the execution keeps them in the first
   of the caller's, as the app's Run does where none was chosen, and a caller with none is refused with 409. The
   request names no warehouse: a warehouse is not a resource of the catalog, so a caller could not find one to name.
5. Texera's own agent uses the same tools since step 5 of the new workflow.
6. Claude Code, hooked up: a configuration file with the endpoint (`<gateway>/api/mcp`) and a person's token as
   the `Authorization` header, then `claude --mcp-config <file>`; `mcp-service/README.md` has the steps ("An Agent
   Outside Texera"). Tried headless as charlie against the local cluster (`claude -p … --mcp-config <file>
   --strict-mcp-config --allowedTools …`, Haiku, a throwaway file outside the repository, so that no setting of the
   user's Claude Code changed):
   1. "Which models do I have": his two models, from `search_resources`.
   2. "Execute it on my computing unit and tell me which rows come out at the end", of a trial workflow by name: it
      found the workflow and the unit with `search_resources`, called `execute_workflow` and
      `read_execution_result`, and answered the three rows, in 7 seconds.
   3. "Start an execution without waiting, then check on it until it has ended": `execute_workflow` with
      `waitSeconds` 0 answered it initializing, `get_execution` with `waitSeconds` 50 answered it completed, and
      `read_execution_result` its rows.
   4. A connection Claude Code keeps: its entry for the server names a command that signs in each time it connects
      (`headersHelper`), so no token is stored and none runs out. `bin/texera-2-0/examples/mcp_headers.py <login>`
      is that command for one of the examples' people; the README has the `claude mcp add-json` line. On
      December 8, at the user's word, their Claude Code on this Mac was given the server so, as `texera`, for every
      folder (user scope), signed in as bob: `claude mcp get texera` answered connected, and a headless question
      without `--mcp-config` was answered from `search_resources`. `claude mcp remove texera -s user` undoes it.
7. Checked: the catalog's nine tests of the routes against a stand-in for the shared editing service
   (`ExecutionsSpec`), with its other specs (62 tests in all); the service's nine tests
   (`execution-api.test.ts`) among the React app's 1,524, with `tsc`, ESLint and Prettier clean; the contract's 19
   tests, its format, types and drift check; the Texera MCP Server's 25 tests, types and format; the agent
   service's types and format. Live through `/api/mcp` as charlie, by way of the catalog:
   1. The three tools, and Claude Code headless once more with the request of item 6.2.
   2. A wait of 36 seconds for an execution of 45 (a Sleep operator), which neither the gateway nor the catalog cut
      short.
   3. The refusals: a resource that is not a workflow, another workflow's execution, an operator that kept
      nothing, a unit he may not use.
   4. From outside, the service's own paths answer nothing of an execution.
   5. Before the catalog was put in front, with the same code in the service: three starts in a row answered with
      the one execution, and a change made in a room was still saved with the service behind the gateway.
   6. No end-to-end suite was run. Everything made for the trials was removed: the workflows with their
      executions, the warehouses and the units.
8. Found on the way:
   1. An operator whose result an earlier execution kept counts no rows in, and the operators before it count
      none. Claude called those counts odd, so the tools' descriptions say it now, and on the next try it read them
      as a reused result.
   2. An execution keeps the result of an operator that nothing reads from, and of one marked to keep it: the
      trial's source kept none, which the description of `read_execution_result` says.
   3. A unit that was ended keeps its catalog row: `DELETE /api/v1/computing-units/{rid}` answers that a unit is
      deleted through its own service, and that service only ends one. The trial's row was removed in the database.
   4. A body the catalog cannot read, such as one without a field the contract requires, is answered by
      Dropwizard's own mapper: `{"code": 400, "message": "Unable to process JSON"}`, which is not the contract's
      shape and does not say what is wrong. It is so for every route with a body. The Texera MCP Server checks a
      tool's arguments first, so an agent does not meet it.
9. On the local cluster: the Resource Catalog Service at `t20/*:u11`, the shared editing service at `u17` and the
   Texera MCP Server at `u14`. The route's rule, the catalog's `SHARED_EDITING_ENDPOINT` and the service's
   `TEXERA_GATEWAY` were set with kubectl, as the chart has them.
10. To do:
    1. The user's word on the warehouse choice (item 4).
    2. The catalog sends an execution's plan to the computing unit itself (item 3.8). Not now: on December 8 the
       steps for it were listed for the user (the execution code out of the Dashboard Service's module, the
       catalog making the execution, the shared editing service answering only what the workflow is, then the
       apps' Run and the agent), who answered "i think we are fine".
    3. A caller cannot choose the warehouse, or stop, pause or resume an execution.
    4. An outside agent signs in with a person's token, which lasts a week; Claude Code can be given a command
       that signs in afresh instead (item 6.4), which needs the person's password where it runs. An app that is not
       on the user's machine, such as claude.ai or ChatGPT, would need the endpoint on a public address and a
       sign-in of its own (not looked into).
    5. A way to remove an ended unit from the catalog (item 8.3).
    6. A body the catalog cannot read is refused in the contract's shape, saying what is wrong (item 8.4).

## Environments, Builds And What Each Execution Ran In

1. Design: the last slides of "Unified Resource Management Microservice Architecture"
   (https://claude.ai/artifact/5E2TDhLX8BbghrjDroUsDt) and the plan built on them, "Environments And Compute"
   (https://claude.ai/artifact/ExrJRZ9DMGmi9xSAnZewKd), both private to their author's account. The database is made
   fresh from `sql/texera_ddl.sql`: no update script, and nothing kept from an earlier schema.
2. The model:
   1. An environment is a resource. Each version adds requirements to the version it is based on, down to a version
      of Default, which brings Python. A version never changes: a change is a new version.
   2. Default, Plotting, Scikit-learn, Hugging Face and Reddit come with Texera (`amber/environments/*.txt`). The
      catalog makes them when it starts, owned by the system account (uid 0, which the DDL makes) and public. A
      release that changes a list adds a version; a version an administrator added stays until then; a built-in
      an administrator removed stays removed (the site setting `environments.removed_builtins`).
   3. An administrator acts for the system account: OWN on what it owns (`ResourceAccess`). What the system account
      owns is shared with no one and put in no project.
   4. A version is built once for each Python runtime (the digest of `amber/requirements.txt`), hardware (CPU, and
      GPU for a version marked gpu) and processor. A build holds only what its version adds and stacks on the build
      of its base for the same three; a GPU build stacks on GPU builds all the way down. `build_key` names a build,
      its directory and its archive before it is built.
   5. Tables: `environment`, `environment_version`, `environment_build`, `execution_environment` (the version and
      the build each Python operator of an execution ran in) and `computing_unit_node`.
3. The contract: `api/catalog/kinds/environment.tsp`, on the routes every kind has
   (`api/catalog/kind-routes.tsp`): `/v1/environments`, `/{rid}`, `/{rid}/project`, `/{rid}/versions` and
   `/{rid}/versions/{vno}`. Its access list is the generic one. Agents have `list_environments`,
   `create_environment` and `get_environment_version`.
4. Done:
   1. The tables, the contract and the catalog's routes (`EnvironmentsResource`), with the logic in `common/resource`
      (`Environments`), for the compiler and the unit manager to share. Making a version asks for its builds: rows
      that wait as PENDING until the unit manager makes them (5 below).
   2. The permission filter also reads the kind from a kind's own routes (`/v1/environments/{rid}`), so a rid of
      another kind is not found there.
   3. The Dashboard's `/api/environments`, each user's `virtual_environments`, is gone.
   4. The requirement grammar and the built-in lists are in `common/util` (`org.apache.texera.common.python`); the
      build copies the lists onto the classpath.
   5. Builds are made:
      1. The builder (`environment-builder/build.py`, image `bin/dockerfiles/environment-builder.dockerfile`) makes
         one build at its place under `/var/lib/texera/environments`
         (`<environment>/<version>/<hardware>-<arch>-<the first 12 of its key>`), the path every machine of a unit
         has it mounted at. For
         Default: `uv python install` and a venv on that Python with pyamber's packages. For any other: a venv on
         Default's Python whose `_texera_bases.pth` lists the site-packages of every build under it, nearest first
         (Python reads no `.pth` in a directory another `.pth` added, so all are in the one file). The packages of
         the build under it are the constraints of `uv pip compile`, so only what the version adds is installed. It
         packs the build with zstd, PUTs it to a presigned link and says on its last line what it holds, or why it
         failed. `serve.py` runs builds behind HTTP, for Docker.
      2. The unit manager (`computing-unit-managing-service/.../environment/`) takes a round every 5 seconds
         (`EnvironmentBuilds`): it puts each build its builder made into the file space (`BuildImporter`: the
         archive checked against its digest and size, unpacked at the build's place, its manifest written last,
         beside its folder), off the round's thread and under a lock of the build's own; it records what each
         build's manifest says (READY with its Python, its packages and its archive's digest and size, or FAILED
         with why); fails each build that stacks on a
         failed one; starts again one its builder lost, twice in all; fails one that runs past its hour; and starts
         the oldest builds of its runtime and processor whose base is READY, two at a time. Starting is serialized by
         an advisory lock, so any number of managers may take rounds.
      3. Where a build runs: on Docker, the `environment-builder` service (`TEXERA_ENVIRONMENT_BUILDER_URL`), on a
         network of its own with the manager and the object store. On Kubernetes, a Job each in the units'
         namespace: not root, a read-only root filesystem, no capabilities, no service-account token, out of the
         Linkerd mesh, and a network policy (`environment-builder-network-policy.yaml`) that lets it reach DNS, the
         object store, and ports 80 and 443 anywhere but the cluster's networks and the metadata endpoint. Installing a
         package runs its code, so the builder holds no key: its links are signed by the manager.
      4. The bucket `texera-environments` is made by `rustfs-init`, the chart's init job and `storage.tf` on AWS.
         It holds the builds' archives, which the unit manager reads to put each build into the file space. The
         units' S3 user (`texera-unit`) reaches the large-binaries bucket alone.
      5. Settings: `environments.builds` in `common/config/src/main/resources/environments.conf`, each with its
         `TEXERA_ENVIRONMENT_*` variable. A GPU build takes torch from PyTorch's CUDA 12.9 index (`cu129`), which
         has torch 2.13.0; its CUDA 12.8 index does not.
      6. Checked on December 12, 2026, on the Docker test stack made fresh with the branch's images: the builds of
         the five built-ins became READY in 5 to 15 seconds each (Default 147 MB, Hugging Face 235 MB, Plotting
         73 MB, Scikit-learn 47 MB, Reddit 0.5 MB), and Hugging Face's CUDA build in 2 minutes 21 seconds
         (3.2 GB). An environment made through `/api/v1/environments` on Plotting with `nltk==3.9.1` was READY
         seconds later, its archive 4.2 MB with nltk and its four dependencies only. The units' S3 user read a
         build and could not write one. On kind, Jobs with the runner's security settings built Default and a
         build on it through the pool's name of the object store.
   6. The pages:
      1. React (`frontend-react/src/features/environment/`), on the generated client. `/environments` lists the ones
         that come with Texera, the user's own and those shared with them, or in a project those in it, each with
         its newest version and how far its builds have come. New environment makes one on Default or on any the
         user may read. `/environments/{rid}?version=N` shows a version: what it is based on, its Python, the
         packages it adds, what it is built for, and its builds (waiting, building, ready with every package it runs
         with, or failed with the builder's reason), asking again every 3 seconds while one is being built. New
         version starts from the newest version; a version of Default names its Python instead of a base. When
         what the newest version is based on has a newer version, Move to version N makes a version on it. A
         built-in reads "Comes with Texera", and nobody shares it or puts it in a project.
      2. The Angular app (`python-environment.service.ts`): its Environments page (`/user/python-venv`) lists the
         user's own and saves a change of packages as a new version.
      3. Checked on December 12, 2026: the React app's 1,524 unit tests, and the Angular specs of the service, the
         page and the property editor (338). On the Docker test stack, with the dashboard's image built again for its
         Angular app, `e2e/environment/environments.spec.ts` passes on both apps: in React an environment made on
         Default with tabulate was READY within 20 seconds, its second version too, and it was deleted; in Angular
         one was made, changed into a second version and deleted, all in the catalog. With every other end-to-end
         test but those that ask the model (`ai/` and `project/`), 35 pass on the two apps, and each app skips the
         other's environment scenario.
   7. Runs use builds:
      1. The computing unit's image has no Python and no Python packages
         (`bin/dockerfiles/computing-unit-master.dockerfile`, and the worker's): it sets
         `TEXERA_ENVIRONMENTS_UNIT_PYTHON=builds`, and its Python workers run the interpreter of a build it fetched.
         Outside the image, as in tests and `bin/local-dev`, the unit runs the Python `udf.conf` names for every
         version (`local`, the default), which needs pyamber's packages and those of every environment a run uses.
         `build-images.sh` layers the unit over the plain JDK image of the Dockerfile's runtime stage.
      2. An operator that runs Python is `RunsInEnvironment`: its `environment` property picks an environment by its
         id, and its type may need one that comes with Texera (`requiredEnvironment`): Plotting for the
         visualizations that import plotly or wordcloud, and Scikit-learn, Hugging Face and Reddit for theirs. The
         operator metadata says it. The Python UDFs no longer have `defaultEnv` or `envName`, nor do the examples.
      3. Compiling binds each Python operator to a version and its builds (`CatalogEnvironmentResolver`): the newest
         version of the environment picked, which the user must be able to read and which must be the one the type
         needs or be based on it at any depth; without a pick, the newest version of the one the type needs, or of
         Default. A built-in an administrator removed, an environment not based on the one needed, or one the user
         cannot read is a compile error that says so. The plan carries the version and its builds for this runtime,
         hardware and processor, top first (`StoredPythonEnvironment` in `storedplan.proto`).
      4. The unit runs them as it finds them (`MountedEnvironments`, behind `PythonEnvironments`): every machine of
         a unit has the file space's folder of environments mounted read-only at `/var/lib/texera/environments`,
         and fetches nothing. Before a run starts, each build of the chain is looked for at its place, by its
         manifest; one still being made is waited for, up to `environments.unit.wait-minutes`. A worker runs the top
         build's `venv/bin/python`: the builder makes each build a virtual environment at `<place>/venv`, whose
         `.pth` file puts the builds under it after its own, and whose interpreter links to the Python in Default's
         build. The console says "Waiting for nlp, version 2 to be built" and, only when it said that, "nlp,
         version 2 is ready (41.5 s)". A build that failed fails the run, with what its manifest says, and so does
         a unit that has no folder of environments.
      5. The manager writes each build's manifest into the file space, beside the build's folder
         (`environments/<place>.json`), before its row: what it holds (its archive's digest and size, its Python
         and its packages), or why it failed. A unit reads the manifests, never Postgres.
      6. Where the builds are: in the file space ("The File Space", below), which the unit manager writes: on
         Docker the volume `file_space`, on the local cluster a folder of its node. A deployment with no file space
         (`file-space.provider = none`, the default) makes no build.
      7. The pages: in React, an operator's card picks its environment among those based on the one it needs
         (`EnvironmentPicker`), and the operator menu greys out a type whose built-in this Texera does not have. The
         Angular app's property panel has the same picker (`EnvironmentSelectorComponent`).
      8. Checked on December 12, 2026. The unit's image has no `python3` or `python`. On the Docker test stack
         made fresh with the branch's images, the builder made the seven builds of the five built-ins in 15 seconds
         to 1 minute 50 seconds each (Hugging Face's CUDA build, 3.2 GB), each with its manifest beside its archive.
         The first end-to-end run failed every Python run: the unit looked for a build's interpreter at
         `<key>/bin/python`, where the builder makes `<key>/venv/bin/python`, and the specs' fake builds had the
         unit's layout; they now have the builder's. Then all 37 end-to-end tests but those that ask the model passed
         on the two apps in one run, each app skipping the other's environment scenario. Among them,
         `workflow/python-environments.spec.ts`: a UDF that imports tabulate fails in Default, and runs in an
         environment with tabulate picked on its card; a bar chart runs in Plotting, which its card offers as the
         environment it needs. Every other test that runs Python now runs it from a build the unit fetched. The unit
         tests pass: workflow-core's 1314, the operators' 3079, the compiler's 257, the compiling service's 352,
         amber's 3287 and `PythonEnvironmentIntegrationSpec` (on the unit's own Python), React's 1533, and the Angular
         specs of the environment picker, the property panel and the formly configuration. Two fail whatever the
         branch, on a machine whose git configuration says `gpg.format=ssh`, which JGit cannot read
         (`OPVersionSpec`).
      9. Checked again on December 12, 2026, on the kind cluster (`bin/texera-2-0/k8s/local/up.sh`) and on the
         Docker test stack, each made again from nothing, a fresh database included:
         1. The builder made the seven builds on both, in 5 seconds to 3 minutes 20 seconds each on kind, where
            Hugging Face's CUDA build (3.2 GB) has a builder of 2 CPUs. A builder's pod on kind has no
            service-account token, is not root, has a read-only root filesystem, no capabilities and no key, and is
            out of the mesh. Its network policy holds, as kind's network enforces policies: a pod with the
            builder's label reaches PyPI and the object store, and not Postgres, the unit manager, the catalog, a
            unit's engine or the metadata endpoint. On Docker the builder's network holds only the manager and the
            object store, and the builder reaches nothing else of the stack.
         2. A unit has no Python and fetches what it executes in: a new unit's pod fetched Default's build (148 MB)
            in 1.3 to 1.9 seconds and Plotting's (89 MB) in 0.8, from the cluster's own object store, which is what
            the first execution on a new unit costs; later ones fetch nothing. The units' S3 user reads and lists
            the bucket of builds, and cannot write, overwrite or delete in it, on both.
         3. All 37 end-to-end tests but those that ask the model passed on both, in 1.5 minutes on Docker and 1.6
            on kind (`E2E_UNIT=kubernetes`, every execution on a unit's pod), each app skipping the other's
            environment scenario. With the three demos loaded by their `load.py`,
            `workflow/demo-workflows.spec.ts` executed every workflow of the brain-imaging and diabetes demos on
            its owner's unit, on both: 3 workflows in 12 to 17 seconds, and 15 in about a minute. With Neuron-finder's
            workflow as it was before the fix below, it fails at that workflow, on `No module named 'joblib'`. A
            second run completes from the results the first kept, whose key names the build each Python operator
            ran in: it executes the code again only after a change.
            Both units log Iceberg's `CommitFailedException` "Branch or tag `main` already exists", which is not
            about environments; the executions complete.
         4. Found there and fixed:
            1. Plotting lacked networkx, which the network graph imports, and scikit-image, without which plotly
               draws no ternary contour: the images had both because `amber/operator-requirements.txt` installs
               scikit-image, which brings networkx. Plotting adds them, and `RunsInEnvironmentSpec` checks it. In
               Plotting's build on kind, both import and the ternary contour draws.
            2. The brain-imaging demo's Neuron-finder workflow loads a model saved with joblib, in a UDF that named
               no environment, so it executed in Default and failed at `import joblib`. `load.py` replaces
               `"{{environment:<key>}}"` with the id of the built-in of that key, and that UDF names Scikit-learn.
               A deployment that loaded the demo before has the old workflow until `load.py --replace`.
            3. The chat agent's using-models skill writes that same UDF, and the agent could not pick an
               environment: it was not offered the catalog's environment tools. It has `list_environments`,
               `get_environment_version` and `create_environment` now; using-models gives the UDF Scikit-learn,
               and python-udf says what Default holds and how to pick or make an environment. 5 below has what
               the agent picked.
            4. `workflow/demo-workflows.spec.ts`, above: nothing executed the demos' workflows without the model.
            5. Postgres ran out of connections on both after one run of the tests, and refused any new one (only
               psql's, so far): each service keeps the connections of its pool, and OpenFGA's 30, lakeFS's 25,
               Lakekeeper's 15 and Texera's services' took all 100. It now allows 250 on both (the compose file's
               command, and `postgresql.primary.args` in `bin/k8s/values.yaml`). Made again with it, the Docker
               stack went up to 102 connections in the same tests, with none refused; kind, upgraded with it,
               passed them again, the demos' workflows among them.
            6. A unit logs how long each fetch of a build took.
            7. The Compose stacks' notebook migration service was the published image, which reads who may open a
               workflow from `workflow_user_access`, a table this database does not have: fetching a workflow's
               notebook answered 500, and `ai/notebook-to-workflow.spec.ts` failed. `build-images.sh` builds it from
               this checkout now, as a thin layer like the other Scala services. The Helm chart leaves the tool off.
         5. The end-to-end tests that ask the model, on the Docker stack with the three demos loaded: the 5 of `ai/`
            and `project/` passed, the notebook's once it had 7 above. The diabetes demo passed (2 tests, 2.3
            minutes), and so did the brain-imaging demo, in 1.2 and then 1.3 minutes: the agent's two-input UDF that
            applies Neuron-finder names Scikit-learn, which that test now checks, its execution completed, and the
            answer named CA3. The agent made no environment, as Default or a built-in held what its code imported,
            and no unit logged `ModuleNotFoundError`. `external-resource-demo` skipped itself: it needs a dataset
            Brain-regions, which `prepare.py` has not made since the demo became the simpler one, and external
            resources are off (item 4 of "Manual And Auto Mode, Panel Edges And Whose Each Resource Is"). Not run on
            kind, which has no model key.
   8. Executions record what they ran in:
      1. Creating an execution writes a row of `execution_environment` for each operator of its plan that runs
         Python (`ExecutionEnvironments.record`, called by `ExecutionCreator` once the plan is made): the version
         and the build the unit fetches for it, by their ids, and the environment's name and version number
         besides, so the row still says what ran once the environment is deleted (`evid` and `bid` become null).
         The operator is named by its id in the workflow, as the execution's statistics name it, and the physical
         operators of one operator share its row. The Dashboard writes it, as units write no rows; a record that
         fails closes the execution as failed, as a plan that could not be made does.
      2. `GET /api/executions/{wid}/environments/{eid}` answers the rows, each with its build's Python and
         hardware, to whoever may read what the execution recorded: its starter, or someone who owns or was
         granted the workflow. Another who may read the workflow, as anyone may a public one, is answered none.
      3. In React, the statistics of an execution in a workflow's history have an Environment column when an
         operator ran Python: "nlp v2", linked to that version while the environment is kept, with its Python and
         hardware in its title. An operator that ran Python but has no statistics has a row too.
      4. The engine version an execution's request named (`engineVersion`), which nothing read, is gone from the
         Dashboard, the two apps and the agent, and so is `workflow_executions.environment_version`.
      5. Checked on December 12, 2026. The unit tests pass: the Dashboard's 3,297, the DAO's 75, the unit
         manager's 378, the catalog's 71 and the result service's 40, React's 1,587, the agent's 790, and the
         Angular specs of the two execution services (194); every project's tests compile. On the Docker test
         stack and the kind cluster, each made again from nothing with the branch's images and a fresh database,
         39 of the 41 end-to-end tests that do not ask the model passed, in 1.6 minutes on Docker and 1.7 on kind
         (`E2E_UNIT=kubernetes`); the other two are each app skipping the other's environment scenario. Among them,
         `workflow/python-environments.spec.ts` runs a UDF in Default, where it fails, then in version 1 of an
         environment with tabulate 0.9.0 and in version 2 with 0.8.10, whose result says 0.8.10; the statistics of
         each execution in the history name what the UDF ran in, "Default v1" and then the environment's "v1" and
         "v2", each linked to its version. The demos' workflows executed to their end on both, and their 13
         executions have 16 rows, each with its build.
      6. Found there: a request that names a field the Dashboard does not know is refused before anything else
         (400, "Unable to process JSON"). The Docker test stack's React app was a build from before this change,
         which still named `engineVersion`, so no execution was created on that stack until the app was built
         again (How To Run And Check, below). Kind serves the app's image, made with the change.
   9. A unit is a set of nodes, on Kubernetes:
      1. A unit made on Kubernetes may have worker nodes besides its main one: rows of `workers` when it is made
         (`WorkerNodeParams`: CPUs, memory, GPUs, the engine's memory, and how many nodes of that size), up to
         `kubernetes.max-num-of-worker-nodes-per-computing-unit` (4) in all. Each node is a row of
         `computing_unit_node` (`ComputingUnitNodes` in `common/resource`): the main node, MASTER, and each worker,
         with what it has, its pod, when it started and when it was let go. A local unit has its MASTER row and no
         workers. `GET /api/computing-unit/{cuid}/nodes` answers the rows, each with its pod's phase.
      2. Pods: the unit manager starts one for each node (`KubernetesClient`), labelled with the unit (`cuid`), the
         node's role and whether it has a GPU. The main pod runs `bin/computing-unit-master --cluster true`, at its
         name in the cluster's DNS. Each worker runs the same image as `bin/computing-unit-worker --serverAddr
         <that name>`, at its pod's address (`status.podIP`), with what the main pod has but the mounts. Every
         node's engine listens on port 2552 and says its roles in the cluster: `master` or `worker`, and `gpu`
         (`TEXERA_UNIT_NODE_HOST` and `TEXERA_UNIT_NODE_ROLES`). The main node is told how many nodes the unit has
         (`TEXERA_UNIT_NODE_COUNT`). A GPU node asks for the GPU resource and the GPU runtime class, with the same
         image: CUDA comes with an environment's GPU build.
      3. A network policy for each unit (`computing-unit-<cuid>-nodes`) lets its pods reach one another, on any
         port, as a mesh's proxy takes connections on a port of its own. The units' own policy lets nothing else
         reach a unit but the gateway, the Dashboard and the agent service, so no other unit's pod reaches them.
         The unit manager's Role may now make and delete network policies: a rule in `bin/k8s`
         (`workflow-computing-unit-manager-service-account.yaml`), the engine branch's to change (item 7 of What Is
         Left), as the builder's policy was. Ending a unit, by its owner or the idle sweep, deletes its pods and its
         policy and marks its nodes let go. Each pod goes by its name: the Role may delete a pod, but not all the
         pods that labels select at once (`deletecollection`).
      4. Placement: the cluster says each node's roles (`ClusterListener`, `GetNodeRoles`), and `NodePlacement`
         picks the node of each worker of an operator. An operator that prefers the coordinator, as a scan of a
         file does, stays on the main node. One that reads datasets or models stayed there too while only the main
         node's machine mounted them: the file space ended that ([its section](#the-file-space), items 11 and 12),
         and every node has the unit's folder. An operator that runs on a GPU goes round the GPU nodes
         (`OnRole("gpu")`, a new `LocationPreference`, stored as `ON_ROLE` with `locationRole`). Every other
         operator goes round all the nodes, the Python UDFs among them. The stored plan's format was version 4
         then, with new golden files.
      5. GPUs: a version marked gpu runs its GPU build on the GPU nodes of a unit that has any, and its CPU build on
         any node of a unit that has none, so Hugging Face still runs on a unit without a GPU. The Dashboard asks
         for the plan of a unit with GPU nodes (`PlanRequest.gpu`), and `CatalogEnvironmentResolver` binds the GPU
         builds for it.
      6. Environments on every node: before a run starts, each of its environments is looked for on every node that
         may run workers of its operators: on the main node, and on each other node by that node's
         `EnvironmentAgent`, which answers once the builds are there. A Python worker on a node that joined later
         looks for its environment there before it starts. Every node of a unit has the same builds, mounted from
         the file space.
      7. A run started as its unit starts waits for the unit's nodes, up to two minutes from the main node's start
         (`UnitNodesWait`), as Spark waits for its executors before its first job: a run's workers are placed on
         the nodes that are up when it starts, and a worker node joins seconds after its pod runs.
      8. When a unit's nodes cannot reach one another, the main node goes on with those that reach it, however
         few, and the others leave: Pekko's split-brain resolver keeps the oldest node, the main one, on a unit
         with workers. A worker that leaves ends its process, and its pod starts it again, to join anew. The
         default, the larger part going on, would end the main node when its only worker was lost, as a tie keeps
         the node of the lowest address, and a pod's address sorts before the main node's name. A run that had
         workers on a node that left fails, as before, since fault tolerance is off.
      9. The pages: in React, New computing unit has Worker nodes, rows of how many nodes and of what size, within
         the deployment's limits. A unit with workers says how many nodes it has in the list of units ("3 nodes"),
         which opens a table of its nodes: what each has, and its pod's phase.
      10. Checked on December 13, 2026. The unit tests pass: the Dashboard's 3,326, the unit manager's 389, the
          workflow core's 1,315, the compiler's 269, the compiling service's 353, the configuration's 118, the
          resource library's 66 and React's 1,591 (four of these failed under the load of a cluster starting and
          passed again alone); every project's tests compile. On the kind cluster, made again from nothing with the
          branch's images and a fresh database, 38 of the 42 end-to-end tests that do not ask the model passed
          (`E2E_UNIT=kubernetes`); the others are the environment scenario each app skips, and the demos' two,
          which passed once their data was loaded. Among them, `compute/unit-nodes.spec.ts` makes a unit of a main
          node and two workers, finds its three nodes Running in its list, and runs a Python UDF of three workers,
          each of which says the pod it ran in: one on each node. A probe of such a unit found its main node's log
          saying it has three nodes, its pods reaching one another on 2552, and another unit's pod reaching neither
          its workers nor its main node, on 2552 or 8085; ending it answered 200 and removed its pods and its policy
          within seconds and let its rows go, as ending a unit of one node did. On the Docker test stack, made
          again from nothing, 37 passed: the unit of several nodes skips itself there, as a unit is one node. The
          demos' workflows executed to their end on both, and their 13 executions have 16 rows, each with its build.
      11. Found there: ending a unit on Kubernetes answered 500, as the unit manager deleted the workers' pods by
          their labels at once, which its Role may not. Its main pod was gone by then, so the list of units let it
          go and the end-to-end test passed, but the workers' pods and the policy stayed. Each pod is now deleted by
          its name, and the end-to-end helper fails a test whose unit does not end.
5. Next, in order:
   1. The file space ([its section](#the-file-space)): a unit mounts its builds read-only from one shared folder
      tree. It takes the place of the cache of builds on each machine that stood here. Warm nodes come after it.
   2. The rest of the protocol for every kind: typed routes, creation in the catalog, verbs at
      `/v1/{kind}/{rid}/{verb}`, and the gateway checking tokens with a public key and asking the access check before
      a verb.
6. Known limits: an environment others are based on cannot be deleted, even when its owner cannot see theirs; a
   built-in that an administrator removed comes back only when the setting is cleared. On Docker, builds that run at
   once share the builder's container and its user; on Kubernetes each has a pod of its own. Archives that nothing
   uses are not deleted yet. A build that failed stays FAILED: building it again, after a failure that was not its
   own such as the package index being down, is a verb to add with the protocol's verbs; until then a new version
   is the way. An archive goes up in one PUT, which S3 takes up to 5 GiB: Hugging Face's CUDA build is 3.2 GB, and a
   bigger one needs a multipart upload. Code a UDF executes runs as the unit's user, who owns pyamber's code in the
   image: that code is writable as it is, so a UDF can change what later executions on that unit run, until the
   code is owned by root. A UDF cannot change a build: a unit has the builds on a read-only mount of the file
   space. On Docker the builder reaches what the host serves on
   all its interfaces, such as its SSH server; a builder's pod on Kubernetes reaches only the internet's addresses,
   the object store and DNS. On kind a builder reaches the Kubernetes API, which listens on the node's own network,
   where policies do not apply; without a token, only `/version` answers. On kind and AWS every service signs in to
   Postgres as its superuser. `amber/LICENSE-binary-python` still lists the packages the images bundled before
   builds brought them. The `repositories` skill, off with external resources, still says to copy a repository's
   code in rather than import its package, which an environment could now hold.
   Of a unit's nodes: on Docker a unit is one node, as a local unit is the one machine at its address. A unit's
   status follows its main pod alone; its list of nodes shows each pod. A node's pod that is deleted or evicted is
   not made again: a worker whose process ended starts again in its pod and joins anew, but a pod that is gone
   stays gone until the unit is made again. Runs with workers on a node that leaves fail, as fault tolerance is off.
   Worker nodes count toward no limit but their own (at most 4 for each unit): a unit is one of a user's 10 units
   however many nodes it has. Every node has the unit's builds mounted from the file space, and with them the
   unit's folder of the datasets and models it was given, so an operator that reads one runs on any node, a GPU
   node too. GPU placement was checked by the specs alone: this machine has no GPU.

## The File Space

1. Design: [`design/file-space.md`](design/file-space.md), approved on December 14, 2026. One folder tree holds
   datasets, models and environments, and units mount their part of it read-only. It has five stages; its Status
   table says where each stands, and each stage ends by updating it. Beside it,
   [`design/file-and-directory-management.md`](design/file-and-directory-management.md) makes the case for it, from
   use cases to evaluation, and [`design/file-space-questions.md`](design/file-space-questions.md) holds the
   questions asked after Stage 3.
2. Stage 0 is done (`29b4549fd`, `980edb3e0`, and the commit that added this section). The module
   `common/file-space` (sbt project `FileSpace`) holds the conformance check: `sbt "FileSpace/stage"`, then
   `common/file-space/target/universal/stage/bin/file-space <folder> [--read-only <mount>]`. A storage is supported
   when its folder passes.
3. What Stage 0 decided. Its measurements are in the design note, under "What Stage 0 Found".
   1. One machine: a Docker volume, or a folder of the node. It passes every check and is as fast as the disk.
   2. Many machines: JuiceFS (1.4.2, its driver 0.34.0), with its metadata in PostgreSQL and its data in the S3
      store; trash off, its default cache times, the units' volume `ReadOnlyMany`. It passed every required check
      on a host and through its driver on three nodes, and a restart of its mount lost nothing a unit had open.
   3. SeaweedFS 4.57 is not supported yet: a hard link moves the file's time, and a restart of its mount breaks
      every file a unit has open.
   4. A unit mounts sub-folders of one shared read-only volume. A volume for each unit is not built.
   5. No run warms a build before its first use.
4. What it costs on many machines: a start of Python from the mount took 0.8 s for Default where local disk took
   0.5 s, and 2.4 s for `torch` with `transformers` where it took 1.1 s; with eight workers at once, 1.1 s against
   0.7 s and 4.3 s against 1.5 s. A build is imported once, in one to four minutes. A link takes 2.3 ms. One machine
   pays none of it.
5. Checked on December 14, 2026: `sbt "FileSpace/test"`, 90 of 90; the conformance check on a Docker volume, on a
   kind node's folder, and on JuiceFS and SeaweedFS, each on the host and in a pod of a three-node kind cluster.
6. For a trial like it: a kind cluster of several nodes beside the test stack needs the host's
   `fs.inotify.max_user_instances` raised (Ubuntu allows 128, and the test stack's node holds 91). Stage 0 stopped
   the test stack's node for its length instead.
7. Stage 1 is done (`7dca92450`, `9316b5427`, `405bfb87e`, `b9d0c6dd4`, `3a66cdc8a`, `69449722f`, `aab4baf05`,
   `c6914b2f7`, `cf0053a96`, `5026ba6fb`, and the commit that changed this item). The builds of environments are
   folders of the file space: the unit manager unpacks each finished archive into
   `environments/<id>/<version>/<build>/` and writes the build's manifest beside it, and every node of a unit has
   `environments/` mounted read-only at `/var/lib/texera/environments`. A unit fetches nothing, keeps no builds
   of its own, and cannot change one. The design note says the rest, under "What Stage 1 Built".
8. How a deployment provides the file space: `file-space.provider` (`TEXERA_FILE_SPACE_PROVIDER`), which is
   `none` unless it is set.
   1. Docker: the volume `file_space` of `bin/single-node/docker-compose.yml`. Mounting one folder of a volume
      needs Docker Engine 26.0 and Compose 2.26.
   2. Kubernetes: `fileSpace` in the chart's values, off as the chart has it, and the `local` profile of the 2.0
      layer, two volumes over one folder of the node. Only the local kind cluster turns it on.
   3. With none, the manager makes no build, and a run of a Python operator fails at once, saying that its unit
      has no folder of environments. A deployment on AWS is such a one until Stage 4 (item 9 of Kubernetes And
      AWS).
   4. Local development (`bin/local-dev`) is as it was: its unit runs the Python it is given
      (`environments.unit.python = local`).
9. Checked on December 14, 2026, on images of the stage's tree, with both stacks made again from nothing: the
   specs of each module the stage touches; the end-to-end tests that ask no model, of which 41 passed on Docker
   and 42 on kind, and none failed; and in a unit's pod, that the mount is read-only and a write to it is
   refused. An import took a second or less, and 6 to 7 s for Hugging Face's CUDA build (3.2 GB). On kind a new
   unit's first run of a Python UDF took 2.9 s and its next two 1.3 s and 1.2 s, by the unit's log, and none
   fetched or waited: the 1.3 to 1.9 s fetch of Default (item 2 of the December 12 checks above) is gone. The
   design note lists each check, and what was not run, under "Checked".
10. The file space goes with the database: the two are wiped together. `corepack yarn stack:down` and
    `bin/texera-2-0/k8s/local/down.sh` remove both. On a cluster that is kept, empty the node's folder
    (`fileSpace.local.nodePath`) after an uninstall: the manager does not start on the folder of another
    database, and says so.
11. Stage 2 (datasets and models as folders; LakeFS and the mounter leave) was done on December 15, 2026.
    1. A dataset or a model is a folder of the file space, a version a folder under it. The file service writes
       them, and a download is a link to the file service itself. Before a run, the Dashboard has the file service
       attach what the plan reads to the unit: hard links in the unit's own folder, which every node of the unit
       mounts read-only.
    2. No stack runs LakeFS or the mounter, and no service names either: the client, the settings, the columns
       and the licence entries are gone. Only the AWS files still name LakeFS (`bin/texera-2-0/aws`), until
       Stage 4. A Docker stack that was started before still has LakeFS's container: `corepack yarn stack:down`
       removes it too, and `docker volume rm texera-react_environment_builds` the volume Stage 1 stopped using.
    3. Checked on images of the stage's tree (`t20/…:s2`), with both stacks made again from nothing: every
       module's specs; the end-to-end tests that ask no model, of which 41 passed on Docker and 42 on kind, and
       none failed, the demos' 18 workflows among them; and by hand, a download and a cover through each gateway,
       the mounts in each unit's pod, and the three tools of "Executing A Workflow From An Agent Outside Texera"
       on kind. The design note lists each check, and what was not run, under "What Stage 2 Built".
12. Stage 3 (folders for UDFs, on every node) was done on December 15, 2026.
    1. A parameter of a UDF's code that names a version of a dataset or of a model gives the code the version's
       directory: `/var/lib/texera/mounts/<unit>/datasets/<id>/<version>`, read-only, on every node of the unit,
       and on Docker too. The plan names the version by its place in the file space (`datasets/7/3`). The
       Dashboard has the file service attach it whole before the unit is handed the plan, or a change to a paused
       operator, and the unit puts its own folder in front of the place.
    2. Someone who may not read the version cannot run the workflow: it fails when it compiles, as if the version
       were not there. A version that is unshared or deleted leaves the unit's folder within about a minute.
    3. pytexera's `DatasetFileDocument` opens a file of a version the operator's parameters name, from that
       folder, and refuses any other with a message to add a parameter. It asks no service.
    4. A unit holds no token of its user and no address of the file service: `USER_JWT_TOKEN` and
       `FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT` are gone from every stack. The unit manager no longer
       refuses to create a unit for want of a setting: that endpoint was the one it required.
    5. The stored plan's format is version 7: an operator's inputs list the versions its code reads.
    6. Checked on images of the stage's tree (`t20/…:s3`), with both stacks made again from nothing: every
       module's specs; sixteen rules removed in turn, a test failing each time; the end-to-end tests that ask no
       model, of which 43 passed on Docker and 45 on kind, and none failed, the new
       `workflow/udf-folders.spec.ts` among them, with its unit of three nodes on kind; and by hand, each unit's
       pod and container, and a download through each gateway. The design note lists each check, and what was
       not run, under "What Stage 3 Built".

## Kubernetes And AWS

Until November 30, 2026, only the Docker Compose test stack ran everything of this branch. It now runs on
Kubernetes too, and one deployment is up on AWS.

1. The layer: `bin/texera-2-0/k8s` adds to the chart in `bin/k8s` what it lacked: the React app, its shared
   editing service, the Resource Catalog Service, the Texera MCP Server, the Bio MCP service, their routes,
   and the addresses the agent service needs. Its templates are written as the chart's own and laid over it
   at install time (`install.sh`), since `bin/k8s` is the engine branch's to change (item 7 of What Is
   Left). The result service is the chart's own. The chart has four small changes of its own:
   `agentService.extraEnv`, `gatewayConfig.infrastructure`, the catalog token's audience for the result
   service, and `fileSpace`, which mounts the file space on the unit manager (off unless a deployment turns
   it on). Its README says the rest.
2. A local cluster: `bin/texera-2-0/k8s/local/up.sh <registry>/<tag>` makes a kind cluster and installs
   there. With `E2E_UNIT=kubernetes` the end-to-end tests execute on units that are pods: 34 passed, and
   both of the demo's tests (`--project=demo --no-deps`), on Haiku 5.5. The notebook migration tool is off
   in the chart, so its test fails there.
3. AWS: `bin/texera-2-0/aws` (Terraform in `cluster/`, and `deploy.sh`) made an EKS cluster `texera-beta` in
   us-west-2 with two Graviton nodes, S3 as the object store, and an application load balancer with a
   certificate. Texera answers at https://texera-beta.dknet-ai.org, which opens the React app. Since
   November 30, 2026 it runs the images of `e7faefd22` with the model key, at the user's word, and holds the
   brain-imaging demo, loaded by `deploy.sh demo` as bob with alice: their passwords are made there and kept
   in `.build/demo-passwords.json`, not the README's. The demo's test passed against it in 6.4 minutes;
   before the key, 31 of 31 end-to-end tests passed without a model. Its README says what is made, what is
   not done, and that Terraform's state is a local file that git does not hold.
4. What running there showed, and what was changed for it:
   - The React app could not make a computing unit of a cluster: it sent no memory for the engine and no
     shared memory. It now sends the Angular app's defaults (`engineMemoryOf` in
     `src/features/computing-unit/api.ts`).
   - On S3 itself, a result that a Python UDF writes was refused: botocore's default checksum trailer does
     not go with the catalog's signing. `create_rest_catalog` (`iceberg_utils.py`) now asks for a checksum
     only where an operation requires one. RustFS took either.
   - On Kubernetes the agent service asked the access control service for datasets and models, and found
     none: it is now told where the gateway and the File Service are.
   - The React app's image is built from the repository root (`frontend-react/Dockerfile`), since the app
     takes its logo and the operators' icons from the Angular app's assets.
5. Images: The deployment's are the thin layers of `b376ac928`, tagged again, since nothing of the backend
   changed until the catalog; the unit's has the changed `iceberg_utils.py` copied in.
   `bin/texera-2-0/build-images.sh <registry>/<tag>` now builds the whole set from this checkout in one
   step ([How To Run And Check](#how-to-run-and-check)), the environment builder's image included; the Docker
   test stack has run on images it built.
6. The catalog's two services: The Resource Catalog Service (`/api/v1`, port 9097) and the Texera MCP
   Server (`/api/mcp`, port 9099) are in the layer as `templates/resource-catalog-service.yaml` and
   `templates/mcp-service.yaml`, each with a switch in `values.yaml` (`resourceCatalogService`,
   `mcpService`). The catalog is given the database and the token key as the config service is. The MCP
   server holds no secret: it is told only where the gateway serves the API (`TEXERA_API_ENDPOINT`), and
   calls it with its own caller's `Authorization` header.
7. Their routes: `templates/routes.yaml` sends `/api/v1` to the catalog, and `/api/mcp` to the MCP server as
   `/mcp`, with five minutes for a request, since a tool call lasts as long as the Texera API takes to
   answer it. Both outrank the chart's `/api`, which would hand them to the Dashboard Service. The agent
   service is told where the MCP server is (`TEXERA_MCP_ENDPOINT`, in `agentService.extraEnv`).
8. Before the deployment on AWS has them: `deploy.sh cluster` again, which makes the two new repositories
   (`aws/cluster/main.tf` lists them, and `deploy.sh images` now says which repository or image is
   missing before it pushes any); the catalog's tables in the deployment's database, since Postgres
   applies `sql/texera_ddl.sql` only to a new volume; then `build-images.sh`, `deploy.sh images` and
   `deploy.sh install` with the model key. None of this has been done: the layer was only rendered
   (`RENDER=<file> install.sh`) and the Terraform only validated.
9. No file space on AWS yet: since December 14, 2026 a unit runs the builds of environments from the file
   space (The File Space, above), and the only profile that provides one is for a single machine. A
   deployment made from this checkout would build no environment and run no Python operator, and since
   December 15 its file service would not start: datasets and models are folders of the file space too. So do not
   deploy there from these commits until Stage 4 adds the profile for many machines; the deployment that
   is up still runs the images of `e7faefd22`, which fetch their builds. `aws/cluster/storage.tf` no longer
   lets units read the bucket of builds; that change was not applied, and not validated, as this machine
   has no Terraform.

## A Workflow Of Resources And Operations

On branch `claude/session-prototype-87ef29`, cut from `t20/catalog` at `9cff195ee`, December 19, 2026. From the
user's position for Texera 2.0, "Resource-Centric Collaboration between Scientists and AI Agents": people and agents
work on one graph of resources instead of in a chat. They accepted its design and a prototype in five stages that
day. On December 20, 2026 they replaced stages 3 to 5 and the session kind with a new plan: a workflow with two kinds
of nodes, resources and operations, and no backward compatibility.

1. Design: [`design/workflow-graph.md`](design/workflow-graph.md), which replaced `design/session.md`. A workflow's
   nodes are resources and operations, joined by "reads" and "makes" edges; one compiler turns it into the engine's
   plan. Its Status table says where each of its five steps stands, and each step ends by updating it. The items
   below tell what was built before it.
2. Until step 2, a workflow's document is today's, its operators and links: its page draws it as resources and
   operations, and step 2 replaces the document with the new shape.
3. Stage 0 is the design note. Stage 1 draws any workflow as a resource graph behind the editor's "Operators |
   Resources" switch, without changing what is stored; the note's "What Stage 1 Built" says what each piece is and
   what it showed. Its pictures are made from Storybook (`frontend-react/src/features/resource-graph/`) and from the
   diabetes demo.
4. Stage 2, part A, December 20, 2026: a session is a kind of resource, SESSION, that the catalog makes and lists, and
   the React app lists it and opens it at `/alpha/sessions`. The note's "What Stage 2 Part A Built" says where each
   piece is. First, the frontend's sign-in stopped being called a session (`lib/sign-in.ts`, `SignedInUser`,
   `useSignedInUser`). Part B, the same day: resources and operations are put on a session from its page, it is
   executed from there, and the chat on its right is the app's agent on its draft; "What Stage 2 Part B Built" says
   what each piece is and what it showed. Step 1 of the new plan took the kind away and kept the page's pieces.
5. Step 1 of the new plan, December 20, 2026 (the note's "What Step 1 Built"): there is no SESSION kind; a workflow's
   page opens on its graph, with what is on it on the left, the chat on the right and the people on top, and its
   operators are behind the toolbar's "Operators" switch until step 2. The Angular app is gone, with its CI job,
   `bin/local-dev`, `bin/local-dev.sh`, `bin/frontend-proto-gen.sh` and `docs/contribution-guidelines`. The Dashboard
   Service serves the API alone, and the site's address sends people to the React app at `/alpha/`: on the test stack
   its front does, on Kubernetes the chart's route, and in `bin/single-node` its gateway, which since part (b) of step 2
   runs the React app (`texera-react-frontend`) and the shared editing service too. A merge that changes `frontend/` or
   `bin/local-dev` meets their deletion here: keep them deleted. These had a page only in the Angular app, and the React
   app has none for them; their backends are still there:
   1. the administrator's Gmail settings (the account Texera sends its emails from) and computing-unit images;
   2. warehouses, which the React app only picks, for an execution and for the agent;
   3. the forum, the feedback page, search across kinds, the About page and the landing page (the React app's admin
      settings no longer show the Home, Forum and About switches);
   4. a workflow's form view;
   5. signing in with Google, Apple or ORCID: the React app has a username and password, and signing up;
   6. in the editor: importing a Jupyter notebook and the notebook panel (the notebook migration service has no
      client now), exporting a result to a dataset or a file, the Hugging Face model picker and the audio and image
      uploads of the Hugging Face operators, and the agents of the Angular agent panel (the React app has its chat);
   7. changing a paused operator's settings during an execution (`POST /api/executions/{eid}/updates` on the
      Dashboard, `POST /compile/update` on the compiling service): it still takes a plan, as no app sends it.
6. The test stack at http://127.0.0.1:18080 (Compose project `texera-react`) runs this branch: the images
   `t20/texera-*:session2`, built from it with `bin/texera-2-0/build-images.sh` on December 22, 2026 in step 4, at
   `278910ad9`, with the catalog, the Dashboard service and the React front built again at `14c8c5dbe`, the
   Dashboard service once more at `a0cc7fbcb` (its label says uncommitted changes: this note and the design note), and
   the catalog and the React front once more at `0c0b3037e` (the same), the
   four services Compose builds from it, and the React app from this worktree's `frontend-react/dist`, which the front serves through a bind mount, so a new
   `corepack yarn build` there changes what it serves. Single-node's gateway serves the same `dist` (`react-frontend`).
   The catalog and the agent find the shared editing service by `SHARED_EDITING_ENDPOINT` in `bin/single-node/.env`. On
   December 21, 2026 its database was made new from this branch's DDL (`yarn stack:down`, then `yarn stack:up`), as the
   new shape of a workflow keeps nothing of the old, and the diabetes and brain-imaging demos were loaded again: alice's
   project "Diabetes research" (6) with its 15 workflows (34 to 48), bob's three (52 to 54), and each one's "Local unit"
   (bob's 55, alice's 56). Workflow 57, "Undiagnosed diabetes risk in NHANES", in project 6, is the user's own:
   `.claude/drafts/workflow-graph/step-2/before-reset/workflow_57.py` in this worktree saved it before the reset
   (`save`), turned its operators and links into operations, results and reads (`convert`), and put it back with the
   same id (`load`), beside its saved content. That reset showed that the test stack did not start `react-frontend`,
   which single-node's gateway routes to since `fe9cf65d3`: the gateway opened no port, and every API call answered 502
   until the test stack named it among what the gateway waits for (`96dd1aaaa`). The agent's check on the stack made and
   deleted workflow 58 and chat 59. For step 2's pictures, alice made workflow 60, "TEST public copy for pictures", from
   41's content outside the project, and made it public. On December 22, 2026 the database was made new again, as step
   3 added the tables of results, and everything above was loaded again with the same ids; workflow 60 went with the old
   database. Workflow 57 on the stack was the same as its file but for the environments the loader fills, so it was put
   back from the file (`workflow_57.py load`, whose file now has `resultVersions`); a copy of it as it stood is in
   `.claude/drafts/workflow-graph/step-3/workflow-57-before-step-3.json`. For step 3's pictures, alice made workflow
   197, "TEST kept results for pictures", from 35's content outside the project, and shared it with bob to edit
   (an earlier one, 195, was deleted). After the fix of `801b77d69`, only `dashboard-service` was built again
   (`build-images.sh --only dashboard-service t20/session2`; its label names `801b77d69` with uncommitted changes,
   which were this note and the design note) and only its container made anew, with the key set as for
   `stack:up`: `IMAGE_REGISTRY=t20 IMAGE_TAG=session2 docker compose -f bin/single-node/docker-compose.yml -f
   frontend-react/e2e/stack/compose.yml up -d --no-deps --force-recreate --wait dashboard-service`. In step 4 the
   database was made new once more (`yarn stack:down`, then `yarn stack:up`), as step 4 added the table
   `operator_executions` and three columns of `workflow_executions`, and the two demos and workflow 57 were loaded again
   as above, with the same ids; workflow 197 went with the old database. A copy of workflow 57 as it stood before is in
   `.claude/drafts/workflow-graph/step-4/workflow-57-before-step-4.json`. For step 4's pictures, alice made workflow
   140, "TEST operation records for pictures", from 35's content outside the project, with executions 68 (hers) and
   69 (the agent's, which she approved), and workflow 143, "TEST reads a kept result for pictures", whose sort reads
   version 2 of the result 140 keeps (141), with execution 70; the agent's step made her chat "Execute this workflow
   as…". In step 5, on December 22 and 23, 2026, the images were built again from the branch (the Dashboard service's,
   the unit's and the catalog's once more after their last changes), with the services Compose builds and `dist`. The
   database was made new, as `workflow_executions` got `agent`, `target` and `awaits_approval`, and the two demos and
   workflow 57 were loaded again as above, with the same ids; workflows 140 and 143 went with the old database. A copy
   of workflow 57 as it stood before is in `.claude/drafts/workflow-graph/step-5/workflow-57-before-step-5.json`. The
   end-to-end tests execute on the administrator's unit 58, "End-to-end tests". Alice made workflow 230, "TEST Claude
   Code joins", and shared it with bob to edit: a real Claude Code added its chart there (executions 18 and 19, which
   bob approved). For step 5's pictures she made workflow 572, "TEST the diabetes demo, end to end", shared the
   same, with its chat 573 and the dataset "TEST-screening-cohort" (574). These stay on the stack.
   Before step 1, it ran `t20/*:s3`, built on December 15 from `t20/catalog` at `a945f3180` in the main checkout, with
   the app of that checkout. To put that back, from the main checkout's `frontend-react/`, with `ANTHROPIC_API_KEY` set:

   ```bash
   corepack yarn stack:down && IMAGE_REGISTRY=t20 IMAGE_TAG=s3 corepack yarn stack:up
   ```

   and then, from the main checkout:

   ```bash
   python3 bin/texera-2-0/examples/diabetes/load.py --gw http://127.0.0.1:18080 && python3 bin/texera-2-0/examples/brain-imaging/load.py --gw http://127.0.0.1:18080
   ```

### Where Step 2 Stands

On December 21, 2026, piece 2 of part (b) stopped part-way when the session building it ran out of usage; its work was
committed as it stood and pushed to the fork (`origin`, branch `claude/session-prototype-87ef29`) at `8ae867f9a`, at the
user's word. That noon the user had the session that reviewed it build the rest itself ("i want you to start working on
it directly. not rely on that builder anymore"). It finished part (b) that evening and part (c) that night.

Piece 2 asked for five things, and all are done: every file an operation reads comes through a read of a version node,
and the compiler refuses a setting or UDF parameter that holds a path (`heldValueProblem`); the agent names a version by
`rid` and `vno`, found with its tools; rules 4 and 5 hold in the room for the agent and for other people, and the canvas
shows the room's refusal; the operator canvas, the Operators/Resources switch, `plan.ts`, the agent's `toWorkflow` and
the old model are gone, and nothing converts the old shape; and the stack was made new, the demos loaded again, and the
pictures taken. Its commits, oldest first:

| Commit | What |
|---|---|
| `b8d40ade8` to `8ae867f9a` | Piece 2 as it stood when it stopped, pushed: the server on the new shape; the new canvas as the only editor; the app's and the agent's tests partly rewritten; the examples and their loaders on the new shape |
| `80c101dee`, `d103c0c15` | A save that only moves nodes writes no version (`WorkflowVersionResource`), which reverses choice 4 of piece 2; `zjsonpatch` goes from amber |
| `7e0087299`, `1616c3149` | The agent's specs on the new shape, and what they showed: a read error names the file, the resource and the version, never a path; an operation that reads only results of disabled operations is refused with why (`nothingRead`) |
| `c22bd5457`, `6acf66380` | The workflow library's tests on the new shape, and what they showed: the room takes a change back in the origin it is given (`keepRules`); a cycle's problem is keyed by every operation on it; reads stand in input-port order; `executablePart` leaves out what reads only results of operations left out |
| `2ce6bc6ee` | A guest sees which versions a public workflow reads (`publicVersionNode`, from the File Service's public reads) |
| `0fe50e0b6` | What the route's tests showed in the editor: only the page selects, which ended "Maximum update depth exceeded"; keys from a list a card's field opens stay in the card; a card open only to read offers no Remove; an added operation's card gives its first field the keyboard; an operation is renamed in its card |
| `20bad0143` | The agent panel reads `edit_workflow`'s `operations` and `delete`, and a reference names a version by `vno` |
| `bd5dd2edb` | The route's tests (with the room's refusals of rule 5 from the agent and of rule 4 from another person) and the stories on the new shape |
| `0dfc16c36` | Two saves are compared by the ids of their nodes and reads, so a workflow saved in another order, as a loaded example is, makes no version on its first move |
| `5eb299318` | A result's play button executes up to that result, not to its operation's first |
| `d49c65608`, `cb91632e8` | The app writes no path of a version: `ResourceChip` and `lib/resource-path.ts` go, a capsule is titled by the version's name, and the file chooser finds a version by its number |
| `e61f6bfa1`, `5e809037e` | `WorkflowDocument.addPort` and `removePort`, which nothing called, and `fast-json-patch` go |
| `18d4a9200`, `b771a4d85` | The README and AGENTS.md on the new canvas; two tests wait for the editor as its own tests do |
| `ac3fa5444`, `d2dc9c8c9` | The compiler: a run makes operators only for the target's maker and what it reads, and the editor's compile names why each operation it cannot compile cannot (`WorkflowToPlan.forEditing`); `WorkflowGraph` keeps rules 2 and 4: a port is a version setting, the operation's own parameter that takes a version, or its code, and the same read twice into one port is refused |
| `cc0cd54a5` | The route that told anyone who may read a workflow the owner of each dataset it reads goes (`/executions/{wid}/result/downloadability`): only the Angular app called it |
| `35e604aad`, `a9fe4de4b` | A version carries no importance; `WorkflowContents.differBeyondPlaces` takes the app's name, `sameButPlaces`; the forms of `WorkflowLineage` that took JSON text, which only specs used, go; the catalog's executions spec makes a user's token once |
| `91544e76a` to `cfe21565d` | The agent, from the review: its resource tools keep the File Service's words to themselves and describe any version; a count of an operation's rows leaves out the records of the same result; a refusal without words says that it named no rule; an execution says which result its records are of; a batch checks the versions it reads, names new operations `new1`, `new2`, and reads each thing once; the workflow state gives the workflow alone |
| `8452c5c1e` | The app's rules are the compiler's, one function each: a port is what the compiler takes as one, the same read twice into a port and an operation in a shape the rules cannot read are refused, and a cycle is refused only where a new read closes it |
| `56737fcbe` | The shared editing service saves a room in the name of whoever changed it last, not of someone who only looked at it through the rooms' API before the save |
| `6198f908e`, `d0992f4f5` | Only the test backend compares two saves but for places; AGENTS.md and the execution API say an execution up to a result is planned by the compiler |
| `96dd1aaaa` | The test stack starts the React app that its gateway routes to (`react-frontend`): without it the gateway opened no port, and every call to the API answered 502 |
| `edbea8543` | The room takes back only the part of a change that breaks a rule, and keeps the rest (`keepRules`, `takenBack`); a note changes through `changeNote`, an entry someone else removed stays removed, the room answers a change it cannot read with 400, and a setting that no longer gives a port takes away the reads into it |
| `bc0c6ec1a` | A version's popover asks for it by its ids (`versionedResourceQuery`, `publicVersionedResourceQuery`): for a guest as anyone may, and for whoever is signed in among what they may open, a private version shared with them too |
| `a08c2266a`, `012e45cd3` | A UDF's card closes its form once a parameter is declared (a declared one was taken for a refusal), names and describes for the keyboard a parameter that takes a version, and reads what is kept safely (`keptParameters`); a workflow's versions are a plain list (`historyOf`) |
| `064aa2541` | From a review of the canvas: a card on it keeps its keys and gives the keyboard back to what opened it (`under-node.tsx`); the canvas deletes what is selected itself; a read is a line the keyboard reaches, with a Remove button in its operation's card; a note opens from the keyboard; the rail offers no operators while a past step is shown; the canvas and the editor are split into smaller files (`use-canvas-selection.ts`, `use-canvas-view.ts`, `canvas-pointers.tsx`, `use-operation-settings.tsx`, `comments-panel.tsx`, `code-window.tsx` and others) |
| `792fc973f` | The canvas has React Flow measure again the nodes whose handles it lost (`useHandlesMeasured`): in one load in four, no line was drawn and no read could be started until the page was loaded again |
| `a2eb13685` | This section and the design's Status row, once part (b) was done |
| `d61f2a2f0` | A card is drawn in the part of the canvas that no docked panel covers, and the canvas slides to it once its operation is drawn (`cardRoom` in `use-canvas-view.ts`) |
| `ad9ceca6a` | The name over an operation lets the pointer through to the buttons of its result, which it covered |
| `355234962` | A card stays clear of a panel docked at the bottom too: it is only as tall as the room left and what it holds scrolls, and the canvas shows the card alone when the card and its operation do not fit together |
| `75ccd0fc8` | Execute, and executing up to a result, wait until the unit has told the socket all it holds (`settled`): pressed before, the execution the unit held took the place of the one asked for, and a refused start showed as "Completed" |
| `f4af5a3d4` | Part (c): the end-to-end tests on the new canvas: the page object (`e2e/support/apps/workflow-editor.ts`), `nameOf` in `e2e/support/backend.ts`, `e2e/support/workflow-content.ts`, every spec, and the README's lines on them |
| `65520ca5a` | The others see a pointer where it stopped: the room tells them where it is at most once in 50 ms, and where it stopped once those 50 ms are over (`point` in `lib/workflow/room.ts`). The canvas told it at most once in 50 ms and dropped the moves in between, the last among them |

Checked on December 21, 2026 at `792fc973f`: from `frontend-react/`, `corepack yarn tsc -b --force`, `lint` and `format`
pass, and so do the unit tests (120 files, 1,579 tests) and the storybook tests (16 files, 58); from `agent-service/`,
`bun run typecheck`, `bun test` (854) and `bun run format:check`; from `api/`, `bun run check-drift`. The Scala suites
were run at the commits that changed them, the last of which is `d2dc9c8c9`: the compiler's (292), the compiling
service's compile route (55), `Resource` (79), the catalog's (80, with `ExecutionsSpec` and the lineage specs run again
after `a9fe4de4b`) and `FileResolverSpec` (62) pass; amber's `org.apache.texera.web.*` ran 2,044 tests with one failure,
for want of Python, as when piece 2 stopped, and the translator verify specs need `python3.12`, which this host lacks.
One full unit run ended with an error React Query raised after `src/components/layout/sidebar.test.tsx` had finished
("window is not defined"), with every test passing; it did not come back when that file ran alone or in the full runs
after, and the layout is unchanged since step 1.

The test stack runs this branch (item 6 above). The pictures piece 2 asked for are in
`.claude/drafts/workflow-graph/step-2/pictures-2026-12-21/` in this worktree, not in git, at 1600 and 1920 pixels wide:
alice's diabetes workflow (41) as it first opens, its join "Estimate eGFR", a read refused because it would close a
cycle, and a public copy (60) as bob sees it. `piece2-shots.cjs` beside them took them.

Choices made in piece 2, as they stand:

1. A read's port and file are asked for in a dialog; where one port can take it and no file is needed, it is drawn at
   once. A read that would close a cycle is refused before anything is asked.
2. Delete skips operations someone else holds; reads stay anyone's to change.
3. A version put on a workflow that has it already is shown, not put on twice.
4. Reversed on December 21: a version is never changed once written, and a save that only moves nodes, or holds them
   in another order, makes none (`WorkflowContents.sameButPlaces`), as the record of an execution (step 4) names the
   version that ran.
5. A setting read from the canvas is hidden in the card and listed under "Reads"; a UDF parameter that takes a version
   says to read one from the canvas.
6. The two look questions stay with the user: whether a plain load is drawn folded into its resource, and whether an
   operation is a round mark or a labelled pill.

Limits found while finishing it, left as they are:

1. The engine's live result updates read only an operation's first output (`ExecutionResultService`, "using the first
   port for now"), so the tile of an operation's second result shows the first one's rows. Paging already takes a
   port. Step 3, where a result becomes a resource, keeps them apart.
2. The canvas offers no way to add a port to an operation, such as a UDF with more inputs or outputs: the React app
   never did.
3. A read is drawn only with the pointer: the keyboard reaches each line and removes it, but cannot draw a new one.
4. A screen reader hears a read of a version as "a version", not by the version's name.
5. When a card closes while the keyboard is in a list the card opened (a select or a menu, drawn outside the card), the
   keyboard is not given back to what opened the card.
6. A dataset the agent keeps under a new name (`keep_as_dataset` renames it in place) keeps its old name on the canvas
   until the page is opened again: the catalog's names of a version are read once (`versionNodeQuery`).

Part (c) put the end-to-end tests on the new canvas, each saying what it said before in the new words. Beyond the
words: a UDF parameter that takes a version is filled by a read from that version; in the test of a model the reader
may not read, the owner shares a workflow that reads the model and not the model itself, and the refusal is the
compiler's; the brain-imaging demo executes up to the chart, since an execution up to a result keeps only that result
and the kept ones; and the external-resource demo checks the lines from the repository's node and the links in a card to
the file and function each operation reads. Four product bugs the tests found are fixed above (`d61f2a2f0`,
`ad9ceca6a`, `355234962`, `75ccd0fc8`), each with a test that fails without its fix.

Checked on December 21, 2026 at `f4af5a3d4`: from `frontend-react/`, `corepack yarn tsc -b --force`, `lint` and `format`
pass, and so do the unit tests (120 files, 1,580 tests) and the storybook tests (16 files, 60). Each of the five commits
after `a2eb13685` was type-checked, linted and format-checked on its own as well, in a scratch worktree. On the test
stack, with the key in `ANTHROPIC_API_KEY`, `corepack yarn test:e2e` passed in 6.3 minutes: of the app's tests, 34
passed and the 2 that need Kubernetes (a unit of several nodes, in `unit-nodes.spec.ts` and `udf-folders.spec.ts`) were
skipped; then the diabetes demo's two tests, the two-person run among them, and the brain-imaging demo passed. The
external-resource demo skips itself on this stack, since `prepare.py` no longer makes Brain-regions: its spec was only
type-checked and read against the canvas.

The pictures of two people on one workflow, taken after that check, showed one more bug: a pointer moved quickly was shown to the other person short of where it stopped. `65520ca5a` fixes it, with a room test and a stronger check in `shared-editing.spec.ts`, each failing without the fix. On it, `tsc -b`, `lint` and `format` pass, and so do the unit tests (120 files, 1,581 tests), the storybook tests (16 files, 60) and `corepack yarn test:e2e` with the key: 37 passed and the same 3 were skipped, in 5.6 minutes.

Next: steps 3 to 5 of `design/workflow-graph.md`.

### Where Step 3 Stands

On December 22, 2026, at the user's word ("Start step 3"), this session built step 3 of `design/workflow-graph.md`: a
result a workflow keeps is a resource of the catalog, with versions. The note's "What Step 3 Has Built" says where each
piece is. Its commits run from `f8c25a251` to `801b77d69`, with the commit of this note after them, signed.

What it does, as the design says:

1. Whoever may edit a workflow keeps a result from the result's card (Keep), or from the canvas's menu on its operation,
   though not one whose operation someone else is editing. Every result's card opens on such a workflow, so that a
   result can be kept before it is made.
2. A kept result is a resource of the kind RESULT, owned by whoever executed its first version, which whoever may read
   the workflow and every source of a version may read. A run's close adds a version where no version has the key of
   the result's port, so a change to the operation, or to anything before it, makes the next result a new version, and
   the old ones stay. The tile shows the version that holds its rows ("v2"); the card lists the versions newest first,
   with how many rows each holds, who executed it and when, and shows the rows of any.
3. A run reads a version that has a port's key in place of computing the port, whoever made it. An operation it does
   not execute says it was reused, never that it made 0 rows. A run of someone's that read a version is found again
   as theirs, whatever warehouse holds the version's table, so their tile names the version too: the pictures showed
   that bob's did not, as his run read alice's table, until `801b77d69`.
4. A person puts a version on another workflow from the dialog's Results tab, and they or an agent read it into a data
   port, which the compiler makes a Stored Result operator.
5. Each output of an operation shows its own rows.

Choices made in step 3, as they stand:

1. An operation a run skipped says "Reused" (title "reused, not executed") where no saved result of it is read: the app
   never makes up a count. Where the run reads one, its rows are shown.
2. The version on a tile is the one that holds the rows shown, under the key the output has now, as the Dashboard tells
   with the saved results (`SavedOperatorResult.version`, from `KeptResults.versionsWith`): a result whose operation
   changed since the execution shows none. Matching versions to executions in the app was rejected, as an execution
   that reads a version has another execution's id.
3. Versions are made at close, up to half a minute after a run ends: the page asks for the execution's state every two
   seconds until it is closed, then asks again for the saved results and the kept ones.
4. Keep on the card follows "Execute up to": the canvas asks the page how to keep a result, or why it cannot be changed
   now (`Keeping`, beside `ExecutionUpTo`).
5. The card's list starts at the version that holds the rows shown; where none does, at the rows shown ("Shown on the
   canvas"); where nothing is shown, at the newest version.
6. The two look questions still stay with the user.

Not done, left as they are:

1. The Python export of a workflow ignores a read of a version of a kept result, and so does lineage.
2. A result cannot be deleted (405), and has no page of its own; the catalog has no Results page.
3. A guest sees no name for a version of a result, as no result is public.
4. The agent reads a version that is on its workflow, but cannot put one on.
5. The mock API answers the list of a workflow's kept results with none, computes only an operator's first output, and
   its saved results never name a version.
6. No end-to-end spec has a second person execute a workflow that keeps a result. The suite's second person, the
   reader, executes on a unit that the UDF folders spec ends, so a second spec on it would race that one.
   `KeptResultsSpec` and the pictures (bob's run) cover it.

Checked on December 22, 2026 at `94defdf96`, and still so at `801b77d69`, which changes only Scala: from `frontend-react/`, `tsc -b`, `lint` and `prettier --check .` pass
(note that `yarn format` is `prettier --check .`: it changes nothing), and so do the unit tests (121 files, 1,610
tests) and the storybook tests (16 files, 62). Each step 3 commit that touches the app was type-checked and
format-checked on its own, in a scratch worktree. The agent service's `tsc`, `prettier` on `src/**/*.{ts,tsx,json}`
and `bun test` (861) pass, so does the MCP server's `tsc`, and `bun run check-drift` in `api/`. The Scala specs of
what part (c) changed pass: WorkflowCore's `WorkflowResultStoreSpec` (7) and the Dashboard service's specs of results,
reuse, versions and live updates (264); after `801b77d69`, its specs of saved results and reuse (192) and
`scalafmtCheck` of the module and its tests. On the test stack, built anew from the branch with a new database,
`npx playwright test` with the key ran three times. The first had one failure: the put dialog's Models tab did not list
the model a UDF folders spec had just made, and that spec passed alone. The second passed 38 and skipped 3 (the two
that need Kubernetes, and the external-resource demo, which skips itself) in 7.1 minutes. The third, after `801b77d69`
with the Dashboard rebuilt, passed 37 and skipped 2, and the brain-imaging demo failed: the agent asked bob which of
his two units to execute on before it built anything, so it never showed among the people on the workflow, which the
demo checks before it answers the question. It passed alone (1.2 minutes), and the external-resource demo, which could
not run after it, skipped itself alone as before. Bob's second unit, "End-to-end tests", is the one the diabetes demo
gives each person; both demos check the agent's presence before they answer, a race older than this branch.

Next: step 4, below.

### Where Step 4 Stands

On December 22, 2026, at the user's word ("Start step 4"), this session built step 4 of `design/workflow-graph.md`: an
operation is a record. The note's "What Step 4 Has Built" says where each piece is. Its commits run from `c71f27d82`
to `0c0b3037e`, with the commit of this note after them, signed.

What it does, as the design says:

1. Every run keeps the document it ran as a version of the workflow, unless the newest version holds it already but
   for the places of its nodes, and the execution names that version. An operation's operator, settings and code, as
   they ran, are its node there.
2. As the Dashboard creates a run, it writes a row for each operation of the plan (`operator_executions`), saying
   whether the run executes it or reads a saved result in its place; as it closes the run, how each ended: completed,
   failed with the error the engine named it with, or stopped. It writes those with the close itself, and counts the
   rows of the run's results and makes their versions just before, so that nothing reads a run as ended without them.
   The first end-to-end run found a record that said "Ended, how is not known", and the second one that said "No rows
   counted": the app stops asking once a record says it ended, and the close wrote both a moment after it committed,
   until `c2432b261`.
3. A run names who asked for it: a person, or the agent for the person whose chat message it answers, with that
   message; and who approved it. In manual mode the agent now asks before it executes, and whoever picks Approve is
   recorded. The Dashboard records the message and the approver only when that person may write in the chat and the
   message is theirs.
4. The catalog answers an operation's records, newest first, and the history of what one made, run by run, back
   through the versions of kept results to other workflows, for whoever created the run or owns the workflow or was
   given it.
5. On the canvas, an operation's card has an Executions tab, and an execution opens to all it recorded; a result's
   card has a History tab, for the rows shown or the version chosen. A record in a list says who approved on a line
   of its own: the pictures found it cut off at 1600 wide, until `0c0b3037e`.
6. The lineage pages are built from the records: what ran, named as it ran, with who asked and who approved; a version
   of a kept result a workflow reads is among its sources, and a version an execution made is among its results; a
   result on a lineage page opens its history beside the graph. The pictures found a lineage that said alice's first
   execution kept nothing, though it made the first version of her kept result: her next run had taken the place of
   its result for that port (step 3), which deletes the port's row. Until `a45ed89ab`, the record and the lineage read
   only that row.

Choices made in step 4, as they stand:

1. A run by someone who may only read a workflow keeps its document as a version too, so running a workflow can add a
   version of it, which holds what they ran.
2. The record is the table `operator_executions`, after `operator_port_executions`. In the contract it is an
   `OperatorExecution`, under the tag "Operator Executions", served by the catalog: "record" was not used, as the
   app's records are rows of results.
3. The request that creates a run carries `askedIn` (the chat and the message's place), which the Dashboard checks
   against the chat, and carried `approverUid`, which step 5 replaced with an approval the Dashboard itself takes.
4. An agent outside Texera, over MCP, was recorded as the person whose token it holds; step 5 names it.
5. An operation's outcome uses the execution's codes (completed 3, failed 4, killed 5); none means the run is open, or
   was closed by a verdict (a unit lost, never started) with no ending of its log to say more.
6. `execute_workflow` asked before it executed in manual mode; since step 5 the execution waits instead.
7. A close reads the run's statistics once, for its counts and its operations' endings. Counting and making versions
   come before the close, by each Dashboard that tries to close it, as neither is written twice; only the one that
   closed it logs them.
8. Records are read by whoever created the run, owns the workflow or was given it (`ExecutionRecords.mayRead`); a
   public workflow's reader sees only their own. Within a record, the chat's words reach only the chat's readers, a
   resource's name only its readers, and the unit only whoever may see it.
9. A history is walked by the catalog, each record before those of what it read, up to 200, and names each operation
   as its record has it.
10. The new routes got their `x-mcp` in step 5.
11. A read of a result made on the workflow names its `operation` even where the run reused it.
12. On a lineage, an operation was executed when a shown execution recorded it completed, computed or reused, or
    failed; its names, and what feeds what, are those of the version that ran.
13. A lineage execution says whether the agent asked, for whom, and who approved; an approver adds a line to its box.
    A version of a kept result a workflow reads is a row of `lineage`, drawn as the canvas draws a kept result
    (Rows3Icon, the primary tint), with no page; its id is the version's, and it has no name but its number.
14. The lineage pages open a result's history in a panel beside the graph, composed in `app/`, as the lineage and
    execution features do not import each other.
15. The operation card's tabs are "Settings" and "Executions"; the result card's are "Result" and "History".
16. When a later run by the same person takes the place of a port's result, the earlier run's record and lineage take
    what it made from the version of a kept result it became, with that version's rows. A result that became no
    version says "No rows counted" on its record then, and is not among the run's results on the lineage.
17. The two look questions still stay with the user.

Not done, left as they are:

1. A run closed by a verdict has no endings for its operations until its log's ending replaces the verdict, and the
   app, which stops asking once a record says it ended, shows that only when the card is opened again.
2. The mock API answers neither records nor lineage.
3. The Python export still ignores a read of a version of a kept result (step 3).
4. A result an execution reused and made a version of no longer says, on the lineage, which execution it was reused
   from, once a later run takes its port's place.

Checked on December 22, 2026, the app at `14c8c5dbe`: from `frontend-react/`, `tsc -b --force`, `lint` and
`prettier --check .` pass, and so do the unit tests (123 files, 1,624 tests) and the storybook tests (17 files, 69);
the end-to-end spec of `3b9d82eb2` passes `tsc -p tsconfig.node.json`, `eslint` and `prettier`. The agent service's
`tsc` and `bun test` (868) pass, so does the MCP server's `tsc`, and `bun run check-drift` in `api/` (50 operations, 11
kinds, 17 MCP tools). The Scala specs of what step 4 changed pass: the Resource module's (86, `WorkflowLineageSpec`
among them), the catalog's (92, `LineageSpec` among them) and WorkflowCore's `ExecutionLogStoreSpec` (26). At
`c2432b261`, with `scalafmtCheck` of the module and its tests, every spec of the Dashboard service's
`org.apache.texera.web` ran: 2,057 passed and 2 failed. `ExecutionStartSpec` still expected the rule for saved results
that step 3 changed, that a unit refuses a saved result in another warehouse: `a0cc7fbcb` brings it to step 3's rule,
and it passes (18). `UnitStartReadsNoPostgresIntegrationSpec` starts a Python worker, which cannot start on this host,
as at step 2. The module's whole `test`, with the engine's specs, does not finish here: `PlanTextIntegrationSpec` waits
on a Python worker until the time limit. On the test stack, made anew from the branch with a new database (item 6 of
this part), and with the Dashboard service built again at `a0cc7fbcb`, `operation-records.spec.ts` passed alone (2
tests, 48.5 seconds), and `npx playwright test` with the key passed 39 and skipped 2 (the two that need Kubernetes) in
8.5 minutes. The brain-imaging demo failed as in step 3: the agent asked bob which of his two units to execute on
before it built anything, so it never showed among the people on the workflow, and the external-resource demo, which
follows it, did not run. Alone, the brain-imaging demo passed (1.1 minutes), and the external-resource demo skipped
itself, as before. After the fixes the pictures found, the catalog's specs pass at `a45ed89ab` (94, its two new cases
among them), and at `0c0b3037e` the app's checks above pass again, with the same counts. With the catalog and the
React front built again at `0c0b3037e`, their containers made anew and `dist` built again, `operation-records.spec.ts`
passed again alone (2 tests, 45.4 seconds), and the pictures were taken again of workflows 140 and 143
(`RESUME_WID=140 READER_WID=143`, which only takes the pictures).

### Where Step 5 Stands

On December 22 and 23, 2026, at the user's word ("Start step 5"), this session built step 5 of
`design/workflow-graph.md`: agents work through the contract. The note's "What Step 5 Has Built" says where each piece
is. Its commits run from `42dc7a969` to `5b98c914a`, with the commit of this note after them, signed. The branch, with
steps 2 to 5, was pushed to the fork on December 23, 2026, at the user's word.

What it does, as the design says:

1. An agent, the app's own or one outside Texera, reads a workflow, changes it and executes it with the same tools,
   which are operations of the contract (`workflow.tsp`, `execution.tsp` and `operator-executions.tsp` in
   `api/catalog/`). The catalog checks the caller, and the shared editing service does the work in the workflow's room.
2. A change is one batch, checked as a whole and made at once or refused with every mistake it has. A request that is
   not written as the contract says is refused with where in it the mistake is, on every route of the catalog. Everyone
   who has the workflow open sees a change as it is made, and the agent among those at work, by its name and whom it
   works for. Nobody is asked about a change.
3. What an agent executes in manual mode waits, as an execution whose state is "waiting": the workflow's page shows it
   over the canvas, and the chat in a card. Whoever may change the workflow, or the person it is for, approves or
   declines it. What starts is the version it was asked for with, whatever was changed since.
4. An execution, in the workflow's list and in the lineage, and an operation's record name the agent beside the person
   it worked for, and who approved.
5. An agent's execution ends at the first error an operator raises, and tells it with the traceback of Python code.
6. The diabetes demo is one story in one workflow (`bin/texera-2-0/examples/diabetes/README.md`), and its test runs it
   from end to end. A real Claude Code, connected as `mcp-service/README.md` says, did its part of the story too: asked
   in one sentence for a bar chart of what a workflow ends in, it found the workflow, added the chart in one batch,
   waited until bob approved the execution, and told what the chart shows, in 22 seconds on Haiku 5.5.

Choices made in step 5, as they stand:

1. Approval is a rule that agents are held to and not a lock: a request that names no agent (`Texera-Agent`) is a
   person's own, so whoever holds a person's token can ask as that person. An MCP client that gives no name is "MCP
   client", so manual mode holds for it too.
2. The person an execution is asked for may approve or decline it, beside whoever may change the workflow. Anyone else
   on the workflow sees the card with its buttons disabled, and who may answer.
3. An execution that waits is compiled once as it is asked for, so that one that cannot run is refused at once. A
   newer one of the same agent for the same person and workflow takes its place; nobody answering closes it after a
   day (`EXECUTION_CLOSING_UNAPPROVED_AFTER_SECONDS`), and so does its unit's end. It does not keep its unit from being
   collected, is not a workflow's latest execution, and is left out of the lineage. A replay cannot wait.
4. Approved, it starts as the person it was asked for, with a token of theirs for 15 minutes, whoever approves it. Its
   results are that person's, and it shows live on the page of whoever may use its unit; everyone on the workflow finds
   it in the list of executions. Where all units are one engine, as on the test stack, everyone sees it live.
5. While an execution is under way on the workflow, an agent that asks for another is told of that one, in manual mode
   too. One that waits does not count as under way, and the page approves none while another is under way on its unit.
6. An operation left without a setting or a read it needs is taken, and its `problem` says what it lacks; a batch is
   refused only for what is wrong. A setting given as null is cleared. A missing or wrong file name is answered with the
   version's files, 50 at most. An edit's answer leaves the settings out, and is never an error once the change is made.
7. A person's hold on an operation does not stop an agent's edit, as before; undo takes back only one's own changes.
8. Reading a workflow's graph is recorded as read by the chat; changing it and executing it are not.
9. An agent is shown in the room from its first request on, also when it only reads, and leaves two minutes after its
   last one. The marks at the operations it wrote last say where it is: it has no pointer, which would lie on a result
   for as long as it stays. The canvas follows the user's own agent once it has written something; one that works for
   someone else is followed when it is picked. The match is by the person's name in the room.
10. An agent's execution ends as failed at an operator's error; a person's own stays paused, for them to change the
    operator and retry. One still being prepared is no longer cleaned up because nobody watches it.
11. In the chat, an execution that failed or was declined is a failed line with why; reading how one went is not. A
    stop of the answer ends only the agent's wait: the execution goes on, or waits with its card. Choosing auto while
    an execution waits does not approve it. The card "Where should the workflow be executed?" stays in manual mode. A
    line names an operation by what the tools' answers call it, and leaves out an id nothing in the chat has named.
12. An agent's execution keeps its results in the first warehouse of the person it works for, as before.
13. No tool of the contract makes a workflow: an agent outside Texera works on one that is there. The app's agent has
    `start_workflow` for a chat that builds none, and is not offered it in one that does.
14. Every service answers its health at `/api/healthcheck`, a computing unit too.
15. In the demo the outside agent is alice's own and bob approves it: the results of an execution belong to whoever it
    is for, so her chart's history shows one person asking and another approving.

Found on the way:

1. The new stack did not start: the unit's health check was a method of the endpoint this step removed
   (`SyncExecutionResource`). It has the services' own now.
2. `edit_workflow` answered 404 though the change was made: the test stack gave the shared editing service the
   Dashboard's address in place of the gateway's, so it found no version to name. The stack gives it the gateway's.
3. The mode's own words in the app still said that the agent asks before it changes anything.
4. The licence list of the agent service lacked 81 packages that came with the MCP client before this step.
5. Asked which data there is, Haiku 5.5 names it in a sentence, which draws no card, in about one answer of ten (15 of
   156, with two wordings of the rule that did no different). The demo's test then asks to see it.
6. The agent service answered a path it does not have with 500, and still sent the headers the Angular app needed from
   it. It answers 404, and the package for the headers (`@elysiajs/cors`) is gone.
7. `external-resource-demo.spec.ts` had skipped itself since `e7faefd22`: it needs a dataset `Brain-regions`, which
   `prepare.py` makes no more. It passed here, run once with that dataset made from the atlas and
   `AGENT_EXTERNAL_RESOURCES=true`, and skips itself on a stack loaded as the READMEs say, as before.
8. The pictures showed seven things, all changed since: an agent's name lay on the result beside what it wrote last;
   Haiku called `start_workflow` in a chat that had a workflow, which was refused and drew a failed line; the chat's
   lines named operations by their ids, and nine tools by the names the model calls them; the list of executions did
   not say who had approved one; when a second person wrote in a chat, the agent first tried the unit of the one before
   and was refused, which the prompt keeps it from now, though not every time; and an operation that an agent added was
   placed after the first result it reads, so that a line from one further to the right ran back to it: it is placed
   after all it reads now (`placeNodes`).
9. A request with a wrong type in it, or without a field it needs, was answered with a bare 500: Dropwizard 4 brings
   Blackbird 2.16.1, which fails with this branch's jackson-databind 2.18.8 as it tells such a mistake
   (`NoSuchMethodError`). The catalog has Blackbird at databind's version now, and says what is wrong
   (`BodyInterceptor`).
10. Haiku named an operation by the name an earlier batch had given it, which holds in that batch alone, in 4 of 64
    chats, and was refused. `edit_workflow` says so since, and none of 64 did.
11. The Dashboard's search does not find a resource by its whole name where a part of the name starts with two letters
    and a digit, such as `sales-ab12`. It looks for each part by itself, and the index's tokenizer (`TokenMecab`)
    splits `ab` one way after a hyphen and another way at the start of a word. Apache main does the same. A test whose
    dataset had such a name failed in the last end-to-end run but one; the names the tests make end in digits alone
    since.
12. A chart is blank, and nothing says why, while `cdn.plot.ly` cannot be reached: the page a chart operator makes
    fetches Plotly from there, on Apache main too. One of the pictures showed it. Both demos' tests looked for the
    chart's frame, which is there all the same; they look for the drawn chart now.

Not done, left as they are:

1. An agent reads a version of a kept result only once a person has put it on the workflow, as before: it cannot put
   one of another workflow there by its `rid` and `vno`.
2. An agent cannot stop, pause or resume an execution, nor choose the warehouse.
3. That two executions do not start at once on one unit is kept by the page alone.
4. `gateway-agent-traffic-policy.yaml` in `bin/k8s` sends a chat's people to the same pod by a header no client sends
   (`X-Agent-Workflow-Id`), as before: with more than one pod of the agent service, two people in one chat could reach
   different ones. The default is one.
5. The Kubernetes layer was only rendered and checked, not deployed.
6. For up to half a minute after an execution ends, an operation's history and a lineage say that it runs: they read
   its record, which the Dashboard's closing job closes (`execution-closing.interval-seconds`). The list of executions
   reads its log, and knows at once.
7. A file attached to a chat is a dataset of whoever attached it, also in a shared chat: the others on the workflow read
   "A version you may not read" until its owner shares it.
8. The other services on Dropwizard 4 have the two versions that do not fit, as apache main has. There, the compiling
   service answers some invalid operator settings with a bare 500, and any of these services may stop at a mistake in
   its YAML without naming it. The fix for apache main is on the fork, in `fix/jackson-blackbird-version`, and is not
   merged here.
9. The search and the charts are as they were (11 and 12 above): only the tests were changed.

Checked on December 22 and 23, 2026. At `33419b4d3`, from `frontend-react/`: `tsc -b --force`, `lint` and
`prettier --check .` pass, and so do the unit tests (132 files, 1,710 tests) and the storybook tests (18 files, 73).
The agent service's `tsc`, `bun test` (310) and `format:check` pass, and so do the MCP service's (27 tests); in `api/`,
`bun run check-drift` (54 operations, 11 kinds, 23 MCP tools), `bun test` (19) and `tsc`. The app, the two services and
the contract also pass their type checks at each of the seven commits up to there; the one after them changes
end-to-end tests alone. The Scala specs of every module step 5 changed ran: the catalog's (101), WorkflowCore's
(1,249), WorkflowCompiler's (296), the unit manager's (283), and the unit's own, `ComputingUnitMasterSpec`,
`HealthCheckResourceSpec` and `ComputingUnitIdleCleanupSpec` (56). Of the Dashboard service's `org.apache.texera.web`,
with the engine's specs this step touched, 2,086 pass, 1 is pending, and `UnitStartReadsNoPostgresIntegrationSpec`
fails, as before: it starts a Python worker, which this host cannot. Of the compiling service's specs 157 pass, and 199
fail for the `python3.12` this host lacks. `scalafmtCheck` and `scalafixAll --check` pass for the modules changed, and
the licence lists of the agent service (135 packages) and the catalog (140 jars) match what is bundled.

On the test stack, made anew from the branch with a new database (item 6 of
[A Workflow Of Resources And Operations](#a-workflow-of-resources-and-operations)), `npx playwright test` with the key
passed 40 tests in 6.7 minutes, both demos among them, and skipped 3: `unit-nodes.spec.ts` and one of
`udf-folders.spec.ts` need Kubernetes, and `external-resource-demo.spec.ts` passed alone with its dataset and its switch
(item 7 above). The run before it had failed at the search (item 11). The two demos passed once more after it, with the
drawn chart looked for (item 12). The nine pictures in `.claude/drafts/workflow-graph/step-5/` are of the demo told once
by the app's agent, bob and a real Claude Code; the sixth was taken again after, with its chart drawn.

This was the last step of `design/workflow-graph.md`.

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

The dev server needs a backend: `TEXERA_GATEWAY` pointing at a gateway, such as the test stack's. The end-to-end tests run on `corepack yarn stack:up` (`frontend-react/e2e/stack`): bin/single-node
as a project of its own, computing unit included, with a front that serves the React app and the shared editing
service before the deployment's Envoy gateway. The front serves the app from `frontend-react/dist`, the build on this
machine, not from an image: `corepack yarn build` comes first after a change to the app, or the stack runs the build
before it. `IMAGE_REGISTRY` and `IMAGE_TAG` pick the images, which
`bin/texera-2-0/build-images.sh` builds (below); before it, the branch's were built as thin layers on the published
ones by the engine harness's `images/build.sh`, with the result service added by hand. The stack runs every service
single-node runs by default. The agent service is built from the checkout, since the published image starts its
executions the old way, and so is the Texera MCP Server. The notebook migration service and Jupyter are the published
images: this branch changes nothing of them but the name of a database connection. The tests in `e2e/ai/` need
`ANTHROPIC_API_KEY`, both where the stack starts and where the tests run; without it they are skipped.

The images, and the catalog's two services in the Compose stacks:

1. Images: `bin/texera-2-0/build-images.sh <registry>/<tag>` builds every image of the stack from the checkout, as
   `<registry>/texera-<name>:<tag>`: the Scala services as thin layers on the published ones (one sbt for their
   dists; the result service on the file service's image, the Resource Catalog Service on the config service's), the
   agent service, the two MCP services, the shared editing service and the React app from their Dockerfiles, and the
   notebook migration service and Jupyter as the published images under the new name. `--only <names>` builds some of
   them, and `--dry-run` checks what a build needs and prints what it would do.
2. The build's database: sbt generates the jOOQ classes from the database `STORAGE_JDBC_URL` names, with
   `STORAGE_JDBC_USERNAME` and `STORAGE_JDBC_PASSWORD`, which must hold `sql/texera_ddl.sql` as the checkout has it.
   The script stops when the address is unset or on port 5432, where another project's database answers on this
   machine, and when sbt could not generate the classes.
3. Resource Catalog Service: `resource-catalog-service` in `bin/single-node/docker-compose.yml`, on port 9097, with
   the settings of `.env` as the config service has them. Its image is one of `IMAGE_REGISTRY` and `IMAGE_TAG`
   (`bin/dockerfiles/resource-catalog-service.dockerfile` builds it whole, as the config service's does).
4. Texera MCP Server: `mcp-service`, on port 9099 at `/mcp`. It holds no secret, so it is not given `.env`: only
   where the gateway serves the API (`TEXERA_API_ENDPOINT`). The test stack builds it from the checkout
   (`mcp-service/Dockerfile`), as it builds the agent service.
5. Routes: The gateway (`bin/single-node/envoy.yaml`) sends `/api/v1` to the catalog, and `/api/mcp` to the MCP
   server as `/mcp`, where a tool call may be silent for five minutes. Envoy takes the first route that matches, so
   both stand before the Dashboard service's `/api/`, which took them until now. The test stack's front hands both
   to that gateway with everything else.
6. Agent service: `.env` tells it where the MCP server and the gateway are (`TEXERA_MCP_ENDPOINT`,
   `TEXERA_GATEWAY_ENDPOINT`), and it starts once the MCP server is healthy.
7. Local development: `bin/local-dev.sh` did not start the two services. On `claude/session-prototype-87ef29` it is
   gone, with the Angular app, since December 20, 2026.
8. What was checked: Docker Compose accepts both stacks' files, Envoy accepts `envoy.yaml` (`--mode validate`), and
   the build script prints its plan. No image was built and no stack was started with the two services.

The demo needs its data besides: `bin/texera-2-0/examples/diabetes/README.md` says how `prepare.py` makes it and
`load.py` loads it into the stack, as alice with bob on her team. Without it the demo's test is skipped. It takes about
two and a half minutes, and the model's answers differ from run to run. It is a Playwright project of its own, `demo`,
which runs once the others are over: beside the demo's agent, which executes one workflow after another on the one
engine, two of the other tests failed on November 27, 2026 (a stopped execution's record came late, and Lakekeeper
answered an execution "Authorization service is unavailable"). The demo alone:

```bash
ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=demo --no-deps
```

The brain-imaging demo needs its project likewise: `bin/texera-2-0/examples/brain-imaging/README.md` says how
`prepare.py` makes it and `load.py` loads it, as bob with alice on his team. Its test is the project
`brain-imaging-demo`, which runs after `demo`. The simpler version passed alone on November 30, 2026, in about four
minutes (the fuller one took 10.5):

```bash
ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=brain-imaging-demo --no-deps
```

To try it by hand, open http://127.0.0.1:18080/alpha/ as alice (`alice-password`) and ask the agent in the chat the
app opens on, or in the Agent panel of a workflow. Open the same workflow as bob (`bob-password`) in another browser to
work on it together. The brain-imaging demo has the same two, the other way round: bob builds, and shares with alice.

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
   gate, for what the React tests do not reach: the debugger, retry, a lost unit, expiry. A unit no longer calls
   the file service or the access control service: `DatasetFileDocument` reads the unit's folder, and nothing
   mounts ([The File Space](#the-file-space), items 11 and 12).
5. The agent, after the demo:
   1. The agent works on a workflow only where the catalog, the Texera MCP Server and the React app's shared editing
      service run: single-node, the test stack, and on Kubernetes the layer in `bin/texera-2-0/k8s`
      ([Kubernetes And AWS](#kubernetes-and-aws)). `bin/k8s` alone has none of the three.
   2. A file brought to the chat is a dataset at once, named after the file and the time, whether or not it is kept.
   3. A unit is used by its owner only (`COMPUTING_UNIT_SHARING_ENABLED` is off), so each person the agent answers
      needs a unit of their own.
   4. The agent reads a model's file, with a `FileScan`. A UDF can be given a model's folder on every stack
      since Stage 3 of the file space; the agent's skills do not use that yet.
   5. Fourteen source files of `bio-mcp-service/` (its modules, API clients and utilities) have no license header, as
      on the prototype, and the service has no `LICENSE-binary`. Where those files came from must be settled before
      the service goes upstream: the header check would fail on them.
   6. The MCP servers are a setting of the deployment, the same for every user, without a credential per user.
   7. The React chat has no way yet to tell the agent about one operator, as the Angular app's "Send feedback to
      agent about this operator" does.
   8. No review of this change has run: of the code, of the chat's design, or of its words.
   9. The last execution on reopening ([its section](#the-last-execution-when-a-workflow-is-opened-later)) shows
      the user's own. Someone who opens a workflow that only others have executed sees no execution on its cards,
      though its Executions view lists them all: the result service gives an execution's results to whoever started
      it or may use its unit. No review of this change has run.
6. Left out by design until a later stage: "Read from" for rows reused from an earlier execution, the columns a model
   reads and adds (no such metadata before the catalog), and the size of text when the canvas is zoomed out.
7. Engine branch: Merge each of its new commits into this branch. While it has work in progress, leave its paths
   alone: `bin/single-node`, `bin/k8s`, `bin/local-dev`, `common/auth`, `common/config`, the storage code of
   `workflow-core`, `access-control-service` and `result-service`. Units of several nodes changed two of them, to
   keep in a merge: the unit manager's Role in `bin/k8s`, which may now make and delete network policies, and the
   settings of a unit's nodes in `common/config` (`KubernetesConfig`, `PekkoConfig`, `EnvironmentalVariable`).
8. Stages 2 to 6 of the plan, and the design's open questions.
9. On `t20/catalog`:
   1. Warehouses and executions are not resources yet, and a resource other than an environment is still created
      by its kind's own service. What is left of environments is in
      [their section](#environments-builds-and-what-each-execution-ran-in).
   2. The CI workflows, `bin/local-dev.sh` and the READMEs do not know the two new services yet.
   3. The Angular app was not checked against the changed endpoints.
   4. No review of this change has run.
   5. The to-dos of the four rounds of December 8 are in their sections:
      [manual and auto mode](#manual-and-auto-mode-panel-edges-and-whose-each-resource-is),
      [the chat in its window](#the-chat-in-its-window-cards-from-a-line-and-the-prompt-box),
      [results at their chips](#results-at-their-chips-and-two-line-cards) and
      [other people's datasets and models](#other-peoples-datasets-and-models). All of it is committed: the agent
      chat round ([its section](#agent-chat-batch-edits-kept-results-and-replay)) as `ebdc23cb5a`, the diabetes
      project as `f462fde6ee`, and the four rounds in the one commit after them. The local cluster's images were
      built from that state before it was committed (React `u23`, agent `u22`).
   6. The agent chat round's design page is updated from its author's account, which this Mac cannot reach (403
      `org_mismatch`): Replay
      has one way in (its "Starting it" paragraph says two), the earlier-results rule as built (the lookup's
      execution, the editor's wait), the step lines' Given and Answered, an "As Built" part, and the To-Dos ticked.
   7. `react` and `angular` have had no full run since the Dashboard Service's `u16`: the one on December 8 was
      stopped at the user's request ([its item 8](#agent-chat-batch-edits-kept-results-and-replay)). Run them once the
      VM has memory to spare (its item 9).
   8. The engine can tell the unit that a run completed before an operator's last statistics: once every port of the
      last region has completed, `WorkflowExecutionManager.advanceToNextRegions` sends the state, and the worker's own
      completion can come after it. The unit's recorder takes no statistics after the run's end, so the Executions
      panel shows such an operator at work still (item 6.7 of the round). Send the last statistics, each operator
      completed, before the state.
   9. The editor asks again which earlier results hold when the workflow or the execution shown changes, and not when
      the Dashboard closes an earlier execution later, as one whose log had not ended when the next was created: the
      closing job closes it within half a minute, and its results show from the next change on.
   10. The execution tools for an agent outside Texera: their to-dos are in
       [their section](#executing-a-workflow-from-an-agent-outside-texera).
