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

# Texera MCP Server

`mcp-service` is a standalone Bun service that gives agents the Texera API as tools, over the Model Context
Protocol's streamable HTTP transport. Its tools are the operations that the contract in [`api/`](../api) marks with
`x-mcp`. Today those find and read resources (`search_resources`, `get_resource`, `list_versions`), share them
(`list_access`, `share_resource`, `unshare_resource`, `find_user`), read what a chat made and read
(`get_conversation_resources`), add and read external resources (`add_external_resource`,
`list_external_resource_files`, `read_external_resource_file`), list, read and create Python environments
(`list_environments`, `get_environment_version`, `create_environment`), read and change a workflow
(`get_workflow`, `edit_workflow`, `list_operator_types`, `get_operator_schemas`), execute it and read how it went
(`execute_workflow`, `get_execution`, `read_execution_result`), and read what executions recorded of an operation
(`list_operator_executions`, `get_operator_execution_history`). It is laid out as
[`bio-mcp-service/`](../bio-mcp-service) is.

## How A Call Is Made

1. **The table**: `src/gen/tools.gen.ts` is generated from the contract. For each tool it holds the name, the
   description, the JSON Schema of the arguments, the HTTP method and path of the operation, and which argument goes
   into the path, the query or the JSON body. The server lists exactly these tools and knows none by name.
2. **The request**: a tool call is one request to the Texera API at `TEXERA_API_ENDPOINT`, made by the generated
   client in `src/gen/`. A call that lacks an argument the tool needs, or has one the tool does not have, is
   answered as a tool error and asks nothing of the API.
3. **The caller**: the server has no token of its own. The `Authorization` header of the MCP request goes to the
   Texera API unchanged, and so do the headers below, which say which agent calls and what for (`src/caller.ts`). A
   request without `Authorization` is refused with 401.
4. **The answer**: what the API answers is the tool's result, as JSON text. An answer that is not 2xx is a tool
   error with the API's message, its status and its code, such as `No resource has the rid 7. (404, not_found)`.
5. **No state**: every MCP request is answered on its own, with JSON. There is no stream, so the endpoint answers
   POST only, and any number of copies can stand behind one address. The session id a client is given as it connects
   holds the client's name and nothing else, so no copy has to remember it.

## Start Locally

```bash
bun install
bun run start
```

By default the service listens on `http://localhost:9099/mcp` and calls the Texera API at
`http://localhost:8080/api`.

## Build The Image

From the repository root:

```bash
docker build -f mcp-service/Dockerfile -t texera-mcp-service .
```

The image listens on port 9099 at `/mcp`.

## Configuration

| Variable | Default | Detail |
| --- | --- | --- |
| `TEXERA_API_ENDPOINT` | `http://localhost:8080/api` | Where the Texera API is: the gateway, with the path the services mount the API at. |
| `PORT` | `9099` | HTTP port of the service. |
| `MCP_PATH` | `/mcp` | Path of the streamable HTTP MCP endpoint. |
| `IDLE_TIMEOUT_SECONDS` | `255` | How long a call may wait for the Texera API before Bun closes the connection. Bun allows at most 255. |

## Health

```bash
curl http://localhost:9099/healthcheck
```

The answer names the tools the service has. It needs no token.

## Agent Integration

An MCP client connects to `http://<host>:9099/mcp` and sends these headers with every request. All but the first can
be left out.

| Header | Holds |
| --- | --- |
| `Authorization` | The token of the user the agent works for, by which the Texera API checks what it may do. |
| `Texera-Agent` | The agent's name, as people see it among those at work on a workflow and beside what it did. Left out, it is the name the MCP client gives as it connects. |
| `Texera-Agent-Mode` | `manual`, the usual one, where a person approves each execution the agent asks for before it starts, or `auto`, where none is asked about. |
| `Texera-Conversation` | In a chat, the rid of its conversation: the one the call is made for. |
| `Texera-Message` | In a chat, the place of the message the agent answers. |

## An Agent Outside Texera

An MCP client that can send a header with its requests, such as Claude Code, uses the server as one person's own
agent: it may do what that person may do. On a deployment the endpoint is the gateway's `/api/mcp`.

1. **A token**: sign in as that person, and take `accessToken` from the answer.

   ```bash
   curl -s http://<host>/api/auth/login -H 'Content-Type: application/json' -d '{"username": "<login>", "password": "<password>"}'
   ```

2. **The client's configuration**: for Claude Code a file such as `texera.mcp.json`, kept out of the repository
   because it holds the token.

   ```json
   {
     "mcpServers": {
       "texera": {
         "type": "http",
         "url": "http://<host>/api/mcp",
         "headers": { "Authorization": "Bearer <token>" }
       }
     }
   }
   ```

3. **The client**: Claude Code takes the file with `--mcp-config`, and names each tool `mcp__texera__<tool>`.

   ```bash
   claude --mcp-config texera.mcp.json
   ```

Claude Code can also keep the server, for every folder, with no token in its settings: the server's entry names a
command that signs in each time Claude Code connects (`headersHelper`), so the sign-in does not run out. For one of
the examples' people that command is `bin/texera-2-0/examples/mcp_headers.py`, here for bob. Both paths are
absolute.

```bash
claude mcp add-json --scope user texera '{"type": "http", "url": "http://<host>/api/mcp", "headersHelper": "<python3> <repository>/bin/texera-2-0/examples/mcp_headers.py bob"}'
```

`claude mcp get texera` says whether it connects, a session started after that has the tools, and
`claude mcp remove texera -s user` takes the server out again.

Whoever has a workflow open sees such an agent at work on it by its name, as `Claude Code, for bob`, and sees each
change as the agent makes it. `get_workflow` reads the workflow as it is being edited, and `edit_workflow` changes it
with one batch: operations to add or change, each with its settings and with what it reads, and what to delete.

`execute_workflow` takes the workflow and a computing unit. In manual mode the execution waits on the canvas until the
person the agent works for approves it, or someone else who may change the workflow. To let the agent execute without
asking, its entry in the client's configuration has the header `"Texera-Agent-Mode": "auto"` too. The call answers
once the execution has ended, or after the wait it was given with the execution as it stands by then, which
`get_execution` reads again. `read_execution_result` reads the rows of a result it kept.

## Tests

```bash
bun test
bun run typecheck
bun run format:check
```

The tests start the server beside a stand-in for the Texera API and call it with the official MCP client.

## Adding A Tool

A tool is added in the contract, never here: see [`api/README.md`](../api/README.md). `src/gen/` is generated by
`cd api && bun run generate` and is not edited by hand.
