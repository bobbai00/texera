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

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Implementation } from "@modelcontextprotocol/sdk/types.js";
import { TOOLS } from "./gen/tools.gen";
import { createFetchHandler } from "./index";

/** A request the stand-in for the Texera API received. */
interface Asked {
  method: string;
  path: string;
  /** What the address says after its path, as it was sent. */
  search: string;
  query: Record<string, string>;
  headers: Headers;
  /** The JSON body, or undefined when the request had none. */
  body: unknown;
}

// A stand-in for the Texera API: it keeps what it was asked, and answers what the test tells it to.
let asked: Asked[] = [];
let answer: () => Response = () => Response.json({});

const api = Bun.serve({
  port: 0,
  fetch: async request => {
    const url = new URL(request.url);
    const text = await request.text();
    asked.push({
      method: request.method,
      path: url.pathname,
      search: url.search,
      query: Object.fromEntries(url.searchParams),
      headers: request.headers,
      body: text === "" ? undefined : JSON.parse(text),
    });
    return answer();
  },
});

// The API's endpoint ends in a slash here, as a setting may: the paths must come out the same.
const service = Bun.serve({
  port: 0,
  fetch: createFetchHandler({ apiEndpoint: `http://localhost:${api.port}/api/`, mcpPath: "/mcp" }),
});
const mcpUrl = `http://localhost:${service.port}/mcp`;

const clients: Client[] = [];

/** An MCP client of the server whose every request carries these headers, as an agent's does. */
async function connect(
  headers: Record<string, string> = { Authorization: "Bearer token-of-bob" },
  clientInfo: Implementation = { name: "mcp-service-test", version: "0.1.0" }
): Promise<Client> {
  const client = new Client(clientInfo, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(mcpUrl), { requestInit: { headers } }));
  clients.push(client);
  return client;
}

/** The text of a tool's result, and whether it is an error. */
async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>
): Promise<{ text: string; isError: boolean }> {
  const result = await client.callTool({ name, arguments: args });
  const content = result.content as { type: string; text: string }[];
  expect(content).toHaveLength(1);
  expect(content[0]!.type).toBe("text");
  return { text: content[0]!.text, isError: result.isError === true };
}

function rpc(method: string, headers: Record<string, string>): Promise<Response> {
  return fetch(mcpUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} }),
  });
}

beforeEach(() => {
  asked = [];
  answer = () => Response.json({});
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close()));
});

afterAll(() => {
  service.stop(true);
  api.stop(true);
});

describe("the tools the server lists", () => {
  test("are exactly the generated table's, with their descriptions, arguments and hints", async () => {
    const client = await connect();
    const { tools } = await client.listTools();

    expect(tools.map(tool => tool.name)).toEqual(TOOLS.map(tool => tool.name));
    expect(tools.length).toBeGreaterThan(0);
    for (const tool of TOOLS) {
      const listed = tools.find(candidate => candidate.name === tool.name)!;
      expect(listed.description).toBe(tool.description);
      expect(listed.inputSchema).toEqual(tool.inputSchema);
      expect(listed.annotations?.readOnlyHint).toBe(tool.readOnly);
      expect(listed.annotations?.destructiveHint).toBe(tool.destructive);
      expect(listed.annotations?.idempotentHint).toBe(tool.idempotent);
      expect(listed.annotations?.openWorldHint).toBe(false);
    }
    // Listing asks nothing of the Texera API.
    expect(asked).toHaveLength(0);
  });

  test("each say where every one of their arguments goes", () => {
    for (const tool of TOOLS) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
      const placed = [...tool.pathParams, ...tool.queryParams, ...tool.bodyParams];
      expect([...placed].sort()).toEqual(Object.keys(tool.inputSchema.properties).sort());
      expect(new Set(placed).size).toBe(placed.length);
      expect(tool.pathParams).toEqual([...tool.path.matchAll(/\{([^}]+)\}/g)].map(match => match[1]!));
      for (const name of tool.pathParams) expect(tool.inputSchema.required).toContain(name);
      if (tool.readOnly) expect(tool.method).toBe("GET");
    }
  });
});

