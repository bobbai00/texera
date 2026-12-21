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

# SeaweedFS in place of RustFS: compatibility and benchmark

Measured 2026-12-17 on local branch `test/seaweedfs-object-store` (commit `3f942a976`), on top
of `feat/s3-versioned-file-storage`. Only test fixtures changed: Texera's own code is the same for
both object stores.

## Answer

- **A drop-in for Texera's code.** Every suite that uses an object store passes on SeaweedFS 4.58
  with no code change: 1,274 tests (118 in workflow-core, 578 in the file service with the S3
  storage, 578 with LakeFS). LakeFS 1.80 runs on it as its block store.
- **Not a drop-in for the deployment files.** Credentials, health check, port and CORS are set
  differently, and two defaults must change: telemetry is on, and writes are not synced to disk.
- **Faster as shipped, not faster once it is as safe.** As shipped, SeaweedFS uploads a file about
  9 times faster with LakeFS and 35 times faster with the S3 storage, and deletes 2 to 3 times
  faster. But it never waits for the disk. With fsync on, uploads take as long as on RustFS,
  while commits, large uploads and deletes are slower than on RustFS (deletes 25 to 30 times).

| 1,000 files of 16 KiB, median | RustFS | SeaweedFS | SeaweedFS, fsync on |
|---|---:|---:|---:|
| Upload one file, LakeFS | 130 ms | 14.5 ms | 123 ms |
| Upload one file, S3 storage | 122 ms | 3.46 ms | 122 ms |
| Commit, LakeFS | 48.8 ms | 35.8 ms | 71.1 ms |
| Commit, S3 storage | 22.1 ms | 6.30 ms | 34.4 ms |
| Delete the repository, S3 storage | 394 ms | 187 ms | 11.4 s |
| Upload one 256 MiB file, S3 storage | 1.23 s | 616 ms | 1.88 s |

## Durability: who waits for the disk

Median of 30 PUTs and 15 multipart uploads of 16 KiB, one request at a time, in ms
(`raw/seaweedfs-vs-rustfs/durability.sh`):

| Store | PUT | Create multipart | Upload part | Complete |
|---|---:|---:|---:|---:|
| RustFS 1.0.0 | 1.45 | 23.4 | 38.7 | 9.1 |
| RustFS, data on tmpfs | 1.12 | 0.81 | 1.51 | 1.64 |
| SeaweedFS 4.58 | 1.28 | 0.78 | 1.57 | 1.26 |
| SeaweedFS, fsync on | 21.1 | 7.0 | 21.4 | 19.9 |
| SeaweedFS, fsync on, data on tmpfs | 2.28 | 0.72 | 2.56 | 1.24 |

On this disk (ext4 on a Samsung 980 PRO) a sync costs about 20 ms; on tmpfs it costs nothing, so
the gap between a row and its tmpfs row is time spent waiting for the disk. RustFS waits on each
multipart step but not on a single PUT, and its deletes cost about half a millisecond per object
in the benchmark, so they do not wait either. `RUSTFS_DRIVE_SYNC_ENABLE=true` changed nothing. SeaweedFS as shipped waits on
nothing, so a machine crash can lose uploads it already acknowledged. With fsync on it waits on
every write, deletes included. Neither SeaweedFS setting matches RustFS exactly: fsync is per
path, not per operation.

Both storages upload each file as a multipart upload, so for uploads SeaweedFS with fsync on is the
fair comparison. For commits (the S3 storage writes a manifest with one PUT; LakeFS writes its
metadata objects) and deletes, it is stricter than RustFS.

## Changes, test code only

| File | Change |
|---|---|
| `SeaweedFSContainer.scala` (new, workflow-core tests) | Starts `chrislusf/seaweedfs:4.58` as `weed mini` (master, volume server, filer and S3 in one container) with the RustFS test credentials and telemetry off. `syncEveryWrite` turns fsync on for every bucket. |
| `TestObjectStore.scala` (new) | `TestObjectStore.configured()` picks the store from `TEXERA_TEST_OBJECT_STORE`: `rustfs` (default), `seaweedfs` or `seaweedfs-fsync`. |
| `S3StorageTestBase.scala` | Starts the configured store instead of RustFS. |
| `MockLakeFS.scala` | The same, for the LakeFS, object store and Postgres stack. |
| `VersionedFileStorageBenchmark.scala` | Records the object store in each sample (`object_store` column). |

