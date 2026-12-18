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

# Makes the model and the dataset under $BENCH_HOME/data: one 2 GiB file of random bytes, and
# 10,000 random files of 100 KiB in 10 folders (part-00/img-00000.jpg ... part-09/img-09999.jpg).
# Random bytes, so that no layer gains from compression or deduplication.
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/bench.env"
data="$BENCH_HOME/data"
mkdir -p "$data/model"
head -c 2G /dev/urandom >"$data/model/model.safetensors"
python3 - "$data/dataset-images" <<'PY'
import os, sys
root = sys.argv[1]
for i in range(10_000):
    folder = os.path.join(root, f"part-{i // 1000:02d}")
    os.makedirs(folder, exist_ok=True)
    with open(os.path.join(folder, f"img-{i:05d}.jpg"), "wb") as f:
        f.write(os.urandom(100 * 1024))
PY
du -sh "$data/model" "$data/dataset-images"
