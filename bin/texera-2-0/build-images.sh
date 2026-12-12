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

# Builds every image of the Texera 2.0 stack from the working tree of this checkout, into the local Docker
# as <registry>/texera-<name>:<tag>:
#
#   bin/texera-2-0/build-images.sh [options] <registry>/<tag>          such as t20/e7faefd22
#
# The images, each built as it is built today:
#   1. The Scala services: dashboard-service, workflow-execution-coordinator (the computing unit),
#      file-service, config-service, access-control-service, workflow-compiling-service,
#      workflow-computing-unit-managing-service, result-service, resource-catalog-service and
#      notebook-migration-service, which asks the catalog who may open a workflow, as the others do:
#      the published one reads a table this database has not. One sbt on this machine makes their
#      dists, and each dist becomes a thin layer over the published image of the same name (--base).
#      The result service has no published image and is layered over the file service's; the
#      resource catalog service is layered over the config service's. The dashboard's image also
#      gets the Angular app (frontend/), built here with Node 24. The computing unit's is layered
#      over the plain JDK image of its Dockerfile's runtime stage instead
#      (bin/dockerfiles/computing-unit-master.dockerfile), as the published one carries Python: a unit
#      has none, the builds of the environments its runs use bring it. It gets the Python engine's
#      source, with its generated protobuf modules.
#   2. The services with a Dockerfile of their own: agent-service
#      (bin/dockerfiles/agent-service.dockerfile), bio-mcp-service and mcp-service (<service>/Dockerfile),
#      shared-editing-service (frontend-react/shared-editing-service/Dockerfile), react-frontend
#      (frontend-react/Dockerfile) and environment-builder (bin/dockerfiles/environment-builder.dockerfile),
#      which makes the builds of Python environments.
#   3. The image this branch changes nothing of, jupyter: the published one under the new name, so
#      that one registry and one tag name the whole set.
#
# sbt generates the jOOQ classes the services are compiled against from a live database: the one
# STORAGE_JDBC_URL names, with STORAGE_JDBC_USERNAME and STORAGE_JDBC_PASSWORD, which must hold
# sql/texera_ddl.sql as this checkout has it. The script stops when STORAGE_JDBC_URL is unset or names
# port 5432: sbt would then read whichever database of this machine answers there, and write the
# classes of its tables into the checkout.
#
# Options:
#   --only <names>      only these images, separated by commas: resource-catalog-service,mcp-service
#   --skip-sbt          take the dists that are in */target/universal already
#   --skip-angular      leave the Angular app as the dashboard's base image has it
#   --base <reg>:<tag>  the published images to layer over (default apache:1.3.0-incubating-rc2)
#   --dry-run           check what a build needs and print what it would do; build nothing
#   -h, --help
#
# The thin layers' build contexts go to .build/images/<tag> beside this script, which git ignores.
# The images are for this machine's architecture, which must be that of the nodes they go to.
# Afterwards: IMAGE_REGISTRY=<registry> IMAGE_TAG=<tag> picks them for the Compose stacks,
# k8s/local/up.sh <registry>/<tag> loads them into the local cluster, and
# aws/deploy.sh images <registry>/<tag> pushes them.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
BUILD=$HERE/.build/images
PROTO_VENV=$HERE/.build/proto-venv

SCALA_IMAGES="dashboard-service workflow-execution-coordinator file-service config-service access-control-service workflow-compiling-service workflow-computing-unit-managing-service result-service resource-catalog-service notebook-migration-service"
DOCKERFILE_IMAGES="agent-service bio-mcp-service mcp-service shared-editing-service react-frontend environment-builder"
RETAGGED_IMAGES="jupyter"
ALL_IMAGES="$SCALA_IMAGES $DOCKERFILE_IMAGES $RETAGGED_IMAGES"
DASHBOARD=dashboard-service
UNIT=workflow-execution-coordinator
UNIT_PYTHON=/texera/amber/src/main/python
UNIT_DOCKERFILE=bin/dockerfiles/computing-unit-master.dockerfile

