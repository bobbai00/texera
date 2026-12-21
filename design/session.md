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

# Sessions: People And Agents Work On One Graph Of Resources

Design note for Texera 2.0 (branch `t20/catalog`), accepted by the user on December 19, 2026, with its plan in five
stages. Chat agents are conversation-centric: what they make lives in a chat. In Texera 2.0 people and agents work on
one graph of resources, and a session is a shared piece of it. The prototype is built on its own branch,
`claude/session-prototype-87ef29`, cut from `t20/catalog` at `9cff195ee`.

## Status

| Stage | What it ends in | Status |
|---|---|---|
| 0 | This note | done on December 19, 2026 |
| 1 | See it: a workflow drawn as resources and operations | built on December 20, 2026, under review: [What Stage 1 Built](#what-stage-1-built) |
| 2 | Work in it: the session kind, its page, editing and executing from the new canvas | built on December 20, 2026, under review: [What Stage 2 Part A Built](#what-stage-2-part-a-built), [What Stage 2 Part B Built](#what-stage-2-part-b-built) |
| 3 | A result is a resource | not started |
| 4 | An operation is a record | not started |
| 5 | Agents use session tools | not started |

Each stage ends by updating this table.

## The Model In One Minute

### Three Terms

| Term | In the graph | What it is |
|---|---|---|
| Resource | a node | Anything with an owner, access and versions: a dataset, a model, an external resource. A result becomes a kind of its own. |
| Operation | an edge | One record of what it read, what it wrote and what was done (operator, settings, code), with which environment and computing unit, who asked, who approved, in which chat message. |
| Session | a new kind of resource | Its members, the resources put on it, planned operations, layout and notes. It points at resources and does not own them. |

The model as a whole is the **resource graph**; a session is one bounded, shared piece of it. A session is kept: it
has an owner, access and a name. What is live is its room; it is not a runtime. A conversation is the chat inside a
session.

### The Same Work, Drawn Both Ways

```
A workflow: operators are boxes, data rides the links, what they read hangs on them

     NHANES v1                     Undiagnosed risk v1
         ┊                                 ┊
  [ CSV File Scan ] ──────────▶ [ Python UDF ] ──▶ [ Aggregate ]

A resource graph: resources are nodes, an operator rides the line that made a result

  ( NHANES v1 ) ─ Scan ─▶ ▭ 5,265 rows ─┐
                                        ├─ UDF ─▶ ▭ 5,265 rows ─ Aggregate ─▶ ▭ 3 rows
  ( Undiagnosed risk v1 ) ──────────────┘
```

### What Is Drawn

| Shown as | What |
|---|---|
| A node | dataset, model, external resource: a capsule with its name, version and kind. A result: a tile that says what it is (rows and columns, or the kind of output). |
| Its outline | its state: planned, running, kept, not kept, failed. Dashed means planned, and nothing else. |
| A line | "made from", the one kind of line. It carries its operator, drawn once per operation where its lines meet. An execution is drawn as the edges it ran. |
| On an operation, when it is opened | environment, code, computing unit, warehouse, conversation: never as nodes or lines |
| Presence | people and agents |
| Not drawn | a workflow (it stays a kind for now: a saved path that is applied to make edges), a project |

An opened node has six parts: name, what, how, with, where, who.

### Operations

| Operation | Reads | Makes |
|---|---|---|
| transform | resources | a result, by an operator |
| import | something outside | a dataset version |
| keep | a result | a dataset or model version |
| build | a definition | an environment |

An agent's own code is executed as an operation too, so that an edge is the only way anything is made. A result that
was made is revised (a new version) or branched (a sibling), never silently replaced. Reusing a result that exists
already is an offer made while planning, not a rule of identity.

### Four Session Tools

| Tool | Mirrors today's | What it does |
|---|---|---|
| `get_session` | `get_workflow` | Reads a session: its nodes, its edges, its notes |
| `edit_session` | `edit_workflow` | Changes its drafts |
| `execute` | `execute_workflow` | Executes planned operations. Approval sits here. |
| `get_result` | `get_operator_result` | Reads a result |

The four are the same for the app, the app's agent, an outside agent and a script, written once in the API contract
(`api/`) and marked `x-mcp`. Naming, sharing and keeping stay catalog tools.

### Drafts And Facts

| | Drafts | Facts |
|---|---|---|
| What | planned nodes and edges, layout, notes | what ran, what it made, who may read it |
| Where | the session's room | the catalog |
| Who writes | anyone in the session | the server only |
| Approval | none | on `execute` and on the catalog tools |

## The Prototype's One Shortcut

**This is storage, not the design.** A workflow and a session hold the same graph drawn the other way round: an
operator is an edge, and each of its outputs is a node. So the prototype keeps a session's drafts in the form the room
and the engine use already, the workflow document. The room, merging, undo, presence, saving, versions and the engine
stay as they are through stage 2.

| A person, an agent or an API caller sees | The prototype stores |
|---|---|
| a dataset, model or external resource that an operation reads | a setting of an operator that names a version, or what the operator says it was made from (`derivedFrom`) |
| a result | an output port of an operator |
| an operation, with its lines | an operator, with the links into it |
| a note | a comment box |

Beyond this shortcut the prototype is designed from the concept. The user: "don't be influenced by existing cache
implementation".

## The Plan

| Stage | Ends in | Size |
|---|---|---|
| 1. See it | A new canvas draws any workflow document as resource cards and operation lines, and the editor switches to it. UI only. | about 2,500 lines |
| 2. Work in it | The session kind, its list and its page (resources on the left, the canvas, the chat on the right, the people on top); editing and executing from the new canvas | about 5,000 |
| 3. A result is a resource | Kind RESULT with versions, owned by who executed it, not deleted while it is a resource, read by the catalog's rule; its page; sharing one result; a locked node for what a person may not read. Then an operator that reads a stored result, and keep as a dataset version. | about 5,000, in two parts |
| 4. An operation is a record | One catalog call that returns a session's graph as facts; an execution records the version it actually ran; the edge's detail | about 2,500 |
| 5. Agents use session tools | The four tools in the room service and the contract, handed over by the catalog as the execution tools are today; the app's agent on them; approval moves from edits to `execute`; an outside agent joins a session over MCP; the diabetes demo told in a session | about 5,000 |

The sizes are rough yardsticks from earlier commits. Later, not now: four views of the graph (access, storage,
compute, freshness), offering someone else's result for reuse, saving a path as a workflow, and what a public
session would be (who could see it, and what of it: its graph, its chat, its results). Until that is decided a
session is never public, as a project is never public.

### What Today's Code Does That The Plan Changes

Read at `9cff195ee` on December 19, 2026.

| Today | Stage |
|---|---|
| A result is a row of `operator_port_executions`, stored as an Iceberg table and deleted a day after its execution ends (`result-cleanup.ttl-in-seconds = 86400`). Who started the execution or may use its unit reads it (`ResultResource.requireReadable`), not the catalog's rule. No operator reads a stored result. | 3 |
| Executed again, a workflow reuses its kept results and skips the operators that led to them, which then report 0 rows, in both views. | 3 |
| An execution records the newest saved version of its workflow (`getLatestVersion`), which can differ from the draft that was executed. `lineage` rows are written only when a version is saved. | 4 |
| Who asked the agent for each operator (table `agent_edit`) is only on branch `claude/catalog-discussion-11e9b9`. | 4 needs it; how the branches meet is settled outside this one |
| The agent asks before `edit_workflow` and never before an execution; its `execute_workflow` goes to the Dashboard Service, not through the room; a chat is bound to one workflow (`conversation.wid`). | 5 |

### What Stage 1 Built

The workflow editor has a switch, **Operators | Resources**, and opens on Operators. Resources draws the same workflow
document as a graph of resources, live, and changes nothing: no service, table, contract or stored field changed.

| Piece | Where (`frontend-react/src/`) | What it does |
|---|---|---|
| The mapping | `lib/resource-graph/graph.ts` | Each version of a dataset or a model, and each external resource at a commit, is one node however many operators read it; each output port is one result; each operator is one operation, from what it reads to what it makes; a comment box stays a note. Nothing else is a node. |
| States | `lib/resource-graph/states.ts` | Where each result stands, from what the editor knows of the execution shown: planned, being made, kept, not kept, failed. |
| Layout | `lib/resource-graph/layout.ts` | dagre, left to right. An operation with one result stands right before it, as one unit; one with several stands alone and its lines leave its mark. What an operation reads keeps the order its operators have on the workflow's canvas, from the top, and then its ports. Notes go in a row under the graph. |
| The canvas | `features/resource-graph/` | A capsule for a named resource (name, kind, version), a tile for a result (rows and columns, or what it is), a mark for an operation (its operator's picture and name, once, where its lines meet). The outline is the state; only planned is dashed. A kept result opens its rows, a capsule its resource's page, an operation its operator's settings to read. Who is at an operation stands before its name. |
| Shared pieces | `components/canvas/`, `lib/workflow/operator-name.ts` | Moved out of the workflow feature so both canvases draw them: presence, avatars, operator pictures, the note, the result card, a card under a node. |

What it showed:

1. The demo's executions kept no result, so on the demo workflows every result is "not kept".
2. The app keeps and reads only an operator's first output, so a result of a later port shows as not kept.
3. Executed again, a workflow reuses its kept results and skips what led to them: those operators report 0 rows, in
   both views. In the design, reuse is an offer while planning (stage 3).

### How A Session Is Stored And Served

Decided on December 20, 2026, before stage 2's code, within the one shortcut.

| | Decision |
|---|---|
| The session | One row of `resource`, of the new kind SESSION: an owner, an access list, a name, a description and a project, as every resource has. No table of its own. It is shared with named people only and never made public, as a project is: the catalog refuses to make one public (`Resources`), so the hub, which lists what is public, never lists one. |
| Its draft | The row of `workflow` with the session's own id: the workflow document that the room fills and saves. The catalog makes both rows at once. The Dashboard Service's endpoints that open, save, delete and execute a workflow take a session's id as they take a workflow's (`Workflows.documentLevelOf`), the others refuse it (`Workflows.levelOf`, workflows only; the table below), and its lists of workflows leave sessions out, as the catalog's lists do by kind. So the room, undo, presence, saving, versions and the engine work on a session unchanged. |
| A resource put on it that no operation reads yet | A part of the draft of its own, `resources`, each by the address an operator names it with: a version's path for a dataset or a model, an external resource by its rid at a commit. The room keeps it one by one, as it keeps operators: everyone in the room sees it at once, and undo takes it back. The graph draws it once, with what operations read. |
| What it points at | Resources, by those addresses; it owns none of them. Deleting a session deletes its draft (the document, its versions, its executions and what they keep in the lake) and nothing it points at. It is deleted as a workflow is, through the Dashboard Service, which drops what its executions keep; the catalog's generic delete refuses a session as it refuses a workflow. |
| Something made in a session | `created_in` names the session, as it names a conversation for what a chat made: whoever the session is shared with has the same level on it, up to WRITE, one step and no further, and it goes into the session's project unless its request names another. `ResourceAccess.standings` takes a session's row there as it takes a conversation's (`ResourceAccess.Containers`, `madeInRank`). In stage 2 that is the session's chat: a chat started on the session's page is made in the session, which needs WRITE on it, and what that chat makes is made in the session if the person it answers may write in the session, and in the chat otherwise (`Resources.sessionOf`). A result made in a session is stage 3's. |
| The contract (`api/`) | Kind `session`, plural `sessions`, not versioned: its draft's versions are the room's saves, read through the Dashboard Service as a workflow's are. Its own routes, as a project's: `createSession` and `listSessions`. It is read, renamed, shared and moved through the generic routes (`getResourceOfKind`, `updateResource`, `listAccess`, `grantAccess`, `revokeAccess`, `moveToProject`). |
| The canvas while it is edited | It keeps its automatic layout, and nobody places a node: a person or an agent changes what is on the graph, and everyone sees the same picture of it. |

Which of the Dashboard Service's endpoints take a session's id, checked on December 20, 2026. Those a session uses ask
`Workflows.documentLevelOf`; every other one asks `Workflows.levelOf` or reads `Workflows.joined`, which know
workflows only, so an endpoint added later refuses a session until it is put in the first row.

| | Endpoints | Why |
|---|---|---|
| A session uses | `GET /workflow/{wid}` and `POST /workflow/persist` (the room opens and saves the draft), `POST /workflow/delete`; executing: `POST /executions`, `/executions/{eid}/updates`, `state`, `log`, `console`, `/executions/saved-results`; its own history: `/executions/{wid}` with `latest`, `stats`, `environments`, `interactions`, bookmarks, renaming and deleting an execution, `/version/{wid}` and `/version/{wid}/{vid}` | They act on its draft, its executions and its versions, at the level the session gives, as for a workflow. The history ones are not called by the session's page yet. |
| Refused | `duplicate`, `clone/{wid}`, `/version/clone/{vid}` | A copy would be a workflow made of a session; what a copy of a session is is not decided. |
| | `update/name`, `update/description`, `/access/workflow/*` | The catalog renames and shares a session, as it does every kind. |
| | `public`, `private`, `pin`, `publish-status`, `set-default-view`, `{wid}/cover` | A session is never public. |
| | `/executions/result/export/*`, `{wid}/result/downloadability` | Keeping or downloading a result is stage 3's. |
| | The old editor's collaboration socket (`CollaborationResource`) | The room is the shared-editing service's. |
| Open, and harmless | `type/{wid}`, `owner_name`, `workflow_name`, `workflow_description`, `size`, `publicised/{wid}` | No access check, for a workflow either, but they read `Workflows.joined`: a session's id finds nothing there. |
| | The hub's `like`, `unlike`, `view` | They count against any id with no check, for a workflow too; the hub shows counts only beside public workflows, and its tables are `Workflows.joined`. |
| | The administrator's list of executions, and the quota's storage | They list executions, a session's among them, under its name: what they keep is the user's storage. |

### What Stage 2 Part A Built

A session is made, listed, opened, renamed, shared and deleted as the other kinds are, and the people in it see each
other and the same graph. Nothing is put on it or executed from its page yet: that is part B, with its chat.

| Piece | Where | What it does |
|---|---|---|
| The kind | `sql/texera_ddl.sql`, `api/catalog/kinds/session.tsp`, and the code generated from it | SESSION in `resource_kind_enum`. `createSession` and `listSessions` at `/v1/sessions`; the routes every kind has for the rest. |
| The catalog | `resource-catalog-service/…/catalog/Sessions.scala`, `resource/SessionsResource.scala` | Makes the session's row and its empty draft in one transaction, in the project the `Texera-Project` header names, and lists sessions as it lists any kind. |
| The draft | `amber/…/dashboard/user/workflow/Workflows.scala` (`documentLevelOf`) | The Dashboard Service opens, saves, executes and deletes a session's draft as it does a workflow's. Its lists of workflows still ask for WORKFLOW and leave sessions out. |
| The app | `frontend-react/src/features/session/`, `routes/_signed-in/_dashboard/sessions/`, `routes/_signed-in/sessions/$sessionId.tsx` | "Sessions" is the first link of "Your work". The list makes a new session in the working project and opens it. The page has a bar with the name, the project, where saving stands and the people in it; under it, what is on the session (`features/resource-graph/components/resource-graph-list.tsx`), its resource graph, and the chat's place, empty until part B. |

"Sessions" comes first in the sidebar because a session is where work starts: the kinds under it are what a session
reads and makes.

What it showed, on the test stack rebuilt from this branch:

1. Alice made a session from the list, renamed it on its page and shared it with Bob, who could then edit it. A second
   session was deleted from its page, with its draft. In the first one together, each saw the other on top and the same
   graph.
2. The room, presence, saving, sharing and deleting worked on a session unchanged, as the one shortcut meant them to.
3. Nothing can be put on a session from its page yet. The test session's operators were saved to its draft through the
   Dashboard Service's save endpoint, copied from the demo workflow "Kidney failure risk by CKD stage".
4. The canvas between the two side panels is narrow: at 1600 pixels wide with the app's sidebar open it is about 750,
   and a graph of eight steps in a row is drawn at about a third of its size. At 1920 with the sidebar folded it reads
   well.
5. Two people in a room can get the same colour: a colour is the connection's id modulo six (`lib/workflow/room.ts`),
   so it happens about one time in six, on a session's page as in the editor.

### What Stage 2 Part B Built

A session is changed and executed from its page, and the chat on its right is the app's agent on its draft. Every
change goes through the room, as the operator canvas's changes do: the others see it at once, and undo takes back
the person's own. Nobody places a node: the layout stays automatic.

| Piece | Where | What it does |
|---|---|---|
| Putting a resource on it | `lib/workflow/document.ts` (`putResource`, `removeResource`), `lib/resource-graph/graph.ts` (`draftResourceNode`), `features/session/components/put-resource.tsx` | A version of a dataset or a model, or an external resource at a commit, goes into the draft's `resources` part by its address. The list and the graph show it; the list takes it off again while no operation reads it. |
| Adding an operation | `lib/resource-graph/edit.ts` (`newOperation`, `whyNotFrom`), `features/session/components/add-operation.tsx`, the canvas's `GraphChanges` | From a version, with the file chosen in the dialog, or from a result on the graph. The operator menu greys what cannot read it and says why. The new operator reads it, its planned result appears, and its card opens with the editor's own settings and the editor's panel for code. It is removed from its card. Undo and redo are in the bar and on ⌘Z or Ctrl+Z. |
| Executing | the route composes `features/execution` | All of it from the bar, or up to one result from its tile, on a unit chosen as in the editor. The states are stage 1's words. A result is failed when its operator said it went wrong, or when a failed or stopped execution left it at work (`progressOf` in `lib/resource-graph/states.ts`). |
| The chat | `features/agent/components/agent-panel.tsx` (`kind`), `features/agent/chat-page.ts`, the route's `?chat=` | The app's agent with today's tools and approval, on the session's draft. Its first words ask about the session. The list of chats opens a session's chat on the session's page. |
| Made in a session | `core/resource/…/Resources.scala`, `ResourceAccess.scala`, `catalog/Conversations.scala` | As "Something made in a session" says above, with tests for the one step and no further. |
| A session on a lineage | `catalog/Lineages.scala` (`Documents`), `features/lineage/` | A session that read a dataset stands on the dataset's lineage as itself, where a workflow stands, with its draft's saves as its versions, and opens its page. The column says "Workflow", "Session" or "Workflow and session". |
| Room for the graph | `lib/resource-graph/view.ts` (`firstViewport`), the page's panels | The graph opens at a readable size, 12/14, from its left end beside the left panel. The list and the chat fold and stay folded. |

What it showed, on the test stack rebuilt from this branch (pictures in `.claude/drafts/session-prototype/stage-2/`):

1. Alice put a version of the dataset "Chronic-kidney-disease-patients" on the test session. Bob, who had the page
   open, saw it at once. She took it off and undo put it back, for both of them.
2. From that version she added a CSV File Scan: the dialog listed the version's two files and chose the CSV. From the
   scan's result she added a Limit and set it to 10 in its card. Bob saw both.
3. Executed up to the Limit, its result was kept, 10 rows, and the scan's was made, not kept. Executed in full, the new
   Limit's result was kept, as every result at the end of a workflow is today. The scan, skipped because the Limit's
   kept result was reused, said 0 rows: stage 3's item above.
4. A Python UDF whose code raises stayed "Executing…", stopped or not: the engine says so only in an error line and
   holds the operator. It now shows Failed.
5. Before its fix, the dataset's lineage drew the session among the data, as a dataset with no versions, and the
   arrow from the dataset's version ended on a version the session did not have. Now the session stands with its
   version 1.
6. A chat on a session opened from the list of chats in the editor of the session's draft. It now opens on the
   session's page. A chat started there was made in the session. An external resource made through it was made in the
   session, and Bob read it through the session, at WRITE.
7. What the agent does on a session could not be checked: the model provider refused the stack's API key.

### A Word Already Taken

Before stage 2, "session" meant the signed-in user in the code (`SessionUser`; `Session` and `getSession` in
`frontend-react/src/lib/session.ts`, `useSession` in `src/app/use-session.ts`), an upload in progress
(`dataset_upload_session`) and a websocket connection (`SessionState`). Stage 2 gives the word to the new kind wherever
a person, an API caller or a frontend developer meets it. The frontend's sign-in took the words the code and the UI
already used for signing in: `lib/sign-in.ts`, `SignedInUser`, `getSignedInUser`, `signInWith`, `useSignedInUser`. The
editor's run of saves close together, which its own comment called "one stretch of work", is a `WorkStretch`. The
backend's `SessionUser`, `dataset_upload_session` and the websocket's `SessionState` stay as they are.
