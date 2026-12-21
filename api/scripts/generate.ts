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

// Generates everything that is derived from the contract:
//
//   1. the OpenAPI document, from the TypeSpec source (tsp compile)
//   2. the server's JAX-RS interfaces and models, and the workflow compiler's models of a workflow's content
//      (openapi-generator, jaxrs-spec.yaml, templates/jaxrs-spec)
//   3. the TypeScript client of each consumer (@hey-api/openapi-ts)
//   4. the tables of kinds, permissions and MCP tools (generate-tables.ts)
//
// Everything is written into a folder of its own first, laid out as the repository is. `bun run generate`
// then makes each generated folder of the repository the same as what was written: it writes the files that
// differ, and removes the ones that are no longer generated. `bun run check-drift` (--check) compares
// instead, changes nothing, and fails when a generated folder is not what the contract gives. Both take the
// same steps, so the check is of exactly what generate writes.

import { createClient } from "@hey-api/openapi-ts";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { ContractError, writeTables } from "./generate-tables.ts";

const api = resolve(import.meta.dir, "..");
const repository = resolve(api, "..");

/** The folders that hold nothing but generated files, from the repository root. */
const GENERATED = {
  openapi: "api/gen",
  server: "resource-catalog-service/src/gen",
  compilerModels: "common/workflow-compiler/src/gen",
  reactClient: "frontend-react/src/components/resource/gen",
  contractTypes: "frontend-react/src/lib/contract/gen",
  agentClient: "agent-service/src/api/v1/gen",
  mcpClient: "mcp-service/src/gen",
} as const;

const OPENAPI_FILE = `${GENERATED.openapi}/openapi/texera.openapi.yaml`;

/** The schema the workflow compiler reads a workflow with (workflow.tsp): it and the schemas it names are its models. */
const WORKFLOW_CONTENT = "WorkflowContent";

/** The package of the workflow compiler's models, beside its own (org.apache.texera.common.compiler). */
const COMPILER_MODEL_PACKAGE = "org.apache.texera.common.compiler.workflow";

/** The first line of every generated file, which says that it is generated: here, without the comment's mark. */
const note = (generator: string) => `Generated from the Texera API contract (api/) by ${generator}. Do not edit.`;

/** Puts a line before everything else in a file. */
async function sign(path: string, line: string): Promise<void> {
  await writeFile(path, `${line}\n${await readFile(path, "utf8")}`);
}

/** Starts a command of the contract's own tools, and stops with what it printed when it fails. */
async function tool(name: string, command: string[]): Promise<void> {
  const child = Bun.spawn(command, { cwd: api, stdout: "pipe", stderr: "pipe" });
  const [output, errors, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0) throw new Error(`${name} failed (exit ${exitCode}):\n${output}${errors}`);
}

