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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ContractError, readTables, writeTables } from "./generate-tables.ts";

type Tree = Record<string, any>;

const rid = {
  name: "rid",
  in: "path",
  required: true,
  description: "The rid.",
  schema: { $ref: "#/components/schemas/Rid" },
};
const kind = { name: "kind", in: "path", required: true, schema: { $ref: "#/components/schemas/KindPlural" } };

function operation(operationId: string, permission: string, more: Tree = {}): Tree {
  return { operationId, "x-texera-permission": permission, ...more };
}

/** A small contract that is in order: two kinds, the generic routes, and a kind's own path that has every method. */
function contract(): Tree {
  return {
    paths: {
      "/v1/{kind}/{rid}": {
        get: operation("getThingOfKind", "read", { parameters: [kind, rid] }),
        delete: operation("deleteThingOfKind", "own", { parameters: [kind, rid] }),
      },
      "/v1/gadgets/{rid}": {
        get: operation("getGadget", "read", { parameters: [rid] }),
        delete: operation("deleteGadget", "own", { parameters: [rid] }),
      },
      "/v1/things": { get: operation("searchThings", "list") },
    },
    components: {
      schemas: {
        Rid: { type: "integer", format: "int32", description: "The id of a thing." },
        ThingKind: {
          type: "string",
          enum: ["gadget", "widget"],
          "x-texera-kind": [
            { kind: "gadget", plural: "gadgets", versioned: true },
            { kind: "widget", plural: "widgets", versioned: false },
          ],
        },
        KindPlural: { type: "string", enum: ["gadgets", "widgets"] },
      },
    },
  };
}

function refusal(document: Tree): string {
  try {
    readTables(document as never);
  } catch (error) {
    expect(error).toBeInstanceOf(ContractError);
    return (error as Error).message;
  }
  throw new Error("the contract was not refused");
}

describe("the Texera API contract", () => {
  test("passes every check, and its tools are in order", async () => {
    const text = await readFile(new URL("../gen/openapi/texera.openapi.yaml", import.meta.url), "utf8");
    const { routes, kinds, tools } = readTables(Bun.YAML.parse(text) as never);

    expect(routes.length).toBeGreaterThan(0);
    expect(kinds.map(entry => entry.kind)).toContain("conversation");
    expect(tools.map(tool => tool.name)).toEqual(tools.map(tool => tool.name).sort());
    for (const tool of tools) expect(tool.name).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
  });
});

describe("the kinds", () => {
  test("are read from the list on the enum of kinds", () => {
    expect(readTables(contract() as never).kinds).toEqual([
      { kind: "gadget", plural: "gadgets", versioned: true },
      { kind: "widget", plural: "widgets", versioned: false },
    ]);
  });

  test("must name every member of the enum of kinds, once", () => {
    const missing = contract();
    missing.components.schemas.ThingKind.enum.push("gizmo");
    expect(refusal(missing)).toContain("not in the table: gizmo");

    const twice = contract();
    twice.components.schemas.ThingKind["x-texera-kind"].push({ kind: "widget", plural: "widgets", versioned: false });
    expect(refusal(twice)).toContain("listed twice: widget");
  });

  test("must name every plural of KindPlural, and no other", () => {
    const unknown = contract();
    unknown.components.schemas.ThingKind["x-texera-kind"][1].plural = "widgetz";
    const message = refusal(unknown);
    expect(message).toContain("not in the table: widgets");
    expect(message).toContain("not in the enum: widgetz");
  });

  test("must each say whether they are versioned", () => {
    const silent = contract();
    delete silent.components.schemas.ThingKind["x-texera-kind"][0].versioned;
    expect(refusal(silent)).toContain("x-texera-kind of gadget must say whether it is versioned");
  });
});

