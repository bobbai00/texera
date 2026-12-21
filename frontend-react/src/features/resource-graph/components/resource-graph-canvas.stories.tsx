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

import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import type { OperatorProgress, OperatorResult } from "@/lib/execution/client";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { Operator } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/room";
import { backendRequests, drawnCanvas, recordRequests, smallText } from "@/testing/stories";
import { link, operator, operatorMetadata, workflowContent } from "@/testing/workflow";
import { ResourceGraphCanvas } from "./resource-graph-canvas";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

/** A version of a dataset of penguins, and one of islands, as the admin keeps them, and a model of theirs. */
const penguins = "/dataset/texera/penguins/v1";
const islands = "/dataset/texera/islands/v2";
const sizer = "/model/texera/penguin-sizer/v3";

/** An operator under a name of its own, as people name theirs. */
const named = (each: Operator, customDisplayName: string): Operator => ({ ...each, customDisplayName });
const scan = (id: string, name: string, file: string) => named(operator("CSVFileScan", id, { fileName: file }), name);
/** A Python UDF that takes a model as a parameter. */
const applying = (id: string, name: string, model: string) =>
  named(
    operator("PythonUDFV2", id, {
      uiParameters: [
        { attribute: { attributeName: "model", attributeType: "string" }, value: model, inputType: "model" },
      ],
    }),
    name
  );

/** The penguins of a file, the heavier ones, and the first five of those: scan -> filter -> limit. */
const chain = workflowContent(
  [
    scan("scan", "Load penguins", `${penguins}/penguins.csv`),
    named(
      operator("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
      "Heavier ones"
    ),
    named(operator("Limit", "limit", { limit: 5 }), "First five"),
  ],
  [link("scan", "filter"), link("filter", "limit")]
);

/** Penguins joined to the islands they live on, sorted: two scans of two datasets -> join -> sort. */
const join = workflowContent(
  [
    scan("penguins", "Load penguins", `${penguins}/penguins.csv`),
    scan("islands", "Load islands", `${islands}/islands.csv`),
    named(operator("HashJoin", "join"), "Penguins with their island"),
    named(operator("Sort", "sort"), "By island"),
  ],
  [link("penguins", "join", 0), link("islands", "join", 1), link("join", "sort")]
);

/** Penguins split in two, and the first five of each part: an operator with two outputs, each read on. */
const split = workflowContent(
  [
    scan("scan", "Load penguins", `${penguins}/penguins.csv`),
    named(operator("Split", "split"), "Train and test"),
    named(operator("Limit", "train"), "First five to train on"),
    named(operator("Limit", "test"), "First five to test on"),
  ],
  [link("scan", "split"), link("split", "train", 0, 0), link("split", "test", 0, 1)]
);

/** Two files of one version of the penguins, read by two scans, put together, and sized by a model. */
const readTwice = workflowContent(
  [
    scan("biscoe", "Biscoe penguins", `${penguins}/biscoe.csv`),
    scan("dream", "Dream penguins", `${penguins}/dream.csv`),
    named(operator("Union", "union"), "All penguins"),
    applying("size", "Size them", sizer),
  ],
  [link("biscoe", "union"), link("dream", "union"), link("union", "size")]
);

const done = (inputRows: number, outputRows: number): OperatorProgress => ({
  state: "Completed",
  inputRows,
  outputRows,
});
const rows = (totalRows: number): OperatorResult => ({ kind: "table", totalRows, revision: 1 });
const columns = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ attributeName: `column${index}`, attributeType: "string" as const }));
/** The columns each operator puts out, as the compiling service says, all on its first output but where given. */
const outputsOf = (counts: Record<string, number | number[]>): PortSchemas =>
  Object.fromEntries(
    Object.entries(counts).map(([id, count]) => [id, (Array.isArray(count) ? count : [count]).map(columns)])
  );

/** What the card of a result holds, in place of what the feature that executes the workflow shows of it. */
const result = (operatorId: string) => <p className="p-3 text-sm">What {operatorId} kept</p>;
/** What the card of an operation holds, in place of the editor's settings to read. */
const settings = (each: Operator) => <p className="text-sm">The settings of {each.customDisplayName}</p>;

const grace: Collaborator = { clientId: 7, name: "Grace", color: 2, selection: ["filter"] };

/** Whether two boxes on the screen share some of their area. */
function overlap(a: DOMRect, b: DOMRect): boolean {
  return (
    Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
    Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5
  );
}