New names: `SeaweedFSContainer` (follows `RustFSContainer`); `TestObjectStore.configured` (follows
`configured()` in the operator specs); `TEXERA_TEST_OBJECT_STORE` (follows the
`TEXERA_VERSIONED_FILE_BENCHMARK` settings); `syncEveryWrite` (new, open to a better word).

To run on SeaweedFS:

```
TEXERA_TEST_OBJECT_STORE=seaweedfs sbt "FileService/test"
TEXERA_TEST_OBJECT_STORE=seaweedfs-fsync TEXERA_VERSIONED_FILE_BENCHMARK=true \
  sbt "FileService/testOnly org.apache.texera.service.util.VersionedFileStorageBenchmark"
```

## Compatibility

| Check | Tests | RustFS | SeaweedFS |
|---|---:|---|---|
| workflow-core: `S3StorageClientSpec` and the `LargeBinary*` specs | 118 | pass | pass |
| File service, S3 storage selected | 578 | pass | pass |
| File service, LakeFS storage selected | 578 | pass | pass |
| Shared behavior spec, SeaweedFS with fsync on | 102 | | pass |
| Browser download: presigned GET with an attachment name, from another origin (`presign.py`) | probe | 200, name kept, `Access-Control-Allow-Origin: *` | 200, name kept, origin echoed with credentials allowed |

The frontend fetches presigned URLs with `http.get`, so the CORS answer matters; both pass.

## Deployment differences

| Setting | RustFS 1.0.0 (now) | SeaweedFS 4.58 |
|---|---|---|
| Image | `rustfs/rustfs:1.0.0`, 401 MB | `chrislusf/seaweedfs:4.58`, 1.12 GB |
| Command | image default | `mini -dir=/data -s3.port=9000 -master.telemetry=false` |
| Credentials | `RUSTFS_ACCESS_KEY`, `RUSTFS_SECRET_KEY` | `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` |
| Region | `RUSTFS_REGION`, must match `STORAGE_S3_REGION` | not set; any region is accepted |
| Health check | `GET /health`, answers before storage is ready | `GET /healthz` after about 4 s; curl is in the image |
| CORS | `RUSTFS_CORS_ALLOWED_ORIGINS=*` | every origin by default (`-s3.allowedOrigins`) |
| Telemetry | not checked | on by default: reports cluster statistics to seaweedfs.com |
| Writes synced to disk | multipart steps only | none; `fs.configure -locationPrefix=/buckets/ -fsync -apply` in `weed shell` |
| Kubernetes | RustFS Helm chart dependency | needs its own chart or manifests |
| License | Apache 2.0 | Apache 2.0 |

## Benchmark

Same suite and machine as `2-lakefs-vs-s3-storage.md`: AMD Ryzen 9 9950X (32 threads), 30 GB RAM, everything
local; LakeFS 1.80 on Postgres 15; 16 KiB files. 10, 100 and 1,000 files: five rounds, 8 upload
threads. 5,000 and 20,000 files: two rounds, 32 threads. One 256 MiB file in 16 MiB parts.

Runs, in order: RustFS, SeaweedFS, SeaweedFS, RustFS, then SeaweedFS fsync, RustFS, SeaweedFS
fsync at 5,000 files, SeaweedFS (twice, on the final fixtures). Each store's runs agree within about
10% on uploads and deletes and within about 25% on commits and downloads, and are pooled. SeaweedFS with fsync on was not run at
20,000 files: deleting each repository would take about 4 minutes. Load average from other stacks
on the machine: 2 to 7, up to 25 during the RustFS 20,000-file run.

Reading:

- **Upload** is where the stores differ. On RustFS most of the 122 to 153 ms per file is RustFS
  waiting for the disk on its three multipart steps. SeaweedFS as shipped takes 3.5 ms with the S3
  storage; LakeFS adds about 11 ms of its own. With fsync on, SeaweedFS is back at RustFS's time.
- **Delete** sends one delete per object. RustFS and SeaweedFS as shipped do not sync deletes;
  SeaweedFS with fsync on syncs each one, about 12 ms per object.
- **Commit** writes a few objects. It is slower with fsync on, because RustFS does not sync a PUT.
- **Everything else** (listing, sizes, presigning, staging, downloads) does not wait for the disk
  and is within noise on all three. Downloads are about 0.1 ms slower on SeaweedFS.

### 10, 100 and 1,000 files, and one 256 MiB file (medians)

