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

"""Part 2 of the file-layer benchmark, run inside a container that stands for a unit's machine.

    unit_bench.py <scenario> <candidate>

prints one JSON line of measurements. Candidates:

    copy-files     download every file of the version through presigned links (16 threads)
    copy-archive   download the version as one archive and unpack it (environment only)
    geesefs        main's mounter: GeeseFS v0.43.8 through the file service's S3 proxy and LakeFS
    geesefs-cache  the same with GeeseFS's disk cache, which main's mounter turns on with CACHE_ROOT
    juicefs        JuiceFS 1.4.2, metadata in PostgreSQL, data in RustFS, read-only mount
    seaweedfs      SeaweedFS 4.58, `weed mount -readOnly`

Everything a scenario mounts or copies starts empty, except /cache, which stands for the
machine's disk and is kept between the containers of one machine.
"""

import base64
import concurrent.futures as futures
import http.client
import json
import os
import random
import signal
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request

ENV = os.environ
VERSIONS = json.loads(ENV.get("VERSIONS", "{}"))
LAKEFS = ENV.get("LAKEFS_ENDPOINT", "")
LAKEFS_AUTH = (
    "Basic "
    + base64.b64encode(
        f"{ENV.get('LAKEFS_KEY', '')}:{ENV.get('LAKEFS_SECRET', '')}".encode()
    ).decode()
)
FILE_SERVICE = ENV.get("FILE_SERVICE", "")
JWT = ENV.get("JWT", "")
JFS_META = ENV.get("JFS_META", "")
SW_FILER = ENV.get("SW_FILER", "")
SYSTEM_PYTHON = "/usr/bin/python3.12"
PROBE = "/bench/udf_ready.py"
SITE = "lib/python3.12/site-packages"
THREADS = 16
LOG = open("/tmp/unit_bench.log", "a")

MOUNTS = ("geesefs", "geesefs-cache", "geesefs-hash", "juicefs", "seaweedfs")
# Where JuiceFS and SeaweedFS hold each kind of resource; LakeFS holds each in a repository.
FS_PATHS = {
    "env": "envs/default/v1",
    "model": "models/large/v1",
    "dataset": "datasets/images/v1",
    "probe": "probe",
}
MODEL_FILE = "model.safetensors"


def now():
    return time.perf_counter()


def emit(result):
    print(json.dumps(result), flush=True)


# --------------------------------------------------------------------------------------------
# LakeFS and presigned links
# --------------------------------------------------------------------------------------------


def lakefs_get(path, params):
    url = f"{LAKEFS}/api/v1{path}?{urllib.parse.urlencode(params)}"
    request = urllib.request.Request(url, headers={"Authorization": LAKEFS_AUTH})
    with urllib.request.urlopen(request) as response:
        return json.load(response)


def lakefs_list(repo, ref):
    """Every object of a version, with a presigned link to each: LakeFS lists 1,000 at a time."""
    objects, after = [], ""
    while True:
        page = lakefs_get(
            f"/repositories/{repo}/refs/{ref}/objects/ls",
            {"presign": "true", "amount": 1000, "after": after},
        )
        objects += page["results"]
        if not page["pagination"]["has_more"]:
            return objects
        after = page["pagination"]["next_offset"]


def lakefs_presign(repo, ref, path):
    return lakefs_get(
        f"/repositories/{repo}/refs/{ref}/objects/stat",
        {"path": path, "presign": "true"},
    )["physical_address"]


_connections = threading.local()


def _response(parts, fresh):
    connection = getattr(_connections, "conn", None)
    if fresh or connection is None or _connections.netloc != parts.netloc:
        if connection is not None:
            connection.close()
        connection = http.client.HTTPConnection(parts.hostname, parts.port, timeout=120)
        _connections.conn, _connections.netloc = connection, parts.netloc
    connection.request("GET", parts.path + ("?" + parts.query if parts.query else ""))
    return connection.getresponse()


