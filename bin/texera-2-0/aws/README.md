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

# Texera 2.0 On AWS

Texera 2.0 on an EKS cluster, at a name of its own over HTTPS. What is installed is the chart with the
Texera 2.0 layer (`../k8s`); this folder makes the AWS side and hands the chart what it made.

```
bin/texera-2-0/aws/deploy.sh cluster               # the AWS side, about 20 minutes the first time
bin/texera-2-0/build-images.sh t20/<tag>           # the images, built from the checkout into the local Docker
bin/texera-2-0/aws/deploy.sh images t20/<tag>      # the images of that name in the local Docker, to the registry
bin/texera-2-0/aws/deploy.sh install               # the chart, on the cluster
bin/texera-2-0/aws/deploy.sh demo                  # the two demos, as bob and alice
bin/texera-2-0/aws/deploy.sh password              # the administrator's password (the login name is texera)
bin/texera-2-0/aws/deploy.sh status
bin/texera-2-0/aws/deploy.sh kubectl get pods
bin/texera-2-0/aws/deploy.sh destroy               # removes everything, the buckets with what they hold
```

## What `cluster/` Makes

1. Network: A VPC of its own, with public and private subnets in three zones and one NAT gateway.
2. Cluster: EKS, with one group of two Graviton nodes (8 CPUs and 32 GB each) in the private subnets.
3. Registry: An ECR repository for each of Texera's images (`local.images` in `cluster/main.tf`). An image
   that joins the list gets its repository at the next `cluster`, and `images` pushes nothing while a
   repository or a local image is missing: it names them.
4. Object store: Three S3 buckets (the files of datasets and models, the lake's tables, large binaries),
   and two IAM users with a key each: the services' reaches all three, the computing units' only the
   large binaries.
5. Way in: An application load balancer that ends TLS, sends HTTP to HTTPS, and hands requests to the
   gateway's port on the nodes. It is made here and not by Kubernetes, so its name never changes.
6. Name: An ACM certificate for `domain_name`, proved by a record in `hosted_zone_name`, and the name as
   an alias of the load balancer. The zone is a public Route 53 zone of the account.
7. Secrets: The key tokens are signed with and the administrator's password, both generated.

The name is set once, in `cluster/deployment.auto.tfvars.json`:

```
{ "domain_name": "texera.example.edu", "hosted_zone_name": "example.edu" }
```

Terraform's state is local, in `cluster/`, and not in git: it holds the keys and the two secrets. Another
machine works on the deployment only with a copy of it.

## What `install` Sets

It writes `.build/values.json` from what `cluster/` made and passes it to `../k8s/install.sh`: the registry
and the tag of the images, S3 as the object store with its keys and bucket names, an EBS volume for
Postgres, the gateway on the nodes' port, and the two secrets. More value flags follow, as for
`install.sh`. The model key is one of them, and without it the agent has no model to ask:

```
bin/texera-2-0/aws/deploy.sh install --set litellm.providerApiKeys.ANTHROPIC_API_KEY=<key>
```

Pass it on every install: Helm sets each value anew, and an install without it leaves the agent without a model.
`install.sh` restarts the model proxy after each install, since it reads the key only when it starts.

The address itself opens the React app (`/alpha/`), with https, since TLS ends at the load balancer
(`reactFrontend.rootScheme`); the Angular app keeps its own paths, such as `/login`.

New accounts wait for the administrator's approval, as the chart sets it (`USER_SYS_INVITE_ONLY`).

## The Resource Catalog Service And The Texera MCP Server

The chart's layer deploys both (`../k8s/README.md`), and the registry's list has their images. A deployment
made before them, as the one of November 30, 2026 was, gets them in this order:

1. Repositories: `deploy.sh cluster` makes `texera/texera-resource-catalog-service` and
   `texera/texera-mcp-service`. It applies whatever else of `cluster/` changed since the last time too.
2. Tables: The catalog's tables go into the deployment's `texera_db` as the new statements of
   `sql/texera_ddl.sql` alone. Postgres applies that file only to a new volume, and the whole file starts by
   dropping the database. The catalog cannot answer without them.
3. Images: `bin/texera-2-0/build-images.sh t20/<tag>`, then `deploy.sh images t20/<tag>`. The images are for
   this machine's architecture, which must be the nodes' (`node_architecture`, arm64 by default).
4. Install: `deploy.sh install --set litellm.providerApiKeys.ANTHROPIC_API_KEY=<key>`. The gateway then sends
   `/api/v1` to the catalog and `/api/mcp` to the MCP server, and the agent service is told where the MCP
   server is.

## The Demo

`demo` loads the two demos of `../examples`, each as its `prepare.py` wrote it: the brain-imaging lab's from
`~/texera-brain-imaging` or the first folder given (bob's spots, model and three workflows, which alice may read),
and the diabetes team's from `~/texera-diabetes` or the second, when it is there (alice's 12 datasets, 15 models and
15 workflows, which bob may read). Each of the two gets a computing unit (a pod of the smallest size, "Small") and a
warehouse. Their passwords are not the READMEs': `demo` makes them once, and keeps them in
`.build/demo-passwords.json`, which git ignores. The demo's test runs against the deployment with them:

```
E2E_GATEWAY=https://<name> E2E_UNIT=kubernetes E2E_ADMIN_PASSWORD=<administrator> E2E_READER_PASSWORD=<.build/e2e-reader-password> \
  TEXERA_BOB_PASSWORD=<bob> TEXERA_ALICE_PASSWORD=<alice> ANTHROPIC_API_KEY=<key> \
  corepack yarn playwright test --project=brain-imaging-demo --no-deps
```

## What Is Not Done

1. Internal passwords: Postgres, lakeFS and the model proxy keep the chart's passwords. They are
   reachable only inside the cluster, which includes a computing unit, where people's code runs.
2. Large binaries in a unit: The unit manager does not hand a unit the bucket's name
   (`STORAGE_S3_LARGE_BINARIES_BUCKET`), so a unit asks for the default one, which is not this
   deployment's. Operators that pass large binaries fail until it does.
3. Off, as the chart leaves them or as their images require: the notebook migration tool, the Angular
   editor's Python language server (its image is x86 only), the example data loader.
4. One copy of each service, and Postgres in the cluster on one volume, with no backup.
