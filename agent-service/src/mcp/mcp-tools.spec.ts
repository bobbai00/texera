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
import {
  loadOutsideTools,
  mcpServersOf,
  mostAnswerChars,
  mostAnswerCharsOf,
  type McpConnection,
  type McpServerConfig,
} from "./mcp-tools";
import { TEXERA_MCP_TOOLS, texeraMcpServer } from "./texera-mcp";
import { StubMcpServer, stubTool } from "../testing/stub-mcp-server";

const search = {
  name: "search_pubmed",
  description: "Search PubMed for publications",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};

/** A server with these tools, which answers each call with what `answer` says. */
function server(
  tools: (typeof search & { annotations?: { readOnlyHint?: boolean } })[],
  answer: (call: { name: string; arguments: Record<string, unknown> }) => { content?: unknown; isError?: boolean }
): McpConnection & { calls: { name: string; arguments: Record<string, unknown> }[] } {
  const calls: { name: string; arguments: Record<string, unknown> }[] = [];
  return {
    calls,
    listTools: async () => ({ tools }),
    callTool: async call => {
      calls.push(call);
      return answer(call);
    },
  };
}

const run = (tool: any, input: unknown) => tool.execute(input, { toolCallId: "c1", messages: [] });

describe("mcpServersOf", () => {
  test("reads the servers a deployment names, each with where it is", () => {
    const setting = '{"biomcp": {"url": "http://bio:23010/bio-mcp", "headers": {"x-api-key": "k"}}, "broken": {}}';

    expect(mcpServersOf(setting)).toEqual({
      biomcp: { url: "http://bio:23010/bio-mcp", headers: { "x-api-key": "k" } },
    });
  });

  test("names none when nothing is set, or what is set cannot be read", () => {
    expect(mcpServersOf(undefined)).toEqual({});
    expect(mcpServersOf("  ")).toEqual({});
    expect(mcpServersOf("not json")).toEqual({});
  });
});

describe("loadOutsideTools", () => {
  const servers: Record<string, McpServerConfig> = {
    biomcp: { url: "http://bio/mcp" },
    other: { url: "http://other/mcp" },
  };

  test("gives the agent each server's tools, and sends a call to the server the tool is of", async () => {
    const bio = server([search], call => ({
      content: [{ type: "text", text: `3 papers on ${String(call.arguments.query)}` }],
    }));
    const other = server([{ ...search, name: "lookup_variant" }], () => ({
      content: [{ type: "text", text: "a variant" }],
    }));

    const outside = await loadOutsideTools(servers, [], async name => (name === "biomcp" ? bio : other));

    expect(outside.serverOf).toEqual({ search_pubmed: "biomcp", lookup_variant: "other" });
    expect(outside.tools.search_pubmed.description).toBe("Search PubMed for publications");
    expect(await run(outside.tools.search_pubmed, { query: "diabetes risk scores" })).toBe(
      "3 papers on diabetes risk scores"
    );
    expect(bio.calls).toEqual([{ name: "search_pubmed", arguments: { query: "diabetes risk scores" } }]);
    expect(other.calls).toEqual([]);
  });

  test("tells a call that failed as the tool's error, whether the server says so or cannot be asked", async () => {
    const refusing = server([search], () => ({ content: [{ type: "text", text: "rate limited" }], isError: true }));
    const away: McpConnection = {
      listTools: async () => ({ tools: [{ ...search, name: "lookup_variant" }] }),
      callTool: async () => {
        throw new Error("the connection closed");
      },
    };

    const outside = await loadOutsideTools(servers, [], async name => (name === "biomcp" ? refusing : away));

    expect(await run(outside.tools.search_pubmed, { query: "x" })).toBe("[ERROR] rate limited");
    expect(await run(outside.tools.lookup_variant, {})).toBe("[ERROR] the connection closed");
  });

  test("cuts an answer of any length where it is made: it stays in the conversation as it is from then on", async () => {
    const long = server([search], () => ({ content: [{ type: "text", text: `papers\n${"x".repeat(9000)}` }] }));
    const short = server([search], () => ({ content: [{ type: "text", text: "x".repeat(mostAnswerChars) }] }));

    const cut = await run((await loadOutsideTools(servers, [], async () => long)).tools.search_pubmed, { query: "x" });
    const whole = await run((await loadOutsideTools(servers, [], async () => short)).tools.search_pubmed, {
      query: "x",
    });

    expect(cut).toBe(
      `papers\n${"x".repeat(mostAnswerChars - 7)}\n… (cut here: the answer was longer. Ask for less at a time.)`
    );
    expect(whole).toBe("x".repeat(mostAnswerChars));
  });

  test("reads a file of a repository further before cutting it, as a step is built from a whole module", async () => {
    const readFile = { ...search, name: "read_external_resource_file" };
    const module = "x".repeat(20_000);
    const huge = "x".repeat(mostAnswerCharsOf.read_external_resource_file! + 1);
    const answering = (text: string) => server([readFile], () => ({ content: [{ type: "text", text }] }));

    const whole = await run(
      (await loadOutsideTools(servers, [], async () => answering(module))).tools.read_external_resource_file,
      { rid: 1, path: "analysis.py" }
    );
    const cut = await run(
      (await loadOutsideTools(servers, [], async () => answering(huge))).tools.read_external_resource_file,
      { rid: 1, path: "analysis.py" }
    );

    expect(whole).toBe(module);
    expect(cut).toEndWith("\n… (cut here: the answer was longer. Ask for less at a time.)");
    expect(cut.length).toBeLessThan(huge.length + 100);
  });

  test("knows which tools only look something up: the ones their server says change nothing", async () => {
    const marked = server(
      [
        { ...search, annotations: { readOnlyHint: true } },
        { ...search, name: "save_search", annotations: { readOnlyHint: false } },
        // A tool its server says nothing of is taken to change something.
        { ...search, name: "lookup_variant" },
      ],
      () => ({ content: [] })
    );

    const outside = await loadOutsideTools({ biomcp: { url: "http://bio/mcp" } }, [], async () => marked);

    expect(Object.keys(outside.tools)).toEqual(["search_pubmed", "save_search", "lookup_variant"]);
    expect([...outside.lookups]).toEqual(["search_pubmed"]);
  });

  test("leaves out a server that cannot be reached, and says which, so that the agent works without it", async () => {
    const bio = server([search], () => ({ content: "found" }));

    const outside = await loadOutsideTools(servers, [], async name => {
      if (name === "other") throw new Error("connection refused");
      return bio;
    });

    expect(Object.keys(outside.tools)).toEqual(["search_pubmed"]);
    expect(outside.unreachable).toEqual(["other"]);
  });

  test("leaves out a tool whose name is taken, by the agent's own or by an earlier server's", async () => {
    const both = server([search, { ...search, name: "read_file" }], () => ({ content: "x" }));

    const outside = await loadOutsideTools(servers, ["read_file"], async () => both);

    expect(Object.keys(outside.tools)).toEqual(["search_pubmed"]);
    expect(outside.serverOf).toEqual({ search_pubmed: "biomcp" });
  });
});