describe("an operation", () => {
  test("needs an id in camelCase that no other operation has", () => {
    const nameless = contract();
    delete nameless.paths["/v1/things"].get.operationId;
    expect(refusal(nameless)).toBe("GET /v1/things: an operation needs an @operationId");

    const snake = contract();
    snake.paths["/v1/things"].get.operationId = "search_things";
    expect(refusal(snake)).toContain("must be camelCase");

    const twice = contract();
    twice.paths["/v1/things"].get.operationId = "getGadget";
    expect(refusal(twice)).toBe("the operationId getGadget is used twice: GET /v1/gadgets/{rid} and GET /v1/things");
  });

  test("needs one of the permissions", () => {
    const none = contract();
    delete none.paths["/v1/things"].get["x-texera-permission"];
    expect(refusal(none)).toContain("GET /v1/things: x-texera-permission must be one of list, read, write, own, self");

    const unknown = contract();
    unknown.paths["/v1/things"].get["x-texera-permission"] = "admin";
    expect(refusal(unknown)).toContain("x-texera-permission must be one of");
  });
});

describe("a literal path with the shape of a generic one", () => {
  test("is refused when it lacks a method the generic one has", () => {
    const partial = contract();
    delete partial.paths["/v1/gadgets/{rid}"].delete;

    expect(refusal(partial)).toBe(
      "/v1/gadgets/{rid} hides /v1/{kind}/{rid} from DELETE: a server picks the literal path and does not fall back, " +
        "so declare that method on /v1/gadgets/{rid} too"
    );
  });

  test("may have methods the generic one lacks", () => {
    const more = contract();
    more.paths["/v1/gadgets/{rid}"].patch = operation("updateGadget", "write", { parameters: [rid] });

    expect(readTables(more as never).routes).toHaveLength(6);
  });

  test("hides nothing when its word is no value of the generic path's parameter", () => {
    const apart = contract();
    // "people" is not a kind, and "me" is not a number: neither request can be meant for the generic path.
    apart.paths["/v1/people/{rid}"] = { get: operation("getPerson", "self", { parameters: [rid] }) };
    apart.paths["/v1/gadgets/me"] = { get: operation("getMyGadget", "self") };

    expect(readTables(apart as never).routes).toHaveLength(7);
  });

  test("is checked against a parameter of any word when the parameter is plain text", () => {
    const loose = contract();
    loose.paths["/v1/{kind}/{rid}"].get.parameters = [
      { name: "kind", in: "path", required: true, schema: { type: "string" } },
      rid,
    ];
    loose.paths["/v1/people/{rid}"] = { get: operation("getPerson", "self", { parameters: [rid] }) };

    expect(refusal(loose)).toContain("/v1/people/{rid} hides /v1/{kind}/{rid} from DELETE");
  });
});

