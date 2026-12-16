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

# The File Space: Questions Asked After Stage 3

Questions about the file space asked on December 15, 2026, once Stage 3 was done, each with the answer given then.
The questions that shaped the design are in [`file-space.md`](file-space.md#questions-the-discussion-settled). The
case for it, from use cases to evaluation, is in [`file-and-directory-management.md`](file-and-directory-management.md).

Numbers are Stage 0's (December 14, 2026: one host, and a kind cluster of three nodes, every store on that host).
Facts about products are as of December 15, 2026.

## SeaweedFS

### 1. Was SeaweedFS tried?

Yes. Stage 0 ran SeaweedFS 4.57 beside JuiceFS 1.4.2, mounted on the host and through each one's Kubernetes driver on
three nodes. SeaweedFS was faster, and failed two things Texera depends on (question 2), so the design picked JuiceFS
for many machines and left SeaweedFS "not supported yet".

| | SeaweedFS 4.57 | JuiceFS 1.4.2 |
|---|---|---|
| Unpack Default, 16 writers | 7 s | 67 s |
| Unpack Hugging Face with CUDA (7.6 GB unpacked), 16 writers | 32 s | 215 s |
| Links a second, 10,000 files in 10 folders, 16 threads | 7,975 | 1,665 |
| Start Default's Python, after the first time on a machine | 0.8 s | 0.8 s |
| 1,000 links to one file | 32 s | 2.2 s |

Adding it later is one more profile, with no service code, once a release passes the conformance check. SeaweedFS
4.58 came out on December 14, after the trial, with the last of the hard-link fixes the plan tracked
([#13751](https://github.com/seaweedfs/seaweedfs/pull/13751), merged December 11), and its driver 1.4.43 on
December 15. The release notes do not say whether a link still moves the file's time. Only the check can tell.

### 2. What is a hard link, and which two rules did SeaweedFS break?

A file has a name and contents, and the name points at the contents. A hard link is a second name for the same
contents. Nothing is copied.

```
version 1:  datasets/7/1/a.csv ──┐
                                 ├──> the bytes of a.csv, stored once
version 2:  datasets/7/2/a.csv ──┘
```

Texera makes hard links in two places:

- **Publishing a version.** If version 2 changed only `b.csv`, its `a.csv` is a second name for version 1's. A 1 GB
  file costs no more space.
- **Giving a version to a unit.** The file service adds names for its files in the unit's own folder, `mounts/42/…`.
  The unit has them at once, with no copy.

The two rules:

1. **A new name must not change the file.** Every file records when it last changed. Adding a name does not touch the
   contents, so that time must stay. On SeaweedFS 4.57 it moved to the moment of the link, and since every name
   points at one file, it moved in every version that has the file. Version 1, published on Monday, says "changed
   Friday" once version 2 is published on Friday, or once a unit is given version 1. A published version must stay
   exactly as it was, and caches, backups and sync tools read that time to decide whether a file changed.
2. **When the storage's program on a machine restarts, running units keep their files.** On each machine a program,
   the client, makes the shared storage look like a folder. It restarts when its driver is upgraded, when it
   crashes, or when it runs out of memory, while the unit keeps running. Stage 0 restarted it under a unit that was
   reading. On SeaweedFS, opening any file failed for 31 s, and a file the unit already had open never read again.
   On JuiceFS, reads waited 8.4 s and went on, the open file included.

### 3. Is the restart its only problem, and is that a reliability problem?

Two problems, and only the second is about reliability:

| Problem | Kind | What happens |
|---|---|---|
| A hard link moves the file's time | correctness | It fails a required check: a published file must never change. |
| The client on a machine restarts | reliability | On that machine, opens fail for 31 s and an open file never reads again, so runs reading at that moment fail. The files themselves are safe. |

The restart was tried by deleting the client's pod, which is what an upgrade does. A crash of the client was not
tried. Everything else passed: folders, read-only mounts, a unit's sub-folders, and a new link showing on the other
machines within 10 ms.

### 4. Could a version store only its changes, so no links are needed?

For publishing, yes. A version could keep only what changed, and listing it would walk back through the versions
before it and map each name to the folder where its file lives: a view of the version.

It does not reach the second place links are made. A unit sees only its own folder, `mounts/42/`, never `datasets/`,
so a version's files, the unchanged ones included, still get there by hard links, and that is where SeaweedFS moves
the time. The other ways in are a copy, slow for a 3 GB model, or a mount of the version's own folder, which a running
pod cannot gain.

Storing only changes also costs something: a version is no longer a plain folder, and deleting an old version must
keep the files that newer versions use, which hard links do for free.

A smaller workaround covers both places: set the file's time back right after each link. It is one more call for each
file, and a reader could see the wrong time only for that instant. Not tried on SeaweedFS yet.

### 5. Should a failed restart refuse a filesystem, or be a limit it reports? (open)

The two can be graded apart: correctness must pass, and what a restart of the client costs is reported for each
filesystem, for a deployment to accept or not. Restarts can also be made rare: upgrade the client only on machines
with no running unit, and give it enough memory that it is not killed.

With the time set back after each link and recovery reported, SeaweedFS could become a supported profile once it
passes the check again. JuiceFS would stay the default, because it survives a restart. Asked on December 15, 2026, and
not decided.

## Many Machines: Storage, Client And Driver

### 6. What does "many machines" mean?

A Kubernetes cluster of more than one computer. Texera's services and the pods of one unit can then run on different
machines, and so can one unit's coordinator and workers.

A folder on one machine's disk exists only there. If the file service writes version 3 on machine A, a worker on
machine B finds an empty folder. Both test stacks run on one machine, where the `local` profile is enough. The AWS
deployment runs 2 machines by default and up to 4, so it needs a shared filesystem, which Stage 4 adds.

```
┌─ machine A ─────┐  ┌─ machine B ─────┐  ┌─ machine C ─────┐
│ file service    │  │ unit's master   │  │ unit's worker   │
│ [JuiceFS mount] │  │ [JuiceFS mount] │  │ [JuiceFS mount] │
└────────┬────────┘  └────────┬────────┘  └────────┬────────┘
         └────────── the same folder tree ─────────┘
           file names in PostgreSQL, file contents in S3
```

### 7. Isn't a deployment of JuiceFS or SeaweedFS one endpoint that every service and worker can reach?

For the storage, yes. It runs once in the cluster, and every machine reaches it over the network. JuiceFS adds no
server of its own: its names live in PostgreSQL and its bytes in an S3 bucket, both of which Texera already runs.
SeaweedFS runs its own servers.

What an endpoint lacks is the folder. A unit runs `…/bin/python`, imports `torch`, and calls `torch.load` on a path,
and the file service makes hard links. Those are calls to the operating system, not to a network address. Only the
operating system can make a network service look like a folder, and it does so on each machine: it mounts it. So
every machine that runs a pod needing the folder runs a client of the storage, which turns each file call into calls
to the endpoint. NFS works the same way: one server, and each computer mounts it.

A unit does not run the client itself. Mounting needs special rights and the storage's password, and a unit runs
people's code, so it gets a finished read-only folder and never sees the password.

### 8. So what is the fundamental problem: folders?

No. Both products give every machine the same folder. Three separate questions had been mixed:

| Question | Answer | Kind |
|---|---|---|
| Why do many machines need more than `local`? | A folder on one disk exists only on that machine. A shared filesystem fixes it. | solved by the design |
| Why JuiceFS and not SeaweedFS? | SeaweedFS 4.57's folder broke two rules (question 2). | one product, at one version |
| Why could JuiceFS not run on the local cluster on December 15? | The host allows each user 128 inotify instances, and the kind nodes share them. | a setting of the host |

### 9. Where is the client, where is the server, and what happens before an operator reads a file?

For JuiceFS:

```
Shared by the whole cluster (the servers):
  PostgreSQL       the folder tree: every file's name, and where its bytes are
  S3 (RustFS)      the files' bytes

On each machine:
  JuiceFS driver   a pod on every machine, always running
  JuiceFS client   a pod for each volume used on the machine, started by the driver and shared by
                   every unit there; talks to PostgreSQL and S3, and shows them as a folder
  unit's pods      the coordinator or workers; each sees that folder, read-only
```

JuiceFS has no server of its own: its servers are PostgreSQL and S3, and JuiceFS itself is only the client. SeaweedFS
is the same picture, with servers of its own.

1. **The unit starts.** Kubernetes puts its coordinator on machine A and a worker on machine B. On each, before the
   pod starts, the driver starts the client if none runs yet, then connects the unit's folders into the pod under
   `/var/lib/texera/`, read-only.
2. **A run starts.** The file service gives unit 42 dataset 7, version 3: it adds names for the version's files in
   `mounts/42/datasets/7/3/`, through the client on its own machine. The names land in PostgreSQL, and the clients on
   A and B see them within 10 ms.
3. **The operator reads.** The worker on B opens `/var/lib/texera/mounts/42/datasets/7/3/a.csv`. Linux on B hands the
   call to B's client, which looks the name up in PostgreSQL and fetches the bytes from S3. To the operator it is
   just a file.
4. **The unit ends.** Its pods go. When no pod on a machine needs the volume any more, the driver stops that
   machine's client, and Texera removes `mounts/42/`.

The restart in rule 2 is the client's pod on one machine being replaced while the unit's pods keep running.

### 10. What does the driver do, and is this mechanism ours?

| | Driver | Client |
|---|---|---|
| What it is | the storage's plug-in for Kubernetes | `juicefs mount`, or `weed mount` |
| Where it runs | one pod on every machine | on each machine that uses the volume, started by the driver |
| When it works | when a pod that needs the volume starts or stops on its machine | on every read and write of a file |
| Its job | start the client, connect the folder into the pod, stop the client when no pod needs it | turn calls on files into calls to the storage |

When a worker is about to start on machine B, Kubernetes' agent there (the kubelet) asks B's driver to connect the
volume to the pod. The driver is never part of a read.

None of the mechanism is ours. Kubernetes defines the plug-in interface for storage (CSI), and every storage ships a
driver for it: Amazon EBS and EFS, Ceph, NFS, JuiceFS, SeaweedFS. Linux provides the way a program acts as a folder
(FUSE). JuiceFS chose to run its client in a pod of its own. What is ours is how we use it: two volumes over the one
filesystem, read-write for the services and read-only for units; a unit's pods asking for two sub-folders of the
read-only one, `environments` and `mounts/42`; and hard links to give a unit a version.

## Beyond Kubernetes, And Access

### 11. Can a worker on a plain EC2 machine, outside Kubernetes, mount it?

Yes, with both. The driver only plugs the client into Kubernetes. On a plain machine the same client runs as a system
service, and pods and plain machines use the filesystem at once. Stage 0 ran both clients by hand on the host, with
the same results as through their drivers.

| | JuiceFS | SeaweedFS |
|---|---|---|
| Program on the machine | `juicefs mount`, which can add itself to `/etc/fstab` | `weed mount` |
| The machine must reach | PostgreSQL and S3 | the filer and every volume server, or everything through the filer, one hop more |
| Read-only | `--read-only` | `-readOnly` |
| Only one unit's folder | `--subdir /mounts/42` | `-filer.path=/mounts/42` |

What it would take from us:

1. **Code:** one more `MountProvider`, which runs the client on the machine. The design lists it under Later. The
   unit reads the same paths, so nothing else changes.
2. **The storage's password:** in the cluster the client runs in its own pod, away from the unit. On a plain machine
   they share the machine, so the user's code must run in a container that gets only the unit's two folders, with
   the password readable only by root. The container must also be kept from the machine's AWS metadata address, or
   the code can take over the machine's AWS role.
3. **The network:** in our AWS setup PostgreSQL runs inside the EKS cluster, where an outside machine cannot reach it.
   It needs an internal load balancer in front, or JuiceFS's metadata in RDS. The client must reach PostgreSQL and
   the user's container must not, which takes a firewall rule on the machine itself: AWS security groups see the
   machine as one address.

Not tried: a machine outside the cluster reaching the cluster's servers.

### 12. Does either support an access token for one folder or one file?

SeaweedFS does, since late November 2026. JuiceFS does not for a mount, only through its S3 gateway.

| | JuiceFS 1.4, open source | SeaweedFS 4.57 |
|---|---|---|
| A token for one folder | No. A mount needs the PostgreSQL password and the bucket's key, which open the whole filesystem. | Yes. A signed token lists the folders it may read and those it may write, and it expires. `weed mount -filer.tokenFile` reads it from a file, so it can be replaced without a restart. |
| A token for one file | No. | For its contents: with `-volumeReadAuth` the filer gives the client a token for each chunk it may read, so the machine needs no key to the servers that hold the data. |
| Mounting a sub-folder | It only chooses what you see; it does not stop access to the rest. | The same, unless a token limits it. |
| Permissions inside the mount | Owner, mode and ACLs, enforced by the client on the machine, so they stop no one who has the password. | Owner and mode, with the same limit. |
| Access by folder through S3 | Through its S3 gateway: users, policies, temporary keys. | Through its S3 API. |

SeaweedFS's tokens are new (pull requests #12904, #12923 and #13118, merged between November 23 and 30, 2026) and
off by default: a request without a token still gets the whole filesystem unless the filer requires one, so access to
the filer must still be limited by the network. Not tried by us, nor with our hard links.

What it means for Texera: inside the cluster neither is needed. A unit never holds the password, and its read-only
mount of `mounts/42/` limits what it sees, on both products. On a separate EC2 worker it matters. With SeaweedFS that
machine could get a token for `/mounts/42` and `/environments` alone, signed by the unit manager, so a stolen token
reads nothing else. With JuiceFS the machine holds the password of the whole filesystem, which the user's code must
be kept from (question 11).

## Apache Main, And Another Way To Build It

### 13. What does apache main do, and does it meet the requirements?

The files are on S3, but managed through LakeFS, and only UDFs get a GeeseFS mount, which is off by default. LakeFS
works like git for S3: each dataset is a repository, each version a commit, and LakeFS's own PostgreSQL records which
object is which file in which version. Apache main runs LakeFS 1.80.

- **A scan reads one file.** The unit asks the file service for a signed link, with the user's token kept in the
  unit, and downloads the file. Nothing is mounted.
- **A UDF reads a folder,** off by default and on Kubernetes only. Before each region of a run starts, the unit asks
  the access-control service to mount the versions its operators name. That service checks the user's access to the
  unit and to the version, then calls the mounter, our own program running as root on every machine, which runs
  GeeseFS read-only into the unit's pod. Each read goes GeeseFS, file service, LakeFS, S3.
- **Environments:** each unit builds its own with pip, under `/tmp` in its pod.

| Requirement | Apache main |
|---|---|
| A unit sees its folders read-only | yes |
| Folders given to the unit, not to an operator | no: it mounts each operator's versions as the run reaches them |
| Every machine of a unit sees them | no: only the one pod gets the mount |
| Environments are versioned folders that units mount | no: each unit runs pip in its own pod |
| A version is a folder with the version in its path | partly: the mount sits at `<repository>/<commit>/`, but a version is a LakeFS commit |
| Our code speaks interfaces, so storage and mounting can be swapped | no: tied to LakeFS and GeeseFS |
| No privileged program of ours | no: the mounter runs as root on every machine |
| Works on one machine with Docker | no: Kubernetes only |

Other costs: the unit holds the user's token, so code in the unit can act as the user; every byte a UDF reads passes
through the file service and LakeFS; LakeFS's licence keeps Texera on 1.80. What it does better: it checks access on
every read, so unsharing takes effect at once, where the file space removes the links within a minute.

### 14. Could our own S3-like service, mounted with GeeseFS, meet the requirements?

The question set the current code aside. For datasets and models, yes, some of them better than the file space. For
environments, probably not. And we would build and run a storage server of our own.

- **Our S3 server:** a service of ours that speaks the S3 API, read-only for units. A version is a list of paths and
  objects in PostgreSQL, and the bytes are objects in S3 or RustFS. An unchanged file is one object shared by every
  version: no copies and no hard links.
- **A unit's view:** the server shows unit 42 a folder that lists only what is attached to it. Attaching is one
  database row.
- **On each machine:** GeeseFS mounts that view read-only. On Kubernetes, Yandex's driver `csi-s3` runs GeeseFS.

| Requirement | Met? |
|---|---|
| A unit sees its folders read-only | yes: GeeseFS mounts read-only, and the server refuses writes from units |
| Folders given to the unit, not to an operator | yes: one row for each attachment |
| Every machine of a unit sees them | yes, a separate EC2 worker too |
| The catalog decides, storage enforces | yes, on every request, so unsharing takes effect at once |
| A version is a folder with the version in its path | yes |
| Our code speaks interfaces, not products | yes: S3 in front and behind |
| No storage password inside the unit | yes |
| No privileged program of ours | yes on Kubernetes, where Yandex's driver is the privileged part; no on Docker |
| Environments are folders that units mount | weak: GeeseFS keeps symbolic links and modes only through Yandex's own S3 extension (`--list-type=ext-v1`), which our server would have to copy, and the first read of each of Default's 17,000 files is a request to our server |

What it costs: our server is in every read, so it must scale out and stay up; a new attachment shows within 60 s,
the time GeeseFS caches a listing; what GeeseFS does when it restarts under open files is untested, and that is the
check SeaweedFS failed; GeeseFS's last release is v0.43.9 (September 3, 2026), and `csi-s3` last changed in May 2026.

The answer given: it suits datasets and models, and it removes hard links, which is what tripped SeaweedFS.
Environments would stay outside it, unpacked on each machine's own disk. No change to the plan was decided.

### 15. Should a scan read from the mount too, instead of through a signed link?

Yes, and on `t20/catalog` it has since Stage 2: a scan opens its file from the unit's folder, as a UDF does
(`ExecutorInputs.open` in `common/workflow-core`), and a plan carries a path, not a link. No code that runs in a unit
asks for a signed link.

Why a mount is better for a unit:

- **One way in.** Scans, UDFs, Python and R all read a path, so any library that takes a file name works, with no
  download code for each language.
- **No user token in the unit.** A link must be asked for, file by file, with the user's token. An attached file
  needs nothing.
- **Nothing expires.** A signed link stops working after a set time, and a long or paused run can outlive it.
- **No copy.** Apache main downloads the whole file before reading it. A mounted file is read in place, from any
  offset, and cached once for every worker on the machine.
- **One access check,** at attach. The plan holds a path, not a link that works as a password and can end up in
  logs.

Where signed links stay: the browser and the agent service run outside the cluster and have no mount, so the file
service streams a file to them behind a short-lived token (the route is still called `presign-download`); and the
sandboxed environment builder, which holds no credential, uploads its archive to a signed link.

What it costs: a scan's file is attached before the run, one link for each file it reads; on another machine a new
link can take a moment to show (within 10 ms in Stage 0), so a reader waits for it, up to 5 s.

For apache main this is the change to propose, since it is also what takes the user's token out of units.

## Sources

- SeaweedFS: [4.58](https://github.com/seaweedfs/seaweedfs/releases/tag/4.58), published December 14, 2026; its
  driver's [v1.4.43](https://github.com/seaweedfs/seaweedfs-csi-driver/releases/tag/v1.4.43), December 15, 2026;
  tokens: https://github.com/seaweedfs/seaweedfs/pull/12904, https://github.com/seaweedfs/seaweedfs/pull/12923,
  https://github.com/seaweedfs/seaweedfs/pull/13118; hard links:
  https://github.com/seaweedfs/seaweedfs/pull/13751.
- GeeseFS: [v0.43.9](https://github.com/yandex-cloud/geesefs/releases/tag/v0.43.9); Yandex's driver:
  https://github.com/yandex-cloud/k8s-csi-s3.
- Apache main at `a0cea34dc`: `LakeFSFileDocument` and `RepositoryMountManager` (`common/workflow-core`);
  `ComputingUnitMountResource` and `MounterClient` (`access-control-service`); `RegionExecutionManager` (`amber`);
  `bin/dockerfiles/mounter.dockerfile`; `mounter` in `bin/k8s/values.yaml`; `PveManager` (`amber`);
  `virtual_environments` in `sql/texera_ddl.sql`.
- The AWS deployment's machines: `node_count` in `bin/texera-2-0/aws/cluster/variables.tf`.
- Every Stage 0 number: [What Stage 0 Found](file-space.md#what-stage-0-found).
