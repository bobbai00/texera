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

import type { Locator, Page } from "@playwright/test";

/**
 * The React app's page of an external resource, a repository on GitHub that Texera refers to at a commit, used as a
 * person would: found by roles, labels and text alone.
 */
export class ExternalResourcePage {
  readonly page: Page;
  /** What the page says of where the resource is kept: the provider, its address, the commit. */
  readonly origin: Locator;
  /** Its files, as a tree. */
  readonly files: Locator;

  constructor(page: Page) {
    this.page = page;
    this.origin = page.getByRole("region", { name: "Where it is from", exact: true });
    this.files = page.getByRole("list", { name: "Files", exact: true });
  }

  /** What is shown of a file of it, by the file's name. */
  file(name: string): Locator {
    return this.page.getByRole("region", { name: `Preview of ${name}`, exact: true });
  }

  /** The text of a file of code, as it is shown, by the file's name. */
  code(name: string): Locator {
    return this.file(name).getByRole("textbox", { name: `Text of ${name}` });
  }

  /** The commit it is pinned at, as the page says it, shortened, with the whole of it as its title. */
  commit(revision: string): Locator {
    return this.origin.getByTitle(revision, { exact: true });
  }
}
