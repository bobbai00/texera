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

# AGENTS.md — frontend-react

Rules for `frontend-react/`, on top of the repo-root [`AGENTS.md`](../AGENTS.md). Start at [`README.md`](README.md)
for the layout and the commands.

## Folders

- **`routes/`** files are thin: params, search, guard, loader, and which component. A loader calls
  `context.queryClient.ensureQueryData`, and the page reads the same query with `useSuspenseQuery`.
- **`features/<name>/`** owns its backend calls (`api.ts`: types, calls, query options) and its components.
  Mutations invalidate the queries they change. The backend's field names (`did`, `creationTime`, `accessPrivilege`)
  stop at `api.ts`, which turns each answer into the app's own shape.
- **`components/`** holds only what several features share, and never imports from a feature: what differs between
  features comes in through props. Never edit `components/ui/`: it is shadcn/ui code, kept as generated for its MIT
  license notice.
  - **`layout/`**: every page is a `Page` with a `PageHeader`, and its parts are `Section`s. A link to a page the
    app works out, such as a kind's page, is a `PageLink`.
  - **`feedback/`**: an error is shown with `ErrorAlert`, and a list or section with nothing in it with `EmptyState`.
  - **`resource/`**: a workflow, a dataset, a model, a computing unit, a chat with the agent and an external resource
    are each a `Resource` (`lib/resource.ts`). Use `ResourceListPage`, `ResourcePageHeader`, `ResourceActions`,
    `ShareDialog` and `VersionSelect` for them rather than writing one per kind, key their queries under `resourceKey`
    and `resourceListKey`, and say where a kind's pages are in `kinds.tsx`. A dataset and a model have one page,
    `VersionedResourcePage`, whose calls to the File Service, the same routes for both kinds, are `version-files.ts`:
    a kind's feature gives it only how a resource of the kind is deleted. Who a resource is shared with, whether it is
    public and the chat it came from are the catalog's to say for every kind (`accessQuery`, `shareResource`,
    `provenanceOf` in `api.ts`): never call a kind's own access endpoints.
  - **`lib/contract/gen/`** is the client of the Texera API (`api/`), generated from its contract: never edit it.
    Its calls are imported only in `resource/catalog.ts`, which sets the client up (the token, an `ApiError` for a
    refusal) and hands on the calls the app makes; everything else imports those calls from `catalog.ts`. Its types,
    such as a workflow's content, are read wherever they are needed, the shared editing service included. A shared component never tests a kind's name: what differs between kinds is a
    field of `kinds.tsx`, such as whether a kind's resources can be public, or comes in through props. Every list of
    resources, of any kind, for a user or a guest, is a `ResourceListPage` read through `resourceListQuery`, with
    its search, order, filter of public ones and switch of views; a kind adds to its items through `itemDetails`,
    never with a list of its own. A view is one layout in `resource-views.ts`, made of the parts in
    `resource-item.tsx`: a new view is one more layout and one more line there.
  - What a version that a workflow reads is called is asked of the backend by its ids (`versionNodeQuery`, in
    `version-node.ts`), and for a guest among what anyone may read. Clicked, it opens a `ResourcePopover`, which asks
    for the resource by its id only once it is opened, as the user may open it or, for a guest, as anyone may read it
    (`versionedResourceQuery`, `publicVersionedResourceQuery`), and links to its page at that version. A kind's color,
    its name and its page at a version or on a file are fields of `kinds.tsx` (`tone`, `singular`, `versionPage`,
    `filePage`), and the versions of any kind are read through `versionListQuery`.
  - A person anywhere (an owner, a collaborator, the user in the header) is a `UserAvatar` from `components/`.
  - **`floating/`**: a panel over a canvas is a `FloatingPanel` in a `FloatingArea`, never a panel positioned by hand;
    what lies under the panels makes room for the docked ones through `useFloatingInsets()`. A user's choice kept in
    their browser goes through `useStoredState`, never `localStorage` directly. Things the user puts in order by
    dragging use dnd-kit (`@dnd-kit/sortable`), as the workspace panel's rail does, with Alt and an arrow key to do
    the same from the keyboard.
