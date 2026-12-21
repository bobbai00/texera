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

import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import { expect, fn, userEvent, within } from "storybook/test";
import { ResourceGraphCanvas } from "@/features/resource-graph/components/resource-graph-canvas";
import { ResourceGraphList } from "@/features/resource-graph/components/resource-graph-list";
import type { OperatorProgress, OperatorResult } from "@/lib/execution/client";
import type { Resource } from "@/lib/resource";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { Operator, WorkflowContent } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/room";
import { backendRequests, drawnCanvas, recordRequests, smallText, withoutProjects } from "@/testing/stories";
import { link, operator, operatorMetadata, workflowContent } from "@/testing/workflow";
import { PutResource } from "@/features/workflow/components/put-resource";
import { SessionPage } from "./session-page";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

/** An operator under a name of its own, as people name theirs. */
const named = (each: Operator, customDisplayName: string): Operator => ({ ...each, customDisplayName });

/** Who has the onset of diabetes, by age: the patients of one version of a dataset, the adults, and their rate by age. */
const onset: WorkflowContent = workflowContent(
  [
    named(
      operator("CSVFileScan", "scan", { fileName: "/dataset/alice@example.com/pima-diabetes/v3/pima.csv" }),
      "Load patients"
    ),
    named(
      operator("Filter", "adults", { predicates: [{ attribute: "Age", condition: ">=", value: "21" }] }),
      "Adults only"
    ),
    named(operator("Aggregate", "rate"), "Onset rate by age"),
  ],
  [link("scan", "adults"), link("adults", "rate")]
);

const done = (inputRows: number, outputRows: number): OperatorProgress => ({
  state: "Completed",
  inputRows,
  outputRows,
});
const columns = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ attributeName: `column${index}`, attributeType: "string" as const }));
const outputs: PortSchemas = { scan: [columns(9)], adults: [columns(9)], rate: [columns(2)] };
const progress: Record<string, OperatorProgress> = { scan: done(0, 768), adults: done(768, 768), rate: done(768, 52) };
const results: Record<string, OperatorResult> = { rate: { kind: "table", totalRows: 52, revision: 1 } };

const session: Resource = {
  kind: "session",
  id: 41,
  name: "Who is at risk",
  description: "",
  owner: "Alice",
  isPublic: false,
  createdAt: Date.UTC(2026, 11, 20, 9),
  access: "owner",
};
const alice: Collaborator = { clientId: 1, name: "Alice", color: 1, selection: [] };
const bob: Collaborator = { clientId: 2, name: "Bob", color: 3, selection: ["adults"] };

/** The story's user works in no project, and has none to move the session into: the page asks the backend nothing. */
function inNoProject(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    withoutProjects(queryClient);
    return <Story />;
  };
}

const meta = {
  component: SessionPage,
  args: {
    session,
    me: alice,
    others: [bob],
    saving: { save: "saved", offline: false },
    contents: (
      <ResourceGraphList
        content={onset}
        schemas={schemas}
        outputSchemas={outputs}
        progress={progress}
        results={results}
      />
    ),
    graph: (
      <ResourceGraphCanvas
        content={onset}
        schemas={schemas}
        outputSchemas={outputs}
        progress={progress}
        results={results}
        collaborators={[bob]}
      />
    ),
    onDeleted: fn(),
  },
  decorators: [
    inNoProject(),
    Story => (
      <div className="flex h-180 w-full overflow-hidden rounded-lg border">
        <Story />
      </div>
    ),
  ],
  beforeEach: () => recordRequests(),
  // The page is drawn from what it is given: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof SessionPage>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * Alice and Bob in a session: the people in it on top, what it reads and makes on the left, its graph in the middle,
 * and the place of the chat on the right.
 */
export const TwoPeople: Story = {
  play: async ({ canvasElement, canvas }) => {
    const people = within(canvas.getByRole("list", { name: "In this session" })).getAllByRole("listitem");
    await expect(people).toHaveLength(2);
    await expect(people[0]).toHaveTextContent("Alice (you)");
    await expect(people[1]).toHaveTextContent("Bob");
    const listed = canvas.getByRole("region", { name: "On this session" });
    await expect(within(listed).getByRole("region", { name: "Resources" })).toHaveTextContent("pima-diabetes");
    await expect(within(listed).getByRole("region", { name: "Results" })).toHaveTextContent("52 rows");
    await drawnCanvas(canvasElement, "Resource graph");
    await expect(canvas.getByRole("region", { name: "Chat" })).toBeVisible();
  },
};

/** A survey put on the session, which no operation reads yet. */
const survey = "/dataset/alice@example.com/nhanes-2017/v1";
const withSurvey: WorkflowContent = { ...onset, resources: [{ path: survey }] };
const removed = fn<(key: string) => void>();

/**
 * For whoever may change the session: a resource is put on it from the list's head, and one no operation reads is
 * taken off it there. Undo and redo are in the bar, and on the keys that undo and redo anywhere but in a field.
 */
export const Changing: Story = {
  args: {
    actions: <PutResource onPut={fn()} />,
    undo: { history: { canUndo: true, canRedo: false }, onUndo: fn(), onRedo: fn() },
    contents: (
      <ResourceGraphList
        content={withSurvey}
        schemas={schemas}
        outputSchemas={outputs}
        progress={progress}
        results={results}
        onRemoveResource={removed}
      />
    ),
    graph: (
      <ResourceGraphCanvas
        content={withSurvey}
        schemas={schemas}
        outputSchemas={outputs}
        progress={progress}
        results={results}
        collaborators={[bob]}
      />
    ),
  },
  play: async ({ canvasElement, canvas, args }) => {
    await drawnCanvas(canvasElement, "Resource graph");
    const undo = canvas.getByRole("button", { name: "Undo" });
    await userEvent.click(undo);
    await expect(args.undo?.onUndo).toHaveBeenCalledTimes(1);
    await userEvent.keyboard("{Control>}z{/Control}");
    await expect(args.undo?.onUndo).toHaveBeenCalledTimes(2);
    await expect(canvas.getByRole("button", { name: "Redo" })).toBeDisabled();

    const listed = canvas.getByRole("region", { name: "On this session" });
    await expect(within(listed).getByRole("button", { name: "Put a resource on this workflow" })).toBeVisible();
    await userEvent.click(within(listed).getByRole("button", { name: "Remove nhanes-2017 v1" }));
    await expect(removed).toHaveBeenCalledWith(survey);
    // What an operation reads stays on the session while it does.
    await expect(within(listed).queryByRole("button", { name: "Remove pima-diabetes v3" })).not.toBeInTheDocument();
  },
};

/** A session nobody has put anything on yet. */
export const Empty: Story = {
  args: {
    others: [],
    contents: (
      <ResourceGraphList
        content={workflowContent([])}
        schemas={schemas}
      />
    ),
    graph: (
      <ResourceGraphCanvas
        content={workflowContent([])}
        schemas={schemas}
        empty="Nothing is on this session yet."
      />
    ),
  },
  play: async ({ canvas }) => {
    await expect(await canvas.findByText("Nothing is on this session yet.")).toBeVisible();
    await expect(canvas.getByText("Nothing here yet")).toBeVisible();
  },
};
