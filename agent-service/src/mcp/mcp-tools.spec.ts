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

const search = {
  name: "search_pubmed",
  description: "Search PubMed for publications",
  inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
};

/** A server with these tools, which answers each call with what `answer` says. */
function server(
  tools: (typeof search)[],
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