- **Access**: whether a button that acts on a resource is shown is `can(resource, action)` from `lib/resource.ts`,
  never a comparison with an access level or a privilege.
- **Surfaces**: what sits on its own surface is a `Card` (a `Section` on a page), never its classes typed again.
- **Shared components fit the space they are in**, not the screen: use container queries (`@container`, `@2xl:`),
  and keep screen breakpoints (`md:`) to the shell. A shared component reads nothing from the address.
- **Forms** use `Field`, `FieldLabel` and `FieldError` from `components/ui/field`, and read their values with
  `formText` from `lib/form.ts`.
- **Workflows** (`lib/workflow/`, `features/workflow/`), as `design/workflow-graph.md` defines them:
  - A workflow is a graph of two kinds of nodes (`model.ts`): resources (the versions of datasets and models it reads,
    the external resources its code came from, and the results its operations make) and operations. A result names
    the operation and the output port that make it; a read names what an operation reads and the port it reads it into
    (`input-N`, `setting:<key>`, `parameter:<name>` or `code`). The shape is the contract's (`api/workflow.tsp`), so
    nothing is renamed on the way in or out. The app never builds the engine's plan: an execution sends the workflow
    and the result to execute up to, and the compiler makes the plan.
  - No setting or UDF parameter holds a path. A file or a version that an operation reads is a read of a version node
    into the port of that setting or parameter (`resources.ts`), which the compiler fills, once it has checked that
    the reader may read the version. A version node holds the version's `rid` and `vno`, and what the version is
    called is asked of the backend (`versionNodeQuery`). The app writes no path of a version: it asks the File
    Service for a version's files by the resource's id and the version's (`fileTreeQuery`).
  - The rules of the shape (`rules.ts`) hold wherever a change comes from: `WorkflowDocument` refuses a change that
    would break one and returns why, the shared editing service takes back a change that breaks one all the same
    (`keepRules`), and the editor shows the refusal over the canvas (`use-workflow-editing.ts`). Each node keeps its
    place: nothing moves a node but a person, or `arrange` when someone asks for it.
  - Everything on the canvas is read and changed through `document.ts`; nothing else touches the Yjs types. Each
    method of `WorkflowDocument` is one step to undo and one change to everyone else in the room. The one
    exception is an operation's code, which is shared text that the code editor types into (`document.code()`).
  - The app never loads or saves a workflow's content: the shared editing service does (`shared-editing-service/`,
    `room.ts`). What the app and the service agree on is in `shared-editing.ts` and `document.ts`, and the service
    imports nothing else of the app.
  - Where each person is (selection, pointer, the card they edit, open code) goes through `WorkflowRoom`; components
    read it as `collaborators` and `me` (`RoomState`) and never touch the awareness, except the code editor for the
    cursors in code.
  - Who holds an operation is `holds.ts`'s answer: of those who opened its card to change it, whoever began first.
    Components never compare awareness fields. The editor asks once (`heldByOthers`) and gives the answer to the
    canvas and to the commands, which change only what no one else holds (`changeable`) and say who has the rest
    (`leftAlone`); a card someone else holds opens only to read. A hold stops changing, never reading, and coordinates
    people in the UI only: the service, undo, redo and restoring a version do not look at it. Someone who may only
    look, or who looks at a version, claims nothing.
  - Someone else is drawn in their color through `presenceClassNames`, and who is editing is worded by
    `editingNotice` (`components/canvas/presence.ts`).
  - An operation's settings are edited in its card, never in a panel: one card open per viewer (`GraphOpening`),
    which the editor keeps, and the public copy of a workflow its own. The card holds the operation's name, why it
    cannot be executed, what is read into it (`operation-reads.tsx`), its code, the parameters its code declares, and
    the form of the rest (`operator-properties.tsx`); a setting that a version is read into is listed with what is
    read, never typed in. What floats over the canvas is the workspace, the details (what a version changed,
    comments, code) and the execution's panel.
  - An operation's name is `operatorName` (`lib/workflow/operator-name.ts`). A value is written in a short line by
    `valueText` (`summary.ts`), as in what a version changed; rows are `formatRows` (`lib/format.ts`).
  - What is pressed, copied, cut, pasted or right-clicked in a card open on the canvas, an operation's or a result's,
    and in a list that one of its fields opens, is the card's alone, but for undoing and a modifier pressed alone:
    what it hangs in keeps it from the canvas and the page, and gives the keyboard back to what opened the card once
    it closes (`under-node.tsx`). Every other handler of keys in the editor asks `typing` and `undoing`
    (`components/canvas/keys.ts`).
  - Executing up to a result is `useExecutionUpTo` (`features/execution/`), which the route gives the editor: a
    result's play button asks it with the operation and the result's port, and the canvas menu's item with the
    operation alone, for its first result; the result's id is the execution's target.
    What an execution leaves out is `executablePart` (`graph.ts`): an operation that is disabled, cannot be executed,
    or reads into one of its inputs only results of operations left out. The agent leaves out the same.
  - What a property is where its schema does not say (a dataset's file, a UDF's environment) is in the two
    tables of `property-schema.ts`, by the property's name. Add a row there, never a test of a name in a component.
  - An operation's problem keeps it from being executed (`validation.ts`); a warning, such as a column of an
    unexpected type, is shown under its field and keeps nothing from happening (`columnTypeWarnings`).
  - A document is only brought together with documents of its own lineage (`writeContent` in `document.ts`):
    nothing but the service fills a room, and a client whose room was filled anew starts with an empty document.
  - Which operator types hold code, and in which language, is the table in `code.ts`. CodeMirror is used only in
    `components/code/` (how code looks, the grammars, and a view of text to read, which datasets use too) and in
    `code-editor.tsx` (the editor, and two states of code side by side), and the language server's client only in
    `language-help.ts`.
  - The parameters a UDF's code declares are read from the code (`udf-parameters.ts`), by the person typing it, a
    moment after they stop (`use-udf-parameters.ts`): what someone else types is theirs to keep in step.
  - The backend keeps each version of a workflow whole (`versions.ts`), and a save that only moves nodes, or holds
    them in another order, makes none: a version is never changed once it is written, as the record of an execution
    names the version that ran. What changed between two states of a workflow is `diff.ts`, the one place that
    compares them; restoring one is `WorkflowDocument.restore()`.
  - What is copied from a canvas is a piece of a workflow in the content's own shape (`clipboard.ts`), on the system
    clipboard.
  - A Texera keyword of an operator's JSON schema (`autofill`, `hideTarget`, `toggleHidden`, `widget`) is read in
    `property-schema.ts` and nowhere else; the form draws what that file says.
