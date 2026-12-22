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

import { screen, within } from "@testing-library/react";
import { ws } from "msw";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { earlierWords, ExecutionClient, type OperatorResults } from "@/lib/execution/client";
import { sentWorkflow } from "@/lib/workflow/graph";
import type { OperationNode } from "@/lib/workflow/model";
import { admin } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addDataset } from "@/testing/mock-api/dataset";
import { addComputingUnit, addExecutionRecord } from "@/testing/mock-api/execution";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/sign-in";
import { operation, read, readFile, version, workflowContent } from "@/testing/workflow";
import { withEarlier } from "../earlier-results";
import { ResultView } from "./result-view";

const penguins = {
  columns: [
    { attributeName: "species", attributeType: "string" },
    { attributeName: "mass", attributeType: "integer" },
  ],
  rows: [
    { species: "Adelie", mass: 3750 },
    { species: "Gentoo", mass: 5000 },
    { species: "Chinstrap", mass: 3500 },
  ],
};

/** The rid of the admin's dataset of penguins, whose version v1 the scan reads: each test adds it anew. */
let penguinsRid = 0;

/**
 * A file of the penguins' first version -> scan -> filter -> limit, as it is sent, with these filter and limit: the
 * limit's rows are kept, as nothing reads them, and the filter's too where it says so.
 */
function penguinsWorkflow(filter: OperationNode, limit: OperationNode, keepFilter = false) {
  const content = workflowContent(
    [operation("CSVFileScan", "scan"), filter, limit],
    [readFile("penguins", "scan", "penguins.csv"), read("scan", "filter"), read("filter", "limit")],
    [version("penguins", penguinsRid, 1)]
  );
  const results = content.results.map(each =>
    keepFilter && each.operation === "filter" ? { ...each, kept: true } : each
  );
  return sentWorkflow({ ...content, results });
}

/** The penguins heavier than the mass, the first five of them. */
const heavierThan = (mass: string) =>
  penguinsWorkflow(
    operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: mass }] }),
    operation("Limit", "limit", { limit: 5 })
  );

/** The penguins heavier than 3600, whose result is kept, and the first of them: two results, of 2 rows and of 1. */
const bothKept = () =>
  penguinsWorkflow(
    operation("Filter", "filter", { predicates: [{ attribute: "mass", condition: ">", value: "3600" }] }),
    operation("Limit", "limit", { limit: 1 }),
    true
  );

/**
 * The results of what a client follows, as a page shows them: each in a place of its own, as its snapshot says, with
 * the results earlier executions kept for the operations it has none of, and how the execution stands beside them.
 */
function Watched({
  client,
  earlier = {},
  operators = ["limit"],
}: {
  client: ExecutionClient;
  earlier?: Record<string, OperatorResults>;
  operators?: string[];
}) {
  const onUnit = useSyncExternalStore(client.subscribe, client.snapshot);
  const snapshot = { ...onUnit, results: withEarlier(onUnit.results, earlier) };
  return (
    <>
      <p role="status">{snapshot.state}</p>
      {operators.map(operatorId => (
        <section
          key={operatorId}
          aria-label={`Result of ${operatorId}`}>
          <ResultView
            client={client}
            snapshot={snapshot}
            operatorId={operatorId}
            port={0}
          />
        </section>
      ))}
    </>
  );
}

/** A client of a workflow of the admin's on a unit of theirs, connected, which closes when the test ends. */
async function connected() {
  const { wid } = addWorkflow(db, { name: "Heavy penguins" });
  const client = new ExecutionClient(wid, addComputingUnit(db, { name: "Small unit" }).cuid);
  onTestFinished(() => client.close());
  client.connect();
  await vi.waitFor(() => expect(client.snapshot().connected).toBe(true));
  return client;
}

/** The test speaks for the engine, beside what the fake engine says, to the clients that connect from now on. */
function speakForTheEngine(): (event: object) => void {
  let say: (event: object) => void = () => {};
  server.use(
    ws.link(`ws://${window.location.host}/wsapi/workflow-websocket`).addEventListener("connection", ({ client }) => {
      say = event => client.send(JSON.stringify(event));
    })
  );
  return event => say(event);
}

const rowsIn = (result: HTMLElement) =>
  within(result)
    .getAllByRole("row")
    .map(row => row.textContent);

beforeEach(() => {
  signInAs(admin);
  penguinsRid = addDataset(db, { name: "penguins", versions: [{ name: "v1", files: { "penguins.csv": "" } }] }).did;
  db.files["/dataset/texera/penguins/v1/penguins.csv"] = penguins;
});

