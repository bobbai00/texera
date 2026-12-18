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

# Builds the Default environment the way PveManager does in a unit today (a venv, then pip
# install -r amber/requirements.txt), in a fresh unit container with an empty pip cache, then
# runs the first Python UDF on it, and prints how long each step took.
#
#   build-env.sh keep   also keep the build: $BENCH_HOME/data/env-default (the tree) and
#                       $BENCH_HOME/data/env-default.tar.zst (the same tree as one archive)
#   build-env.sh time   only time it (the baseline for a unit's start)
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=bench.env
source "$here/bench.env"
mode="${1:-time}"

docker run --rm -e MODE="$mode" -v "$BENCH_HOME/data:/data" -v "$here/unit:/bench:ro" "$UNIT_IMAGE" bash -euc '
  now() { date +%s.%N; }
  t0=$(now)
  python3 -m venv /texera/env
  t1=$(now)
  PYTHONUNBUFFERED=1 PIP_PROGRESS_BAR=off PIP_DISABLE_PIP_VERSION_CHECK=1 PIP_NO_INPUT=1 \
    /texera/env/bin/python -u -m pip install --progress-bar off --no-input \
    -r /texera/requirements.txt >/tmp/pip.log 2>&1 || { tail -20 /tmp/pip.log; exit 1; }
  t2=$(now)
  # The first Python UDF on the new environment, as the unit would run it next.
  /texera/env/bin/python /bench/udf_ready.py >/dev/null
  t3=$(now)
  python3 - "$t0" "$t1" "$t2" "$t3" <<EOF
import sys
t0, t1, t2, t3 = map(float, sys.argv[1:])
print(f"venv_s={t1 - t0:.2f} pip_install_s={t2 - t1:.2f} total_s={t2 - t0:.2f}",
      f"first_udf_s={t3 - t2:.2f} udf_ready_s={t3 - t0:.2f}")
EOF
  echo "files=$(find /texera/env -type f | wc -l) symlinks=$(find /texera/env -type l | wc -l)" \
       "folders=$(find /texera/env -type d | wc -l) bytes=$(du -sb /texera/env | cut -f1)"
  if [ "$MODE" = keep ]; then
    rm -rf /data/env-default /data/env-default.tar.zst
    tar --zstd -cf /data/env-default.tar.zst -C /texera env
    cp -a /texera/env /data/env-default
    echo "archive_bytes=$(stat -c %s /data/env-default.tar.zst)"
  fi
'