- **The canvas of a workflow** (`lib/resource-graph/`, `features/resource-graph/`) draws it as what it reads and what
  it makes:
  - `graph.ts` reads the workflow with what the canvas needs at hand: what each operation reads and makes, the name it
    goes by, and which output of it each result is. Where each result stands in the execution shown is `states.ts`.
    What is added from the canvas, placed beside what it reads so that nothing else moves, is `edit.ts`; `layout.ts`
    lays the whole graph out from left to right, only when someone asks to arrange it. None of them imports React.
  - React Flow is used only in the canvas (`resource-graph-canvas.tsx`, with what it selects, where it looks, the
    nodes it has React Flow measure again when it lost their handles, and the others' pointers:
    `use-canvas-selection.ts`, `use-canvas-view.ts`, `use-handles-measured.ts`, `canvas-pointers.tsx`), what it draws
    (`graph-elements.ts`, `graph-nodes.tsx`) and the pieces of a canvas in `components/canvas/` (`comment-node.tsx`,
    `under-node.tsx`). A version or an external resource is a capsule (`resource-capsule.tsx`), a result a tile
    (`result-tile.tsx`), and an operation a mark (`operation-mark.tsx`) whose card hangs under it
    (`operation-card.tsx`). The canvas reports what is selected and where it was right-clicked; what can be done there
    is the editor's (`use-canvas-commands.ts`, `canvas-menu.tsx`). A menu item that cannot be chosen for a reason
    stays where the keyboard goes, and says why under its name.
  - What the canvas changes, it asks the page for (`GraphChanges`, `use-graph-changes.ts`): putting a resource on the
    workflow (`put-resource.tsx`), adding an operation from a version or a result (`add-operation.tsx`), reading a
    resource into an operation by a line drawn between them, which asks for the port and the file where it must
    (`read-into.tsx`), removing, arranging, and executing up to a result.
  - The list beside the canvas (`resource-graph-list.tsx`) reads the same content: what the workflow reads, each once,
    and the results its operations make, in the order the graph reads from left to right. It is the workspace panel's
    first view, "On this workflow".