def fetch(url, sink=None):
    """GETs a URL on a kept-alive connection of this thread; writes the body to `sink`."""
    parts = urllib.parse.urlsplit(url)
    try:
        response = _response(parts, fresh=False)
    except (http.client.HTTPException, ConnectionError):
        # The server closed the kept-alive connection: open a new one, once.
        response = _response(parts, fresh=True)
    if response.status != 200:
        response.read()
        raise RuntimeError(f"GET {parts.path}: {response.status}")
    total = 0
    while True:
        chunk = response.read(1 << 20)
        if not chunk:
            return total
        total += len(chunk)
        if sink:
            sink.write(chunk)


def download(url, dest):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    with open(dest, "wb") as sink:
        return fetch(url, sink)


def copy_files(repo, ref, dest):
    """Downloads every file of a version into `dest`; returns (files, bytes)."""
    objects = lakefs_list(repo, ref)
    with futures.ThreadPoolExecutor(THREADS) as pool:
        sizes = list(
            pool.map(
                lambda o: download(
                    o["physical_address"], os.path.join(dest, o["path"])
                ),
                objects,
            )
        )
    return len(objects), sum(sizes)


def copy_archive(repo, ref, path, dest):
    """Downloads one archive and unpacks it into `dest` while it arrives."""
    os.makedirs(dest, exist_ok=True)
    unpack = subprocess.Popen(
        ["tar", "--zstd", "-x", "-C", dest], stdin=subprocess.PIPE
    )
    size = fetch(lakefs_presign(repo, ref, path), unpack.stdin)
    unpack.stdin.close()
    if unpack.wait() != 0:
        raise RuntimeError("tar failed")
    return size


# --------------------------------------------------------------------------------------------
# Mounts
# --------------------------------------------------------------------------------------------


def mounted(target):
    with open("/proc/mounts") as mounts:
        return any(line.split()[1] == target for line in mounts)


def wait_mounted(target, timeout=60):
    deadline = time.time() + timeout
    while not mounted(target):
        if time.time() > deadline:
            raise RuntimeError(f"{target} did not mount")
        time.sleep(0.01)


def geesefs_command(repo, commit, target, cache):
    # The flags of bin/mounter/mounter.py on main.
    command = [
        "geesefs",
        "--endpoint",
        FILE_SERVICE,
        "--memory-limit",
        "512",
        "-o",
        "ro,allow_other",
    ]
    if cache:
        command += ["--cache", cache]
    return command + [f"{repo}:{commit}", target]


def geesefs_env():
    return dict(ENV, AWS_ACCESS_KEY_ID=JWT, AWS_SECRET_ACCESS_KEY="texera-jwt-mount")


def lakefs_entry(candidate, kind):
    """The LakeFS version a candidate reads for `kind`: the "-hash" candidates read the
    environment whose bytecode does not check its sources' file times."""
    return "env-hash" if candidate.endswith("-hash") and kind == "env" else kind


def mount_geesefs(kind, target, cache):
    version = VERSIONS["lakefs"][kind]
    repo, commit = version["repo"], version["v1"]
    if cache:
        cache = os.path.join("/cache/geesefs", repo, commit)
        os.makedirs(cache, exist_ok=True)
    os.makedirs(target, exist_ok=True)
    done = subprocess.run(
        geesefs_command(repo, commit, target, cache),
        env=geesefs_env(),
        stdout=LOG,
        stderr=LOG,
    )
    if done.returncode != 0:
        raise RuntimeError(f"geesefs exited {done.returncode}")
    wait_mounted(target)


def juicefs_command(target):
    return [
        "juicefs",
        "mount",
        "-d",
        "--no-usage-report",
        "--read-only",
        "-o",
        "ro",
        "--cache-dir",
        "/cache/juicefs",
        "--log",
        "/tmp/juicefs.log",
        JFS_META,
        target,
    ]


def mount_juicefs(target):
    os.makedirs(target, exist_ok=True)
    done = subprocess.run(juicefs_command(target), stdout=LOG, stderr=LOG)
    if done.returncode != 0:
        raise RuntimeError(f"juicefs mount exited {done.returncode}")
    wait_mounted(target)


