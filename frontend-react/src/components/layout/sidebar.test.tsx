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
import { DatabaseIcon, MessageSquarePlusIcon, WorkflowIcon } from "lucide-react";
import { describe, expect, it } from "vitest";
import { admin } from "@/testing/fixtures";
import { renderApp, renderWithProviders } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";
import { type NavigationGroup, Sidebar } from "./sidebar";

const navigation: NavigationGroup[] = [
  {
    label: "Your work",
    items: [
      { label: "Workflows", icon: WorkflowIcon, page: { to: "/workflows" } },
      { label: "Datasets", icon: DatabaseIcon, page: { to: "/datasets" } },
    ],
  },
  {
    label: "Chats",
    items: [{ label: "New chat", icon: MessageSquarePlusIcon, page: { to: "/" }, rail: true }],
  },
];

const zoe = { name: "Zoë Ångström", email: "zoe@example.com" };

describe("Sidebar", () => {
  it("has the way home, the pages under their headings, and the user at its foot", () => {
    renderWithProviders(
      <Sidebar
        user={zoe}
        navigation={navigation}
      />
    );

    expect(screen.getByRole("link", { name: "Texera" })).toHaveAttribute("href", "/");
    const work = within(screen.getByRole("navigation", { name: "Main" })).getByRole("list", { name: "Your work" });
    expect(
      within(work)
        .getAllByRole("link")
        .map(link => link.textContent)
    ).toEqual(["Workflows", "Datasets"]);
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent("Zoë Ångström");
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent("zoe@example.com");
  });

  it("folds to a rail of the pages kept at hand, and this browser keeps it folded until it is unfolded", async () => {
    const { user, unmount } = renderWithProviders(
      <Sidebar
        user={zoe}
        navigation={navigation}
      />
    );

    await user.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    const rail = screen.getByRole("navigation", { name: "Main" });
    expect(
      within(rail)
        .getAllByRole("link")
        .map(link => link.getAttribute("aria-label"))
    ).toEqual(["New chat"]);
    expect(screen.queryByRole("list", { name: "Your work" })).not.toBeInTheDocument();
    unmount();

    // Another page, or the next visit, starts folded.
    const again = renderWithProviders(
      <Sidebar
        user={zoe}
        navigation={navigation}
      />
    );
    await again.user.click(screen.getByRole("button", { name: "Expand sidebar" }));
    expect(screen.getByRole("list", { name: "Your work" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Expand sidebar" })).not.toBeInTheDocument();
  });

  it("switches between the light and the dark theme from the user's menu", async () => {
    const { user } = renderWithProviders(
      <Sidebar
        user={admin}
        navigation={navigation}
      />
    );

    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Dark theme" }));
    expect(document.documentElement).toHaveClass("dark");

    await user.click(screen.getByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Light theme" }));
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("shows the user's email in their menu", async () => {
    const { user } = renderWithProviders(
      <Sidebar
        user={zoe}
        navigation={navigation}
      />
    );

    await user.click(screen.getByRole("button", { name: "Account" }));

    expect(await screen.findByRole("menu")).toHaveTextContent("zoe@example.com");
  });

  it("offers someone who is not signed in the way to sign in and back to the page, and the theme", async () => {
    const { user } = renderWithProviders(<Sidebar navigation={navigation} />);

    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute("href", "/sign-in?redirect=%2F");
    expect(screen.queryByRole("button", { name: "Account" })).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Dark theme" }));
    expect(document.documentElement).toHaveClass("dark");
    await user.click(screen.getByRole("button", { name: "Light theme" }));
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("signs the user out from their menu, which opens the sign-in page from a page that only users have", async () => {
    const { user } = renderApp("/computing-units", { signedIn: signedInUserFor(admin) });

    await user.click(await screen.findByRole("button", { name: "Account" }));
    await user.click(await screen.findByRole("menuitem", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(localStorage.getItem("access_token")).toBeNull();
  });
});