describe("ResultView", () => {
  it("shows the result kept, a page of rows at a time, and how many rows it has", async () => {
    const client = await connected();
    renderWithProviders(<Watched client={client} />);

    await client.start(heavierThan("4000"));

    const result = screen.getByRole("region", { name: "Result of limit" });
    expect(await within(result).findByText("1 row · page 1 of 1")).toBeVisible();
    expect(rowsIn(result)).toEqual(["species stringmass integer", "Gentoo5000"]);
  });

  it("is nothing while the execution has no result of its operation", async () => {
    const client = await connected();
    renderWithProviders(<Watched client={client} />);

    expect(screen.getByRole("region", { name: "Result of limit" })).toBeEmptyDOMElement();
  });

  it("shows the rows of each execution, though the one before it kept a result of the same operation", async () => {
    const client = await connected();
    renderWithProviders(<Watched client={client} />);
    await client.start(heavierThan("3600"));
    const result = screen.getByRole("region", { name: "Result of limit" });
    await within(result).findByText("2 rows · page 1 of 1");
    expect(rowsIn(result)).toEqual(["species stringmass integer", "Adelie3750", "Gentoo5000"]);

    await client.start(heavierThan("4000"));

    await within(result).findByText("1 row · page 1 of 1");
    expect(rowsIn(result)).toEqual(["species stringmass integer", "Gentoo5000"]);
  });

  it("shows the result of the operation it is given, of those the execution kept", async () => {
    const client = await connected();
    renderWithProviders(
      <Watched
        client={client}
        operators={["filter", "limit"]}
      />
    );

    await client.start(bothKept());

    const filter = screen.getByRole("region", { name: "Result of filter" });
    expect(await within(filter).findByText("2 rows · page 1 of 1")).toBeInTheDocument();
    expect(rowsIn(filter)).toEqual(["species stringmass integer", "Adelie3750", "Gentoo5000"]);
    const limit = screen.getByRole("region", { name: "Result of limit" });
    expect(await within(limit).findByText("1 row · page 1 of 1")).toBeInTheDocument();
    expect(rowsIn(limit)).toEqual(["species stringmass integer", "Adelie3750"]);
  });

  it("keeps the rows of the execution its unit named last while the unit names none, and never another's", async () => {
    const say = speakForTheEngine();
    const client = await connected();
    renderWithProviders(<Watched client={client} />);
    await client.start(heavierThan("3600"));
    const result = screen.getByRole("region", { name: "Result of limit" });
    await within(result).findByText("2 rows · page 1 of 1");

    // All that a unit says that holds no execution any more, as one that restarted.
    say({ type: "WorkflowStateEvent", state: "Uninitialized" });

    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Uninitialized"));
    expect(rowsIn(result)).toEqual(["species stringmass integer", "Adelie3750", "Gentoo5000"]);

    await client.start(heavierThan("4000"));
    await within(result).findByText("1 row · page 1 of 1");
    say({ type: "WorkflowStateEvent", state: "Uninitialized" });

    await vi.waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Uninitialized"));
    expect(rowsIn(result)).toEqual(["species stringmass integer", "Gentoo5000"]);
  });

  it("reads a result an earlier execution kept from where that one keeps it, and says that it is an earlier one's", async () => {
    const client = await connected();
    // An execution before the one shown, whose filter kept all three penguins.
    const endedAt = Date.UTC(2026, 10, 18, 10, 0, 12);
    const { wid } = db.workflows[0];
    const before = addExecutionRecord(db, { wid, results: { filter: penguins }, lastUpdateTime: endedAt });
    const earlier = { executionId: before.eid, endedAt };
    renderWithProviders(
      <Watched
        client={client}
        earlier={{ filter: { 0: { kind: "table", totalRows: 3, revision: 0, earlier } } }}
        operators={["filter", "limit"]}
      />
    );
    const words = earlierWords({ earlier })!;
    expect(words).toMatch(/^From an earlier execution · ended /);

    // The execution shown keeps the limit's row alone.
    await client.start(heavierThan("4000"));

    // The filter's rows are the earlier execution's, read from the result service, and its view says whose they are.
    const filter = screen.getByRole("region", { name: "Result of filter" });
    expect(await within(filter).findByText("3 rows · page 1 of 1")).toBeInTheDocument();
    expect(rowsIn(filter)).toEqual(["species stringmass integer", "Adelie3750", "Gentoo5000", "Chinstrap3500"]);
    expect(within(filter).getByText(words)).toBeVisible();
    // The execution's own result is shown with nothing said of an earlier one.
    const limit = screen.getByRole("region", { name: "Result of limit" });
    expect(await within(limit).findByText("1 row · page 1 of 1")).toBeInTheDocument();
    expect(rowsIn(limit)).toEqual(["species stringmass integer", "Gentoo5000"]);
    expect(within(limit).queryByText(words)).not.toBeInTheDocument();
  });
});
