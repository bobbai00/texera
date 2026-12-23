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
import { ShapesIcon, SparklesIcon, SquareTerminalIcon } from "lucide-react";
import { useState } from "react";
import { expect, fn, userEvent, waitFor, within } from "storybook/test";
import { versionNodeQuery } from "@/components/resource/version-node";
import { FloatingArea } from "@/components/floating/floating-area";
import { FloatingPanel } from "@/components/floating/floating-panel";
import { useFloatingPanel } from "@/components/floating/use-floating-panel";
import type { OperatorProgress, OperatorResult } from "@/lib/execution/client";
import type { GraphOpening } from "@/lib/resource-graph/canvas";
import type { NamedVersion } from "@/components/resource/api";
import type { PortSchemas } from "@/lib/workflow/compilation";
import type { OperationNode, VersionNode, WorkflowContent } from "@/lib/workflow/model";
import type { Collaborator } from "@/lib/workflow/presence";
import { backendRequests, drawnCanvas, recordRequests, smallText } from "@/testing/stories";
import {
  arranged,
  note,
  operation,
  operatorMetadata,
  read,
  readFile,
  readParameter,
  version,
  workflowContent,
} from "@/testing/workflow";
import { ResourceGraphCanvas, type ResourceGraphCanvasProps } from "./resource-graph-canvas";

const schemas = new Map(operatorMetadata.operators.map(schema => [schema.operatorType, schema]));

/** A version of a dataset of penguins, and one of islands, as the admin keeps them, and a model of theirs, by ids. */
const penguins = version("penguins", 3, 1);
const islands = version("islands", 4, 2);
const sizer = version("sizer", 5, 3);
/** What the catalog says each version is. */
const catalog: [VersionNode, NamedVersion][] = [
  [penguins, { kind: "dataset", owner: "texera", name: "penguins", version: "v1" }],
  [islands, { kind: "dataset", owner: "texera", name: "islands", version: "v2" }],
  [sizer, { kind: "model", owner: "texera", name: "penguin-sizer", version: "v3" }],
];
/** The name of each version, which its capsule's title gives. */
const [penguinsName, islandsName, sizerName] = ["penguins · v1", "islands · v2", "penguin-sizer · v3"];

/** An operation under a name of its own, as people name theirs. */
const named = (each: OperationNode, name: string): OperationNode => ({ ...each, name });
/** A Python UDF that takes a model as its parameter `model`. */
const applying = (id: string, name: string) =>
  named(
    operation("PythonUDFV2", id, {
      uiParameters: [{ attribute: { attributeName: "model", attributeType: "string" }, value: "", inputType: "model" }],
    }),
    name
  );

/** The penguins of a file, the heavier ones, and the first five of those: scan -> filter -> limit. */
const chain = arranged(
  workflowContent(
    [
      named(operation("CSVFileScan", "scan"), "Load penguins"),
      named(
        operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
        "Heavier ones"
      ),
      named(operation("Limit", "limit", { limit: 5 }), "First five"),
    ],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
    [penguins]
  )
);

/** Penguins joined to the islands they live on, sorted: two scans of two datasets -> join -> sort. */
const join = arranged(
  workflowContent(
    [
      named(operation("CSVFileScan", "penguins-scan"), "Load penguins"),
      named(operation("CSVFileScan", "islands-scan"), "Load islands"),
      named(operation("HashJoin", "join"), "Penguins with their island"),
      named(operation("Sort", "sort"), "By island"),
    ],
    [
      readFile("penguins", "penguins-scan", "penguins.csv"),
      readFile("islands", "islands-scan", "islands.csv"),
      read("penguins-scan", "join", 0),
      read("islands-scan", "join", 1),
      read("join", "sort"),
    ],
    [penguins, islands]
  )
);

/** Penguins split in two, and the first five of each part: an operation with two outputs, each read on. */
const split = arranged(
  workflowContent(
    [
      named(operation("CSVFileScan", "scan"), "Load penguins"),
      named(operation("Split", "split"), "Train and test"),
      named(operation("Limit", "train"), "First five to train on"),
      named(operation("Limit", "test"), "First five to test on"),
    ],
    [
      readFile("penguins", "scan", "penguins.csv"),
      read("scan", "split"),
      read("split", "train", 0, 0),
      read("split", "test", 0, 1),
    ],
    [penguins]
  )
);