describe("loadOutsideTools, of a server that offers only some of its tools", () => {
  test("gives the agent the tools the server's setting names, and no other the server lists", async () => {
    const all = server([search, { ...search, name: "lookup_variant" }, { ...search, name: "search_genes" }], call => ({
      content: [{ type: "text", text: call.name }],
    }));

    const outside = await loadOutsideTools(
      { biomcp: { url: "http://bio/mcp", only: ["search_genes", "search_pubmed", "not_listed"] } },
      [],
      async () => all
    );

    expect(Object.keys(outside.tools)).toEqual(["search_pubmed", "search_genes"]);
    expect(outside.serverOf).toEqual({ search_pubmed: "biomcp", search_genes: "biomcp" });
    // A name the setting leaves out is not taken: another server's tool of that name is offered.
    const two = await loadOutsideTools(
      { first: { url: "http://first/mcp", only: ["search_pubmed"] }, second: { url: "http://second/mcp" } },
      [],
      async () => all
    );
    expect(two.serverOf).toEqual({ search_pubmed: "first", lookup_variant: "second", search_genes: "second" });
  });

  test("ends its connections when it is closed, once", async () => {
    let closed = 0;
    const connection: McpConnection = {
      ...server([search], () => ({ content: "x" })),
      close: async () => {
        closed++;
      },
    };

    const outside = await loadOutsideTools({ biomcp: { url: "http://bio/mcp" } }, [], async () => connection);
    await outside.close();
    await outside.close();

    expect(closed).toBe(1);
  });
});

