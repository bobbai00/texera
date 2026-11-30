#!/usr/bin/env bash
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

# Texera 2.0 on AWS, on EKS:
#
#   bin/texera-2-0/aws/deploy.sh cluster               # the AWS side (cluster/): network, EKS, registry, buckets, load balancer, name
#   bin/texera-2-0/aws/deploy.sh images <reg>/<tag>    # the images of that name in the local Docker, pushed to the registry
#   bin/texera-2-0/aws/deploy.sh install [flags]       # the chart with the Texera 2.0 layer (../k8s), on the cluster
#   bin/texera-2-0/aws/deploy.sh password              # the administrator's password (the login name is texera)
#   bin/texera-2-0/aws/deploy.sh status                # pods, services, volumes
#   bin/texera-2-0/aws/deploy.sh kubectl ...           # kubectl in the deployment's namespace
#   bin/texera-2-0/aws/deploy.sh destroy               # removes everything, the buckets with what they hold
#
# The name people reach it at is cluster/'s domain_name and hosted_zone_name, set once in
# cluster/deployment.auto.tfvars.json. Terraform's state stays in cluster/ (not in git): it holds the
# keys to the object store, the key tokens are signed with and the administrator's password. kubectl's
# access goes to a kubeconfig of its own (.build/kubeconfig), never the default one. `install` takes value
# flags as ../k8s/install.sh does, after the deployment's own; the model key is one of them:
#   deploy.sh install --set litellm.providerApiKeys.ANTHROPIC_API_KEY=<key>
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
BUILD=$HERE/.build
export KUBECONFIG=$BUILD/kubeconfig
export NAMESPACE=texera

need() { command -v "$1" >/dev/null || { echo "deploy.sh: $1 is required" >&2; exit 1; }; }
tf() { terraform -chdir="$HERE/cluster" "$@"; }

# What cluster/ made, read from its state.
load() {
  need terraform; need jq
  outputs=$(tf output -json)
  [ "$(jq 'length' <<<"$outputs")" -gt 0 ] || { echo "deploy.sh: no cluster in this checkout's state: run $0 cluster" >&2; exit 1; }
  out() { jq -r "$1" <<<"$outputs"; }
  REGION=$(out .region.value)
  CLUSTER=$(out .cluster_name.value)
  REGISTRY=$(out .registry.value)
  PUBLIC=$(out .public_url.value)
}

kubeconfig() {
  mkdir -p "$BUILD"
  aws eks update-kubeconfig --name "$CLUSTER" --region "$REGION" --kubeconfig "$KUBECONFIG" --alias "$CLUSTER" >/dev/null
}

kube() {
  [ -f "$KUBECONFIG" ] || kubeconfig
  kubectl --context "$CLUSTER" -n "$NAMESPACE" "$@"
}

# The tag the registry's images have, kept from `images` for `install`.
tag_file=$BUILD/image-tag

cluster() {
  need terraform; need aws
  tf init -input=false >/dev/null
  tf apply -input=false -auto-approve
  load
  kubeconfig
}

