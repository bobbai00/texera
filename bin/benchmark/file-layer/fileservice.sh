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

# Starts or stops Texera's file service against the benchmark's servers. GeeseFS mounts
# through its S3 proxy, as on main.
#
#   fileservice.sh start|stop
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/bench.env"
texera_storage_env
export STORAGE_VERSIONED_FILE_TYPE=lakefs
export TEXERA_HOME="$(cd "$here/../../.." && pwd)"
pidfile="$BENCH_HOME/file-service.pid"

case "${1:-}" in
  start)
    cd "$BENCH_HOME"
    nohup java -Xmx1g "-Ddw.server.applicationConnectors[0].port=${FILE_SERVICE_PORT}" \
      -cp "$(cat "$BENCH_HOME/classpath-runtime.txt")" org.apache.texera.service.FileService \
      >"$BENCH_HOME/logs/file-service.out" 2>&1 &
    echo $! >"$pidfile"
    for _ in $(seq 120); do
      if curl -s -o /dev/null "http://127.0.0.1:${FILE_SERVICE_PORT}/"; then
        echo "file service is up (pid $(cat "$pidfile"))"
        exit 0
      fi
      sleep 1
    done
    echo "file service did not come up" >&2
    exit 1
    ;;
  stop)
    kill "$(cat "$pidfile")" && rm -f "$pidfile"
    ;;
  *) echo "usage: $0 start|stop" >&2; exit 2 ;;
esac