/** Two files of one version of the penguins, read by two scans, put together, and sized by a model. */
const readTwice = arranged(
  workflowContent(
    [
      named(operation("CSVFileScan", "biscoe"), "Biscoe penguins"),
      named(operation("CSVFileScan", "dream"), "Dream penguins"),
      named(operation("Union", "union"), "All penguins"),
      applying("size", "Size them"),
    ],
    [
      readFile("penguins", "biscoe", "biscoe.csv"),
      readFile("penguins", "dream", "dream.csv"),
      read("biscoe", "union"),
      read("dream", "union"),
      read("union", "size"),
      readParameter("sizer", "size", "model"),
    ],
    [penguins, sizer]
  )
);

const done = (inputRows: number, outputRows: number): OperatorProgress => ({
  state: "Completed",
  inputRows,
  outputRows,
});
const rows = (totalRows: number): OperatorResult => ({ kind: "table", totalRows, revision: 1 });
const columns = (count: number) =>
  Array.from({ length: count }, (_, index) => ({ attributeName: `column${index}`, attributeType: "string" as const }));
/** The columns each operation puts out, as the compiling service says, all on its first output but where given. */
const outputsOf = (counts: Record<string, number | number[]>): PortSchemas =>
  Object.fromEntries(
    Object.entries(counts).map(([id, count]) => [id, (Array.isArray(count) ? count : [count]).map(columns)])
  );

/** What the card of a result holds, in place of what the feature that executes the workflow shows of it. */
const result = (operationId: string) => <p className="p-3 text-sm">What {operationId} kept</p>;
/** What the card of an operation holds, in place of the editor's settings to read. */
const settings = (each: OperationNode) => <p className="text-sm">The settings of {each.name}</p>;
/** Settings as many as a Python UDF has: taller than what the panels leave of the canvas between them. */
const manySettings = (each: OperationNode) => <p className="h-150 text-sm">The many settings of {each.name}</p>;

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