describe("a tool call", () => {
  test("puts a path argument into the path", async () => {
    const client = await connect();
    await call(client, "get_resource", { rid: 7 });

    expect(asked).toHaveLength(1);
    expect(asked[0]!.method).toBe("GET");
    expect(asked[0]!.path).toBe("/api/v1/resources/7");
    expect(asked[0]!.query).toEqual({});
    expect(asked[0]!.body).toBeUndefined();
    expect(asked[0]!.headers.get("content-type")).toBeNull();
  });

  test("keeps a path argument in its own place in the path, whatever it holds", async () => {
    const client = await connect();
    await call(client, "get_resource", { rid: "7/../../users/me?x=1" });

    expect(asked).toHaveLength(1);
    expect(asked[0]!.path).toBe("/api/v1/resources/7%2F..%2F..%2Fusers%2Fme%3Fx%3D1");
    expect(asked[0]!.query).toEqual({});
  });

  test("puts query arguments into the query, and leaves out the ones not given", async () => {
    const client = await connect();
    await call(client, "search_resources", { q: "brain imaging & more", kind: "dataset", shared: true, limit: 5 });

    expect(asked).toHaveLength(1);
    expect(asked[0]!.method).toBe("GET");
    expect(asked[0]!.path).toBe("/api/v1/resources");
    expect(asked[0]!.query).toEqual({ q: "brain imaging & more", kind: "dataset", shared: "true", limit: "5" });
    expect(asked[0]!.body).toBeUndefined();
  });

  test("puts body arguments into the JSON body, beside the path arguments", async () => {
    const client = await connect();
    await call(client, "share_resource", { kind: "computing-units", rid: 7, uid: 3, privilege: "WRITE" });

    expect(asked).toHaveLength(1);
    expect(asked[0]!.method).toBe("PUT");
    expect(asked[0]!.path).toBe("/api/v1/computing-units/7/access/3");
    expect(asked[0]!.query).toEqual({});
    expect(asked[0]!.body).toEqual({ privilege: "WRITE" });
    expect(asked[0]!.headers.get("content-type")).toBe("application/json");
  });

  test("makes the request the table says for every tool", async () => {
    const client = await connect();
    // One value for each argument a tool may have: a path's kind is a plural, a query's kind is not.
    const values: Record<string, unknown> = {
      rid: 7,
      uid: 3,
      vno: 2,
      q: "iris",
      email: "bob@example.org",
      privilege: "READ",
      url: "https://github.com/brainglobe/brainglobe-utils",
      path: "brainglobe_utils/brainmapper/analysis.py",
      name: "nlp",
      requirements: ["nltk==3.9.1"],
      computingUnit: 9,
      eid: 4,
      operatorId: "Limit-operator-1",
      result: "Limit-operator-1:output-0",
      operatorTypes: ["Limit"],
    };

    for (const tool of TOOLS) {
      asked = [];
      const args: Record<string, unknown> = {};
      for (const name of tool.inputSchema.required) {
        args[name] = name === "kind" ? (tool.pathParams.includes("kind") ? "datasets" : "dataset") : values[name];
        expect(args[name]).toBeDefined();
      }
      await call(client, tool.name, args);

      const path = tool.path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(String(args[name])));
      expect(asked).toHaveLength(1);
      expect(asked[0]!.method).toBe(tool.method);
      expect(asked[0]!.path).toBe(`/api${path}`);
    }
  });

  test("puts each of a list into the query by itself", async () => {
    const client = await connect();
    await call(client, "get_operator_schemas", { operatorTypes: ["Limit", "Sort"] });

    expect(asked[0]!.search).toBe("?operatorTypes=Limit&operatorTypes=Sort");
  });

  test("goes to the API with what the caller's headers say of who calls and what for, unchanged", async () => {
    const said = {
      authorization: "Bearer token-of-bob",
      "texera-agent": "Texera Agent",
      "texera-agent-mode": "auto",
      "texera-conversation": "12",
      "texera-message": "4",
    };
    const client = await connect({ ...said, "x-other": "kept here" });
    await call(client, "get_resource", { rid: 7 });

    expect(asked[0]!.headers.toJSON()).toMatchObject(said);
    expect(asked[0]!.headers.get("x-other")).toBeNull();
  });

  test("carries no Texera-Conversation header when the caller sent none", async () => {
    const client = await connect({ Authorization: "Bearer token-of-bob" });
    await call(client, "get_resource", { rid: 7 });

    expect(asked[0]!.headers.get("authorization")).toBe("Bearer token-of-bob");
    expect(asked[0]!.headers.get("texera-conversation")).toBeNull();
  });

  test("is each caller's own: nothing of one caller reaches another's call", async () => {
    const bob = await connect({ Authorization: "Bearer token-of-bob", "Texera-Conversation": "12" });
    const alice = await connect({ Authorization: "Bearer token-of-alice" });
    await call(bob, "get_resource", { rid: 1 });
    await call(alice, "get_resource", { rid: 2 });
    await call(bob, "get_resource", { rid: 3 });

    expect(
      asked.map(request => [
        request.path,
        request.headers.get("authorization"),
        request.headers.get("texera-conversation"),
      ])
    ).toEqual([
      ["/api/v1/resources/1", "Bearer token-of-bob", "12"],
      ["/api/v1/resources/2", "Bearer token-of-alice", null],
      ["/api/v1/resources/3", "Bearer token-of-bob", "12"],
    ]);
  });

  test("goes to the API with the name of the agent's client, where no header names the agent", async () => {
    const named = async (clientInfo: Implementation) => {
      asked = [];
      await call(await connect(undefined, clientInfo), "get_resource", { rid: 7 });
      return asked[0]!.headers.get("texera-agent");
    };

    expect(await named({ name: "claude-code", title: "Claude Code", version: "2.1.0" })).toBe("Claude Code");
    expect(await named({ name: "cursor", version: "1.0.0" })).toBe("cursor");
    // A header holds printable ASCII alone.
    expect(await named({ name: "Caf\u00e9 \u2728 agent\n", version: "1.0.0" })).toBe("Cafe  agent");
    expect(await named({ name: "\u5de5\u4f5c\u6d41", version: "1.0.0" })).toBe("MCP client");
  });

  test("answers with what the API answered", async () => {
    const resource = { rid: 7, kind: "dataset", name: "Iris", accessLevel: "READ" };
    answer = () => Response.json(resource);
    const client = await connect();
    const result = await call(client, "get_resource", { rid: 7 });

    expect(result.isError).toBe(false);
    expect(JSON.parse(result.text)).toEqual(resource);
  });

  test("answers that it is done when the API answers with no content", async () => {
    answer = () => new Response(null, { status: 204 });
    const client = await connect();
    const result = await call(client, "unshare_resource", { kind: "datasets", rid: 7, uid: 3 });

    expect(asked[0]!.method).toBe("DELETE");
    expect(asked[0]!.path).toBe("/api/v1/datasets/7/access/3");
    expect(result).toEqual({ text: "Done.", isError: false });
  });
});

