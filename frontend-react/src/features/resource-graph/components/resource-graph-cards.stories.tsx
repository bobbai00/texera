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

// Each card of a graph of resources, alone, in each of its states: what the whole graphs are drawn with
// (resource-graph-canvas.stories.tsx).

import type { Meta, StoryObj } from "@storybook/react-vite";
import { useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { versionNodeQuery } from "@/components/resource/version-node";
import type { ExternalResource, Operation, VersionResource } from "@/lib/resource-graph/graph";
import type { ResultStatus } from "@/lib/resource-graph/states";
import type { NamedVersion } from "@/components/resource/api";
import type { Collaborator } from "@/lib/workflow/presence";
import { backendRequests, recordRequests, smallText } from "@/testing/stories";
import { externalResource, operation, version } from "@/testing/workflow";
import { OperationCard } from "./operation-card";
import { OperationMark } from "./operation-mark";
import { ResourceCapsule } from "./resource-capsule";
import { ResultTile } from "./result-tile";

/** A version on a workflow, by its ids, with what the catalog says it is. */
const versionOf = (rid: number, vno: number, path: NamedVersion): { node: VersionResource; path: NamedVersion } => ({
  node: { kind: "version", id: path.name, node: version(path.name, rid, vno) },
  path,
});

const penguins = versionOf(3, 1, { kind: "dataset", owner: "texera", name: "penguins", version: "v1" });
const resnet = versionOf(4, 3, {
  kind: "model",
  owner: "texera",
  name: "resnet",
  version: "v3 - fine-tuned on the island photos",
});
const brainglobe: ExternalResource = {
  kind: "external-resource",
  id: "brainglobe",
  node: externalResource("brainglobe", 9, "3f9c2e1d8a", "brainglobe"),
};

const status = (rest: Partial<ResultStatus>): ResultStatus => ({
  state: "planned",
  visualization: false,
  earlier: false,
  ...rest,
});

/** An operation, as a graph of resources reads it from a workflow, under a name of its own. */
const graphOperation = (operatorType: string, name: string, rest: Partial<Operation> = {}): Operation => ({
  id: name,
  node: operation(operatorType, name),
  name,
  reads: [],
  makes: ["result"],
  disabled: false,
  ...rest,
});

const grace: Collaborator = { clientId: 7, name: "Grace", color: 2, selection: ["Heavier ones"] };
const alan: Collaborator = { clientId: 8, name: "Alan", color: 3, selection: ["Heavier ones"] };

/** One card, under the words that say which state it is in. */
function Shown({ state, children }: { state: string; children: ReactNode }) {
  return (
    <figure
      aria-label={state}
      className="flex flex-col items-start gap-2">
      <figcaption className="text-xs text-muted-foreground">{state}</figcaption>
      {children}
    </figure>
  );
}

/** A mark, with the room of its name over it. */
function MarkRoom({ children }: { children: ReactNode }) {
  return <div className="flex h-20 w-60 items-end justify-center pb-2">{children}</div>;
}

const meta = {
  decorators: [
    Story => (
      <div className="w-280 p-6">
        <Story />
      </div>
    ),
  ],
  beforeEach: () => recordRequests(),
  // A card is drawn from what it is given: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * A resource that has a name of its own, as a capsule in its kind's color: a version of a dataset, of a model, and an
 * external resource at a commit. Under its name, its kind and which version it is, which a long version's name cuts
 * short. What the catalog says each version is, is in the story's cache.
 */
export const Capsules: Story = {
  decorators: [
    Story => {
      const queryClient = useQueryClient();
      for (const { node, path } of [penguins, resnet]) {
        queryClient.setQueryData(versionNodeQuery(node.node, "user").queryKey, path);
      }
      return <Story />;
    },
  ],
  render: () => (
    <div className="flex flex-wrap gap-8">
      <Shown state="Dataset">
        <ResourceCapsule node={penguins.node} />
      </Shown>
      <Shown state="Model">
        <ResourceCapsule node={resnet.node} />
      </Shown>
      <Shown state="External resource">
        <ResourceCapsule node={brainglobe} />
      </Shown>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("button", { name: /penguins/ })).toHaveTextContent("penguinsDataset · v1");
    await expect(page.getByRole("button", { name: /resnet/ })).toHaveTextContent(
      "resnetModel · v3 - fine-tuned on the island photos"
    );
    // An external resource opens its page; its commit is said by its first seven characters.
    const external = page.getByRole("link", { name: /brainglobe/ });
    await expect(external).toHaveTextContent("brainglobeExternal resource · 3f9c2e1");
    await expect(external.getAttribute("href")).toMatch(/\/external-resources\/9$/);
    // Each is as large as the layout counts one.
    for (const capsule of [...page.getAllByRole("button"), external]) {
      await expect(capsule.getBoundingClientRect().width).toBe(240);
      await expect(capsule.getBoundingClientRect().height).toBe(44);
    }
  },
};

/**
 * A result, as a tile, in each state its outline tells: planned, dashed; being made, in the color of work under way,
 * with its picture turning; kept, solid in the app's color; made and not kept, crossed by thin lines; failed, in the
 * color of what went wrong. A kept result opens its rows; one an earlier execution kept has a clock. A visualization
 * says so in place of its rows, and one of several outputs says which.
 */
export const Tiles: Story = {
  render: () => (
    <div className="grid grid-cols-4 gap-8">
      <Shown state="Planned">
        <ResultTile
          status={status({})}
          name="Heavier ones"
        />
      </Shown>
      <Shown state="Planned, its columns known">
        <ResultTile
          status={status({ columns: 8 })}
          name="Heavier ones"
        />
      </Shown>
      <Shown state="Being made">
        <ResultTile
          status={status({ state: "running", rows: 5265, columns: 8 })}
          name="Heavier ones"
        />
      </Shown>
      <Shown state="Kept">
        <ResultTile
          status={status({ state: "kept", rows: 614, columns: 8 })}
          name="Heavier ones"
          onToggle={() => {}}
        />
      </Shown>
      <Shown state="Kept, open">
        <ResultTile
          status={status({ state: "kept", rows: 614, columns: 8 })}
          name="First five"
          open
          onToggle={() => {}}
        />
      </Shown>
      <Shown state="Kept by an earlier execution">
        <ResultTile
          status={status({ state: "kept", rows: 614, columns: 8, earlier: true })}
          name="Penguins by island"
          earlier="From an earlier execution"
          onToggle={() => {}}
        />
      </Shown>
      <Shown state="Not kept">
        <ResultTile
          status={status({ state: "not-kept", rows: 443, columns: 36 })}
          name="Sorted"
        />
      </Shown>
      <Shown state="Failed">
        <ResultTile
          status={status({ state: "failed", columns: 3 })}
          name="Join"
        />
      </Shown>
      <Shown state="A visualization, kept">
        <ResultTile
          status={status({ state: "kept", visualization: true, columns: 1 })}
          name="Mass by island"
          onToggle={() => {}}
        />
      </Shown>
      <Shown state="One of two outputs">
        {/* The room over it, which the layout leaves there for its name. */}
        <div className="pt-6">
          <ResultTile
            status={status({ state: "not-kept", columns: 8 })}
            name="Train and test"
            port="Output 2"
          />
        </div>
      </Shown>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const tileOf = (state: string) =>
      within(page.getByRole("figure", { name: state })).getByText(/^Result of/).parentElement!;
    const look = (state: string) => getComputedStyle(tileOf(state));

    // Only a planned result is dashed.
    await expect(look("Planned").borderStyle).toBe("dashed");
    for (const state of ["Being made", "Kept", "Not kept", "Failed"])
      await expect(look(state).borderStyle).toBe("solid");
    // Each state is in an outline of its own.
    const outlines = ["Being made", "Kept", "Not kept", "Failed"].map(state => look(state).borderColor);
    await expect(new Set(outlines).size).toBe(4);
    // A result made and not kept is crossed by lines; one kept is not.
    await expect(look("Not kept").backgroundImage).toContain("repeating-linear-gradient");
    await expect(look("Kept").backgroundImage).toBe("none");

    // A kept result opens; one that is not kept is only looked at.
    await expect(page.getByRole("button", { name: /^Result of Heavier ones, kept:/ })).toBeVisible();
    await expect(page.queryByRole("button", { name: /Result of Sorted/ })).not.toBeInTheDocument();
    await expect(tileOf("Not kept")).toHaveAttribute("title", "Result of Sorted: made, not kept");
    await expect(tileOf("Kept by an earlier execution")).toHaveAttribute(
      "title",
      "Show the result of Penguins by island: 614 rows. From an earlier execution"
    );
    // One of several outputs says which over its tile.
    const output = tileOf("One of two outputs");
    await expect(output).toHaveTextContent("Not kept8 columns");
    const which = within(output).getByText("Output 2").getBoundingClientRect();
    await expect(which.bottom).toBeLessThanOrEqual(output.getBoundingClientRect().top + 0.5);
    // Each is as large as the layout counts one.
    await expect(tileOf("Kept").getBoundingClientRect().width).toBe(176);
    await expect(tileOf("Kept").getBoundingClientRect().height).toBe(44);
  },
};

/**
 * An operation, where its lines meet: its operator's picture on a disc, under its name, which stands over the unit it
 * makes with its one result, or is centered over a mark alone. Whoever else is at it stands before its name, and the
 * disc has the first one's color. One left out of executions is faded; one open is lit.
 */
export const Marks: Story = {
  render: () => (
    <div className="grid grid-cols-3 gap-8">
      <Shown state="Alone, with two results">
        <MarkRoom>
          <OperationMark
            operation={graphOperation("Split", "Train and test", { makes: ["train", "test"] })}
            typeName="Split"
            joined={false}
            onToggle={() => {}}
          />
        </MarkRoom>
      </Shown>
      <Shown state="One unit with its one result">
        <MarkRoom>
          <div className="w-58">
            <OperationMark
              operation={graphOperation("Filter", "Heavier ones")}
              typeName="Filter"
              joined
              onToggle={() => {}}
            />
          </div>
        </MarkRoom>
      </Shown>
      <Shown state="Someone else at it">
        <MarkRoom>
          <OperationMark
            operation={graphOperation("Filter", "Heavier ones")}
            typeName="Filter"
            joined={false}
            present={[grace]}
            onToggle={() => {}}
          />
        </MarkRoom>
      </Shown>
      <Shown state="Two others at it">
        <MarkRoom>
          <OperationMark
            operation={graphOperation("Filter", "Heavier ones")}
            typeName="Filter"
            joined={false}
            present={[grace, alan]}
            onToggle={() => {}}
          />
        </MarkRoom>
      </Shown>
      <Shown state="Left out of executions">
        <MarkRoom>
          <OperationMark
            operation={graphOperation("Sort", "Sorted", { disabled: true })}
            typeName="Sort"
            joined={false}
            onToggle={() => {}}
          />
        </MarkRoom>
      </Shown>
      <Shown state="Open">
        <MarkRoom>
          <OperationMark
            operation={graphOperation("Limit", "First five")}
            typeName="Limit"
            joined={false}
            open
            onToggle={() => {}}
          />
        </MarkRoom>
      </Shown>
    </div>
  ),
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const markOf = (state: string, name: string) =>
      within(page.getByRole("figure", { name: state })).getByRole("button", { name });

    await expect(markOf("Open", "First five")).toHaveAttribute("aria-expanded", "true");
    await expect(markOf("Alone, with two results", "Train and test")).toHaveAttribute(
      "title",
      "Train and test · Split"
    );
    // Whoever else is at it is named, and its disc has their color.
    const there = page.getByRole("figure", { name: "Two others at it" });
    await expect(within(there).getByText("Grace")).toBeInTheDocument();
    await expect(within(there).getByText("Alan")).toBeInTheDocument();
    await expect(markOf("Two others at it", "Heavier ones")).toHaveAttribute(
      "title",
      "Heavier ones · Filter · with Grace and Alan"
    );
    await expect(getComputedStyle(markOf("Someone else at it", "Heavier ones")).borderTopWidth).toBe("2px");
    // One left out of executions is faded, and says so.
    const left = markOf("Left out of executions", "Sorted");
    await expect(Number(getComputedStyle(left.parentElement!).opacity)).toBe(0.5);
    await expect(left).toHaveAttribute("title", "Sorted · Sort · left out of executions");
    // Its picture is drawn.
    const picture = markOf("Open", "First five").querySelector("img")!;
    await waitFor(() => expect(picture.naturalWidth).toBeGreaterThan(0));
  },
};

