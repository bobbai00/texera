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

# Compiles the file service and writes the two classpaths the benchmark runs with, so that no
# sbt is running while it measures: $BENCH_HOME/classpath-test.txt (Part 1's driver) and
# $BENCH_HOME/classpath-runtime.txt (the file service, for the GeeseFS mount).
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/bench.env"
cd "$here/../../.."
sbt -J-Xmx3g "FileService/Test/compile" "export FileService/Test/fullClasspath" \
  "export FileService/Runtime/fullClasspath" | tee "$BENCH_HOME/logs/classpath.log" |
  grep -E '^/.*\.jar' >"$BENCH_HOME/classpaths.tmp"
sed -n 1p "$BENCH_HOME/classpaths.tmp" >"$BENCH_HOME/classpath-test.txt"
sed -n 2p "$BENCH_HOME/classpaths.tmp" >"$BENCH_HOME/classpath-runtime.txt"
rm "$BENCH_HOME/classpaths.tmp"
wc -c "$BENCH_HOME"/classpath-*.txt
