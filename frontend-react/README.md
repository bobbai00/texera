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

# Texera React Frontend

Texera's frontend, in React. It is served at `/alpha/`, and the site's address itself sends people there.

Here so far:

- **Datasets** and **models** (lists, and one page for both: files, versions, and what is in each file: a table of a
  CSV or Excel file's rows, text and code highlighted, JSON laid out, Markdown formatted, a page, an image, a PDF, a
  video or a sound; of a big file, its start; and of a model, what it was made with and how it is saved), the list of
  **workflows**, and sharing any of them, with people or with everyone.
- **External resources**: a repository on GitHub that Texera refers to at one commit, which the agent adds when it is
  named to it: their list, and a page of each, with where it is kept, its files, the text of the one chosen as code or
  formatted, and its README.
- **The workflow editor**: the canvas, which draws a workflow as what it reads (versions of datasets and models, and
  repositories) and what it makes (the results of its operations), with each operation's settings edited in its card
  (see [The Canvas](#the-canvas));
  its menu, copying and pasting (through the system clipboard, so pieces move between workflows and tabs),
  comments, an operation's code with the parameters it declares, editing together with other people, a workflow's
  settings, and the workflow as JSON or as Python. Panels float over the canvas: the workspace
  (what is on the workflow, operators, versions, executions, settings) on the left, the comments, the code and what a
  version changed on the right, and the execution at the bottom. Each is dragged by its header, resized by its edges, minimized, and docked
  again; the workspace's rail of views is put in another order by dragging its icons, or with Alt and an arrow key.
  The browser keeps all of it as the user left it.
- **A workflow's history**: each version with what its save changed, shown in place of the workflow with what
  changed marked on the canvas and listed beside it (code side by side), restored for everyone as one step to undo;
  and its executions, with their statistics and the version each executed.
- **Executing**: the controls, executing up to one result (from its tile or the canvas's menu), results, console and
  errors.
- **Chats with the agent**, which the catalog keeps as resources: started on the page the app opens on or beside a
  workflow, listed in the navigation, and renamed, shared and deleted as any resource is. Sharing a chat shares the
  workflow the chat made (see [The Agent](#the-agent)).
- **Public resources**: the Workflows, Datasets and Models pages list everyone's public ones beside the user's own,
  with a filter for the public ones or the others, and a guest has the same pages with the public ones alone. Whoever
  a public workflow is not shared with opens its public copy at its address, to look inside, like and copy.
- **Environments**, which the catalog keeps as versioned resources: the ones that come with Texera, the user's own
  and those shared with them. Each version adds packages to the one it is based on, down to Default, which brings
  Python, and its page shows its builds, which the unit manager makes.
- **Computing units**, **quota**, **sign-up**, and the administration's **users**, **executions**, **computing units**
  and **settings**. The navigation leaves out what the settings switch off.

The front of the test backend serves the app from the output of `yarn build`, at http://127.0.0.1:18080/alpha/.

## Layout

```
frontend-react/
├── .storybook/         # Storybook: the theme toolbar, and what every story has around it
├── e2e/                # end-to-end tests of user tasks
│   ├── stack/          # the test backend: the services of bin/single-node, behind a gateway
│   └── support/        # fixtures, the API helper, and the app's page objects
├── shared-editing-service/  # the service in whose rooms workflows are edited together; it runs on Node
└── src/
    ├── app/            # app-wide setup: router, query cache, sign-in, navigation
    ├── routes/         # one file per URL
    ├── components/     # components that several features share
    │   ├── ui/         #   base components from shadcn/ui, kept as generated
    │   ├── layout/     #   the frame of the app and of a page: shell, page header, section
    │   ├── feedback/   #   how the app says what is going on: errors, empty states
    │   ├── resource/   #   what every kind of resource shares: list, page header, sharing, deleting, versions,
    │   │   │           #     and the page of a dataset or a model
    │   │   └── gen/    #     the client of the Texera API, generated from its contract (api/): never edited
    │   ├── files/      #   the files of a resource: their tree, what kind each is, and what is in one
    │   └── settings/   #   the deployment's public settings, which the navigation and the uploads follow
    ├── features/       # one folder per feature: its backend calls and its components
    │   ├── workflow/   #   the editor: its panels, menu, comments, code, history, who else is there
    │   ├── resource-graph/  # the canvas: what a workflow reads and makes, and an operation's card
    │   ├── execution/  #   executing a workflow: unit, controls, results, console, errors, past executions
    │   ├── agent/      #   the chats with the agent: their list, a chat's socket, turns, cards, questions
    │   ├── computing-unit/  # the user's computing units, and making one
    │   ├── admin/      #   users, executions, computing units and settings of the deployment
    │   └── auth/ dataset/ environment/ external-resource/ lineage/ model/ project/ quota/
    ├── lib/            # shared code without React: the API client, the sign-in, the theme, the resource model
    │   ├── workflow/   #   a workflow as it is saved, its rules, its document and room for editing together,
    │   │               #   and what compiles
    │   ├── resource-graph/  # the workflow as the canvas reads it, where it adds and lays out nodes
    │   └── execution/  #   starting an execution and the engine's socket: their messages, and the client
    ├── styles/         # design tokens: colors, radius, fonts
    └── testing/        # test and story helpers, and the fake backend
```

## Quick Start

It needs Docker with Compose 2.24.4 or later, and Node 24 (24.15 or later, see `.nvmrc`). Yarn comes from corepack,
which Node 24 includes: run `corepack enable` once. Node 25 and later come without corepack, so install it first with
`npm install -g corepack`.

```bash
yarn install
yarn stack:up   # a Texera backend in Docker, at http://127.0.0.1:18080
yarn dev        # the app at http://localhost:5173/alpha/
yarn shared-editing   # the shared editing service on port 1235: the workflow editor opens workflows through it
```

`VITE_DEVTOOLS=1 yarn dev` adds the router's and the query cache's devtools, whose buttons sit over the corners of
the app. `yarn build:shared-editing` builds the service into one file, `dist-shared-editing/main.js`, which Node runs
with nothing installed beside it; `shared-editing-service/Dockerfile` makes an image of it, and the test backend of
`yarn stack:up` runs it at `/shared-editing`.

Sign in as `texera` with the password `texera`. `yarn stack:down` stops the backend and deletes its data.

The dev server forwards `/api` and the engine's socket `/wsapi` to the gateway, since the backend sends no CORS
headers; `/shared-editing` to the shared editing service (`TEXERA_SHARED_EDITING` names another one); and
`/python-language-server` to the Pyright language service of `pyright-language-service/`, where one is running
(`TEXERA_LANGUAGE_SERVER`, by default port 3000). Without the language service, code is written without its help.

The test backend is `bin/single-node` as a Compose project of its own (`e2e/stack/`), with every service it runs by
default, from the computing unit to the agent and Jupyter. A
front serves this app at `/alpha/` and the shared editing service, and hands everything else to the deployment's own
gateway (Envoy), which checks who may reach the computing unit before it passes the unit's socket on, as every
deployment does. `IMAGE_REGISTRY` and `IMAGE_TAG` choose Texera's images, as they do for `bin/single-node`. The
agent service and the Texera MCP Server, whose tools the agent works on a workflow with, are built from the checkout,
as the shared editing service is. The agent's model calls go through LiteLLM, which
takes the key of its models from the environment `yarn stack:up` runs in: `ANTHROPIC_API_KEY`. The stack lists two
models (`e2e/stack/litellm-config.yaml`): the one single-node lists, and a stronger one, which a workflow's chat uses
unless another is picked. The stack also runs the Bio MCP service (`bio-mcp-service/`), whose tools the agent has
besides (`AGENT_MCP_SERVERS`): it searches PubMed over the internet.

Set `TEXERA_GATEWAY`, for the dev server and for the shared editing service alike, to use another gateway.
`REACT_GATEWAY_PORT`, `REACT_S3_PORT` and
`REACT_JUPYTER_PORT` move the test backend from ports 18080, 19000 and 19100 (the browser reaches the object store
and Jupyter directly); then point `TEXERA_GATEWAY` and `E2E_GATEWAY` at the new gateway.

## The Canvas

A workflow's canvas draws what the workflow reads and what it makes, from left to right (`src/features/resource-graph/`,
on React Flow). A version of a dataset or a model, and an external resource whose code something was made from, is a
capsule: its name, and its kind with the version or the commit. An operation is a mark with its name over it, where
the lines into it and out of it meet, and each result it makes is a tile after it, one for each of its outputs. A line
into a mark is a read: of a resource or a result, into one of the operation's inputs, a setting such as a CSV File
Scan's file, a parameter of a UDF, or its code. The workflow names a version by its ids, never by a path, and the
capsule asks the backend what it is called (`src/components/resource/version-node.ts`); clicked, it says what the
backend says of the resource, if the viewer may read it, with a link to its page at that version.

A version or an external resource is put on the workflow from the list beside the canvas (`put-resource.tsx`), and an
operation is added with the + of a capsule or a tile (`add-operation.tsx`), which offers the types that can read it,
and the file to read where the type reads one. A line drawn from a resource to a mark reads it into the operation,
asking for the port and the file where it must (`read-into.tsx`). A read that would close a cycle, or that a port
cannot take, is refused wherever it comes from, and the editor says why over the canvas. Each node stays where it was
put: nothing moves a node but a person, and "Arrange the workflow" in the canvas's menu lays the whole graph out when
someone asks.

An operation's settings are edited in its card, which hangs under its mark once the mark is clicked, and closes with
Escape or a click on the empty canvas: one card open per viewer, which holds the operation's name, why it cannot be
executed, what is read into it, its code, the parameters its code declares, and the form of its other settings. A
change is in the workflow as it is made, so closing saves nothing more.

A result's tile says where the result stands in the execution shown (not executed yet, being made, kept, made and not
kept, or failed) and its rows. Its play button executes the workflow up to that result, and the tile opens the result
as a table or a visualization. "Keep the result" in the menu keeps it after each execution; "Leave out of executions"
leaves an operation out, with what reads only its results. Beside the canvas, "On this workflow" lists what the
workflow reads, each once, and the results it makes.

The execution shown is the one the workflow's computing unit holds, which the page follows over the unit's socket
(`src/lib/execution/client.ts`). A unit holds a workflow's execution only while someone watches it, and for half a
minute after. Once the unit has said that it holds none, and with no unit at all, the page shows the last execution
that the user started and that has ended, as the services recorded it (`src/features/execution/recorded.ts`): how it
ended and why, what each operator did, and the results it still keeps, which the result service reads where the
execution stored them. The panel then says "Your last execution". It is the user's own, since only whoever started
an execution, or may use the unit it ran on, reads its results. An execution keeps its results for as long as the
deployment keeps them, a day by default, and until its unit executes the workflow again: after that the tiles still
say what each result was, and the panel says that none of its results is kept. A unit tells a socket that opens
the state of no execution first, and what it holds a second or more later, ending with its cluster's status: the
page waits for that before it takes the unit to hold none.

## Editing Together

A workflow is edited in its room on the shared editing service (`shared-editing-service/`, built on Hocuspocus, a
Yjs server). The service lets a person in if the backend lets them open the workflow, fills the room from the saved
workflow, passes each change on to the others, and saves, a moment after the last change and when the last person
leaves, in the name of whoever changed the workflow last. So no browser loads or saves a workflow, and someone who
may only view a workflow cannot change it, whatever their browser sends. The layout of the Yjs document is in
`src/lib/workflow/document.ts`, which the app and the service both use.

The room is the only writer that knows of the others. What anything else saves through the
Dashboard Service while the room is open is not seen in the room, and the room's next save writes over it: the save
after the next change made in the room. A room in which nothing was changed since it was filled or saved is let go
without being saved.

Someone who is not in the room reads and changes the workflow through the Texera API, as an agent does: the catalog
checks who asks, and hands the request to the service over HTTP (`shared-editing-service/graph-api.ts`). A workflow is
read as the room holds it, saved or not. A change is a batch of operations to write and things to delete, taken whole
or refused with its mistakes: the service makes only the difference in the room (`applyChanges` in
`src/lib/workflow/document.ts`), so what someone changed meanwhile stays, everyone sees the change at once, and it is
saved before the call returns. A room nobody is in is opened for it and let go of again. An agent that calls is shown
among the people in the room, with who it works for and what it wrote (`agents.ts`), until two minutes after its last
call. The same service executes a workflow as its room holds it, and reads what became of it (`execution-api.ts`).

Each time the service fills a room from the saved workflow, the room starts a lineage. Two documents filled from
the same saved workflow are two histories to Yjs, and bringing them together would keep one or the other by chance,
so a document only ever goes back into the room it came from. The service keeps a room for five minutes after the
last person has left, so someone whose connection dropped comes back to the same room, with what they changed
while offline. Someone who comes back later than that, or after the service restarted, is told so: the workflow
opens again as it is saved, and what they changed while offline is not in it.

"Saved" in the toolbar means that the service has saved everything this browser holds: each save says how far it
reached, and a change made while it was under way waits for the next one. A room whose save failed is kept, and
saved again each time it has stayed its while, until it is saved, or until the backend refuses it for good, as for
a workflow that was deleted.

What each person sees of the others (who is there, what they have selected, their pointer, the card they are editing,
the code they have open and their cursor in it) is presence, kept by `src/lib/workflow/room.ts`, which also says how
the others see this person (`me`). Following someone is the editor's own doing: it selects what they select, and
opens and closes their code with them, never their card.

One person at a time edits an operation's settings. Whoever opens its card to change it tells the others, and of two
who open one card, whoever began first holds it until they close it or leave (`src/lib/workflow/holds.ts`, the one
answer to who holds what). The others see "Grace is editing" on its card, in her color, and until she is done they
open it only to read: the canvas's menu and the keys change, cut and delete nothing of it. They still move it, draw
reads into it and type in its code, which is shared text. A hold stops changing, never reading, and it coordinates
people in the app only: the service takes every change, and undo, redo and restoring a version do not look at holds.
Someone who may only view the workflow, or who looks at a version, holds nothing.

## The Agent

The app opens on a chat with the agent (`src/routes/_signed-in/_dashboard/index.tsx`): four cards roll through the
user's datasets, models, workflows and recent chats over the message box, and the first message starts a chat, named
in the address by its id (`?chat=57`). The agent finds the user's data and models there. Asked to build, it starts a
workflow (its `start_workflow` tool), and the page moves to that workflow's editor in a view transition: the chat
becomes the editor's **Agent** panel on the right, and the canvas takes the page.

A chat is a resource (`src/features/agent/`), which the Texera API calls a conversation. Two services have it:

1. **The Resource Catalog Service** keeps it, as it keeps what every kind of resource shares: its name, its owner and
   who it is shared with. The app starts, lists and deletes chats there (`api.ts`), and renames and shares them as any
   resource (`src/components/resource/api.ts`). A chat is called "New chat" until its first message, then by the first
   words of it, until someone renames it. A chat's id is its `rid`, a number.
2. **The Agent Service** (`agent-service/src/chat`) keeps the chat's socket and nothing else: one socket per chat, at
   `/api/agents/chats/<rid>/socket` (`chat-client.ts`, `protocol.ts`). Everyone who has the chat open sees each message
   and each step of the answer as it comes. The agent answers one message at a time, in the name of whoever wrote it:
   with their token it finds their datasets and models, changes the workflow in its room, and executes it on a
   computing unit of theirs.

Who may do what is the catalog's one access rule, the same for every kind. A chat is its starter's own until they
share it. Someone it is shared with to view opens it and watches it, with the message box closed and the answer under
way not theirs to stop; someone it is shared with to edit writes in it and stops the agent too. Being on a workflow
shows nobody the chats about it. The service asks the catalog at each message, and says what the person may do each
time it tells them the chat. The app goes by the catalog's own word, which its lists of chats hold (`resource` in
`use-own-chat.ts` and `use-agent-chat.ts`): what the socket says of a chat's name or of what the user may do with it is
told to the lists when it changes (`use-live-chat.ts`), and stands in for them only while no list has the chat.

A socket that the service refuses, as of someone who may not read the chat or whose token it no longer takes (close
code 1008), is not opened again until the sign-in has another token: the page says why, and its box takes no words.
One that closes for a reason that may pass, as while the service cannot reach the catalog (1011), is opened again a
little later. The service may tell the whole chat again on an open socket, as after an answer that stopped without an
end: it takes the place of what the page held, and ends that answer with a step that says it was cut off.

**Sharing a chat shares what the chat made**, with nothing copied: whoever the chat is shared with has the workflow its
agent started, at the chat's level, and loses it when the chat is taken back. The share dialog says so on both sides:
a chat's names what goes with it, and a workflow's names the chat whose people have it too. A chat is shared from the
chat itself, with **Share** in its header on the start page and in the Agent panel, or from its row in the navigation.

**The navigation lists the user's chats** (`components/chat-list.tsx`) under **New chat**: their own and those shared
with them, the one written in last first, a chat of someone else's with whose it is, more of them on request. A row
opens its chat in the editor of the chat's workflow once it has one, and on the start page until then. Its menu is the
one every resource has: Rename, typed over the name in its row, Share and Delete, as far as the user may. The list is
read again when a chat is started, named, renamed, shared or deleted, and every half minute, for a chat someone else
has just shared. The start page's card of recent chats reads the same list (`chatListQuery`).

The editor's **Agent** panel opens the chat the page was opened with (`?chat=`), or else the chat about the workflow
that was written in last, of those the user may read, and lists the others to choose from.

1. **Cards.** The datasets and models the agent found are drawn as cards under its answer: those the answer names, or
   all it found. A card's **+** picks it to go with the next message, so that "this model" is that one. What is
   picked stands above the message box, and a message that was sent says what went with it. An external resource the
   agent added, as a repository named to it, is a card too, whose name opens its page.
2. **An operation.** "Ask the agent about this" in the canvas's menu on one operation puts it above the message box,
   "About: Calculate densities", with the keyboard in the box, until the message goes with it or it is taken out. The
   agent is told the operation (`{ kind: "operator", workflowId, operatorId, name, operatorType }`, by the words of
   its protocol), and the message says what it was about, which selects the operation on the canvas when it is
   clicked.
3. **A file.** The paperclip brings a file: it becomes a private dataset of the user's, named after the file
   (`src/features/dataset/file-dataset.ts`), and is picked. The agent gives it a name and a description when the user
   asks to keep it, and the workflow goes on reading it, as it names the version by its ids, which a new name leaves
   as they are.
4. **Questions.** Where a choice is the person's, such as which of several computing units to execute on, the agent's
   answer ends on a question with its choices. Picking one says it in the chat, as their next message.
5. **What it did** is told a line a step while it works, and folds into one line once it has answered.
6. **The canvas follows it.** An agent at work is among the people in the workflow's room, by its name and whom it works
   for: "Texera Agent, for Alice". Once this user's own agent has written something, the editor follows it as it would a
   person (`use-following.ts` in `src/features/workflow/`): each operation is brought into view as it is added. Doing
   anything on the canvas stops following, until the agent comes anew. An agent of the user's outside Texera, which
   works over MCP, is followed the same way; one that works for someone else is seen, and followed once it is picked.
7. **What waits for a person.** In manual mode the agent asks before it starts a workflow, chooses or makes a computing
   unit, keeps a dataset or shares something, in a card at the end of the chat. What it asks to execute waits until a
   person approves it: the card is in the chat it was asked for in, and over the canvas for everyone who has the
   workflow open (`src/features/execution/use-agent-executions.ts`). In auto mode it goes ahead. What it changes on the
   workflow is never asked: everyone there sees it at once, and an earlier version can be restored.
8. **The execution on the page** is the agent's: the page goes to the computing unit that an agent executes on for this
   user, and shows the execution there.

The page wires the three features together (`src/routes/_anyone/workflows/$workflowId.tsx`): the chat is told the
operation asked about from the canvas, is given the card of an execution that waits and the way to make a dataset of a
file, and tells the page the operation a message is about, for the canvas to select.

**Where a resource came from** is the catalog's to say too: a workflow that reached the user through a chat is marked
with that chat in the list of workflows, and the editor of a workflow, like the page of a dataset, says the chat it
was made in, with the way to the chat (`src/components/resource/resource-origin.tsx`).

## A Workflow's History

The backend keeps each version of a workflow whole, as the save that made it saved it, and never changes a version
once it is written, so that the record of an execution can name the version that ran. A save that only moves nodes,
or holds them in another order, makes no version (`WorkflowContents.sameButPlaces`; `sameButPlaces` in
`src/lib/workflow/diff.ts` for the test backend). What a version changed is worked out by comparing it with the one
before it (`src/lib/workflow/diff.ts`): resources put on and taken off, operations added, removed and changed setting
by setting, reads, results kept, places, comments and settings. Looking at a version never touches the workflow: the
canvas draws the version, and everyone else goes on editing. Restoring one is an edit like any other, made in the room
for everyone, changing only what differs, and undone in one step.

## Tests

| Command             | What it runs                                                                                    |
| ------------------- | ----------------------------------------------------------------------------------------------- |
| `yarn test`         | Unit and component tests: Vitest on jsdom, with a fake backend (MSW) in `src/testing/mock-api/` |
| `yarn test:watch`   | The same, again on every change                                                                 |
| `yarn test:stories` | Every Storybook story, rendered as a test in Chrome                                             |
| `yarn test:e2e`     | A build, then the Playwright tests in `e2e/` against the `yarn stack:up` backend, in Chrome     |
| `yarn storybook`    | The component gallery, at http://localhost:6006                                                 |

The story and end-to-end tests use the installed Google Chrome. The end-to-end tests run each user task in the
Playwright project `react`; `yarn test:e2e --project=react` runs them alone. Three more projects, `demo`,
`brain-imaging-demo` and `external-resource-demo`, are each one long scenario, which wait until `react` is over, and
then each other. `E2E_GATEWAY` points the tests
at another gateway, and `E2E_REACT_URL` at this app on a dev server, such as `http://localhost:5173/alpha/`.

The stories of the workflow canvas and of the editor draw them from literal data, the editor on a workflow of its own
that enters no room, and check in Chrome what jsdom cannot see: where nodes and cards are drawn, what is seen, and
that no text is under 12px. Each checks that it asked the backend nothing, not even for a socket.

The tests in `e2e/workflow/`, `e2e/compute/` and `e2e/public/` are of building a workflow of operations that read
versions and results, the columns each operation is offered, executing, up to a result too, the results of an earlier
execution, pausing, resuming and stopping an execution, writing a Python UDF and its parameters, the folders of the
versions a UDF reads, the Python environment it runs in, two people editing one workflow, an agent outside Texera that
joins them over MCP (`outside-agent.spec.ts`), an execution watched from a second browser, the canvas's menu and
comments, the docked panels, a workflow's history and executions, sharing a workflow with someone, computing units,
and public workflows. They run against the backend of `yarn stack:up` too: before the tests,
`e2e/support/global-setup.ts` makes the test user a computing unit, "End-to-end tests", and where the deployment
asks for one a warehouse for the results, both of which it keeps. To run them
against another Texera, with the app on a dev server:

```bash
TEXERA_GATEWAY=http://127.0.0.1:8080 yarn shared-editing
TEXERA_GATEWAY=http://127.0.0.1:8080 yarn dev
E2E_GATEWAY=http://127.0.0.1:8080 E2E_REACT_URL=http://localhost:5173/alpha/ yarn playwright test e2e/workflow e2e/compute e2e/public --project=react
```

The tests in `e2e/ai/` need a real model. Start the backend with `ANTHROPIC_API_KEY` set and run the tests with it
set too, or they are skipped.

1. `diabetes-demo.spec.ts` is the demo of `bin/texera-2-0/examples/diabetes`, from end to end in one workflow and two
   browsers. The agent finds the team's models and data, and builds the workflow that applies one to the other while the
   canvas shows it; what it executes waits until a person approves it. A second person, who is on the workflow, finds
   the chat once it is shared with them from its panel, asks, and adds an operation. A file is brought to the chat: the
   agent applies the model that fits it beside the first, says what is published, from PubMed, and keeps the file as a
   dataset. Then an agent outside Texera joins over MCP and adds a chart, whose execution the second person approves,
   and the chart's history says who did what. It needs the demo's data, which that folder's `load.py` loads, and skips
   itself without it. It is the project `demo`, which waits for the other tests: its agent executes one workflow after
   another on the one engine, and beside it the other tests' executions outlast their waits.
2. `brain-imaging-demo.spec.ts` is the demo of `bin/texera-2-0/examples/brain-imaging`, in two browsers, from the
   chat the app opens on. Bob asks which models and data are related to brain imaging, and the agent searches for
   them. He picks the bright spots a scan found in a mouse brain and the model that finds the neurons among them, and
   asks how many neurons there are and which brain region has the most. The agent starts the workflow, the page moves
   to it with the chat on the right, and the agent builds and executes it. He shares the chat with Alice from the chat
   itself, and nothing else. She finds the chat among her chats, marked as his, and the workflow it made among her
   workflows, opens it with the chat as he left it, asks the agent for a bar chart, executes the workflow up to the
   chart and opens it, and adds an operation. It needs that folder's demo, which its `load.py` loads, and skips itself
   without it.
   It is the project `brain-imaging-demo`, which waits for `demo`.
3. `external-resource-demo.spec.ts` turns a repository into a workflow on that demo's data. Bob, in a new chat, asks the
   agent to use brainglobe-utils' summary of cells by brain region on Mouse-brain-spots, with the regions' volumes in
   Brain-regions. The agent adds the repository, whose card shows, starts the workflow, and the page moves to it: the
   repository is on the canvas at its commit, with a line to each operation made of one of its functions, whose card
   names the file and the function and opens the repository's page on that file, at that commit. Back in the editor,
   Bob asks the agent about the operation made of `calculate_densities`, from the canvas's menu, for each side's
   density: that operation's settings change, it still reads its function, and only an operation that feeds it may
   change too. It needs the demo with Brain-regions, which `prepare.py` no longer makes, and GitHub, and skips itself
   without the demo. It deletes the chat, the workflow and the external resource it made. It is the project
   `external-resource-demo`, which waits for `brain-imaging-demo`.

```bash
ANTHROPIC_API_KEY=<key> yarn stack:up
ANTHROPIC_API_KEY=<key> yarn test:e2e
```

A demo alone, without the tests it waits for:

```bash
ANTHROPIC_API_KEY=<key> yarn playwright test --project=demo --no-deps
```

```bash
ANTHROPIC_API_KEY=<key> yarn playwright test --project=brain-imaging-demo --no-deps
```

```bash
ANTHROPIC_API_KEY=<key> yarn playwright test --project=external-resource-demo --no-deps
```

To test the backend of a branch, build its images (`bin/texera-2-0/build-images.sh`) and point `IMAGE_REGISTRY` and
`IMAGE_TAG` at them.

`yarn typecheck`, `yarn lint` and `yarn format` check the code, and `yarn format:fix` formats it.

## Where New Code Goes

- **A page** is a file in `src/routes/`, named after its URL. It stays thin: it reads the URL, checks who may see
  it, loads the data, and renders a feature's component.
- **A feature** is a folder in `src/features/`: `api.ts` holds its backend calls and query options, and
  `components/` its UI.
- **A component that several features use** goes in `src/components/`. It takes what it shows through its props and
  fits the space it is given, so it also works in a narrow place, such as a side panel or a chat message.
  `src/components/ui/` holds the shadcn/ui components; add one with `yarn shadcn add <name>`, then pin the versions it
  adds to `package.json`, and add any color it uses to `tokens.css` and `globals.css`.
- **A kind of resource** (workflow, dataset, model, computing unit, chat, external resource) is a `Resource`
  (`src/lib/resource.ts`), and `src/components/resource/api.ts` turns the backend's answers into that shape. Every
  list page of resources, for a user or a guest, is a `ResourceListPage`: one search box, one order, the filter of
  public ones for a kind that can be public, a list or cards (the user's choice, kept in their browser), and the same
  menu on each, read through `resourceListQuery`, whatever the kind. What one kind adds, such as where a computing unit stands, comes in through `itemDetails`. A resource's
  own page starts with a `ResourcePageHeader` and `ResourceActions`, and `kinds.tsx` says which of a kind's pages are
  in React. A button that acts on a resource asks `can(resource, action)` first. A person is drawn as a `UserAvatar`:
  their picture, or their initials.
- **What the Texera API answers** (`api/`, the Resource Catalog Service, under `/api/v1`) is called through
  `src/components/resource/catalog.ts`, which sets up the client generated from the contract
  (`src/components/resource/gen/`) and hands on its calls: it sends the sign-in's token, and a call that fails throws
  an `ApiError`, as `api()` does. Nothing imports from `gen/` but that file, and nothing in `gen/` is edited: it is
  written by `bun run generate` in `api/`. A kind is named in a path by `kindPath(kind)`, and an answer is turned into
  the app's shape where it is read (`fromCatalogResource`).
- **Sharing** is the catalog's for every kind, by its one access rule: `accessQuery` reads who a resource is shared
  with, whether it is public, what follows it and the chat it follows, and `shareResource`, `unshareResource`,
  `setPublic` and `renameResource` change it (`src/components/resource/api.ts`). `ShareDialog` is the one dialog. A
  kind's own service still lists its resources and reads one, so the chat a resource came from (`createdIn`,
  `sharedThrough`) is told from the catalog by its id: `resourceListQuery` does it for a list, and `provenanceOf` for
  the query of one resource.
- **A chat** is listed where chats are, by `chatListQuery` in `src/features/agent/api.ts`, whose lists are kept under
  `resourceListKey("conversation")`, so that whatever changes a chat reads them again. It is opened at `chatPage(chat)`.
  What only a chat's socket tells, such as where its agent stands, is `ChatInfo` (`protocol.ts`).
- **A panel that floats over something**, such as the editor's over its canvas, is a `FloatingPanel` in a
  `FloatingArea` (`src/components/floating/`), with its state from `useFloatingPanel`. It is docked to an edge until
  the user moves it, and what is under it reads how much the docked panels cover with `useFloatingInsets()`, as the
  canvas does to fit the workflow into the free part. A choice the user's browser keeps for them, such as how they
  left a panel or a list's view, is `useStoredState`.
- **A property of an operator** gets its control from its schema (`src/lib/workflow/property-schema.ts`), which is
  the one place that reads Texera's schema keywords. A control that needs another feature, such as picking a file
  of a dataset, is that feature's component, which the page's route hands to the editor (`propertyControls`).
- **Code without React** goes in `src/lib/`.
- **A color, the corner radius or a font** is a token in `src/styles/tokens.css`, which components use through
  Tailwind utilities such as `bg-primary`. Spacing and widths come from Tailwind's spacing scale, such as `w-56` or
  `--spacing(72)`, never a raw length.
- **A test** sits beside the code it tests, as `*.test.ts(x)`, and a story beside its component, as `*.stories.tsx`.
  A fake endpoint goes in `src/testing/mock-api/`, and an end-to-end test of a user task in `e2e/`, one file per task.
