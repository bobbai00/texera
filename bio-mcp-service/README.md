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

# Texera Bio MCP Service

`bio-mcp-service` is a standalone Bun microservice that exposes biomedical
research tools through the standard Model Context Protocol streamable HTTP
transport. It came from the Texera 2.0 prototype (branch `texera-2-0`, same
folder). Added here: a Dockerfile, and the agent service's Prettier rules, by
which the sources are formatted.

The agent service does not import BioMCP source directly. Instead, it connects
to this service with the official `@modelcontextprotocol/sdk` MCP client and
discovers tools through `tools/list`. The tools ask their sources over the
internet: PubMed, Ensembl, UniProt and others.

## Run Locally

```bash
bun install
bun run start
```

By default the service listens on `http://localhost:3010/mcp`.

## Run In Docker

From the repository root:

```bash
docker build -f bio-mcp-service/Dockerfile -t texera-bio-mcp-service .
```

The image listens on port 23010 at `/bio-mcp`. The React app's end-to-end
stack runs it so (`frontend-react/e2e/stack/compose.yml`).

## Configuration

| Variable | Default | Detail |
| --- | --- | --- |
| `PORT` | `3010` | HTTP port for the MCP service. |
| `MCP_PATH` | `/mcp` | Streamable HTTP MCP endpoint path. |
| `BIOMCP_API_KEY` | unset | Optional shared key required for MCP requests. |
| `API_KEY` | unset | Alternate optional shared key. |
| `OMIM_API_KEY` | unset | Enables OMIM-backed clinical search. |
| `ENABLE_PLACEHOLDER_TOOLS` | `false` | Enables placeholder-backed sequence alignment and protein-structure tools. |
| `ENABLE_OMIM_PLACEHOLDER` | `false` | Enables OMIM search without `OMIM_API_KEY`. |
| `ENABLE_BLAST_PLACEHOLDER` | `false` | Enables placeholder BLAST tool. |

## Health

```bash
curl http://localhost:3010/healthcheck
```

The health response includes the current enabled MCP tool names.

## Agent Integration

Name the service to `agent-service`, with its key as a header where it has one:

```bash
AGENT_MCP_SERVERS='{"biomcp": {"url": "http://localhost:3010/mcp", "headers": {"x-api-key": "<key>"}}}'
```

An agent in a workflow's chat then has the service's tools under their own
names, such as `search_pubmed`, beside its own. A tool whose name one of the
agent's own has is left out. An agent that cannot reach the service works
without it, and the next chat asks again.
