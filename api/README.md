<!--
  ~ Licensed to the Apache Software Foundation (ASF) under one
  ~ or more contributor license agreements.  See the NOTICE file
  ~ distributed with this work for additional information
  ~ regarding copyright ownership.  The ASF licenses this file
  ~ to you under the Apache License, Version 2.0 (the
  ~ "License"); you may not use this file except in compliance
  ~ with the License.  You may obtain a copy of the License at
  ~
  ~   http://www.apache.org/licenses/LICENSE-2.0
  ~
  ~ Unless required by applicable law or agreed to in writing,
  ~ software distributed under the License is distributed on an
  ~ "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  ~ KIND, either express or implied.  See the License for the
  ~ specific language governing permissions and limitations
  ~ under the License.
-->

# Texera API Contract

The TypeSpec files here are the one hand-written description of the Texera API. Everything else is generated from
them and checked in, and a check fails when what is checked in is stale.

```bash
cd api
bun install
bun run generate      # make every generated folder what the contract gives
bun run check-drift   # change nothing; fail when a generated folder is not what the contract gives
bun test              # the tests of the table generator
```

It needs Bun, and Java 17 or later for openapi-generator, whose jar its wrapper downloads from Maven Central the
first time.

## What Is Generated

| Folder | From | Holds |
| --- | --- | --- |
| `api/gen/openapi/` | `tsp compile` | `texera.openapi.yaml`, the contract as OpenAPI 3.0 |
| `resource-catalog-service/src/gen/java/` | openapi-generator (`jaxrs-spec.yaml`, `templates/jaxrs-spec/`) | JAX-RS interfaces (`org.apache.texera.catalog.api`) and Jackson models (`org.apache.texera.catalog.model`) for the service to implement |
| the same, `api/Permissions.java` and `api/Kinds.java` | `scripts/generate-tables.ts` | what each operation asks of the caller, and the kinds |
| `common/workflow-compiler/src/gen/java/` | openapi-generator (the same, with models alone) | Jackson models of a workflow's content (`workflow.tsp`, `org.apache.texera.common.compiler.workflow`), which the workflow compiler reads a workflow with |
| `frontend-react/src/lib/contract/gen/` | `@hey-api/openapi-ts` | types and fetch SDK, and `kinds.gen.ts`: one copy for the React app and for the shared editing service, which runs the app's shared code and does the work of some operations |
| `agent-service/src/api/v1/gen/` | `@hey-api/openapi-ts` | types and fetch SDK |
| `mcp-service/src/gen/` | `@hey-api/openapi-ts` | types and fetch SDK, and `tools.gen.ts`, the MCP tools |

A generated folder holds nothing else: `bun run generate` writes the files in it that differ and removes any file
the contract no longer gives. Each consumer of a client sets the base URL (`/api` in a browser, the gateway
elsewhere) and the bearer token itself, with `client.setConfig`.

## Layout

```
api/
├── main.tsp                 # the service: its title, /v1, the extensions the generators read
├── common.tsp               # ids, and how a failure is told
├── workflow.tsp             # a workflow's content: its resources, operations and reads, which no route carries yet
├── catalog/
│   ├── core.tsp             # the kinds, Resource, pages, versions, the headers that say who calls
│   ├── resources.tsp        # the generic routes: /v1/resources, /v1/{kind}
│   ├── access.tsp           # who a resource is shared with, and the access check
│   ├── users.tsp            # the users a resource can be shared with
│   ├── lineage.tsp          # what a resource was made from, and what was made from it
│   ├── operator-executions.tsp  # the records of what each operation of a workflow executed
│   └── kinds/               # one file per kind that has routes of its own
├── jaxrs-spec.yaml          # how openapi-generator writes the server's side
├── templates/jaxrs-spec/    # the templates that replace the generator's own
└── scripts/                 # generate.ts, and generate-tables.ts with its tests
```

## The Three Extensions