say() { echo "== $*"; }
die() { echo "build-images.sh: $*" >&2; exit 1; }
usage() {
  awk '/^# Builds every image / { on = 1 } on && /^[^#]/ { exit } on { sub(/^# ?/, ""); print }' "${BASH_SOURCE[0]}"
}
# listed <name> <names>: whether the name is among the names.
listed() {
  case " $2 " in *" $1 "*) return 0 ;; *) return 1 ;; esac
}

# ---------------------------------------------------------------------------------- what each image is
# A Scala service's sbt project.
sbt_project() {
  case $1 in
    dashboard-service | workflow-execution-coordinator) echo WorkflowExecutionService ;;
    file-service) echo FileService ;;
    config-service) echo ConfigService ;;
    access-control-service) echo AccessControlService ;;
    workflow-compiling-service) echo WorkflowCompilingService ;;
    workflow-computing-unit-managing-service) echo ComputingUnitManagingService ;;
    result-service) echo ResultService ;;
    resource-catalog-service) echo ResourceCatalogService ;;
    notebook-migration-service) echo NotebookMigrationService ;;
  esac
}
# Its folder in the checkout, which is also the name of its dist: <folder>/target/universal/<folder>-*.zip.
module_of() {
  case $1 in
    dashboard-service | workflow-execution-coordinator) echo amber ;;
    workflow-computing-unit-managing-service) echo computing-unit-managing-service ;;
    *) echo "$1" ;;
  esac
}
# Where its image keeps the dist's bin/, lib/ and conf/.
app_root() {
  case $1 in
    dashboard-service | workflow-execution-coordinator) echo /texera/amber ;;
    *) echo /texera ;;
  esac
}
# The published image it is layered over: its own, or another service's where it has none.
base_of() {
  case $1 in
    result-service) echo file-service ;;
    resource-catalog-service) echo config-service ;;
    *) echo "$1" ;;
  esac
}
# The port it listens on, for a service on another's base image, whose image names the other's port.
port_of() {
  case $1 in
    result-service) echo 9102 ;;
    resource-catalog-service) echo 9097 ;;
  esac
}
# The folders of settings its image holds, as "<folder in the checkout>:<folder in the image>": what the
# runtime stage of its dockerfile in bin/dockerfiles copies.
resources_of() {
  local module
  case $1 in
    dashboard-service | workflow-execution-coordinator)
      echo "amber/src/main/resources:/texera/amber/src/main/resources common/config/src/main/resources:/texera/amber/common/config/src/main/resources"
      ;;
    access-control-service)
      echo "access-control-service/src/main/resources:/texera/access-control-service/src/main/resources"
      ;;
    *)
      module=$(module_of "$1")
      echo "common/config/src/main/resources:/texera/common/config/src/main/resources $module/src/main/resources:/texera/$module/src/main/resources"
      ;;
  esac
}
# How a service with a Dockerfile of its own is built, as "<Dockerfile>:<context>", both in the checkout.
dockerfile_of() {
  case $1 in
    agent-service) echo "bin/dockerfiles/agent-service.dockerfile:." ;;
    bio-mcp-service) echo "bio-mcp-service/Dockerfile:." ;;
    mcp-service) echo "mcp-service/Dockerfile:." ;;
    shared-editing-service) echo "frontend-react/shared-editing-service/Dockerfile:frontend-react" ;;
    react-frontend) echo "frontend-react/Dockerfile:." ;;
    environment-builder) echo "bin/dockerfiles/environment-builder.dockerfile:." ;;
  esac
}
# The image a thin layer goes over. The computing unit's is the runtime stage's of its Dockerfile, which
# holds no Python, rather than the published image, which does.
base_image() {
  if [ "$1" = "$UNIT" ]; then
    awk '$1 == "FROM" && $NF == "runtime" { print $2 }' "$ROOT/$UNIT_DOCKERFILE"
  else
    echo "$BASE_REGISTRY/texera-$1:$BASE_TAG"
  fi
}
out_image() { echo "$REGISTRY/texera-$1:$TAG"; }

