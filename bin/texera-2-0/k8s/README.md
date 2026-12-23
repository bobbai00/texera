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

# Texera 2.0 On Kubernetes

The chart in `bin/k8s` runs what upstream Texera runs. This folder adds what Texera 2.0 runs besides, which
until now only the Docker Compose test stack had (`frontend-react/e2e/stack`):

1. The React app: Its build, served at `/alpha/` (`frontend-react/Dockerfile`). The address itself sends people
   there.
2. The shared editing service: The rooms the React app's editor and the agent edit a workflow in.
3. The Resource Catalog Service: The unified resource API, `/api/v1`: what every kind of resource shares, and
   conversations.
4. The Texera MCP Server: Texera's API as tools for an MCP client, at `/api/mcp`: the tools the agent works on a
   workflow with, and those of a client a user connects.
5. The Bio MCP service: The biomedical tools the agent has besides.

The result service, which serves the results of executions without a computing unit, is the chart's own.

It also gives the gateway its routes to the first four, and a Service of a fixed name (`gateway-svc`), and
tells the agent service where the gateway, the Texera MCP Server and the Bio MCP service are. Without the first
of those addresses the agent finds no dataset or model on Kubernetes, and without the second it can do nothing to
a workflow.

## How It Is Laid Over The Chart

`templates/` holds chart templates, written as if they were in `bin/k8s/templates`: they use the chart's
helpers and values. `install.sh` copies the chart, puts these templates beside its own, and installs the
result as one Helm release. They are kept here because `bin/k8s` is the engine branch's to change for now
(HANDOVER.md, What Is Left, item 7); moving them into the chart later is a move of files.

The chart itself has four changes: two settings it now takes, `agentService.extraEnv`, since the agent
service's settings were a fixed list, and `gatewayConfig.infrastructure`, the Gateway's own field of that
name, through which `templates/gateway.yaml` says how the gateway's proxy is deployed; the result
service is told the audience of the catalog's tokens (`STORAGE_ICEBERG_CATALOG_REST_TOKEN_AUDIENCE`), as the
Dashboard Service is, since Lakekeeper accepts only tokens for it; and `fileSpace`, which mounts the file
space on the file service, the unit manager and the compiling service, since a layer adds templates and
cannot change a deployment of the chart's own ([The File Space](#the-file-space)).

## How The Gateway Is Reached

As the chart leaves it, Envoy Gateway asks the cluster for a load balancer, whose name the cluster picks and
changes whenever it makes the load balancer again. With `gatewayNodePort.enabled`, the gateway listens on one
port of every node instead (30080), and the cluster is asked for no load balancer: one made outside the
cluster sends to that port and keeps its name. `../aws` does that, and so does the local cluster below with
a port of this machine.

## The Resource Catalog Service And The Texera MCP Server

1. Resource Catalog Service: `templates/resource-catalog-service.yaml`, on port 9097, with the switch
   `resourceCatalogService.enabled`. It is given the chart's Postgres and the chart's settings
   (`texeraEnvVars`), the key tokens are signed with among them, as the config service is. Where the shared
   editing service is on, it is also told that service's address (`SHARED_EDITING_ENDPOINT`): it has a workflow
   read, changed and executed there, for someone who is not at the workflow's canvas, as an agent is.
2. Its tables: They are in `sql/texera_ddl.sql`, which Postgres applies only to a new volume. A deployment
   made before them needs the new statements alone: the whole file starts by dropping the database.
3. Texera MCP Server: `templates/mcp-service.yaml`, on port 9099 at `/mcp`, with the switch
   `mcpService.enabled`. It holds no secret and is given none of the chart's settings: only where the gateway
   serves the API (`TEXERA_API_ENDPOINT`, `http://gateway-svc/api`), which it calls with its own caller's
   `Authorization` header.
4. Routes: `templates/routes.yaml` sends `/api/v1` to the catalog, and `/api/mcp` to the MCP server as `/mcp`,
   with five minutes for a request: a tool call lasts as long as the Texera API takes to answer it, and the
   server itself waits 255 seconds. A longer path outranks the chart's `/api`, which would otherwise hand
   both to the Dashboard Service. A workflow's executions (`/api/v1/workflows/<rid>/executions…`) go to the
   catalog like the rest of `/api/v1`, with three minutes for a request, which may wait for the execution to
   end.
5. Agent service: `agentService.extraEnv` names the MCP server's own address, `TEXERA_MCP_ENDPOINT`
   (`http://mcp-service-svc:9099/mcp`). Its agents work on workflows with that server's tools, so the agent
   service is of no use where `mcpService.enabled` is off.

## The File Space

