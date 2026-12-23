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

import { afterEach, describe, expect, test } from "bun:test";
import type { ToolSet } from "ai";
import { type StubAnswer, StubMcpServer, texeraTools } from "../testing/stub-mcp-server";
import type { OutsideTools } from "./mcp-tools";
import {
  loadTexeraTools,
  TEXERA_MCP_TOOLS,
  texeraMcpServer,
  TOOL_NAME_EDIT_WORKFLOW,
  TOOL_NAME_EXECUTE_WORKFLOW,
  TOOL_NAME_GET_EXECUTION,
  TOOL_NAME_GET_WORKFLOW,
  TOOL_NAME_LIST_OPERATOR_TYPES,
} from "./texera-mcp";

const stubs: StubMcpServer[] = [];
const loaded: OutsideTools[] = [];
/** The Texera MCP Server, which answers a call with what is given here. */
const texera = (answer?: ConstructorParameters<typeof StubMcpServer>[1]) => {
  const made = new StubMcpServer(undefined, answer);
  stubs.push(made);
  return made;
};
/** The agent's tools of a server, whose requests carry these headers. */
const toolsOf = async (
  server: StubMcpServer,
  headers: () => Record<string, string> = () => ({ Authorization: "Bearer alice" }),
  externalResources = true
) => {
  const tools = await loadTexeraTools(texeraMcpServer(server.url, headers, externalResources), []);
  loaded.push(tools);
  return tools;
};
afterEach(async () => {
  await Promise.all(loaded.splice(0).map(tools => tools.close()));
  for (const each of stubs.splice(0)) each.stop();
});

const call = async (tools: ToolSet, name: string, input: unknown, abortSignal?: AbortSignal): Promise<unknown> =>
  tools[name].execute?.(input, { toolCallId: "c1", messages: [], abortSignal, context: {} });

/** An execution as the API answers it, in this state. */
const execution = (state: string, more: Record<string, unknown> = {}): StubAnswer => ({
  text: JSON.stringify({ eid: 57, workflow: 7, state, startedAt: "2026-12-22T10:00:00Z", operators: [], ...more }),
});

describe("the tools of the Texera MCP Server that an agent is offered", () => {
  test("are tools of the contract: those of a workflow, and those of what the person has", async () => {
    const { tools } = await toolsOf(texera());

    expect(Object.keys(tools).sort()).toEqual([...TEXERA_MCP_TOOLS].sort());
    expect([...TEXERA_MCP_TOOLS]).toEqual([
      "get_workflow",
      "edit_workflow",
      "list_operator_types",
      "get_operator_schemas",
      "execute_workflow",
      "get_execution",
      "read_execution_result",
      "list_operator_executions",
      "get_operator_execution_history",
      "list_versions",
      "list_access",
      "share_resource",
      "unshare_resource",
      "find_user",
      "get_conversation_resources",
      "add_external_resource",
      "list_external_resource_files",
      "read_external_resource_file",
      "list_environments",
      "get_environment_version",
      "create_environment",
    ]);
    // Each says what it is for as the contract does.
    expect(tools.find_user.description).toBe(texeraTools.find(({ name }) => name === "find_user")!.description);
  });

  test("are every tool the server has but two, which the agent's own tools cover", () => {
    const left = texeraTools.map(({ name }) => name).filter(name => !TEXERA_MCP_TOOLS.includes(name));

    expect(left.sort()).toEqual(["get_resource", "search_resources"]);
  });

  test("leave out those of external resources, on a deployment without them", async () => {
    const { tools } = await toolsOf(texera(), undefined, false);

    expect(Object.keys(tools).filter(name => name.includes("external_resource"))).toEqual([]);
    expect(Object.keys(tools)).toHaveLength(TEXERA_MCP_TOOLS.length - 3);
  });

  test("change something, but for those the contract says only read", async () => {
    const { tools, lookups } = await toolsOf(texera());

    expect(Object.keys(tools).filter(name => !lookups.has(name))).toEqual([
      "create_environment",
      "add_external_resource",
      "execute_workflow",
      "edit_workflow",
      "share_resource",
      "unshare_resource",
    ]);
  });
});

