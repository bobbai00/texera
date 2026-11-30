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
bin/texera-2-0/aws/deploy.sh images t20/<tag>      # the images of that name in the local Docker, to the registry
bin/texera-2-0/aws/deploy.sh install               # the chart, on the cluster
bin/texera-2-0/aws/deploy.sh password              # the administrator's password (the login name is texera)
bin/texera-2-0/aws/deploy.sh status
bin/texera-2-0/aws/deploy.sh kubectl get pods
bin/texera-2-0/aws/deploy.sh destroy               # removes everything, the buckets with what they hold
```

## What `cluster/` Makes

1. Network: A VPC of its own, with public and private subnets in three zones and one NAT gateway.
2. Cluster: EKS, with one group of two Graviton nodes (8 CPUs and 32 GB each) in the private subnets.
3. Registry: An ECR repository for each of Texera's images.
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

New accounts wait for the administrator's approval, as the chart sets it (`USER_SYS_INVITE_ONLY`).

## What Is Not Done

1. Internal passwords: Postgres, lakeFS and the model proxy keep the chart's passwords. They are
   reachable only inside the cluster, which includes a computing unit, where people's code runs.
2. Large binaries in a unit: The unit manager does not hand a unit the bucket's name
   (`STORAGE_S3_LARGE_BINARIES_BUCKET`), so a unit asks for the default one, which is not this
   deployment's. Operators that pass large binaries fail until it does.
3. Off, as the chart leaves them or as their images require: the notebook migration tool, the Angular
   editor's Python language server (its image is x86 only), the example data loader.
4. One copy of each service, and Postgres in the cluster on one volume, with no backup.
