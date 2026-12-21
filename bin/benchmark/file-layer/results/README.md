<!--
  ~ Licensed to the Apache Software Foundation (ASF) under one
  ~ or more contributor license agreements.  See the NOTICE file
  ~ distributed with this work for additional information
  ~ regarding copyright ownership.  The ASF licenses this file
  ~ to you under the Apache License, Version 2.0 (the
  ~ "License"); you may not use this file except in compliance
  ~ with the License.  You may obtain a copy of the License at
  ~
  ~   http://www.apache.org/licenses/LICENSE-2.0
  ~
  ~ Unless required by applicable law or agreed to in writing,
  ~ software distributed under the License is distributed on an
  ~ "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
  ~ KIND, either express or implied.  See the License for the
  ~ specific language governing permissions and limitations
  ~ under the License.
  -->

# Benchmark results: the version-controlled file layer and the mount

All runs were measured on 2026-12-17 on one machine (AMD Ryzen 9 9950X, 30 GB RAM, Samsung 980 PRO NVMe). Everything ran locally, so there is no network between a unit and the store. There are three reports:

| Report | What it compares | Code that produced it |
| --- | --- | --- |
| [1-file-layer-and-mount.md](1-file-layer-and-mount.md) | Part 1: LakeFS 1.80 against our own version-controlled layer on S3. Part 2: four ways for a computing unit to see a version as files: GeeseFS on LakeFS (today), JuiceFS 1.4.2, SeaweedFS 4.58, and copying to the local volume. Workloads are datasets, models and environments. | `bin/benchmark/file-layer/` on this branch, commit `62c6637aa` |
| [2-lakefs-vs-s3-storage.md](2-lakefs-vs-s3-storage.md) | Every storage call, timed on LakeFS and on our S3 storage, from 10 to 20,000 files and one 256 MiB file | `VersionedFileStorageBenchmark.scala` on this branch, commit `957caca37` (also on `feat/s3-versioned-file-storage`) |
| [3-seaweedfs-vs-rustfs.md](3-seaweedfs-vs-rustfs.md) | SeaweedFS 4.58 as the object store in place of RustFS, under both storages: tests, deployment differences, speed | branch `test/seaweedfs-object-store`, commit `3f942a976` |

## Results in short

- **Version-controlled file layer: our own layer on S3 (proposed).**
  - It is as fast as LakeFS or faster wherever a reader waits. Listing a 13,345-file version takes 92 ms against 137 ms, and a commit takes 88 ms against 118 ms. With 50 readers it serves 14,943 small files/s against 11,811.
  - It costs a slower first diff (66 ms against 21 ms) and more bytes for a one-file change (3.2 MB against 2.0 MB).
  - It means one server fewer, and no BUSL-licensed LakeFS releases to avoid.
- **Mount: SeaweedFS for datasets and models (proposed).**
  - It is the fastest mount in most rows. The first Python UDF is ready in 1.92 s, against 5.04 s on GeeseFS and 20.3 s for today's pip build. It reads a dataset at 11,485 files/s, against 5,792. Ten units are ready in 3.3 s, against 7.5 s.
  - GeeseFS loses symbolic links and file modes, so a venv's Python does not start from it. JuiceFS and SeaweedFS keep both.
  - SeaweedFS moves a hard-linked file's time (seaweedfs/seaweedfs#14044), so Texera would set the time back after each link.
  - An environment copied to the unit as one archive still starts fastest: 1.07 s.
- **SeaweedFS as the object store.** All 1,274 tests that use an object store pass on it with no code change. As shipped it never waits for the disk, which is why its uploads are much faster. With fsync on, uploads take as long as on RustFS.

Each report has its full tables, its setup and its method.

## Raw data

| Folder | Contents |
| --- | --- |
| `raw/file-layer-and-mount/` | Report 1's results. `summary.md` gives every measure with its median, count and range, and `doc-tables.md` is the report's tables. `part1/` and `part2/` hold the samples and run logs. |
| `raw/lakefs-vs-s3-storage/` | `summarize.py`, which rebuilds report 2's tables from its samples. The samples themselves (5.7 MB of CSV, one row per timed call) are not committed. |
| `raw/seaweedfs-vs-rustfs/` | `summarize.py`, and the durability and presigned-download probes. Report 3's samples (24 MB of CSV) are not committed. |