describe("a call to the Texera MCP Server", () => {
  test("carries what a request is to carry at that moment: who it is for changes from one call to the next", async () => {
    const server = texera(({ authorization }) => ({ text: `shared by ${authorization}` }));
    let headers: Record<string, string> = {
      Authorization: "Bearer alice",
      "Texera-Agent": "Texera Agent",
      "Texera-Agent-Mode": "manual",
      "Texera-Conversation": "41",
      "Texera-Message": "3",
    };
    const { tools } = await toolsOf(server, () => headers);
    // The tools were listed with what a request carried then: the server lists nothing for a request without a token.
    expect(server.listedBy).toEqual(["Bearer alice"]);

    const shared = { kind: "conversations", rid: 41, uid: 4, privilege: "READ" };
    expect(await call(tools, "share_resource", shared)).toBe("shared by Bearer alice");
    headers = { Authorization: "Bearer bob", "Texera-Conversation": "41" };
    expect(await call(tools, "list_access", { kind: "conversations", rid: 41 })).toBe("shared by Bearer bob");

    expect(server.calls).toEqual([
      {
        name: "share_resource",
        arguments: shared,
        authorization: "Bearer alice",
        agent: "Texera Agent",
        mode: "manual",
        conversation: "41",
        message: "3",
      },
      {
        name: "list_access",
        arguments: { kind: "conversations", rid: 41 },
        authorization: "Bearer bob",
        conversation: "41",
      },
    ]);
  });

  test("that the server refuses is the tool's error, in the server's words", async () => {
    const said = "You need write access to the workflow Screening. (403, forbidden)";
    const { tools } = await toolsOf(texera(() => ({ text: said, isError: true })));

    expect(await call(tools, TOOL_NAME_EDIT_WORKFLOW, { rid: 7, delete: ["op1"] })).toBe(`[ERROR] ${said}`);
  });

  test("answers with what the chat draws from beside the words, of a workflow, an execution and an external resource", async () => {
    // One that has no name of its own is called by its type.
    const operations = [
      { id: "op1", operatorType: "Filter", name: "Adults", reads: {}, results: [] },
      { id: "op2", operatorType: "Limit", reads: {}, results: [] },
    ];
    const called = [
      { id: "op1", name: "Adults" },
      { id: "op2", name: "Limit" },
    ];
    const answers: Record<string, string> = {
      get_workflow: JSON.stringify({ workflow: 7, resources: [], operations }),
      edit_workflow: JSON.stringify({ workflow: 7, version: 12, operations: operations.slice(1), takenOff: [] }),
      get_execution: execution("failed", { error: "Limit: 0 is not allowed" }).text,
      add_external_resource: JSON.stringify({ rid: 40, kind: "external-resource", name: "org/repo" }),
      list_operator_types: JSON.stringify([{ operatorType: "Limit" }]),
    };
    const { tools } = await toolsOf(texera(({ name }) => ({ text: answers[name] })));

    expect(await call(tools, TOOL_NAME_GET_WORKFLOW, { rid: 7 })).toEqual({
      operations: called,
      text: answers.get_workflow,
    });
    expect(await call(tools, TOOL_NAME_EDIT_WORKFLOW, { rid: 7 })).toEqual({
      workflow: { id: 7, version: 12 },
      operations: called.slice(1),
      text: answers.edit_workflow,
    });
    expect(await call(tools, TOOL_NAME_GET_EXECUTION, { rid: 7, eid: 57 })).toEqual({
      execution: { id: 57, state: "failed", error: "Limit: 0 is not allowed" },
      text: answers.get_execution,
    });
    expect(await call(tools, "add_external_resource", { url: "https://github.com/org/repo" })).toEqual({
      resource: { rid: 40, kind: "external-resource", name: "org/repo" },
      text: answers.add_external_resource,
    });
    // The chat draws nothing of the others: they answer with their words alone.
    expect(await call(tools, TOOL_NAME_LIST_OPERATOR_TYPES, {})).toBe(answers.list_operator_types);
  });

  test("answers with a whole workflow, and cuts an execution's rows short after how many there are", async () => {
    const rows = Array.from({ length: 20 }, () => ({ note: "x".repeat(1000) }));
    const result = { result: "op1:output-0", columns: [{ name: "note", type: "string" }], totalRows: 900, rows };
    const code = "y".repeat(20_000);
    const { tools } = await toolsOf(
      texera(({ name }) =>
        name === TOOL_NAME_GET_WORKFLOW
          ? {
              text: JSON.stringify({
                workflow: 7,
                operations: [{ id: "op1", operatorType: "Udf", settings: { code } }],
              }),
            }
          : execution("completed", { result })
      )
    );

    const said = async (name: string, input: unknown) => ((await call(tools, name, input)) as { text: string }).text;
    expect(await said(TOOL_NAME_GET_WORKFLOW, { rid: 7 })).toContain(code);
    const executed = await said(TOOL_NAME_EXECUTE_WORKFLOW, { rid: 7, computingUnit: 4 });
    expect(executed).toContain('"totalRows":900');
    expect(executed).toEndWith("(cut here: the answer was longer. Ask for less at a time.)");
  });
});

