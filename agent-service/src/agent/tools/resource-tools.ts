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
// header, a model's README or its contract. A dataset or a model is named by its id, its rid, and a version by its
// number, its vno: a workflow reads a version by the two. Each is asked with the user's own token, so the agent finds
// what the user may read and nothing else.

import { z } from "zod";
import { tool } from "ai";
import {
  getResource,
  keepDataset,
  listFiles,
  listResources,
  listVersions,
  readFileStart,
  type ResourceKind,
  type ResourceVersion,
} from "../../api/resource-api";
import { resourceLink, type ResourceReference } from "../../types/chat";
import { createErrorResult, wordsForModel, type RichToolResult } from "./tools-utility";

export const TOOL_NAME_LIST_RESOURCES = "list_resources";
export const TOOL_NAME_DESCRIBE_RESOURCE = "describe_resource";
export const TOOL_NAME_READ_FILE = "read_file";
export const TOOL_NAME_KEEP_DATASET = "keep_as_dataset";

export interface ResourceToolContext {
  /** The token of the user the agent works for now. */
  token: () => string | undefined;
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

/**
 * A resource as a tool's words give it to the agent: its name, what it is, its rid and its newest version's vno, which
 * a workflow reads it by, and its link, which an answer recommends it by.
 */
function line(resource: ResourceReference): string {
  const made = [resource.framework, resource.format].filter(Boolean).join(", ");
  return (
    `- ${resource.name}${made ? ` [${made}]` : ""} (rid ${resource.id}, owner: ${resource.ownerEmail})` +
    (resource.description ? `\n  ${resource.description}` : "") +
    (resource.vno !== undefined
      ? `\n  newest version: vno ${resource.vno} "${resource.version}"`
      : "\n  no version yet") +
    `\n  link: ${resourceLink(resource.kind, resource.id)}`
  );
}

/** A resource's versions, each by its vno and its name, as the tools list them. */
function versionsText(versions: ResourceVersion[]): string {
  return versions.map(version => `vno ${version.vno} "${version.name}"`).join(", ") || "none";
}

function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return "";
  if (bytes < 1024) return ` (${bytes} bytes)`;
  if (bytes < 1024 * 1024) return ` (${(bytes / 1024).toFixed(1)} KB)`;
  return ` (${(bytes / 1024 / 1024).toFixed(1)} MB)`;
}

/**
 * The dataset or the model a name is of: the user's own first, when several owners have one of that name.
 *
 * @throws when there is none, saying which there are
 */