| Workload | Operation | LakeFS on RustFS | LakeFS on SeaweedFS | LakeFS on SeaweedFS fsync | S3 on RustFS | S3 on SeaweedFS | S3 on SeaweedFS fsync |
|---|---|---:|---:|---:|---:|---:|---:|
| 10 files | create repository | 10.4 ms | 10.3 ms | 58.2 ms | 0.53 ms | 0.50 ms | 0.56 ms |
| 10 files | upload one file | 125 ms | 21.8 ms | 127 ms | 117 ms | 12.1 ms | 119 ms |
| 10 files | upload all files (8 threads) | 235 ms | 38.5 ms | 218 ms | 223 ms | 18.4 ms | 201 ms |
| 10 files | list staged changes | 7.90 ms | 7.17 ms | 8.31 ms | 1.00 ms | 1.08 ms | 1.14 ms |
| 10 files | commit | 38.0 ms | 31.3 ms | 70.9 ms | 3.87 ms | 3.20 ms | 30.2 ms |
| 10 files | list version (first read) | 0.80 ms | 0.68 ms | 0.89 ms | 1.44 ms | 1.49 ms | 1.72 ms |
| 10 files | list version (again) | 0.56 ms | 0.58 ms | 0.64 ms | 0.01 ms | 0.02 ms | 0.02 ms |
| 10 files | file size | 0.39 ms | 0.34 ms | 0.39 ms | 0.01 ms | 0.01 ms | 0.01 ms |
| 10 files | presign | 0.46 ms | 0.41 ms | 0.47 ms | 0.32 ms | 0.33 ms | 0.38 ms |
| 10 files | fetch presigned URL | 0.59 ms | 0.82 ms | 0.98 ms | 0.53 ms | 0.78 ms | 0.84 ms |
| 10 files | download | 0.81 ms | 0.99 ms | 1.15 ms | 0.80 ms | 1.05 ms | 1.13 ms |
| 10 files | stage a removal | 6.89 ms | 6.84 ms | 6.92 ms | 0.41 ms | 0.40 ms | 0.38 ms |
| 10 files | discard a staged change | 3.73 ms | 3.69 ms | 3.77 ms | 0.26 ms | 0.29 ms | 0.28 ms |
| 10 files | repository size | 1.08 ms | 1.05 ms | 1.14 ms | 0.13 ms | 0.14 ms | 0.15 ms |
| 10 files | commit one change on top | 31.6 ms | 31.6 ms | 81.2 ms | 3.58 ms | 2.54 ms | 24.3 ms |
| 10 files | delete repository | 18.4 ms | 15.3 ms | 126 ms | 10.8 ms | 7.05 ms | 152 ms |
| 100 files | create repository | 10.6 ms | 10.00 ms | 42.4 ms | 0.45 ms | 0.44 ms | 0.51 ms |
| 100 files | upload one file | 130 ms | 15.5 ms | 123 ms | 123 ms | 4.71 ms | 122 ms |
| 100 files | upload all files (8 threads) | 1.70 s | 206 ms | 1.63 s | 1.60 s | 67.4 ms | 1.58 s |
| 100 files | list staged changes | 7.94 ms | 7.51 ms | 7.70 ms | 1.19 ms | 1.06 ms | 1.45 ms |
| 100 files | commit | 36.4 ms | 37.0 ms | 85.0 ms | 4.02 ms | 3.46 ms | 46.6 ms |
| 100 files | list version (first read) | 0.95 ms | 0.76 ms | 1.01 ms | 1.52 ms | 1.68 ms | 2.07 ms |
| 100 files | list version (again) | 0.80 ms | 0.66 ms | 0.96 ms | 0.01 ms | 0.01 ms | 0.01 ms |
| 100 files | file size | 0.25 ms | 0.22 ms | 0.28 ms | 0.01 ms | 0.00 ms | 0.01 ms |
| 100 files | presign | 0.31 ms | 0.27 ms | 0.34 ms | 0.19 ms | 0.18 ms | 0.18 ms |
| 100 files | fetch presigned URL | 0.34 ms | 0.53 ms | 0.65 ms | 0.32 ms | 0.51 ms | 0.55 ms |
| 100 files | download | 0.57 ms | 0.72 ms | 0.90 ms | 0.46 ms | 0.63 ms | 0.66 ms |
| 100 files | stage a removal | 6.76 ms | 6.71 ms | 6.77 ms | 0.14 ms | 0.15 ms | 0.15 ms |
| 100 files | discard a staged change | 3.59 ms | 3.55 ms | 3.61 ms | 0.10 ms | 0.11 ms | 0.11 ms |
| 100 files | repository size | 1.22 ms | 1.39 ms | 1.17 ms | 0.11 ms | 0.14 ms | 0.10 ms |
| 100 files | commit one change on top | 31.4 ms | 35.0 ms | 66.8 ms | 3.25 ms | 2.65 ms | 24.4 ms |
| 100 files | delete repository | 57.9 ms | 35.3 ms | 704 ms | 44.6 ms | 25.2 ms | 1.25 s |
| 1000 files | create repository | 11.4 ms | 10.3 ms | 69.9 ms | 0.34 ms | 0.32 ms | 0.40 ms |
| 1000 files | upload one file | 130 ms | 14.5 ms | 123 ms | 122 ms | 3.46 ms | 122 ms |
| 1000 files | upload all files (8 threads) | 16.3 s | 1.83 s | 15.6 s | 15.3 s | 435 ms | 15.6 s |
| 1000 files | list staged changes | 10.2 ms | 9.64 ms | 9.95 ms | 2.86 ms | 2.06 ms | 3.09 ms |
| 1000 files | commit | 48.8 ms | 35.8 ms | 71.1 ms | 22.1 ms | 6.30 ms | 34.4 ms |
| 1000 files | list version (first read) | 4.07 ms | 3.77 ms | 4.33 ms | 3.79 ms | 1.91 ms | 2.75 ms |
| 1000 files | list version (again) | 3.98 ms | 3.62 ms | 3.82 ms | 0.02 ms | 0.02 ms | 0.02 ms |
| 1000 files | file size | 0.22 ms | 0.19 ms | 0.22 ms | 0.00 ms | 0.00 ms | 0.00 ms |
| 1000 files | presign | 0.28 ms | 0.24 ms | 0.28 ms | 0.09 ms | 0.08 ms | 0.09 ms |
| 1000 files | fetch presigned URL | 0.39 ms | 0.44 ms | 0.52 ms | 0.34 ms | 0.38 ms | 0.47 ms |
| 1000 files | download | 0.55 ms | 0.64 ms | 0.76 ms | 0.32 ms | 0.42 ms | 0.52 ms |
| 1000 files | stage a removal | 6.68 ms | 6.70 ms | 6.73 ms | 0.10 ms | 0.08 ms | 0.10 ms |
| 1000 files | discard a staged change | 3.51 ms | 3.53 ms | 3.55 ms | 0.07 ms | 0.05 ms | 0.07 ms |
| 1000 files | repository size | 4.41 ms | 4.33 ms | 4.61 ms | 0.20 ms | 0.20 ms | 0.20 ms |
| 1000 files | commit one change on top | 44.0 ms | 31.1 ms | 67.6 ms | 18.4 ms | 3.96 ms | 23.9 ms |
| 1000 files | delete repository | 408 ms | 239 ms | 11.7 s | 394 ms | 187 ms | 11.4 s |
| one 256 MiB file | upload (16 MiB parts) | 1.28 s | 634 ms | 2.07 s | 1.23 s | 616 ms | 1.88 s |
| one 256 MiB file | commit | 32.5 ms | 37.2 ms | 113 ms | 1.93 ms | 1.71 ms | 36.8 ms |
| one 256 MiB file | download | 151 ms | 138 ms | 145 ms | 130 ms | 115 ms | 119 ms |

