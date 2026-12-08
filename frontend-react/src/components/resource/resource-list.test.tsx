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

import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Resource } from "@/lib/resource";
import { renderWithProviders } from "@/testing/render";
import { spokenText } from "@/testing/text";
import { ResourceList } from "./resource-list";
import { type ResourceView, resourceViews } from "./resource-views";

const day = 24 * 60 * 60 * 1000;
const nov12 = Date.UTC(2026, 10, 12, 12);

const resources: Resource[] = [
  {
    kind: "dataset",
    id: 12,
    name: "iris",
    description: "Iris flowers",
    owner: "ada@example.com",
    isPublic: true,
    createdAt: nov12,
    access: "owner",
    size: 4_551,
  },
  {
    kind: "workflow",
    id: 7,
    name: "Screening",
    description: "",
    owner: "Grace Hopper",
    isPublic: false,
    createdAt: nov12 - day,
    changedAt: nov12 + day,
    access: "view",
    sharedThrough: { kind: "project", id: 40, name: "Lab" },
  },
  {
    kind: "model",
    id: 3,
    name: "iris-tree",
    description: "",
    owner: "grace@example.com",
    ownerName: "Grace Hopper",
    isPublic: true,
    createdAt: nov12 - 2 * day,
    // Changed the day it was made, which the item does not say twice.
    changedAt: nov12 - 2 * day,
    access: "view",
  },
];

/** The items of the list, each as what it says. */
function items() {
  return within(screen.getByRole("list", { name: "Resources" }))
    .getAllByRole("listitem")
    .map(spokenText);
}

describe("ResourceList", () => {
  it.each(Object.keys(resourceViews) as ResourceView[])(
    "says of each resource, as %s, whether it is public, whose it is, the way it came, and what the list knows of it",
    view => {
      renderWithProviders(
        <ResourceList
          label="Resources"
          resources={resources}
          view={view}
        />
      );

      expect(items()).toEqual([
        "iris Public Iris flowers Yours Made Nov 12, 2026 · 4.4 KB",
        "Screening Private Shared by Grace Hopper through the project Lab Made Nov 11, 2026 · changed Nov 13, 2026",
        "iris-tree Public Shared by Grace Hopper Made Nov 10, 2026",
      ]);
      const list = screen.getByRole("list", { name: "Resources" });
      expect(within(list).getByRole("link", { name: "Lab" })).toHaveAttribute("href", "/projects/40");
    }
  );

  it("leaves out that each is public in a list that holds public ones only, as a guest's does", () => {
    renderWithProviders(
      <ResourceList
        label="Resources"
        resources={[resources[2]]}
        view="list"
        publicOnly
      />
    );

    expect(items()).toEqual(["iris-tree Shared by Grace Hopper Made Nov 10, 2026"]);
  });
});
