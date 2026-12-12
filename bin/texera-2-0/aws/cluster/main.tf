# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#   http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.

# What Texera 2.0 runs on in AWS: a network, an EKS cluster with its nodes, a registry for the images, the
# buckets of the object store with the keys that reach them, and the way in: a load balancer with the
# certificate and the DNS name. deploy.sh applies this, pushes the images and installs the chart
# (../k8s) with what this module made.
provider "aws" {
  region = var.region
  default_tags {
    tags = merge({ Project = var.name, ManagedBy = "terraform" }, var.tags)
  }
}

data "aws_caller_identity" "this" {}

data "aws_availability_zones" "available" {
  state = "available"
  filter {
    name   = "opt-in-status"
    values = ["opt-in-not-required"]
  }
}

locals {
  zones = slice(sort(data.aws_availability_zones.available.names), 0, var.availability_zones)

  # The images Texera's own registry holds: the chart's (bin/k8s) and the Texera 2.0 layer's
  # (bin/texera-2-0/k8s). deploy.sh pushes every image the chart renders, so one missing here fails there.
  images = [
    "texera-dashboard-service",
    "texera-file-service",
    "texera-config-service",
    "texera-access-control-service",
    "texera-workflow-compiling-service",
    "texera-workflow-computing-unit-managing-service",
    "texera-workflow-execution-coordinator",
    "texera-agent-service",
    "texera-result-service",
    "texera-resource-catalog-service",
    "texera-mcp-service",
    "texera-react-frontend",
    "texera-shared-editing-service",
    "texera-bio-mcp-service",
    "texera-environment-builder",
  ]

  public_url = "https://${var.domain_name}"

  # The port of every node on which the gateway listens (gatewayNodePort in ../k8s/values.yaml).
  gateway_node_port = 30080
}