def seaweedfs_command(target):
    # Its disk cache holds 128 MB unless told otherwise; JuiceFS's holds 100 GiB and GeeseFS's
    # has no limit, so it gets room for what a machine reads.
    return [
        "weed",
        "mount",
        f"-filer={SW_FILER}",
        f"-dir={target}",
        "-readOnly",
        "-cacheDir=/cache/seaweedfs",
        "-cacheCapacityMB=10240",
    ]


def mount_seaweedfs(target):
    os.makedirs(target, exist_ok=True)
    os.makedirs("/cache/seaweedfs", exist_ok=True)
    subprocess.Popen(
        seaweedfs_command(target), stdout=LOG, stderr=LOG, start_new_session=True
    )
    wait_mounted(target)


def mount(candidate, kind):
    """Mounts what a unit needs for `kind`; returns the folder that holds it."""
    if candidate.startswith("geesefs"):
        target = f"/mnt/{kind}"
        mount_geesefs(
            lakefs_entry(candidate, kind), target, candidate == "geesefs-cache"
        )
        return target
    target = "/fs"
    if not mounted(target):
        if candidate == "juicefs":
            mount_juicefs(target)
        else:
            mount_seaweedfs(target)
    return os.path.join(target, FS_PATHS[kind])


def pids_of(name):
    """Live processes with this command name; a zombie does not count."""
    pids = []
    for entry in os.listdir("/proc"):
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/stat") as f:
                text = f.read()
        except OSError:
            continue
        comm, state = (
            text[text.index("(") + 1 : text.rindex(")")],
            text.rsplit(")", 1)[1].split()[0],
        )
        if comm == name and state != "Z":
            pids.append(int(entry))
    return sorted(pids)


def alive(pid):
    try:
        with open(f"/proc/{pid}/stat") as f:
            return f.read().rsplit(")", 1)[1].split()[0] != "Z"
    except OSError:
        return False


def unmount(path):
    target = path if mounted(path) else "/fs"
    subprocess.run(["umount", target], stdout=LOG, stderr=LOG)
    for _ in range(500):
        if not mounted(target):
            break
        time.sleep(0.01)
    # Wait for the client to exit, so that the next mount starts a new one.
    for name in ("geesefs", "juicefs", "weed"):
        for _ in range(500):
            if not pids_of(name):
                break
            time.sleep(0.01)


def prepare(candidate, kind):
    """Makes `kind` readable on this machine: a mount, or a copy on the local disk."""
    if candidate in MOUNTS:
        return mount(candidate, kind)
    if candidate == "copy-archive":
        archives = {
            "env": ("archive", "env-default.tar.zst"),
            "probe": ("probe-archive", "probe.tar.zst"),
        }
        if kind not in archives:
            raise ValueError(f"no archive of {kind}")
        entry, name = archives[kind]
        version = VERSIONS["lakefs"][entry]
        copy_archive(version["repo"], version["v1"], name, "/local")
        return f"/local/{kind}"
    version = VERSIONS["lakefs"][lakefs_entry(candidate, kind)]
    dest = f"/local/{kind}"
    copy_files(version["repo"], version["v1"], dest)
    return dest


def has_venv(candidate):
    """GeeseFS and a file-by-file copy lose the venv's symbolic links (bin/python)."""
    return candidate in ("copy-archive", "juicefs", "seaweedfs")


# --------------------------------------------------------------------------------------------
# Measurements
# --------------------------------------------------------------------------------------------


def run_probe(env_dir, candidate):
    """Starts a new Python as the unit's worker would, until its first UDF has run."""
    if has_venv(candidate):
        command, env = [os.path.join(env_dir, "bin/python"), PROBE], dict(ENV)
    else:
        command = [SYSTEM_PYTHON, PROBE]
        env = dict(ENV, PYTHONPATH=os.path.join(env_dir, SITE))
    start = now()
    done = subprocess.run(command, env=env, capture_output=True, text=True)
    seconds = now() - start
    if done.returncode != 0:
        raise RuntimeError(done.stderr[-3000:])
    return seconds, json.loads(done.stdout.strip().splitlines()[-1])