# ------------------------------------------------------------------------------------------- arguments
only="" skip_sbt=false angular=true dry=false base=apache:1.3.0-incubating-rc2 target=""
while [ $# -gt 0 ]; do
  case $1 in
    --only)
      [ $# -ge 2 ] || die "--only takes image names, separated by commas"
      only=$2
      shift
      ;;
    --skip-sbt) skip_sbt=true ;;
    --skip-angular) angular=false ;;
    --base)
      [ $# -ge 2 ] || die "--base takes <registry>:<tag>"
      base=$2
      shift
      ;;
    --dry-run) dry=true ;;
    -h | --help) usage; exit 0 ;;
    -*) die "unknown option $1 (see --help)" ;;
    *)
      [ -z "$target" ] || die "one <registry>/<tag>, not both $target and $1"
      target=$1
      ;;
  esac
  shift
done
case $target in
  */*) ;;
  *) die "usage: build-images.sh [options] <registry>/<tag>, such as t20/e7faefd22 (see --help)" ;;
esac
REGISTRY=${target%/*}
TAG=${target##*/}
[[ $TAG =~ ^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$ ]] || die "not an image tag: $TAG"
case $base in
  *:*) ;;
  *) die "--base takes <registry>:<tag>, not $base" ;;
esac
BASE_REGISTRY=${base%:*}
BASE_TAG=${base##*:}

wanted_images=$ALL_IMAGES
if [ -n "$only" ]; then
  wanted_images=""
  for name in $(echo "$only" | tr ',' ' '); do
    name=${name#texera-}
    listed "$name" "$ALL_IMAGES" || die "no image $name; the images are: $ALL_IMAGES"
    wanted_images="$wanted_images $name"
  done
fi
# select <names>: those of the names that are to be built.
select_wanted() {
  local name chosen=""
  for name in $1; do
    if listed "$name" "$wanted_images"; then chosen="$chosen $name"; fi
  done
  echo "${chosen# }"
}
scala=$(select_wanted "$SCALA_IMAGES")
with_dockerfile=$(select_wanted "$DOCKERFILE_IMAGES")
retagged=$(select_wanted "$RETAGGED_IMAGES")
if ! listed "$DASHBOARD" "$scala"; then angular=false; fi

# ------------------------------------------------------------------------------------------- the database
# The address as it is shown: without its parameters, which may hold a password.
database() {
  local address=${STORAGE_JDBC_URL#jdbc:postgresql://}
  address=${address%%\?*}
  echo "${address##*@}"
}
check_database() {
  local url=${STORAGE_JDBC_URL:-} authority host port
  [ -n "$url" ] || die "STORAGE_JDBC_URL is not set. sbt generates the jOOQ classes from the database it names, and without it reads localhost:5432, which is another project's database on this machine. Name the build's own: jdbc:postgresql://<host>:<port>/texera_db?currentSchema=texera_db,public"
  case $url in
    jdbc:postgresql://*) ;;
    *) die "STORAGE_JDBC_URL is not a jdbc:postgresql://<host>:<port>/<database> address" ;;
  esac
  authority=${url#jdbc:postgresql://}
  authority=${authority%%[/?]*}
  # No host at all is localhost on the default port.
  [ -n "$authority" ] || authority=localhost
  local IFS=,
  for host in $authority; do
    case $host in
      *]) port=5432 ;; # an IPv6 address without a port
      *:*) port=${host##*:} ;;
      *) port=5432 ;;
    esac
    [ "$port" != 5432 ] || die "STORAGE_JDBC_URL names port 5432 ($(database)): on this machine that is another project's database, so a build never takes that port. Name the build's own database, on another port."
  done
}
check_database

