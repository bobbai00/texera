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

// The tools with which the agent finds the user's datasets and models and reads what is in them, before it builds a
// workflow on them: which there are, what versions and files one has, and the start of a file, such as a CSV file's
// header, a model's README or its contract. Each is asked with the user's own token, so the agent finds what the
// user may read and nothing else.

import { z } from "zod";
import { tool } from "ai";
import {
  keepDataset,
  listFiles,
  listResources,
  listVersions,
  readFileStart,
  type ListedResource,
  type ResourceKind,
} from "../../api/resource-api";
import { resourceLink, type ResourceReference } from "../../types/chat";
import type { WorkflowState } from "../workflow-state";
import { createErrorResult, wordsForModel, type RichToolResult } from "./tools-utility";

export const TOOL_NAME_LIST_RESOURCES = "list_resources";
export const TOOL_NAME_DESCRIBE_RESOURCE = "describe_resource";
export const TOOL_NAME_READ_FILE = "read_file";
export const TOOL_NAME_KEEP_DATASET = "keep_as_dataset";

export interface ResourceToolContext {
  /** The token of the user the agent works for now. */
  token: () => string | undefined;
  /** The workflow the agent works on, whose operators go on reading a dataset that is given another name. */
  workflowState?: WorkflowState;
  /**
   * Makes a change to the workflow where it is kept besides the agent's own copy of it, such as its room. It throws
   * when the change is refused there, having undone it in the copy.
   */
  commitChange?: () => Promise<unknown>;
  /**
   * Told when the agent opens a dataset or a model, by its id, for whoever keeps what a chat read. It is to fail
   * nothing: what it cannot record, it leaves unrecorded.
   */
  onRead?: (resourceId: number) => Promise<void>;
}

const defaultBytes = 4000;
const mostBytes = 20_000;
/** How much of a README or a contract a description of a resource carries. */
const describedBytes = 6000;
/** The files a description lists: a version may hold thousands. */
const describedFiles = 60;

const kindSchema = z.enum(["dataset", "model"]).describe("Which kind of resource: a dataset or a model");

/** A reference without what only reading its files needs. */
function referenceOf({ repositoryName: _repositoryName, ...reference }: ListedResource): ResourceReference {
  return reference;
}

/**
 * A resource as a tool's words give it to the agent: its name, what it is, the path of its newest version, which a
 * workflow reads it by, and its link, which an answer recommends it by.
 */
function line(resource: ListedResource): string {
  const made = [resource.framework, resource.format].filter(Boolean).join(", ");
  return (
    `- ${resource.name}${made ? ` [${made}]` : ""} (id ${resource.id}, owner: ${resource.ownerEmail})` +
    (resource.description ? `\n  ${resource.description}` : "") +
    (resource.path ? `\n  newest version: ${resource.path}` : "\n  no version yet") +
    `\n  link: ${resourceLink(resource.kind, resource.id)}`
  );
}

function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return ` (${bytes} bytes)`;
  if (bytes < 1024 * 1024) return ` (${(bytes / 1024).toFixed(1)} KB)`;
  return ` (${(bytes / 1024 / 1024).toFixed(1)} MB)`;
}

/** The dataset or the model a name is of: the user's own first, when several owners have one of that name. */
async function find(
  token: string,
  kind: ResourceKind,
  name: string,
  ownerEmail?: string
): Promise<ListedResource | string> {
  const all = await listResources(token, kind);
  const named = all.filter(
    each => each.name.toLowerCase() === name.toLowerCase() && (!ownerEmail || each.ownerEmail === ownerEmail)
  );
  if (named.length === 0) {
    return `There is no ${kind} named "${name}"${ownerEmail ? ` owned by ${ownerEmail}` : ""}. The ${kind}s are: ${all.map(each => each.name).join(", ") || "none"}.`;
  }
  return named[0];
}

