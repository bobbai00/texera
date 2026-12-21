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

import { linkOptions } from "@tanstack/react-router";
import {
  BoxIcon,
  DatabaseIcon,
  FolderGit2Icon,
  FolderKanbanIcon,
  type LucideIcon,
  MessagesSquareIcon,
  PackageIcon,
  ServerIcon,
  WaypointsIcon,
  WorkflowIcon,
} from "lucide-react";
import type { PageTarget } from "@/components/layout/page-link";
import type { ResourceKind } from "@/lib/resource";

/**
 * The classes that draw something in a kind's own color, written out in full so that the build finds each. Its text
 * reads on a card, a popover and a chip under the pointer, and its edge shows against a card, the canvas and a chip
 * under the pointer, in both themes (kinds.test.ts).
 */
export interface KindTone {
  /** Text and icons in the kind's color. */
  text: string;
  /** An edge in the kind's color, such as a chip's. */
  border: string;
}

/** What the app needs to know about a kind of resource to name it, draw it, and link to it. */
export interface ResourceKindInfo {
  /** What one resource of the kind is called, such as "Dataset". */
  singular: string;
  /** The name of the kind's list, and of its place in the navigation. */
  plural: string;
  icon: LucideIcon;
  /** The page that lists the user's resources of the kind. */
  listPage: PageTarget;
  /** The page of one resource of the kind, for a kind whose resources have one. */
  page?: (id: number) => PageTarget;
  /**
   * The page of one resource of the kind at one of its versions, by the version's id, and showing a file of that
   * version, for a kind whose pages show a version.
   */
  versionPage?: (id: number, version: number, file?: string) => PageTarget;
  /**
   * The page of one resource of the kind showing one of its files, by its path from the resource's root, opened at a
   * name it defines where one is given, for a kind that has files and no versions of them.
   */
  filePage?: (id: number, file: string, symbol?: string) => PageTarget;
  /** The page of the lineage of one resource of the kind, for a kind that has one: what it came from and what came of it. */
  lineagePage?: (id: number) => PageTarget;
  /** Whether a resource of the kind can be public, for anyone to find in the kind's list and open, signed in or not. */
  canBePublic: boolean;
  /**
   * The kind's own color, for a kind whose resources the canvas draws as chips around an operator's card: what it
   * reads, and what it was made from.
   */
  tone?: KindTone;
}

/**
 * Every kind of resource. This is the one place that says which pages of a kind are in React: the others point
 * to the Angular app, by the paths of its app-routing.constant.ts.
 */