- **The files of a resource** (`components/files/`), a dataset's or a model's version or an external resource's
  repository, are a tree (`files.ts`, `FileTree`). What kind a file is, and so how it is shown, is the table in
  `file-kinds.ts`, by its extension, since the File Service types nearly every file the same. `preview.ts` reads what is
  shown: of a version's file, only the start of its text, with a range request, so a file of any size is shown at
  once, and images, videos and sound stream from the file's link; of a repository's file, the text the catalog gives,
  as code or as Markdown. A kind is added there and drawn in `file-preview.tsx`.
- **Chats** (`features/agent/`): a chat is a conversation of the catalog, which starts, lists, renames, shares and
  deletes it; the Agent Service has only its socket (`chat-client.ts`). Its id is its rid, a number. What a person may
  do in a chat is `can(chatResource(chat), action)`, as for any resource: reading lets them watch, editing lets them
  write. The lists of chats are `chatListQuery`, kept under `resourceListKey("conversation")`. What goes with a
  message is a `Reference` (`protocol.ts`): a dataset or a model picked from a card, or the operator it is about, which
  the editor's route keeps, from the canvas's menu to the chat's box, and which the message then shows.
- **Executions** (`lib/execution/`, `features/execution/`): say "execution", "execute", never "run". An execution
  is created by the Dashboard service (`POST /api/executions`), which has the unit start it; the unit's socket
  follows it, and a pause, a resume or a kill names it. While the unit does not show the execution it follows, the
  client asks the service where it stands (`GET /api/executions/{eid}/state`). An execution up to a result is sent the
  workflow with that result as its target: the compiler plans the operation that makes it and those it reads from, and
  each of their results that is kept is kept. What the unit refuses is a notice beside the controls, never one of the
  execution's errors. The request that creates one and the messages of the socket are typed in `protocol.ts` from the
  Scala classes; a request holds exactly those fields.
- **A page of two features** is put together in its route, which gives each what it needs of the other through
  props, as `routes/_signed-in/workflows/$workflowId.tsx` does for editing and executing.
- **`lib/`** never imports React. Every backend call goes through `api()` in `lib/api-client.ts`, or, for the Texera
  API under `/api/v1`, through `components/resource/catalog.ts`.