def scenario_start(candidate):
    """Cold start, a second worker on the same mount, and a new unit on a machine that read it."""
    result = {}
    start = now()
    env_dir = prepare(candidate, "env")
    result["prepare_s"] = now() - start
    python_s, probe = run_probe(env_dir, candidate)
    result.update(python_s=python_s, cold_s=now() - start, modules=probe["modules"])
    result["same_mount_s"] = run_probe(env_dir, candidate)[0]
    if candidate in MOUNTS:
        unmount(env_dir)
        start = now()
        env_dir = prepare(candidate, "env")
        result["warm_prepare_s"] = now() - start
        run_probe(env_dir, candidate)
        result["warm_s"] = now() - start
    else:
        # A copy that the machine keeps: the next unit only starts Python.
        result["warm_s"] = result["same_mount_s"]
    return result


def scenario_together(candidate):
    """One of several units that start at the same moment (START_AT, epoch seconds)."""
    start_at = float(ENV["START_AT"])
    while time.time() < start_at:
        time.sleep(0.001)
    env_dir = prepare(candidate, "env")
    prepared = time.time()
    run_probe(env_dir, candidate)
    return {"prepared_at": prepared, "ready_at": time.time(), "start_at": start_at}


def walk(top):
    entries = 0
    for folder, folders, files in os.walk(top):
        for name in folders + files:
            os.lstat(os.path.join(folder, name))
            entries += 1
    return entries


def scenario_walk(candidate):
    start = now()
    env_dir = prepare(candidate, "env")
    prepared_s = now() - start
    start = now()
    entries = walk(env_dir)
    first = now() - start
    start = now()
    walk(env_dir)
    return {
        "prepare_s": prepared_s,
        "entries": entries,
        "walk_s": first,
        "walk_again_s": now() - start,
    }


def read_sequential(path):
    total, start = 0, now()
    with open(path, "rb", buffering=0) as f:
        buffer = bytearray(1 << 20)
        while True:
            n = f.readinto(buffer)
            if not n:
                break
            total += n
    return total, now() - start


def scenario_read_large(candidate):
    start = now()
    folder = prepare(candidate, "model")
    prepared_s = now() - start
    size, seconds = read_sequential(os.path.join(folder, MODEL_FILE))
    result = {
        "bytes": size,
        "prepare_s": prepared_s,
        "read_s": seconds,
        "mb_per_s": size / 1e6 / seconds,
    }
    if candidate == "copy-files":
        # The copy is the read: the bytes came through a presigned link.
        result["mb_per_s"] = size / 1e6 / prepared_s
    return result


def scenario_random_read(candidate):
    """256 reads of 1 MiB at random places, as when a library loads some tensors of a model."""
    if candidate == "copy-files":
        return {"skipped": "a copy reads the whole file first"}
    folder = prepare(candidate, "model")
    path = os.path.join(folder, MODEL_FILE)
    size = os.path.getsize(path)
    rng = random.Random(7)
    latencies = []
    start = now()
    with open(path, "rb", buffering=0) as f:
        for _ in range(256):
            offset = rng.randrange(0, size - (1 << 20)) // 4096 * 4096
            t = now()
            os.pread(f.fileno(), 1 << 20, offset)
            latencies.append(now() - t)
    seconds = now() - start
    latencies.sort()
    return {
        "read_s": seconds,
        "mb_per_s": 256 * (1 << 20) / 1e6 / seconds,
        "p50_ms": latencies[128] * 1e3,
        "p95_ms": latencies[243] * 1e3,
    }


def scenario_dataset(candidate):
    """Reads every image of the dataset with 16 threads, as a data loader would."""
    start = now()
    folder = prepare(candidate, "dataset")
    prepared_s = now() - start
    if candidate == "copy-files":
        files = sum(len(f) for _, _, f in os.walk(folder))
        size = sum(
            os.path.getsize(os.path.join(d, n))
            for d, _, f in os.walk(folder)
            for n in f
        )
        return {
            "files": files,
            "bytes": size,
            "read_s": prepared_s,
            "files_per_s": files / prepared_s,
            "mb_per_s": size / 1e6 / prepared_s,
        }
    # Listing the folders counts too, as it does in the copy's time.
    start = now()
    paths = [os.path.join(d, n) for d, _, f in os.walk(folder) for n in f]
    with futures.ThreadPoolExecutor(THREADS) as pool:
        sizes = list(pool.map(lambda p: read_sequential(p)[0], paths))
    seconds = now() - start
    return {
        "files": len(paths),
        "bytes": sum(sizes),
        "prepare_s": prepared_s,
        "read_s": seconds,
        "files_per_s": len(paths) / seconds,
        "mb_per_s": sum(sizes) / 1e6 / seconds,
    }