The versions of datasets and of models, and the builds of Python environments, are folders of the file
space (`design/file-space.md`). The file service keeps each version in it, and the unit manager unpacks each
build into it once. The compiling service reads it. Every pod of a computing unit mounts two folders of it,
read-only: the builds of environments, and the unit's own folder, `mounts/<unit>`, where the file service
gives the unit the files its runs read, as hard links. So a unit fetches nothing.

The chart's `fileSpace` turns it on and names its two claims over the one filesystem: the services' in the
release's namespace, and the units' in the computing units' namespace. Off, as the chart has it, the file
service does not start: it says that the file space's folder is not there.

`templates/file-space/local.yaml` is the profile for one machine (`fileSpace.provider: local`): both claims
are over one folder of the cluster's node (`fileSpace.local.nodePath`). It is for a cluster of one node,
such as the local cluster below, which turns it on. On several nodes each would have a folder of its own,
so such a cluster needs a storage its nodes share, which is not built yet.

The file space goes with the database, whose rows say which folders it holds: the two are wiped together.
Uninstalling the release removes the database's volume (`persistence.removeAfterUninstall`) and leaves the
node's folder. Empty that folder before the next install: the file service and the unit manager refuse to
start on the folder of another database, and say so.

## Install

```
bin/texera-2-0/k8s/install.sh -f my-values.yaml
```

It installs into the cluster `kubectl` points at, or upgrades what is there, as release `texera` in the
namespace `NAMESPACE` (default `texera`). Value flags follow as for `helm`, after this folder's `values.yaml`.
`RENDER=<file>` writes what would be installed and installs nothing.

A values file names where the images are, as for the chart: `texera.imageRegistry` and `texera.imageTag`.
`bin/texera-2-0/build-images.sh <registry>/<tag>` builds them all from the checkout into the local Docker,
the Scala services as thin layers on the published images; its `--help` says what it needs, and `--dry-run`
what it would do. One at a time, the chart's own images come from `bin/dockerfiles`, and this folder's from:

| Image | Built with |
|---|---|
| `texera-react-frontend` | `docker build -f frontend-react/Dockerfile .` |
| `texera-shared-editing-service` | `docker build -f shared-editing-service/Dockerfile .` in `frontend-react/` |
| `texera-result-service` | `bin/dockerfiles/result-service.dockerfile` |
| `texera-resource-catalog-service` | `bin/dockerfiles/resource-catalog-service.dockerfile` |
| `texera-mcp-service` | `docker build -f mcp-service/Dockerfile .` |
| `texera-bio-mcp-service` | `docker build -f bio-mcp-service/Dockerfile .` |

Single settings of Texera's services go in `texeraEnv`, a map by name. The chart keeps them as a list, which a
values file can only replace whole, so `install.sh` writes the map into the list:

```
--set texeraEnv.USER_SYS_INVITE_ONLY=false
```

## A Local Cluster

```
bin/texera-2-0/build-images.sh t20/62592d44e     # the images, from the checkout
bin/texera-2-0/k8s/local/up.sh t20/62592d44e     # the images, as the local Docker names them
bin/texera-2-0/k8s/local/down.sh                 # removes the cluster and its data
```

`up.sh` makes a one-node kind cluster named `texera-2-0` with a kubeconfig of its own
(`.build/kubeconfig`), loads the images into it, installs, and waits. Texera then answers on
`http://127.0.0.1:18280`, which opens the React app at `/alpha/`. With `ANTHROPIC_API_KEY` set, the agent has a
model.

The end-to-end tests take the deployment's address and the kind of unit it offers. The notebook migration
tool is off in the chart, so its test fails there, and the demo's tests, which wait for the others, are run
on their own:

```
cd frontend-react
E2E_GATEWAY=http://127.0.0.1:18280 E2E_UNIT=kubernetes ANTHROPIC_API_KEY=<key> corepack yarn playwright test
E2E_GATEWAY=http://127.0.0.1:18280 E2E_UNIT=kubernetes ANTHROPIC_API_KEY=<key> corepack yarn playwright test --project=demo --no-deps
```

On a deployment others can reach, `E2E_ADMIN_PASSWORD` is the administrator's password and
`E2E_READER_PASSWORD` the one the tests give their second account.

## What Running On Kubernetes Showed

1. Units: The React app could not make a computing unit of the cluster: it sent no memory for the engine
   and no shared memory, and the unit manager failed. It now sends both (64Mi of shared memory; 1G or 2G for the
   engine).
2. Registration: The chart asks for a mailed code and configures no sender of mail, which refuses every
   registration. `values.yaml` here turns the code off.
3. Images: `texera/pylsp`, the editor's Python language server, is published for x86 only.