1. **`x-texera-kind`**: on the `ResourceKind` enum, one entry per kind: its name, its plural, and whether it keeps
   versions.
2. **`x-texera-permission`**: on every operation, the least it asks of the caller. `list` and `self` ask only that
   they are signed in (a `list` answers with what they may read); `read`, `write` and `own` ask at least that level on
   the resource the path names. The service checks it before the operation's own code, which may ask more of some
   requests: giving up one's own access asks `read`, and taking back someone else's asks `write`.
3. **`x-mcp`**: on an operation that agents have as a tool: the tool's name in snake_case, its description, and
   `readOnlyHint`.

## Adding A Kind

1. Add its name to `ResourceKind` and its plural to `KindPlural` in `catalog/core.tsp`, and an entry to the
   `x-texera-kind` list on `ResourceKind`. The generator refuses a list that disagrees with either enum.
2. That is all for a kind that only needs the generic routes: `/v1/{kind}`, `/v1/{kind}/{rid}`, its versions and its
   access list answer for it.
3. For a kind that has more to say, add `catalog/kinds/<kind>.tsp` with its models and its routes under its plural,
   and import it in `catalog/main.tsp`. Name every template instance (`model XPage is Page<X>`), answer a page as
   `Ok<XPage> | Error`, and never name a model as an interface is named.
4. Where one of its literal paths has the shape of a generic one, as `/v1/conversations/{rid}` has of
   `/v1/{kind}/{rid}`, declare on it every method the generic one has. A server picks the literal path and may not
   fall back for another method, so the generator refuses a contract that leaves one out.
5. `bun run generate`, then implement the new methods of the generated interfaces in the service.

## Adding A Tool

1. Put `@extension("x-mcp", #{ tool: "the_name", description: "...", readOnlyHint: true })` on the operation. The
   description is what an agent reads to choose the tool; the `@doc` of each parameter and property is what it reads
   to fill the arguments.
2. A tool that changes something says `readOnlyHint: false`, and `destructiveHint` and `idempotentHint` as well.
3. The tool's arguments are the operation's path parameters, its query parameters and the properties of its JSON
   body, as one flat object, so no two of them may have the same name. Headers are not arguments: the MCP server
   passes on the caller's.
4. `bun run generate`. The Texera MCP Server (`mcp-service/`) serves the tool with no change to its code.

## Adding An Operation

Give it an `@operationId` in camelCase, which names its method in the Java interfaces and its function in the
clients, an `x-texera-permission`, and a `@tag`: each tag is one Java interface. Every interface is rooted at the
same path, `/`, and each method carries its whole path, so that a kind's own paths and the generic ones are one
resource to the server. An operation that reads or creates a resource spreads `...ConversationContext`, the optional
`Texera-Conversation` header. One with which an agent works on a workflow spreads `...AgentContext` too: the headers
that say which agent calls, whether a person approves what it executes, and which message it answers.

A body that is not what the contract says never reaches the handler: the catalog refuses it, and says where in it the
mistake is and what belongs there (`BodyInterceptor`). The handler checks what the contract cannot say.

## An Operation Another Service Does The Work Of

The Resource Catalog Service answers every operation of the contract: it is where a request about a resource comes
in and where the caller is checked. Some of the work is another service's to do. Reading, changing and executing a
workflow as it stands is the shared editing service's, which holds each workflow as it is being edited
(`catalog/kinds/workflow.tsp`, `catalog/kinds/execution.tsp`). For such an operation:

1. The catalog's handler is like any other: it implements the generated interface, and the permission filter has
   checked the caller by `x-texera-permission` before it runs.
2. The handler hands the request to the service that does the work, inside the deployment, and answers what that
   service answers: a refusal with its status and its words (`org.apache.texera.catalog.backend`). It passes the
   caller's token along for as long as a service behind it still checks one.
3. That service has no route at the gateway for the operation. It answers in the contract's shapes, which it takes
   from the types generated for it.