# ------------------------------------------------------------------------------------------ what a build needs
problems=0
problem() {
  echo "   MISSING: $*" >&2
  problems=$((problems + 1))
}
need() { command -v "$1" >/dev/null 2>&1 || problem "$1 on the PATH${2:+ ($2)}"; }
# The newest dist of a Scala service in the checkout, or nothing.
newest_dist() {
  local module
  module=$(module_of "$1")
  # shellcheck disable=SC2012 # the names hold no newline
  ls -t "$ROOT/$module/target/universal/$module"-*.zip 2>/dev/null | head -1 || true
}
check() {
  local name pair module seen="" file
  need docker
  for name in $scala; do
    module=$(module_of "$name")
    [ -f "$ROOT/$module/build.sbt" ] || problem "$module/build.sbt, the build of $name"
    grep -qE "^lazy val $(sbt_project "$name")[ =]" "$ROOT/build.sbt" || problem "the sbt project $(sbt_project "$name") in build.sbt"
    for pair in $(resources_of "$name"); do
      [ -d "$ROOT/${pair%%:*}" ] || problem "${pair%%:*}, which the image of $name holds"
    done
    if $skip_sbt && [ -z "$(newest_dist "$name")" ]; then
      problem "a dist of $name, $module/target/universal/$module-*.zip (build without --skip-sbt)"
    fi
    if ! listed "$(base_of "$name")" "$seen"; then
      seen="$seen $(base_of "$name")"
      docker image inspect "$(base_image "$(base_of "$name")")" >/dev/null 2>&1 \
        || problem "the image $(base_image "$(base_of "$name")") in the local Docker (docker pull it)"
    fi
  done
  if [ -n "$scala" ]; then
    $skip_sbt || need sbt
    need unzip
    need rsync
  fi
  if listed "$UNIT" "$scala"; then
    need protoc "brew install protobuf"
    need uv "it installs the protobuf plugin of amber/requirements.txt"
    if command -v protoc >/dev/null 2>&1; then
      file=$(dirname "$(dirname "$(command -v protoc)")")/include/google/protobuf/descriptor.proto
      [ -f "$file" ] || problem "$file, protoc's own definitions"
    fi
    grep -qE '^betterproto==' "$ROOT/amber/requirements.txt" 2>/dev/null \
      || problem "the version of betterproto in amber/requirements.txt"
    for file in amber/src/main/python amber/src/main/protobuf common/workflow-core/src/main/protobuf; do
      [ -d "$ROOT/$file" ] || problem "$file, for the Python engine of $UNIT"
    done
    [ -n "$(base_image "$UNIT")" ] || problem "the runtime stage of $UNIT_DOCKERFILE, the image $UNIT goes over"
  fi
  if $angular; then
    case $(node --version 2>/dev/null || true) in
      v24.*) ;;
      *) problem "Node 24 on the PATH, for the Angular app (or --skip-angular)" ;;
    esac
    need corepack "it comes with Node 24 and runs the yarn that frontend/package.json names"
  fi
  for name in $with_dockerfile; do
    pair=$(dockerfile_of "$name")
    [ -f "$ROOT/${pair%%:*}" ] || problem "${pair%%:*}, the Dockerfile of $name"
  done
  for name in $retagged; do
    docker image inspect "$(base_image "$name")" >/dev/null 2>&1 \
      || problem "the image $(base_image "$name") in the local Docker (docker pull it)"
  done
}

# ---------------------------------------------------------------------------------------------- the steps
# Prints a command and, unless --dry-run, executes it: `step <command>`, `step_in <folder> <command>`.
step() {
  printf '   $'
  printf ' %q' "$@"
  printf '\n'
  if ! $dry; then "$@"; fi
}
step_in() {
  local folder=$1
  shift
  printf '   (in %s) $' "$folder"
  printf ' %q' "$@"
  printf '\n'
  if ! $dry; then (cd "$folder" && "$@"); fi
}

