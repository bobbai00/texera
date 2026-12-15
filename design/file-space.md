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

# The File Space: One Storage Layer Under The Catalog

Design note for Texera 2.0 (branch `t20/catalog`), approved on December 14, 2026. It is the plan of record for how
datasets, models and environments are stored and how they reach a computing unit. Read it before changing either.

## Status

| Stage | What | Status |
|---|---|---|
| 0 | Prove it: the conformance check, and a trial of the candidate filesystems | not started |
| 1 | The file space, and environments mounted from it | not started |
| 2 | Datasets and models are folders; LakeFS and the mounter leave | not started |
| 3 | Folders for UDFs, on every node | not started |
| 4 | Many machines | not started |

Each stage ends by updating this table. Stage 0 adds what it measured.

## Context

A computing unit gets its files in three ways today, and each is tied to one product:

- **Datasets and models** live in LakeFS. A scan reads a file through a signed link to the object LakeFS chose for
  it. A UDF that needs a folder gets one from a privileged mounter (GeeseFS, through a proxy in the file service):
  asked for operator by operator as a run reaches them, on the unit's main node only, on Kubernetes only. It is
  switched off in both 2.0 stacks, and no end-to-end test covers it.
- **Environments** are archives in object storage. Every pod of every unit downloads and unpacks the builds it runs,
  onto its own disk.
- **LakeFS** moved to the BUSL 1.1 license from v1.87.0, so Texera is pinned to 1.80.

The direction this design follows:

- A unit sees **read-only folders**, attached to the **unit** (all its nodes), not to an operator.
- Environments are **managed, versioned folders** that units mount.
- A version is **a plain folder with the version in its path**. Copy-on-write is not needed.
- The **catalog decides** who may read what. Storage only enforces it.
- The code speaks **interfaces, not products**, mounting included. JuiceFS, SeaweedFS and others stay replaceable.
- Fresh database. No migration, no backward compatibility.

**Outcome:** one folder tree on a shared filesystem replaces LakeFS, GeeseFS, the privileged mounter, the file
service's S3 proxy, the download of builds by every pod, signed links inside plans, and the user's token inside
units.

## The Model In One Minute

### Five Interfaces, No Product In The Code

| Texera needs | The code speaks | Runs on today | After |
|---|---|---|---|
| Catalog and metadata | PostgreSQL | Postgres | same |
| Tables of executions | Iceberg REST catalog, a token per execution | Lakekeeper | same |
| Objects: large binaries, build archives, the tables' files | S3, with signed links | RustFS, or S3 on AWS | same; the LakeFS bucket goes |
| Folders: datasets, models, environments | POSIX paths (`java.nio.file`) | LakeFS, GeeseFS, downloads | **the file space** |
| Mounting | `MountProvider`: which folder, where, read-only. The storage's own volume driver does the mount | a privileged mounter | a storage plugs in as a provider; no privileged part of ours |

One product may serve several rows. SeaweedFS documents an S3 API, a mount and an Iceberg catalog; JuiceFS adds a
mount on top of an S3 store. The code does not know which is underneath, so "everything in one system" becomes a
way to deploy, not a rewrite.

### The File Space

One folder tree. The deployment provides it; the code only reads and writes paths.

```
datasets/<id>/<version>/…               a published version: never changes
models/<id>/<version>/…
environments/<id>/<version>/<build>/…   a version's build, unpacked: one for each kind of machine
staging/…                               uploads, and changes waiting to become a version
mounts/<unit>/…                         the one folder a unit mounts: links to what is attached to it
```

