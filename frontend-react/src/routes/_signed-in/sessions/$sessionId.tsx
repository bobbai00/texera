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

import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FileCodeIcon } from "lucide-react";
import { lazy, Suspense, useCallback, useMemo, useState } from "react";
import { attachToChat } from "@/app/attach-to-chat";
import { useMainNavigation } from "@/app/use-main-navigation";
import { useSignedInUser } from "@/app/use-signed-in-user";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import { FullPageShell } from "@/components/layout/shell";
import { PagePending } from "@/components/layout/page";
import { useWorkingProject } from "@/components/resource/working-project";
import { publicSettingsQuery } from "@/components/settings/api";
import { AgentPanel } from "@/features/agent/components/agent-panel";
import { DatasetFilePicker, DatasetVersionPicker } from "@/features/dataset/components/dataset-path-picker";
import { EnvironmentPicker } from "@/features/environment/components/environment-picker";
import { useMissingEnvironments } from "@/features/environment/use-missing-environments";
import { ExecutionControls } from "@/features/execution/components/execution-controls";
import { ResultView } from "@/features/execution/components/result-view";
import { useEarlierResults } from "@/features/execution/earlier-results";
import { useExecution } from "@/features/execution/use-execution";
import { useExecutionUpTo } from "@/features/execution/use-execution-up-to";
import type { Opened } from "@/features/resource-graph/components/graph-canvas";
import { ResourceGraphCanvas } from "@/features/resource-graph/components/resource-graph-canvas";
import { ResourceGraphList } from "@/features/resource-graph/components/resource-graph-list";
import { sessionQuery } from "@/features/session/api";
import { AddOperation } from "@/features/workflow/components/add-operation";
import { PutResource } from "@/features/workflow/components/put-resource";
import { SessionPage } from "@/features/session/components/session-page";
import { operatorMetadataQuery } from "@/features/workflow/api";
import { OperatorMenu } from "@/features/workflow/components/operator-menu";
import { OperatorProperties } from "@/features/workflow/components/operator-properties";
import { useUdfParameters } from "@/features/workflow/use-udf-parameters";
import { useWorkflowEditing } from "@/features/workflow/use-workflow-editing";
import { can } from "@/lib/resource";
import { newOperation } from "@/lib/resource-graph/edit";
import { resourceGraphOf } from "@/lib/resource-graph/graph";
import { progressOf } from "@/lib/resource-graph/states";
import type { SignedInUser } from "@/lib/sign-in";
import { codeLanguage, codeLanguageNames } from "@/lib/workflow/code";
import type { Operator } from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorMetadata } from "@/lib/workflow/operator-schema";
import { type ParameterType, parameterDeclaration, udfParametersProperty } from "@/lib/workflow/udf-parameters";

// The code of an operation is read and written in the editor's own, which is loaded when someone first opens one.
const CodePanel = lazy(() =>
  import("@/features/workflow/components/code-panel").then(module => ({ default: module.CodePanel }))
);

// A session's page, for whoever it is shared with: its graph, which everyone in its room sees change together. Its
// draft is a workflow document (design/session.md), so the room is the one a workflow's editor enters.
export const Route = createFileRoute("/_signed-in/sessions/$sessionId")({
  params: {
    // A session's id is a number; any other address is not found.
    parse: ({ sessionId }) => (/^\d+$/.test(sessionId) ? { sessionId: Number(sessionId) } : false),
    stringify: ({ sessionId }) => ({ sessionId: String(sessionId) }),
  },
  // The chat with the agent to open first, by its id, as one opened from the list of chats: ?chat=60.
  validateSearch: (search: Record<string, unknown>): { chat?: number } => {
    const chat = Number(search.chat);
    return { chat: Number.isInteger(chat) && chat > 0 ? chat : undefined };
  },
  loader: async ({ context: { queryClient }, params: { sessionId } }) => {
    await Promise.all([
      queryClient.ensureQueryData(sessionQuery(sessionId)),
      queryClient.ensureQueryData(operatorMetadataQuery()),
      // What the navigation beside the page shows.
      queryClient.ensureQueryData(publicSettingsQuery()),
    ]);
  },
  // Another session is another room: nothing of one may show in the next.
  remountDeps: ({ params }) => params,
  component: SessionRoute,
});

/** The fields of an operator's settings that pick a file, a version or an environment, as the editor's. */
const propertyControls = {
  datasetFile: DatasetFilePicker,
  datasetVersion: DatasetVersionPicker,
  environment: EnvironmentPicker,
};

