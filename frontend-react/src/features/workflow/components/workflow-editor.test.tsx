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

import { RouterContextProvider } from "@tanstack/react-router";
import { screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ResourceGraphCanvas } from "@/features/resource-graph/components/resource-graph-canvas";
import { ResourceGraphList } from "@/features/resource-graph/components/resource-graph-list";
import type { Collaborator } from "@/lib/workflow/presence";
import { clickOnCanvas } from "@/testing/canvas";
import { useLocalEditing } from "@/testing/editing";
import { admin } from "@/testing/fixtures";
import { db } from "@/testing/mock-api";
import { addWorkflow } from "@/testing/mock-api/workflow";
import { renderWithProviders } from "@/testing/render";
import { arranged, operation, operatorMetadata, read, workflowContent } from "@/testing/workflow";
import type { PastWorkflow } from "../use-workflow-history";
import type { ResourcesShown } from "./resources-shown";
import { WorkflowEditor } from "./workflow-editor";

/** A file of penguins, sorted: scan -> sort. A sort picks the environment it runs in. */
const content = arranged(
  workflowContent([operation("CSVFileScan", "scan"), operation("Sort", "sort")], [read("scan", "sort")])
);

/** The picker of an environment, which counts how often it is drawn. */
const pickerDrawn = vi.fn();
function CountingPicker({ id }: { id: string }) {
  pickerDrawn();
  return (
    <input
      id={id}
      readOnly
    />
  );
}
const propertyControls = { environment: CountingPicker };

const resources = {
  graph: (shown: ResourcesShown) => <ResourceGraphCanvas {...shown} />,
  list: (shown: ResourcesShown) => <ResourceGraphList {...shown} />,
};

/** Grace, who is in the room with her pointer on the canvas. */
const grace = (x: number): Collaborator => ({
  clientId: 2,
  name: "Grace",
  color: 2,
  selection: [],
  pointer: { x, y: 0 },
});

interface EditorProps {
  workflowId: number;
  collaborators?: Collaborator[];
  past?: PastWorkflow;
}

/** The editor on a workflow of this page alone (`useLocalEditing`), with whoever else is in its room. */
function Editor({ workflowId, collaborators = [], past }: EditorProps) {
  const editing = useLocalEditing({ content, metadata: operatorMetadata });
  return (
    <WorkflowEditor
      workflow={{
        id: workflowId,
        name: "Heavy penguins",
        description: "",
        content,
        readonly: false,
        publicCopy: false,
      }}
      metadata={operatorMetadata}
      editing={{ ...editing, collaborators }}
      user={{ id: admin.uid, name: admin.name }}
      resources={resources}
      propertyControls={propertyControls}
      past={past}
    />
  );
}

describe("WorkflowEditor", () => {
  it("draws an open card again only when what it shows changes, not each time someone's pointer moves", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content });
    const { router, rerender } = renderWithProviders(
      <Editor
        workflowId={wid}
        collaborators={[grace(0)]}
      />
    );
    const graph = await screen.findByLabelText("Workflow canvas");
    clickOnCanvas(await within(graph).findByRole("button", { name: "Sort" }));
    const card = await screen.findByRole("region", { name: "Sort" });
    expect(within(card).getByLabelText("Environment")).toBeInTheDocument();
    const drawn = pickerDrawn.mock.calls.length;

    for (const x of [10, 20, 30]) {
      rerender(
        <RouterContextProvider router={router}>
          <Editor
            workflowId={wid}
            collaborators={[grace(x)]}
          />
        </RouterContextProvider>
      );
    }

    expect(await within(graph).findByRole("img", { name: "Pointer of Grace" })).toBeInTheDocument();
    expect(card).toBeVisible();
    expect(pickerDrawn).toHaveBeenCalledTimes(drawn);
  });

  it("offers no operators to add to the workflow as it was at a step of a chat, which is only looked at", async () => {
    const { wid } = addWorkflow(db, { name: "Heavy penguins", content });

    renderWithProviders(
      <Editor
        workflowId={wid}
        past={{ version: 0 }}
      />
    );

    expect(await screen.findByRole("tab", { name: "Versions" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "Operators" })).not.toBeInTheDocument();
  });
});