def pyc_source_mtime(pyc):
    with open(pyc, "rb") as f:
        header = f.read(16)
    return int.from_bytes(header[8:12], "little")


def scenario_posix(candidate):
    """What a published tree keeps: links, modes, hard links and times."""
    env_dir = prepare(candidate, "env")
    probe = prepare(candidate, "probe")
    python = os.path.join(env_dir, "bin/python")
    pip = os.path.join(env_dir, "bin/pip")
    source = os.path.join(env_dir, SITE, "pandas/__init__.py")
    pyc = os.path.join(env_dir, SITE, "pandas/__pycache__/__init__.cpython-312.pyc")

    def mode(path):
        try:
            return oct(os.lstat(path).st_mode & 0o777)
        except OSError as e:
            return f"missing ({e.strerror})"

    a, hard = os.path.join(probe, "a.txt"), os.path.join(probe, "a-hard.txt")
    try:
        same_inode = os.stat(a).st_ino == os.stat(hard).st_ino
        links = os.stat(a).st_nlink
    except OSError:
        same_inode, links = False, 0
    try:
        mtime_kept = int(os.stat(a).st_mtime) == 1_700_000_000
    except OSError:
        mtime_kept = False
    try:
        pyc_fresh = pyc_source_mtime(pyc) == int(os.stat(source).st_mtime)
    except OSError:
        pyc_fresh = False
    return {
        "venv_python_is_link": os.path.islink(python),
        "venv_python_runs": subprocess.run(
            [python, "-c", "pass"], capture_output=True
        ).returncode
        == 0
        if os.path.exists(python)
        else False,
        "pip_mode": mode(pip),
        "probe_link_is_link": os.path.islink(os.path.join(probe, "link-to-a.txt")),
        "probe_link_target": os.readlink(os.path.join(probe, "link-to-a.txt"))
        if os.path.islink(os.path.join(probe, "link-to-a.txt"))
        else None,
        "probe_script_mode": mode(os.path.join(probe, "run.sh")),
        "probe_hard_link_same_file": same_inode,
        "probe_link_count": links,
        "probe_mtime_kept": mtime_kept,
        "bytecode_matches_source_time": pyc_fresh,
    }


# --------------------------------------------------------------------------------------------
# A restart of the mount's client under a reader
# --------------------------------------------------------------------------------------------