/** What is drawn on a canvas that lies on something else drawn there: each node, and the name over a node. */
function overlapping(flow: HTMLElement): string[] {
  const drawn = [
    ...[...flow.querySelectorAll<HTMLElement>(".react-flow__node")].map(node => ({
      id: node.dataset.id!,
      box: node.getBoundingClientRect(),
    })),
    ...[...flow.querySelectorAll<HTMLElement>(".react-flow__node:has([data-name])")].map(node => ({
      id: `${node.dataset.id} name`,
      box: node.querySelector("[data-name]")!.getBoundingClientRect(),
    })),
  ];
  return drawn.flatMap((a, index) =>
    drawn
      .slice(index + 1)
      .filter(b => overlap(a.box, b.box))
      .map(b => `${a.id} on ${b.id}`)
  );
}

/** The capsule of a version, by its path, of which there is one. */
const capsuleOf = (flow: HTMLElement, path: string) => within(flow).getByTitle(path);
/** The mark of an operation, by its name, of which there is one. */
const markOf = (flow: HTMLElement, name: string) => within(flow).getByRole("button", { name });
/** The tile of a result, by the name of the operation that makes it. */
const tileOf = (flow: HTMLElement, name: string) =>
  within(flow).getByText(new RegExp(`^Result of ${name}`)).parentElement!;
/** The lines on the canvas whose ids start so. */
const linesFrom = (flow: HTMLElement, start: string) =>
  [...flow.querySelectorAll<SVGGElement>(".react-flow__edge")].filter(line => line.dataset.id?.startsWith(start));

const meta = {
  component: ResourceGraphCanvas,
  args: { content: chain, schemas, result, settings },
  decorators: [
    Story => (
      <div className="h-150 w-300 rounded-lg border">
        <Story />
      </div>
    ),
  ],
  beforeEach: () => {
    localStorage.clear();
    return recordRequests();
  },
  // A graph is drawn from what it is given: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof ResourceGraphCanvas>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * A chain, executed: the version the scan reads, and each operator once, as the operation that makes its result from
 * the one before. The last result was kept, and opens; the others were made and not kept.
 */
export const Chain: Story = {
  args: {
    progress: { scan: done(0, 344), filter: done(344, 120), limit: done(120, 5) },
    results: { limit: rows(5) },
    outputSchemas: outputsOf({ scan: 8, filter: 8, limit: 8 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);

    await expect(capsuleOf(flow, penguins)).toHaveTextContent("Dataset · v1");
    for (const name of ["Load penguins", "Heavier ones", "First five"]) await expect(markOf(flow, name)).toBeVisible();
    await expect(tileOf(flow, "Load penguins")).toHaveTextContent("344 rows8 columns");
    await expect(tileOf(flow, "Heavier ones")).toHaveTextContent("120 rows8 columns");
    // The kept result opens, the others were made and not kept.
    await expect(tileOf(flow, "First five").tagName).toBe("BUTTON");
    await expect(tileOf(flow, "Heavier ones").tagName).toBe("DIV");
    // Lines: from the version to the scan, from each result to the operation that reads it, and from each operation
    // to what it makes, with an arrow.
    await expect(linesFrom(flow, "read:")).toHaveLength(3);
    for (const made of linesFrom(flow, "made:")) {
      await expect(made.querySelector(".react-flow__edge-path")).toHaveAttribute("marker-end");
    }
  },
};

/** A workflow that has not been executed: every result planned, dashed, and so is every line. */
export const NotExecutedYet: Story = {
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);

    for (const name of ["Load penguins", "Heavier ones", "First five"]) {
      const tile = tileOf(flow, name);
      await expect(tile).toHaveTextContent("Not executed yet");
      await expect(getComputedStyle(tile).borderStyle).toBe("dashed");
    }
    const lines = flow.querySelectorAll(".react-flow__edge-path");
    // Three read, and three made.
    await expect(lines).toHaveLength(6);
    for (const line of lines) {
      await expect(getComputedStyle(line).strokeDasharray).toBe("4px, 4px");
    }
  },
};

/**
 * A join of two scans, being executed: the join is making its result, after which nothing has started. The lines from
 * the two results join at the join's mark.
 */
