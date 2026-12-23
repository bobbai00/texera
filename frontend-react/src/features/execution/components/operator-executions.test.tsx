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
import { http, HttpResponse } from "msw/http";
import { beforeEach, describe, expect, it } from "vitest";
import type { OperatorExecution } from "@/components/resource/catalog";
import { admin } from "@/testing/fixtures";
import { countExecutions, operatorNames, recordIds } from "@/testing/operator-executions";
import { renderWithProviders } from "@/testing/render";
import { server } from "@/testing/server";
import { signInAs } from "@/testing/sign-in";
import { OperatorExecutions } from "./operator-executions";

const listed = `/api/v1/workflows/${recordIds.workflow}/operators/count/executions`;

/** The catalog answers these as the count's executions, and keeps what each request asked. */
function answering(items: OperatorExecution[]): URL[] {
  const asked: URL[] = [];
  server.use(
    http.get(listed, ({ request }) => {
      asked.push(new URL(request.url));
      return HttpResponse.json({ items });
    })
  );
  return asked;
}

const card = () => (
  <OperatorExecutions
    workflowId={recordIds.workflow}
    operatorId="count"
    shown={recordIds.executions.charted}
    operatorNames={operatorNames}
  />
);

describe("OperatorExecutions", () => {
  beforeEach(() => signInAs(admin));

  it("lists the newest executions of the operation, each with how it ended, who asked and who approved", async () => {
    const asked = answering(countExecutions);
    renderWithProviders(card());

    const list = await screen.findByRole("list", { name: "Executions" });
    const items = within(list).getAllByRole("listitem");
    expect(items.map(item => item.textContent)).toEqual([
      expect.stringMatching(/^Execution #102Reused.* · Asked by Alice$/),
      expect.stringMatching(/^Execution #101Completed.* · Texera Agent, for AliceApproved by Alice$/),
      expect.stringMatching(/^Execution #100Failed.* · Asked by Alice$/),
    ]);
    expect(asked[0].searchParams.get("limit")).toBe("20");
  });

  it("opens one in place of the list, with all it recorded, and goes back to the list", async () => {
    answering(countExecutions);
    const { user } = renderWithProviders(card());

    await user.click(await screen.findByRole("button", { name: /Execution #101/ }));
    expect(screen.getByText("Count the penguins on each island.")).toBeInTheDocument();
    // The approval is said again beside the message it answered, under the summary that heads the record.
    expect(screen.getByText("Approved by Alice", { selector: "p" })).toBeInTheDocument();
    expect(
      screen.getByText("Version 2 of the workflow on Big unit in penguin tools v2 (Python 3.12.8)")
    ).toBeInTheDocument();
    expect(screen.getByText("The result of Penguins")).toBeInTheDocument();
    expect(screen.getByText("· computed in this execution")).toBeInTheDocument();
    expect(screen.getByText("3 rows · kept as v1")).toBeInTheDocument();
    expect(screen.getByText(/groupby\('island'\)/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "All executions" }));
    await user.click(screen.getByRole("button", { name: /Execution #100/ }));
    expect(screen.getByText("NameError: name 'table_' is not defined")).toBeInTheDocument();
  });

  it("says a chat message the reader may not read is there, without its words", async () => {
    const [, asked] = countExecutions;
    answering([{ ...asked, askedIn: { conversation: recordIds.chat, seq: 3 } }]);
    const { user } = renderWithProviders(card());

    await user.click(await screen.findByRole("button", { name: /Execution #101/ }));
    expect(screen.getByText("Message 3 of a chat you may not read")).toBeInTheDocument();
  });

  it("says when no execution has run the operation", async () => {
    answering([]);
    renderWithProviders(card());
    expect(await screen.findByText("No execution has run it yet.")).toBeInTheDocument();
  });
});
