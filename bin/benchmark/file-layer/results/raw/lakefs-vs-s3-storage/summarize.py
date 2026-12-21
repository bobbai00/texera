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

"""Summarize benchmark samples: median and p95 per (workload, operation), LakeFS next to S3."""
import csv
import statistics
import sys
from collections import defaultdict

samples = defaultdict(list)
for path in sys.argv[1:]:
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            key = (row["workload"], row["operation"], row["storage"])
            samples[key].append(float(row["millis"]))


def pct(values, q):
    values = sorted(values)
    if len(values) == 1:
        return values[0]
    k = (len(values) - 1) * q
    lo, hi = int(k), min(int(k) + 1, len(values) - 1)
    return values[lo] + (values[hi] - values[lo]) * (k - lo)


def fmt(ms):
    if ms >= 10000:
        return f"{ms / 1000:.1f} s"
    if ms >= 1000:
        return f"{ms / 1000:.2f} s"
    if ms >= 100:
        return f"{ms:.0f} ms"
    if ms >= 10:
        return f"{ms:.1f} ms"
    return f"{ms:.2f} ms"


order = []
for workload, operation, _ in samples:
    if (workload, operation) not in order:
        order.append((workload, operation))

print("| Workload | Operation | Samples | LakeFS median | S3 median | LakeFS p95 | S3 p95 | LakeFS / S3 |")
print("|---|---|---|---|---|---|---|---|")
for workload, operation in order:
    lakefs = samples.get((workload, operation, "lakefs"), [])
    s3 = samples.get((workload, operation, "s3"), [])
    if not lakefs or not s3:
        continue
    lm, sm = statistics.median(lakefs), statistics.median(s3)
    ratio = lm / sm if sm else float("inf")
    print(
        f"| {workload} | {operation} | {len(s3)} | {fmt(lm)} | {fmt(sm)} | "
        f"{fmt(pct(lakefs, 0.95))} | {fmt(pct(s3, 0.95))} | {ratio:.1f}x |"
    )
