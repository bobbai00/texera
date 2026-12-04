// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

// External resources: what is kept outside Texera, such as a repository on GitHub, and that Texera
// refers to at one revision. Listing, reading, renaming, sharing and deleting one are the routes
// every kind has (resources.tsp, access.tsp); these are what only this kind has: adding one by its
// address, and reading its files at its revision.

import "@typespec/http";
import "@typespec/openapi";
import "../../common.tsp";
import "../core.tsp";

using Http;
using OpenAPI;

namespace Texera;

@doc("Where an external resource is kept.")
enum ExternalProvider {
  github,
}

@doc("Something kept outside Texera that Texera refers to, pinned at one revision: for now a repository on GitHub. Its name and description are the provider's when it is added.")
model ExternalResource extends Resource {
  provider: ExternalProvider;

  @doc("Its address, as a person opens it: https://github.com/<owner>/<repository>.")
  url: string;

  @doc("The revision it is pinned at: a commit, for a repository. Whatever Texera reads of it is read at this revision.")
  revision: string;

  @doc("The branch or tag whose head the revision was when it was added.")
  ref?: string;

  @doc("How many files it holds at its revision.")
  fileCount: int32;
}

model ExternalResourcePage is Page<ExternalResource>;

@doc("An external resource to add, by its address.")
model AddExternalResource {
  @doc("The address of a public repository on GitHub: https://github.com/<owner>/<repository>, or the address of a branch, folder or file in it, which pins the repository at the head of that branch.")
  url: string;
}

@doc("A file of an external resource at its revision.")
model ExternalFile {
  @doc("The file's path from the resource's root, such as `src/analysis.py`.")
  path: string;

  @doc("Its size, in bytes.")
  size: int64;
}

@doc("The files of an external resource at its revision, in the order of their paths.")
model ExternalFileList {
  items: ExternalFile[];

  @doc("Whether the provider gave fewer files than the resource holds, as for a very large repository.")
  truncated: boolean;
}

@doc("One file of an external resource at its revision.")
model ExternalFileContent {
  path: string;

  @doc("The revision it was read at: the resource's.")
  revision: string;

  @doc("Its size, in bytes.")
  size: int64;

  @doc("Its text: absent when it is not text, or longer than can be read at once.")
  text?: string;

  @doc("Why there is no text, when there is none.")
  withheld?: string;
}

@doc("The external resource that a path names.")
model ExternalResourcePath {
  @doc("The rid of the external resource.")
  @path
  rid: Rid;
}

namespace Routes {
  @tag("External resources")
  @route("/external-resources")
  interface ExternalResourceRoutes {
    @doc("Add an external resource, which the caller owns, by its address, pinned at the revision it is at now. Adding one the caller already added gives that one back as it is.")
    @operationId("addExternalResource")
    @post
    @extension("x-texera-permission", "self")
    @extension(
      "x-mcp",
      #{
        tool: "add_external_resource",
        description: "Add a public GitHub repository as an external resource, by its address, pinned at its current commit, and get it back: its rid, name, description, commit and number of files. Adding one already added gives that one back.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      }
    )
    add(
      @body body: AddExternalResource,
      ...ConversationContext,
      ...ProjectContext,
    ): ExternalResource | Error;

    @doc("List the external resources the caller may read.")
    @operationId("listExternalResources")
    @get
    @extension("x-texera-permission", "list")
    list(...ResourceFilter, ...ConversationContext):
      | Ok<ExternalResourcePage>
      | Error;

    @doc("Read one external resource.")
    @operationId("getExternalResource")
    @get
    @route("/{rid}")
    @extension("x-texera-permission", "read")
    get(...ExternalResourcePath, ...ConversationContext):
      | ExternalResource
      | Error;

    @doc("Change what every kind has in common: the name, the description, whether it is public.")
    @operationId("updateExternalResource")
    @patch
    @route("/{rid}")
    @extension("x-texera-permission", "write")
    update(...ExternalResourcePath, @body body: UpdateResource):
      | ExternalResource
      | Error;

    @doc("Delete an external resource: what Texera keeps of it. The resource itself stays where it is kept.")
    @operationId("deleteExternalResource")
    @delete
    @route("/{rid}")
    @extension("x-texera-permission", "own")
    delete(...ExternalResourcePath): void | Error;

    @doc("List the files of an external resource at its revision.")
    @operationId("listExternalResourceFiles")
    @get
    @route("/{rid}/files")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "list_external_resource_files",
        description: "List the files of an external resource at its commit, each with its path and size. Give a folder's path to list only what is in it.",
        readOnlyHint: true,
      }
    )
    listFiles(
      ...ExternalResourcePath,

      @doc("Only the files under this folder, such as `src/`.")
      @query
      prefix?: string,

      ...ConversationContext,
    ): ExternalFileList | Error;

    @doc("Read one file of an external resource at its revision.")
    @operationId("readExternalResourceFile")
    @get
    @route("/{rid}/file")
    @extension("x-texera-permission", "read")
    @extension(
      "x-mcp",
      #{
        tool: "read_external_resource_file",
        description: "Read one file of an external resource at its commit, by its path: its text, or why there is none, as for a binary file.",
        readOnlyHint: true,
      }
    )
    readFile(
      ...ExternalResourcePath,

      @doc("The file's path from the resource's root, such as `src/analysis.py`.")
      @query
      path: string,

      ...ConversationContext,
    ): ExternalFileContent | Error;
  }
}