export function createResourceTools(context: ResourceToolContext) {
  const tokenOr = (): string => {
    const token = context.token();
    if (!token) throw new Error("There is no user to ask as.");
    return token;
  };

  return {
    [TOOL_NAME_LIST_RESOURCES]: tool({
      description:
        "List the datasets or the models the user may read: their own and those shared with them. Each comes with " +
        "its description and the path of its newest version. Use it to find what there is before building on it, " +
        "and to answer what data or which models the user has. With `query`, only those whose name or description " +
        "has one of its words are listed.",
      inputSchema: z.object({
        kind: kindSchema,
        query: z.string().optional().describe("Words to look for in names and descriptions, such as 'diabetes risk'"),
      }),
      toModelOutput: wordsForModel,
      execute: async ({ kind, query }: { kind: ResourceKind; query?: string }): Promise<RichToolResult | string> => {
        try {
          const all = await listResources(tokenOr(), kind);
          const words = (query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
          const matching = all.filter(each => {
            const text = `${each.name} ${each.description ?? ""}`.toLowerCase();
            return words.length === 0 || words.some(word => text.includes(word));
          });
          // A search that finds nothing says what there is, so that the next one is not a guess.
          const found = matching.length > 0 ? matching : all;
          // How many there are in all is said too: what a search left out is still there.
          const counted =
            words.length === 0
              ? `${all.length} ${kind}${all.length === 1 ? "" : "s"}`
              : matching.length === 0
                ? `None of the ${all.length} ${kind}s matches "${query}"; here are all of them`
                : `${matching.length} of the ${all.length} ${kind}s match "${query}"`;
          return {
            text: all.length === 0 ? `The user has no ${kind}s.` : `${counted}:\n${found.map(line).join("\n")}`,
            resources: found.map(referenceOf),
          };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_DESCRIBE_RESOURCE]: tool({
      description:
        "Describe one dataset or model: its versions, the files of its newest version with their sizes, and what " +
        "its README.md and, for a model, its contract.json say. A model's contract names the columns it reads and " +
        "the columns it adds. Use it before reading a dataset's file or applying a model.",
      inputSchema: z.object({
        kind: kindSchema,
        name: z.string().describe(`The name of the dataset or the model, as ${TOOL_NAME_LIST_RESOURCES} gives it`),
        ownerEmail: z.string().optional().describe("Its owner's email, when several owners have one of that name"),
      }),
      toModelOutput: wordsForModel,
      execute: async ({
        kind,
        name,
        ownerEmail,
      }: {
        kind: ResourceKind;
        name: string;
        ownerEmail?: string;
      }): Promise<RichToolResult | string> => {
        try {
          const token = tokenOr();
          const resource = await find(token, kind, name, ownerEmail);
          if (typeof resource === "string") return createErrorResult(resource);
          await context.onRead?.(resource.id);
          const versions = await listVersions(token, kind, resource.id);
          const newest = versions.at(0);
          const lines = [line(resource)];
          if (!newest) return { text: lines.join("\n"), resources: [referenceOf(resource)] };
          lines.push(`Versions, newest first: ${versions.map(version => `"${version.name}"`).join(", ")}`);
          const files = await listFiles(token, kind, resource.id, newest.id);
          lines.push(`Files of "${newest.name}" (each at ${resource.path}/<file>):`);
          lines.push(...files.slice(0, describedFiles).map(file => `- ${file.path}${sizeText(file.size)}`));
          if (files.length > describedFiles) lines.push(`- … and ${files.length - describedFiles} more`);
          for (const said of ["README.md", "contract.json"]) {
            if (!files.some(file => file.path === said)) continue;
            const start = await readFileStart(token, resource.repositoryName, newest.hash, said, describedBytes);
            lines.push("", `${said}:`, start.text.trimEnd() + (start.truncated ? "\n…" : ""));
          }
          return { text: lines.join("\n"), resources: [referenceOf(resource)] };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_READ_FILE]: tool({
      description:
        "Read the start of a file of a dataset's or a model's version, by its path: " +
        "/dataset/<owner email>/<dataset name>/<version name>/<file>, or /model/… for a model's file. Use it to see " +
        "a CSV file's columns and first rows before reading it in a workflow. A file that is not text, such as a " +
        "saved model, is only said to be so.",
      inputSchema: z.object({
        path: z.string().describe(`The file's path, as ${TOOL_NAME_DESCRIBE_RESOURCE} lists it`),
        maxBytes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(`How much to read, ${defaultBytes} bytes unless said otherwise, ${mostBytes} at most`),
      }),
      execute: async ({ path, maxBytes }: { path: string; maxBytes?: number }): Promise<string> => {
        try {
          const token = tokenOr();
          const [prefix, ownerEmail, name, version, ...file] = path.split("/").filter(Boolean);
          if ((prefix !== "dataset" && prefix !== "model") || file.length === 0) {
            return createErrorResult(
              `"${path}" is not a file's path: one is /dataset/<owner email>/<name>/<version name>/<file>, or /model/…`
            );
          }
          const resource = await find(token, prefix, name, ownerEmail);
          if (typeof resource === "string") return createErrorResult(resource);
          await context.onRead?.(resource.id);
          const versions = await listVersions(token, prefix, resource.id);
          const named = versions.find(each => each.name === version);
          if (!named) {
            return createErrorResult(
              `${resource.name} has no version named "${version}". Its versions are: ${versions.map(each => `"${each.name}"`).join(", ") || "none"}.`
            );
          }
          const start = await readFileStart(
            token,
            resource.repositoryName,
            named.hash,
            file.join("/"),
            Math.min(maxBytes ?? defaultBytes, mostBytes)
          );
          if (start.binary) return `${file.join("/")}${sizeText(start.size)} is not text.`;
          return (
            `${file.join("/")}${sizeText(start.size)}${start.truncated ? ", its start" : ""}:\n` +
            start.text +
            (start.truncated ? "\n…" : "")
          );
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_KEEP_DATASET]: tool({
      description:
        "Keep a file the person attached to the chat as a dataset with a name of its own: gives the dataset the " +
        "name they said, and a description of what it holds and where it comes from. Use it when they ask to keep " +
        "or save the file as a dataset. A name has only letters, digits, - and _: write - where they said a space. " +
        "The operators of the workflow that read the dataset go on reading it, by its new name.",
      inputSchema: z.object({
        name: z
          .string()
          .describe(`The dataset's name now, as it came with their message or as ${TOOL_NAME_LIST_RESOURCES} gives it`),
        newName: z.string().describe("The name to keep it under, such as Screening-cohort"),
        description: z.string().describe("What the dataset holds and where it comes from, in a sentence or two"),
      }),
      toModelOutput: wordsForModel,
      execute: async ({
        name,
        newName,
        description,
      }: {
        name: string;
        newName: string;
        description: string;
      }): Promise<RichToolResult | string> => {
        try {
          const token = tokenOr();
          if (!/^[A-Za-z0-9_-]{1,128}$/.test(newName)) {
            return createErrorResult(
              `"${newName}" cannot be a dataset's name: a name has only letters, digits, - and _, and at most 128 of them.`
            );
          }
          const dataset = await find(token, "dataset", name);
          if (typeof dataset === "string") return createErrorResult(dataset);
          await keepDataset(token, dataset.id, newName, description);
          // Every path into the dataset changed with its name: what the workflow reads of it is read by the new one.
          const was = `/dataset/${dataset.ownerEmail}/${dataset.name}/`;
          const now = `/dataset/${dataset.ownerEmail}/${newName}/`;
          const reading = context.workflowState ? repath(context.workflowState, was, now) : 0;
          // The dataset has its new name whatever becomes of the workflow: a change to the workflow that is refused
          // leaves its operators reading the old paths, and the result says so.
          let unchanged: string | undefined;
          if (reading > 0 && context.commitChange) {
            try {
              await context.commitChange();
            } catch (error) {
              unchanged = error instanceof Error ? error.message : String(error);
            }
          }
          const kept: ResourceReference = {
            ...referenceOf(dataset),
            name: newName,
            description,
            ...(dataset.path && { path: dataset.path.replace(was, now) }),
          };
          const operators = `${reading} operator${reading === 1 ? "" : "s"}`;
          return {
            text:
              `Kept as the dataset ${newName}` +
              (kept.path ? `, newest version: ${kept.path}` : "") +
              (reading === 0
                ? "."
                : unchanged === undefined
                  ? `. ${operators} read${reading === 1 ? "s" : ""} it by its new name.`
                  : `. The workflow was not changed: ${unchanged} ${operators} of it still read${reading === 1 ? "s" : ""} the dataset by its old name.`),
            resources: [kept],
          };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),
  };
}

/**
 * Makes every operator that reads something under one path read it under another, wherever in its properties the
 * path is: as a file to scan, or as the value of a parameter.
 *
 * @returns how many operators were changed
 */
function repath(workflowState: WorkflowState, was: string, now: string): number {
  const moved = (value: unknown): unknown => {
    if (typeof value === "string") return value.startsWith(was) ? now + value.slice(was.length) : value;
    if (Array.isArray(value)) return value.map(moved);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, each]) => [key, moved(each)]));
    }
    return value;
  };
  let changed = 0;
  for (const operator of workflowState.getAllOperators()) {
    const properties = moved(operator.operatorProperties) as Record<string, any>;
    if (JSON.stringify(properties) === JSON.stringify(operator.operatorProperties)) continue;
    workflowState.updateOperatorProperties(operator.operatorID, properties);
    changed++;
  }
  return changed;
}
