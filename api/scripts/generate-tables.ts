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

// Writes the tables that the contract's three extensions describe, from the OpenAPI document that
// TypeSpec emits:
//
//   x-texera-kind        on the ResourceKind schema: one entry per kind (kind, plural, versioned)
//   x-texera-permission  on every operation: what it asks of the caller
//   x-mcp                on an operation: the MCP tool it is served as
//
// Outputs, from the repository root:
//
//   mcp-service/src/gen/tools.gen.ts                          the MCP tools, one per x-mcp operation
//   resource-catalog-service/src/gen/java/.../api/Permissions.java   operation -> permission
//   resource-catalog-service/src/gen/java/.../api/Kinds.java         the kinds
//   frontend-react/src/components/resource/gen/kinds.gen.ts          the kinds, for the React app
//
// It also refuses a contract that the generated code would get wrong: an operation without an
// id or a permission, a tool that is not snake_case or named twice, a kind table that disagrees
// with the enums, and a literal path that hides a generic one from a method (see checkLiteralPaths).
//
// scripts/generate.ts calls writeTables; on its own: bun scripts/generate-tables.ts [--spec file] [--root dir]

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
type Method = (typeof METHODS)[number];

/** The least an operation may ask of the caller, as x-texera-permission says it. */
const PERMISSIONS = {
  list: "Any signed-in user. The answer holds only what they may read.",
  read: "At least READ on the resource that the path names.",
  write: "At least WRITE on the resource that the path names.",
  own: "OWN on the resource that the path names.",
  self: "Any signed-in user.",
} as const;
type Permission = keyof typeof PERMISSIONS;

const JAVA_API_DIR = "resource-catalog-service/src/gen/java/org/apache/texera/catalog/api";
const JAVA_API_PACKAGE = "org.apache.texera.catalog.api";
const JAVA_MODEL_PACKAGE = "org.apache.texera.catalog.model";
const TOOLS_FILE = "mcp-service/src/gen/tools.gen.ts";
const REACT_KINDS_FILE = "frontend-react/src/components/resource/gen/kinds.gen.ts";

const GENERATED_NOTE = "Generated from the Texera API contract (api/) by api/scripts/generate-tables.ts. Do not edit.";

// The parts of an OpenAPI 3.0 document this script reads.

type Schema = { [keyword: string]: unknown };

interface Parameter {
  name: string;
  in: "path" | "query" | "header" | "cookie";
  required?: boolean;
  description?: string;
  schema?: Schema;
}

interface Operation {
  operationId?: string;
  parameters?: (Parameter | { $ref: string })[];
  requestBody?: { required?: boolean; content?: Record<string, { schema?: Schema }> };
  "x-texera-permission"?: unknown;
  "x-mcp"?: unknown;
}

interface Document {
  paths: Record<string, Partial<Record<Method, Operation>>>;
  components?: { schemas?: Record<string, Schema>; parameters?: Record<string, Parameter> };
}

/** One operation with where it is. */
interface Route {
  method: Method;
  path: string;
  operation: Operation;
  parameters: Parameter[];
}

export interface Kind {
  kind: string;
  plural: string;
  versioned: boolean;
}

interface Tool {
  name: string;
  description: string;
  readOnly: boolean;
  destructive?: boolean;
  idempotent?: boolean;
  operationId: string;
  method: string;
  path: string;
  pathParams: string[];
  queryParams: string[];
  bodyParams: string[];
  inputSchema: Schema;
}

/** What is wrong with the contract, said with where it is. */
export class ContractError extends Error {}

