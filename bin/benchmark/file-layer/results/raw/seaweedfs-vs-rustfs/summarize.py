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

"""Median per call of each versioned file storage on each object store, from benchmark CSVs with an
object_store column; samples of the same storage and store are pooled across files.
Usage: summarize6.py [--ops op1,op2] [--workloads w1,w2] samples.csv [more.csv ...]"""
import argparse
import csv
import statistics
from collections import defaultdict

parser = argparse.ArgumentParser()
parser.add_argument("--ops")
parser.add_argument("--workloads")
parser.add_argument("csvs", nargs="+")
args = parser.parse_args()
ops = args.ops.split(",") if args.ops else None
workloads = args.workloads.split(",") if args.workloads else None

samples = defaultdict(list)
order, stores = [], []
for path in args.csvs:
    with open(path, newline="") as f:
        for row in csv.DictReader(f):
            key = (row["workload"], row["operation"])
            if key not in order:
                order.append(key)
            if row["object_store"] not in stores:
                stores.append(row["object_store"])
            samples[key + (row["storage"], row["object_store"])].append(float(row["millis"]))
stores.sort(key=lambda s: ["rustfs", "seaweedfs", "seaweedfs-fsync"].index(s) if s in
            ["rustfs", "seaweedfs", "seaweedfs-fsync"] else 9)
names = {"lakefs": "LakeFS", "s3": "S3", "rustfs": "RustFS", "seaweedfs": "SeaweedFS",
         "seaweedfs-fsync": "SeaweedFS fsync"}


def fmt(ms):
    if ms is None:
        return "–"
    if ms >= 10000:
        return f"{ms / 1000:.1f} s"
    if ms >= 1000:
        return f"{ms / 1000:.2f} s"
    if ms >= 100:
        return f"{ms:.0f} ms"
    if ms >= 10:
        return f"{ms:.1f} ms"
    return f"{ms:.2f} ms"


combos = [(st, ob) for st in ["lakefs", "s3"] for ob in stores]
print("| Workload | Operation | " + " | ".join(f"{names[st]} on {names[ob]}" for st, ob in combos) + " |")
print("|---|---|" + "---:|" * len(combos))
for workload, operation in order:
    if ops and operation not in ops or workloads and workload not in workloads:
        continue
    cells = []
    for combo in combos:
        values = samples.get((workload, operation) + combo)
        cells.append(fmt(statistics.median(values) if values else None))
    print(f"| {workload} | {operation} | " + " | ".join(cells) + " |")
