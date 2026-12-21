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
import { http, HttpResponse } from "msw/http";
import { describe, expect, it } from "vitest";
import { admin, newcomer, reader } from "@/testing/fixtures";
import { renderApp } from "@/testing/render";
import { server } from "@/testing/server";
import { signedInUserFor } from "@/testing/sign-in";

// The pages that only a user has, such as the computing units. The page of a kind that can be public is open to a
// guest too (_anyone.test.tsx).
describe("the pages for signed-in users", () => {
  it("send a visitor without a sign-in to sign in, and remember where they were going", async () => {
    const { router } = renderApp("/computing-units");

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/sign-in");
    expect(router.state.location.search).toEqual({ redirect: "/computing-units" });
  });

  it("send an account that is not active yet to the inactive page, where it can sign out", async () => {
    const { user } = renderApp("/computing-units", { signedIn: signedInUserFor(newcomer) });

    expect(await screen.findByRole("heading", { name: "Your account is not active yet" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
  });

  it("drop an expired token and ask to sign in again", async () => {
    renderApp("/computing-units", { signedIn: signedInUserFor(admin, { expiresAt: Date.now() - 60_000 }) });

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(localStorage.getItem("access_token")).toBeNull();
  });

  it("show the shell: the navigation, which leaves for the Angular app where React has no page yet, and the user", async () => {
    renderApp("/datasets", { signedIn: signedInUserFor(reader) });

    expect(await screen.findByRole("heading", { name: "Datasets" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Account" })).toHaveTextContent(reader.name);
    const navigation = screen.getByRole("navigation", { name: "Main" });
    const links = within(navigation)
      .getAllByRole("link")
      .map(link => [link.textContent, link.getAttribute("href")]);
    expect(links).toEqual([
      // The page of a kind lists what the user may open of it: their own, what is shared with them, what is public.
      ["Sessions", "/sessions"],
      ["Workflows", "/workflows"],
      ["Datasets", "/datasets"],
      ["Models", "/models"],
      ["Computing units", "/computing-units"],
      ["Projects", "/projects"],
      ["Environments", "/environments"],
      ["Quota", "/quota"],
      // Under their work, their chats with the agent: the way to a new one, then the ones they have.
      ["New chat", "/"],
    ]);
  });

  it("show an administrator the administration pages too, those still in the Angular app by its paths", async () => {
    renderApp("/datasets", { signedIn: signedInUserFor(admin) });

    const administration = await screen.findByRole("list", { name: "Admin" });
    const links = within(administration)
      .getAllByRole("link")
      .map(link => [link.textContent, link.getAttribute("href")]);
    expect(links).toEqual([
      ["Users", "/admin/users"],
      ["Executions", "/admin/executions"],
      ["Computing units", "/admin/computing-units"],
      ["Gmail", "/admin/gmail"],
      ["Settings", "/admin/settings"],
      ["CU images", "/admin/cu-image"],
    ]);
  });

  it("open a chat with the agent at the home page", async () => {
    const { router } = renderApp("/", { signedIn: signedInUserFor(admin) });

    const chat = await screen.findByRole("region", { name: "Agent" });
    expect(within(chat).getByRole("textbox", { name: "Message the agent" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  });

  it("go to sign in when the sign-in ends in another tab or in the Angular app", async () => {
    renderApp("/computing-units", { signedIn: signedInUserFor(admin) });
    await screen.findByRole("heading", { name: "Computing units" });

    localStorage.removeItem("access_token");
    window.dispatchEvent(new StorageEvent("storage", { key: "access_token", newValue: null }));

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
  });

  it("go to sign in when the server rejects the token as the first page loads", async () => {
    server.use(http.get("/api/computing-unit", () => new HttpResponse(null, { status: 401 })));

    const { router } = renderApp("/computing-units", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByRole("heading", { name: "Sign in to Texera" })).toBeInTheDocument();
    expect(router.state.location.search).toEqual({ redirect: "/computing-units" });
  });
});
