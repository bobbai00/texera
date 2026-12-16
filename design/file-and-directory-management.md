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

# Unifying File And Directory Management In Texera

Why Texera 2.0 keeps datasets, models and environments in one file space, in the order of the deck "Unifying File &
Directory Management" (December 15, 2026, https://claude.ai/artifact/GvTimKnyvvuANSTHsEqZEd, private to its author's
account): the use cases, the requirements they set, how apache main does it, its two problems, the proposal, its
interface, and how the filesystems we tried did.

- The plan of record, with its stages and every measurement: [`file-space.md`](file-space.md).
- The questions asked about it after Stage 3, with their answers: [`file-space-questions.md`](file-space-questions.md).

The deck writes a version as `v1` (`/datasets/1/v1/`) to read easily. The code numbers versions: `datasets/1/1/`.

## Use Cases

### What A User Does

A user creates a dataset, a model or an environment, puts files into it, and creates a version. Each step leaves a
folder that a path names:

| Step | Leaves |
|---|---|
| Create dataset 1 | `datasets/1/` |
| Upload `file1.csv` | the file in `staging/datasets/1/files/`, in no version yet |
| Create a version | `datasets/1/1/`, which keeps its files exactly as they were |

A model works the same way. A version of an environment is built, once for each kind of machine, into
`environments/<id>/<version>/<build>/`.

### What A Run Needs

1. **An operator loads a model file.** A Python UDF calls `torch.load` on `models/3/1/model.pkl`. The path must be
   there, and readable, on the machine that runs it. Nothing about LakeFS, links or downloads belongs in its code.
2. **An operator scans a dataset folder.** It lists every file under `datasets/1/1/images/` and reads each one. So it
   needs a real folder it can list and walk, with the names the user uploaded, not one object fetched by a link.
3. **Two operators, two Python environments.** In one workflow, Clean runs on Python 3.12 and Plot on Python 3.13,
   each with its own packages. An environment is a folder too, with its own `bin/python3.12` and libraries, so it
   wants what a dataset gets: kept as a versioned folder, and readable by the operator that runs on it.

## Requirements

### 1. Folders, And The Ordinary Operations On Them

Each user action is a few POSIX calls:

| Action | Calls | On |
|---|---|---|
| Create a dataset | `mkdir` | `datasets/1/` |
| Upload a file | `open`, `write`, then `rename` once it is whole | `staging/datasets/1/uploads/<upload>`, then `staging/datasets/1/files/file1.csv` |
| Create a version | `mkdir`, `link` | `datasets/1/1/`: a link for each file kept from the last version, and for each staged file |
| Run a workflow | `open`, `read` | `datasets/1/1/file1.csv` |

A link is a second name for a file, so a file that a new version keeps is stored once. No folder is renamed into
place: a version exists once the catalog has its row.

Access control is not on the list. Texera's catalog, in PostgreSQL, decides who may do what. The services check it,
then touch the folders, so the storage only does what it is told.

### 2. Every Node Of A Unit Mounts Them, Read-Only

A computing unit is several machines: one node runs the coordinator, the others run the workers, and the engine
places operators where it likes. Whichever node runs the operator that loads the model must see the model, and
whichever runs Clean must see its environment. So:

- folders are given to the whole unit, never to one operator;
- every node sees the same tree, at the same paths;
- no node can change it. A UDF runs users' and packages' code, so a unit only reads.

### 3. Cloud Friendly

Texera runs on a laptop, on one server, on Kubernetes, and later with workers on plain VMs. The storage should stand
on what every cloud already sells and scales:

| Part | Holds | Offered as |
|---|---|---|
| Object storage | the bytes | S3, GCS, Azure Blob; RustFS on our own machines |
| PostgreSQL | the names: folders, files, links | RDS, Cloud SQL, or our own |

Any machine that runs a node, in Kubernetes or not, mounts the same tree. No special hardware, and no privileged
program of ours on each machine.

## How Apache Main Does It

Two stacks, as of apache main at `a0cea34dc` (December 15, 2026):

```
Datasets and models
  File Service ──> LakeFS 1.80 ──> PostgreSQL texera_lakefs   which object is which file, in which version
                               └─> S3, or RustFS             the bytes
  In a unit:
    a scan reads one file   through a signed link, asked for with the user's token
    a UDF reads a folder    through GeeseFS, mounted by a privileged mounter: off by default

Environments
  Web Application ──> PostgreSQL virtual_environments        a name and a list of packages
  In each unit:       python -m venv, then pip install, into /tmp/texera-pve/venvs/<unit>/<name>/
```

- **A scan** (`LakeFSFileDocument`) asks the file service's `presign-download` route for a link, with the user's
  token, which the unit is given as `USER_JWT_TOKEN`. It downloads the file before reading it.
- **A UDF's folder** is asked for before each region of a run starts. The access-control service checks the user's
  access to the unit and to the version, then calls the mounter on the machine of the unit's pod. The mounter (a
  privileged DaemonSet, `bin/dockerfiles/mounter.dockerfile`) runs GeeseFS there, read-only, against the file
  service's S3 proxy, so each read goes GeeseFS, file service, LakeFS, S3. It is off by default (`mounter` in
  `bin/k8s/values.yaml`), works on Kubernetes only, and mounts into the one pod: `RepositoryMountManager` notes that
  separate worker pods would each need it.
- **An environment** (`PveManager`) is a venv that each unit builds with pip, into its own `/tmp`.

## Its Two Problems

### 1. Storage Rests On LakeFS, Now Under BUSL 1.1