# One sbt for every dist, so the shared modules compile once.
build_dists() {
  local name project projects="" log=$BUILD/$TAG/sbt.log
  for name in $scala; do
    project=$(sbt_project "$name")/dist
    listed "$project" "$projects" || projects="$projects $project"
  done
  say "the dists of the Scala services, with the jOOQ classes of $(database)"
  printf '   (in %s) $ sbt -batch%s\n' "$ROOT" "$projects"
  if $dry; then return 0; fi
  # shellcheck disable=SC2086 # one word for each project
  (cd "$ROOT" && sbt -batch $projects) 2>&1 | tee "$log" || die "sbt failed; its output is in $log"
  # common/dao/build.sbt goes on with the classes an earlier build left when it cannot generate them.
  ! grep -q "JOOQ code generation failed" "$log" \
    || die "sbt could not generate the jOOQ classes from $(database), and compiled against the ones an earlier build left: see $log, and check the address, the user and the password"
}

# The Angular app, which the dashboard serves from /frontend/dist. Corepack runs the yarn that the
# packageManager field of frontend/package.json names.
build_angular() {
  say "the Angular app, for the image of $DASHBOARD"
  step_in "$ROOT/frontend" corepack yarn install --immutable
  step_in "$ROOT/frontend" corepack yarn build
  if $dry; then return 0; fi
  [ -f "$ROOT/frontend/dist/index.html" ] || die "the Angular build left no frontend/dist/index.html"
}

# The Python engine's protobuf modules, as bin/python-proto-gen.sh writes them, into a folder of the build
# and not the checkout. The plugin is installed once, in an environment of the build's own, at the version
# amber/requirements.txt names.
generate_protos() {
  local out=$1 plugin include
  plugin=$(grep -E '^betterproto==' "$ROOT/amber/requirements.txt" | head -1 | tr -d '[:space:]')
  plugin="betterproto[compiler]==${plugin#betterproto==}"
  if [ ! -x "$PROTO_VENV/bin/protoc-gen-python_betterproto" ] || [ "$(cat "$PROTO_VENV/.plugin" 2>/dev/null)" != "$plugin" ]; then
    [ -x "$PROTO_VENV/bin/python" ] || uv venv --quiet --python 3.12 "$PROTO_VENV"
    uv pip install --quiet --python "$PROTO_VENV/bin/python" "$plugin"
    echo "$plugin" >"$PROTO_VENV/.plugin"
  fi
  include=$(dirname "$(dirname "$(command -v protoc)")")/include
  mkdir -p "$out"
  # The files in one order on every machine: betterproto merges a package's files in the order it gets them.
  # shellcheck disable=SC2046 # one word for each file
  (cd "$ROOT" && PATH="$PROTO_VENV/bin:$PATH" protoc --python_betterproto_out="$out" \
    -I="$include" -I=amber/src/main/protobuf -I=common/workflow-core/src/main/protobuf \
    $(find amber/src/main/protobuf -iname '*.proto' | LC_ALL=C sort) \
    $(find common/workflow-core/src/main/protobuf -iname '*.proto' | LC_ALL=C sort))
}

