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

# Starts or removes the benchmark's servers: PostgreSQL (Texera's database, LakeFS's and
# JuiceFS's), RustFS, LakeFS 1.80 and SeaweedFS, all on the host network.
#
#   stack.sh up      start everything, load the schemas, make the buckets
#   stack.sh down    remove the containers and their volumes
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
# shellcheck source=bench.env
source "$here/bench.env"

containers=(vfb-pg vfb-rustfs vfb-lakefs vfb-seaweedfs)
volumes=(vfb-pg-data vfb-rustfs-data vfb-seaweedfs-data)

wait_for() {
  local what="$1" tries="$2"; shift 2
  for _ in $(seq "$tries"); do
    if "$@" >/dev/null 2>&1; then echo "$what is up"; return 0; fi
    sleep 1
  done
  echo "$what did not come up" >&2
  return 1
}

psql_run() {
  docker exec -i vfb-pg psql -q -v ON_ERROR_STOP=1 -U "$PG_USER" -h 127.0.0.1 -p "$PG_PORT" "$@"
}

make_bucket() {
  local code
  code=$(curl -s -o /dev/null -w '%{http_code}' --aws-sigv4 "aws:amz:${S3_REGION}:s3" \
    --user "${S3_KEY}:${S3_SECRET}" -X PUT "${S3_ENDPOINT}/$1")
  [[ "$code" == 200 || "$code" == 409 ]]
}

up() {
  docker run -d --name vfb-pg --network host -e POSTGRES_PASSWORD="$PG_PASSWORD" \
    -v vfb-pg-data:/var/lib/postgresql/data "$PG_IMAGE" \
    postgres -c port="$PG_PORT" -c listen_addresses=127.0.0.1 -c max_connections=500 >/dev/null
  wait_for PostgreSQL 60 docker exec vfb-pg pg_isready -h 127.0.0.1 -p "$PG_PORT" -U "$PG_USER"
  # pg_isready answers while the image's first start is still running its init scripts.
  wait_for "PostgreSQL's first start" 60 psql_run -c 'select 1'

  psql_run -f - <"$repo/sql/texera_ddl.sql" >/dev/null
  psql_run -f - <"$repo/sql/texera_lakefs.sql" >/dev/null
  psql_run -c 'create database juicefs' >/dev/null

  docker run -d --name vfb-rustfs --network host \
    -e RUSTFS_ACCESS_KEY="$S3_KEY" -e RUSTFS_SECRET_KEY="$S3_SECRET" -e RUSTFS_REGION="$S3_REGION" \
    -e RUSTFS_ADDRESS="127.0.0.1:${S3_PORT}" -e RUSTFS_CONSOLE_ENABLE=false \
    -v vfb-rustfs-data:/data "$RUSTFS_IMAGE" >/dev/null
  # RustFS answers its health check before it can store anything, so wait for a bucket instead.
  wait_for RustFS 60 make_bucket "$LAKEFS_BUCKET"
  make_bucket "$VFS_BUCKET"
  make_bucket "$JUICEFS_BUCKET"

  docker run -d --name vfb-lakefs --network host \
    -e LAKEFS_LISTEN_ADDRESS="127.0.0.1:${LAKEFS_PORT}" \
    -e LAKEFS_BLOCKSTORE_TYPE=s3 -e LAKEFS_BLOCKSTORE_S3_FORCE_PATH_STYLE=true \
    -e LAKEFS_BLOCKSTORE_S3_ENDPOINT="$S3_ENDPOINT" -e LAKEFS_BLOCKSTORE_S3_PRE_SIGNED_ENDPOINT="$S3_ENDPOINT" \
    -e LAKEFS_BLOCKSTORE_S3_REGION="$S3_REGION" \
    -e LAKEFS_BLOCKSTORE_S3_CREDENTIALS_ACCESS_KEY_ID="$S3_KEY" \
    -e LAKEFS_BLOCKSTORE_S3_CREDENTIALS_SECRET_ACCESS_KEY="$S3_SECRET" \
    -e LAKEFS_AUTH_ENCRYPT_SECRET_KEY="$LAKEFS_ENCRYPT_SECRET" \
    -e LAKEFS_LOGGING_LEVEL=WARN -e LAKEFS_STATS_ENABLED=false \
    -e LAKEFS_DATABASE_TYPE=postgres \
    -e LAKEFS_DATABASE_POSTGRES_CONNECTION_STRING="postgres://${PG_USER}:${PG_PASSWORD}@127.0.0.1:${PG_PORT}/texera_lakefs?sslmode=disable" \
    -e LAKEFS_INSTALLATION_USER_NAME=texera-admin \
    -e LAKEFS_INSTALLATION_ACCESS_KEY_ID="$LAKEFS_KEY" \
    -e LAKEFS_INSTALLATION_SECRET_ACCESS_KEY="$LAKEFS_SECRET" \
    --entrypoint /bin/sh "$LAKEFS_IMAGE" -c \
    'lakefs setup --user-name "$LAKEFS_INSTALLATION_USER_NAME" --access-key-id "$LAKEFS_INSTALLATION_ACCESS_KEY_ID" --secret-access-key "$LAKEFS_INSTALLATION_SECRET_ACCESS_KEY" || true; exec lakefs run' >/dev/null
  wait_for LakeFS 60 curl -sf "${LAKEFS_ENDPOINT}/api/v1/healthcheck"

  docker run -d --name vfb-seaweedfs --network host -v vfb-seaweedfs-data:/data "$SEAWEEDFS_IMAGE" \
    server -dir=/data -ip=127.0.0.1 -ip.bind=127.0.0.1 -master.telemetry=false \
    -master.port="$SW_MASTER_PORT" -master.port.grpc="$SW_MASTER_GRPC" -master.volumeSizeLimitMB=1024 \
    -volume.port="$SW_VOLUME_PORT" -volume.port.grpc="$SW_VOLUME_GRPC" -volume.max=100 \
    -filer -filer.port="$SW_FILER_PORT" -filer.port.grpc="$SW_FILER_GRPC" >/dev/null
  wait_for SeaweedFS 60 curl -sf "http://127.0.0.1:${SW_FILER_PORT}/"
}

down() {
  docker rm -f "${containers[@]}" >/dev/null 2>&1 || true
  docker volume rm "${volumes[@]}" >/dev/null 2>&1 || true
  echo "removed ${containers[*]} and their volumes"
}

case "${1:-}" in
  up) up ;;
  down) down ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
