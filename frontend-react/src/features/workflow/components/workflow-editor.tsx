/**
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import { GitCompareArrowsIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { typing, undoing } from "@/components/canvas/keys";
import { editingNotice } from "@/components/canvas/presence";
import { ErrorAlert } from "@/components/feedback/error-alert";
import { FloatingArea } from "@/components/floating/floating-area";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { PagePending } from "@/components/layout/page";
import type { OperatorProgress, OperatorResults } from "@/lib/execution/client";
import type { ExecutionUpTo, GraphOpening, Keeping, Refusal } from "@/lib/resource-graph/canvas";
import type { ResultResource } from "@/lib/resource-graph/graph";
import { codeLanguage } from "@/lib/workflow/code";
import type { PortSchemas } from "@/lib/workflow/compilation";
import { heldByOthers } from "@/lib/workflow/holds";
import type { Point } from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorMetadata, OperatorSchema } from "@/lib/workflow/operator-schema";
import type { Collaborator } from "@/lib/workflow/presence";
import { udfParametersProperty } from "@/lib/workflow/resources";
import type { WorkflowVersion } from "@/lib/workflow/versions";
import type { Workflow } from "../api";
import { useCanvasCommands } from "../use-canvas-commands";
import { useFollowing } from "../use-following";
import { useGraphChanges } from "../use-graph-changes";
import { useOperationSettings } from "../use-operation-settings";
import { useUdfParameters } from "../use-udf-parameters";
import { useVersionCopy } from "../use-version-copy";
import type { WorkflowEditing } from "../use-workflow-editing";
import { type Comparison, type PastView, type PastWorkflow, useWorkflowHistory } from "../use-workflow-history";
import { useWorkspaceViews } from "../use-workspace-views";
import type { WorkspaceView } from "../workspace-views";
import { AddOperation } from "./add-operation";
import { CanvasMenu } from "./canvas-menu";
import { CodeWindow } from "./code-window";
import { CommentsPanel } from "./comments-panel";
import { EditorNotice, LostChangesNotice, MissingVersionNotice, RestoredNotice } from "./editor-notice";
import { EditorToolbar } from "./editor-toolbar";
import { OperatorMenu } from "./operator-menu";
import type { PropertyControls } from "./property-form";
import { PutResource } from "./put-resource";
import { ReadInto } from "./read-into";
import type { ResourcesShown } from "./resources-shown";
import { VersionBar } from "./version-bar";
import { VersionChanges } from "./version-changes";
import { VersionList } from "./version-list";
import { WorkflowMenu } from "./workflow-menu";
import { WorkflowSettingsForm } from "./workflow-settings";
import { WorkspacePanel } from "./workspace-panel";

export interface WorkflowEditorProps {
  workflow: Workflow;
  metadata: OperatorMetadata;
  editing: WorkflowEditing;
  /** The signed-in user, whose comments are theirs to change. */
  user: { id: number; name: string };
  /** What each operation is doing in the execution being shown, by its id. */
  progress?: Record<string, OperatorProgress>;
  /** What the execution being shown kept of each operation's outputs, by its id and then each output's index. */
  results?: Record<string, OperatorResults>;
  /** What the card of a kept result holds, by its operation and its output's index, from the feature that executes it. */
  result?: (operationId: string, port: number) => ReactNode;
  /** What the executions that ran an operation recorded, by its id, for its card, from the feature that executes it. */
  operatorExecutions?: (operationId: string) => ReactNode;
  /**
   * The workflow's canvas and the list of what is on it, from the feature that draws them: the editor gives each what
   * it shows of the workflow, and what changes it there.
   */
  resources: { graph: (shown: ResourcesShown) => ReactNode; list: (shown: ResourcesShown) => ReactNode };
  /** Controls at the end of the toolbar, such as those that start and stop an execution. */
  toolbar?: ReactNode;
  /** A panel of another feature's that floats over the canvas beside the editor's own, such as what an execution
   * printed: a `FloatingPanel`. */
  panel?: ReactNode;
  /**
   * What another feature says over the canvas, at its top, as that an execution waits for a person's approval. It is
   * about the workflow as it is now, so it goes while a version is shown.
   */
  notice?: ReactNode;
  /**
   * The workflow's chat with the agent, from another feature: a `FloatingPanel` too. Unlike the execution's panel it
   * stays while a version is shown: the chat is about the workflow, whichever of its versions is looked at.
   */
  agent?: ReactNode;
  /**
   * Someone to follow whenever they are in the room, by their name, without being asked to: the agent, which is in
   * the room while it works, so that the canvas shows each operation as it adds it. Whoever goes their own way on the
   * canvas meanwhile is not led again until that someone comes anew.
   */
  guide?: string;
  /** The controls of an operation's settings that come from another feature, such as picking an environment. */
  propertyControls?: PropertyControls;
  /**
   * Why an operator type cannot be added, for one that cannot, as one that needs an environment this Texera does not
   * have: the operator menu shows it greyed, with why. Every type can be added, without it.
   */
  operatorUnavailable?: (type: OperatorSchema) => string | undefined;
  /**
   * Whether the workflow can be executed up to an operation now, and how, from the feature that executes it: a
   * result's card and the canvas's menu offer it. Without it, nothing does.
   */
  executeUpTo?: (operationId: string, port?: string) => ExecutionUpTo;
  /** The workflow's executions, from another feature, shown in the workspace panel beside its versions. */
  executions?: ReactNode;
  /** The version to show in place of the workflow, by its id, as the address names it. */
  version?: number;
  /**
   * The point at which to show the workflow as it was, in place of the workflow and of a version, as a replay of the
   * chat with the agent asks for at each of its steps: it is only looked at, with what the step changed marked.
   */
  past?: PastWorkflow;
  /** Shows a version, or the workflow again. */
  onVersion?: (versionId: number | undefined) => void;
  /** A version was copied into a new workflow, which is the user's to open. */
  onCopied?: (workflowId: number) => void;
  /** The project the user works in, which a copy of a version goes into. */
  project?: number;
  /**
   * Asks the agent about an operation, in the chat of another feature, as the canvas's menu offers on one operation:
   * the operation goes with the next message. Without it, the menu does not offer it.
   */
  onAskAgent?: (operation: { operatorId: string; name: string; operatorType: string }) => void;
  /**
   * An operation to select, bring into view and open, as one that a message of the chat is about when it is clicked
   * there. Each new value shows its operation, if the workflow has it, and follows no one meanwhile.
   */
  show?: { operatorId: string };
}