/** The files under a folder, by their paths from it, written with slashes on every system. */
async function filesUnder(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries
    .filter(entry => entry.isFile())
    .map(entry => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort();
}

/** 1. TypeSpec to OpenAPI 3.0. */
async function generateOpenApi(stage: string): Promise<void> {
  await tool("tsp compile", [
    process.execPath,
    join(api, "node_modules/@typespec/compiler/cmd/tsp.js"),
    "compile",
    ".",
    "--pretty=false",
    "--warn-as-error",
    "--option",
    `@typespec/openapi3.emitter-output-dir=${join(stage, GENERATED.openapi, "openapi")}`,
  ]);
  await sign(join(stage, OPENAPI_FILE), `# ${note("tsp compile")}`);
}

/** What of the OpenAPI document this script reads: the routes, and the components they and others name. */
interface OpenApiDocument {
  paths: Record<string, unknown>;
  components: Record<string, Record<string, unknown>>;
}

/**
 * The schemas that `start` names, wherever under it and through whatever component, and those that they name in turn:
 * a route names a schema in its body, and in a parameter that is a component of its own.
 */
function schemasNamed(document: OpenApiDocument, start: unknown): Set<string> {
  const found = new Set<string>();
  const followed = new Set<string>();
  const pending = [start];
  while (pending.length > 0) {
    const value = pending.pop();
    if (Array.isArray(value)) pending.push(...(value as unknown[]));
    else if (typeof value === "object" && value !== null) {
      for (const [key, inner] of Object.entries(value)) {
        // "#/components/schemas/Version", "#/components/parameters/Paging.limit"
        const [, section, name] = key === "$ref" && typeof inner === "string" ? inner.split("/").slice(1) : [];
        if (section === undefined || name === undefined) pending.push(inner);
        else if (!followed.has(`${section}/${name}`)) {
          followed.add(`${section}/${name}`);
          if (section === "schemas") found.add(name);
          pending.push(document.components[section]?.[name]);
        }
      }
    }
  }
  return found;
}

/**
 * Runs openapi-generator with jaxrs-spec.yaml, changed as `change` says, into `folder` of the stage, and signs each
 * file it writes in its first line. It must write Java sources alone.
 */
async function generateJava(stage: string, folder: string, change: Record<string, unknown>): Promise<void> {
  const config = join(stage, `${folder.replaceAll("/", "-")}.openapi-generator.json`);
  await writeFile(
    config,
    JSON.stringify({
      ...(Bun.YAML.parse(await readFile(join(api, "jaxrs-spec.yaml"), "utf8")) as object),
      ...change,
    })
  );
  // The module's root: the configuration's sourceFolder, src/gen/java, is within it.
  const output = join(stage, folder.replace(/\/src\/gen$/, ""));
  await tool("openapi-generator", [
    process.execPath,
    join(api, "node_modules/@openapitools/openapi-generator-cli/main.js"),
    "generate",
    "--config",
    config,
    "--input-spec",
    join(stage, OPENAPI_FILE),
    "--template-dir",
    "templates/jaxrs-spec",
    "--output",
    output,
  ]);
  await rm(config);

  const written = await filesUnder(output);
  const outside = written.filter(file => !file.startsWith("src/gen/java/") || !file.endsWith(".java"));
  if (outside.length > 0) throw new Error(`openapi-generator wrote more than Java sources: ${outside.join(", ")}`);
  const sources = join(stage, folder);
  for (const file of await filesUnder(sources)) await sign(join(sources, file), `// ${note("openapi-generator")}`);
}

/**
 * 2. The Java of the contract, each class where it is used: the server's interfaces with the models its routes name,
 * and the models of a workflow's content, which the workflow compiler reads a workflow with. Neither has the other's.
 */
async function generateJavaSources(stage: string): Promise<void> {
  const document = Bun.YAML.parse(await readFile(join(stage, OPENAPI_FILE), "utf8")) as OpenApiDocument;
  // A list of models in a configuration file is written with commas.
  const models = (names: Set<string>) => [...names].sort().join(",");
  await generateJava(stage, GENERATED.server, {
    globalProperties: {
      apis: "",
      models: models(schemasNamed(document, document.paths)),
    },
  });
  const workflow = schemasNamed(document, document.components.schemas?.[WORKFLOW_CONTENT]).add(WORKFLOW_CONTENT);
  await generateJava(stage, GENERATED.compilerModels, {
    modelPackage: COMPILER_MODEL_PACKAGE,
    globalProperties: { models: models(workflow) },
  });
}

/**
 * 3. One client, four times: the types and the fetch SDK, and for the React app its TanStack Query options too. The
 * React app's shared code (lib/) gets the types alone: it holds a workflow's content, and the shared editing service,
 * which runs it too, does the work of a part of the API and calls none of it.
 */
async function generateClients(stage: string): Promise<void> {
  const sdk = ["@hey-api/typescript", "@hey-api/sdk", "@hey-api/client-fetch"] as const;
  const clients = [
    { folder: GENERATED.reactClient, plugins: [...sdk, "@tanstack/react-query"] as const },
    { folder: GENERATED.contractTypes, plugins: ["@hey-api/typescript"] as const },
    { folder: GENERATED.agentClient, plugins: sdk },
    { folder: GENERATED.mcpClient, plugins: sdk },
  ];
  for (const client of clients) {
    await createClient({
      input: join(stage, OPENAPI_FILE),
      output: {
        path: join(stage, client.folder),
        header: `// ${note("@hey-api/openapi-ts")}`,
        // The output is the same wherever it is generated: no tsconfig of this machine decides how it imports.
        tsConfigPath: null,
      },
      plugins: [...client.plugins],
      logs: { file: false, level: "silent" },
    });
  }
}

/** A generated file of the repository that is not what the contract gives. */
interface Difference {
  /** The file, from the repository root. */
  path: string;
  what: "missing" | "no longer generated" | "differs";
}

/** What differs between the generated folders of the repository and what was staged. */
async function differences(stage: string): Promise<Difference[]> {
  const found: Difference[] = [];
  for (const folder of Object.values(GENERATED)) {
    const expected = await filesUnder(join(stage, folder));
    const actual = await filesUnder(join(repository, folder));
    for (const file of new Set([...expected, ...actual])) {
      const path = `${folder}/${file}`;
      if (!actual.includes(file)) found.push({ path, what: "missing" });
      else if (!expected.includes(file)) found.push({ path, what: "no longer generated" });
      else if (!(await readFile(join(stage, path))).equals(await readFile(join(repository, path)))) {
        found.push({ path, what: "differs" });
      }
    }
  }
  return found.sort((one, other) => (one.path < other.path ? -1 : 1));
}

/**
 * Makes the generated folders of the repository what was staged, touching only the files that differ, so that a
 * build or a dev server that watches them sees nothing it need not.
 */
async function publish(stage: string, changes: Difference[]): Promise<void> {
  for (const { path, what } of changes) {
    const target = join(repository, path);
    if (what === "no longer generated") {
      await rm(target);
    } else {
      await mkdir(dirname(target), { recursive: true });
      await copyFile(join(stage, path), target);
    }
  }
  for (const folder of Object.values(GENERATED)) await removeEmptyFolders(join(repository, folder));
}

/** Removes the folders under a folder, and the folder itself, that hold no file any more. */
async function removeEmptyFolders(folder: string): Promise<void> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => undefined);
  if (!entries) return;
  for (const entry of entries) if (entry.isDirectory()) await removeEmptyFolders(join(folder, entry.name));
  if ((await readdir(folder)).length === 0) await rmdir(folder);
}