function SessionRoute() {
  const signedIn = useSignedInUser();
  const { data: metadata } = useSuspenseQuery(operatorMetadataQuery());
  // The sign-in has just ended, and the guard is on its way to the sign-in page.
  if (!signedIn) return null;
  return (
    <Session
      signedIn={signedIn}
      metadata={metadata}
    />
  );
}

/**
 * The page of five features: the session, its graph, which the room it shares with a workflow's editor fills, the
 * editing of what is on it, its execution, and the chat with the agent, which does both. Each is given what it needs of
 * the others here, so that none knows another.
 */
function Session({ signedIn, metadata }: { signedIn: SignedInUser; metadata: OperatorMetadata }) {
  const { sessionId } = Route.useParams();
  const { chat } = Route.useSearch();
  const navigate = Route.useNavigate();
  const navigation = useMainNavigation();
  const working = useWorkingProject();
  const { data: session } = useSuspenseQuery(sessionQuery(sessionId));
  const editing = useWorkflowEditing(sessionId, metadata, signedIn.name);
  const { content, schemas, outputSchemas, inputSchemas, problems, collaborators, me, document, history, room } =
    editing;
  const { save, offline, saveProblem } = editing;
  const changes = can(session, "edit");
  // A type of operator that needs an environment this Texera does not have cannot be added.
  const missingEnvironments = useMissingEnvironments();

  // Executing it, as the editor executes a workflow: all of it, or up to one result, on a unit chosen as there.
  const execution = useExecution(sessionId);
  const executeUpTo = useExecutionUpTo(execution, content, problems);
  const earlier = useEarlierResults(sessionId, content, problems, execution);
  // An operator that went wrong, or that a stop left at work, is shown failed (progressOf).
  const shown = useMemo(
    () => ({
      ...execution.snapshot,
      operators: progressOf(execution.snapshot),
      results: { ...execution.snapshot.results, ...earlier },
    }),
    [earlier, execution.snapshot]
  );
  const { client, recorded } = execution;
  const result = useCallback(
    (operatorId: string) => (
      <ResultView
        client={client}
        snapshot={shown}
        recorded={recorded}
        operatorId={operatorId}
      />
    ),
    [client, shown, recorded]
  );

  // What an operation is being added from, by its id on the graph, and the card the canvas opens once it is added.
  const graph = useMemo(() => resourceGraphOf(content, schemas), [content, schemas]);
  const [addingFrom, setAddingFrom] = useState<string>();
  const [opening, setOpening] = useState<Opened>();
  const from = graph.resources.find(node => node.id === addingFrom);
  const fromName = from?.kind === "result" && graph.operations.find(each => each.id === from.operation)?.name;

  function addOperation(operatorType: string, file?: string) {
    const schema = schemas.get(operatorType);
    setAddingFrom(undefined);
    if (!schema || !from || from.kind === "external-resource") return;
    if (from.kind !== "result" && file === undefined) return;
    const piece = newOperation(
      content,
      schema,
      from.kind === "result" ? { result: from } : { version: from, file: file ?? "" }
    );
    document.add(piece);
    // A new operation is there to be set: its card opens with its settings.
    setOpening({ kind: "operation", id: piece.operators[0].operatorID });
  }

  // The operation whose code is open, in the editor's panel for code: to write in, for whoever may change the session.
  // The parameters its code declares are kept in step with what this user types, as in the editor.
  const codeWindow = useFloatingPanel({ id: "workflow-code", dock: "right", size: { width: 560, height: 720 } });
  const [codeOf, setCodeOf] = useState<string>();
  const coded = codeOf === undefined ? undefined : content.operators.find(each => each.operatorID === codeOf);
  const language = coded && codeLanguage(coded.operatorType);
  const code = coded && language ? document.code(coded.operatorID) : undefined;
  const codedSchema = coded && schemas.get(coded.operatorType);
  const declaresParameters = udfParametersProperty in (codedSchema?.jsonSchema.properties ?? {});
  const parametersProblem = useUdfParameters(document, changes && declaresParameters ? codeOf : undefined);

  /** Declares one more parameter in an operation's code, and says why it could not, if it could not. */
  function addParameter(operatorId: string, name: string, type: ParameterType): string | undefined {
    const text = document.code(operatorId);
    if (!text) return "The code cannot be changed here.";
    const declaration = parameterDeclaration(text.toJSON(), name, type);
    if ("problem" in declaration) return declaration.problem;
    document.typeCode(operatorId, declaration.offset, declaration.text);
    return undefined;
  }

  /** An operation's settings, as the editor's card shows them: to change, for whoever may change the session. */
  function settings(operator: Operator) {
    const schema = schemas.get(operator.operatorType);
    return (
      schema && (
        <OperatorProperties
          operator={operator}
          schema={schema}
          inputSchemas={inputSchemas[operator.operatorID] ?? []}
          problem={problems[operator.operatorID]}
          controls={propertyControls}
          disabled={!changes}
          onProperty={(key, value) => document.setOperatorProperty(operator.operatorID, key, value)}
          onOpenCode={() => setCodeOf(operator.operatorID)}
          {...(operator.operatorID === codeOf && { parametersProblem })}
          {...(changes && {
            onAddParameter: (name: string, type: ParameterType) => addParameter(operator.operatorID, name, type),
          })}
        />
      )
    );
  }

  const codeName = coded ? operatorName(coded, schemas) : "";

  return (
    <FullPageShell
      user={signedIn}
      {...navigation}>
      <SessionPage
        session={session}
        me={me}
        others={collaborators}
        saving={{ save, offline, ...(saveProblem && { problem: saveProblem }) }}
        actions={changes && <PutResource onPut={resource => document.putResource(resource)} />}
        toolbar={
          <ExecutionControls
            execution={execution}
            content={content}
            executable={Object.keys(problems).length === 0}
          />
        }
        {...(changes && {
          undo: { history, onUndo: () => document.undo(), onRedo: () => document.redo() },
        })}
        contents={
          <ResourceGraphList
            content={content}
            schemas={schemas}
            outputSchemas={outputSchemas}
            progress={shown.operators}
            results={shown.results}
            {...(changes && { onRemoveResource: (key: string) => document.removeResource(key) })}
          />
        }
        graph={
          <ResourceGraphCanvas
            content={content}
            schemas={schemas}
            outputSchemas={outputSchemas}
            progress={shown.operators}
            results={shown.results}
            result={result}
            settings={settings}
            collaborators={collaborators}
            empty="Nothing is on this session yet: put a resource on it from the list."
            opening={opening}
            executeUpTo={executeUpTo}
            {...(changes && {
              onAddFrom: setAddingFrom,
              onRemove: (operatorId: string) => document.remove({ operators: [operatorId] }),
            })}
          />
        }
        chat={
          <AgentPanel
            workflowId={sessionId}
            kind="session"
            userId={signedIn.userId}
            chatId={chat}
            warehouseId={execution.warehouse?.id}
            // The agent executes on a unit of whoever it answers: the page follows it onto a unit of this user's own.
            onUnit={unitId => {
              if (execution.units.some(unit => unit.id === unitId)) execution.chooseUnit(unitId);
            }}
            attach={file => attachToChat(file, working?.id)}
            onShowOperator={operatorId => setOpening({ kind: "operation", id: operatorId })}
          />
        }
        panels={
          coded &&
          language &&
          code && (
            <FloatingPanel
              panel={codeWindow}
              title={codeName}
              label={`Code of ${codeName}`}
              icon={FileCodeIcon}
              status={`${codeLanguageNames[language]}${changes ? "" : ", view only"}`}
              onClose={() => setCodeOf(undefined)}
              closeLabel="Close the code">
              <Suspense fallback={<PagePending />}>
                <CodePanel
                  // Another operation's code is another editor.
                  key={coded.operatorID}
                  operator={coded}
                  name={codeName}
                  text={code}
                  language={language}
                  awareness={room.awareness}
                  readOnly={!changes}
                />
              </Suspense>
            </FloatingPanel>
          )
        }
        onDeleted={() => navigate({ to: "/sessions" })}
      />
      {from && from.kind !== "external-resource" && (
        <AddOperation
          from={from.kind === "result" ? { result: fromName || "an operation" } : { version: from }}
          menu={(unavailable, onAdd) => (
            <OperatorMenu
              metadata={metadata}
              unavailable={type => missingEnvironments(type) ?? unavailable(type)}
              onAdd={onAdd}
            />
          )}
          onAdd={addOperation}
          onClose={() => setAddingFrom(undefined)}
        />
      )}
    </FullPageShell>
  );
}
