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

import { describe, expect, test } from "bun:test";
import { loadOutsideTools, mcpServersOf, mostAnswerChars, type McpConnection, type McpServerConfig } from "./mcp-tools";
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

  test("reads an answer further before cutting it, of a tool whose answers are of use whole", async () => {
    const readFile = { ...search, name: "read_file_of_repository" };
    const answered = async (text: string) => {
      const connection = server([readFile], () => ({ content: [{ type: "text", text }] }));
      const config = { biomcp: { url: "http://bio/mcp", whole: ["read_file_of_repository"] } };
      const { tools } = await loadOutsideTools(config, [], async () => connection);
      return String(await run(tools.read_file_of_repository, { path: "analysis.py" }));
    };

    const module = "x".repeat(mostAnswerChars * 3);
    expect(await answered(module)).toBe(module);
    const huge = "x".repeat(mostAnswerChars * 10);
    const cut = await answered(huge);
    expect(cut).toEndWith("\n… (cut here: the answer was longer. Ask for less at a time.)");
    expect(cut.length).toBeLessThan(huge.length);
  });

  test("keeps what the chat draws from beside the words, for a tool whose setting says what that is", async () => {
    const saved = { ...search, name: "save_search" };
    const answers = ['{"id": 7, "papers": ["one", "two"]}', "Saved.", '{"id": 7}'];
    const connection = server([saved], () => {
      const text = answers.shift();
      return { content: [{ type: "text", text }], isError: answers.length === 0 };
    });
    const drawn = { save_search: ({ id }: { id: number }) => ({ search: { id } }) };
    const { tools } = await loadOutsideTools({ biomcp: { url: "http://bio/mcp", drawn } }, [], async () => connection);

    const output = await run(tools.save_search, {});
    expect(output).toEqual({ search: { id: 7 }, text: '{"id": 7, "papers": ["one", "two"]}' });
    // The model reads the words alone.
    const { toModelOutput } = tools.save_search as unknown as { toModelOutput: (given: object) => unknown };
    expect(toModelOutput({ toolCallId: "c1", input: {}, output })).toEqual({
      type: "text",
      value: '{"id": 7, "papers": ["one", "two"]}',
    });
    // An answer that is no JSON, and one of a call that failed, have nothing to draw.
    expect(await run(tools.save_search, {})).toBe("Saved.");
    expect(await run(tools.save_search, {})).toBe('[ERROR] {"id": 7}');
  });

  test("ends a call with the answer it is part of, once that is stopped", async () => {
    const stop = new AbortController();
    let ended: AbortSignal | undefined;
    const slow: McpConnection = {
      listTools: async () => ({ tools: [search] }),
      callTool: async (_call, signal) => {
        ended = signal;
        stop.abort(new Error("stopped"));
        throw new Error("the request was cancelled");
      },
    };
    const { tools } = await loadOutsideTools({ biomcp: { url: "http://bio/mcp" } }, [], async () => slow);

    const call = tools.search_pubmed.execute!(
      {},
      { toolCallId: "c1", messages: [], abortSignal: stop.signal, context: {} }
    );

    await expect(call).rejects.toThrow("stopped");
    expect(ended).toBe(stop.signal);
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

describe("loadOutsideTools, of a server on the network", () => {
  test("is reached with fixed headers, such as its key", async () => {
    const other = new StubMcpServer([stubTool("search_pubmed")], call => ({
      text: `asked with ${call.authorization}`,
    }));
    try {
      const outside = await loadOutsideTools({ biomcp: { url: other.url, headers: { Authorization: "Bearer key" } } });

      expect(await run(outside.tools.search_pubmed, { query: "x" })).toBe("asked with Bearer key");
      await outside.close();
    } finally {
      other.stop();
    }
  });
});
