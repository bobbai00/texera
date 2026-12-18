# Licensed to the Apache Software Foundation (ASF) under one
# or more contributor license agreements.  See the NOTICE file
# distributed with this work for additional information
# regarding copyright ownership.  The ASF licenses this file
# to you under the Apache License, Version 2.0 (the
# "License"); you may not use this file except in compliance
# with the License.  You may obtain a copy of the License at
#
#   http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing,
# software distributed under the License is distributed on an
# "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
# KIND, either express or implied.  See the License for the
# specific language governing permissions and limitations
# under the License.

"""Writes the benchmark's versions into JuiceFS or SeaweedFS through a read-write mount, as the
service that publishes a version would, and times each. Prints one JSON line.

    publish.py juicefs|seaweedfs

The environment, the model and the dataset come from /data; the probe tree is made here."""

import concurrent.futures as futures
import json
import os
import shutil
import subprocess
import sys
import time

from unit_bench import JFS_META, SW_FILER, FS_PATHS, LOG, mounted, wait_mounted

WRITERS = 16
TARGET = "/mnt/w"


def copy_tree(src, dst):
    """Copies a tree with what it holds: one thread makes the folders, the files of each folder
    go to one of 16 writers, then links; times and modes are kept."""
    folders, files_by_folder, links = [], {}, []
    for folder, subfolders, names in os.walk(src):
        rel = os.path.relpath(folder, src)
        folders.append(rel)
        for name in subfolders + names:
            path = os.path.join(folder, name)
            if os.path.islink(path):
                links.append(os.path.join(rel, name))
            elif os.path.isfile(path):
                files_by_folder.setdefault(rel, []).append(name)
    for rel in folders:
        os.makedirs(os.path.join(dst, rel), exist_ok=True)

    def write_folder(rel):
        for name in files_by_folder[rel]:
            shutil.copy2(os.path.join(src, rel, name), os.path.join(dst, rel, name))
        return len(files_by_folder[rel])

    with futures.ThreadPoolExecutor(WRITERS) as pool:
        copied = sum(pool.map(write_folder, list(files_by_folder)))
    for rel in links:
        os.symlink(os.readlink(os.path.join(src, rel)), os.path.join(dst, rel))
    for rel in reversed(folders):
        shutil.copystat(os.path.join(src, rel), os.path.join(dst, rel))
    return copied, len(links)


def make_probe(dst):
    """The tree of the POSIX checks: a file whose time is set, a hard link made after that, a
    symbolic link and an executable script."""
    os.makedirs(dst, exist_ok=True)
    a = os.path.join(dst, "a.txt")
    with open(a, "w") as f:
        f.write("a\n")
    os.utime(a, (1_700_000_000, 1_700_000_000))
    os.link(a, os.path.join(dst, "a-hard.txt"))
    os.symlink("a.txt", os.path.join(dst, "link-to-a.txt"))
    script = os.path.join(dst, "run.sh")
    with open(script, "w") as f:
        f.write("#!/bin/sh\necho ok\n")
    os.chmod(script, 0o755)


def mount_writable(fs):
    os.makedirs(TARGET, exist_ok=True)
    if fs == "juicefs":
        status = subprocess.run(["juicefs", "status", JFS_META], stdout=LOG, stderr=LOG)
        if status.returncode != 0:
            subprocess.run(
                [
                    "juicefs",
                    "format",
                    "--storage",
                    "minio",
                    "--bucket",
                    os.environ["JFS_BUCKET_URL"],
                    "--access-key",
                    os.environ["S3_KEY"],
                    "--secret-key",
                    os.environ["S3_SECRET"],
                    "--trash-days",
                    "0",
                    JFS_META,
                    "texera-bench",
                ],
                check=True,
                stdout=LOG,
                stderr=LOG,
            )
        subprocess.run(
            [
                "juicefs",
                "mount",
                "-d",
                "--no-usage-report",
                "--log",
                "/tmp/juicefs-w.log",
                JFS_META,
                TARGET,
            ],
            check=True,
            stdout=LOG,
            stderr=LOG,
        )
    else:
        subprocess.Popen(
            ["weed", "mount", f"-filer={SW_FILER}", f"-dir={TARGET}"],
            stdout=LOG,
            stderr=LOG,
            start_new_session=True,
        )
    wait_mounted(TARGET)


def main(fs):
    mount_writable(fs)
    result = {"fs": fs, "ok": True}
    paths = {kind: os.path.join(TARGET, rel) for kind, rel in FS_PATHS.items()}
    for kind in ("env", "model", "dataset", "probe"):
        if os.path.exists(paths[kind]):
            shutil.rmtree(paths[kind])
    start = time.perf_counter()
    files, links = copy_tree("/data/env-default", paths["env"])
    result.update(env_s=time.perf_counter() - start, env_files=files, env_links=links)
    start = time.perf_counter()
    os.makedirs(paths["model"], exist_ok=True)
    shutil.copy2(
        "/data/model/model.safetensors",
        os.path.join(paths["model"], "model.safetensors"),
    )
    result["model_s"] = time.perf_counter() - start
    start = time.perf_counter()
    files, _ = copy_tree("/data/dataset-images", paths["dataset"])
    result.update(dataset_s=time.perf_counter() - start, dataset_files=files)
    make_probe(paths["probe"])
    subprocess.run(["sync"])
    subprocess.run(["umount", TARGET], stdout=LOG, stderr=LOG)
    for _ in range(1000):
        if not mounted(TARGET):
            break
        time.sleep(0.01)
    print(json.dumps(result), flush=True)


if __name__ == "__main__":
    main(sys.argv[1])