/** The node of the canvas with this id on the workflow. */
const nodeOf = (flow: HTMLElement, id: string) =>
  flow.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`)!;
/** The capsule of a version, by its path, of which there is one. */
const capsuleOf = (flow: HTMLElement, name: string) => within(flow).getByTitle(name);
/** The mark of an operation, by its name, of which there is one. */
const markOf = (flow: HTMLElement, name: string) => within(flow).getByRole("button", { name });
/** The tile of a result, by the name of the operation that makes it. */
const tileOf = (flow: HTMLElement, name: string) =>
  within(flow).getByText(new RegExp(`^Result of ${name}`)).parentElement!;
/** The lines on the canvas: those of reads, by the reads' ids, and those from an operation to what it makes. */
const lines = (flow: HTMLElement) => [...flow.querySelectorAll<SVGGElement>(".react-flow__edge")];
const madeLines = (flow: HTMLElement, from = "") =>
  lines(flow).filter(line => line.dataset.id?.startsWith(`made:${from}`));
const readLines = (flow: HTMLElement) => lines(flow).filter(line => !line.dataset.id?.startsWith("made:"));

/** The canvas as a page puts it: in an area panels float over, with the card that is open kept by the page. */
function CanvasOnAPage(props: Omit<ResourceGraphCanvasProps, "opened" | "onOpen">) {
  const [opened, setOpened] = useState<GraphOpening>();
  return (
    <FloatingArea
      className="h-150 w-300 rounded-lg border"
      panels={null}>
      <ResourceGraphCanvas
        {...props}
        opened={opened}
        onOpen={setOpened}
      />
    </FloatingArea>
  );
}

/**
 * The canvas between panels docked over it, as on a laptop: what they leave of it is narrower than a card, and just
 * wider than the third of it under which the canvas makes no room for them, and lower than a card of many settings.
 */
function CanvasBetweenPanels({
  adding,
  ...props
}: Omit<ResourceGraphCanvasProps, "opened" | "onOpen"> & { adding?: Adding }) {
  const [opened, setOpened] = useState<GraphOpening>();
  const [content, setContent] = useState(props.content);
  const operators = useFloatingPanel({ id: "story-operators", dock: "left", size: { width: 280 } });
  const agent = useFloatingPanel({ id: "story-agent", dock: "right", size: { width: 400 } });
  const execution = useFloatingPanel({ id: "story-execution", dock: "bottom", size: { width: 520, height: 260 } });
  return (
    <FloatingArea
      className="h-150 w-270 rounded-lg border"
      panels={
        <>
          <FloatingPanel
            panel={operators}
            title="Operators"
            icon={ShapesIcon}>
            <p className="p-3">Every operator, in its groups.</p>
          </FloatingPanel>
          <FloatingPanel
            panel={agent}
            title="Agent"
            icon={SparklesIcon}>
            <p className="p-3">The chat with the agent.</p>
          </FloatingPanel>
          <FloatingPanel
            panel={execution}
            title="Execution"
            icon={SquareTerminalIcon}>
            <p className="p-3">Why the execution failed.</p>
          </FloatingPanel>
        </>
      }>
      <ResourceGraphCanvas
        {...props}
        content={content}
        opened={opened}
        onOpen={setOpened}
        {...(adding && {
          onAddFrom: () => {
            setContent(adding.content);
            setOpened({ kind: "operation", id: adding.operation });
          },
        })}
      />
    </FloatingArea>
  );
}

/** What adding an operation from a node makes of the workflow, as a page adds one with its card open: by its id. */
interface Adding {
  content: WorkflowContent;
  operation: string;
}

/** Puts what the catalog says of each version in the story's cache, so no capsule asks the backend. */
function withCatalog(): Decorator {
  return Story => {
    const queryClient = useQueryClient();
    for (const [node, path] of catalog) queryClient.setQueryData(versionNodeQuery(node, "user").queryKey, path);
    return <Story />;
  };
}

const meta = {
  component: CanvasOnAPage,
  args: { content: chain, schemas, result, settings },
  decorators: [withCatalog()],
  beforeEach: () => {
    localStorage.clear();
    return recordRequests();
  },
  // A graph is drawn from what it is given: it asks the backend nothing, and draws no text under 12px.
  afterEach: async () => {
    await expect(backendRequests()).toEqual([]);
    await expect(smallText()).toEqual([]);
  },
} satisfies Meta<typeof CanvasOnAPage>;

export default meta;

type Story = StoryObj<typeof meta>;

/**
 * A chain, executed: the version the scan reads, and each operation once, where it makes its result from the one
 * before. The last result was kept, and opens; the others were made and not kept.
 */
export const Chain: Story = {
  args: {
    progress: { scan: done(0, 344), filter: done(344, 120), limit: done(120, 5) },
    results: { limit: { 0: rows(5) } },
    outputSchemas: outputsOf({ scan: 8, filter: 8, limit: 8 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);

    await expect(capsuleOf(flow, penguinsName)).toHaveTextContent("Dataset · v1");
    for (const name of ["Load penguins", "Heavier ones", "First five"]) await expect(markOf(flow, name)).toBeVisible();
    await expect(tileOf(flow, "Load penguins")).toHaveTextContent("344 rows8 columns");
    await expect(tileOf(flow, "Heavier ones")).toHaveTextContent("120 rows8 columns");
    // The kept result opens, the others were made and not kept.
    await expect(tileOf(flow, "First five").tagName).toBe("BUTTON");
    await expect(tileOf(flow, "Heavier ones").tagName).toBe("DIV");
    // Lines: from the version to the scan, from each result to the operation that reads it, and from each operation
    // to what it makes, with an arrow.
    await expect(readLines(flow)).toHaveLength(3);
    for (const made of madeLines(flow)) {
      await expect(made.querySelector(".react-flow__edge-path")).toHaveAttribute("marker-end");
    }
  },
};

/** A workflow that has not been executed: every result planned, dashed, and so is every line. */
export const NotExecutedYet: Story = {
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);

    for (const name of ["Load penguins", "Heavier ones", "First five"]) {
      const tile = tileOf(flow, name);
      await expect(tile).toHaveTextContent("Not executed yet");
      await expect(getComputedStyle(tile).borderStyle).toBe("dashed");
    }
    const paths = flow.querySelectorAll(".react-flow__edge-path");
    // Three read, and three made.
    await expect(paths).toHaveLength(6);
    for (const line of paths) {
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
      "penguins-scan": done(0, 344),
      "islands-scan": done(0, 3),
      join: { state: "Running", inputRows: 120, outputRows: 118 },
      sort: { state: "Uninitialized", inputRows: 0, outputRows: 0 },
    },
    outputSchemas: outputsOf({ "penguins-scan": 8, "islands-scan": 3, join: 10, sort: 10 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);

    await expect(capsuleOf(flow, penguinsName)).toBeVisible();
    await expect(capsuleOf(flow, islandsName)).toBeVisible();
    // Both results end at the join, and stand in the order of its inputs, from the top.
    await expect(readLines(flow).filter(line => line.dataset.id?.includes("->join:"))).toHaveLength(2);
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
 * An operation with two outputs: it stands alone, and two lines leave its mark, one to each of its results, which say
 * which output each is, as the buttons on them do. Each is read on.
 */
export const TwoOutputs: Story = {
  args: {
    content: split,
    progress: { scan: done(0, 344), split: done(344, 344), train: done(275, 5), test: done(69, 5) },
    results: { split: { 0: rows(275), 1: rows(69) }, train: { 0: rows(5) }, test: { 0: rows(5) } },
    outputSchemas: outputsOf({ scan: 8, split: [8, 8], train: 8, test: 8 }),
    executeUpTo: () => ({ start: () => undefined }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);

    await expect(madeLines(flow, "split->")).toHaveLength(2);
    const [first, second] = [tileOf(flow, "Train and test, Output 1"), tileOf(flow, "Train and test, Output 2")];
    // Each output says its own rows.
    await expect(first).toHaveTextContent("275 rows8 columns");
    await expect(second).toHaveTextContent("69 rows8 columns");
    // Each says which output it is, over it.
    for (const [tile, port] of [
      [first, "Output 1"],
      [second, "Output 2"],
    ] as const) {
      const which = within(tile).getByText(port).getBoundingClientRect();
      await expect(which.bottom).toBeLessThanOrEqual(tile.getBoundingClientRect().top + 0.5);
    }
    // The workflow is executed up to either result from its own button, which names its output.
    for (const [id, port] of [
      ["split:output-0", "Output 1"],
      ["split:output-1", "Output 2"],
    ] as const) {
      const execute = within(nodeOf(flow, id)).getByRole("button", { name: `Execute up to Train and test, ${port}` });
      await expect(execute).toBeInTheDocument();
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
    results: { size: { 0: rows(292) } },
    outputSchemas: outputsOf({ biscoe: 8, dream: 8, union: 8, size: 9 }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);

    await expect(within(flow).getAllByTitle(penguinsName)).toHaveLength(1);
    await expect(readLines(flow).filter(line => line.dataset.id?.startsWith("penguins->"))).toHaveLength(2);
    await expect(capsuleOf(flow, sizerName)).toHaveTextContent("Model · v3");
    await expect(readLines(flow).filter(line => line.dataset.id?.startsWith("sizer->"))).toHaveLength(1);
  },
};

/**
 * Someone else in the room is drawn at the operation whose operator they selected: before its name, and in the
 * outline of its mark.
 */
export const SomeoneElseThere: Story = {
  args: {
    progress: { scan: done(0, 344), filter: done(344, 120), limit: done(120, 5) },
    results: { limit: { 0: rows(5) } },
    collaborators: [grace],
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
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
    const flow = await drawnCanvas(canvasElement);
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

/** What keeping a result from its card asks of the page, by the result's id. */
const kept = fn();

/**
 * On a workflow the user may change, every result opens, to be kept: one made and not kept too, whose card holds only
 * the switch. The switch of a result whose operation someone else is editing says so, and keeps nothing.
 */
export const KeptFromItsCard: Story = {
  args: {
    ...Chain.args,
    keeping: result => ({
      ...(result.operation === "limit" && { problem: "Grace is editing" }),
      keep: value => {
        if (result.operation !== "limit") kept(result.id, value);
      },
    }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    const tile = tileOf(flow, "Heavier ones");
    await expect(tile.tagName).toBe("BUTTON");
    await userEvent.click(tile);

    const card = await within(canvasElement).findByRole("region", { name: "Result of Heavier ones" });
    const keep = within(card).getByRole("checkbox", { name: "Keep" });
    await expect(keep).not.toBeChecked();
    await userEvent.click(keep);
    await expect(kept).toHaveBeenCalledWith("filter:output-0", true);

    await userEvent.click(tileOf(flow, "First five"));
    const held = await within(canvasElement).findByRole("region", { name: "Result of First five" });
    const heldKeep = within(held).getByRole("checkbox", { name: "Keep" });
    await expect(heldKeep).toHaveAttribute("aria-disabled", "true");
    await expect(heldKeep.parentElement).toHaveAttribute("title", "Grace is editing");
    await userEvent.click(heldKeep);
    await expect(kept).toHaveBeenCalledTimes(1);
  },
};

/**
 * An operation opens how it makes what it makes: its operator, and its settings to read, in a card under its mark.
 * Opening another closes it.
 */
export const OperationOpens: Story = {
  args: Chain.args,
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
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

/**
 * Between panels that leave less of the canvas than a card is wide, an operation's card is drawn as wide as what they
 * leave, and slid there: none of it is under a panel, where its button that closes it would be out of reach.
 */
export const CardBetweenPanels: Story = {
  args: { ...Chain.args, settings: manySettings },
  render: args => <CanvasBetweenPanels {...args} />,
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await userEvent.click(markOf(flow, "Heavier ones"));

    await expectCardBetweenPanels(canvasElement, "Heavier ones");
  },
};

/**
 * The card of an operation that is added with its card open is slid between the panels once the canvas has drawn the
 * operation, which is only after the card opened.
 */
export const AddedCardBetweenPanels: Story = {
  args: { ...Chain.args, settings: manySettings },
  render: args => (
    <CanvasBetweenPanels
      {...args}
      adding={{
        content: arranged(
          workflowContent(
            [...chain.operations, named(operation("Distinct", "distinct"), "Distinct")],
            [...chain.reads, read("limit", "distinct")],
            chain.versions
          )
        ),
        operation: "distinct",
      }}
    />
  ),
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    const add = within(flow).getByRole("button", { name: "Add an operation that reads the result of First five" });
    // Shown, as the pointer over its node shows it.
    add.focus();
    await userEvent.click(add);

    await expectCardBetweenPanels(canvasElement, "Distinct");
  },
};

/**
 * An operation's card is wholly between the panels, what it holds scrolling in it, and its button that closes it is not
 * covered.
 */
async function expectCardBetweenPanels(canvasElement: HTMLElement, name: string) {
  const card = await within(canvasElement).findByRole("region", { name });
  const [left, right, below] = ["Operators", "Agent", "Execution"].map(title =>
    within(canvasElement).getByRole("region", { name: title }).getBoundingClientRect()
  );
  // Slid there from under the panel on the right, where it opened.
  await waitFor(() => expect(card.getBoundingClientRect().right).toBeLessThanOrEqual(right.left));
  await expect(card.getBoundingClientRect().left).toBeGreaterThanOrEqual(left.right);
  await expect(card.getBoundingClientRect().bottom).toBeLessThanOrEqual(below.top);
  const close = within(card).getByRole("button", { name: `Close ${name}` });
  const { x, y, width, height } = close.getBoundingClientRect();
  await expect(document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button")).toBe(close);
}

/**
 * What is selected is the page's to say: the canvas draws what the page selected, which is no news to the page, and a
 * click on a workflow that can be changed asks the page for another selection.
 */
export const SelectedAsThePageSays: Story = {
  args: {
    ...Chain.args,
    editing: { onMove: fn(), onRead: fn(), onDelete: fn(), onAddOperation: fn() },
    selection: ["limit"],
    onSelect: fn(),
  },
  play: async ({ canvasElement, args }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(nodeOf(flow, "limit")).toHaveClass("selected");
    await expect(nodeOf(flow, "filter")).not.toHaveClass("selected");
    await expect(args.onSelect).not.toHaveBeenCalled();

    await userEvent.click(markOf(flow, "Heavier ones"));

    await expect(args.onSelect).toHaveBeenCalledTimes(1);
    await expect(args.onSelect).toHaveBeenCalledWith(["filter"]);
  },
};

/** A note stands under the graph, beneath the operation it was nearest to when the workflow was arranged. */
export const WithANote: Story = {
  args: {
    content: arranged({
      ...chain,
      notes: [
        note(
          "note",
          { x: 320, y: 200 },
          {
            content: "Is 3600 g the right cut?",
            creationTime: "",
            creatorName: "Grace",
            creatorID: 7,
          }
        ),
      ],
    }),
  },
  play: async ({ canvasElement }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);
    await expect(within(flow).getByText("Is 3600 g the right cut?")).toBeVisible();
  },
};

/** What a workflow's page is told when the workflow is executed up to an operation's result. */
const executedUpTo = fn<(operationId: string) => void>();

/** The chain, with a version of the islands put on it that nothing reads yet. */
const withIslands: WorkflowContent = arranged({ ...chain, versions: [...chain.versions, islands] });

/**
 * On a workflow's page, whoever may change the workflow adds an operation from a version or a result, executes up to a
 * result, and removes an operation from its card. The buttons show while the pointer is over a node or the keyboard
 * is in it. A version put on the workflow that nothing reads yet is drawn alone.
 */
export const Changed: Story = {
  args: {
    content: withIslands,
    onAddFrom: fn(),
    onRemove: fn(),
    executeUpTo: operationId =>
      operationId === "limit"
        ? { problem: "First five reads nothing yet.", start: () => undefined }
        : {
            start: () => {
              executedUpTo(operationId);
            },
          },
  },
  play: async ({ canvasElement, args }) => {
    const flow = await drawnCanvas(canvasElement);
    await expect(overlapping(flow)).toEqual([]);
    await expect(capsuleOf(flow, islandsName)).toHaveTextContent("Dataset · v2");

    // Each is hidden until the pointer or the keyboard comes into its node: it is pressed from there.
    const addFromPenguins = within(nodeOf(flow, "penguins")).getByRole("button", {
      name: "Add an operation that reads penguins v1",
    });
    await expect(addFromPenguins).not.toBeVisible();
    const press = async (button: HTMLElement) => {
      button.focus();
      await waitFor(() => expect(button).toBeVisible());
      // Nothing is drawn over it, as the name over an operation and its result, which a pointer would press instead.
      const { x, y, width, height } = button.getBoundingClientRect();
      await expect(document.elementFromPoint(x + width / 2, y + height / 2)?.closest("button")).toBe(button);
      await userEvent.click(button);
      return button;
    };
    await press(addFromPenguins);
    await expect(args.onAddFrom).toHaveBeenCalledWith("penguins");
    await press(within(flow).getByRole("button", { name: "Add an operation that reads the result of Heavier ones" }));
    await expect(args.onAddFrom).toHaveBeenLastCalledWith("filter:output-0");

    await press(within(flow).getByRole("button", { name: "Execute up to Heavier ones" }));
    await expect(executedUpTo).toHaveBeenCalledWith("filter");
    const cannot = await press(within(flow).getByRole("button", { name: "Execute up to First five" }));
    await expect(cannot).toHaveAttribute("aria-disabled", "true");
    await expect(cannot).toHaveAttribute("title", "First five reads nothing yet.");
    await expect(executedUpTo).toHaveBeenCalledTimes(1);

    await userEvent.click(markOf(flow, "Heavier ones"));
    const card = await within(canvasElement).findByRole("region", { name: "Heavier ones" });
    await userEvent.click(within(card).getByRole("button", { name: "Remove Heavier ones" }));
    await expect(args.onRemove).toHaveBeenCalledWith("filter");
  },
};

/** A workflow with nothing on it draws nothing, and says so. */
export const Empty: Story = {
  args: { content: workflowContent([]) },
  play: async ({ canvasElement }) => {
    await expect(await within(canvasElement).findByText("Nothing is on this workflow yet.")).toBeVisible();
  },
};
