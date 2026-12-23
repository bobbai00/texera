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

import { keepPreviousData, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { attachToChat } from "@/app/attach-to-chat";
import { requireUser } from "@/app/require-user";
import { useMainNavigation } from "@/app/use-main-navigation";
import { useReader, useSignedInUser } from "@/app/use-signed-in-user";
import { FullPageShell, Shell } from "@/components/layout/shell";
import { workflowResultsQuery } from "@/components/resource/kept-results";
import { useWorkingProject } from "@/components/resource/working-project";
import { publicSettingsQuery } from "@/components/settings/api";
import { AgentPanel } from "@/features/agent/components/agent-panel";
import { agentName, type OperatorReference } from "@/features/agent/protocol";
import type { ReplayPoint } from "@/features/agent/replay";
import { EnvironmentPicker } from "@/features/environment/components/environment-picker";
import { useMissingEnvironments } from "@/features/environment/use-missing-environments";
import { ExecutionApproval, ExecutionApprovalNotice } from "@/features/execution/components/execution-approval";
import { ExecutionControls } from "@/features/execution/components/execution-controls";
import { ExecutionHistory } from "@/features/execution/components/execution-history";
import { ExecutionPanel } from "@/features/execution/components/execution-panel";
import { OperatorExecutions } from "@/features/execution/components/operator-executions";
import { ResultVersions } from "@/features/execution/components/result-versions";
import { useResultsShown } from "@/features/execution/earlier-results";
import { useAgentExecutions } from "@/features/execution/use-agent-executions";
import { useExecution } from "@/features/execution/use-execution";
import { useExecutionUpTo } from "@/features/execution/use-execution-up-to";
import { ResourceGraphCanvas } from "@/features/resource-graph/components/resource-graph-canvas";
import { ResourceGraphList } from "@/features/resource-graph/components/resource-graph-list";
import { operatorMetadataQuery, type Workflow, workflowQuery } from "@/features/workflow/api";
import { PublicWorkflowPage } from "@/features/workflow/components/public-workflow-page";
import type { ResourcesShown } from "@/features/workflow/components/resources-shown";
import { WorkflowEditor } from "@/features/workflow/components/workflow-editor";
import { useWorkflowEditing } from "@/features/workflow/use-workflow-editing";
import type { SignedInUser } from "@/lib/sign-in";
import { progressOf } from "@/lib/resource-graph/states";
import { getSignedInUser, readerOf } from "@/lib/sign-in";
import { portIndex } from "@/lib/workflow/model";
import { operatorName } from "@/lib/workflow/operator-name";
import type { OperatorMetadata } from "@/lib/workflow/operator-schema";

// A workflow's one address, for everyone: its owner and the people it is shared with have its editor here, and
// whoever else may read it, signed in or not, has the public copy of a public one.
export const Route = createFileRoute("/_anyone/workflows/$workflowId")({
  params: {
    // A workflow id is a number; any other address is not found.
    parse: ({ workflowId }) => (/^\d+$/.test(workflowId) ? { workflowId: Number(workflowId) } : false),
    stringify: ({ workflowId }) => ({ workflowId: String(workflowId) }),
  },
  // A version of the workflow is shown in its place: ?version=681. The chat with the agent to open first, by its id,
  // as the one the user started on the start page: ?chat=57.
  validateSearch: (search: Record<string, unknown>): { version?: number; chat?: number } => {
    const version = Number(search.version);
    const chat = Number(search.chat);
    return {
      ...(Number.isInteger(version) && version > 0 && { version }),
      // Anything else an address says of a chat names none: said outright, since what is left unsaid stays as it came.
      chat: Number.isInteger(chat) && chat > 0 ? chat : undefined,
    };
  },
  loader: async ({ context: { queryClient }, params: { workflowId }, location }) => {
    const reader = readerOf(getSignedInUser());
    await Promise.all([
      queryClient.ensureQueryData(workflowQuery(workflowId, reader)).catch((error: unknown) => {
        // A workflow that is not public may be one a guest has once they sign in.
        if (reader === "guest") requireUser(location);
        throw error;
      }),
      queryClient.ensureQueryData(operatorMetadataQuery()),
      // What the navigation beside the page shows.
      queryClient.ensureQueryData(publicSettingsQuery()),
    ]);
  },
  // Another workflow is another editor: nothing of one may show in the next.
  remountDeps: ({ params }) => params,
  component: WorkflowRoute,
});

// An operation that runs Python runs in an environment, which the editor gets the way to pick from the user's
// environments. A file or a version an operation reads is read from the canvas, never picked in its settings.
const propertyControls = { environment: EnvironmentPicker };

/** The workflow's canvas, which the editing feature and the public copy are given to draw the workflow with. */
const graph = (shown: ResourcesShown) => <ResourceGraphCanvas {...shown} />;

/** The workflow's canvas, and the list of what is on it beside the canvas, which the editor is given. */
const resources = { graph, list: (shown: ResourcesShown) => <ResourceGraphList {...shown} /> };

function WorkflowRoute() {
  const { workflowId } = Route.useParams();
  const signedIn = useSignedInUser();
  const reader = useReader();
  const { data: workflow } = useSuspenseQuery(workflowQuery(workflowId, reader));
  const { data: metadata } = useSuspenseQuery(operatorMetadataQuery());
  // Whoever is given the workflow's public copy looks at it, and whoever is given its working copy edits it: the
  // server says which, and only a user it answers is given the working copy.
  if (workflow.publicCopy || !signedIn) {
    return (
      <PublicCopy
        workflow={workflow}
        metadata={metadata}
      />
    );
  }
  return (
    <Editor
      workflow={workflow}
      metadata={metadata}
      signedIn={signedIn}
    />
  );
}

/** The public copy of a public workflow, in the shell, beside the navigation, with the way to a copy of one's own. */
function PublicCopy({ workflow, metadata }: { workflow: Workflow; metadata: OperatorMetadata }) {
  const navigate = Route.useNavigate();
  const signedIn = useSignedInUser();
  const navigation = useMainNavigation();
  return (
    <Shell
      user={signedIn ?? undefined}
      {...navigation}>
      <PublicWorkflowPage
        workflow={workflow}
        metadata={metadata}
        reader={useReader()}
        onCloned={id => void navigate({ to: "/workflows/$workflowId", params: { workflowId: id }, search: {} })}
        graph={graph}
      />
    </Shell>
  );
}

/** The workflow's editor, for its owner and the people it is shared with: the whole window beside the navigation. */
function Editor({
  workflow,
  metadata,
  signedIn,
}: {
  workflow: Workflow;
  metadata: OperatorMetadata;
  signedIn: SignedInUser;
}) {
  const workflowId = workflow.id;
  const { version, chat } = Route.useSearch();
  const navigate = Route.useNavigate();
  const navigation = useMainNavigation();
  const working = useWorkingProject();
  // The page is three features side by side: editing the workflow, executing it, and the chat with the agent, which
  // does both. Each is given what it needs of the others here, so that none knows another.
  const editing = useWorkflowEditing(workflowId, metadata, signedIn.name);
  // A type of operator that needs an environment this Texera does not have cannot be added.
  const missingEnvironments = useMissingEnvironments();
  const execution = useExecution(workflowId);
  const { content, problems, schemas } = editing;
  const executeUpTo = useExecutionUpTo(execution, content, problems);
  // What is shown of the execution: its own results, and after them, for an output it has none of, the result an
  // earlier execution kept, while that one still holds for the workflow as it is; each with the version of a result
  // the workflow keeps that holds it. An operator that went wrong, or that a stop left at work, is shown failed
  // (progressOf).
  const results = useResultsShown(workflowId, content, problems, execution);
  const shown = useMemo(
    () => ({ ...execution.snapshot, operators: progressOf(execution.snapshot), results }),
    [results, execution.snapshot]
  );
  // The results the workflow keeps, with their versions: asked again once the execution shown is closed, as its close
  // makes the versions of what it kept.
  const { client, recorded, closed } = execution;
  const keptResults = workflowResultsQuery(workflowId);
  const { data: kept } = useQuery({
    ...keptResults,
    queryKey: [
      ...keptResults.queryKey,
      recorded?.id ?? execution.snapshot.executionId ?? 0,
      closed ? "closed" : "open",
    ],
    placeholderData: keepPreviousData,
  });
  const operatorNames = useMemo(
    () => Object.fromEntries(content.operations.map(each => [each.id, operatorName(each, schemas)])),
    [content.operations, schemas]
  );
  // What the card of a result holds, which its tile opens on the canvas: the result as the execution shows it, the
  // versions of a result the workflow keeps, and the history of what is shown.
  const resultNodes = content.results;
  const result = useCallback(
    (operatorId: string, port: number) => {
      const node = resultNodes.find(each => each.operation === operatorId && portIndex(each.port).index === port);
      return (
        <ResultVersions
          client={client}
          snapshot={shown}
          recorded={recorded}
          operatorId={operatorId}
          port={port}
          kept={kept?.find(each => each.node === node?.id)}
          workflowId={workflowId}
          operatorNames={operatorNames}
        />
      );
    },
    [client, shown, recorded, resultNodes, kept, workflowId, operatorNames]
  );
  // What an operation's card holds of the executions that ran it: read again once the execution shown is another.
  const executionShown = recorded?.id ?? execution.snapshot.executionId;
  const operatorExecutions = useCallback(
    (operatorId: string) => (
      <OperatorExecutions
        workflowId={workflowId}
        operatorId={operatorId}
        shown={executionShown}
        operatorNames={operatorNames}
      />
    ),
    [workflowId, executionShown, operatorNames]
  );
  // An execution that an agent asked for waits until a person approves it: over the canvas, for everyone who has the
  // workflow open, and in the chat it was asked for in.
  const agents = useAgentExecutions(workflowId, editing.execution, signedIn.userId, !workflow.readonly);
  const approvalNames = {
    operatorNames,
    unitNames: Object.fromEntries(execution.units.map(unit => [unit.id, unit.name])),
  };
  // Once it executes, on a unit of this user's if they are whom it was asked for, the page follows it there.
  const { chooseUnit } = execution;
  const { id: agentExecution, unitId: agentUnit = null } = agents.underWay ?? {};
  useEffect(() => {
    if (agentUnit !== null) chooseUnit(agentUnit);
  }, [agentExecution, agentUnit, chooseUnit]);
  // The operator the user asked the agent about from the canvas, which goes with their next message, and the operator a
  // message of the chat is about, which they clicked there to see on the canvas.
  const [about, setAbout] = useState<OperatorReference>();
  const [shownOperator, setShownOperator] = useState<{ operatorId: string }>();
  // Where a replay of the chat stands, while the chat is replayed: the canvas shows the workflow as it was there.
  const [replayed, setReplayed] = useState<ReplayPoint>();
  // The chat the page was opened with stays in its address, for a reload to open it again.
  const showVersion = (id: number | undefined) =>
    void navigate({ search: { ...(id !== undefined && { version: id }), ...(chat !== undefined && { chat }) } });

  return (
    <FullPageShell
      user={signedIn}
      {...navigation}>
      <WorkflowEditor
        workflow={workflow}
        metadata={metadata}
        editing={editing}
        user={{ id: signedIn.userId, name: signedIn.name }}
        progress={shown.operators}
        results={shown.results}
        result={result}
        operatorExecutions={operatorExecutions}
        // The workflow's canvas, of what it reads and makes, and the list of what is on it.
        resources={resources}
        propertyControls={propertyControls}
        operatorUnavailable={missingEnvironments}
        executeUpTo={executeUpTo}
        version={version}
        past={replayed?.workflow}
        onVersion={showVersion}
        executions={
          <ExecutionHistory
            workflowId={workflowId}
            canChange={!workflow.readonly}
            operatorNames={operatorNames}
            state={execution.snapshot.state}
            onOpenVersion={showVersion}
          />
        }
        onCopied={id => void navigate({ to: "/workflows/$workflowId", params: { workflowId: id }, search: {} })}
        project={working?.id}
        onAskAgent={operator => setAbout({ kind: "operator", workflowId, ...operator })}
        show={shownOperator}
        toolbar={
          <ExecutionControls
            execution={execution}
            content={content}
            executable={Object.keys(problems).length === 0}
          />
        }
        notice={
          <ExecutionApprovalNotice
            agents={agents}
            {...approvalNames}
          />
        }
        // While the agent works it is in the workflow's room, and the canvas follows it to each operator it adds.
        guide={agentName}
        agent={
          <AgentPanel
            workflowId={workflowId}
            userId={signedIn.userId}
            chatId={chat}
            warehouseId={execution.warehouse?.id}
            attach={file => attachToChat(file, working?.id)}
            about={about}
            onAbout={setAbout}
            waiting={(chatId, roomy) => {
              const asked = agents.waiting.find(waiting => waiting.chatId === chatId);
              return (
                asked && (
                  <ExecutionApproval
                    execution={asked}
                    agents={agents}
                    roomy={roomy}
                    className="bg-muted/40"
                    {...approvalNames}
                  />
                )
              );
            }}
            onShowOperator={operatorId => setShownOperator({ operatorId })}
            onReplay={setReplayed}
          />
        }
        panel={
          <ExecutionPanel
            snapshot={shown}
            recorded={recorded}
            operatorNames={operatorNames}
          />
        }
      />
    </FullPageShell>
  );
}
