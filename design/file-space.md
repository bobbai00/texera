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

Two notes sit beside it: [`file-and-directory-management.md`](file-and-directory-management.md) makes the case for
it, from use cases to evaluation, and [`file-space-questions.md`](file-space-questions.md) holds the questions asked
after Stage 3, with their answers.

## Status

| Stage | What | Status |
|---|---|---|
| 0 | Prove it: the conformance check, and a trial of the candidate filesystems | done on December 14, 2026: [What Stage 0 Found](#what-stage-0-found) |
| 1 | The file space, and environments mounted from it | done on December 14, 2026: [What Stage 1 Built](#what-stage-1-built) |
| 2 | Datasets and models are folders; LakeFS and the mounter leave | done on December 15, 2026: [What Stage 2 Built](#what-stage-2-built) |
| 3 | Folders for UDFs, on every node | done on December 15, 2026: [What Stage 3 Built](#what-stage-3-built) |
| 4 | Many machines | in progress since December 15, 2026: the import with several writers is committed |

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
- **Many machines:** a shared filesystem that has a Kubernetes volume driver. **JuiceFS is the default:** in Stage 0
  it passed the check on a host and through its driver. SeaweedFS 4.57 fails one required check, so it is not
  supported yet. By their documentation NFS and CephFS can fit, and Amazon EFS does not (see
  [What Stage 0 Found](#what-stage-0-found) and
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
| | `VolumePerUnit`: a volume for each unit, so the driver itself mounts only that unit's folder (JuiceFS `subdir`, SeaweedFS `path`) | a storage where a sub-folder of a shared volume proves unsafe | not built: Stage 0 found the sub-folder safe on both products, and this way adds a client of the storage for each unit on each machine |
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

The plan ships `local` (Stage 1), then `juicefs` (Stage 4), which passed the check in Stage 0. `seaweedfs` is added
when a release of it passes. Another storage is another profile. Code is added only for a new way to mount or to
attach.

**One example, JuiceFS on a cluster:**

1. The cluster has the JuiceFS driver. The `juicefs` profile declares the two volumes.
2. A unit is created. The manager makes `mounts/42/` and asks the `MountProvider`, which answers: the read-only
   volume, with `environments` and `mounts/42` as sub-folders.
3. Kubernetes places the unit's pods on any machines. On each, the JuiceFS driver mounts the filesystem read-only,
   and the pod sees `/var/lib/texera/environments` and `/var/lib/texera/mounts/42`.
4. A run reads dataset 7, version 3. The file service checks access and the `Attacher` links its files into
   `mounts/42/datasets/7/3/`. Every node of the unit sees them: within 10 ms in Stage 0's trial.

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
   No folder is renamed into place, so nothing leans on a filesystem renaming a folder atomically. Nor is a file
   renamed over a name a reader may open: in Stage 0 both products showed a reader a missing or broken file during
   such a rename.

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
| What makes a version or a build exist | its row in the catalog; for a unit, a build's manifest, written last | Renaming the folder into place: SeaweedFS renames a folder file by file, and not every filesystem does it atomically. Stage 0 added that neither product renames a file over another without a reader noticing. |
| Who writes | two trusted services | Units or the builder writing: they run users' and packages' code. |
| The product | none in the code; a default per deployment, picked by Stage 0: a local folder on one machine, JuiceFS on many | Choosing JuiceFS or SeaweedFS from their documentation alone. |
| `DatasetFileDocument` in a UDF | opens files of the versions the plan names, from the unit's folder | Asking the file service with the owner's token: one of the two reasons a unit held that token (the mounter was the other). |

## What It Costs

- **Publishing, attaching and detaching cost time per file, not per byte.** A version of 100,000 files is 100,000
  links when it is published, and again when a UDF attaches all of it to a unit. Stage 0 measured JuiceFS on
  PostgreSQL: 2.3 ms a link on one thread, and about 2,300 links a second on 16 threads when each works in a folder
  of its own (100,000 files in 100 folders: 44 s). Threads in one folder do not help there, so 100,000 files in one
  flat folder take about four minutes. Removing links costs the same. On local disk a link takes 6 µs. A scan
  attaches only the files it reads. Past about 100,000 files, attaching a whole version needs the instant kind (see
  [Later](#later)).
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
  EFS, does not fit (177 links to a file), so AWS would run JuiceFS over S3. On each machine the driver runs one
  client of the filesystem for each volume in use there: for JuiceFS a mount pod, which by its source asks for 1 CPU
  and 1 GiB unless told otherwise. One machine needs nothing.
- **Python imports read from the mount, and a network filesystem makes them slower.** On one machine that is local
  disk, at no cost. Through JuiceFS each file opened costs about 50 µs more, so a start of Default's Python took
  0.8 s where local disk took 0.5 s, and `torch` with `transformers` 2.4 s where it took 1.1 s. Eight workers that
  start at once share the machine's one client: 1.1 s against 0.7 s, and 4.3 s against 1.5 s. The first import on a
  machine, before the client holds the files, took up to 5.3 s for one worker and 9.4 s for eight. Stage 0 accepted
  this for many machines (see [Imports](#imports)); if it proves too slow, each machine keeps a copy of the builds
  on its own disk (see [Later](#later)).
- **A build is imported once, and onto a network filesystem that takes minutes.** Unpacking onto JuiceFS took 1 to
  3.5 minutes a build with 16 writers, and six minutes for Default with one. On local disk `tar` takes 0.4 to 7 s.
  A build takes minutes to make already, and no pod downloads or unpacks one again.
- **It changes paths the engine branch owns** (listed below), mostly by deleting LakeFS and mounter code.
- **It moves this branch further from upstream.** In the 90 days before December 14, 2026, apache main changed the
  file service 21 times and the storage code of `workflow-core` 20 times. After Stage 2, each merge of apache main
  conflicts there, and taking this upstream means proposing there that LakeFS goes.

## Stage 0: Prove It (No Service Changes)

**Done on December 14, 2026.** These are the steps it followed. What it ran and what it decided are in
[What Stage 0 Found](#what-stage-0-found).

1. **Write the conformance check first**, in a new module `common/file-space` (sbt project `FileSpace`; it touches
   files, never the database): a spec, and a `main` that takes a folder. It checks hard links (between folders; same
   bytes; they outlive the original; a link leaves the file's time alone; how many one file may have), symbolic
   links, the executable bit and running a program from the folder, atomic rename of a file, writes at an offset,
   `fsync`, long and Unicode names, a read-only mount refusing writes, and how long a second mount takes to see a
   new entry.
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
links, or builds unpacked on each machine. Neither did: JuiceFS passed both.

## What Stage 0 Found

Stage 0 ran on December 14, 2026, on one host (32 cores, an NVMe disk, Docker Engine 29.1) and on a kind cluster of
three nodes (Kubernetes 1.37). It tried three providers:

- **Local disk:** a Docker volume, and a folder of a kind node.
- **JuiceFS 1.4.2**, its metadata in PostgreSQL 15 and its data in RustFS 1.0.0; on the cluster through its driver
  0.34.0.
- **SeaweedFS 4.57**, one server with its default metadata store; on the cluster through its driver 1.4.42.

Every store ran on the host that held the mounts. A real network adds its round trips to each number below.

### What It Decided

| Question | Decision | Why |
|---|---|---|
| The default on one machine | `local`: a Docker volume, or a folder of the node | It passes every check and is as fast as the disk. |
| The default on many machines | JuiceFS, with its metadata in the deployment's PostgreSQL | It passes every required check, on a host and through its driver, and a restart of its mount loses nothing a unit has open. |
| SeaweedFS | not supported yet (4.57) | A hard link moves the file's time, which a required check refuses, and a restart of its mount breaks every file a unit has open. Where it works it is faster than JuiceFS. |
| How a unit mounts its folders | `ClaimSubPath`; `VolumePerUnit` is not built | A sub-folder of one shared read-only volume is safe on both products. A volume for each unit works, but adds a client of the storage for each unit on each machine. |
| JuiceFS settings | trash off; its default cache times (1 s); its own cache of data on the machine's disk; the units' volume `ReadOnlyMany` | Cache times of two hours made imports no faster, and would keep a removed link readable for as long. |
| Whether a run warms a build first | no | It would save seconds, once on each machine: a first import took 1.3 to 5.3 s, against 0.8 to 2.5 s after it. To look at again on a real network. |
| Imports from the mount | accepted for many machines | A start of Python costs about 0.3 s more for Default and 1.3 s more for `torch` with `transformers` (see [Imports](#imports)). One machine pays nothing. |

### The Conformance Check

`file-space <folder> --read-only <mount>` runs 24 checks. Twenty are required. Four are reported only: `fsync` of a
folder, names with a tab or a new line, an open file that stays readable after its last name is removed, and a file
renamed over another.

| Provider | Required checks | 1,000 links to one file |
|---|---|---|
| A Docker volume, with a read-only mount of it | all pass | 7 ms |
| A Docker volume's sub-folder, read-only; a folder of a kind node through two volumes | all pass (the check's first form, 23 checks) | |
| JuiceFS, mounted on the host | all pass | 2.2 s |
| JuiceFS, in a pod through its driver | all pass | 2.5 s |
| SeaweedFS, mounted on the host | **one fails** | 32 s |
| SeaweedFS, in a pod through its driver | **the same one fails** | 34 s |

- **The check SeaweedFS fails:** "a hard link leaves the file's time alone". The file's time moved to the time of
  the link. A published file must not change, and a link is how it enters a later version and a unit's folder.
- **Reported, and failed by both products:** "a file renamed over another is found whole, old or new". On JuiceFS a
  reader found no file for a moment (417 of 179,276 reads during 500 renames; cache times of zero did not change
  it). On SeaweedFS a reader found a file of the old length with other bytes. On local disk no read failed.
- **Links to one file:** the check asks for 1,000. ext4 took exactly 65,000. On SeaweedFS 1,000 links to one file
  took 32 s, where 1,000 links to 1,000 files took 0.4 s.
- **Read-only:** both drivers mount the units' volume read-only in the kernel. A client started by hand with its own
  read-only option refuses writes too, but the kernel still lists the mount as writable. JuiceFS's driver also
  passes `-o ro`, which sets the kernel's flag.

### Mounting, On Three Nodes

Each driver mounted two volumes over the one filesystem: one `ReadWriteMany` for the services, one `ReadOnlyMany`
for units. A unit's pod ran on each node as user 1001, with every capability dropped.

| Tried | JuiceFS | SeaweedFS |
|---|---|---|
| The units' volume, read-only by the driver | read-only in the kernel; a write answers "Read-only file system" | the same |
| A unit's two sub-folders of that volume (`environments`, `mounts/42`) | both read-only; another unit's folder cannot be reached | the same |
| Clients of the storage on a machine | one mount pod for each volume, shared by every unit there | one `weed mount` for each volume |
| A sub-folder that was not made first | the pod does not start: "failed to create subPath directory" | the same |
| A volume of the unit's own | works (`subdir`), with one more mount pod for each unit on each machine | works (`path`), with one more `weed mount` |
| A new link, on the other machines | seen within 10 ms | seen within 10 ms |
| A removed link, on the other machines | gone within 1 s | gone within 1 s |
| The driver's own pod on the machine restarted | nothing noticed | nothing noticed |
| The mount restarted under a running unit | no read failed; reads waited 8.4 s and went on, an open file included | opens failed for 31 s; **a file open from before never read again** |
| The mount's processes killed | no read failed; reads waited 0.5 s | not tried |

- **On a node's folder** the kubelet makes a missing sub-folder itself, owned by root. The services, as user 1001,
  could then not link into it.
- **With a volume of its own** a unit also sees JuiceFS's own files at the volume's root, and can read one of them
  (`.stats`). A sub-folder mount shows none.
- **On the machine,** the command line of JuiceFS's mount holds the address of its metadata store, password
  included when the password is part of the address. A unit's pod cannot see it; whoever lists the machine's
  processes can.

### Links

Links a second, by a script that makes the files and then links each into another folder:

| Files | Threads | Local disk | JuiceFS | SeaweedFS |
|---|---|---|---|---|
| 1,000 in one folder | 1 | 176,000 | 438 | 2,914 |
| 1,000 in one folder | 16 | 152,000 | 100 | 2,780 |
| 10,000 in 10 folders | 1 | 174,000 | 409 | 2,695 |
| 10,000 in 10 folders | 16, a folder each | 277,000 | 1,665 | 7,975 |
| 100,000 in 100 folders | 16, a folder each | 305,000 (0.3 s) | 2,287 (44 s) | 6,302 (16 s) |

On JuiceFS, threads that work in one folder are slower than one thread. The cause was not found. Removing the links
took what making them did.

### Unpacking A Build

| Build | Packed, unpacked, files | Local disk, `tar` | JuiceFS, `tar` | JuiceFS, 16 writers | SeaweedFS, `tar` | SeaweedFS, 16 writers |
|---|---|---|---|---|---|---|
| Default | 148 MB, 538 MB, 17,002 | 0.4 s | 377 s | 67 s | 18 s | 7 s |
| Plotting | 89 MB, 413 MB, 37,147 | 0.4 s | | 120 s | | 14 s |
| Hugging Face | 235 MB, 1,132 MB, 28,147 | 0.7 s | | 205 s | | 18 s |
| Hugging Face with CUDA | 3,160 MB, 7,560 MB, 29,137 | 7.1 s | | 215 s | | 32 s |

- **`tar` writes one file at a time,** and on JuiceFS a small file costs about 21 ms: it is created, uploaded,
  recorded, and given its time.
- **The 16 writers were a script:** one thread makes every folder, the files of a folder go to one writer, and hard
  links come last.
- **The module's own unpacker** (`Archives.unpack`) took 0.9 s for Default on local disk and made the tree `tar`
  makes: no entry differs in name, kind, bytes, time or link. It writes one file at a time, so JuiceFS needs a
  form of it with several writers (Stage 4).

### Imports

A new Python each time, importing what the build is for: Default `pandas`, `pyarrow`, `numpy`, `pyiceberg` and five
more (1,112 modules); Plotting `plotly`, `matplotlib`, `skimage` and three more (1,172); Hugging Face `torch` and
`transformers` (1,699, and 1,756 with CUDA).

| Build | Local disk | JuiceFS, first on the machine | JuiceFS, after | SeaweedFS, first on the machine | SeaweedFS, after |
|---|---|---|---|---|---|
| Default | 0.5 s | 1.7 s | 0.8 s | 3.0 s | 0.8 s |
| Plotting | 0.6 s | 1.3 s | 0.9 s | 1.7 s | 0.9 s |
| Hugging Face | 1.1 s | 4.0 s | 2.5 s | 3.9 s | 1.9 s |
| Hugging Face with CUDA | 1.3 s | 5.3 s | 2.4 to 3.0 s | 8.1 s | 2.0 s |

The workers of a run start together and share the machine's one client. The time until all had imported:

| Build | Workers at once | Local disk | JuiceFS | SeaweedFS |
|---|---|---|---|---|
| Default | 8 | 0.7 s | 1.1 s | 1.0 s |
| Default | 16 | 0.9 s | 1.7 s | 1.5 s |
| Hugging Face | 8 | 1.5 s | 4.3 s | 3.1 s |
| Hugging Face | 16 | 1.9 s | 5.5 s | 4.3 s |
| Hugging Face, first on the machine | 8 | | 9.4 s | 5.0 s |

- **Where the time goes:** each file opened. To open and close a file took 2 to 3 µs on local disk, about 50 µs
  through JuiceFS and about 20 µs through SeaweedFS. A large library costs the same everywhere: the module that
  loads the 414 MB `libtorch_cpu.so` took 89 ms through JuiceFS and 102 ms on local disk. `transformers` reads
  thousands of its own files when it is imported: 0.74 s through JuiceFS, 0.12 s on local disk.
- **Cache times of two hours** (attributes, entries, open files) made nothing faster once the first import was
  done.
- **No bytecode was stale** after unpacking: Python compiled no module again, on any of the three.

### Rules The Trial Added

1. **Nothing is renamed over a name a reader may open.** A file gets a new name. What makes it count is a row, or a
   manifest written last.
2. **A unit's folder is made before its pods, by the unit manager, which refuses a folder it does not own.** A
   missing sub-folder stops the pod on a driver's volume, and on a node's folder the kubelet makes it as root.
3. **One thread to a folder.** Links and files are written by one thread in each folder, and by several threads
   across folders.
4. **A service that writes runs with a UTF-8 locale.** Under another, its JVM cannot write a name that is not ASCII.
   The check says so and refuses the space.

## Stage 1: The File Space, And Environments Mounted From It

- **Module `common/file-space`:** `FileSpace` (the layout, and a marker that ties a space to its database, so a
  wiped database never meets old folders), the short check a service runs when it starts, read-only marking, walks
  that follow no links. Written already: `Archives.unpack`, which unpacks a build's archive and refuses whatever
  would land outside the build's folder.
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
  - Three rules: a service mounts the whole space as one mount (a link cannot cross two mounts, even of one
    filesystem); no pod that mounts it sets `fsGroup` (the kubelet would re-own every file); and the layout is made
    before any unit starts (Stage 0: a missing sub-folder stops the unit on a Docker or a driver's volume, and on a
    node's folder the kubelet makes it as root, where the services cannot write).
- **Import** (`computing-unit-managing-service/.../environment/`): `EnvironmentBuilds.watch()` imports a build its
  builder finished, off the loop's thread, before `recordReady`. The unpacking moves from `EnvironmentCache.unpack`
  (amber, a `tar` process) into the new module (`Archives.unpack`, on the two libraries the engine already takes).
  What came of a build (`EnvironmentBuildManifest`) is written into the space in place of the bucket.
- **A build's place:** `Environments` (`common/resource`) gives each build its place,
  `<id>/<version>/<hardware>-<arch>-<start of key>`. The key stays what names its archive and its row. Three things
  learn the place where they used the key:
  - the builder (`BuildTask`, `environment-builder/build.py`), for the build and for each build under it;
  - the plan (`StoredEnvironmentBuild` in `storedplan.proto`);
  - the unit, which runs `<root>/<place>/venv/bin/python`.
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

## What Stage 1 Built

Stage 1 was built on December 14, 2026. It follows the stage above, and decided what that left open.

### The Build, The Import And The Unit

- **A build's place** is `<environment id>/<version number>/<hardware>-<arch>-<the first 12 of its key>`: Default's
  CPU build of version 1 is `environments/1/1/cpu-x86_64-0d5296eb4f9a`. `Environments.placeOf` (`common/resource`)
  gives it. The plan carries it beside the key (`EnvironmentBuild(key, place)`), so a stored plan's format went
  to 5. A unit runs `<place>/venv/bin/python`. The archive is still `builds/<key>.tar.zst` in the bucket.
- **A build's manifest is beside its folder,** at `environments/<place>.json` (`EnvironmentBuildManifest.fileOf`).
  It is written once, through `FileSpace.publish`: under a new name, never over one. A unit runs a build once the
  file is there, and reads from it why a build failed. The manager's rounds record what the file says: the file
  comes first, and the row follows.
- **Importing** (`BuildImporter`, in the unit manager): the archive is read once from the bucket, its digest and
  size are checked as it is unpacked, and one sync of the filesystem comes before the manifest (`Folders.settle`:
  0.15 s for Default's 16,000 files, where an `fsync` of each took 34 s). It runs off the round's thread, under a
  PostgreSQL advisory lock of that build, so two managers never unpack one build. A folder with no manifest is
  what an import that was cut short left, and is removed before the next.
- **What fails a build, and what does not:** a build that failed is not made again. So only what is wrong with
  the archive itself fails it: its digest or size is not what was built, or an entry would land outside its
  folder. When the bucket or the file space does not answer, the build stays as it is and is tried again a minute
  later, without limit. An import has no time limit either.
- **A deployment with no file space** (`file-space.provider = none`, the default) makes no build, and a unit there
  is given no folder. A run of a Python operator fails at once, and says that its unit has no folder of
  environments. The setting is read once, when a service starts, and an unknown name stops the service.
- **The manager opens the file space when it starts** (`ServiceFileSpace`): the short check, the layout, and the
  tie to its database. On a space that fails the check, or that belongs to another database, it does not start,
  and says why.
- **The unit** (`MountedEnvironments`) fetches nothing and writes nothing. The console of a run says "Waiting for
  nlp, version 2 to be built" and, only when it said that, "nlp, version 2 is ready (41.5 s)".
- **Mounting** (`MountProvider.scala`, in the unit manager): `mount(unit, mounts)` answers a `UnitStorage`, the
  volumes and the mounts each pod of the unit needs, and `unmount(unit)` lets go of them. `ClaimSubPath` answers
  one volume over the units' claim, read-only at the volume, and a sub-folder of it for each mount. It makes
  nothing for a unit, so its `unmount` does nothing.

### Providing It

- **Docker:** the volume `file_space`. `file-space-init` makes the five folders and gives them to the account the
  services run as (1001). The manager mounts the volume whole. The unit mounts its `environments` sub-folder,
  read-only.
- **Kubernetes:** `fileSpace` in the chart's values, off by default, names the profile and the two claims. In the
  manager's deployment it adds an init container (the manager's image, as root) that makes the five folders before
  the manager starts, and so before any unit; the mount of the services' claim; and the two settings.
- **The `local` profile** (`bin/texera-2-0/k8s/templates/file-space/local.yaml`) is two volumes over one folder of
  the node, each bound to its claim by name: the services' in the release's namespace, and the units'
  (`ReadOnlyMany`) in the units' namespace.
- **Only the local cluster turns it on** (`bin/texera-2-0/k8s/local/values.yaml`). A folder of a node is wrong on
  several nodes, so the layer's own values leave it off.
- **A deployment on AWS has no file space until Stage 4.** Made from this checkout before then, it builds nothing
  and runs no Python operator. `aws/cluster/storage.tf` no longer lets units read the bucket of builds; that
  change was applied nowhere.
- **Uninstalling a release** removes the database's volume and leaves the node's folder. The folder must be
  emptied before the next install: the manager refuses the folder of another database.
- **The unit's image no longer makes `/var/lib/texera/environments`.** A unit that is given no folder says so; with
  the folder in its image it would wait for builds that never come.

### What Went

`EnvironmentCache`, `S3BuildStore` and `BuildStore`; the manifest in the bucket (`EnvironmentsConfig.manifestKey`);
the pod's `emptyDir` and `kubernetes.computing-unit-environment-cache-size`; the volume `environment_builds`; the
units' read access to the bucket of builds, and the bucket's name among what a unit is told.

### Checked

On December 14, 2026, on one host, with the images of the stage's tree (`bin/texera-2-0/build-images.sh t20/s1`,
17 images) and both stacks made again from nothing.

- **Specs** (`sbt "<project>/test"`): `FileSpace` 138 passed; `Config` 123; `Resource` 70; `WorkflowCore` 1,317;
  `WorkflowCompiler` 269; `ComputingUnitManagingService` 433, and 2 canceled; `WorkflowExecutionService` 3,370, and
  17 canceled. `WorkflowCompilingService`: 346, and the 7 of `WorkflowCompilingServiceRunSpec` that failed there
  passed once given the build database's address, which they need. `WorkflowOperator`: 3,080, and 2 failed, both
  of `OPVersionSpec`, which fails on this host alone (JGit does not read its `gpg.format=ssh`). The builder's own
  tests (`python3 -m unittest test_build`, in `environment-builder/`): 28. `PythonEnvironmentIntegrationSpec`,
  which starts Python workers and is CI's `amber-integration` job's: 2 of 2, on this host's Python 3.12
  (`UDF_PYTHON_PATH`). `sbt scalafmtCheckAll "scalafixAll --check"` found nothing.
- **Docker** (Engine 29.1.3, Compose 2.40.3; `corepack yarn stack:up`): `file-space-init` made the five folders.
  The manager unpacked the seven builds of the five built-in environments, each with its manifest beside it. In
  the unit, `/var/lib/texera/environments` is a read-only mount, a write there is refused, and the bucket's name is
  not among what it is told.
- **kind** (Kubernetes 1.37.0, one node; `bin/texera-2-0/k8s/local/up.sh t20/s1`): both claims bound, the init
  container made the folders, and the manager unpacked the same seven builds. A unit's pod has two volumes, the
  units' claim (read-only) and `/dev/shm`; `/var/lib/texera/environments` is the claim's `environments` sub-folder,
  `ro` in `/proc/mounts`; a write is refused at its root and inside a version's folder ("Read-only file system");
  it asks for no ephemeral storage and is not told the bucket's name.
- **The first install on the new kind node failed, and not on the file space.** The node pulls one image at a
  time, Postgres's waited 6 minutes 25 seconds for its turn, and Helm gives a job it runs after an install five
  minutes. `up.sh` now gives Helm twenty (`e7ecc5690`); the same install, run again, completed.
- **End to end** (`corepack yarn playwright test`, without the model's key): 41 passed and 11 skipped on Docker;
  42 passed and 10 skipped on kind (`E2E_GATEWAY=http://127.0.0.1:18280 E2E_UNIT=kubernetes`). None failed.
  Skipped: the eight tests that ask the model, each app's copy of the other's environments scenario, and on Docker
  the unit of several nodes. Among those that passed are the four the stage names (`environment/environments`,
  `workflow/python-environments`, `compute/unit-nodes` on kind, `workflow/demo-workflows`) and the new scenario: a
  UDF's write at the root of its unit's builds, and inside the build it runs in, fails with `EROFS` on both.
- **An import** took a second or less for six of the builds, and 6 s on Docker and 7 s on kind for Hugging Face's
  CUDA build (3.2 GB packed, 7.2 GB as a folder).
- **A new unit's first runs, on kind:** one Python UDF took 2.9 s, then 1.3 s and 1.2 s, from the hand-over of
  the plan to the execution's end by the unit's own log (the whole scenario in the browser: 5.8 s, 4.0 s and
  3.6 s; on Docker 5.9 s for the unit's first Python run and 3.5 s for its second). No run waited for a build.
  Before this stage a new unit's first execution also fetched Default's build, in 1.3 to 1.9 s. What the first
  run still costs over the second was not taken apart.
- **Not run:** a build of the unit's two dockerfiles, whose thin layer was built; `aws/cluster/storage.tf`,
  neither validated nor applied, as this host has no Terraform; an uninstall of the release on a cluster that is
  kept; a first install on a new node with the longer wait.

### Left Open

- **A deleted environment's builds stay** in the file space, and their archives in the bucket. Deleting what
  nothing uses is under [Later](#later).
- **A build that waits more than a day to be imported.** On Kubernetes a finished builder's Job is kept for 24
  hours. If the file space cannot be written for longer than that, the build counts as lost and is built again,
  which uses one of its attempts.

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
  parameter was refused when the workflow compiled.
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

## What Stage 2 Built

Stage 2 began on December 14, 2026, and was done on December 15.

### The Order It Follows

The stage above puts an interface between the file service and LakeFS first, and changes what is behind it later.
That step was dropped: the file service's routes and their specs are that interface already, and a second one
would have been written to be deleted. The stage goes in five steps, each with its modules' specs passing:

| Step | What | Status |
|---|---|---|
| 1 | The module: `VersionedFolders`, `Uploads`, `HardLinks` | done |
| 2 | The file service keeps datasets and models in the file space | done |
| 3 | Attaching, and every reader: the attach route and its sweep, the compile side, the Dashboard, the unit, the agent service, pytexera, both frontends | done |
| 4 | The columns LakeFS needed are dropped; LakeFS and the mounter are deleted from code, stacks and CI | done |
| 5 | Images, both stacks made again from nothing, the end-to-end runs | done |

**From step 3 on, a workflow reads a dataset or a model that was made through the file service,** on a stack
that gives the file space to the file service, the compiling service, the unit manager and the units.
`bin/single-node` and the chart do, and since step 4 `bin/local-dev` does. A commit between steps 2 and 3 is not
one to deploy: there the file service writes to the file space while the compile side and the unit still read
through LakeFS's names.

**Both test stacks run the images of Stage 2** (`t20/…:s2`), made again from nothing in step 5. What is below
was checked by the modules' own specs, and then on the stacks: [Checked](#checked-1) has each run.

### The Module

- **Layout** (`VersionedFolders`, one for datasets and one for models): a version is `<kind>/<id>/<version>/`, and
  its manifest is beside it at `<kind>/<id>/<version>.json`, written last: each file's path, size and SHA-256, and
  one digest of the list. Staged files are in `staging/<kind>/<id>/files/`, a removal is a mark in
  `staging/<kind>/<id>/removed/`, and an upload on its way is one file in `staging/<kind>/<id>/uploads/`.
- **Publishing** builds the folder under its own number: a hard link for each file of the version before that was
  neither removed nor staged again, and a hard link for each staged file. Each new file is read once, for its
  SHA-256. A folder under a number no row names is what a publish that was cut off left, and is cleared first.
  Staging is cleared (`settle`) once the row is written.
- **Uploads** (`Uploads`): parts are written at their offsets into one file, in any order.
- **Attaching** is `HardLinks`, the plan's `Links`, behind `Attacher`. `UnitFolders` makes and removes a unit's
  folder.
- **A file that has as many names as its filesystem allows is copied** (`FileSpace.link`), when publishing and
  when attaching. A file space must allow 1,000 names to a file (`Conformance.LinksNeeded`), or copies would be
  the rule.

### The File Service

- **It opens `file-space.root` when it starts, whatever `file-space.provider` says,** and does not start without
  it: the short check, the layout, and the tie to its database (`ServiceFileSpace`, now in `common/resource`). So
  a deployment needs a file space from this step on, where Stage 1 let one do without. On AWS, which has none
  until Stage 4, the file service does not start.
- **A version's row** says how many files and bytes it has, and the digest of its manifest: `file_count`,
  `size_bytes` and `digest`, the SHA-256 of the manifest's bytes. Making a version is one transaction: the next
  number (which holds the resource's row), the folder, then the row. The latest version is the one with the
  highest number.
- **Sizes come from rows.** A listed dataset or model is as large as its latest version, and one with no version
  is listed with size 0. Nothing asks storage.
- **Every change of staged files holds the resource's row** (`Versions.lock`): an upload that finishes, a removal,
  a reset, and the making of a version run one after the other for one resource. Reading what is staged holds
  nothing.
- **Uploads.** An upload's id is a UUID, and its file is `uploads/<id>`. A part goes to offset
  `(number - 1) × part size`, and its row keeps the part's SHA-256 (in `etag`, which held the object store's tag).
  The database still says which parts arrived. Finishing checks the file's size against its rows, then stages it.
- **A download link is a link to the file service:** `/api/<dataset|model>/download?token=…`. The token is signed
  with the services' secret for one file of one version, and works for 15 minutes (`DownloadTokens`). It names an
  audience, so it is not taken for a user's token, nor a user's for it. The route needs no login, because a
  browser follows a link without one. It streams the file and answers one range (206), or refuses a range the
  file has no byte of (416).
- **A file is now served from the app's own origin,** where a signed link to the object store was another origin.
  So every download is an attachment, with `X-Content-Type-Options: nosniff` and a `Content-Security-Policy` that
  sandboxes it. Only images, video and audio say what they are; everything else is `application/octet-stream`.
- **A file is not compressed on its way** (`FileService.FileRoutes`): the server would compress it for a client
  that accepts that, and then send neither the file's length nor ranges of the file's own bytes.
- **A cover** redirects to such a link, as a path. Jersey would put the service's own address in front of it,
  which is the wrong one behind a gateway, so the service turns that off.
- **The clean-up job** (`storage.cleanup.enabled`, off by default) now covers models as well. Each round removes:
  upload sessions older than the retention, with their files; staged files older than it that no upload in
  progress is writing; upload files that no session names; and the folders of datasets and models that have no
  row. With the job off, what a crash leaves behind stays.
- **Paths** are checked once (`ResourceNaming`): each name at most 255 bytes, the path at most 1,024, no empty
  name, no `.` or `..`, no NUL.
- **Deleting** a dataset or a model removes its rows in the transaction and its folders after it.
- **Went:** `LakeFSExceptionHandler` and `S3ProxyServlet`. `LakeFSFileNode` became `FileNode`.

### Attaching

- **The route** is `POST /api/attachment/{unit}` in the file service. Its body names files by their place in the
  space: `{"files": ["datasets/7/3/raw/visits.csv"]}`. It answers 204 once the unit has them. Whoever starts a run
  calls it with the token of the run's user, before the unit is handed the plan. The gateway does not route it.
- **Its checks** are the mount authority's. The user may run on the unit (`ComputingUnits.levelOf`, at least Write,
  by the deployment's rule for sharing units). The user may read each version (at least Read), and each version
  has a row. A version that is not there and one the user may not read are answered alike, with 403. A unit that
  has ended, or has no folder, is a 409. A file its version does not have is a 404.
- **A row says who asked** (`computing_unit_attachment`: unit, resource, version, user). The row is written first
  and the links are made after it. An attach that is asked again leaves what the unit has and adds what it lacks.
- **The sweep** runs each minute in the file service (`AttachmentSweepJob`). No setting turns it off: it is what
  takes back access. For each unit that has a folder it reads the unit's rows. A row counts while its version is
  there, its user may still read the version, and its user may still run on the unit. Rows that do not count are
  deleted, and every version that no counting row names is detached: what was unshared, what was deleted, and what
  an attach that was cut off left.
- **An attach and a sweep of one unit are kept apart by a lock in the database,** taken for the unit. Attaches
  share it while they write their rows. A sweep holds it alone, from before it reads the rows until it has
  detached. So a sweep never takes what is being linked: the attach wrote its row before the sweep read, or writes
  it after the sweep is done.
- **An attach holds no database connection while it waits or links.** It asks for the lock without waiting, and
  asks again every 100 ms for up to 30 s, then answers 503. So a sweep that has 100,000 links to remove from one
  unit keeps that unit's attaches waiting, and nothing else of the service.
- **The file service removes a unit's folder, not the unit manager.** The stage above has the manager remove it
  after the pods. But the file service writes into the folder, and a folder is not removed while something writes
  into it. So the manager makes the folder, with the unit and before its pods, and the sweep removes it once the
  unit's row says it has ended: within a minute. A folder that no unit's row names is removed once it is an hour
  old, because a unit that is being made has its folder before its row can be read.
- **A unit is given one version while another is taken from it.** Detaching removes the folders it leaves empty,
  and an attach may be making its version's folder under one of them at that moment: it makes it again
  (`HardLinks`).
- **Every pod of a unit mounts the unit's folder** read-only, through the `MountProvider`: `mounts/<unit>` of the
  space at `<file-space.units.mounts>/<unit>`, which is `/var/lib/texera/mounts/42` for unit 42.

### The Switch

- **A plan names a file by its place in the space.** A scan's file is a name and a place (`InputFile`): the name
  the workflow shows, and `datasets/7/3/raw/visits.csv`. A plan held a signed link for each file before. Now it
  holds no secret, and nothing in it runs out. A stored plan was format 6 with this stage
  (`PhysicalPlanCodec.FormatVersion`; Stage 3 made it 7), and a plan of another format is refused.
- **The compile side reads the space,** which the compiling service mounts read-only. A file's name resolves to
  `dataset:///7/3/raw/visits.csv` (`FileResolver`, `VersionedFile`). `FileSpaceInputFileLocator` says where the
  space keeps it, and `FileSpaceDatasetVersionLister` lists the files of a version, each with its place. Both
  are wired in `PlanToRun.bindingsFor`.
- **The Dashboard attaches before it hands a plan over** (`ExecutionCreator`). Once the plan is made, and before
  the unit is asked to run it, the Dashboard asks the file service to give the unit every file the plan reads
  (`PhysicalPlan.inputPlaces`), with the user's own token. A plan that reads no file asks nothing. Every file of
  the plan is attached, also the files of operators that a saved result lets the run skip.
- **It waits 45 seconds for the answer** (`AttachDeadline`). That is longer than the 30 seconds the file service
  waits for a busy unit, so that answer arrives. A refusal the user can act on is the create's own answer, with
  the file service's reason: 403 (a version they may no longer read), 404 (a file that is gone), 409 (a unit that
  has ended, or has no folder), 503 (a unit that stayed busy). No answer in time is a 504, a file service that
  cannot be reached a 503, and any other refusal a 500. Each closes the execution with its reason.
- **In the worst case a create outlasts its route.** Compiling may take 60 seconds, attaching 45, and handing the
  plan to the unit 30: 135 seconds, where a deployment's route gives a create 120. Left as it is: an attach of a
  scan's files takes milliseconds for each file.
- **A listed file's path is in a plan three times:** the path the lister lists, the name the scan knows the file
  by, and the file's place. Measured at 10,000 files with names of 46 characters: 209 bytes of plan for each file,
  a plan of 2 MiB, where a plan may be 16 MiB. So the limit on listed files (`constants.max-listed-files`, 10,000)
  keeps a plan under its own limit while paths are about 500 characters or shorter.
- **A change to a running operator attached nothing in this stage** (`OperatorUpdates`). An operator that takes a
  change while it runs reads no file and no listing (`UpdateToRun`). Stage 3 changed that, with the folders for
  UDFs: [Attaching Whole Versions](#attaching-whole-versions).
- **The unit reads its folder.** The coordinator tells each worker where the unit's folder is
  (`InitializeExecutorRequest.inputFolder`: `<file-space.units.mounts>/<unit>`), and a worker opens
  `<folder>/<place>` as an ordinary read-only file (`ExecutorInputs`). On a network filesystem a node may see a
  new link a moment late, so a worker waits for a file that is not there yet: 5 seconds, or what
  `file-space.units.wait-seconds` says.
- **The unit manager hands a unit both settings** when the deployment sets them
  (`TEXERA_FILE_SPACE_UNITS_MOUNTS`, `TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS`). A unit looks for its folder where
  the manager has its pods mount it, so a deployment that moves it moves it for both.
- **Went:** `LakeFSFileDocument`, `LakeFSInputLinker`, `LakeFSDatasetVersionLister`, `InputLinker`, `InputLink`,
  `LinkDocument`, and the `storage.input-links.*` settings.

### The Other Readers

- **The agent service** reads the start of a file as a browser would (`readFileStart`). It asks the file service
  for a link, through the gateway and with the user's token, and follows the link with a `Range`. An empty file
  has no first byte, so its range is answered with 416, which the agent service reads as an empty file. It no
  longer needs the file service's own address: `FILE_SERVICE_ENDPOINT` left its settings.
- **pytexera's `DatasetFileDocument`** followed a link that has no origin at the file service's endpoint, and
  still asked with the user's token. Stage 3 moved it to the unit's folder:
  [`DatasetFileDocument` Reads What The Plan Names](#datasetfiledocument-reads-what-the-plan-names).
- **Both frontends** follow such a link at the app's own origin, as they follow any path.
- **A file's path is encoded twice in the request for a link,** because the file service decodes it once more
  than a request's parameters are. The React app, pytexera and the agent service do so. The Angular app encodes
  it once, so there a file whose name has `+` or `%` cannot be downloaded. That is upstream's, and is not fixed
  here.

### The Dashboard's Sizes

- **The Dashboard's search and the hub read a size where the file service does:** the bytes of the latest
  version, and 0 with no version. The query that lists the datasets and models selects it
  (`Versions.latestSize`, `VersionedResourceTables.sizeColumn`).
- **Before, they asked LakeFS** for the size of each one, and left out what it could not size, with a flag in the
  answer (`hasMismatch`) and a warning in the Angular app. A dataset made through the file service has no LakeFS
  repository, so it would never have been listed. The flag, the warning and the tests' stand-in for LakeFS
  (`LakeFSRepositoryStub`) are gone.

### LakeFS And The Mounter Leave

Step 4 deletes, and decides a few things on its way.

- **Until Stage 3, a UDF parameter that named a dataset or a model was refused when a run was compiled.** The
  operator's error read: "A parameter of this operator's code names a dataset or a model. A computing unit is
  given no folder of a dataset or of a model, so the operator cannot run." A change to a running operator that
  named one was refused with the same words (400). With the mounter off, as it was on both stacks, such a plan had
  compiled and the unit refused it when it started. An operator that names none compiles as before.
- **The code that binds such a parameter stayed, behind one switch,** for Stage 3 to turn on with the unit's
  folder. `PlanToRun.repositoriesFor` gave every deployment no resolver, and `WorkflowCompiler.bindResources`
  refused without one. The binder, the plan's field (`RepositoryMounts`) and
  `UdfRepositoryDirectories.mountedUnder` were kept and tested with a resolver.
  [What Stage 3 Built](#what-stage-3-built) says what became of each.
- **Nothing on a unit mounts for an operator.** `RepositoryMountManager`, the region manager's mount step, the
  mounts of a changed operator and the pin to the unit's main node (`NodePlacement.preferenceOf`) are gone. An
  operator runs where its own location preference says.
- **The mount authority is gone from the access-control service** (`ComputingUnitMountResource`, `MounterClient`,
  `ComputingUnitNodeLocator`), with the Kubernetes client it bundled for one lookup, its service account and its
  token for the mounter. `bin/mounter`, its image, and the chart's DaemonSet, RBAC and values are deleted, and
  `kubernetes.conf` loses the mounter's two settings.
- **A unit's master is always told which unit it is** (`TEXERA_CU_ID`). It was told only with the mounter on. A
  master starts only what is asked of its own unit, so on Kubernetes a start that names another unit is now
  refused, as it was on a unit that knew its id.
- **The LakeFS client is gone:** `LakeFSStorageClient` and its specs, `MockLakeFS`, the `storage.lakefs.*`
  settings and `io.lakefs:sdk`. `Repositories.idsOf` went with the mount authority, its one caller.
- **The engine names the JAX-RS API it is written against** (`javax.ws.rs-api` 2.1.1 in `amber/build.sbt`). It
  had that version only because the LakeFS SDK brought it; Dropwizard's own is 2.0.1, which does not name the 429
  status one resource answers with. Each service's runtime classpath was exported with and without the SDK:
  nothing else changes version, and the SDK's own jars are all that leave.
- **The columns LakeFS needed are gone from the schema:** `repository_name` of a dataset and of a model, and an
  upload session's `physical_address`. A version's `version_hash` is `digest`. `RepositoryKind` and the entries
  the Dashboard lists lose `repositoryName`. The 24 hours an upload session lasts are named for that
  (`S3StorageClient.UPLOAD_SESSION_EXPIRATION_TIME_HRS`), where they were named for LakeFS's address of the
  upload.
- **The services' licence lists follow what each one bundles** (`LICENSE-binary`, `NOTICE-binary`). The SDK's
  jars leave five lists, and the jars the file-space module brought join four.
- **Every service that depends on `common/resource` bundles the file-space module's two libraries,** since
  `ServiceFileSpace` is there: commons-compress and zstd-jni, with what commons-compress brings, 8.9 MB a
  package. That is the access-control service, the config service, the notebook migration service and the
  catalog service too, which open no file space. Left as it is.

### Providing It To The Services

- **Docker** (`bin/single-node`): the file service mounts the `file_space` volume whole, and the compiling
  service mounts it read-only. Both start after `file-space-init`. The unit mounts the volume's `mounts`
  sub-folder read-only at `/var/lib/texera/mounts`, beside `environments`. The Dashboard is told where the file
  service is (`FILE_SERVICE_ENDPOINT`).
- **Kubernetes** (the chart, with `fileSpace.enabled`): the file service and the compiling service mount the
  services' claim, the compiling service read-only. The init container that makes the layout is one helper
  (`texera.fileSpace.layoutInitContainer`), run by the two services that write the space: the unit manager and
  the file service. The Dashboard is told where the file service is.
- **With `fileSpace.enabled: false`, the chart's default, the file service does not start.** It says that the
  file space's folder is not there. Until Stage 4 that is every deployment but the local kind cluster, AWS
  included.
- **No stack runs LakeFS.** The Docker stack has no `lakefs` service, and a new one's Postgres makes no database
  for it: `sql/texera_lakefs.sql` is deleted. The chart has no `lakefs` subchart, secret, setup job or database,
  and no service is handed a `STORAGE_LAKEFS_*` setting.
- **A Docker stack started before this stage still has LakeFS's container,** which the compose files no longer
  name. `corepack yarn stack:down` removes such containers too (`--remove-orphans`). The volume of builds that
  Stage 1 stopped using stays until it is removed by name: `docker volume rm texera-react_environment_builds`.
- **`bin/local-dev` gives the services a folder of the host:**
  `${XDG_DATA_HOME:-~/.local/share}/texera-local-dev/file-space`, or what `TEXERA_FILE_SPACE_ROOT` says, with the
  `local` provider and the units' folders under its `mounts`. The script makes the folder when it is about to
  start a service, and starts no LakeFS. Its tests ran on this host; the script itself did not.
- **The developers' compose file runs RustFS alone** (`file-service/src/main/resources/docker-compose.yml`, the
  run configuration `texera-object-store`), and the developers' guide says how to make the folder.
- **The local cluster publishes the gateway's port alone** (`bin/texera-2-0/k8s/local/up.sh`). The object
  store's port was published for browsers that followed signed links to it, and no browser reaches the object
  store any more. The chart's values still expose RustFS on a node port (31000), which nothing needs: left as
  it is.
- **CI makes a folder for the file service's boot test** (`build.yml`, the matrix's `file_space`). The
  workflows cannot run on this host, so that step is unproven until they run.
- **AWS still names LakeFS** (`bin/texera-2-0/aws`: its bucket, the values it passes, `STORAGE_LAKEFS_*` in
  `deploy.sh`). The chart ignores those values. Stage 4 gives that deployment the file space.

### What Answers Differently

- A dataset or a model has no `repositoryName` in any answer, and a version names its `digest` where it named
  `versionHash`.
- An upload over its limit is refused with 413 and keeps its session, so it can be aborted or restarted.
- A restart of an upload that fails leaves the upload it would have replaced whole.
- A part that goes on after the length it announced is a 400.
- A cover that names a file the version does not have is refused (400) when it is set.
- The name of a version is checked for its length before the check for "no changes".
- Creating an execution whose unit cannot be given its files is refused with the file service's reason (403,
  404, 409 or 503), or with 504 when the file service does not answer in 45 seconds.
- The Dashboard's search has no `hasMismatch` in its answer, and lists every dataset and model it finds.
- Until Stage 3, a run whose operator names a dataset or a model in a parameter of its code was refused when it
  compiled. Before, the unit refused it when it started.
- On Kubernetes, a unit's master refuses a start that names another unit.

### Checked

On December 14 and 15, 2026, on one host. Steps 1 to 4 by the modules' specs, step 5 on both stacks.

- `sbt "FileService/test"`: 619 passed, in 25 suites. The resource specs run on a temporary folder where they
  started a LakeFS container. `DatasetFileInputLinkSpec` still starts one, and goes with the linker in step 3.
- `FileServiceHttpSpec` serves the routes as the service does and calls them over HTTP: an upload in one request
  and in parts, a version, links, ranges, a cover. It found three things the other specs could not: a 416 that
  lost its `Content-Range` to the server's own error page, downloads compressed on their way, and the redirect's
  address.
- `sbt "FileSpace/test"`: 246 passed. `"Resource/test"`: 78. `"ComputingUnitManagingService/test"`: 430.
  `"WorkflowCore/testOnly org.apache.texera.amber.storage.FileResolverSpec"`: 56.
- `sbt scalafmtCheckAll "scalafixAll --check"` found nothing, and compiles every module.
- **Not checked:** the four commits of step 2 were built and tested together at the last, not one by one.
  Parts of one upload sent through two replicas of the file service at once, on a network filesystem.

Step 3 so far, on December 15: the attach route, its sweep, and the units' folders.

- `sbt "FileSpace/test"`: 249 passed. `"Config/test"`: 124. `"FileService/test"`: 660.
  `"ComputingUnitManagingService/test"`: 435. The lint found nothing.
- **Each rule of the attach and of the sweep was removed in turn, 23 of them, and a test failed each time:** who
  may attach, what a row needs to count, the lock on each side, the wait that holds no connection, what is removed
  and when.
- A test that attaches and detaches four versions of one unit at once failed before `HardLinks` made a folder
  again, and passes with it.
- **Not checked:** an attach beside a sweep on a network filesystem. Two replicas of the file service sweeping
  at once, which the lock is for.

The rest of step 3, on December 15: the switch, the other readers, the Dashboard's sizes, and the stacks' files.

- `sbt "Config/test"`: 125 passed. `"FileSpace/test"`: 250. `"Resource/test"`: 80. `"WorkflowCore/test"`: 1,295,
  and 1 pending. `"WorkflowCompiler/test"`: 269. `"WorkflowCompilingService/test"`: 353, and 9 ignored.
  `"FileService/test"`: 661. `"ComputingUnitManagingService/test"`: 435.
- `"WorkflowOperator/test"`: 3,178 of 3,180. The two that fail are `OPVersionSpec`, on this host only: JGit does
  not read the `gpg.format=ssh` of its git configuration.
- The engine's whole suite (`"WorkflowExecutionService/test"`): 3,405 passed, and one new case failed on its own
  arithmetic. It was corrected and its spec run again: 177 passed. One case was cancelled, for want of R on this
  host. After the Dashboard's sizes, every spec under `org.apache.texera.web.resource.dashboard`: 793 passed, in
  28 suites.
- `DatasetFileInUnitFolderSpec` took the place of `DatasetFileInputLinkSpec`. In a file space in a temporary
  folder it locates a dataset's files as the compiling service does, attaches them as the file service does, and
  reads them as a unit does. No spec of the file service starts a LakeFS container any more. The LakeFS client's
  own `LakeFSStorageClientMtimeSpec` still does, until step 4 deletes the client.
- `sbt scalafmtCheckAll "scalafixAll --check"` found nothing.
- Agent service: `bun test`, 796 passed. `tsc --noEmit` and prettier found nothing.
- pytexera: the tests of `DatasetFileDocument`, 34 passed. ruff found nothing.
- React app: `yarn test`, 1,538 passed. `yarn typecheck` found nothing.
- Angular app: the three spec files that changed, 79 passed. The rest of its suite was not run.
- `docker compose config` accepts the single-node file, alone and under the end-to-end overlay. `helm template`
  renders the chart with the file space on (128 documents) and off (125). `bin/k8s/tests/test_helm_values.sh`
  and `test_lakekeeper_addresses.sh` pass.
- **Not checked:** the Angular app's suite as a whole. `bin/local-dev`, which this host cannot run. An attach
  on a network filesystem against the 45 seconds.

Step 4 so far, on December 15: LakeFS and the mounter deleted from code, stacks and CI.

- **The mounter's path,** on the tree that held its eleven commits: `sbt "Config/test"`: 124 passed.
  `"Resource/test"`: 79. `"WorkflowCore/test"`: 1,283, and 1 pending. `"WorkflowCompiler/test"`: 274.
  `"WorkflowCompilingService/test"`: 353, and 9 ignored. `"ComputingUnitManagingService/test"`: 434.
  `"AccessControlService/test"`: 71. `"WorkflowOperator/test"`: 3,176 of 3,178, the two of `OPVersionSpec`
  failing on this host as before. The engine's whole suite: 3,411 passed, and one cancelled for want of R. React
  app: `yarn typecheck` found nothing, and `resources.test.ts` passed (21).
- **The LakeFS client,** on the tree that held its seven commits: `"Config/test"`: 124. `"ResultService/test"`:
  40. `"ComputingUnitManagingService/test"`: 434. `"FileService/test"`: 661, in 27 suites. `"WorkflowCore/test"`:
  1,248, and 1 pending: 35 fewer, the cases of the client's two specs. `"WorkflowCompiler/test"`: 274.
  `"WorkflowCompilingService/test"`: 353, and 9 ignored. `"WorkflowOperator/test"`: 3,176 of 3,178, as above. The
  engine's whole suite: 3,411 passed, and one cancelled.
- `sbt scalafmtCheckAll "scalafixAll --check"` found nothing, after each of the two.
- **The stacks' files:** `docker compose config` accepts the single-node file, alone and under the end-to-end
  overlay, and the developers' file. `helm template` renders the chart with the file space on (136 documents) and
  off (133), and no line of either names LakeFS or the mounter. `bin/k8s/tests/test_helm_values.sh` and
  `test_lakekeeper_addresses.sh` pass. `bin/local-dev`'s tests pass: 146 of its shell suite, 50 of its Python one.
- **Not checked:** CI's workflows, which need GitHub's runners. `bin/local-dev` itself.

The rest of step 4, on December 15: the licence lists, and the columns.

- **The licence lists:** `sbt "<Project>/dist"` for the nine packaged services, then CI's two checks of each
  package. `check_binary_deps.py`, in its strict mode, found nothing, and `generate_notice_binary.py` gave the
  `NOTICE-binary` that is committed.
- **After the columns went,** with the database's classes generated again from the changed schema, every
  module's suite ran, each in an sbt session of its own: 10,932 passed in 21 modules. `"FileService/test"`: 660,
  one fewer, the case that proved a rename leaves `repository_name` alone. `"DAO/test"`: 75. `"Resource/test"`: 79.
  `"WorkflowCore/test"`: 1,248, and 1 pending. `"WorkflowCompilingService/test"`: 353, and 9 ignored.
  `"ComputingUnitManagingService/test"`: 434. `"ResourceCatalogService/test"`: 80. `"WorkflowOperator/test"`:
  3,176 of 3,178, as above. The engine's whole suite: 3,411 passed, and one cancelled.
- `sbt scalafmtCheckAll "scalafixAll --check"` found nothing.
- Angular app: the ten spec files whose fixtures lose the fields, 450 passed; `tsc` on the app and on its specs,
  ESLint and Prettier found nothing.
- **The fork's branch had moved** by one commit, three tools of the MCP server that execute a workflow, and it
  was merged in. On the merged tree: the contract's drift check (48 operations, 10 kinds, 17 MCP tools) and its 19
  tests; the MCP server's 25; the agent service's 796; the React app's 1,547 with its type check;
  `"ResourceCatalogService/test"`: 80; the chart rendered as before.

Step 5, on December 15: images of the tree at `20eeb392c`, and both stacks made again from nothing.

- **Images:** `bin/texera-2-0/build-images.sh t20/s2` built all seventeen.
- **Docker:** the stack's containers and every volume of its project were removed, and the stack made again.
  Its 23 services are up, none of them LakeFS, and each packaged service starts without the SDK's jars. Both
  demos were loaded through the file service: 30 datasets and models, 18 workflows. `corepack yarn playwright
  test`, with no model key: 41 passed, 11 skipped, none failed. Of the skipped, 8 ask a model, 1 needs
  Kubernetes and 2 are the other app's. Among the passed: the `dataset/*` specs in both apps,
  `workflow/dataset-file.spec.ts`, and the demos' 18 workflows, each executed to its end.
- **kind:** the cluster deleted and made again, the chart installed at its first revision, no pod of LakeFS. The
  demos loaded, and the same tests with `E2E_UNIT=kubernetes`: 42 passed, 10 skipped, none failed. The one more
  is `compute/unit-nodes.spec.ts`.
- **Through each gateway, by hand,** with one dataset made for it and deleted after:
  - A dataset's answer has no `repositoryName`. A version's has `digest`, `fileCount` and `sizeBytes`.
  - A download link is a path of the app's own origin. Followed with no login it answers 200 with the file's
    length and bytes, as an attachment, with `nosniff` and a sandboxing policy.
  - A range answers 206 with its bytes, and one past the file's end 416 with `bytes */31`. Asked with
    `Accept-Encoding: gzip`, the bytes come as they are.
  - A cover answers 307 with a path, and the path serves the image.
  - The link sent with a session token that is not one: 401. A link whose own token is not one: 403.
- **In each unit's pod on kind:** one claim, `texera-file-space-units`, read-only, mounted twice by sub-path:
  `environments` and `mounts/<cuid>`. The kernel has both read-only, and a write into either fails with "Read-only
  file system". Under `/var/lib/texera/mounts` the unit sees its own folder alone. No variable names LakeFS or
  the mounter. After the demos, one unit holds three files, of two datasets and one model, and the one looked at
  is the same inode as the version's file: a link, not a copy.
- **A master refuses another unit's start:** sent to a unit's pod through a port-forward, a start that names
  another unit is answered 409, "This is computing unit 55, not 100055.", and one that names no user 401.
- **On Docker,** the unit's container has `mounts` and `environments` read-only, and a write into either fails.
  No container of the stack has a variable that names LakeFS or the mounter. A unit's folder was there while the
  unit was, and gone after it ended. Postgres held 83 connections after the tests, of the 250 it allows.
- **The three tools that execute a workflow,** on kind, through `/api/mcp` as one of the demos' people: the
  server lists 17 tools, `execute_workflow` answered a completed execution of a demo's workflow, `get_execution`
  read it again, and `read_execution_result` its rows. On the Docker stack `execute_workflow` answers that the
  shared editing service could not be reached, as the handover says of that stack.
- **Not checked:** the agent's demos and the other tests that ask a model, which spend credits. CI's workflows.
  `bin/local-dev` itself. A file space on a network filesystem, which is Stage 4.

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

## What Stage 3 Built

Stage 3 was done on December 15, 2026. Both test stacks run its images (`t20/…:s3`), made again from nothing.

### Where It Differs From The Stage Above

- **The versions joined what an operator reads, and nothing was renamed.** The stage above renames the plan's field
  (`RepositoryMounts`). Stage 2 had given an operator a list of what it reads from outside the run
  (`OperatorInputs`, the files of its scans), so the versions its code reads became a second list there. One field
  says all an operator reads, and `RepositoryMounts` is deleted.
- **`DatasetFileDocument` reads by the plan, not by a link under the version's name.** The stage above has an
  attach leave a second link, by name. That was not built:
  [below](#datasetfiledocument-reads-what-the-plan-names).
- **The end-to-end spec gives the second person a unit of their own,** and ends it. A folder is a unit's, and on
  Kubernetes a unit is its owner's alone. It gives them a warehouse too, which is kept: where a deployment keeps
  results in warehouses, the editor executes nothing for a person who has none.

### The Plan Names The Versions

- **An operator's inputs list the versions its code reads** (`OperatorInputs.versions`, each an `InputVersion`).
  A version has a name and a place. The name is its path with its kind in front:
  `/dataset/owner@x.com/sales/v3`. The place is where it is in the file space: `datasets/7/3`.
- **The compile writes the place into the code,** as the value of the parameter that names the version
  (`UdfUiParameterSupport`). A place lets nobody read a file, so a stored plan still holds no secret.
- **A plan is made for no unit in particular.** The place is the same on every unit, and the key that finds a
  kept result covers it (`CacheKeyUtil`), so a result is reused on another unit. A plan that held a unit's own
  folder would not be.
- **Every compile for a run is given a resolver for the run's user** (`RepositoryVersionResolver.forUser`), where
  Stage 2 gave none. A version the user may not read is answered as one that is not there, as the operator's
  error: "Model file /model/owner@x.com/classifier/v1 not found." The unit is given nothing then.
  `ResourceParameterRefused` is gone.
- **A stored plan is format 7** (`PhysicalPlanCodec.FormatVersion`). `PhysicalOp.repositoryMounts` is gone, and a
  change to a paused operator (`OperatorUpdate`) carries the versions its new code reads.

### Attaching Whole Versions

- **The attach route takes versions beside files:**
  `{"files": ["datasets/7/3/raw/visits.csv"], "versions": ["models/4/2"]}`. A version is linked whole, every file
  its manifest lists, under the checks a file has. Its row says it was asked for whole
  (`computing_unit_attachment.whole`), and stays so whatever of it is asked for later.
- **A create attaches both in one request,** before the unit is handed the plan (`ExecutionCreator`,
  `PhysicalPlan.inputVersions`).
- **A change to a paused operator attaches too** (`OperatorUpdates`): the versions its new code reads, with the
  token of whoever asks for the change, before the unit is handed the change. A refusal is answered as a create
  answers one: the file service's 403, 404, 409 or 503 with its reason, a 503 when it cannot be reached, a 504
  after 45 seconds, and a 500 for anything else. The unit is handed no change then.
- **The 45 seconds bound a whole version too.** On local disk that is no limit. On JuiceFS, by Stage 0's rates,
  it is about 100,000 files, and fewer in one flat folder. Past that, attaching needs the instant kind
  ([Later](#later)).

### On The Unit

- **The unit puts its folder in front of each place,** before a worker is handed the code
  (`UdfRepositoryDirectories.mountedUnder`): on unit 42, `datasets/7/3` becomes
  `/var/lib/texera/mounts/42/datasets/7/3`. The folder is the one a start names, which every node of the unit
  mounts. The unit has no setting of its own for it (`mountRoot` is gone).
- **What is no place of a version is refused,** so a plan cannot send code outside the unit's folder: `../..`,
  `mounts/43/datasets/7/3`, `/etc`.
- **A run that reads a version on a unit with no folder fails when it starts,** and a change is refused there,
  each with the reason.
- **A change replaces the versions an operator reads, and leaves it its files.** The worker is told the new
  versions with the new code (`UpdateExecutorRequest.versions`).
- **Nothing keeps such an operator on one node.** Every node has the folder.
- **Known limit:** a text parameter of the same operator whose value is exactly a place the operator reads
  (`datasets/7/3`) is rewritten with it.

### `DatasetFileDocument` Reads What The Plan Names

- **`DatasetFileDocument(path)` opens a file of a version the operator's parameters name,** from the unit's
  folder. It asks no service and holds no token. `read_file()` returns the bytes as it did.
- **Any other version is refused when the document is made,** whoever may read it: "Dataset version
  /dataset/owner@x.com/other/v1 is not among the datasets and models this operator reads. An operator reads the
  versions its parameters name: add a parameter to its code …, choose this version for it, and run the workflow
  again."
- **How it finds the folder.** The worker keeps the versions its operator reads and the unit's folder
  (`ExecutorInputs`, in the worker's `core/storage`). It is told them before the code is loaded, and the versions
  anew when the code is changed. A document looks its version up by name, and reads
  `<the unit's folder>/<place>/<path in the version>`.
- **Why not a link by name,** as the stage above has it. A name changes when a dataset is renamed, and a link
  would not. On a unit that people share, each would see the names of what the others attached. And code could
  open what another run attached though its own plan never named it: a kept result would then not say what it
  was made from.
- **A file may show a moment late** on a network filesystem. A document waits for it, for as long as a scan does
  (`file-space.units.wait-seconds`, 5 seconds unless set), counted from when the worker was told its versions.
- **A path names a model too** (`/model/…`, `ResourceType.MODEL`).
- **Went:** `get_presigned_url`, the retries of its requests, and the two variables it read.

### A Unit Holds No User Token

- **`USER_JWT_TOKEN` and `FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT` left the unit.** The manager makes no
  token for a pod, and no stack gives a unit an address of the file service. `DatasetFileDocument` was the last
  reader of both.
- **A node's environment is made from nothing of a user** (`ComputingUnitManagingResource.nodeEnvironment`): what
  every unit is given, the memory of its JVM, and its telemetry.
- **The manager no longer refuses to create a unit for want of a setting.** That endpoint was the one variable it
  required, so the check and its 503 went with it.

### What Answers Differently

- A run whose operator names a dataset or a model in a parameter compiles and runs, on Docker too. Stage 2
  refused it.
- Such a run by someone who may not read the version fails when it compiles, with "… not found.".
- A change to a paused operator may be answered 403, 404, 409, 503 or 504, where its unit could not be given what
  the new code reads.
- The attach route answers a request that names neither list with "The request names nothing to attach".
- `DatasetFileDocument` refuses a version no parameter names. It asked the file service for any file its owner
  may read.
- A unit's pod has no `USER_JWT_TOKEN`.
- Creating a unit is not answered 503 for a missing setting.

### Checked

On December 15, 2026, on one host.

- **Every module's suite,** each in an sbt session of its own: 10,970 passed, in 21 modules. `"FileService/test"`:
  678, in 27 suites. `"WorkflowCore/test"`: 1,247, and 1 pending. `"WorkflowCompiler/test"`: 274.
  `"WorkflowCompilingService/test"`: 354, and 9 ignored. `"ComputingUnitManagingService/test"`: 432. The engine's
  whole suite: 3,429, and one cancelled, as before. `"WorkflowOperator/test"`: 3,180 of 3,182, the two of
  `OPVersionSpec` failing on this host as before.
- `sbt scalafmtCheckAll "scalafixAll --check"` found nothing.
- **Sixteen rules were removed in turn, and a test failed each time.** In the worker: the refusal of a version no
  parameter names, the check of a place, the check of a path, the versions replaced at a change, and the worker
  told at set-up and at a change. In the services: a token in a node's environment, the route dropping the
  versions it is asked for, a whole version recorded as not whole, a version resolved with no check of who reads
  it, the unit's refusal of what is no place, a create and a change that attach nothing, a change handed over
  before its versions are attached, a change that keeps the old versions, and a start that leaves the code as the
  plan has it.
- **The worker's Python,** from `amber/`: `pytest src/test/python` with `TZ=UTC`, 1,679 passed and 58 skipped. 27
  more could not start on this host: 18 want a plugin it lacks, 9 a PostgreSQL on port 5432. `ruff check` and
  `ruff format --check` found nothing.
- **The stacks' files:** `docker compose config` accepts the single-node file, alone and under the end-to-end
  overlay. `bin/k8s/tests/test_helm_values.sh` and `test_lakekeeper_addresses.sh` pass.
- **Images:** `bin/texera-2-0/build-images.sh t20/s3` built all seventeen from the stage's tree.
- **Docker:** the stack's containers and every volume of its project were removed, and the stack made again.
  Both demos were loaded. `corepack yarn playwright test`, with no model key: 43 passed, 12 skipped, none failed.
  The two more that pass are the first two tests of `workflow/udf-folders.spec.ts`. Of the skipped, 8 ask a model,
  2 need Kubernetes and 2 are the other app's.
- **kind:** the cluster deleted and made again on the same images, and both demos loaded. The same tests with
  `E2E_UNIT=kubernetes`: 45 passed, 10 skipped, none failed. The two more than on Docker are
  `compute/unit-nodes.spec.ts` and the third test of `workflow/udf-folders.spec.ts`: on a unit of three nodes, the
  three workers of one operator ran on the main node and on both worker nodes, and each read the model's file.
- **What the new spec saw, on both stacks.** A UDF is given the folder of a dataset's version and of a model's,
  under its unit's own folder, lists them and reads a nested file. Its five tries at writing there answer
  `EROFS, EROFS, EROFS, EROFS, EACCES`: a new file in each folder, a change of mode and a removal are refused by
  the mount, and an append by the file's own mode. `DatasetFileDocument` reads a file of the version, and refuses
  another version by name. A second person, on a unit of their own, cannot run the workflow until the model is
  shared with them. Once it is taken back, the folder is gone from their unit by the next sweep, and the workflow
  fails again.
- **In each of the three unit pods on kind:** one claim, `texera-file-space-units`, read-only, mounted twice by
  sub-path: `environments` and `mounts/<cuid>`. The kernel has both read-only, and a write into either fails with
  "Read-only file system". Under `/var/lib/texera/mounts` the unit sees its own folder alone. The pod is given 14
  variables: its JVM's options, its id, the size of a request, telemetry, and the Iceberg catalog and object
  store of its results. None is `USER_JWT_TOKEN`, none names the file service, LakeFS or the mounter, and no
  variable of the running process has the shape of a signed token. The process runs as user and group 1001.
- **On Docker,** the unit's container has `environments` and `mounts` read-only, runs as 1001, and of its 22
  variables none names a token or the file service, in what it is given or in the running process.
- **The sweep, in the file service's log on kind:** after the unshare, "Computing unit 111 no longer has
  models/110/1: none who asked for them may still read them there."; and the folder of that unit, once it was
  ended, was removed by the sweep that followed, within a minute.
- **Through each gateway, by hand,** the checks of Stage 2 again, with one dataset made for them and deleted
  after: a download and its headers, a range and one past the end, no compression, a cover, and a token that is
  not one. All 21 pass on each.
- **Not checked:**
  - A whole version attached within the 45 seconds on a network filesystem: both stacks keep the space on local
    disk.
  - A UDF in Java or in R given a folder, end to end. The specs cover the parameter in each language; this host
    has no R.
  - A change to a paused operator that names a version, end to end: `OperatorUpdatesSpec` and the worker's tests
    cover it, and no end-to-end test changes an operator while its execution is paused.
  - A GPU node reading a folder: this machine has no GPU.
  - The agent's demos and the other tests that ask a model, which spend credits. The agent's skills do not give
    a UDF a folder yet.
  - CI's workflows. `bin/local-dev` itself, whose launcher loses the one variable.
  - The six commits of the stage were built and tested together at the last, not one by one.

## Stage 4: Many Machines

- **One more profile now,** beside `local`: `juicefs`, which passed the check in Stage 0. `seaweedfs` follows when a
  release of it passes; 4.57 does not. A profile is a template of its two volumes and its settings. Neither needs a
  new way to mount: `ClaimSubPath` was enough for both.
- **The `juicefs` profile, as Stage 0 ran it:** two static volumes over one filesystem, the services' with
  `ReadWriteMany` and the units' with `ReadOnlyMany` alone; trash off (`trash-days=0`); default cache times. To add:
  the metadata password given apart from the address (JuiceFS reads `META_PASSWORD`), so that the mount's command
  line does not hold it, and what a mount pod may use.
- **The import with several writers.** `Archives.unpack` gains the form Stage 0 measured with a script: on JuiceFS
  one writer took six minutes for Default, and 16 writers, a folder to a writer, took one.
- **A local cluster of several nodes** in `bin/texera-2-0/k8s/local`, with the `juicefs` profile and its driver.
  The conformance check runs in a pod on each node. Several kind nodes need the host's
  `fs.inotify.max_user_instances` raised: Ubuntu allows 128, and the test stack's one node held 91 of them.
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
  builds are mounted, not fetched; `kubernetes.conf` loses the mounter and the cache size; `EnvironmentalVariable`
  loses the names of the two variables a unit is no longer given (Stage 3).
- The storage code of `common/workflow-core`: the LakeFS classes, `InputLink.scala`, `LinkDocument`,
  `RepositoryMountManager` deleted; `DocumentFactory`, `FileResolver`, `RepositoryKind` changed; `RepositoryMounts`
  changed, then deleted (Stage 3).
- `access-control-service`: the mount route and its two helpers deleted.
- `bin/single-node`, `bin/k8s`, `bin/local-dev`: the file space added; LakeFS and the mounter removed; the address
  of the file service that a unit was given removed (Stage 3).
- Also `bin/mounter` and the file service's S3 proxy: deleted.
- Not touched: `common/auth`. In `result-service`, one comment that names LakeFS.

## What The Documentation Check Found

The products' documentation, source and issue lists were read on December 14, 2026, before anything was run. Stage 0
then ran it. Where [What Stage 0 Found](#what-stage-0-found) differs, the trial holds.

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

Stage 0 ran what stood here. It left these:

- **A real network.** Every store ran on the trial's one host, so no number includes a network between a machine,
  the metadata store and the object store.
- **Size.** The largest trial was 100,000 files. Millions of files, many units and the size of the metadata were
  not tried.
- **JuiceFS on another metadata store** (Redis, TiKV), which its own benchmark puts ahead of PostgreSQL.
- **Why threads in one folder are slow on JuiceFS.**
- **A crash of JuiceFS's mount while its driver's pod is down,** and any crash of SeaweedFS's mount.
- **The metadata password given apart from the address, through the driver.** It worked for a mount made by hand.
- **NFS and CephFS:** not run at all.
- **The network rule that keeps a unit from the storage behind the space** (Stage 4).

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
- A copy of each build on a machine's own disk, if imports from a shared filesystem prove too slow.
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
design holds. The questions asked after Stage 3 are in [`file-space-questions.md`](file-space-questions.md).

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
- The trial of Stage 0: JuiceFS 1.4.2 and its driver 0.34.0 (`juicedata/juicefs-csi-driver`, `deploy/k8s.yaml`);
  SeaweedFS 4.57 and its driver 1.4.42 (`seaweedfs/seaweedfs-csi-driver`, the chart in `deploy/helm`).