export const Join: Story = {
  args: {
    content: join,
    progress: {
      penguins: done(0, 344),
      islands: done(0, 3),
      join: { state: "Running", inputRows: 120, outputRows: 118 },
      sort: { state: "Uninitialized", inputRows: 0, outputRows: 0 },
    },
    outputSchemas: outputsOf({ penguins: 8, islands: 3, join: 10, sort: 10 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);

    await expect(capsuleOf(flow, penguins)).toBeVisible();
    await expect(capsuleOf(flow, islands)).toBeVisible();
    // Both results end at the join, and stand in the order of its inputs, from the top.
    await expect(linesFrom(flow, "read:").filter(line => line.dataset.id?.endsWith("->join"))).toHaveLength(2);
    const top = (name: string) => tileOf(flow, name).getBoundingClientRect().top;
    await expect(top("Load penguins")).toBeLessThan(top("Load islands"));
    const making = tileOf(flow, "Penguins with their island");
    await expect(making).toHaveTextContent("118 rows10 columns");
    await expect(getComputedStyle(making).borderColor).not.toBe(
      getComputedStyle(tileOf(flow, "Load islands")).borderColor
    );
    await expect(getComputedStyle(tileOf(flow, "By island")).borderStyle).toBe("dashed");
  },
};

/**
 * An operator with two outputs: it stands alone, and two lines leave its mark, one to each of its results, which say
 * which output each is. Each is read on.
 */
export const TwoOutputs: Story = {
  args: {
    content: split,
    progress: { scan: done(0, 344), split: done(344, 344), train: done(275, 5), test: done(69, 5) },
    results: { split: rows(275), train: rows(5), test: rows(5) },
    outputSchemas: outputsOf({ scan: 8, split: [8, 8], train: 8, test: 8 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);

    await expect(linesFrom(flow, "made:split->")).toHaveLength(2);
    const [first, second] = [tileOf(flow, "Train and test, Output 1"), tileOf(flow, "Train and test, Output 2")];
    await expect(first).toHaveTextContent("275 rows8 columns");
    // What an operator kept of an output after its first is not read: it was made, and is not kept.
    await expect(second).toHaveTextContent("Not kept8 columns");
    // Each says which output it is, over it.
    for (const [tile, port] of [
      [first, "Output 1"],
      [second, "Output 2"],
    ] as const) {
      const which = within(tile).getByText(port).getBoundingClientRect();
      await expect(which.bottom).toBeLessThanOrEqual(tile.getBoundingClientRect().top + 0.5);
    }
    // The two results stand one under the other, in the order of the outputs, in the column after the mark.
    const mark = markOf(flow, "Train and test").getBoundingClientRect();
    await expect(first.getBoundingClientRect().left).toBeGreaterThan(mark.right);
    await expect(first.getBoundingClientRect().left).toBe(second.getBoundingClientRect().left);
    await expect(first.getBoundingClientRect().top).toBeLessThan(second.getBoundingClientRect().top);
  },
};

/**
 * One version of the penguins that two scans read, each its own file: one capsule, with a line to each. A model that a
 * Python UDF takes as a parameter is a capsule too, beside the result it reads.
 */
export const OneDatasetReadTwice: Story = {
  args: {
    content: readTwice,
    progress: { biscoe: done(0, 168), dream: done(0, 124), union: done(292, 292), size: done(292, 292) },
    results: { size: rows(292) },
    outputSchemas: outputsOf({ biscoe: 8, dream: 8, union: 8, size: 9 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);

    await expect(within(flow).getAllByTitle(penguins)).toHaveLength(1);
    await expect(linesFrom(flow, `read:${penguins}->`)).toHaveLength(2);
    await expect(capsuleOf(flow, sizer)).toHaveTextContent("Model · v3");
    await expect(linesFrom(flow, `read:${sizer}->`)).toHaveLength(1);
  },
};

/**
 * Someone else in the room is drawn at the operation whose operator they selected: before its name, and in the
 * outline of its mark.
 */
export const SomeoneElseThere: Story = {
  args: {
    progress: { scan: done(0, 344), filter: done(344, 120), limit: done(120, 5) },
    results: { limit: rows(5) },
    collaborators: [grace],
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);

    const mark = markOf(flow, "Heavier ones");
    await expect(mark).toHaveAttribute("title", "Heavier ones · Filter · with Grace");
    await expect(within(mark.parentElement!).getByText("Grace")).toBeInTheDocument();
  },
};

/**
 * A kept result opens in a card under its tile: one card at a time, which Escape closes, and the keyboard goes back
 * to the tile.
 */
export const ResultOpens: Story = {
  args: Chain.args,
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    const tile = tileOf(flow, "First five");
    await userEvent.click(tile);

    const card = await within(canvasElement).findByRole("region", { name: "Result of First five" });
    await expect(within(card).getByText("What limit kept")).toBeVisible();
    await expect(tile).toHaveAttribute("aria-expanded", "true");
    // The card hangs under its tile.
    await expect(card.getBoundingClientRect().top).toBeGreaterThan(tile.getBoundingClientRect().bottom);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(within(canvasElement).queryByRole("region")).not.toBeInTheDocument());
    await expect(tile).toHaveFocus();
  },
};

