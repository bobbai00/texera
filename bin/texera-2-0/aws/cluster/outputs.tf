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

output "region" {
  value = var.region
}

output "cluster_name" {
  value = aws_eks_cluster.this.name
}

output "node_architecture" {
  value = var.node_architecture
}

output "registry" {
  description = "Where the images are pushed and pulled from: the chart's texera.imageRegistry."
  value       = "${data.aws_caller_identity.this.account_id}.dkr.ecr.${var.region}.amazonaws.com/texera"
}

output "public_url" {
  description = "Where Texera answers."
  value       = local.public_url
}

output "domain_name" {
  value = var.domain_name
}

output "load_balancer_dns_name" {
  value = aws_lb.this.dns_name
}

output "gateway_node_port" {
  value = local.gateway_node_port
}

output "buckets" {
  description = "The object store's buckets, by what they hold."
  value       = { for kind, bucket in aws_s3_bucket.store : kind => bucket.bucket }
}

output "store_keys" {
  description = "The keys to the object store: the services', and the computing units'."
  sensitive   = true
  value = {
    for who, key in aws_iam_access_key.store : who => { id = key.id, secret = key.secret }
  }
}

output "app_secrets" {
  description = "The key tokens are signed with, and the administrator's password."
  sensitive   = true
  value = {
    token_key     = random_password.token_key.result
    administrator = random_password.administrator.result
  }
}