# The values this deployment adds to the chart, from what cluster/ made. The file holds the keys.
values() {
  local tag=$1 architecture
  architecture=$(out .node_architecture.value)
  mkdir -p "$BUILD"
  (umask 077 && jq -n --argjson o "$outputs" --arg tag "$tag" --arg architecture "$architecture" '
    $o.region.value as $region
    | {
        texera: {imageRegistry: $o.registry.value, imageTag: $tag},
        texeraImages: {pullPolicy: "IfNotPresent"},
        # Its image is not among the branch'"'"'s.
        exampleDataLoader: {enabled: false},
        # The load balancer of cluster/ingress.tf sends to this port of the nodes.
        gatewayNodePort: {enabled: true, port: $o.gateway_node_port.value},
        # The object store is S3, with the keys of cluster/storage.tf.
        rustfs: {enabled: false, persistence: {enabled: false}},
        storage: {s3: {
          endpoint: "https://s3.\($region).amazonaws.com",
          region: $region,
          accessKeyId: $o.store_keys.value.services.id,
          secretAccessKey: $o.store_keys.value.services.secret,
          unitAccessKeyId: $o.store_keys.value.units.id,
          unitSecretAccessKey: $o.store_keys.value.units.secret
        }},
        lakefs: {
          lakefsConfig: "database:\n  type: postgres\nblockstore:\n  type: s3\n  s3:\n    region: \($region)\n    pre_signed_expiry: 15m\n",
          extraEnvVars: [
            {name: "AWS_ACCESS_KEY_ID", valueFrom: {secretKeyRef: {name: "texera-s3-credentials", key: "access-key-id"}}},
            {name: "AWS_SECRET_ACCESS_KEY", valueFrom: {secretKeyRef: {name: "texera-s3-credentials", key: "secret-access-key"}}}
          ]
        },
        lakekeeperInit: {createBucket: false, warehouse: {s3Bucket: $o.buckets.value.lake}},
        # Postgres keeps its data on an EBS volume.
        postgresql: {primary: {persistence: {storageClass: "gp3"}}},
        texeraEnv: {
          AUTH_JWT_SECRET: $o.app_secrets.value.token_key,
          USER_SYS_ADMIN_PASSWORD: $o.app_secrets.value.administrator,
          STORAGE_LAKEFS_BLOCK_STORAGE_BUCKET_NAME: $o.buckets.value.datasets,
          STORAGE_S3_LARGE_BINARIES_BUCKET: $o.buckets.value["large-binaries"]
        }
      }
    # The Angular editor'"'"'s Python language server is published for x86 only.
    | if $architecture == "arm64" then .pythonLanguageServer = {replicaCount: 0} else . end
  ' >"$BUILD/values.json")
}

value_flags() {
  echo -f "$BUILD/values.json" --set-file "litellm.config=$ROOT/frontend-react/e2e/stack/litellm-config.yaml"
}

images() {
  need docker; need aws
  local from=${1:?"usage: deploy.sh images <registry>/<tag>, as the local Docker names the images"}
  local registry=${from%/*} tag=${from##*/} rendered wanted name
  load
  values "$tag"
  rendered=$(mktemp)
  # shellcheck disable=SC2046 # the flags are words
  RENDER=$rendered "$HERE/../k8s/install.sh" $(value_flags) >/dev/null
  wanted=$(grep -oE "$REGISTRY/[a-z0-9-]+:$tag" "$rendered" | sort -u)
  rm -f "$rendered"
  aws ecr get-login-password --region "$REGION" | docker login --username AWS --password-stdin "${REGISTRY%%/*}" >/dev/null
  for image in $wanted; do
    name=${image#"$REGISTRY"/}
    docker image inspect "$registry/$name" >/dev/null 2>&1 || { echo "deploy.sh: the local Docker has no image $registry/$name" >&2; exit 1; }
    echo "== pushing $name"
    docker tag "$registry/$name" "$image"
    docker push -q "$image" >/dev/null
  done
  echo "$tag" >"$tag_file"
  echo "== pushed as $tag"
}

install() {
  need kubectl; need helm
  load
  [ -f "$tag_file" ] || { echo "deploy.sh: no images yet: run $0 images <registry>/<tag>" >&2; exit 1; }
  values "$(cat "$tag_file")"
  kubeconfig
  # The class of the volume Postgres keeps its data on.
  kubectl --context "$CLUSTER" apply -f - >/dev/null <<EOF
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: gp3
provisioner: ebs.csi.aws.com
parameters:
  type: gp3
  encrypted: "true"
volumeBindingMode: WaitForFirstConsumer
allowVolumeExpansion: true
reclaimPolicy: Delete
EOF
  # shellcheck disable=SC2046 # the flags are words
  "$HERE/../k8s/install.sh" $(value_flags) "$@"
  echo "== waiting for every service to be ready"
  # shellcheck disable=SC2046 # one word for each Deployment
  kube wait --for=condition=Available --timeout=20m $(kube get deployment -o name | grep -v python-language-server) >/dev/null
  echo "== up: $PUBLIC/alpha/   (the administrator: texera, with the password of \`$0 password\`)"
}

case "${1:-}" in
  cluster) cluster ;;
  images) shift; images "$@" ;;
  install) shift; install "$@" ;;
  password) load; out .app_secrets.value.administrator ;;
  status) load; kube get pods,svc,pvc ;;
  kubectl) shift; load; kube "$@" ;;
  destroy)
    load
    helm --kube-context "$CLUSTER" -n "$NAMESPACE" uninstall texera || true
    tf destroy -input=false -auto-approve
    ;;
  *) echo "usage: $0 cluster | images <registry>/<tag> | install [value flags] | password | status | kubectl ... | destroy" >&2; exit 2 ;;
esac
