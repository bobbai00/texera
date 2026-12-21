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

# File-layer benchmark: the document's tables

## Part 1

| Measure | Workload | LakeFS 1.80 | Our layer on S3 |
|---|---|---|---|
| Upload a version, s | many small files: the Default environment, 13,345 files | 109 | 109 |
| Upload a version, s | one large model file, 2 GiB | 15.7 | 13 |
| Commit, ms | each of the two versions above | 118 · 73.2 | 87.9 · 8.62 |
| New version with one file changed, ms and bytes added | one file of the 13,345 | 327 ms, 2.04 MB | 155 ms, 3.19 MB |
| List a whole version, ms | 13,345 entries; first read, then again | 137 · 56.5 | 92.2 · 0.325 |
| Read one file: first byte, ms | a small file and the large file, by pre-signed link | 0.901 · 4.61 | 0.874 · 5 |
| Read one file: MB/s | the large file, by pre-signed link | 2,638 | 2,839 |
| Many readers at once: total MB/s and errors | 1, 10 and 50 clients on one version | 2,958 · 3,414 · 3,296; 0 errors | 3,018 · 3,448 · 3,302; 0 errors |
| Diff two versions, ms | 13,345 entries, one changed; first read, then again | 20.9 · 8.2 | 65.6 · 4.06 |
| Upload a version, s (added) | a dataset: 10,000 files of 100 KiB | 84.2 | 94.6 |
| Upload a version, s (added) | the environment as one archive, 134 MB | 1.26 | 0.999 |
| Many readers at once, small files: files/s and errors (added) | 1, 10 and 50 clients, 200 files each | 1,111 · 8,829 · 11,811; 0 errors | 1,614 · 11,860 · 14,943; 0 errors |
| A read through LakeFS's own server (added) | the same files, no pre-signed link | 0.536 ms first byte · 2,834 MB/s one client · 2,955 MB/s 50 clients | no server in the path |

## Part 2

| Measure | Workload | Copy to local | GeeseFS on LakeFS (today) | JuiceFS | SeaweedFS |
|---|---|---|---|---|---|
| Cold start: first Python UDF ready, s | Default environment, on a fresh machine (today's pip build: 20.3 s) | 1.07 archive · 4.32 files | 5.04 | 2.38 | 1.92 |
| Warm start: the same, s | a machine that read it before | 0.591 archive · 0.611 files | 5.06 · 4.98 with its cache | 1.58 | 1.77 |
| Start when bytecode skips the file-time check: cold · warm, s (added) | the environment compiled with compileall's unchecked-hash mode | 3.13 · 0.596 files | 2.85 · 2.76 | not needed: times kept | not needed: times kept |
| Walk the tree: stat every file, s | 13,345 files | 0.0456 (local disk) | 0.484 | 0.596 | 0.414 |
| Read the large file, MB/s | one model file, 2 GiB | 1,624 (the copy) | 1,741 | 2,337 | 1,734 |
| Units starting together: time and load on the layer | 10 units on one version: all ready, s; servers' CPU time | 2.2 s, 3.03 CPU-s archive · 7.26 s, 51.7 CPU-s files | 7.53 s, 42.4 CPU-s | 4.07 s, 14.7 CPU-s | 3.3 s, 5.64 CPU-s |
| POSIX: symbolic links, file modes, hard links | the Stage 0 checks, and file times | all kept (archive) · all lost (files) | all lost | all kept | kept: links, modes, hard links; lost: times |
| Mount restart: do open files keep working? | a UDF holding files open; the client killed | no mount | open file fails for good; new opens work after 1.1 s | open file reads on after 1 s; new opens work after 1 s | open file fails for good; new opens work after 1.3 s |
| Mount restart, the product's own way (added) | JuiceFS's smooth upgrade; SeaweedFS's handover | no mount | none | open file reads on without a pause; new opens work without a pause | open file reads on without a pause; new opens work without a pause |
| Read a dataset folder: files/s (added) | 10,000 files of 100 KiB, 16 threads | 5,250 (the copy) | 5,792 | 9,328 | 11,485 |
| Random reads in the model: MB/s, p95 ms (added) | 256 reads of 1 MiB | – | 232, 6.88 ms | 305, 7.15 ms | 323, 10 ms |
| Publish a version, s (added) | environment · model · dataset | Part 1's LakeFS upload | Part 1's LakeFS upload | 32.6 · 2.39 · 24 | 8.71 · 2.26 · 11.4 |