describe("a tool", () => {
  function withTool(mcp: Tree, more: Tree = {}): Tree {
    const document = contract();
    document.paths["/v1/things"].get = operation("searchThings", "list", { "x-mcp": mcp, ...more });
    return document;
  }
  const mcp = { tool: "search_things", description: "Search the things.", readOnlyHint: true };

  test("is read with its hints, the operation it calls and where that is", () => {
    const tools = readTables(withTool({ ...mcp, idempotentHint: true }) as never).tools;

    expect(tools).toEqual([
      {
        name: "search_things",
        description: "Search the things.",
        readOnly: true,
        idempotent: true,
        operationId: "searchThings",
        method: "GET",
        path: "/v1/things",
        pathParams: [],
        queryParams: [],
        bodyParams: [],
        inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
      },
    ]);
  });

  test("needs a name in snake_case, a description and readOnlyHint", () => {
    expect(refusal(withTool({ ...mcp, tool: "searchThings" }))).toContain("x-mcp needs a tool name in snake_case");
    expect(refusal(withTool({ ...mcp, description: " " }))).toBe("search_things: x-mcp needs a description");
    expect(refusal(withTool({ tool: "search_things", description: "Search." }))).toContain("must say readOnlyHint");
    expect(refusal(withTool({ ...mcp, destructiveHint: "no" }))).toContain("destructiveHint must be true or false");
  });

  test("that only reads must be a GET", () => {
    const document = contract();
    document.paths["/v1/gadgets/{rid}"].delete["x-mcp"] = {
      tool: "drop_gadget",
      description: "Drop it.",
      readOnlyHint: true,
    };

    expect(refusal(document)).toBe("drop_gadget: a read-only tool must be a GET, not DELETE /v1/gadgets/{rid}");
  });

  test("has a name no other tool has", () => {
    const document = withTool(mcp);
    document.paths["/v1/gadgets/{rid}"].get["x-mcp"] = mcp;

    expect(refusal(document)).toBe("the tool search_things is defined twice: GET /v1/gadgets/{rid} and GET /v1/things");
  });

  test("takes the path, the query and the body's properties as one flat set of arguments", () => {
    const document = contract();
    document.components.schemas.Level = { type: "string", enum: ["LOW", "HIGH"], description: "How much." };
    document.components.schemas.Part = {
      type: "object",
      required: ["name"],
      properties: { name: { type: "string" }, weight: { type: "number", format: "double" } },
    };
    document.components.schemas.Change = {
      type: "object",
      required: ["level"],
      properties: {
        level: { allOf: [{ $ref: "#/components/schemas/Level" }], description: "The level to set." },
        plain: { $ref: "#/components/schemas/Level" },
        parts: { type: "array", items: { $ref: "#/components/schemas/Part" } },
        notes: { type: "object", additionalProperties: {}, description: "Anything." },
        when: { type: "string", format: "date-time" },
        maybe: { type: "string", nullable: true },
      },
    };
    document.components.parameters = {
      "Paging.limit": {
        name: "limit",
        in: "query",
        required: false,
        description: "The most.",
        schema: { type: "integer", format: "int32" },
      },
      Context: {
        name: "Texera-Conversation",
        in: "header",
        required: false,
        schema: { $ref: "#/components/schemas/Rid" },
      },
    };
    document.paths["/v1/{kind}/{rid}"].patch = operation("changeThing", "write", {
      parameters: [
        rid,
        kind,
        { name: "dry", in: "query", required: true, schema: { type: "boolean" } },
        { $ref: "#/components/parameters/Paging.limit" },
        { $ref: "#/components/parameters/Context" },
      ],
      requestBody: {
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/Change" } } },
      },
      "x-mcp": { tool: "change_thing", description: "Change a thing.", readOnlyHint: false, destructiveHint: false },
    });
    document.paths["/v1/gadgets/{rid}"].patch = operation("changeGadget", "write", { parameters: [rid] });

    const [tool] = readTables(document as never).tools;

    expect(tool).toMatchObject({ name: "change_thing", readOnly: false, destructive: false, method: "PATCH" });
    // The path's parameters in the path's order, whatever the order they are declared in; the header is no argument.
    expect(tool!.pathParams).toEqual(["kind", "rid"]);
    expect(tool!.queryParams).toEqual(["dry", "limit"]);
    expect(tool!.bodyParams).toEqual(["level", "plain", "parts", "notes", "when", "maybe"]);
    expect(tool!.inputSchema).toEqual({
      type: "object",
      properties: {
        kind: { type: "string", enum: ["gadgets", "widgets"] },
        // A parameter's own description comes before its type's, and a number's width is left out.
        rid: { type: "integer", description: "The rid." },
        dry: { type: "boolean" },
        limit: { type: "integer", description: "The most." },
        level: { type: "string", enum: ["LOW", "HIGH"], description: "The level to set." },
        plain: { type: "string", enum: ["LOW", "HIGH"], description: "How much." },
        parts: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, weight: { type: "number" } },
            required: ["name"],
          },
        },
        notes: { type: "object", additionalProperties: {}, description: "Anything." },
        when: { type: "string", format: "date-time" },
        maybe: { type: ["string", "null"] },
      },
      required: ["kind", "rid", "dry", "level"],
      additionalProperties: false,
    });
  });

  test("merges a body that extends another model", () => {
    const document = contract();
    document.components.schemas.Base = { type: "object", required: ["name"], properties: { name: { type: "string" } } };
    document.components.schemas.Extended = {
      type: "object",
      required: ["size"],
      properties: { size: { type: "integer", format: "int32" } },
      allOf: [{ $ref: "#/components/schemas/Base" }],
    };
    document.paths["/v1/things"].post = operation("makeThing", "self", {
      requestBody: {
        required: true,
        content: { "application/json": { schema: { $ref: "#/components/schemas/Extended" } } },
      },
      "x-mcp": { tool: "make_thing", description: "Make a thing.", readOnlyHint: false },
    });

    const [tool] = readTables(document as never).tools;

    expect(tool!.bodyParams).toEqual(["name", "size"]);
    expect(tool!.inputSchema.required).toEqual(["name", "size"]);
  });

  test("cannot have one argument in two places, a body that is no model, or a model that holds itself", () => {
    const body = (schema: Tree) => ({
      requestBody: { required: true, content: { "application/json": { schema } } },
      "x-mcp": { tool: "make_thing", description: "Make a thing.", readOnlyHint: false },
    });
    const make = (schema: Tree, schemas: Tree = {}): Tree => {
      const document = contract();
      Object.assign(document.components.schemas, schemas);
      document.paths["/v1/gadgets/{rid}"].put = operation("makeThing", "write", { parameters: [rid], ...body(schema) });
      return document;
    };

    expect(refusal(make({ type: "object", properties: { rid: { type: "integer" } } }))).toBe(
      "make_thing: the argument rid is in more than one of the path, the query and the body"
    );
    expect(refusal(make({ type: "array", items: { type: "string" } }))).toContain(
      "a tool's body must be a model with named properties"
    );
    expect(refusal(make({ type: "object", additionalProperties: {} }))).toContain(
      "a tool's body must be a model with named properties"
    );
    expect(
      refusal(
        make(
          { $ref: "#/components/schemas/Node" },
          { Node: { type: "object", properties: { next: { $ref: "#/components/schemas/Node" } } } }
        )
      )
    ).toContain("Node holds itself");
  });
});

