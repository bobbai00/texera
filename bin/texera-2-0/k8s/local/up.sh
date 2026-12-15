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

# Texera 2.0 on a Kubernetes cluster on this machine, to try the deployment before a cloud has one.
#
#   bin/texera-2-0/k8s/local/up.sh <registry>/<tag>     the images, as the local Docker names them: t20/62592d44e
#                                                       (bin/texera-2-0/build-images.sh <registry>/<tag> builds them)
#   bin/texera-2-0/k8s/local/down.sh                    removes the cluster and everything in it
#
# The cluster is one kind node named texera-2-0, with a kubeconfig of its own (../.build/kubeconfig), so
# no other cluster's context is read or changed. Run again, it upgrades what is there. Texera answers on
# http://127.0.0.1:18280 (TEXERA_K8S_PORT, read when the cluster is made). ANTHROPIC_API_KEY, when set,
# is given to the model proxy, whose models are the test stack's
# (frontend-react/e2e/stack/litellm-config.yaml). More value flags for install.sh follow the images.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
K8S=$(cd "$HERE/.." && pwd)
ROOT=$(cd "$K8S/../../.." && pwd)
CLUSTER=texera-2-0
PORT=${TEXERA_K8S_PORT:-18280}
export NAMESPACE=${NAMESPACE:-texera}
export KUBECONFIG=$K8S/.build/kubeconfig

images=${1:?"usage: up.sh <registry>/<tag> [value flags of helm]"}
shift
registry=${images%/*}
tag=${images##*/}
for tool in kind kubectl docker; do
  command -v "$tool" >/dev/null || { echo "up.sh: $tool is required" >&2; exit 1; }
done
mkdir -p "$K8S/.build"

if kind get clusters 2>/dev/null | grep -qx "$CLUSTER"; then
  kind export kubeconfig --name "$CLUSTER" --kubeconfig "$KUBECONFIG" >/dev/null
else
  echo "== making the cluster $CLUSTER, with the gateway on 127.0.0.1:$PORT"
  # Two of the node's ports are this machine's too: the gateway's (gatewayNodePort), and the object
  # store's, 31000, where the chart points the links a browser downloads a dataset's file through
  # (lakefs.lakefsConfig, pre_signed_endpoint http://localhost:31000).
  kind create cluster --name "$CLUSTER" --kubeconfig "$KUBECONFIG" --config - <<EOF
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    extraPortMappings:
      - containerPort: 30080
        hostPort: $PORT
        listenAddress: 127.0.0.1
      - containerPort: 31000
        hostPort: 31000
        listenAddress: 127.0.0.1
EOF
fi

# The chart's volumes ask for the storage class local-path. kind has that provisioner under the name
# standard, so the name is added.
kubectl apply -f - >/dev/null <<EOF
apiVersion: storage.k8s.io/v1
kind: StorageClass
metadata:
  name: local-path
provisioner: rancher.io/local-path
reclaimPolicy: Delete
volumeBindingMode: WaitForFirstConsumer
EOF

values=(-f "$HERE/values.yaml" --set "texera.imageRegistry=$registry" --set-string "texera.imageTag=$tag"
  --set-file "litellm.config=$ROOT/frontend-react/e2e/stack/litellm-config.yaml" "$@")

# The images the chart names from this registry, read from what it renders, go from the local Docker
# into the node: nothing can pull them.
rendered=$(mktemp)
RENDER=$rendered "$K8S/install.sh" "${values[@]}" >/dev/null
wanted=$(grep -oE "$registry/[a-z0-9-]+:$tag" "$rendered" | sort -u)
rm -f "$rendered"
for image in $wanted; do
  docker image inspect "$image" >/dev/null 2>&1 || { echo "up.sh: the local Docker has no image $image (bin/texera-2-0/build-images.sh $images builds them)" >&2; exit 1; }
done
echo "== loading the images that the node does not have yet"
# An image built again under the same tag is loaded again, and its pods start from it once they are
# restarted (kubectl rollout restart): the release itself did not change.
# shellcheck disable=SC2086 # one word for each image
kind load docker-image $wanted --name "$CLUSTER" 2>&1 | grep -v "already present" || true

# The model key in a file only this user reads, and only for as long as the install takes.
if [ -n "${ANTHROPIC_API_KEY:-}" ]; then
  key=$(mktemp)
  trap 'rm -f "$key"' EXIT
  jq -n --arg key "$ANTHROPIC_API_KEY" '{litellm: {providerApiKeys: {ANTHROPIC_API_KEY: $key}}}' >"$key"
  values+=(-f "$key")
else
  echo "== no ANTHROPIC_API_KEY: the agent has no model to ask"
fi

# On a new node the chart's jobs wait for images that are still being pulled, one at a time: Helm is
# given as long for them as the services are given below, where it would give five minutes.
HELM_ARGS=${HELM_ARGS:---timeout 20m} "$K8S/install.sh" "${values[@]}"

echo "== waiting for every service to be ready (the first start pulls the other images)"
# All but the Angular editor's Python language server: its published image is built for x86 only, so on an
# arm64 node it never starts.
# shellcheck disable=SC2046 # one word for each Deployment
kubectl -n "$NAMESPACE" wait --for=condition=Available --timeout=20m \
  $(kubectl -n "$NAMESPACE" get deployment -o name | grep -v python-language-server) >/dev/null
echo "== up: http://127.0.0.1:$PORT/alpha/   (kubectl: KUBECONFIG=$KUBECONFIG, namespace $NAMESPACE)"
