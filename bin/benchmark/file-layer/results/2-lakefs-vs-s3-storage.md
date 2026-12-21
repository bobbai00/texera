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

# S3 versioned file storage against LakeFS: benchmark

Measured 2026-12-17 on branch `feat/s3-versioned-file-storage` with the opt-in suite
`file-service/src/test/scala/org/apache/texera/service/util/VersionedFileStorageBenchmark.scala`.

## Setup

- One machine: AMD Ryzen 9 9950X (32 threads), 30 GB RAM. Everything local, so no network latency.
- Object store: RustFS 1.0.0, shared by both storages. LakeFS 1.80 on its own Postgres 15.
  The S3 storage keeps its two tables in the Texera database (embedded Postgres).
- Other stacks were running on the machine. Load average 1 to 8 during the main run, up to 25
  during the 20,000-file run (32 upload threads).

## Method

Each round, for N files of 16 KiB and each storage: create a repository, upload the files from 8
threads (32 for 5,000 and 20,000 files), list the staged changes, commit, list the version twice,
then for up to 200 files read the size, presign, fetch the presigned URL and download; for up to 50
files stage a removal and discard it; read the repository size, commit one change on top, delete
the repository. A second workload uploads, commits and downloads one 256 MiB file in 16 MiB parts.
The storages alternate which goes first, after one warm-up round each. Five rounds for 10, 100 and
1,000 files and the large file; two rounds for 5,000 and 20,000 files.

To rerun (needs Docker):

```
TEXERA_VERSIONED_FILE_BENCHMARK=true TEXERA_VERSIONED_FILE_BENCHMARK_ROUNDS=5 \
TEXERA_VERSIONED_FILE_BENCHMARK_OUT=/path/samples.csv \
sbt "FileService/testOnly org.apache.texera.service.util.VersionedFileStorageBenchmark"
python3 summarize.py /path/samples.csv
```

## Results: 10, 100 and 1,000 files, and one 256 MiB file

