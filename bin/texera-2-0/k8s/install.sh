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

# Installs Texera 2.0 on the Kubernetes cluster kubectl points at, or upgrades it there: the chart in
# bin/k8s with this folder's templates laid over it, as one Helm release.
#
#   bin/texera-2-0/k8s/install.sh [value flags of helm]     such as -f my-values.yaml --set key=value
#
# The value flags come after this folder's values.yaml, so they win over it. The release is always
# "texera", the name the chart's routes and storage settings are written for. From the environment:
#   NAMESPACE   the namespace (default: texera)
#   HELM_ARGS   more flags for `helm upgrade` alone, such as "--wait --timeout 20m"
#   RENDER      a file: write what would be installed there, and install nothing
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
RELEASE=texera
NAMESPACE=${NAMESPACE:-texera}
BUILD=$HERE/.build
CHART=$BUILD/chart

for tool in helm jq; do
  command -v "$tool" >/dev/null || { echo "install.sh: $tool is required" >&2; exit 1; }
done

# The chart as it is installed: bin/k8s, with the files it links to copied in (files/*.sql are links
# into sql/), and this folder's templates beside its own.
rm -rf "$CHART"
mkdir -p "$BUILD"
cp -RL "$ROOT/bin/k8s" "$CHART"
rm -rf "$CHART/charts" "$CHART/Chart.lock"
mkdir "$CHART/templates/texera-2-0"
cp "$HERE"/templates/*.yaml "$CHART/templates/texera-2-0/"

# Its subcharts, fetched once for each list of them. The repository's Chart.lock is not used: it has
# fallen behind Chart.yaml, and `helm dependency build` refuses it.
deps=$BUILD/subcharts/$(shasum -a 256 "$CHART/Chart.yaml" | cut -c1-16)
if [ ! -d "$deps/charts" ]; then
  echo "== fetching the chart's subcharts"
  helm dependency update "$CHART" >/dev/null
  mkdir -p "$deps"
  cp -R "$CHART/charts" "$deps/charts"
else
  cp -R "$deps/charts" "$CHART/charts"
fi

values=(-f "$HERE/values.yaml" "$@")

# texeraEnv, a map, written into texeraEnvVars, the chart's list (values.yaml says why). Helm reads the
# values, a template that exists only for this prints both, and jq writes the list.
probe=$CHART/templates/texera-2-0/settings-probe.yaml
cat >"$probe" <<'EOF'
apiVersion: v1
kind: ConfigMap
metadata:
  name: settings-probe
data:
  settings: {{ dict "list" .Values.texeraEnvVars "set" (.Values.texeraEnv | default dict) | toJson | quote }}
EOF
settings=$(helm template "$RELEASE" "$CHART" --namespace "$NAMESPACE" "${values[@]}" \
  --show-only templates/texera-2-0/settings-probe.yaml | sed -n 's/^  settings: //p' | jq -r .)
rm "$probe"
[ -n "$settings" ] || { echo "install.sh: could not read the chart's settings" >&2; exit 1; }
# The file may hold a deployment's secrets, such as the key tokens are signed with.
(umask 077 && jq '
  .set as $set
  | (.list | map(.name)) as $known
  | {texeraEnvVars: (
      [.list[] | .name as $name | if ($set | has($name)) then .value = ($set[$name] | tostring) else . end]
      + [$set | to_entries[] | select(.key as $name | $known | index($name) | not) | {name: .key, value: (.value | tostring)}]
    )}' <<<"$settings" >"$BUILD/settings.json")
values+=(-f "$BUILD/settings.json")

if [ -n "${RENDER:-}" ]; then
  helm template "$RELEASE" "$CHART" --namespace "$NAMESPACE" "${values[@]}" >"$RENDER"
  echo "== rendered to $RENDER; nothing was installed"
  exit 0
fi

echo "== installing release $RELEASE into namespace $NAMESPACE of $(kubectl config current-context)"
# shellcheck disable=SC2086 # HELM_ARGS is a list of flags
helm upgrade --install "$RELEASE" "$CHART" --namespace "$NAMESPACE" --create-namespace "${values[@]}" ${HELM_ARGS:-}

# The model proxy reads the provider keys (litellm.providerApiKeys) from a Secret when it starts, and the chart does not
# restart it when they change: it is restarted here, so that a key given to this install is the one it uses.
if kubectl -n "$NAMESPACE" get deployment "$RELEASE-litellm" >/dev/null 2>&1; then
  kubectl -n "$NAMESPACE" rollout restart deployment "$RELEASE-litellm" >/dev/null
fi