export const resourceKinds = {
  workflow: {
    singular: "Workflow",
    plural: "Workflows",
    icon: WorkflowIcon,
    listPage: linkOptions({ to: "/workflows" }),
    page: id => linkOptions({ to: "/workflows/$workflowId", params: { workflowId: id } }),
    lineagePage: id => linkOptions({ to: "/workflows/$workflowId/lineage", params: { workflowId: id } }),
    canBePublic: true,
  },
  dataset: {
    singular: "Dataset",
    plural: "Datasets",
    icon: DatabaseIcon,
    listPage: linkOptions({ to: "/datasets" }),
    page: id => linkOptions({ to: "/datasets/$datasetId", params: { datasetId: id } }),
    versionPage: (id, version, file) =>
      linkOptions({ to: "/datasets/$datasetId", params: { datasetId: id }, search: { version, file } }),
    lineagePage: id => linkOptions({ to: "/datasets/$datasetId/lineage", params: { datasetId: id } }),
    canBePublic: true,
    tone: { text: "text-kind-dataset", border: "border-kind-dataset" },
  },
  model: {
    singular: "Model",
    plural: "Models",
    icon: BoxIcon,
    listPage: linkOptions({ to: "/models" }),
    page: id => linkOptions({ to: "/models/$modelId", params: { modelId: id } }),
    versionPage: (id, version, file) =>
      linkOptions({ to: "/models/$modelId", params: { modelId: id }, search: { version, file } }),
    lineagePage: id => linkOptions({ to: "/models/$modelId/lineage", params: { modelId: id } }),
    canBePublic: true,
    tone: { text: "text-kind-model", border: "border-kind-model" },
  },
  "computing-unit": {
    singular: "Computing unit",
    plural: "Computing units",
    icon: ServerIcon,
    listPage: linkOptions({ to: "/computing-units" }),
    // A unit has no page of its own: all there is to it is in the list.
    canBePublic: false,
  },
  // A chat with the agent, which the Texera API calls a conversation.
  conversation: {
    singular: "Chat",
    plural: "Chats",
    icon: MessagesSquareIcon,
    // The user's chats are listed in the navigation, beside the page the app opens on, where a new one starts.
    listPage: linkOptions({ to: "/" }),
    // A chat opens on that page, which moves on to the editor of the chat's workflow once the chat has one.
    page: id => linkOptions({ to: "/", search: { chat: id } }),
    // No chat is public: a chat is for the people it is shared with.
    canBePublic: false,
  },
  // A repository on GitHub, or anything else kept outside Texera, that Texera refers to at one revision.
  "external-resource": {
    singular: "External resource",
    plural: "External resources",
    icon: FolderGit2Icon,
    listPage: linkOptions({ to: "/external-resources" }),
    page: id => linkOptions({ to: "/external-resources/$resourceId", params: { resourceId: id } }),
    filePage: (id, file, symbol) =>
      linkOptions({
        to: "/external-resources/$resourceId",
        params: { resourceId: id },
        search: { file, ...(symbol && { symbol }) },
      }),
    lineagePage: id => linkOptions({ to: "/external-resources/$resourceId/lineage", params: { resourceId: id } }),
    // Everyone's public ones are found by the Dashboard Service's search, which knows nothing of what the catalog
    // alone keeps.
    canBePublic: false,
    tone: { text: "text-kind-external-resource", border: "border-kind-external-resource" },
  },
  // A place for one piece of work that several people share: whoever it is shared with reaches everything in it.
  project: {
    singular: "Project",
    plural: "Projects",
    icon: FolderKanbanIcon,
    listPage: linkOptions({ to: "/projects" }),
    page: id => linkOptions({ to: "/projects/$projectId", params: { projectId: id } }),
    // Making a project public would publish everything in it at once, so it is shared with named people only.
    canBePublic: false,
  },
  // A Python environment: what an operator's Python runs with, each version adding packages to the one it is based on.
  environment: {
    singular: "Environment",
    plural: "Environments",
    icon: PackageIcon,
    listPage: linkOptions({ to: "/environments" }),
    page: id => linkOptions({ to: "/environments/$environmentId", params: { environmentId: id } }),
    // A version is shown by its number within the environment.
    versionPage: (id, version) =>
      linkOptions({ to: "/environments/$environmentId", params: { environmentId: id }, search: { version } }),
    // The built-in ones are for every signed-in user, but not for guests: no environment is public in the app's sense.
    canBePublic: false,
  },
  // A graph of resources that people and agents work on together, where each operation leads from what it reads to
  // what it makes (design/session.md).
  session: {
    singular: "Session",
    plural: "Sessions",
    icon: WaypointsIcon,
    listPage: linkOptions({ to: "/sessions" }),
    page: id => linkOptions({ to: "/sessions/$sessionId", params: { sessionId: id } }),
    // A session is for the people it is shared with, as a chat is.
    canBePublic: false,
  },
} satisfies Record<ResourceKind, ResourceKindInfo>;

/**
 * The kinds the app leaves out of what it lists as a user's work for now: the navigation, and a project's contents.
 * Their pages stay, for a link that leads to one, such as a workflow's lineage.
 */
export const unlistedKinds: ReadonlySet<ResourceKind> = new Set<ResourceKind>(["external-resource"]);

/**
 * The kinds whose resources have a lineage page, each with a `lineagePage` above. Written out, not read off the table:
 * the table's pages are typed by the routes, and the lineage routes are typed by this.
 */
export type LineageKind = Extract<ResourceKind, "workflow" | "dataset" | "model" | "external-resource">;

/** What the app knows of a kind by the name the Texera API gives it: nothing, of a kind the API has and the app does not. */
function kindInfo(kind: string): ResourceKindInfo | undefined {
  return Object.hasOwn(resourceKinds, kind) ? resourceKinds[kind as ResourceKind] : undefined;
}

/** The page of a resource of any kind, if the app has pages for its kind. */
export function resourcePage({ kind, id }: { kind: string; id: number }): PageTarget | undefined {
  return kindInfo(kind)?.page?.(id);
}

/**
 * What a resource of a kind is called within a sentence, such as "workflow", "chat" or "computing unit": by the
 * app's own name for the kind, or, for a kind the Texera API has and the app does not, by the API's word for it.
 */
export function kindWord(kind: string): string {
  return kindInfo(kind)?.singular.toLowerCase() ?? kind.replace(/-/g, " ");
}