# The Dockerfile of a Scala service's thin layer. It says the same whatever the dist holds, so --dry-run
# prints it as a build writes it.
thin_dockerfile() {
  local name=$1 root gone pair number=0
  root=$(app_root "$name")
  gone="$root/bin $root/lib $root/conf"
  for pair in $(resources_of "$name"); do gone="$gone ${pair#*:}"; done
  # What the other service's base image holds of that service.
  if [ "$(base_of "$name")" != "$name" ]; then gone="$gone /texera/$(base_of "$name")/src/main/resources"; fi
  if [ "$name" = "$UNIT" ]; then gone="$gone $UNIT_PYTHON"; fi
  if [ "$name" = "$DASHBOARD" ] && $angular; then gone="$gone /frontend/dist"; fi

  echo "# Written by bin/texera-2-0/build-images.sh: $name of the checkout, as a thin layer."
  echo "FROM $(base_image "$(base_of "$name")")"
  echo "USER root"
  if [ "$name" = "$UNIT" ]; then
    # As the runtime stage of its Dockerfile makes it.
    cat <<EOF
# No Python and no Python packages: the builds of the environments its runs use bring them, fetched to
# /var/lib/texera/environments (environments.conf), which the account it runs as owns.
RUN groupadd --system --gid 1001 texera \\
 && useradd --system --uid 1001 --gid texera --home-dir /texera --no-create-home texera \\
 && mkdir -p $root /var/lib/texera/environments \\
 && chown -R texera:texera /texera /var/lib/texera
ENV TEXERA_ENVIRONMENTS_UNIT_PYTHON=builds
WORKDIR $root
COPY --chown=1001:1001 legal/ /texera/
EOF
  else
    echo "RUN rm -rf $gone"
  fi
  echo "COPY --chown=1001:1001 app/ $root/"
  for pair in $(resources_of "$name"); do
    echo "COPY --chown=1001:1001 res/$number/ ${pair#*:}/"
    number=$((number + 1))
  done
  if [ "$name" = "$UNIT" ]; then echo "COPY --chown=1001:1001 python/ $UNIT_PYTHON/"; fi
  if [ "$name" = "$DASHBOARD" ] && $angular; then echo "COPY --chown=1001:1001 frontend-dist/ /frontend/dist/"; fi
  echo "USER texera"
  if [ "$(base_of "$name")" != "$name" ]; then
    echo "EXPOSE $(port_of "$name")"
    echo "CMD [\"bin/$(module_of "$name")\"]"
  fi
  if [ "$name" = "$UNIT" ]; then
    echo "EXPOSE 8085"
    echo "CMD [\"bin/computing-unit-master\"]"
  fi
}