### 5,000 and 20,000 files (medians)

| Workload | Operation | LakeFS on RustFS | LakeFS on SeaweedFS | LakeFS on SeaweedFS fsync | S3 on RustFS | S3 on SeaweedFS | S3 on SeaweedFS fsync |
|---|---|---:|---:|---:|---:|---:|---:|
| 5000 files | create repository | 12.4 ms | 11.3 ms | 64.7 ms | 0.80 ms | 0.79 ms | 0.68 ms |
| 5000 files | upload one file | 151 ms | 14.6 ms | 140 ms | 149 ms | 8.91 ms | 136 ms |
| 5000 files | upload all files (32 threads) | 23.9 s | 3.60 s | 22.1 s | 23.4 s | 3.02 s | 22.2 s |
| 5000 files | list staged changes | 47.1 ms | 43.4 ms | 43.2 ms | 18.4 ms | 18.1 ms | 19.1 ms |
| 5000 files | commit | 56.5 ms | 48.6 ms | 96.2 ms | 40.7 ms | 30.9 ms | 80.2 ms |
| 5000 files | list version (first read) | 23.2 ms | 18.1 ms | 20.7 ms | 16.1 ms | 14.0 ms | 14.7 ms |
| 5000 files | list version (again) | 18.8 ms | 16.8 ms | 21.0 ms | 0.28 ms | 0.06 ms | 0.27 ms |
| 5000 files | file size | 0.21 ms | 0.21 ms | 0.21 ms | 0.00 ms | 0.00 ms | 0.00 ms |
| 5000 files | presign | 0.26 ms | 0.26 ms | 0.26 ms | 0.13 ms | 0.13 ms | 0.12 ms |
| 5000 files | fetch presigned URL | 0.44 ms | 0.55 ms | 0.55 ms | 0.45 ms | 0.51 ms | 0.49 ms |
| 5000 files | download | 0.52 ms | 0.71 ms | 0.70 ms | 0.38 ms | 0.52 ms | 0.50 ms |
| 5000 files | stage a removal | 6.71 ms | 6.69 ms | 6.73 ms | 0.10 ms | 0.11 ms | 0.11 ms |
| 5000 files | discard a staged change | 3.53 ms | 3.52 ms | 3.54 ms | 0.07 ms | 0.08 ms | 0.08 ms |
| 5000 files | repository size | 22.2 ms | 20.4 ms | 19.7 ms | 1.00 ms | 1.07 ms | 1.04 ms |
| 5000 files | commit one change on top | 41.9 ms | 37.4 ms | 93.2 ms | 28.2 ms | 14.7 ms | 49.2 ms |
| 5000 files | delete repository | 2.62 s | 975 ms | 60.5 s | 2.33 s | 910 ms | 61.0 s |
| 20000 files | create repository | 15.4 ms | 11.7 ms | – | 0.48 ms | 0.42 ms | – |
| 20000 files | upload one file | 152 ms | 14.0 ms | – | 153 ms | 7.25 ms | – |
| 20000 files | upload all files (32 threads) | 97.1 s | 29.5 s | – | 98.1 s | 24.8 s | – |
| 20000 files | list staged changes | 134 ms | 134 ms | – | 29.8 ms | 28.1 ms | – |
| 20000 files | commit | 83.6 ms | 68.0 ms | – | 92.6 ms | 78.1 ms | – |
| 20000 files | list version (first read) | 71.4 ms | 68.7 ms | – | 17.4 ms | 21.2 ms | – |
| 20000 files | list version (again) | 60.5 ms | 63.4 ms | – | 0.11 ms | 0.10 ms | – |
| 20000 files | file size | 0.19 ms | 0.20 ms | – | 0.00 ms | 0.00 ms | – |
| 20000 files | presign | 0.25 ms | 0.26 ms | – | 0.08 ms | 0.08 ms | – |
| 20000 files | fetch presigned URL | 0.36 ms | 0.50 ms | – | 0.35 ms | 0.40 ms | – |
| 20000 files | download | 0.50 ms | 0.70 ms | – | 0.30 ms | 0.44 ms | – |
| 20000 files | stage a removal | 6.61 ms | 6.65 ms | – | 0.09 ms | 0.07 ms | – |
| 20000 files | discard a staged change | 3.45 ms | 3.48 ms | – | 0.06 ms | 0.05 ms | – |
| 20000 files | repository size | 63.4 ms | 65.3 ms | – | 2.39 ms | 1.67 ms | – |
| 20000 files | commit one change on top | 60.9 ms | 59.2 ms | – | 43.7 ms | 44.1 ms | – |
| 20000 files | delete repository | 9.85 s | 3.74 s | – | 12.2 s | 3.73 s | – |
| one 256 MiB file | upload (16 MiB parts) | 1.34 s | 705 ms | 2.11 s | 1.39 s | 670 ms | 1.49 s |
| one 256 MiB file | commit | 41.3 ms | 44.2 ms | 111 ms | 2.34 ms | 2.17 ms | 42.1 ms |
| one 256 MiB file | download | 177 ms | 143 ms | 147 ms | 130 ms | 145 ms | 117 ms |

`raw/seaweedfs-vs-rustfs/summarize.py` rebuilds these tables from the sample CSVs (24 MB, not committed).

## Not tested

- A full Texera stack on SeaweedFS (Docker Compose or Helm), including Iceberg results through
  Lakekeeper and the `rustfs-init` bucket job.
- The Python tests, `LakeFSStorageClientMtimeSpec` (it starts its own RustFS), and the mount.
- SeaweedFS as separate master, volume and filer servers, replication, and how it reclaims space
  after deletes.
