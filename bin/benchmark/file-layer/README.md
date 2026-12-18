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

# File-layer benchmark

Measures two choices on one machine:

1. **Part 1, the version-controlled file layer:** LakeFS 1.80, as today, against our own layer on S3
   (`S3VersionedFileStorageClient`). Both are driven through `VersionedFileStorageClient` by
   `file-service/src/test/scala/org/apache/texera/service/util/FileLayerBenchmark.scala`.
2. **Part 2, how a computing unit sees a version as files:** main's mounter (GeeseFS v0.43.8 through
   the file service's S3 proxy and LakeFS), JuiceFS 1.4.2, SeaweedFS 4.58, and a copy to the
   unit's local disk, file by file or as one archive.

Every server runs in Docker on the host network, on the ports in `bench.env`; data and results go
under `$BENCH_HOME` (default `~/texera-bench`).

## Run it

From the repository root:

```bash
bin/benchmark/file-layer/stack.sh up
docker build -f bin/benchmark/file-layer/unit.dockerfile -t texera-bench-unit .
bin/benchmark/file-layer/build-env.sh keep
bin/benchmark/file-layer/make-data.sh
bin/benchmark/file-layer/classpath.sh
```

`stack.sh up` starts PostgreSQL, RustFS, LakeFS and SeaweedFS and loads Texera's schema.
`build-env.sh keep` builds the Default environment (`amber/requirements.txt`) in a unit the way
`PveManager` does and keeps it, with an archive of it, under `$BENCH_HOME/data`; `build-env.sh time`
only times the build. `make-data.sh` makes the model (2 GiB) and the dataset (10,000 files of
100 KiB).

`classpath.sh` compiles the file service's tests and writes their classpath under `$BENCH_HOME`. It
needs the jOOQ sources of the S3 layer's tables: generate them first against the benchmark's
database with `source bin/benchmark/file-layer/bench.env && texera_storage_env && sbt DAO/jooqGenerate`.

Part 1 (the write phase keeps its last round's repositories for the read phase and for Part 2):

```bash
bin/benchmark/file-layer/part1.sh write ~/texera-bench/data ~/texera-bench/results/part1 3
bin/benchmark/file-layer/part1.sh read ~/texera-bench/results/part1 3
```

Part 2, every scenario with the repeats in `part2.py`'s `MATRIX`, then today's baseline three times:

```bash
bin/benchmark/file-layer/fileservice.sh start
bin/benchmark/file-layer/part2.py setup
bin/benchmark/file-layer/part2.py all
for i in 1 2 3; do bin/benchmark/file-layer/build-env.sh time | tee -a ~/texera-bench/results/part2/baseline.txt; done
```

`part2.py run <scenario> <candidate>...` runs one scenario: `start`, `walk`, `read-large`,
`random-read`, `dataset`, `posix` or `restart` (with `--restart kill` or `--restart upgrade`);
`unit/unit_bench.py` describes each. `part2.py together <candidate>... --units 10` starts units at
the same moment.

GeeseFS and a file-by-file copy lose file times, so Python recompiles the environment's bytecode
on every start. To see how much of the start that costs, publish the environment with bytecode
that does not check its sources' times, and start from it:

```bash
bin/benchmark/file-layer/part2.py setup-hash
bin/benchmark/file-layer/part2.py run start geesefs-hash copy-files-hash --repeat 5
```

Then:

```bash
bin/benchmark/file-layer/summarize.py ~/texera-bench/results
bin/benchmark/file-layer/fileservice.sh stop
bin/benchmark/file-layer/stack.sh down
```

`summarize.py` writes `summary.md` (every measure: median, count and range) and `doc-tables.md`
(the benchmark document's tables) next to the results.