async function find(token: string, kind: ResourceKind, name: string, ownerEmail?: string): Promise<ResourceReference> {
  const all = await listResources(token, kind);
  const named = all.filter(
    each => each.name.toLowerCase() === name.toLowerCase() && (!ownerEmail || each.ownerEmail === ownerEmail)
  );
  if (named.length === 0) {
    throw new Error(
      `There is no ${kind} named "${name}"${ownerEmail ? ` owned by ${ownerEmail}` : ""}. The ${kind}s are: ` +
        `${all.map(each => each.name).join(", ") || "none"}.`
    );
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
        "its rid, its description and its newest version's vno. Use it to find what there is before building on it, " +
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
            resources: found,
          };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_DESCRIBE_RESOURCE]: tool({
      description:
        "Describe one dataset or model: its rid, its versions each with its vno, the files of its newest version, " +
        "or of the version you name, with their sizes, and what that version's README.md and, for a model, its " +
        "contract.json say. A model's contract names the columns it reads and the columns it adds. Use it before " +
        "reading a dataset's file or applying a model.",
      inputSchema: z.object({
        kind: kindSchema,
        name: z.string().describe(`The name of the dataset or the model, as ${TOOL_NAME_LIST_RESOURCES} gives it`),
        ownerEmail: z.string().optional().describe("Its owner's email, when several owners have one of that name"),
        vno: z
          .number()
          .int()
          .optional()
          .describe("The vno of the version whose files to list. Leave it out for the newest version."),
      }),
      toModelOutput: wordsForModel,
      execute: async ({
        kind,
        name,
        ownerEmail,
        vno,
      }: {
        kind: ResourceKind;
        name: string;
        ownerEmail?: string;
        vno?: number;
      }): Promise<RichToolResult | string> => {
        try {
          const token = tokenOr();
          const resource = await find(token, kind, name, ownerEmail);
          await context.onRead?.(resource.id);
          const versions = await listVersions(token, kind, resource.id);
          const described = vno === undefined ? versions.at(0) : versions.find(each => each.vno === vno);
          if (vno !== undefined && !described) {
            return createErrorResult(
              `${resource.name} has no version ${vno}. Its versions are: ${versionsText(versions)}.`
            );
          }
          const lines = [line(resource)];
          if (!described) return { text: lines.join("\n"), resources: [resource] };
          lines.push(`Versions, newest first: ${versionsText(versions)}`);
          const files = await listFiles(token, kind, resource.id, described.id);
          lines.push(`Files of vno ${described.vno} "${described.name}":`);
          lines.push(...files.slice(0, describedFiles).map(file => `- ${file.path}${sizeText(file.size)}`));
          if (files.length > describedFiles) lines.push(`- … and ${files.length - describedFiles} more`);
          for (const said of ["README.md", "contract.json"]) {
            if (!files.some(file => file.path === said)) continue;
            const start = await readFileStart(token, resource, described.name, said, describedBytes);
            lines.push("", `${said}:`, start.text.trimEnd() + (start.truncated ? "\n…" : ""));
          }
          return { text: lines.join("\n"), resources: [resource] };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),

    [TOOL_NAME_READ_FILE]: tool({
      description:
        "Read the start of a file of a dataset's or a model's version: the resource by its rid, the version by its " +
        `vno, and the file by its name in the version, as ${TOOL_NAME_DESCRIBE_RESOURCE} lists it. Use it to see a ` +
        "CSV file's columns and first rows before reading it in a workflow. A file that is not text, such as a saved " +
        "model, is only said to be so.",
      inputSchema: z.object({
        kind: kindSchema,
        rid: z.number().int().describe("The dataset's or the model's rid"),
        vno: z.number().int().describe("The version's vno"),
        file: z.string().describe(`The file's name in the version, as ${TOOL_NAME_DESCRIBE_RESOURCE} lists it`),
        maxBytes: z
          .number()
          .int()
          .positive()
          .optional()
          .describe(`How much to read, ${defaultBytes} bytes unless said otherwise, ${mostBytes} at most`),
      }),
      execute: async ({
        kind,
        rid,
        vno,
        file,
        maxBytes,
      }: {
        kind: ResourceKind;
        rid: number;
        vno: number;
        file: string;
        maxBytes?: number;
      }): Promise<string> => {
        try {
          const token = tokenOr();
          const { resource, versions } = await getResource(token, kind, rid);
          await context.onRead?.(resource.id);
          const version = versions.find(each => each.vno === vno);
          if (!version) {
            return createErrorResult(
              `${resource.name} has no version ${vno}. Its versions are: ${versionsText(versions)}.`
            );
          }
          const named = file.replace(/^\/+/, "");
          const start = await readFileStart(
            token,
            resource,
            version.name,
            named,
            Math.min(maxBytes ?? defaultBytes, mostBytes)
          );
          if (start.binary) return `${named}${sizeText(start.size)} is not text.`;
          return (
            `${named}${sizeText(start.size)}${start.truncated ? ", its start" : ""}:\n` +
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
        "The dataset keeps its rid, so what a workflow reads of it stays as it is.",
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
          await keepDataset(token, dataset.id, newName, description);
          const kept: ResourceReference = { ...dataset, name: newName, description };
          return {
            text:
              `Kept as the dataset ${newName} (rid ${kept.id})` +
              (kept.vno !== undefined ? `, newest version: vno ${kept.vno} "${kept.version}".` : "."),
            resources: [kept],
          };
        } catch (error) {
          return createErrorResult(error instanceof Error ? error.message : String(error));
        }
      },
    }),
  };
}
