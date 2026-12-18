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

# Part 1: LakeFS against our own layer on S3, through VersionedFileStorageClient.
#
#   part1.sh write <data folder> <out folder> <rounds>
#   part1.sh read <out folder> <rounds>
#
# Each read round runs in a new JVM after LakeFS restarts with its range cache emptied, so
# that a first read is a first read for both storages.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/bench.env"
texera_storage_env
benchmark() {
  java -Xmx3g -cp "$(cat "$BENCH_HOME/classpath-test.txt")" \
    org.apache.texera.service.util.FileLayerBenchmark "$@"
}

case "${1:-}" in
  write) benchmark "$@" ;;
  read)
    for round in $(seq "$3"); do
      docker exec vfb-lakefs rm -rf /home/lakefs/lakefs/data/cache
      docker restart vfb-lakefs >/dev/null
      until curl -sf -o /dev/null "${LAKEFS_ENDPOINT}/api/v1/healthcheck"; do sleep 0.5; done
      benchmark read "$2" "$round"
    done
    ;;
  *) echo "usage: $0 write <data folder> <out folder> <rounds> | read <out folder> <rounds>" >&2; exit 2 ;;
esac