const sameIds = (ids: readonly string[], others: readonly string[]) =>
  ids.toSorted().join() === others.toSorted().join();
const nothing: readonly string[] = [];
const nothingHeld: ReadonlyMap<string, Collaborator> = new Map();
/** What the compiling service says of what is only looked at, as a version: no columns arrive, and nothing is wrong. */
const nothingArrives: PortSchemas = {};
const nothingWrong: Readonly<Record<string, string>> = {};

/**
 * The workflow editor: the workflow's canvas (design/workflow-graph.md), with panels that float over it. On the canvas
 * the versions and external resources the workflow reads, the operations, the results they make and the notes stand
 * where everyone sees them; an operation is added from what it reads, or from the operators, a line drawn from a
 * resource to an operation has the operation read it, and an operation's settings are edited in its card. A change
 * that would break a rule of the workflow, as one that closes a cycle, is refused, from here or from anyone else, and
 * the canvas says why. The workspace panel holds what is on the workflow, the operators to add, the versions, the
 * executions and the settings; the panel on the right holds the comments of the note selected, the code opened from
 * this user's card or the code of the person they follow, or what a version shown changed. Each is moved, resized and
 * minimized as the user likes. The editor shows where the other people editing the workflow are, and lets the user
 * follow one of them. One person at a time edits an operation's settings: whoever opened its card first holds it
 * (holds.ts), and the others see who, and open its card only to read, changing nothing of it until they are done; its
 * code stays anyone's to type in. Someone who may only view the workflow gets the canvas and the panels with nothing
 * to change in them. A version is shown as it was, with what changed, without touching the workflow itself.
 */