- **One machine** (Docker, a one-node cluster): a Docker volume, or a folder of the node. Nothing new to run.
- **Many machines:** a shared filesystem that has a Kubernetes volume driver. By their documentation JuiceFS fits,
  NFS and CephFS can, SeaweedFS not yet, and Amazon EFS does not (see
  [What The Documentation Check Found](#what-the-documentation-check-found)).
- **"Supported" means it passes the conformance check** (Stage 0). One default is tested per deployment; another is
  supported when it passes. The two services that write run a short form of the check when they start, and refuse a
  space that fails it.
- **A unit must not be able to reach the storage behind the space.** That storage asks for a credential units do not
  hold, and the units' network rules block it.

### What `mounts/<unit>/` Is

It is the unit's mount point.

- **It is the one folder a unit's nodes mount** for datasets and models, read-only, from the moment the unit starts.
- **It holds no data of its own.** It holds links: second names for files that live in `datasets/` and `models/`. A
  link takes no space.
- **Why not mount `datasets/7/3/` itself?** A pod's mounts are fixed when it starts, on Kubernetes and on Docker,
  and a unit is given datasets while it runs. Mounting all of `datasets/` would let a unit read everyone's.
- **So "attach" means:** the file service puts links to that version's files into the unit's folder. A unit can read
  what was attached to it, and nothing else.

### Mounting Is One Operation, And A Storage Plugs Into It

**Who does the mount.** Never Texera's code. Each storage ships a volume driver for Kubernetes (the standard
interface, CSI): JuiceFS, SeaweedFS, NFS and CephFS all have one. The driver mounts the storage on every machine
that runs a pod of the unit. On Docker, Docker mounts a volume. The code only says which folder, where, and
read-only.

**The operation, in the code.** Two small interfaces, so nothing else knows the storage:

```scala
/** One folder of the space as a unit sees it: always read-only. */
case class UnitMount(folder: String, at: String)   // "mounts/42" at "/var/lib/texera/mounts/42"

/** How a unit's folders reach its machines. One implementation for each way to mount. */
trait MountProvider {
  def mount(unit: Int, mounts: Seq[UnitMount]): UnitStorage   // what the unit's pods need
  def unmount(unit: Int): Unit
}

/** How a running unit is given a version, and loses it. One implementation for each way to attach. */
trait Attacher {
  def attach(unit: Int, version: Version, files: Option[Seq[String]]): Unit
  def detach(unit: Int, version: Version): Unit
}
```

| Interface | Implementation | For | When |
|---|---|---|---|
| `MountProvider` | `ClaimSubPath`: one read-only volume for all units; each unit mounts its sub-folder of it | any storage with a Kubernetes driver; a node's folder | Stage 1, the default |
| | `VolumePerUnit`: a volume for each unit, so the driver itself mounts only that unit's folder (JuiceFS `subdir`, SeaweedFS `path`) | a storage where a sub-folder of a shared volume proves unsafe | only if Stage 0 shows the need |
| | a client of the storage run on the machine (`juicefs mount`, `weed mount`) | units outside Kubernetes | later |
| `Attacher` | `Links`: hard links into the unit's folder | every storage that passes the check | Stage 2, the default |
| | `Clone`: the storage's own instant copy of a folder (JuiceFS `clone`) | very large versions | later |

On Docker and in local development nothing launches the unit, so there is no call to make: the same two mounts are
written in the compose file, or are paths in the configuration.

**A storage plugs in as a profile: settings, not code.** One setting, `fileSpace.provider`, picks it. A profile
holds:

- its two volumes over the one filesystem: read-write for the services, read-only for units (driver, credentials,
  mount options);
- which `MountProvider` and which `Attacher` it uses;
- what the conformance check measured for it (how many links a file may have, how late another machine sees a new
  entry);
- its endpoints, which the units' network rule blocks.

The plan ships `local` (Stage 1), then `juicefs` and `seaweedfs` (Stage 4, each when it passes the check). Another
storage is another profile. Code is added only for a new way to mount or to attach.

**One example, JuiceFS on a cluster:**

1. The cluster has the JuiceFS driver. The `juicefs` profile declares the two volumes.
2. A unit is created. The manager makes `mounts/42/` and asks the `MountProvider`, which answers: the read-only
   volume, with `environments` and `mounts/42` as sub-folders.
3. Kubernetes places the unit's pods on any machines. On each, the JuiceFS driver mounts the filesystem read-only,
   and the pod sees `/var/lib/texera/environments` and `/var/lib/texera/mounts/42`.
4. A run reads dataset 7, version 3. The file service checks access and the `Attacher` links its files into
   `mounts/42/datasets/7/3/`. Every node of the unit sees them, within about a second.

With SeaweedFS the steps are the same; only the profile differs.

### Who Touches It

| Who | Access | Writes |
|---|---|---|
| File service | whole space, read-write | versions, staging, the links in `mounts/` |
| Unit manager | whole space, read-write | builds; each unit's folder in `mounts/`, made and removed with the unit |
| Compiling service | whole space, read-only | nothing (it reads a file's first rows for its schema) |
| **Every node of a unit** | `environments/` and its own `mounts/<unit>/`, **read-only** | nothing |
| Builder, Dashboard, catalog, the rest | none | |

Read-only means the filesystem's own mount where a driver makes it, not only a flag on the container. The two
services that write run as one user, as their images do today: only a file's owner may link a read-only file.

### A Version Is A Folder

1. Uploads land in `staging/`. The browser's upload API stays as it is.
2. On "create version", the file service takes the dataset's next number and builds that folder: a hard link for
   each file the previous version has and this one keeps, the staged files moved in, the removed files left out. An
   unchanged file is stored once.
3. It writes the version's manifest (path, size and SHA-256 of each file) and makes the new files read-only.
4. Then it writes the version's row, with its file count, its size and its digest. **The row is the publish:**
   nothing reads a folder that has no row, and such a folder is a leftover, cleared when its number is used again.
   No folder is renamed into place, so nothing leans on a filesystem renaming a folder atomically.

### A Unit Gets Folders

1. When an execution is created, or a paused one is changed, the Dashboard lists what the plan reads: the files of
   its scans, and the dataset and model versions its UDF parameters name.
2. It asks the file service to attach them to the unit. The file service checks, by the catalog's rules
   (`ResourceAccess`): this user may run on this unit, and may read each version.
3. Attaching makes hard links under `mounts/<unit>/datasets/<id>/<version>/…`. No data is copied and no mount is
   made: the unit has had its folder mounted since it started, and the links appear in it on every node.
4. Operators open `/var/lib/texera/mounts/<unit>/…` as ordinary files. A plan carries paths, not signed links.
5. Links go when the unit ends, when the user loses access, or when the version is deleted. A sweep each minute does
   it, and clears what a crash left behind.

### Environments

- **An environment has versions, as a dataset has, and the version is in the path:**
  `environments/<id>/<version>/<build>/`.
- **Why one more level:** a version is built once for each kind of machine it runs on (CPU or GPU, each processor),
  under each release of Texera's Python runtime. Default version 1 has two builds, one for CPU and one for GPU.
  `<build>` reads like `cpu-x86_64-0d5296eb4f9a`: the hardware, the processor, and the start of the build's key.
- **Before this design** a build's folder was named by its key alone, a hash that hides the version. A key already
  belongs to one version, so no build was shared between versions and nothing is lost.
- **The sandboxed builder stays as it is:** it builds, packs and uploads an archive to a signed link. It holds no
  credential and mounts nothing. It is told the build's place, because a build holds its own path.
- **The unit manager imports each finished archive.** It checks the digest, unpacks into the build's folder, makes
  it read-only, writes the build's manifest last, and only then marks the build READY. A unit runs a build once its
  manifest is there.
- **Units mount `environments/` whole,** read-only, at `/var/lib/texera/environments`, the path builds are made for.
  A READY build is simply there: no download, no cache in each pod, and a UDF cannot change a build.
- **Why whole, and not attached to each unit like a dataset:** every unit runs Default, and Default alone is 16,000
  files. Linking it into every unit would cost each unit that, for something every user may read anyway. The cost:
  any unit can read any build, as before.

## Decisions

| Question | This design | Not chosen, and why |
|---|---|---|
| How a running unit gets a new folder | links in the unit's own folder | A helper of ours on each machine that bind-mounts: instant, but privileged, per machine, stale when the filesystem's driver restarts, and awkward on Docker. Fixing a unit's folders when it starts: simplest, but a new dataset would need a restart. |
| How a storage plugs in | a profile of settings; two interfaces in the code (`MountProvider`, `Attacher`) | A class of ours for each product that runs its client: it would redo, with privilege, what each product's own driver already does. |
| How a unit gets environments | all of `environments/`, mounted read-only | Attaching builds to each unit like datasets: 16,000 links a unit for Default alone. |
| Where a build lives | under its environment and version: `environments/<id>/<version>/<build>/` | Under its key alone: a hash that hides the version. |
| What makes a version or a build exist | its row in the catalog; for a unit, a build's manifest, written last | Renaming the folder into place: SeaweedFS renames a folder file by file, and not every filesystem does it atomically. |
| Who writes | two trusted services | Units or the builder writing: they run users' and packages' code. |
| The product | none in the code; a default per deployment, picked by Stage 0 (the documentation points to JuiceFS) | Choosing JuiceFS or SeaweedFS from their documentation alone. |
| `DatasetFileDocument` in a UDF | opens files of the versions the plan names, from the unit's folder | Asking the file service with the owner's token: one of the two reasons a unit held that token (the mounter was the other). |

## What It Costs

- **Publishing, attaching and detaching cost time per file, not per byte.** A version of 100,000 files is 100,000
  links when it is published, and again when a UDF attaches all of it to a unit. JuiceFS's own benchmark on
  PostgreSQL gives 1.4 ms a link: over two minutes on one thread, less in parallel. A scan attaches only the files
  it reads. Stage 0 measures the rate. Past about 100,000 files, attaching a whole version needs the instant kind
  (see [Later](#later)).
- **Each link is a row in the filesystem's metadata.** Twenty units that each attach a million files are twenty
  million rows.
- **Deleting or unsharing reaches a unit within a minute, not at once** (the sweep). A file a run has open stays
  readable until the run closes it.
- **Downloads pass through the file service.** Before, a browser downloaded straight from the object store. Uploads
  already passed through.
- **The unit is the reader.** Whoever may run on a unit can read what is attached to it. A unit is its owner's alone
  unless the deployment lets units be shared. On single-node, all users share the one unit.
- **Every unit can read every build**, as before: the units' S3 user read and listed the whole builds bucket.
- **Many machines need a shared filesystem to run,** with its metadata store and its driver. The managed one on AWS,
  EFS, does not fit (177 links to a file), so AWS would run JuiceFS over S3. One machine needs nothing.
- **Python imports read from the mount.** On one machine that is local disk. Importing from a network filesystem is
  a known weak spot (HPC sites advise against it): each start pays a round trip per file once the client's short
  cache expires, and every unit on a machine shares one client. Builds already carry compiled bytecode, which helps.
  Stage 0 measures it; if it is too slow, builds stay unpacked on each machine.
- **It changes paths the engine branch owns** (listed below), mostly by deleting LakeFS and mounter code.
- **It moves this branch further from upstream.** In the 90 days before December 14, 2026, apache main changed the
  file service 21 times and the storage code of `workflow-core` 20 times. After Stage 2, each merge of apache main
  conflicts there, and taking this upstream means proposing there that LakeFS goes.

## Stage 0: Prove It (No Service Changes)

1. **Write the conformance check first**, in a new module `common/file-space` (sbt project `FileSpace`, on `Config`
   only; it touches files, never the database): a spec, and a `main` that takes a folder. It checks hard links
   (between folders; same bytes; they outlive the original; a link leaves the file's time alone; how many one file
   may have), symbolic links, the executable bit and running a program from the folder, atomic rename of a file,
   writes at an offset, `fsync`, long and Unicode names, a read-only mount refusing writes, and how long a second
   mount takes to see a new entry.
2. **Run it on four providers:** a Docker volume; a node's folder on kind; JuiceFS (object store plus PostgreSQL)
   and SeaweedFS, each mounted on one host and through its Kubernetes driver on a kind cluster of three nodes. On
   the cluster, also: the units' volume mounted read-only by the driver; both ways to mount a unit's sub-folder (a
   sub-folder of a shared volume, which JuiceFS's documentation recommends when many pods share a machine, and a
   volume of the unit's own); and the driver restarted under a running pod.
3. **Measure three things on each:**
   - the first and second `import` from Default's, Plotting's and Hugging Face's builds, against a copy on local
     disk;
   - links per second when attaching 1,000, 10,000 and 100,000 files;
   - the time to unpack Default (147 MB) and Hugging Face with CUDA (3.2 GB).
4. **Decide, and write it here and in `HANDOVER.md`:** the default shared filesystem and its settings (for JuiceFS:
   trash off, its caches for data that never changes, a cache on local disk); whether a run warms a build before
   first use; anything a filesystem failed.

If links or imports fail on both products, the stage they belong to changes before it starts: the helper in place of
links, or builds unpacked on each machine.

## Stage 1: The File Space, And Environments Mounted From It

- **Module `common/file-space`:** `FileSpace` (the layout, and a marker that ties a space to its database, so a
  wiped database never meets old folders), the short check a service runs when it starts, read-only marking, walks
  that follow no links.
- **Config:** new `common/config/src/main/resources/file-space.conf` and `FileSpaceConfig.scala`: `file-space.root`
  (`TEXERA_FILE_SPACE_ROOT`), and where a unit sees its folders.
- **Mounting:** `UnitMount` in the module; `MountProvider` and its first implementation, `ClaimSubPath`, in the unit
  manager, where pods are made. `KubernetesClient.unitPod` takes its volumes from the provider and no longer writes
  them itself. `file-space.provider` in the configuration picks the profile.
- **Providing it:**
  - Docker: a volume `file_space` and a `file-space-init` service that makes the layout, in
    `bin/single-node/docker-compose.yml`, as `rustfs-init` makes the buckets. Mounting a sub-folder of a volume
    needs Docker Engine 26 and Compose 2.26.
  - Kubernetes: a `fileSpace` block in the chart's values, off by default, with `fileSpace.provider`. The first
    profile, `local`, in a new `bin/texera-2-0/k8s/templates/file-space/`: two volumes over a folder of the node, as
    the chart's `texera.localPersistence` gives Postgres and RustFS. In every profile the services' volume is
    read-write and the units' is **read-only by the driver** (`ReadOnlyMany`, `persistentVolumeClaim.readOnly`). The
    mount goes in the chart's deployments (the 2.0 layer adds templates but cannot change the chart's own).
  - Two rules: a service mounts the whole space as one mount (a link cannot cross two mounts, even of one
    filesystem), and no pod that mounts it sets `fsGroup` (the kubelet would re-own every file).
- **Import** (`computing-unit-managing-service/.../environment/`): `EnvironmentBuilds.watch()` imports a build its
  builder finished, off the loop's thread, before `recordReady`. The unpacking moves from `EnvironmentCache.unpack`
  (amber) into the new module. What came of a build (`EnvironmentBuildManifest`) is written into the space in place
  of the bucket.
- **A build's place:** `Environments` (`common/resource`) gives each build its place,
  `<id>/<version>/<hardware>-<arch>-<start of key>`. The key stays what names its archive and its row. Three things
  learn the place where they used the key:
  - the builder (`BuildTask`, `environment-builder/build.py`), for the build and for each build under it;
  - the plan (`StoredEnvironmentBuild` in `storedplan.proto`);
  - the unit, which runs `<root>/<place>/bin/python`.
- **Unit:** `MountedEnvironments` takes the place of `EnvironmentCache` behind `PythonEnvironments`. `prepare` waits
  until each build of the chain is there, or its failure is recorded; `interpreterFor` stays.
  `environments.unit.python = builds` keeps its meaning (the unit runs the builds' Python); `local` stays for tests
  and development.
- **Pods:** through the provider, a unit's pod mounts the `environments` sub-folder read-only in place of the
  `emptyDir`, and the `ephemeral-storage` request goes. The Docker unit mounts the volume's `environments`
  sub-folder read-only.
- **Goes:** `EnvironmentCache` and `S3BuildStore`, the units' read access to the builds bucket,
  `kubernetes.computing-unit-environment-cache-size`, the `environment_builds` volume.
- **Tests first:** a build's place (two builds of one version differ; two versions never share one; the builder's
  own tests build at the place and find the builds under it at theirs); the importer (a good archive appears at its
  place, read-only, with each file's time and mode kept, or Python would compile every module again on each start; a
  wrong digest, an entry outside the build's folder, a file written through a link, a device file: refused, and
  nothing appears; a stale folder is replaced; leftovers of a crash are cleared); `MountedEnvironments` (there;
  appears while waiting; failed; never appears); `ClaimSubPath` (the read-only volume, a sub-folder for each mount,
  nothing writable; an unknown provider is refused at start); `KubernetesClientSpec` (a pod's volumes are the
  provider's, no `emptyDir`).
- **Done when** `environment/environments.spec.ts`, `workflow/python-environments.spec.ts`,
  `compute/unit-nodes.spec.ts` and `workflow/demo-workflows.spec.ts` pass on Docker and on kind, and a UDF that
  writes under `/var/lib/texera/environments` fails.

## Stage 2: Datasets And Models Are Folders; LakeFS And The Mounter Leave

- **This is the large stage.** About 120 files name LakeFS (43 of source, 41 of tests, 34 of deployment and CI), and
  the file service's three resource classes are about 3,800 lines.
- **Order inside the stage, each step green:** the module with its specs; the file service behind one interface,
  still on LakeFS; the file-space implementation, the compile and unit sides, and the switch; LakeFS and the mounter
  deleted from code, stacks and CI.
- **Module:** `VersionedFolders` (staging, publish, manifest, file tree), `Uploads` (parts written at their offsets
  into one file), and `Attacher` with its first implementation, `Links` (attach, detach, sweep). Links are made in
  parallel, and an attach asked again continues where it stopped. Where a filesystem refuses one more link to a
  file, the file is copied.
- **File service:** each call of `LakeFSStorageClient` in `ResourceUploadService`, `DatasetResource`,
  `ModelResource`, `CoverImageUtils`, `StagedFileCleanupJob` and `FileService` becomes a call on the module. Routes
  stay. `repositoryName` and `versionHash` leave the answers: neither frontend reads them. A download link becomes a
  link to the file service itself with a short-lived signed token; the file is streamed, ranges included.
- **Agent service:** `readFileStart` (`agent-service/src/api/resource-api.ts`) read a file's first bytes through the
  S3 proxy. It moves to the download route with a range, and `repositoryName` and `versionHash` leave its types and
  specs.
- **The mounter's path is deleted here**, because it reads through LakeFS's names: `RepositoryMountManager`,
  `RegionExecutionManager.mountRegionRepositories`, the mounts in `ExecutionReconfigurationService`, the pin to the
  main node in `NodePlacement.preferenceOf`; `ComputingUnitMountResource`, `MounterClient`,
  `ComputingUnitNodeLocator`; `S3ProxyServlet`; `bin/mounter`, `bin/dockerfiles/mounter.dockerfile`, the chart's
  mounter templates and values, its settings in `kubernetes.conf`, its image in the image-build workflow. It was off
  in both stacks, and no demo, test or agent prompt passed a dataset or model to a UDF. Until Stage 3, such a
  parameter is refused when the workflow compiles.
- **Attach route** in the file service. Its checks are the mount authority's (`ComputingUnitMountResource`):
  `ComputingUnits.levelOf >= Write`, `ResourceAccess.levelOf >= Read`, and the version exists.
- **Database** (`sql/texera_ddl.sql` in place, then jOOQ):
  - `dataset.repository_name`, `model.repository_name`: dropped. Paths use the resource's id.
  - `dataset_version`, `model_version`: `version_hash` becomes `digest`; add `file_count`, `size_bytes`. A size no
    longer needs a call to storage.
  - Upload sessions: `physical_address` dropped.
  - New `computing_unit_attachment (cuid, rid, vno, uid, whole, attached_at)`.
  - `sql/texera_lakefs.sql`: deleted.
- **Compile** (`common/workflow-core/.../storage`, `common/workflow-compiler`): `FileResolver` resolves a name to
  `dataset:///<id>/<version>/<file>`; `DocumentFactory` opens it from the space; a plan's file carries its place in
  the space. `InputFileLocator` and `DatasetVersionLister` get implementations on the space, wired in
  `PlanToRun.bindingsFor`.
- **Dashboard:** in `ExecutionCreator.plannedFrom`, attaching takes the place of `linkedBy(linker)`;
  `OperatorUpdates` does the same for a change. A refused attach closes the execution with its reason.
- **Unit:** `ExecutorInputs.open` returns a `ReadonlyLocalFileDocument` under the unit's folder. On a network
  filesystem a node may see a new link a moment late, so it waits for the file up to the delay Stage 0 measured. A
  unit's pod mounts `mounts/<cuid>` read-only on every node; the manager makes the folder before the pods and
  removes it after them. The Docker unit mounts `mounts/` read-only.
- **Goes, with the mounter's path above:** `LakeFSStorageClient`, `LakeFSFileDocument`, `LakeFSInputLinker`,
  `LakeFSDatasetVersionLister`, `LakeFSFileNode`, `LakeFSExceptionHandler`, `InputLinker`, `InputLink`,
  `LinkDocument`, `Repositories.idsOf`, `storage.lakefs.*`, `storage.input-links.*`, the `io.lakefs:sdk` dependency,
  the `lakefs` service and subchart, the LakeFS bucket, `MockLakeFS` and `LakeFSRepositoryStub`, the LakeFS steps of
  CI.
- **Tests first:** `VersionedFolders` (an unchanged file is one inode in both versions; a changed file leaves the
  old version's bytes and times alone; a removed file is absent; a publish that fails leaves no version, and its
  leftover folder is cleared; names with `..` are refused); `Uploads` (parts out of order; a missing part refuses
  the finish; abort; resume); `Links` (files, then the whole version; twice is once; a path out of the version is
  refused; the sweep); the resources' access cases (read, write, own, public); `ExecutionCreator` (attach before
  hand-over; a refusal closes the execution). File-service specs run on a temporary folder in place of a LakeFS
  container.
- **Done when** the `dataset/*` specs, `workflow/dataset-file.spec.ts` and the demos pass on both stacks with no
  LakeFS running.

## Stage 3: Folders For UDFs, On Every Node

- **Plan:** an operator says which versions its UDF parameters name (`RepositoryMounts`, renamed for what it
  becomes: the folders it reads). The Dashboard attaches from it, and the cache key includes it. Its locator becomes
  the place in the space (`models/<id>/<version>`). Nothing on the unit mounts for an operator.
- **Attach:** whole versions, at creation and at a change, together with the files of scans.
- **Unit:** `UdfRepositoryDirectories.mountedUnder` puts the unit's folder in front of each locator, as it did with
  the mount root. Every node has the folder, so a UDF that reads a model can run on a GPU node.
- **`DatasetFileDocument`** (pytexera) opens a file of a version the plan names, from the unit's folder: attaching
  also leaves a link by name. Any other dataset is refused, with a message to add it as a parameter.
- **A unit holds no user token:** `USER_JWT_TOKEN` and `FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT` leave the
  pod (`ComputingUnitManagingResource`). Nothing else read them.
- **New end-to-end spec** `workflow/udf-folders.spec.ts`: a UDF lists and reads a model's and a dataset's files; on
  a unit of three nodes every worker reads them; a write into the folder fails; a user who cannot read the model
  cannot run it; after the model is unshared the folder is gone.
- **Also on single-node:** the same spec passes on Docker, where a unit could never mount.

## Stage 4: Many Machines

- **Two more profiles,** beside `local`: `juicefs` and `seaweedfs`, each added when it passes the check. Each is a
  template of its two volumes and its settings; neither adds Scala unless Stage 0 showed it needs `VolumePerUnit`.
- **A local cluster of several nodes** in `bin/texera-2-0/k8s/local`, with the default profile from Stage 0 and its
  driver. The conformance check runs in a pod on each node.
- **Network:** an outbound rule for unit pods that blocks the filesystem's own endpoints, and the filesystem's
  authentication on. Units had inbound rules only (`workflow-computing-units-network-policy.yaml`,
  `KubernetesClient.createNodePolicy`).
- **AWS** (`bin/texera-2-0/aws`): the file space in place of the LakeFS bucket (`cluster/storage.tf`, `deploy.sh`).
- **`compute/unit-nodes.spec.ts`** gains: workers on different machines read one attached folder and run one build.
- **CI:** the conformance spec runs on a local folder with the other specs.
- **`HANDOVER.md`:** the storage sections rewritten, and how to run the file space (wipe it with the database, back
  it up, grow it).

## Paths Of The Engine Branch This Changes

The handover asks to leave these alone while the engine branch has work in progress. This design cannot. Stages 0
and 1 mostly add; Stage 2 is the large one and mostly deletes.

- `common/config`: new `file-space.conf`; `storage.conf` loses `lakefs` and `input-links`; `environments.conf` says
  builds are mounted, not fetched; `kubernetes.conf` loses the mounter and the cache size.
- The storage code of `common/workflow-core`: the LakeFS classes, `InputLink.scala`, `LinkDocument`,
  `RepositoryMountManager` deleted; `DocumentFactory`, `FileResolver`, `RepositoryKind`, `RepositoryMounts` changed.
- `access-control-service`: the mount route and its two helpers deleted.
- `bin/single-node`, `bin/k8s`, `bin/local-dev`: the file space added; LakeFS and the mounter removed.
- Also `bin/mounter` and the file service's S3 proxy: deleted.
- Not touched: `common/auth`. In `result-service`, one comment that names LakeFS.

## What The Documentation Check Found

The products' documentation, source and issue lists were read on December 14, 2026. Nothing was run.

- **JuiceFS fits.** Its hard links are transactional, up to 2^31 to a file. Another machine sees a new entry within
  about a second by default. Since its driver 0.25, running pods wait through a restart of the mount instead of
  breaking. A link costs 1.4 ms on PostgreSQL by its own benchmark. Its driver mounts a sub-folder either by its
  `subdir` option or by a sub-folder of a shared volume, and recommends the second when many pods share a machine.
- **SeaweedFS is not ready for this.** Six fixes to its hard links were merged between September and December 2026,
  one of them after its latest release (4.57). A link also changes the file's time, and no bound is documented on
  when another machine sees a new entry. Its driver mounts a folder by a `path` attribute, with `readOnly`. Stage 0
  still tries it.
- **Amazon EFS does not fit:** 177 links to a file.
- **NFS can lag:** with default options another machine may see a new entry 30 to 60 s late.
- **A read-only flag on a container's mount is not a read-only filesystem,** and a driver that remounts can drop it.
  So the units' volume is mounted read-only by the driver itself.
- **Units had no outbound network rule** (the chart, and `KubernetesClient.createNodePolicy`), so storage that
  answers without a credential would be open to them.
- **Not found:** any published measure of Python imports from JuiceFS or SeaweedFS.

## Not Verified Yet

Stage 0 settles these before any service changes:

- Everything above, live: none of it was run.
- Python import time from a network mount.
- A unit's read-only sub-folder across a restart of the filesystem's driver.

## Verification

- **Each stage:** specs first, then the code, then both stacks rebuilt fresh (database and file space wiped
  together).
- **Images:** `bin/texera-2-0/build-images.sh <registry>/<tag>`.
- **Docker:** `corepack yarn stack:up`, then `corepack yarn playwright test`, in `frontend-react/`.
- **kind:** `bin/texera-2-0/k8s/local/up.sh <registry>/<tag>`, then
  `E2E_GATEWAY=http://127.0.0.1:18280 E2E_UNIT=kubernetes corepack yarn playwright test`.
- **Specs:** `sbt "FileSpace/test"`, then the suites of each module a stage touches, with CI's environment (the
  handover has it).
- **In a unit's pod, by hand:** the mounts are read-only; a write fails; another unit's folder is not there; no user
  token and no LakeFS or mounter variable in its environment. From Stage 4: the storage behind the space does not
  answer from there.
- **The agent's demos:** its unit specs cover the change to how it reads a file. One run of a demo after Stage 2
  checks it end to end; that spends credits.
- **Timing, recorded in `HANDOVER.md`:** a new unit's first run and second run, against the 1.3 to 1.9 s fetch of
  Default before this design.

## Later

- Narrowing `environments/` to the builds a unit runs.
- The builder reading its bases from the space, not downloading them.
- Deleting builds and archives nothing uses.
- A unit's page that lists what is attached to it, and lets its owner attach or detach by hand.
- Recording, per execution, the dataset and model versions it read.
- Moving the creation of versions from the file service into the catalog.
- `Clone`, an instant `Attacher` on a storage's own copy of a folder (JuiceFS `clone`), if link counts hurt.
- A `MountProvider` that runs a storage's client on machines outside Kubernetes.
- One product for objects, tables and folders as a deployment profile: SeaweedFS documents all three, once its hard
  links have settled.

## Questions The Discussion Settled

The design came out of a discussion. These are its questions, in the order they came up, each with the answer the
design holds.

1. **What is the abstraction for the disk of a computing unit?** A unit has no storage of its own to manage. What it
   reads is folders of one shared file space; what it produces goes to the tables and the object store.
2. **What if the nodes of one unit are on different machines?** The file space is a shared filesystem, so every node
   mounts the same folder and sees the same files.
3. **Should a unit write to its folders?** No. They are read-only. A unit runs users' and packages' code, so it is
   never trusted with a version or a build.
4. **Do UDFs need real files?** Yes. Some libraries only take a path, so datasets and models reach a unit as
   folders, not only as streams.
5. **At which level is mounting?** The unit, on all its nodes. Never an operator.
6. **Why not GeeseFS?** A trial on December 13, 2026 showed it is an object-store mount and not a filesystem:
   permission changes are ignored, symbolic links are lost, hard links fail, and locks stop at the machine.
7. **Are environments versioned files too?** Yes: managed, versioned folders that units mount, like datasets and
   models.
8. **Should one product hold everything?** The code speaks five interfaces: a database, an Iceberg catalog, S3,
   POSIX paths, and mounting. One product may serve several of them. JuiceFS is a filesystem on top of an S3 store
   and a metadata database; SeaweedFS is its own storage with a filesystem, an S3 API and an Iceberg catalog.
9. **Do versions need copy-on-write?** No. A version is a plain folder with its number in the path. Storing an
   unchanged file once is a saving, not part of the model.
10. **Who decides access?** The catalog. Storage only enforces it, by what is mounted.
11. **What is `mounts/<unit>/`?** The unit's mount point: the one folder its nodes mount, holding links to what was
    attached to it. See [What `mounts/<unit>/` Is](#what-mountsunit-is).
12. **Why did environments have no version in their path?** Their folder was named by the build's key. Now the path
    is `environments/<id>/<version>/<build>/`. See [Environments](#environments).
13. **How is mounting done, and can a storage be plugged in?** The storage's own volume driver mounts. The code has
    two interfaces, `MountProvider` and `Attacher`, and a storage plugs in as a profile of settings. See
    [Mounting Is One Operation, And A Storage Plugs Into It](#mounting-is-one-operation-and-a-storage-plugs-into-it).

## Sources

- JuiceFS (`juicedata/juicefs`, `docs/en`): `reference/posix_compatibility.md`, `reference/spec-limits.md`,
  `guide/cache.md`, `security/trash.md`, `benchmark/metadata_engines_benchmark.md`. Its driver
  (`juicedata/juicefs-csi-driver`, `docs/en`): `guide/pv.md`, `guide/configurations.md`.
- SeaweedFS: wiki pages `FUSE-Mount` and `Filer-Stores`; its driver's README (`seaweedfs/seaweedfs-csi-driver`);
  https://github.com/seaweedfs/seaweedfs/pull/11118, https://github.com/seaweedfs/seaweedfs/issues/12732,
  https://github.com/seaweedfs/seaweedfs/pull/12853, https://github.com/seaweedfs/seaweedfs/pull/13001,
  https://github.com/seaweedfs/seaweedfs/pull/13006, https://github.com/seaweedfs/seaweedfs/pull/13751
- Amazon EFS quotas: https://docs.aws.amazon.com/efs/latest/ug/limits.html
- Kubernetes: https://kubernetes.io/docs/concepts/storage/volumes/ and
  https://kubernetes.io/docs/concepts/storage/persistent-volumes/
- Docker: https://docs.docker.com/engine/release-notes/26.0/ and https://docs.docker.com/engine/storage/volumes/
- Linux: https://man7.org/linux/man-pages/man2/link.2.html and https://man7.org/linux/man-pages/man5/nfs.5.html