/**
 * An operation opens how it makes what it makes: its operator, and its settings to read, in a card under its mark.
 * Opening another closes it.
 */
export const OperationOpens: Story = {
  args: Chain.args,
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await userEvent.click(markOf(flow, "Heavier ones"));

    const card = await within(canvasElement).findByRole("region", { name: "Heavier ones" });
    await expect(within(card).getByText("The settings of Heavier ones")).toBeVisible();
    await expect(within(card).getByText("Filter")).toBeVisible();
    // One card at a time.
    await userEvent.click(tileOf(flow, "First five"));
    await waitFor(() =>
      expect(within(canvasElement).queryByRole("region", { name: "Heavier ones" })).not.toBeInTheDocument()
    );
    await expect(within(canvasElement).getByRole("region", { name: "Result of First five" })).toBeVisible();
  },
};

/** A comment box stays a note, under the graph, beneath the operation it was nearest to. */
export const WithANote: Story = {
  args: {
    content: {
      ...chain,
      commentBoxes: [
        {
          commentBoxID: "note",
          comments: [{ content: "Is 3600 g the right cut?", creationTime: "", creatorName: "Grace", creatorID: 7 }],
          commentBoxPosition: { x: 320, y: 200 },
        },
      ],
    },
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);
    await expect(within(flow).getByText("Is 3600 g the right cut?")).toBeVisible();
  },
};

/** What a workflow's page is told when the workflow is executed up to an operator's result. */
const executedUpTo = fn<(operatorId: string) => void>();

/**
 * On a workflow's page, whoever may change the workflow adds an operation from a version or a result, executes up to a
 * result, and removes an operation from its card. The buttons show while the pointer is over a node or the keyboard
 * is in it. A version put on the workflow that nothing reads yet is drawn alone.
 */
export const Changed: Story = {
  args: {
    content: { ...chain, resources: [{ path: islands }] },
    onAddFrom: fn(),
    onRemove: fn(),
    executeUpTo: operatorId =>
      operatorId === "limit"
        ? { problem: "First five reads nothing yet.", start: () => undefined }
        : {
            start: () => {
              executedUpTo(operatorId);
            },
          },
  },
  play: async ({ canvasElement, args }) => {
    const flow = await drawnCanvas(canvasElement, "Resource graph");
    await expect(overlapping(flow)).toEqual([]);
    await expect(capsuleOf(flow, islands)).toHaveTextContent("Dataset · v2");

    // Each is hidden until the pointer or the keyboard comes into its node: it is pressed from there.
    await expect(
      within(flow).getByRole("button", { name: "Add an operation that reads penguins v1" })
    ).not.toBeVisible();
    const press = async (name: string) => {
      const button = within(flow).getByRole("button", { name });
      button.focus();
      await waitFor(() => expect(button).toBeVisible());
      await userEvent.click(button);
      return button;
    };
    await press("Add an operation that reads penguins v1");
    await expect(args.onAddFrom).toHaveBeenCalledWith(penguins);
    await press("Add an operation that reads the result of Heavier ones");
    await expect(args.onAddFrom).toHaveBeenLastCalledWith("filter:output-0");

    await press("Execute up to Heavier ones");
    await expect(executedUpTo).toHaveBeenCalledWith("filter");
    const cannot = await press("Execute up to First five");
    await expect(cannot).toHaveAttribute("aria-disabled", "true");
    await expect(cannot).toHaveAttribute("title", "First five reads nothing yet.");
    await expect(executedUpTo).toHaveBeenCalledTimes(1);

    await userEvent.click(markOf(flow, "Heavier ones"));
    const card = await within(canvasElement).findByRole("region", { name: "Heavier ones" });
    await userEvent.click(within(card).getByRole("button", { name: "Remove Heavier ones" }));
    await expect(args.onRemove).toHaveBeenCalledWith("filter");
  },
};

/** A workflow without operators draws nothing, and says why. */
export const Empty: Story = {
  args: { content: workflowContent([]) },
  play: async ({ canvasElement }) => {
    await expect(
      await within(canvasElement).findByText("The workflow has no operators yet: what they read and make shows here.")
    ).toBeVisible();
  },
};
