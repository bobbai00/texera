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

# Benchmark the version-controlled file layer and the mount

2026-12-17 · JB

## Goal: pick the file layer and the mount by measurement

Datasets, models and environments all rest on two choices, and this benchmark makes both with numbers from one setup. Part 1 compares version-controlled file layers: LakeFS, as today, against our own layer on S3. Part 2 compares ways for a computing unit to see a version as plain files.

Measured on 2026-12-17; each cell is the median of the repeats in Setup. *Manage environments as file trees in global storage and mount them into computing units at runtime* depends on both answers.

## Part 1: the version-controlled file layer

Both candidates keep the bytes in S3. They differ in where versions are recorded and who serves a read. Both sit behind the `VersionedFileStorageClient` trait from apache/texera#10070, which answers apache/texera#10069.

| Candidate | Versions recorded in | A read goes through | Note |
|---|---|---|---|
| LakeFS 1.80 (today) | LakeFS's own PostgreSQL | LakeFS, or a pre-signed S3 link | releases from 1.87.0 are under BUSL 1.1 |
| Our own layer on S3 | Texera DB | a pre-signed S3 link | the second implementation of the trait |

| Measure | Workload | LakeFS 1.80 | Our layer on S3 |
|---|---|---|---|
| Upload a version, s | many small files: the Default environment, 13,345 files | 109 | 109 |
| Upload a version, s | one large model file, 2 GiB | 15.7 | 13.0 |
| Commit, ms | each of the two versions above | 118 · 73 | 88 · 8.6 |
| New version with one file changed, ms and bytes added | one file of the 13,345 | 327 ms, 2.04 MB | 155 ms, 3.19 MB |
| List a whole version, ms | 13,345 entries: first, then again | 137 · 56.5 | 92.2 · 0.33 |
| Read one file: first byte, ms | a small file and the large file | 0.90 · 4.6 | 0.87 · 5.0 |
| Read one file: MB/s | the large file | 2,638 | 2,839 |
| Many readers at once: total MB/s and errors | 1, 10 and 50 clients on one version | 2,958 · 3,414 · 3,296; 0 errors | 3,018 · 3,448 · 3,302; 0 errors |
| Diff two versions, ms | 13,345 entries, one changed: first, then again | 20.9 · 8.2 | 65.6 · 4.1 |
| Upload a version, s (added) | a dataset: 10,000 files of 100 KiB | 84.2 | 94.6 |
| Upload a version, s (added) | the environment as one archive, 134 MB | 1.26 | 1.00 |
| Many readers of small files: files/s and errors (added) | 1, 10 and 50 clients, 200 files each | 1,111 · 8,829 · 11,811; 0 errors | 1,614 · 11,860 · 14,943; 0 errors |
| A read through LakeFS's own server (added) | the same files, no pre-signed link | 0.54 ms first byte; 2,834 MB/s one client, 2,955 at 50 | no server in the path |

## Part 2: the mount

A unit needs a version as plain files, because Python and many libraries read paths. Each candidate runs on the versions written in Part 1.

| Candidate | How the unit sees a version | Known from earlier checks |
|---|---|---|
| GeeseFS on LakeFS (today) | FUSE over S3, through the file service and LakeFS | off by default; lost symbolic links and file modes, failed hard links (trial, December 13) |
| JuiceFS 1.4.2 | its own file system: metadata in PostgreSQL, data in S3 | passed 20 of 20 required POSIX checks; reads waited 8.4 s through a mount restart |
| SeaweedFS 4.58 | its own servers and a mount | fails 1 of 20: a hard link moves the file's time; a mount restart broke open files (4.57) |
| Copy to the local volume | download the version when the unit starts; no mount | the baseline a mount has to beat |