describe("execute_workflow, as the agent calls it", () => {
  const input = { rid: 7, computingUnit: 4, result: "op1" };
  /** A server whose execution stands so at each reading, first as it is asked for. */
  const standing = (...states: StubAnswer[]) => texera(() => states.shift() ?? execution("completed"));

  test("answers once the execution is over, however often it has to be read until then", async () => {
    const server = standing(execution("waiting"), execution("waiting"), execution("running"));
    const { tools } = await toolsOf(server);

    const answer = await call(tools, TOOL_NAME_EXECUTE_WORKFLOW, input);

    expect(answer).toEqual({ execution: { id: 57, state: "completed" }, text: execution("completed").text });
    // It is asked for once, and read after that, each time waiting as long as a request may.
    const read = { name: "get_execution", arguments: { rid: 7, eid: 57, waitSeconds: 50 } };
    expect(server.calls).toMatchObject([{ name: "execute_workflow", arguments: input }, read, read, read]);
  });

  test.each(["completed", "failed", "killed", "paused"])("answers at once with one that is %s", async state => {
    const server = standing(execution(state, { error: "declined by Bob" }));
    const { tools } = await toolsOf(server);

    expect(await call(tools, TOOL_NAME_EXECUTE_WORKFLOW, input)).toMatchObject({ execution: { id: 57, state } });
    expect(server.calls).toHaveLength(1);
  });

  test("answers with why it was refused", async () => {
    const { tools } = await toolsOf(texera(() => ({ text: "The workflow has no result op9. (404)", isError: true })));

    expect(await call(tools, TOOL_NAME_EXECUTE_WORKFLOW, input)).toBe("[ERROR] The workflow has no result op9. (404)");
  });

  test("answers with how the execution stood last, where it can not be read any more", async () => {
    const server = standing(execution("running"), {
      text: "The Texera API could not be reached",
      isError: true,
    });
    const { tools } = await toolsOf(server);

    expect(await call(tools, TOOL_NAME_EXECUTE_WORKFLOW, input)).toEqual({
      execution: { id: 57, state: "running" },
      text: execution("running").text,
    });
  });

  test("ends its wait with the answer it is part of, and leaves the execution as it is", async () => {
    const stop = new AbortController();
    const server = texera(async ({ name }) => {
      if (name === TOOL_NAME_GET_EXECUTION) {
        stop.abort(new Error("stopped"));
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      return execution("waiting");
    });
    const { tools } = await toolsOf(server);

    await expect(call(tools, TOOL_NAME_EXECUTE_WORKFLOW, input, stop.signal)).rejects.toThrow("stopped");
    expect(server.calls.map(({ name }) => name)).toEqual(["execute_workflow", "get_execution"]);
  });
});

test("a Texera MCP Server that cannot be reached is an error, which says what that means", async () => {
  const away = texera();
  away.stop();

  await expect(toolsOf(away)).rejects.toThrow(
    "The Texera MCP Server could not be reached, which the agent works on workflows with."
  );
});
