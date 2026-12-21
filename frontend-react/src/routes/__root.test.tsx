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

import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { signOut } from "@/lib/sign-in";
import { admin } from "@/testing/fixtures";
import { renderApp } from "@/testing/render";
import { signedInUserFor } from "@/testing/sign-in";

describe("every page", () => {
  it("forgets the last user's data when the sign-in ends", async () => {
    const { queryClient } = renderApp("/computing-units", { signedIn: signedInUserFor(admin) });
    await screen.findByRole("heading", { name: "Computing units" });
    queryClient.setQueryData(["datasets"], [{ name: "patients" }]);

    signOut();

    await screen.findByRole("heading", { name: "Sign in to Texera" });
    expect(queryClient.getQueryData(["datasets"])).toBeUndefined();
  });

  it("shows the way back from an address that is no page", async () => {
    renderApp("/user/dataset", { signedIn: signedInUserFor(admin) });

    expect(await screen.findByText("This page does not exist.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "datasets" })).toHaveAttribute("href", "/datasets");
    // Areas that are not in React yet are in the Angular app, at the root of the same site.
    expect(screen.getByRole("link", { name: "Texera's home page" })).toHaveAttribute("href", "/");
  });
});