def scenario_restart(candidate):
    """A UDF keeps a file open and reads it; another opens files; the mount's client restarts.

    RESTART says how: `kill` (the client dies, as when main's mounter restarts and kills every
    GeeseFS it started, and a new mount replaces it), or `upgrade` (the product's own way of
    replacing a running client: JuiceFS's smooth upgrade, a second `weed mount` on the same
    folder).
    """
    how = ENV.get("RESTART", "kill")
    model = prepare(candidate, "model")
    env_dir = prepare(candidate, "env")
    path = os.path.join(model, MODEL_FILE)
    small = [
        os.path.join(env_dir, SITE, name, "__init__.py")
        for name in ("pandas", "numpy", "pyarrow", "loguru", "requests", "urllib3")
    ]
    events = []
    stop = threading.Event()

    def held_reader():
        size = os.path.getsize(path)
        with open(path, "rb", buffering=0) as f:
            offset = 0
            while not stop.is_set():
                try:
                    os.pread(f.fileno(), 1 << 20, offset)
                    events.append(("held", time.time(), True))
                except OSError:
                    events.append(("held", time.time(), False))
                offset = (offset + (1 << 20)) % (size - (1 << 20))
                time.sleep(0.02)

    def opener():
        i = 0
        while not stop.is_set():
            try:
                with open(small[i % len(small)], "rb") as f:
                    f.read()
                events.append(("open", time.time(), True))
            except OSError:
                events.append(("open", time.time(), False))
            i += 1
            time.sleep(0.02)

    # Daemon threads: a read stuck on a dead mount must not keep the process from reporting.
    threads = [
        threading.Thread(target=held_reader, daemon=True),
        threading.Thread(target=opener, daemon=True),
    ]
    for t in threads:
        t.start()
    time.sleep(3)
    restart_at = time.time()
    if candidate.startswith("geesefs"):
        # What main's mounter does: its restart kills GeeseFS; it then finds the dead mount,
        # detaches it and mounts again.
        for pid in pids_of("geesefs"):
            os.kill(pid, signal.SIGKILL)
        time.sleep(1)
        for kind, target in (("model", "/mnt/model"), ("env", "/mnt/env")):
            subprocess.run(["umount", "-l", target], stdout=LOG, stderr=LOG)
            mount_geesefs(kind, target, candidate == "geesefs-cache")
    elif candidate == "juicefs":
        if how == "kill":
            # With -d its mount runs as a supervisor and a worker that it restarts; the worker,
            # the newer process, dies.
            os.kill(pids_of("juicefs")[-1], signal.SIGKILL)
        else:
            # Its smooth upgrade: the same mount command on the same folder takes over.
            subprocess.run(juicefs_command("/fs"), stdout=LOG, stderr=LOG)
    else:
        if how == "kill":
            for pid in pids_of("weed"):
                os.kill(pid, signal.SIGKILL)
            time.sleep(1)
            subprocess.run(["umount", "-l", "/fs"], stdout=LOG, stderr=LOG)
            mount_seaweedfs("/fs")
        else:
            # 4.58's handover: a new `weed mount` on the same folder takes the live mount over
            # through a socket next to the old one's, and the old process leaves by itself.
            old = pids_of("weed")
            subprocess.Popen(
                seaweedfs_command("/fs"), stdout=LOG, stderr=LOG, start_new_session=True
            )
            for _ in range(150):
                if not any(alive(pid) for pid in old):
                    break
                time.sleep(0.1)
            events.append(
                ("old client gone", time.time(), not any(alive(pid) for pid in old))
            )
    time.sleep(15)
    stop.set()
    for t in threads:
        t.join(timeout=30)

    def summary(kind, thread):
        after = [(t, ok) for k, t, ok in events if k == kind and t >= restart_at]
        failures = [t for t, ok in after if not ok]
        successes = [t for t, ok in after if ok]
        last_success_before = max(
            [t for k, t, ok in events if k == kind and ok and t < restart_at],
            default=restart_at,
        )
        first_success_after = min(successes, default=None)
        return {
            "works_after_restart": bool(successes)
            and (not failures or max(failures) < max(successes)),
            "failed_reads": len(failures),
            "gap_s": (first_success_after - last_success_before)
            if first_success_after
            else None,
            "last_reads_ok": bool(after) and after[-1][1],
            # A read still waiting when the run ends: the mount hangs instead of failing.
            "stuck": thread.is_alive(),
        }

    result = {
        "restart": how,
        "held_file": summary("held", threads[0]),
        "new_opens": summary("open", threads[1]),
    }
    gone = [ok for k, _, ok in events if k == "old client gone"]
    if gone:
        result["old_client_gone"] = gone[0]
    return result


SCENARIOS = {
    "start": scenario_start,
    "together": scenario_together,
    "walk": scenario_walk,
    "read-large": scenario_read_large,
    "random-read": scenario_random_read,
    "dataset": scenario_dataset,
    "posix": scenario_posix,
    "restart": scenario_restart,
}


if __name__ == "__main__":
    scenario, candidate = sys.argv[1], sys.argv[2]
    try:
        result = SCENARIOS[scenario](candidate)
        emit({"scenario": scenario, "candidate": candidate, "ok": True, **result})
    except Exception as e:  # noqa: BLE001
        emit(
            {
                "scenario": scenario,
                "candidate": candidate,
                "ok": False,
                "error": str(e)[-2000:],
            }
        )
        sys.exit(1)