# The build context of a thin layer: the dist's bin/, lib/ and conf/ as app/, each folder of settings as
# res/<n>/, and what the computing unit's and the dashboard's images hold besides.
thin_context() {
  local name=$1 context=$BUILD/$TAG/$1 zip dist unzipped top folder pair number=0
  zip=$(newest_dist "$name")
  [ -n "$zip" ] || die "no dist of $name in $(module_of "$name")/target/universal"
  # Unzipped once a build: the dashboard and the computing unit share a dist.
  dist=$BUILD/$TAG/dist/$(basename "$zip" .zip)
  if [ ! -d "$dist" ]; then
    unzipped=$(mktemp -d "$BUILD/$TAG/unzip.XXXXXX")
    unzip -q "$zip" -d "$unzipped"
    top=("$unzipped"/*)
    [ ${#top[@]} -eq 1 ] && [ -d "${top[0]}" ] || die "$zip does not hold one folder"
    mkdir -p "$BUILD/$TAG/dist"
    mv "${top[0]}" "$dist"
    rmdir "$unzipped"
  fi
  [ -d "$dist/bin" ] && [ -d "$dist/lib" ] || die "$zip holds no bin/ and lib/"
  rm -rf "$context"
  mkdir -p "$context/app"
  for folder in bin lib conf; do
    [ ! -d "$dist/$folder" ] || cp -R "$dist/$folder" "$context/app/$folder"
  done
  # On another service's base image, the license files become this service's own, as its dist has them.
  if [ "$(base_of "$name")" != "$name" ]; then cp "$dist/LICENSE" "$dist/NOTICE" "$context/app/"; fi
  for pair in $(resources_of "$name"); do
    mkdir -p "$context/res/$number"
    rsync -a --exclude .DS_Store "$ROOT/${pair%%:*}/" "$context/res/$number/"
    number=$((number + 1))
  done
  if [ "$name" = "$UNIT" ]; then
    # The Python engine as bin/dockerfiles/computing-unit-master.dockerfile takes it, less the caches and
    # environments .dockerignore leaves out and those of the linters, with the protobuf modules generated
    # beside it.
    rsync -a --exclude venv/ --exclude __pycache__/ --exclude '*.py[cod]' --exclude '*$py.class' \
      --exclude .ipynb_checkpoints/ --exclude .pytype/ --exclude .pytest_cache/ --exclude .ruff_cache/ \
      --exclude .mypy_cache/ --exclude /proto/ "$ROOT/amber/src/main/python/" "$context/python/"
    generate_protos "$context/python/proto"
    # Its license files, which the published image would otherwise have given it: those of the dist.
    mkdir -p "$context/legal"
    cp "$dist/LICENSE" "$dist/NOTICE" "$dist/DISCLAIMER" "$context/legal/"
  fi
  if [ "$name" = "$DASHBOARD" ] && $angular; then rsync -a "$ROOT/frontend/dist/" "$context/frontend-dist/"; fi
  thin_dockerfile "$name" >"$context/Dockerfile"
}

build_thin() {
  local name=$1
  say "$(out_image "$name"): the dist of $(sbt_project "$name"), over $(base_image "$(base_of "$name")")"
  if $dry; then
    echo "   the context $BUILD/$TAG/$name, with this Dockerfile:"
    thin_dockerfile "$name" | sed 's/^/      /'
  else
    thin_context "$name"
  fi
  step docker build "${LABELS[@]}" --label "org.apache.texera.base=$(base_image "$(base_of "$name")")" \
    -t "$(out_image "$name")" "$BUILD/$TAG/$name"
}

build_with_dockerfile() {
  local name=$1 pair context=$ROOT
  pair=$(dockerfile_of "$name")
  if [ "${pair#*:}" != . ]; then context=$ROOT/${pair#*:}; fi
  say "$(out_image "$name"): ${pair%%:*}"
  step docker build "${LABELS[@]}" -f "$ROOT/${pair%%:*}" -t "$(out_image "$name")" "$context"
}

# ------------------------------------------------------------------------------------------------- main
REVISION=$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || echo unknown)
# GIT_OPTIONAL_LOCKS=0: the index of a checkout someone else may be committing in is not refreshed.
if [ -n "$(GIT_OPTIONAL_LOCKS=0 git -C "$ROOT" status --porcelain 2>/dev/null || true)" ]; then
  DIRTY=true
else
  DIRTY=false
fi
LABELS=(--label "org.apache.texera.revision=$REVISION" --label "org.apache.texera.uncommitted-changes=$DIRTY")

say "the images $REGISTRY/texera-<name>:$TAG, from $ROOT at ${REVISION:0:9}$(if $DIRTY; then echo " with uncommitted changes"; fi)"
check
missing="$problems thing(s) a build needs are missing: see MISSING above"
if [ "$problems" -gt 0 ] && ! $dry; then die "$missing"; fi

if ! $dry; then
  mkdir -p "$BUILD/$TAG"
  # The dists are unzipped afresh on each build: one unzipped on an earlier build of the same tag holds the code of
  # then, and would go into the images in place of the dist built now.
  rm -rf "$BUILD/$TAG/dist"
fi
if [ -n "$scala" ]; then
  if $skip_sbt; then say "the dists that are in */target/universal already (--skip-sbt)"; else build_dists; fi
  if $angular; then build_angular; fi
  for name in $scala; do build_thin "$name"; done
fi
for name in $with_dockerfile; do build_with_dockerfile "$name"; done
for name in $retagged; do
  say "$(out_image "$name"): the published image, under the new name"
  step docker tag "$(base_image "$name")" "$(out_image "$name")"
done

if $dry; then
  say "nothing was built (--dry-run)"
  if [ "$problems" -gt 0 ]; then die "$missing"; fi
else
  say "built: $(for name in $scala $with_dockerfile $retagged; do printf '%s ' "$(out_image "$name")"; done)"
  say "next: IMAGE_REGISTRY=$REGISTRY IMAGE_TAG=$TAG for the Compose stacks, bin/texera-2-0/k8s/local/up.sh $target, or bin/texera-2-0/aws/deploy.sh images $target"
fi