/**
 * What an operation's mark opens: its operator, by its picture, its name and its type's, and its settings, to read,
 * which another feature draws.
 */
export const OperationCardOpen: Story = {
  render: () => (
    <OperationCard
      name="Heavier ones"
      operatorType="Filter"
      typeName="Filter"
      onClose={() => {}}>
      <p className="text-sm">The operator's settings, to read.</p>
    </OperationCard>
  ),
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole("region", { name: "Heavier ones" });
    await expect(card).toHaveFocus();
    await expect(within(card).getByRole("heading", { name: "Heavier ones" })).toBeVisible();
    await expect(within(card).getByText("Filter")).toBeVisible();
    await expect(within(card).getByRole("button", { name: "Close Heavier ones" })).toBeVisible();
  },
};

/**
 * An operation's card on a page that shows what executions recorded of it: its settings first, and on the tab beside
 * them, what the feature that executes the workflow gives of the executions that ran it.
 */
export const OperationCardWithExecutions: Story = {
  render: () => (
    <OperationCard
      name="Heavier ones"
      operatorType="Filter"
      typeName="Filter"
      onClose={() => {}}
      executions={<p className="text-sm">The executions that ran it.</p>}>
      <p className="text-sm">The operator's settings, to read.</p>
    </OperationCard>
  ),
  play: async ({ canvasElement }) => {
    const card = within(canvasElement).getByRole("region", { name: "Heavier ones" });
    await expect(within(card).getByText("The operator's settings, to read.")).toBeVisible();
    await userEvent.click(within(card).getByRole("tab", { name: "Executions" }));
    await expect(within(card).getByText("The executions that ran it.")).toBeVisible();
    await expect(within(card).queryByText("The operator's settings, to read.")).toBeNull();
  },
};
