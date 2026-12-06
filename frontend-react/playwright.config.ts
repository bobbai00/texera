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

import { defineConfig, devices } from "@playwright/test";
import { gateway } from "./e2e/support/backend.ts";
import type { Options } from "./e2e/support/fixtures.ts";

// The end-to-end tests run against a real backend, `yarn stack:up`, whose gateway serves both apps.
// Each project runs the same scenarios: "react" on this app, "angular" on the app it replaces. "demo",
// "brain-imaging-demo" and "external-resource-demo" are each one long scenario on this app, which wait until the others
// are over, and then each other.
const reactApp = { appKind: "react", baseURL: process.env.E2E_REACT_URL ?? `${gateway}/alpha/` } as const;
/** The demo of bin/texera-2-0/examples/diabetes: for minutes, its agent executes one workflow after another. */
const demo = "ai/diabetes-demo.spec.ts";
/** The demo of bin/texera-2-0/examples/brain-imaging, which does the same in neuroscience. */
const brainImagingDemo = "ai/brain-imaging-demo.spec.ts";
/** A repository on GitHub turned into a workflow on the same demo's data, and feedback on one of its operators. */
const externalResourceDemo = "ai/external-resource-demo.spec.ts";

export default defineConfig<Options>({
  testDir: "./e2e",
  globalSetup: "./e2e/support/global-setup.ts",
  fullyParallel: true,
  // The backend runs on the same machine as the browsers: with more of them at once, it slows past the tests' waits
  // (a save, an upload, a run's record). --workers sets another number.
  workers: 2,
  // Executing a workflow on a computing unit that is busy with the other tests' can take a while.
  timeout: 90_000,
  forbidOnly: !!process.env.CI,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    ...devices["Desktop Chrome"],
    channel: "chrome",
    trace: "retain-on-failure",
  },
  projects: [
    {
      name: "react",
      // The build at /alpha/ on the gateway, or a dev server: E2E_REACT_URL=http://localhost:5173/alpha/
      use: reactApp,
      testIgnore: [demo, brainImagingDemo, externalResourceDemo],
    },
    {
      name: "angular",
      use: { appKind: "angular", baseURL: `${gateway}/` },
      // What the React app does beside the Angular one, and its workflow editor, public pages and projects, which are
      // its own.
      testIgnore: ["migration/**", "workflow/**", "compute/**", "public/**", "ai/**", "project/**"],
    },
    {
      // Beside the other tests, the demo's executions keep the one engine busy past their waits, and they its own.
      // --project=demo --no-deps runs it alone.
      name: "demo",
      use: reactApp,
      testMatch: [demo],
      dependencies: ["react", "angular"],
    },
    {
      // After the other demo, for the same reason: --project=brain-imaging-demo --no-deps runs it alone.
      name: "brain-imaging-demo",
      use: reactApp,
      testMatch: [brainImagingDemo],
      dependencies: ["demo"],
    },
    {
      // After the brain-imaging demo, whose data it executes on: --project=external-resource-demo --no-deps runs it
      // alone.
      name: "external-resource-demo",
      use: reactApp,
      testMatch: [externalResourceDemo],
      dependencies: ["brain-imaging-demo"],
    },
  ],
});