- **Who may read what**: whoever reads a page is a `Reader` (`lib/sign-in.ts`), the user or a guest. A query of what
  anyone may read, signed in or not (a guest's lists and public copies, how people sign in, the public settings), has
  a key that starts with `publicKey`; everything else is the signed-in user's, and goes when the sign-in changes. An area of the navigation that the settings switch off is left out of
  it (`app/navigation.ts`), and the administration's pages are not found for anyone but an administrator.
- **Code depends downward only**: `routes/` -> `features/` -> `components/` -> `lib/`. A feature never imports
  another feature, and a shared component never imports a feature or `app/`. The linter fails an import that goes
  the other way, a color value or a color of Tailwind's palette in a component, a raw length, and a comparison of
  an access level outside `can()`.
- **`styles/`** defines the colors, the corner radius and the fonts as tokens. Components use Tailwind utilities mapped
  to them, never color values, and take spacing and widths from Tailwind's spacing scale, never a raw length.
- **`src/routeTree.gen.ts`** is written by the router plugin when `yarn dev`, `yarn test` or `yarn build` runs, so
  after adding a route, run one of them before `yarn typecheck`. Commit it; never edit it.
- **Dependencies** have exact versions, with no `^` or `~` (re-pin what `yarn shadcn add` adds), and a license the
  ASF allows in a release, such as MIT, BSD, ISC or Apache-2.0. `LICENSE-binary` lists every package `yarn build`
  bundles, under its license: when that changes, the license check in Before Finishing names what to add or update.

## Tests First

Write the failing test, see it fail, then write the code. Each test covers valid input, invalid input and edge
cases, including bad server answers (4xx, 5xx, malformed bodies).

- A test sits beside its code. In `src/testing/render.tsx`, `renderApp(url, { signedIn })` opens the whole app and
  `renderWithProviders(ui, { signedIn })` renders one component, signed in when given a signed-in user
  (`signedInUserFor(user)`). A test that renders nothing signs in with `signInAs(user)` from `src/testing/sign-in.ts`.
- The fake backend in `src/testing/mock-api/` follows the real API and resets before each test. Who may do what with
  a resource of any kind is one rule there too (`access.ts`), which every fake endpoint asks, and one sequence numbers
  the resources of every kind (`nextRid`). A test changes an
  answer with `server.use(...)`, and a request with no handler fails the test. It has a stand-in engine
  (`engine.ts`) that computes a few operator types from tables in `db.files`, and the engine's socket. The shared
  editing service is not faked: its own code runs in the test (`shared-editing.ts`) and works with the fake
  backend, so compiling, executing and editing together are tested without Docker. Someone else in a workflow's
  room is a second `WorkflowRoom` that the test makes.
- jsdom cannot type into the code editor: a test tells CodeMirror what is typed (`EditorView.findFromDOM`), and
  typing with a keyboard is tested end to end.
- On the canvas, jsdom drags with `dragOnCanvas` (`src/testing/canvas.ts`). Test linking through `WorkflowDocument`,
  and open an operator's card with the keyboard, Enter on its group, as `$workflowId.test.tsx` does. jsdom lays
  nothing out, and `src/testing/setup.ts` gives every element one size: places worked out from that size are tested
  in jsdom; real sizes, and what is seen, are checked in a story.
- Find elements by role and accessible name, as a user does, and name each test after a behavior.
- Vitest serves the app at `/`, not at `/alpha/`, so links in unit tests have no `/alpha` prefix.
- A story never calls the network: it puts its data in the query cache. A story whose data comes from the cache, or
  whose layout depends on the screen's width, checks it in a `play` function, as the share dialog's and the shell's
  stories do. A story imports nothing that only a test loads, such as Vitest, Testing Library's renderer or the fake
  backend.
- The canvas's stories draw `WorkflowCanvas` from literal data (`@/testing/workflow`), and the editor's open
  `WorkflowEditor` on a document of its own that enters no room (`useLocalEditing` in `src/testing/editing.ts`).
  After each, they check that they asked the backend nothing, not even for a socket, and that no text is under 12px
  (`src/testing/stories.ts`).
- An end-to-end test is one user task, written once against a page-object interface in `e2e/support/apps/` (such as
  `DatasetApp`), so it runs on both apps.

## Before Finishing

Run from `frontend-react/`, and fix everything they report:

```bash
yarn test && yarn typecheck && yarn lint && yarn format && yarn build
yarn build-storybook && yarn test:stories   # when a story or a component with a story changed
yarn test:e2e                               # with the backend of `yarn stack:up` running
../bin/licensing/check_binary_deps.py react-npm dist/3rdpartylicenses.json   # after yarn build
```

Every new text file starts with the Apache license header; check them from the repository root with
`license-eye -c .licenserc.yaml header check`. Install it with
`go install github.com/apache/skywalking-eyes/cmd/license-eye@v0.8.0`, the version CI uses. `yarn format:fix` formats
the code.