describe("the Texera MCP Server, as an agent connects to it", () => {
  /** What the server lists: every tool its contract marks as one. */
  const listed = [
    "add_external_resource",
    "create_environment",
    "find_user",
    "get_conversation_resources",
    "get_environment_version",
    "get_resource",
    "list_access",
    "list_environments",
    "list_external_resource_files",
    "list_versions",
    "read_external_resource_file",
    "search_resources",
    "share_resource",
    "unshare_resource",
  ];
  const stubs: StubMcpServer[] = [];
  const stub = (...more: ConstructorParameters<typeof StubMcpServer>) => {
    const made = new StubMcpServer(...more);
    stubs.push(made);
    return made;
  };
  afterEach(() => {
    for (const each of stubs.splice(0)) each.stop();
  });

  test("offers its twelve tools, and neither search_resources nor get_resource, which the agent's own tools cover", async () => {
    const texera = stub(listed.map(name => stubTool(name)));

    const outside = await loadOutsideTools({
      texera: texeraMcpServer(texera.url, () => ({ Authorization: "Bearer alice" })),
    });

    expect(Object.keys(outside.tools).sort()).toEqual([...TEXERA_MCP_TOOLS].sort());
    expect(Object.keys(outside.tools)).not.toContain("search_resources");
    expect(Object.keys(outside.tools)).not.toContain("get_resource");
    expect(TEXERA_MCP_TOOLS).toEqual([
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
    expect(outside.tools.find_user.description).toBe("What find_user does.");
    await outside.close();
  });

  test("is told by the server which of its tools change nothing: those are the agent's lookups", async () => {
    // As the server lists them: each with whether it only reads, from the API's contract.
    const reading = new Set(listed.filter(name => !/^(add|create|share|unshare)_/.test(name)));
    const texera = stub(listed.map(name => stubTool(name, undefined, reading.has(name))));

    const outside = await loadOutsideTools({
      texera: texeraMcpServer(texera.url, () => ({ Authorization: "Bearer alice" })),
    });

    expect([...outside.lookups].sort()).toEqual([
      "find_user",
      "get_conversation_resources",
      "get_environment_version",
      "list_access",
      "list_environments",
      "list_external_resource_files",
      "list_versions",
      "read_external_resource_file",
    ]);
    await outside.close();
  });

  test("offers the external resources' three tools, each called as the person for the chat, with its arguments", async () => {
    const texera = stub(
      listed.map(name => stubTool(name)),
      call => ({ text: `${call.name} ${JSON.stringify(call.arguments)}` })
    );

    const outside = await loadOutsideTools({
      texera: texeraMcpServer(texera.url, () => ({ Authorization: "Bearer bob", "Texera-Conversation": "41" })),
    });
    const repository = { url: "https://github.com/brainglobe/brainglobe-utils" };
    const folder = { rid: 21, prefix: "brainglobe_utils/brainmapper/" };
    const file = { rid: 21, path: "brainglobe_utils/brainmapper/analysis.py" };

    expect(await run(outside.tools.add_external_resource, repository)).toBe(
      `add_external_resource ${JSON.stringify(repository)}`
    );
    await run(outside.tools.list_external_resource_files, folder);
    await run(outside.tools.read_external_resource_file, file);

    expect(texera.calls).toEqual([
      { name: "add_external_resource", arguments: repository, authorization: "Bearer bob", conversation: "41" },
      { name: "list_external_resource_files", arguments: folder, authorization: "Bearer bob", conversation: "41" },
      { name: "read_external_resource_file", arguments: file, authorization: "Bearer bob", conversation: "41" },
    ]);
    await outside.close();
  });

  test("sends each request with what it is to carry at that moment: the token changes from one call to the next", async () => {
    const texera = stub(
      listed.map(name => stubTool(name)),
      call => ({ text: `shared by ${call.authorization}` })
    );
    let carried: Record<string, string> = { Authorization: "Bearer alice", "Texera-Conversation": "41" };

    const outside = await loadOutsideTools({ texera: texeraMcpServer(texera.url, () => carried) });
    // The tools were listed with what a request carried then: the server lists nothing for a request without a token.
    expect(texera.listedBy).toEqual(["Bearer alice"]);

    const shared = { kind: "conversations", rid: 41, uid: 4, privilege: "READ" };
    expect(await run(outside.tools.share_resource, shared)).toBe("shared by Bearer alice");
    carried = { Authorization: "Bearer bob", "Texera-Conversation": "41" };
    expect(await run(outside.tools.list_access, { kind: "conversations", rid: 41 })).toBe("shared by Bearer bob");
    carried = { Authorization: "Bearer bob" };
    await run(outside.tools.find_user, { email: "carol@example.com" });

    expect(texera.calls).toEqual([
      { name: "share_resource", arguments: shared, authorization: "Bearer alice", conversation: "41" },
      {
        name: "list_access",
        arguments: { kind: "conversations", rid: 41 },
        authorization: "Bearer bob",
        conversation: "41",
      },
      { name: "find_user", arguments: { email: "carol@example.com" }, authorization: "Bearer bob" },
    ]);
    await outside.close();
  });

  test("tells a call the server refuses as the tool's error, in the server's words", async () => {
    const texera = stub([stubTool("share_resource")], () => ({
      text: "You need write access to the conversation Screening. (403, forbidden)",
      isError: true,
    }));

    const outside = await loadOutsideTools({
      texera: texeraMcpServer(texera.url, () => ({ Authorization: "Bearer bob" })),
    });

    expect(
      await run(outside.tools.share_resource, { kind: "conversations", rid: 41, uid: 9, privilege: "WRITE" })
    ).toBe("[ERROR] You need write access to the conversation Screening. (403, forbidden)");
    await outside.close();
  });

  test("is left out, as a server that cannot be reached is, when a request carries no token", async () => {
    const texera = stub(listed.map(name => stubTool(name)));

    const outside = await loadOutsideTools({ texera: texeraMcpServer(texera.url, () => ({})) });

    expect(outside.tools).toEqual({});
    expect(outside.unreachable).toEqual(["texera"]);
    expect(texera.refused).toContain(401);
  });

  test("is reached with fixed headers too, as a server from outside is", async () => {
    const other = stub([stubTool("search_pubmed")], call => ({ text: `asked with ${call.authorization}` }));

    const outside = await loadOutsideTools({ biomcp: { url: other.url, headers: { Authorization: "Bearer key" } } });

    expect(await run(outside.tools.search_pubmed, { query: "x" })).toBe("asked with Bearer key");
    await outside.close();
  });
});