- From v1.87.0 (September 22, 2026) LakeFS is under the Business Source License 1.1, not Apache 2.0. Texera pins
  1.80, so it takes no fix and no newer version without a licensing decision.
- Texera is woven into it: 97 files of apache main name LakeFS. A version is a LakeFS commit recorded in LakeFS's own
  database, and a file's name is LakeFS's object name, so replacing LakeFS is not a swap of one client.

### 2. Environments Are Folders Too, Managed Apart

- The Web Application keeps only a name and a package list. Every unit rebuilds the folder with pip, into its own
  `/tmp`, whenever it needs it.
- Two units, or one unit after a restart, can end up with different package versions, and nothing records which one
  a run used. An environment has no versions.
- So one idea, a folder that a unit reads, is built three ways: a signed link for each file, a GeeseFS mount that is
  off, and a venv each unit makes for itself.

## The Proposal: One File Space

Datasets, models and environments become folders of one file space, each version a folder of its own:

```
datasets/<id>/<version>/…               written by the File Service
models/<id>/<version>/…                 written by the File Service
environments/<id>/<version>/<build>/…   written by the Unit Manager, once a build is done
```

LakeFS, its database, the mounter and the venvs built in each unit go.

### For Users: Folders, With Access In The Catalog

What a user sees does not change: they create a dataset, a model or an environment, upload into it, and make
versions. Underneath, each is a few POSIX calls on the file space (Requirement 1).

Who may do what is not the storage's job. The catalog, in PostgreSQL, keeps it: a user has access to a resource, and
a dataset, a model and an environment are each a resource.

```
User ──access── Resource
                   │ is a
       ┌───────────┼─────────────┐
    Dataset      Model      Environment
```

The services check the catalog, then touch the folders. The file space has no access control of its own.

### For Computing Units: A Read-Only Mount On Every Node

When a unit starts, every node, the coordinator and each runner, mounts the space read-only. The filesystem's own
driver makes the mount, so the kernel refuses writes. Wherever the engine places an operator, its model, its
dataset's files and its environment's Python are at the same paths. Nothing is downloaded or built for an operator,
and a UDF cannot change what it reads.

The deck draws one mount. In the code a unit mounts two sub-folders of the space: all of `environments/`, and its own
`mounts/<unit>/`, where the file service puts links to the versions given to the unit, so a unit never sees another
user's data ([What `mounts/<unit>/` Is](file-space.md#what-mountsunit-is)).

## The Interface

Texera's code speaks two interfaces and names no storage product:

| Who | Interface | Operations |
|---|---|---|
| File Service, Unit Manager | POSIX paths (`java.nio.file`) | `mkdir`, `open`, `read`, `write`, `rename`, `link` |
| Every node of a unit | a read-only mount | made by the storage's own Kubernetes volume driver (CSI), or by Docker on one machine |

Any filesystem that offers both plugs in as a profile of settings: which volume driver, which options. Adding one is
configuration, not code. In the code, mounting is two small traits, `MountProvider` and `Attacher`
([Mounting Is One Operation, And A Storage Plugs Into It](file-space.md#mounting-is-one-operation-and-a-storage-plugs-into-it)).

The candidates: a local folder, JuiceFS, SeaweedFS, NFS, CephFS, Amazon EFS, and S3 with GeeseFS.

## Evaluation

Two questions decide it: does a filesystem pass the POSIX checks Texera relies on, and can every node of a unit mount
it read-only. Then: does it stand on what clouds offer.

Stage 0 ran a conformance check of 24 tests, 20 of them required, on December 14, 2026, on a local folder, JuiceFS and
SeaweedFS, on one host and on a Kubernetes cluster of three nodes (kind). GeeseFS was tried by hand the day before.
NFS, CephFS and Amazon EFS are from their documentation.

| Filesystem | POSIX (20 required checks) | Read-only mount on every node | Cloud friendly | Verdict |
|---|---|---|---|---|
| Local folder | 20 of 20 | on one machine | one machine only | the default on one machine |
| **JuiceFS 1.4.2** | **20 of 20** | **yes; it rides out a restart of its mount** | **an object store and PostgreSQL** | **the default on many machines** |
| SeaweedFS 4.57 | 19 of 20 | a restart of its mount breaks files a unit has open | its own servers | not yet |
| NFS | not run | yes; another machine sees a new name 30 to 60 s late by default | managed on most clouds | possible |
| CephFS | not run | yes | a Ceph cluster to run | possible |
| Amazon EFS | 177 links to a file at most | yes | AWS only | does not fit |
| S3 with GeeseFS | no hard links | yes | an object store | does not fit |

- **JuiceFS** passed every required check, on the host and through its driver. The kernel enforces its read-only
  mount, and other machines saw a new link within 10 ms. When its mount restarted under a running unit, reads waited
  8.4 s and went on.
- **SeaweedFS 4.57** fails one required check: a hard link moves the file's time. After its mount restarted, opens
  failed for 31 s, and a file open from before never read again. Where it works it is faster than JuiceFS. Its 4.58
  (December 14) is not checked yet.
- **GeeseFS** ignores permission changes, loses symbolic links, and fails hard links.
- **One reported check, outside the 20, failed on JuiceFS and SeaweedFS alike:** a reader can miss a file while
  another file is renamed over it. The design never renames over a name that a reader may open.

Every number and how it was measured: [What Stage 0 Found](file-space.md#what-stage-0-found). Where each stage
stands: the [Status](file-space.md#status) table.