function fail(message: string): never {
  throw new ContractError(message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refName(ref: string, section: "schemas" | "parameters"): string {
  const prefix = `#/components/${section}/`;
  if (!ref.startsWith(prefix)) fail(`${ref}: only references to components/${section} are read`);
  return ref.slice(prefix.length);
}

/** Every operation of the document, by path and then by method, so the output does not depend on the document's order. */
function routesOf(document: Document): Route[] {
  const routes: Route[] = [];
  for (const path of Object.keys(document.paths).sort()) {
    for (const method of METHODS) {
      const operation = document.paths[path]?.[method];
      if (!operation) continue;
      const parameters = (operation.parameters ?? []).map(parameter => {
        if (!("$ref" in parameter)) return parameter;
        const name = refName(parameter.$ref, "parameters");
        return document.components?.parameters?.[name] ?? fail(`${parameter.$ref}: no such parameter`);
      });
      routes.push({ method, path, operation, parameters });
    }
  }
  return routes;
}

function label(route: Route): string {
  return `${route.method.toUpperCase()} ${route.path}`;
}

function operationIdOf(route: Route): string {
  const id = route.operation.operationId;
  if (!id) fail(`${label(route)}: an operation needs an @operationId`);
  // The id is the method's name in the generated interfaces and the function's name in the clients.
  if (!/^[a-z][A-Za-z0-9]*$/.test(id)) fail(`${label(route)}: the operationId ${id} must be camelCase`);
  return id;
}

/** The schema a reference names, followed through references and through the single-member allOf that wraps a described one. */
function resolveSchema(schema: Schema, document: Document): Schema {
  if (typeof schema.$ref === "string") {
    const name = refName(schema.$ref, "schemas");
    return resolveSchema(document.components?.schemas?.[name] ?? fail(`${schema.$ref}: no such schema`), document);
  }
  if (Array.isArray(schema.allOf) && schema.allOf.length === 1 && !schema.properties) {
    return { ...resolveSchema(schema.allOf[0] as Schema, document), ...withoutKey(schema, "allOf") };
  }
  return schema;
}

function withoutKey(schema: Schema, key: string): Schema {
  const { [key]: _, ...rest } = schema;
  return rest;
}

// The kinds.

function collectKinds(document: Document): Kind[] {
  const schemas = document.components?.schemas ?? {};
  const marked = Object.entries(schemas).filter(([, schema]) => "x-texera-kind" in schema);
  if (marked.length !== 1)
    fail(`x-texera-kind must be on exactly one schema, the enum of kinds; found ${marked.length}`);
  const [name, schema] = marked[0]!;
  const table = schema["x-texera-kind"];
  if (!Array.isArray(table)) fail(`${name}: x-texera-kind must be a list, one entry per kind`);

  const kinds = table.map((entry, index) => {
    if (!isObject(entry) || typeof entry.kind !== "string" || typeof entry.plural !== "string") {
      return fail(`${name}: entry ${index + 1} of x-texera-kind needs a kind and a plural`);
    }
    if (typeof entry.versioned !== "boolean")
      fail(`${name}: x-texera-kind of ${entry.kind} must say whether it is versioned`);
    return { kind: entry.kind, plural: entry.plural, versioned: entry.versioned };
  });

  // The table is the one place that pairs a kind with its plural, so it must name each member of both enums once.
  sameMembers(
    `${name} and its x-texera-kind`,
    enumOf(schema, name),
    kinds.map(kind => kind.kind)
  );
  const plurals = schemas.KindPlural ?? fail("the contract needs a KindPlural enum, the kinds as paths name them");
  sameMembers(
    "KindPlural and the plurals of x-texera-kind",
    enumOf(plurals, "KindPlural"),
    kinds.map(kind => kind.plural)
  );
  return kinds;
}

function enumOf(schema: Schema, name: string): string[] {
  const values = schema.enum;
  if (!Array.isArray(values) || !values.every(value => typeof value === "string"))
    fail(`${name} must be an enum of strings`);
  return values as string[];
}

function sameMembers(what: string, expected: string[], actual: string[]): void {
  const missing = expected.filter(value => !actual.includes(value));
  const unknown = actual.filter(value => !expected.includes(value));
  const twice = actual.filter((value, index) => actual.indexOf(value) !== index);
  if (missing.length + unknown.length + twice.length === 0) return;
  fail(
    `${what} disagree:` +
      (missing.length ? ` not in the table: ${missing.join(", ")};` : "") +
      (unknown.length ? ` not in the enum: ${unknown.join(", ")};` : "") +
      (twice.length ? ` listed twice: ${twice.join(", ")};` : "")
  );
}

// The permissions.

function permissionOf(route: Route): Permission {
  const permission = route.operation["x-texera-permission"];
  if (typeof permission !== "string" || !(permission in PERMISSIONS)) {
    fail(`${label(route)}: x-texera-permission must be one of ${Object.keys(PERMISSIONS).join(", ")}`);
  }
  return permission as Permission;
}

// A literal path and a generic one.

/**
 * A server that matches a request picks the most literal path template first and does not fall back to another one
 * for a method that template lacks: JAX-RS answers 405. So where a literal path such as /v1/conversations/{rid} has
 * the shape of a generic one such as /v1/{kind}/{rid}, and its word is one the generic parameter takes, the literal
 * path must declare every method the generic one has.
 */
function checkLiteralPaths(routes: Route[], document: Document): void {
  const methodsOf = new Map<string, Method[]>();
  for (const route of routes) methodsOf.set(route.path, [...(methodsOf.get(route.path) ?? []), route.method]);

  for (const generic of methodsOf.keys()) {
    for (const literal of methodsOf.keys()) {
      if (!hides(literal, generic, routes, document)) continue;
      const missing = methodsOf.get(generic)!.filter(method => !methodsOf.get(literal)!.includes(method));
      if (missing.length === 0) continue;
      fail(
        `${literal} hides ${generic} from ${missing.map(method => method.toUpperCase()).join(", ")}: ` +
          `a server picks the literal path and does not fall back, so declare ${missing.length === 1 ? "that method" : "those methods"} on ${literal} too`
      );
    }
  }
}

/** Whether every request that matches `literal` also matches `generic`, which is the less literal of the two. */
function hides(literal: string, generic: string, routes: Route[], document: Document): boolean {
  if (literal === generic) return false;
  const words = literal.split("/");
  const slots = generic.split("/");
  if (words.length !== slots.length) return false;

  let moreLiteral = false;
  for (let index = 0; index < words.length; index++) {
    const word = words[index]!;
    const slot = slots[index]!;
    const wordIsParameter = word.startsWith("{");
    const slotIsParameter = slot.startsWith("{");
    if (wordIsParameter && slotIsParameter) continue;
    if (!wordIsParameter && !slotIsParameter) {
      if (word !== slot) return false;
      continue;
    }
    // A parameter where the other path has a word: `literal` is not the more literal one here.
    if (wordIsParameter) return false;
    if (!takes(generic, slot.slice(1, -1), word, routes, document)) return false;
    moreLiteral = true;
  }
  return moreLiteral;
}

/** Whether a path parameter can have a word as its value: one of its enum's values, or a number for a number. */
function takes(path: string, parameterName: string, word: string, routes: Route[], document: Document): boolean {
  const route = routes.find(candidate => candidate.path === path)!;
  const parameter = route.parameters.find(candidate => candidate.in === "path" && candidate.name === parameterName);
  if (!parameter?.schema) fail(`${path}: the path parameter ${parameterName} is not declared`);
  const schema = resolveSchema(parameter.schema, document);
  if (Array.isArray(schema.enum)) return schema.enum.includes(word);
  if (schema.type === "integer" || schema.type === "number") return /^-?\d+(\.\d+)?$/.test(word);
  return true;
}

// The MCP tools.

function collectTools(routes: Route[], document: Document): Tool[] {
  const tools: Tool[] = [];
  const definedAt = new Map<string, string>();

  for (const route of routes) {
    const mcp = route.operation["x-mcp"];
    if (mcp === undefined) continue;
    if (!isObject(mcp)) fail(`${label(route)}: x-mcp must be an object`);
    const { tool: name, description, readOnlyHint, destructiveHint, idempotentHint } = mcp;
    if (typeof name !== "string" || !/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(name)) {
      fail(`${label(route)}: x-mcp needs a tool name in snake_case`);
    }
    if (typeof description !== "string" || description.trim() === "") fail(`${name}: x-mcp needs a description`);
    if (typeof readOnlyHint !== "boolean") fail(`${name}: x-mcp must say readOnlyHint, true or false`);
    for (const [hint, value] of Object.entries({ destructiveHint, idempotentHint })) {
      if (value !== undefined && typeof value !== "boolean") fail(`${name}: ${hint} must be true or false`);
    }
    if (readOnlyHint && route.method !== "get") fail(`${name}: a read-only tool must be a GET, not ${label(route)}`);
    const previous = definedAt.get(name);
    if (previous) fail(`the tool ${name} is defined twice: ${previous} and ${label(route)}`);
    definedAt.set(name, label(route));

    tools.push({
      name,
      description,
      readOnly: readOnlyHint,
      ...(typeof destructiveHint === "boolean" ? { destructive: destructiveHint } : {}),
      ...(typeof idempotentHint === "boolean" ? { idempotent: idempotentHint } : {}),
      operationId: operationIdOf(route),
      method: route.method.toUpperCase(),
      path: route.path,
      ...toolInput(name, route, document),
    });
  }
  return tools.sort((one, other) => (one.name < other.name ? -1 : 1));
}

/**
 * A tool's arguments: the operation's path parameters, its query parameters and the properties of its JSON body as
 * one flat object, with which argument goes where. A header is not an argument: the MCP server passes on the caller's.
 */
function toolInput(
  tool: string,
  route: Route,
  document: Document
): Pick<Tool, "pathParams" | "queryParams" | "bodyParams" | "inputSchema"> {
  const properties: Record<string, Schema> = {};
  const required: string[] = [];
  const add = (name: string, schema: Schema, isRequired: boolean) => {
    if (name in properties)
      fail(`${tool}: the argument ${name} is in more than one of the path, the query and the body`);
    properties[name] = schema;
    if (isRequired) required.push(name);
  };

  // Path parameters in the order the template names them.
  const pathParams = [...route.path.matchAll(/\{([^}]+)\}/g)].map(match => match[1]!);
  for (const name of pathParams) {
    const parameter = route.parameters.find(candidate => candidate.in === "path" && candidate.name === name);
    if (!parameter) fail(`${tool}: the path parameter ${name} of ${route.path} is not declared`);
    add(name, parameterSchema(parameter, document), true);
  }

  const queryParams: string[] = [];
  for (const parameter of route.parameters) {
    if (parameter.in !== "query") continue;
    queryParams.push(parameter.name);
    add(parameter.name, parameterSchema(parameter, document), parameter.required === true);
  }

  const bodyParams: string[] = [];
  const body = route.operation.requestBody;
  if (body) {
    const schema = body.content?.["application/json"]?.schema;
    if (!schema) fail(`${tool}: a tool's body must be JSON`);
    const model = jsonSchema(schema, document, []);
    if (model.type !== "object" || !isObject(model.properties) || model.additionalProperties) {
      fail(`${tool}: a tool's body must be a model with named properties, which become the tool's arguments`);
    }
    const bodyRequired = Array.isArray(model.required) ? (model.required as string[]) : [];
    for (const [name, property] of Object.entries(model.properties)) {
      bodyParams.push(name);
      add(name, property as Schema, body.required === true && bodyRequired.includes(name));
    }
  }

  return {
    pathParams,
    queryParams,
    bodyParams,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}

/** The schema of a parameter as an argument: its own description comes before its type's. */
function parameterSchema(parameter: Parameter, document: Document): Schema {
  const schema = jsonSchema(parameter.schema ?? {}, document, []);
  return parameter.description ? { ...schema, description: parameter.description } : schema;
}

/** The keywords of an OpenAPI 3.0 schema that mean the same in JSON Schema, in the order they are written. */
const KEPT_KEYWORDS = [
  "type",
  "enum",
  "format",
  "default",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "multipleOf",
  "minLength",
  "maxLength",
  "pattern",
  "minItems",
  "maxItems",
  "uniqueItems",
] as const;

/** Formats that only say how wide a number is, which JSON Schema does not know. */
const NUMBER_FORMATS = ["int32", "int64", "float", "double"];

/**
 * An OpenAPI 3.0 schema as a JSON Schema that stands on its own: every reference is replaced by what it names, so
 * a tool's input needs no definitions beside it.
 */
function jsonSchema(schema: Schema, document: Document, within: string[]): Schema {
  if (typeof schema.$ref === "string") {
    const name = refName(schema.$ref, "schemas");
    if (within.includes(name)) fail(`${name} holds itself: a tool's arguments cannot be written without references`);
    const target = document.components?.schemas?.[name] ?? fail(`${schema.$ref}: no such schema`);
    return jsonSchema(target, document, [...within, name]);
  }

  const result: Schema = {};
  const properties: Record<string, Schema> = {};
  const required: string[] = [];

  // allOf: a described reference (one member), or a model that extends another. Both merge into one schema.
  for (const member of Array.isArray(schema.allOf) ? (schema.allOf as Schema[]) : []) {
    const merged = jsonSchema(member, document, within);
    const { properties: mergedProperties, required: mergedRequired, ...rest } = merged;
    Object.assign(result, rest);
    Object.assign(properties, mergedProperties);
    if (Array.isArray(mergedRequired)) required.push(...(mergedRequired as string[]));
  }
  for (const keyword of ["oneOf", "anyOf", "not"]) {
    if (keyword in schema) fail(`${keyword} is not read in a tool's arguments yet`);
  }

  for (const keyword of KEPT_KEYWORDS) {
    if (!(keyword in schema)) continue;
    if (keyword === "format" && NUMBER_FORMATS.includes(schema.format as string)) continue;
    result[keyword] = schema[keyword];
  }
  if (schema.nullable === true && typeof result.type === "string") result.type = [result.type, "null"];
  if (isObject(schema.items)) result.items = jsonSchema(schema.items, document, within);
  if (isObject(schema.properties)) {
    for (const [name, property] of Object.entries(schema.properties)) {
      properties[name] = jsonSchema(property as Schema, document, within);
    }
  }
  if (Array.isArray(schema.required)) required.push(...(schema.required as string[]));
  if (Object.keys(properties).length > 0) {
    result.type ??= "object";
    result.properties = properties;
    if (required.length > 0) result.required = [...new Set(required)];
  }
  if (isObject(schema.additionalProperties)) {
    result.additionalProperties = jsonSchema(schema.additionalProperties, document, within);
  } else if (typeof schema.additionalProperties === "boolean") {
    result.additionalProperties = schema.additionalProperties;
  }
  // Its own description is written last: it replaces the description of a type it refers to.
  if (typeof schema.description === "string") result.description = schema.description;
  return result;
}

// Rendering.

function quoted(text: string): string {
  return JSON.stringify(text);
}

function renderToolsTs(tools: Tool[]): string {
  const entries = tools.map(tool => indent(JSON.stringify(tool, null, 2), 2)).join(",\n");
  return `// ${GENERATED_NOTE}

/** One MCP tool: an operation of the Texera API that the contract marks with x-mcp. */
export interface Tool {
  /** The tool's name, in snake_case. */
  name: string;
  /** What the tool is for, as an agent reads it. */
  description: string;
  /** Whether the tool only reads. */
  readOnly: boolean;
  /** Whether the tool may undo or remove something, where the contract says. */
  destructive?: boolean;
  /** Whether calling the tool again with the same arguments changes nothing more, where the contract says. */
  idempotent?: boolean;
  /** The operation the tool calls, by its id in the contract. */
  operationId: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** The operation's path under the API's root, with its parameters in braces. */
  path: string;
  /** The arguments that fill the path, in its order. */
  pathParams: string[];
  /** The arguments that go into the query. */
  queryParams: string[];
  /** The arguments that make the JSON body. */
  bodyParams: string[];
  /** The JSON Schema of the tool's arguments. */
  inputSchema: {
    type: "object";
    properties: Record<string, object>;
    required: string[];
    additionalProperties: false;
  };
}

/** Every tool, by name. */
export const TOOLS: Tool[] = [
${entries}${tools.length > 0 ? "," : ""}
];
`;
}

function indent(text: string, spaces: number): string {
  const prefix = " ".repeat(spaces);
  return text
    .split("\n")
    .map(line => prefix + line)
    .join("\n");
}

function renderPermissionsJava(routes: Route[]): string {
  const byOperation = routes
    .map(route => ({ key: operationIdOf(route), permission: permissionOf(route) }))
    .sort((one, other) => (one.key < other.key ? -1 : 1));
  const byRoute = routes.map(route => ({ key: label(route), permission: permissionOf(route) }));
  const constants = Object.entries(PERMISSIONS)
    .map(([value, meaning]) => `    /** ${meaning} */\n    ${value.toUpperCase()}(${quoted(value)})`)
    .join(",\n\n");
  const puts = (map: string, entries: { key: string; permission: Permission }[]) =>
    entries
      .map(entry => `    ${map}.put(${quoted(entry.key)}, Permission.${entry.permission.toUpperCase()});`)
      .join("\n");

  return `// ${GENERATED_NOTE}
package ${JAVA_API_PACKAGE};

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * The least each operation of the Texera API asks of the caller, as the contract says with x-texera-permission.
 * An operation may itself ask more of some requests.
 */
public final class Permissions {

  /** The least an operation asks of the caller. */
  public enum Permission {
${constants};

    private final String value;

    Permission(String value) {
      this.value = value;
    }

    /** The permission as the contract writes it. */
    public String value() {
      return value;
    }
  }

  /**
   * The permission of each operation by its operationId, which is also the name of its method in the generated
   * interfaces.
   */
  public static final Map<String, Permission> BY_OPERATION;

  /**
   * The permission of each operation by its HTTP method and path, as in "GET /v1/resources/{rid}": the method's
   * annotation and the value of its {@code @Path}.
   */
  public static final Map<String, Permission> BY_ROUTE;

  static {
    Map<String, Permission> byOperation = new LinkedHashMap<>();
${puts("byOperation", byOperation)}
    BY_OPERATION = Collections.unmodifiableMap(byOperation);

    Map<String, Permission> byRoute = new LinkedHashMap<>();
${puts("byRoute", byRoute)}
    BY_ROUTE = Collections.unmodifiableMap(byRoute);
  }

  private Permissions() {}
}
`;
}

function renderKindsJava(kinds: Kind[]): string {
  const entries = kinds
    .map(
      kind =>
        `        new Kind(ResourceKind.fromValue(${quoted(kind.kind)}), KindPlural.fromValue(${quoted(kind.plural)}), ${kind.versioned})`
    )
    .join(",\n");

  return `// ${GENERATED_NOTE}
package ${JAVA_API_PACKAGE};

import ${JAVA_MODEL_PACKAGE}.KindPlural;
import ${JAVA_MODEL_PACKAGE}.ResourceKind;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * The kinds of resource, as the contract says with x-texera-kind.
 */
public final class Kinds {

  /** One kind of resource. */
  public static final class Kind {
    private final ResourceKind kind;
    private final KindPlural plural;
    private final boolean versioned;

    private Kind(ResourceKind kind, KindPlural plural, boolean versioned) {
      this.kind = kind;
      this.plural = plural;
      this.versioned = versioned;
    }

    /** The kind as a resource says it. */
    public ResourceKind kind() {
      return kind;
    }

    /** The kind as a path names it. */
    public KindPlural plural() {
      return plural;
    }

    /** Whether the kind keeps versions. */
    public boolean versioned() {
      return versioned;
    }
  }

  /** Every kind, in the contract's order. */
  public static final List<Kind> ALL =
      Collections.unmodifiableList(
          Arrays.asList(
${entries}));

  /** The kind that a resource says. */
  public static Kind of(ResourceKind kind) {
    for (Kind candidate : ALL) {
      if (candidate.kind == kind) {
        return candidate;
      }
    }
    throw new IllegalArgumentException("No kind " + kind);
  }

  /** The kind that a path names. */
  public static Kind of(KindPlural plural) {
    for (Kind candidate : ALL) {
      if (candidate.plural == plural) {
        return candidate;
      }
    }
    throw new IllegalArgumentException("No kind " + plural);
  }

  private Kinds() {}
}
`;
}

function renderKindsTs(kinds: Kind[]): string {
  const entries = kinds
    .map(kind => `  { kind: ${quoted(kind.kind)}, plural: ${quoted(kind.plural)}, versioned: ${kind.versioned} },`)
    .join("\n");

  return `// ${GENERATED_NOTE}

import type { KindPlural, ResourceKind } from "./types.gen";

/** One kind of resource, as the contract says with x-texera-kind. */
export interface Kind {
  /** The kind as a resource says it. */
  kind: ResourceKind;
  /** The kind as a path names it. */
  plural: KindPlural;
  /** Whether the kind keeps versions. */
  versioned: boolean;
}

/** Every kind, in the contract's order. */
export const KINDS: readonly Kind[] = [
${entries}
];

/** The kind that a resource says. */
export function kindOf(kind: ResourceKind): Kind {
  return KINDS.find(candidate => candidate.kind === kind)!;
}

/** The kind that a path names. */
export function kindOfPlural(plural: KindPlural): Kind {
  return KINDS.find(candidate => candidate.plural === plural)!;
}
`;
}

/** Reads the contract's tables from an OpenAPI document, checked. */
export function readTables(document: Document) {
  const routes = routesOf(document);
  const ids = new Map<string, string>();
  for (const route of routes) {
    const id = operationIdOf(route);
    const previous = ids.get(id);
    if (previous) fail(`the operationId ${id} is used twice: ${previous} and ${label(route)}`);
    ids.set(id, label(route));
    permissionOf(route);
  }
  checkLiteralPaths(routes, document);
  return { routes, kinds: collectKinds(document), tools: collectTools(routes, document) };
}

/** Writes every table under `root`, which is the repository root unless a caller stages the files elsewhere. */
export async function writeTables(options: {
  spec: string;
  root: string;
}): Promise<{ kinds: number; tools: number; operations: number }> {
  const document = Bun.YAML.parse(await readFile(options.spec, "utf8")) as Document;
  const { routes, kinds, tools } = readTables(document);

  const files: Record<string, string> = {
    [TOOLS_FILE]: renderToolsTs(tools),
    [`${JAVA_API_DIR}/Permissions.java`]: renderPermissionsJava(routes),
    [`${JAVA_API_DIR}/Kinds.java`]: renderKindsJava(kinds),
    [REACT_KINDS_FILE]: renderKindsTs(kinds),
  };
  for (const [file, content] of Object.entries(files)) {
    const path = join(options.root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  }
  return { kinds: kinds.length, tools: tools.length, operations: routes.length };
}

if (import.meta.main) {
  const argument = (name: string) => {
    const index = process.argv.indexOf(name);
    return index === -1 ? undefined : process.argv[index + 1];
  };
  const api = resolve(import.meta.dir, "..");
  try {
    const counts = await writeTables({
      spec: resolve(argument("--spec") ?? join(api, "gen/openapi/texera.openapi.yaml")),
      root: resolve(argument("--root") ?? join(api, "..")),
    });
    console.log(`tables: ${counts.kinds} kinds, ${counts.tools} tools, ${counts.operations} operations`);
  } catch (error) {
    if (!(error instanceof ContractError)) throw error;
    console.error(`The contract is refused: ${error.message}`);
    process.exit(1);
  }
}