describe("a tool call the API refuses", () => {
  test("is a tool error that carries the API's message, its status and its code", async () => {
    answer = () => Response.json({ code: "not_found", message: "No resource has the rid 7." }, { status: 404 });
    const client = await connect();
    const result = await call(client, "get_resource", { rid: 7 });

    expect(result).toEqual({ text: "No resource has the rid 7. (404, not_found)", isError: true });
  });

  test("carries the message of an error in Dropwizard's own shape, without repeating the status", async () => {
    answer = () => Response.json({ code: 403, message: "User is not authorized." }, { status: 403 });
    const client = await connect();
    const result = await call(client, "share_resource", { kind: "datasets", rid: 7, uid: 3, privilege: "READ" });

    expect(result).toEqual({ text: "User is not authorized. (403)", isError: true });
  });

  test("carries an error that is plain text", async () => {
    answer = () => new Response("upstream connect error", { status: 502, headers: { "Content-Type": "text/plain" } });
    const client = await connect();
    const result = await call(client, "get_resource", { rid: 7 });

    expect(result).toEqual({ text: "upstream connect error (502)", isError: true });
  });

  test("says the status of an error with nothing in it", async () => {
    answer = () => new Response(null, { status: 500 });
    const client = await connect();
    const result = await call(client, "get_resource", { rid: 7 });

    expect(result).toEqual({ text: "The Texera API answered 500.", isError: true });
  });

  test("is a tool error when the API cannot be reached", async () => {
    const closed = Bun.serve({ port: 0, fetch: () => new Response() });
    const endpoint = `http://localhost:${closed.port}/api`;
    closed.stop(true);
    const alone = Bun.serve({ port: 0, fetch: createFetchHandler({ apiEndpoint: endpoint, mcpPath: "/mcp" }) });
    try {
      const client = new Client({ name: "mcp-service-test", version: "0.1.0" }, { capabilities: {} });
      const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${alone.port}/mcp`), {
        requestInit: { headers: { Authorization: "Bearer token-of-bob" } },
      });
      await client.connect(transport);
      clients.push(client);
      const result = await call(client, "get_resource", { rid: 7 });

      expect(result.isError).toBe(true);
      expect(result.text).toStartWith("The Texera API could not be reached");
    } finally {
      alone.stop(true);
    }
  });
});

describe("a tool call that cannot be made", () => {
  test("without an argument the tool needs asks nothing of the API", async () => {
    const client = await connect();
    const result = await call(client, "share_resource", { kind: "datasets", rid: 7 });

    expect(result).toEqual({ text: "share_resource needs uid, privilege.", isError: true });
    expect(asked).toHaveLength(0);
  });

  test("with an argument the tool does not have asks nothing of the API", async () => {
    const client = await connect();
    const result = await call(client, "get_resource", { rid: 7, owner: "bob" });

    expect(result.isError).toBe(true);
    expect(result.text).toBe("get_resource has no argument owner. Its arguments are: rid.");
    expect(asked).toHaveLength(0);
  });

  test("of a tool that does not exist is refused", async () => {
    const client = await connect();

    await expect(client.callTool({ name: "drop_everything", arguments: {} })).rejects.toThrow(
      "Unknown tool: drop_everything"
    );
    expect(asked).toHaveLength(0);
  });
});

describe("the endpoint", () => {
  test("refuses a request without Authorization, whatever it asks", async () => {
    for (const method of ["initialize", "tools/list", "tools/call"]) {
      const response = await rpc(method, {});
      const body = (await response.json()) as { error: { message: string } };

      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(body.error.message).toContain("no Authorization header");
    }
    await expect(connect({})).rejects.toThrow();
    expect(asked).toHaveLength(0);
  });

  test("answers a request on its own, with no stream and whether or not the client connected before", async () => {
    const response = await rpc("tools/list", { Authorization: "Bearer token-of-bob" });
    const body = (await response.json()) as { result: { tools: { name: string }[] } };

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("mcp-session-id")).toBeNull();
    expect(body.result.tools.map(tool => tool.name)).toEqual(TOOLS.map(tool => tool.name));
  });

  test("answers POST only", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await fetch(mcpUrl, { method, headers: { Authorization: "Bearer token-of-bob" } });

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  test("says that it is healthy and which tools it has, without a token", async () => {
    for (const path of ["/healthcheck", "/health"]) {
      const response = await fetch(`http://localhost:${service.port}${path}`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        status: "ok",
        service: "mcp-service",
        tools: TOOLS.map(tool => tool.name),
      });
    }
  });

  test("has nothing at another path", async () => {
    const response = await fetch(`http://localhost:${service.port}/v1/resources`, {
      headers: { Authorization: "Bearer token-of-bob" },
    });
    const body = (await response.json()) as { error: string };

    expect(response.status).toBe(404);
    expect(body.error).toBe("Not found");
  });
});