export function WorkflowEditor({
  workflow,
  metadata,
  editing,
  user,
  progress,
  results,
  result,
  operatorExecutions,
  resources,
  toolbar,
  panel,
  notice,
  agent,
  guide,
  propertyControls,
  operatorUnavailable,
  executeUpTo,
  executions,
  version,
  past,
  onVersion,
  onCopied,
  project,
  onAskAgent,
  show,
}: WorkflowEditorProps) {
  const { entry, offline, save, saveProblem, collaborators, me } = editing;
  const { document, room, content, history, schemas, inputSchemas, outputSchemas, problems } = editing;
  const { lostOfflineChanges, acknowledgeLostChanges } = editing;
  const { readonly } = workflow;
  /** What is selected on the canvas: nodes and reads, by their ids. */
  const [selection, setSelection] = useState(nothing);
  /** Where a note that this user is starting will go. */
  const [draftNote, setDraftNote] = useState<Point>();
  /** Where the pointer is on the canvas, while it is there. */
  const pointer = useRef<Point>(undefined);
  /**
   * The card this user has open, and whether it was opened only to read, as the card of an operation someone else held
   * when it was opened is, until it is opened again; and whether it opened for an operation this user just added,
   * which is there to be set.
   */
  const [openCard, setOpenCard] = useState<{ opened: GraphOpening; toRead: boolean; added?: boolean }>();
  /**
   * The operation whose code this user opened, from its card: it closes as this user opens another card, and stays
   * open when someone else turns out to hold the card, as no one holds code.
   */
  const [openedCode, setOpenedCode] = useState<string>();
  /** The person this user follows: the canvas selects what they select, and their code opens when they open it. */
  const { followed, follow, goOwnWay } = useFollowing(collaborators, guide);
  /** What the canvas is to select and bring into view: what this user pasted or put on it, or a change they asked for. */
  const [revealed, setRevealed] = useState<string[]>();
  /** The operation the page last asked to show, which is shown when another is asked for. */
  const [shownLast, setShownLast] = useState(show);
  /** A change that was refused, said over the canvas until it is closed: this user's, or one the room took back. */
  const [refusal, setRefusal] = useState<Refusal>();
  const [heard, setHeard] = useState(editing.refused);
  if (editing.refused !== heard) {
    setHeard(editing.refused);
    setRefusal(editing.refused);
  }
  const refuse = (message: string) => setRefusal(previous => ({ message, at: (previous?.at ?? 0) + 1 }));

  const workspace = useFloatingPanel({
    id: "workflow-workspace",
    dock: "left",
    size: { width: 280 },
    fullHeight: true,
  });
  const details = useFloatingPanel({ id: "workflow-details", dock: "right", size: { width: 320 } });
  const codeWindow = useFloatingPanel({ id: "workflow-code", dock: "right", size: { width: 560, height: 720 } });
  const rail = useWorkspaceViews([
    "contents",
    // Nothing is added to a version, nor to the workflow as it was at a step of a chat, nor by someone who may only view
    // the workflow.
    ...(readonly || version !== undefined || past !== undefined ? [] : (["operators"] as const)),
    "versions",
    ...(executions ? (["executions"] as const) : []),
    "settings",
  ]);
  /** Whether the canvas shows a small map of the whole workflow, which lies over a corner of it. */
  const [map, setMap] = useState(false);
  const [comparison, setComparison] = useState<Comparison>("previous");
  /** The version this user restored last, until they have seen that it is restored. */
  const [restored, setRestored] = useState<WorkflowVersion>();
  const versionCopy = useVersionCopy(workflow.name, project, onCopied);
  const workflowHistory = useWorkflowHistory({
    workflowId: workflow.id,
    active: (rail.view === "versions" && !workspace.minimized) || version !== undefined || past !== undefined,
    versionId: version,
    comparison,
    at: past,
    content,
    saved: save === "saved",
  });
  /** The version shown in place of the workflow, if one is: the workflow as it was at a point is shown before it. */
  const versionView = version === undefined || past ? undefined : workflowHistory.view;
  /** What the canvas shows in place of the workflow, if anything: the workflow as it was at a point, or a version. */
  const viewing: PastView | undefined = past ? workflowHistory.past : versionView;
  const versionShown = viewing !== undefined;
  const shownContent = viewing ? viewing.shown : content;
  /** Whether what the canvas shows is only looked at: a version, or a workflow this user may only view. */
  const onlyLooking = readonly || versionShown;
  /**
   * The operations that someone else holds, each with whoever holds it (holds.ts): theirs to change until they are
   * done, and meanwhile their cards open here only to read. A hold stops changing, never reading. A version shown is
   * the workflow as it was, which no one holds.
   */
  const held = useMemo(
    () => (versionShown ? nothingHeld : heldByOthers(me, collaborators)),
    [versionShown, me, collaborators]
  );
  const commands = useCanvasCommands({
    document,
    content,
    selection,
    schemas,
    readonly,
    held,
    pointer: () => pointer.current,
    onPasted: setRevealed,
    onRefused: refuse,
  });
  // Whether a result is kept is changed from its card, though not that of an operation someone else holds. Others move
  // their pointers all the time: the switches change only when who holds what does.
  const holdersKey = JSON.stringify([...held].map(([operationId, { name }]) => [operationId, name]));
  const holders = useMemo(() => new Map(JSON.parse(holdersKey) as [string, string][]), [holdersKey]);
  const keeping = useCallback(
    (result: ResultResource): Keeping => {
      const holder = holders.get(result.operation);
      return {
        ...(holder !== undefined && { problem: editingNotice([{ name: holder }]) }),
        keep: kept => {
          if (holder === undefined) document.keep(result.id, kept);
        },
      };
    },
    [holders, document]
  );
  const changes = useGraphChanges({
    document,
    content,
    schemas,
    held,
    // A new operation is selected and brought into view, and is there to be set: its card opens with its first setting
    // ready to type in.
    onAdded: id => {
      setRevealed([id]);
      open({ kind: "operation", id }, { added: true });
    },
    onPut: id => setRevealed([id]),
    onRefused: refuse,
  });

  const selectedNote =
    !viewing && selection.length === 1 ? content.notes.find(each => each.id === selection[0]) : undefined;
  const [single] = commands.operations.length === 1 ? commands.operations : [];
  const opened = openCard?.opened;
  const openedOperation =
    opened?.kind === "operation" ? shownContent.operations.find(each => each.id === opened.id) : undefined;
  // A card open to change its operation closes when someone else turns out to hold the operation, as when they opened
  // it at the same moment and began first, and then says who is editing it. The code opened from it stays open: code
  // is shared text, which no one holds. A card open only to read stays as it is: there is nothing in it to hold.
  if (openCard && openedOperation && !onlyLooking && !openCard.toRead && held.has(openedOperation.id)) {
    setOpenCard(undefined);
  }
  /** Whether the card that is open changes nothing: on a canvas only looked at, or opened only to read. */
  const cardToRead = onlyLooking || openCard?.toRead === true;
  // The others are told which operation this user has open to change, and leave it to them meanwhile; a card open
  // only to read tells them nothing.
  const claimed = cardToRead ? undefined : openedOperation?.id;
  useEffect(() => room.edit(claimed), [room, claimed]);
  // An operation the page asks to show is this user's own doing, as a click in the chat: no one is followed meanwhile.
  if (show !== shownLast) {
    setShownLast(show);
    if (show && !viewing && content.operations.some(each => each.id === show.operatorId)) {
      setRevealed([show.operatorId]);
      open({ kind: "operation", id: show.operatorId });
    }
  }
  // While this user follows someone, which code is open is theirs to say.
  const codeOf = followed ? followed.code : openedCode;
  const coded = codeOf === undefined ? undefined : shownContent.operations.find(each => each.id === codeOf);
  const language = coded && codeLanguage(coded.operatorType);
  const code = !viewing && coded && language ? document.code(coded.id) : undefined;
  const shownCode = code && coded?.id;
  useEffect(() => room.openCode(shownCode), [room, shownCode]);
  // The parameters a UDF's code declares are kept in step with the code this user may type in: the code of the
  // person they follow, or else the code they opened from their card, which stays when someone else takes the card,
  // or else their open card's. A card is never open while they follow someone, and the code they open is their card's,
  // so the two name one operation.
  const stepped = coded ?? openedOperation;
  const steppedSchema = stepped && schemas.get(stepped.operatorType);
  const declaresParameters =
    !onlyLooking && steppedSchema && udfParametersProperty in (steppedSchema.jsonSchema.properties ?? {});
  const parametersProblem = useUdfParameters(document, declaresParameters ? stepped?.id : undefined);

  /**
   * Opens a card, closing the one that was open, or closes it: everything this user does to the card they have open.
   * Opening one is this user's own doing, so no one is followed after it, and the code they opened from another card
   * closes. The card of an operation someone else holds opens only to read, and stays so until it is opened again.
   */
  function open(next: GraphOpening | undefined, { added = false } = {}) {
    if (next) goOwnWay();
    setOpenCard(next && { opened: next, toRead: next.kind === "operation" && held.has(next.id), added });
    if (openedCode !== (next?.kind === "operation" ? next.id : undefined)) setOpenedCode(undefined);
  }

  function handleSelect(ids: string[]) {
    setSelection(ids);
    // What was shown is shown again when it is asked for again, once something else was selected.
    if (revealed && !sameIds(ids, revealed)) setRevealed(undefined);
    if (viewing) return;
    room.select(ids);
    // Selecting anything but what the followed person has selected is this user going their own way.
    if (followed && !sameIds(ids, followed.selection)) goOwnWay();
    if (ids.length > 0) setDraftNote(undefined);
  }

  /**
   * Starts following someone, or stops. From then on they say what the canvas shows, not what this user added: this
   * user's card closes, and no card of theirs opens here.
   */
  function handleFollow(clientId: number | undefined) {
    setRevealed(undefined);
    open(undefined);
    follow(clientId);
  }

  /** Opens the code of an operation whose card is open, or closes the code: this user's own doing either way. */
  const openCode = useCallback(
    (operationId: string | undefined) => {
      goOwnWay();
      setOpenedCode(operationId);
    },
    [goOwnWay]
  );

  const operationSettings = useOperationSettings({
    document,
    schemas,
    content: shownContent,
    inputSchemas: viewing ? nothingArrives : inputSchemas,
    problems: viewing ? nothingWrong : problems,
    controls: propertyControls,
    toRead: cardToRead,
    codeReadOnly: onlyLooking,
    focusFirst: openCard?.added === true,
    // A version's code is read in its changes, as how it differs.
    onOpenCode: viewing ? undefined : openCode,
    stepped: stepped?.id,
    parametersProblem,
  });

  /**
   * Shows a version in place of the workflow, or the workflow again. Looking at a version follows no one, and the
   * card that was open closes.
   */
  function openVersion(versionId: number | undefined) {
    open(undefined);
    setDraftNote(undefined);
    setRevealed(undefined);
    onVersion?.(versionId);
  }

  function restore() {
    if (!versionView) return;
    document.restore(versionView.version.content);
    setRestored(versionView.version);
    openVersion(undefined);
  }

  function handleKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") goOwnWay();
    if (onlyLooking || typing(event.target) || !undoing(event)) return;
    event.preventDefault();
    if (event.shiftKey) document.redo();
    else document.undo();
  }

  if (entry === "refused") {
    return (
      <div className="p-6">
        <ErrorAlert error="You may not open this workflow." />
      </div>
    );
  }
  // Until the workflow's room is entered, there is no workflow to show.
  if (entry === "entering") {
    return (
      <div className="space-y-4 p-6">
        <ErrorAlert error={offline ? "The shared editing service cannot be reached. Trying again…" : undefined} />
        <PagePending />
      </div>
    );
  }

  /**
   * The panel on the right: the changes of the version that is shown, or the comments of the note selected on the
   * canvas, or the code opened from this user's card or the code of the person they follow. The workflow as it was at
   * a point has none: what changed there is marked on the canvas, and told by what asked for it.
   */
  function detailsPanel(): ReactNode {
    if (versionView) {
      return (
        <FloatingPanel
          panel={details}
          title="What changed"
          icon={GitCompareArrowsIcon}>
          <div className="space-y-4 p-4">
            <ErrorAlert error={versionCopy.problem} />
            <VersionChanges
              diff={versionView.diff}
              schemas={schemas}
              onShow={id => setRevealed([id])}
            />
          </div>
        </FloatingPanel>
      );
    }
    if (viewing) return null;
    if (selectedNote ?? draftNote) {
      return (
        <CommentsPanel
          panel={details}
          note={selectedNote}
          draft={draftNote}
          document={document}
          user={user}
          readonly={readonly}
          onClose={() => {
            setDraftNote(undefined);
            setRevealed([]);
          }}
          onAdded={id => {
            setDraftNote(undefined);
            setRevealed([id]);
          }}
          onRefused={refuse}
        />
      );
    }
    if (coded && language && code) {
      return (
        <CodeWindow
          panel={codeWindow}
          operation={coded}
          name={operatorName(coded, schemas)}
          text={code}
          language={language}
          collaborators={collaborators}
          awareness={room.awareness}
          readOnly={readonly}
          onClose={() => openCode(undefined)}
        />
      );
    }
    return null;
  }

  /** The workflow, or the version shown, as the canvas and the list of what is on it draw it. */
  const shownResources: ResourcesShown = {
    content: shownContent,
    schemas,
    outputSchemas: viewing ? {} : outputSchemas,
    progress: viewing ? undefined : progress,
    results: viewing ? undefined : results,
    result,
    collaborators: viewing ? undefined : collaborators,
    settings: operationSettings,
    operatorExecutions,
    opened,
    onOpen: open,
    marks: viewing?.marks,
    map,
    selection,
    shown: followed && !viewing ? followed.selection : revealed,
    draftNote: viewing ? undefined : draftNote,
    notice: viewing ? undefined : notice,
    refused: viewing ? undefined : refusal,
    onDismissRefusal: () => setRefusal(undefined),
    onSelect: handleSelect,
    // The others see where this user's pointer is on the canvas, and that it left.
    onPoint: at => {
      pointer.current = at;
      if (!viewing) room.point(at);
    },
    // A version is looked at, not executed.
    ...(!viewing && { executeUpTo }),
    ...(!viewing && {
      menu: target => (
        <CanvasMenu
          target={target}
          commands={commands}
          readonly={readonly}
          onComment={() => setDraftNote(target.at)}
          onArrange={changes.arrange}
          upTo={single && executeUpTo?.(single.id)}
          onAsk={
            single &&
            onAskAgent &&
            (() =>
              onAskAgent({
                operatorId: single.id,
                name: operatorName(single, schemas),
                operatorType: single.operatorType,
              }))
          }
        />
      ),
    }),
    ...(!onlyLooking && {
      empty: "Nothing is on this workflow yet: put a resource on it from the list, or add an operator.",
      editing: changes.editing,
      onAddFrom: changes.addFrom,
      // A card open only to read, as one of an operation someone else holds, removes nothing.
      ...(!cardToRead && { onRemove: (operationId: string) => changes.editing.onDelete([operationId]) }),
      onRemoveResource: (id: string) => document.remove([id]),
      keeping,
    }),
  };

  /** What each view of the workspace panel holds. */
  function workspaceContent(each: WorkspaceView): ReactNode {
    switch (each) {
      case "contents":
        return resources.list(shownResources);
      case "operators":
        return (
          <OperatorMenu
            metadata={metadata}
            unavailable={operatorUnavailable}
            onAdd={changes.addOperator}
          />
        );
      case "versions":
        return (
          <VersionList
            versions={workflowHistory.versions}
            error={workflowHistory.error}
            shown={version}
            onOpen={openVersion}
          />
        );
      case "executions":
        return executions;
      case "settings":
        return (
          <WorkflowSettingsForm
            // The settings someone else saves show at once.
            key={JSON.stringify(shownContent.settings)}
            settings={shownContent.settings}
            readonly={onlyLooking}
            onSave={settings => document.setSettings(settings)}
          />
        );
    }
  }

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onKeyDown={handleKeyDown}>
      <EditorToolbar
        workflow={workflow}
        save={save}
        saveProblem={saveProblem}
        offline={offline}
        collaborators={collaborators}
        followed={followed}
        onFollow={handleFollow}
        viewing={versionShown}
        onlyLooking={onlyLooking}
        history={history}
        onUndo={() => document.undo()}
        onRedo={() => document.redo()}
        menu={
          <WorkflowMenu
            name={workflow.name}
            content={content}
            readonly={readonly}
            onArrange={changes.arrange}
            map={map}
            onMapChange={setMap}
          />
        }
        toolbar={toolbar}
      />
      {past && viewing && (
        <EditorNotice role="status">The workflow as it was at this step. It is only looked at here.</EditorNotice>
      )}
      {versionView && (
        <VersionBar
          view={versionView}
          comparison={comparison}
          canRestore={!readonly}
          copying={versionCopy.copying}
          onComparison={setComparison}
          onOpen={openVersion}
          onRestore={restore}
          onCopy={() => void versionCopy.copy(versionView.version)}
          onClose={() => openVersion(undefined)}
        />
      )}
      {version !== undefined && !past && workflowHistory.versions && !versionView && (
        <MissingVersionNotice
          version={version}
          onBack={() => openVersion(undefined)}
        />
      )}
      {restored && !viewing && (
        <RestoredNotice
          savedAt={restored.savedAt}
          onUndo={() => {
            document.undo();
            setRestored(undefined);
          }}
          onDismiss={() => setRestored(undefined)}
        />
      )}
      {lostOfflineChanges && <LostChangesNotice onAcknowledge={acknowledgeLostChanges} />}
      <FloatingArea
        className="min-h-0 flex-1"
        panels={
          <>
            <WorkspacePanel
              panel={workspace}
              view={rail.view}
              onView={rail.choose}
              views={rail.views.map(each => ({
                view: each,
                content: workspaceContent(each),
                // A resource is put on the workflow from the head of the list of what is on it.
                ...(each === "contents" && !onlyLooking && { actions: <PutResource onPut={changes.put} /> }),
              }))}
              onReorder={rail.reorder}
            />
            {detailsPanel()}
            {!viewing && panel}
            {agent}
          </>
        }>
        <div
          className="size-full"
          {...(viewing ? {} : commands.handlers)}>
          {resources.graph(shownResources)}
        </div>
      </FloatingArea>
      {changes.adding && (
        <AddOperation
          from={changes.adding}
          menu={(unavailable, onAdd) => (
            <OperatorMenu
              metadata={metadata}
              unavailable={type => operatorUnavailable?.(type) ?? unavailable(type)}
              onAdd={onAdd}
            />
          )}
          onAdd={changes.add}
          onClose={changes.cancel}
        />
      )}
      {changes.reading && (
        <ReadInto
          what={changes.reading.what}
          version={changes.reading.version}
          operation={changes.reading.operationName}
          ports={changes.reading.ports}
          onRead={changes.read}
          onClose={changes.cancel}
        />
      )}
    </div>
  );
}