| Workload | Operation | Samples each | LakeFS median | S3 median | LakeFS p95 | S3 p95 | LakeFS ÷ S3 |
|---|---|---:|---:|---:|---:|---:|---:|
| 10 files | create repository | 5 | 10.6 ms | 0.55 ms | 13.0 ms | 0.72 ms | 19.2× |
| 10 files | upload one file | 50 | 130 ms | 123 ms | 144 ms | 135 ms | 1.1× |
| 10 files | upload all files (8 threads) | 5 | 240 ms | 233 ms | 258 ms | 237 ms | 1.0× |
| 10 files | list staged changes | 5 | 7.42 ms | 1.04 ms | 9.89 ms | 1.73 ms | 7.1× |
| 10 files | commit | 5 | 35.6 ms | 3.78 ms | 39.7 ms | 5.06 ms | 9.4× |
| 10 files | list version (first read) | 5 | 0.75 ms | 1.39 ms | 0.87 ms | 2.05 ms | 0.5× |
| 10 files | list version (again) | 5 | 0.56 ms | 0.02 ms | 0.65 ms | 0.02 ms | 37.1× |
| 10 files | file size | 50 | 0.39 ms | 0.01 ms | 0.51 ms | 0.02 ms | 28.2× |
| 10 files | presign | 50 | 0.48 ms | 0.35 ms | 0.59 ms | 0.56 ms | 1.3× |
| 10 files | fetch presigned URL | 50 | 0.61 ms | 0.55 ms | 1.04 ms | 0.90 ms | 1.1× |
| 10 files | download | 50 | 0.83 ms | 0.89 ms | 1.02 ms | 1.17 ms | 0.9× |
| 10 files | stage a removal | 50 | 6.97 ms | 0.41 ms | 7.52 ms | 1.13 ms | 17.2× |
| 10 files | discard a staged change | 50 | 3.75 ms | 0.27 ms | 4.05 ms | 0.54 ms | 13.9× |
| 10 files | repository size | 5 | 1.27 ms | 0.16 ms | 1.33 ms | 0.20 ms | 8.0× |
| 10 files | commit one change on top | 5 | 32.0 ms | 3.39 ms | 32.6 ms | 4.14 ms | 9.4× |
| 10 files | delete repository | 5 | 18.5 ms | 9.65 ms | 19.2 ms | 10.9 ms | 1.9× |
| 100 files | create repository | 5 | 10.3 ms | 0.42 ms | 10.7 ms | 0.55 ms | 24.7× |
| 100 files | upload one file | 500 | 128 ms | 121 ms | 137 ms | 131 ms | 1.1× |
| 100 files | upload all files (8 threads) | 5 | 1.66 s | 1.59 s | 1.71 s | 1.61 s | 1.0× |
| 100 files | list staged changes | 5 | 7.66 ms | 1.24 ms | 7.73 ms | 3.71 ms | 6.2× |
| 100 files | commit | 5 | 35.9 ms | 3.90 ms | 37.5 ms | 4.85 ms | 9.2× |
| 100 files | list version (first read) | 5 | 0.87 ms | 1.36 ms | 1.02 ms | 2.12 ms | 0.6× |
| 100 files | list version (again) | 5 | 0.78 ms | 0.01 ms | 0.93 ms | 0.03 ms | 59.1× |
| 100 files | file size | 500 | 0.25 ms | 0.00 ms | 0.33 ms | 0.01 ms | 53.2× |
| 100 files | presign | 500 | 0.31 ms | 0.19 ms | 0.40 ms | 0.29 ms | 1.6× |
| 100 files | fetch presigned URL | 500 | 0.33 ms | 0.30 ms | 0.49 ms | 0.50 ms | 1.1× |
| 100 files | download | 500 | 0.57 ms | 0.44 ms | 0.73 ms | 0.63 ms | 1.3× |
| 100 files | stage a removal | 250 | 6.77 ms | 0.17 ms | 7.05 ms | 0.33 ms | 39.0× |
| 100 files | discard a staged change | 250 | 3.61 ms | 0.12 ms | 3.81 ms | 0.20 ms | 30.1× |
| 100 files | repository size | 5 | 1.16 ms | 0.11 ms | 1.73 ms | 0.23 ms | 10.8× |
| 100 files | commit one change on top | 5 | 31.5 ms | 3.18 ms | 31.7 ms | 3.40 ms | 9.9× |
| 100 files | delete repository | 5 | 56.6 ms | 40.9 ms | 59.1 ms | 50.3 ms | 1.4× |
| 1000 files | create repository | 5 | 11.6 ms | 0.36 ms | 12.4 ms | 0.41 ms | 32.0× |
| 1000 files | upload one file | 5000 | 130 ms | 121 ms | 142 ms | 132 ms | 1.1× |
| 1000 files | upload all files (8 threads) | 5 | 16.2 s | 15.3 s | 16.4 s | 15.6 s | 1.1× |
| 1000 files | list staged changes | 5 | 9.81 ms | 2.96 ms | 11.0 ms | 3.56 ms | 3.3× |
| 1000 files | commit | 5 | 46.5 ms | 22.1 ms | 52.0 ms | 37.2 ms | 2.1× |
| 1000 files | list version (first read) | 5 | 4.40 ms | 2.75 ms | 5.44 ms | 3.94 ms | 1.6× |
| 1000 files | list version (again) | 5 | 4.35 ms | 0.02 ms | 4.75 ms | 0.04 ms | 247.1× |
| 1000 files | file size | 1000 | 0.22 ms | 0.00 ms | 0.29 ms | 0.01 ms | 62.3× |
| 1000 files | presign | 1000 | 0.28 ms | 0.09 ms | 0.37 ms | 0.13 ms | 3.2× |
| 1000 files | fetch presigned URL | 1000 | 0.39 ms | 0.34 ms | 0.50 ms | 0.50 ms | 1.2× |
| 1000 files | download | 1000 | 0.56 ms | 0.32 ms | 0.69 ms | 0.44 ms | 1.8× |
| 1000 files | stage a removal | 250 | 6.74 ms | 0.10 ms | 7.05 ms | 0.20 ms | 66.6× |
| 1000 files | discard a staged change | 250 | 3.56 ms | 0.07 ms | 3.74 ms | 0.13 ms | 52.1× |
| 1000 files | repository size | 5 | 4.56 ms | 0.21 ms | 5.08 ms | 0.26 ms | 21.5× |
| 1000 files | commit one change on top | 5 | 43.5 ms | 18.5 ms | 45.4 ms | 18.8 ms | 2.3× |
| 1000 files | delete repository | 5 | 421 ms | 382 ms | 523 ms | 449 ms | 1.1× |
| one 256 MiB file | upload (16 MiB parts) | 5 | 1.29 s | 1.22 s | 1.33 s | 1.31 s | 1.1× |
| one 256 MiB file | commit | 5 | 32.7 ms | 1.92 ms | 33.2 ms | 2.39 ms | 17.0× |
| one 256 MiB file | download | 5 | 160 ms | 117 ms | 236 ms | 148 ms | 1.4× |

## Results: 5,000 and 20,000 files