describe("the tables", () => {
  test("are written as the four generated files", async () => {
    const root = await mkdtemp(join(tmpdir(), "texera-tables-"));
    try {
      const document = contract();
      document.paths["/v1/things"].get["x-mcp"] = {
        tool: "search_things",
        description: 'Search "things".',
        readOnlyHint: true,
      };
      const spec = join(root, "contract.json");
      // JSON is YAML too.
      await writeFile(spec, JSON.stringify(document));

      expect(await writeTables({ spec, root })).toEqual({ kinds: 2, tools: 1, operations: 5 });

      const java = join(root, "resource-catalog-service/src/gen/java/org/apache/texera/catalog/api");
      const permissions = await readFile(join(java, "Permissions.java"), "utf8");
      expect(permissions).toStartWith("// Generated from the Texera API contract (api/)");
      expect(permissions).toContain("package org.apache.texera.catalog.api;");
      expect(permissions).toContain('byOperation.put("deleteGadget", Permission.OWN);');
      expect(permissions).toContain('byRoute.put("DELETE /v1/{kind}/{rid}", Permission.OWN);');
      expect(permissions).toContain('byRoute.put("GET /v1/things", Permission.LIST);');

      const kinds = await readFile(join(java, "Kinds.java"), "utf8");
      expect(kinds).toContain('new Kind(ResourceKind.fromValue("gadget"), KindPlural.fromValue("gadgets"), true)');
      expect(kinds).toContain('new Kind(ResourceKind.fromValue("widget"), KindPlural.fromValue("widgets"), false)');

      const reactKinds = await readFile(join(root, "frontend-react/src/components/resource/gen/kinds.gen.ts"), "utf8");
      expect(reactKinds).toContain('{ kind: "gadget", plural: "gadgets", versioned: true },');

      const tools = (await import(join(root, "mcp-service/src/gen/tools.gen.ts"))) as { TOOLS: Tree[] };
      expect(tools.TOOLS).toHaveLength(1);
      expect(tools.TOOLS[0]).toMatchObject({
        name: "search_things",
        description: 'Search "things".',
        path: "/v1/things",
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