const check = process.argv.includes("--check");
const stage = await mkdtemp(join(tmpdir(), "texera-api-"));
try {
  await generateOpenApi(stage);
  await generateJavaSources(stage);
  await generateClients(stage);
  const counts = await writeTables({ spec: join(stage, OPENAPI_FILE), root: stage });
  const summary = `${counts.operations} operations, ${counts.kinds} kinds, ${counts.tools} MCP tools`;

  const changes = await differences(stage);

  if (check) {
    if (changes.length > 0) {
      console.error(`The generated files are not what the contract gives (${summary}):`);
      for (const { path, what } of changes) console.error(`  ${path}: ${what}`);
      console.error("Generate them again: cd api && bun run generate");
      process.exitCode = 1;
    } else {
      console.log(`The generated files are what the contract gives: ${summary}.`);
    }
  } else {
    await publish(stage, changes);
    console.log(`Generated from the contract: ${summary}.`);
    for (const folder of Object.values(GENERATED)) {
      const changed = changes.filter(change => change.path.startsWith(`${folder}/`)).length;
      console.log(
        `  ${folder}/: ${changed === 0 ? "as it was" : `${changed} ${changed === 1 ? "file" : "files"} changed`}`
      );
    }
  }
} catch (error) {
  if (!(error instanceof ContractError)) throw error;
  console.error(`The contract is refused: ${error.message}`);
  process.exitCode = 1;
} finally {
  await rm(stage, { recursive: true, force: true });
}