| Workload | Operation | Samples each | LakeFS median | S3 median | LakeFS p95 | S3 p95 | LakeFS ÷ S3 |
|---|---|---:|---:|---:|---:|---:|---:|
| 5000 files | create repository | 2 | 75.6 ms | 0.79 ms | 133 ms | 0.93 ms | 96.0× |
| 5000 files | upload one file | 10000 | 150 ms | 142 ms | 178 ms | 162 ms | 1.1× |
| 5000 files | upload all files (32 threads) | 2 | 24.0 s | 22.5 s | 24.6 s | 22.7 s | 1.1× |
| 5000 files | list staged changes | 2 | 45.4 ms | 20.0 ms | 50.8 ms | 23.5 ms | 2.3× |
| 5000 files | commit | 2 | 79.5 ms | 45.4 ms | 106 ms | 52.4 ms | 1.8× |
| 5000 files | list version (first read) | 2 | 20.1 ms | 20.9 ms | 20.9 ms | 22.4 ms | 1.0× |
| 5000 files | list version (again) | 2 | 19.5 ms | 0.33 ms | 22.0 ms | 0.59 ms | 58.4× |
| 5000 files | file size | 400 | 0.21 ms | 0.00 ms | 0.31 ms | 0.02 ms | 51.8× |
| 5000 files | presign | 400 | 0.27 ms | 0.12 ms | 0.39 ms | 0.29 ms | 2.2× |
| 5000 files | fetch presigned URL | 400 | 0.46 ms | 0.44 ms | 0.86 ms | 0.86 ms | 1.0× |
| 5000 files | download | 400 | 0.55 ms | 0.36 ms | 0.78 ms | 0.72 ms | 1.5× |
| 5000 files | stage a removal | 100 | 6.68 ms | 0.11 ms | 7.05 ms | 0.22 ms | 58.5× |
| 5000 files | discard a staged change | 100 | 3.54 ms | 0.09 ms | 3.75 ms | 0.17 ms | 41.3× |
| 5000 files | repository size | 2 | 22.3 ms | 1.03 ms | 23.7 ms | 1.40 ms | 21.6× |
| 5000 files | commit one change on top | 2 | 48.2 ms | 24.4 ms | 49.5 ms | 25.1 ms | 2.0× |
| 5000 files | delete repository | 2 | 2.19 s | 2.63 s | 2.32 s | 3.22 s | 0.8× |
| 20000 files | create repository | 2 | 13.7 ms | 0.50 ms | 15.4 ms | 0.59 ms | 27.2× |
| 20000 files | upload one file | 40000 | 153 ms | 151 ms | 180 ms | 191 ms | 1.0× |
| 20000 files | upload all files (32 threads) | 2 | 97.5 s | 98.3 s | 97.9 s | 100.7 s | 1.0× |
| 20000 files | list staged changes | 2 | 138 ms | 31.1 ms | 144 ms | 33.2 ms | 4.4× |
| 20000 files | commit | 2 | 78.7 ms | 110 ms | 79.0 ms | 142 ms | 0.7× |
| 20000 files | list version (first read) | 2 | 74.1 ms | 31.1 ms | 75.7 ms | 48.6 ms | 2.4× |
| 20000 files | list version (again) | 2 | 66.9 ms | 0.08 ms | 68.7 ms | 0.08 ms | 826.5× |
| 20000 files | file size | 400 | 0.18 ms | 0.00 ms | 0.25 ms | 0.01 ms | 50.9× |
| 20000 files | presign | 400 | 0.24 ms | 0.08 ms | 0.32 ms | 0.12 ms | 3.0× |
| 20000 files | fetch presigned URL | 400 | 0.35 ms | 0.33 ms | 0.46 ms | 0.53 ms | 1.1× |
| 20000 files | download | 400 | 0.49 ms | 0.30 ms | 0.59 ms | 0.41 ms | 1.6× |
| 20000 files | stage a removal | 100 | 6.60 ms | 0.08 ms | 6.98 ms | 0.13 ms | 86.6× |
| 20000 files | discard a staged change | 100 | 3.43 ms | 0.05 ms | 3.64 ms | 0.08 ms | 65.9× |
| 20000 files | repository size | 2 | 68.6 ms | 1.63 ms | 69.6 ms | 1.75 ms | 42.1× |
| 20000 files | commit one change on top | 2 | 55.3 ms | 80.5 ms | 56.5 ms | 122 ms | 0.7× |
| 20000 files | delete repository | 2 | 10.0 s | 11.4 s | 11.1 s | 12.4 s | 0.9× |
| one 256 MiB file | upload (16 MiB parts) | 2 | 1.36 s | 1.27 s | 1.40 s | 1.29 s | 1.1× |
| one 256 MiB file | commit | 2 | 35.8 ms | 2.77 ms | 38.7 ms | 3.02 ms | 12.9× |
| one 256 MiB file | download | 2 | 205 ms | 209 ms | 222 ms | 265 ms | 1.0× |

## Reading

- Uploads and downloads cost the same on both: the object store's multipart calls take most of an
  upload (about 25 ms to start, 55 ms per part and 10 ms to complete on this RustFS, timed alone).
- Every call that only touches metadata is faster on S3: listing the staged changes (2× to 7×), and
  creating a repository, staging a removal, discarding a change, reading a file's size or the
  repository's size (8× to 90×). They are indexed Postgres queries instead of calls to LakeFS.
- A version, once read, is cached for good on S3, because it never changes; LakeFS lists it again
  each time (67 ms at 20,000 files, against 0.08 ms).
- Commit is about 10× faster up to 100 files and 2× at 1,000 and 5,000, but slower at 20,000 files
  (110 ms against 79 ms): S3 writes the whole manifest of every version, LakeFS only the parts that
  changed.
- Deleting a repository costs about the same: both delete every object of the repository.
- Downloading through the storage is 1.4× faster on S3 for the 256 MiB file, because it reads the
  bucket directly; LakeFS streams the bytes through its own server.

Raw samples: `samples-main.csv` and `samples-scale.csv`, one row per timed call (5.7 MB, not committed). `raw/lakefs-vs-s3-storage/summarize.py` rebuilds the tables from them.