| Measure | Workload | Copy to local | GeeseFS on LakeFS | JuiceFS | SeaweedFS |
|---|---|---|---|---|---|
| Cold start: first Python UDF ready, s | Default environment, on a fresh machine (today's pip build: 20.3) | 1.07 archive · 4.32 files | 5.04 | 2.38 | 1.92 |
| Warm start: the same, s | a machine that read it before | 0.59 archive · 0.61 files | 5.06 · 4.98 with its cache | 1.58 | 1.77 |
| Start when bytecode skips the file-time check: cold · warm, s (added) | the environment compiled with compileall's unchecked-hash mode | 3.13 · 0.60 files | 2.85 · 2.76 | not needed: times kept | not needed: times kept |
| Walk the tree: stat every file, s | 13,345 files | 0.046 (local disk) | 0.48 | 0.60 | 0.41 |
| Read the large file, MB/s | one model file, 2 GiB | 1,624 (the copy) | 1,741 | 2,337 | 1,734 |
| Units starting together: time and load on the layer | 10 units on one version: all ready; servers' CPU time | 2.2 s, 3.0 CPU-s archive · 7.3 s, 51.7 CPU-s files | 7.5 s, 42.4 CPU-s | 4.1 s, 14.7 CPU-s | 3.3 s, 5.6 CPU-s |
| POSIX: symbolic links, file modes, hard links | the Stage 0 checks, and file times | all kept (archive) · all lost (files) | all lost | all kept | all kept but a hard-linked file's time |
| Mount restart: do open files keep working? | a UDF holding files open; the client killed | no mount | open file fails for good; new opens work after 1.1 s | open file reads on after 1 s; new opens too | open file fails for good; new opens work after 1.3 s |
| Mount restart, the product's own way (added) | JuiceFS's smooth upgrade; SeaweedFS's handover | no mount | none | no pause | no pause |
| Read a dataset folder: files/s (added) | 10,000 files of 100 KiB, 16 threads | 5,250 (the copy) | 5,792 | 9,328 | 11,485 |
| Random reads in the model: MB/s, p95 (added) | 256 reads of 1 MiB | – | 232, 6.9 ms | 305, 7.2 ms | 323, 10 ms |
| Publish a version, s (added) | environment · model · dataset | Part 1's upload | Part 1's upload | 32.6 · 2.4 · 24.0 | 8.7 · 2.3 · 11.4 |

What each can serve (added):

| Use | Copy to local | GeeseFS on LakeFS | JuiceFS | SeaweedFS |
|---|---|---|---|---|
| Environments | archive: yes, fastest; file by file: the venv's Python does not run | the venv's Python does not run | yes | yes |
| Models | after copying the whole file | yes | yes, fastest | yes |
| Datasets | after copying the whole folder | yes | yes | yes, fastest |

## Setup

Every candidate runs on the same machines, store and data, so a difference in the tables comes from the candidate.

| Item | Value |
|---|---|
| Machines | one: AMD Ryzen 9 9950X (16 cores), 30 GB RAM, Samsung 980 PRO NVMe, Linux 7.0; servers and units in Docker on the host network |
| Object store | RustFS 1.0.0 |
| Database | PostgreSQL 15.11 |
| Environment | the Default environment: 13,345 files, 4 symbolic links, 451 MB; 134 MB as one archive |
| Dataset | 10,000 files of 100 KiB in 10 folders; one model file of 2 GiB |
| Versions | LakeFS 1.80, GeeseFS v0.43.8, JuiceFS 1.4.2, SeaweedFS 4.58 |
| Baseline for start time | today's pip build of the Default environment in a unit, then the first UDF: 20.3 s |
| Repeats | Part 1: 3, with LakeFS restarted and its cache emptied before each read. Part 2: starts, walks and large reads 5; the rest 3; POSIX and publishing 1. Each cell reports the median |
| Limits (added) | one machine, so no network between a unit and the store; GeeseFS mounts only LakeFS; JuiceFS and SeaweedFS keep their own copy of each version (the Publish row) |

## Decision

Proposed from the tables, to confirm.

| Choice | Decision | Deciding result |
|---|---|---|
| Version-controlled file layer | Proposed: our own layer on S3 | as fast as LakeFS or faster wherever a reader waits (list 92 vs 137 ms, commit 88 vs 118 ms, 14,943 vs 11,811 small files/s at 50 clients), with one server fewer and no BUSL releases to avoid; it costs a slower first diff (66 vs 21 ms) and more bytes per one-file version (3.2 vs 2.0 MB) |
| Mount | Proposed: SeaweedFS for datasets and models, replacing GeeseFS; environments copied as one archive | fastest mount in most rows: first UDF in 1.92 s (GeeseFS 5.04), a dataset at 11,485 files/s (5,792), 10 units ready in 3.3 s on 5.6 CPU-s (7.5 s, 42.4). Needs a file's time set back after each hard link; open files lost when its client crashes is a limit to report. The archive still starts an environment faster: 1.07 s |

Raw results: `raw/file-layer-and-mount/` (`summary.md` has every measure with its median, count and range).
