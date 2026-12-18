#!/usr/bin/env python3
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

"""Part 2 of the file-layer benchmark: runs each measurement in new unit containers and appends
one JSON line per run to $BENCH_HOME/results/part2/runs.jsonl.

    part2.py setup                          probe repositories in LakeFS, versions in JuiceFS
                                            and SeaweedFS (needs Part 1's versions.json)
    part2.py run <scenario> <candidate>... [--repeat N] [--restart kill|upgrade]
    part2.py together <candidate>... [--units 10] [--repeat N]
    part2.py all                            every scenario, with the repeats in MATRIX
    part2.py setup-hash                     the environment with hash-checked bytecode, in LakeFS

Needs the stack (stack.sh up), the file service (fileservice.sh start) and the unit image."""

import argparse
import base64
import concurrent.futures as futures
import hashlib
import hmac
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))


def load_settings():
    out = subprocess.run(
        ["bash", "-c", f"set -a; source '{HERE}/bench.env'; env -0"],
        capture_output=True,
        check=True,
    ).stdout
    return dict(line.split("=", 1) for line in out.decode().split("\0") if "=" in line)


S = load_settings()
HOME = S["BENCH_HOME"]
RESULTS = os.path.join(HOME, "results", "part2")
VERSIONS_FILE = os.path.join(HOME, "results", "part1", "versions.json")
LAKEFS = S["LAKEFS_ENDPOINT"]
LAKEFS_AUTH = (
    "Basic "
    + base64.b64encode(f"{S['LAKEFS_KEY']}:{S['LAKEFS_SECRET']}".encode()).decode()
)
JFS_META = (
    f"postgres://{S['PG_USER']}:{S['PG_PASSWORD']}@127.0.0.1:{S['PG_PORT']}/juicefs"
    "?sslmode=disable"
)
SERVERS = ["vfb-pg", "vfb-rustfs", "vfb-lakefs", "vfb-seaweedfs"]


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def jwt(uid):
    """A token for the benchmark's user, signed as Texera's JwtAuth signs one."""
    header = b64url(json.dumps({"alg": "HS256", "typ": "JWT"}).encode())
    claims = b64url(
        json.dumps(
            {
                "sub": "bench",
                "userId": uid,
                "email": "bench@example.com",
                "role": "ADMIN",
                "exp": int(time.time()) + 7 * 86400,
            }
        ).encode()
    )
    signature = hmac.new(
        S["JWT_SECRET"].encode(), f"{header}.{claims}".encode(), hashlib.sha256
    )
    return f"{header}.{claims}.{b64url(signature.digest())}"


def lakefs(method, path, body=None, data=None, content_type="application/json"):
    request = urllib.request.Request(
        f"{LAKEFS}/api/v1{path}",
        method=method,
        data=json.dumps(body).encode() if body is not None else data,
        headers={"Authorization": LAKEFS_AUTH, "Content-Type": content_type},
    )
    with urllib.request.urlopen(request) as response:
        raw = response.read()
        return json.loads(raw) if raw else None


def lakefs_upload(repo, path, data):
    """Uploads through LakeFS's API, as Texera's dataset upload would: bytes only."""
    boundary = uuid.uuid4().hex
    body = (
        (
            f'--{boundary}\r\nContent-Disposition: form-data; name="content"; filename="f"\r\n'
            f"Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        + data
        + f"\r\n--{boundary}--\r\n".encode()
    )
    lakefs(
        "POST",
        f"/repositories/{repo}/branches/main/objects?path={urllib.parse.quote(path)}",
        data=body,
        content_type=f"multipart/form-data; boundary={boundary}",
    )


def new_repo(name, files):
    try:
        lakefs("DELETE", f"/repositories/{name}")
    except urllib.error.HTTPError:
        pass
    # LakeFS refuses a namespace that a deleted repository used, so each repository gets a new one.
    namespace = f"s3://{S['LAKEFS_BUCKET']}/{name}-{uuid.uuid4().hex[:8]}"
    lakefs(
        "POST",
        "/repositories",
        {"name": name, "default_branch": "main", "storage_namespace": namespace},
    )
    for path, data in files.items():
        lakefs_upload(name, path, data)
    return lakefs(
        "POST", f"/repositories/{name}/branches/main/commits", {"message": "v1"}
    )["id"]


def probe_archive():
    """The probe tree as a zstd tar, made by the unit image's tar so it holds the same entries."""
    script = (
        "set -e; mkdir -p /w/probe && cd /w/probe && echo a > a.txt && "
        "touch -d @1700000000 a.txt && ln a.txt a-hard.txt && ln -s a.txt link-to-a.txt && "
        "printf '#!/bin/sh\\necho ok\\n' > run.sh && chmod 755 run.sh && "
        "tar --zstd -cf - -C /w probe"
    )
    return subprocess.run(
        ["docker", "run", "--rm", S["UNIT_IMAGE"], "bash", "-c", script],
        capture_output=True,
        check=True,
    ).stdout


def register(names, uid):
    values = ",".join(
        f"({uid}, '{n}', '{n}', false, 'file-layer benchmark')" for n in names
    )
    sql = (
        "insert into texera_db.dataset(owner_uid, name, repository_name, is_public, description) "
        f"values {values} on conflict (owner_uid, name) do nothing"
    )
    subprocess.run(
        [
            "docker",
            "exec",
            "vfb-pg",
            "psql",
            "-q",
            "-U",
            S["PG_USER"],
            "-h",
            "127.0.0.1",
            "-p",
            S["PG_PORT"],
            "-d",
            "texera_db",
            "-c",
            sql,
        ],
        check=True,
    )


def unit_env(versions, extra=None):
    env = {
        "VERSIONS": json.dumps(versions),
        "LAKEFS_ENDPOINT": LAKEFS,
        "LAKEFS_KEY": S["LAKEFS_KEY"],
        "LAKEFS_SECRET": S["LAKEFS_SECRET"],
        "FILE_SERVICE": f"http://127.0.0.1:{S['FILE_SERVICE_PORT']}",
        "JWT": jwt(versions["uid"]),
        "JFS_META": JFS_META,
        "SW_FILER": f"127.0.0.1:{S['SW_FILER_PORT']}.{S['SW_FILER_GRPC']}",
        "JFS_BUCKET_URL": f"{S['S3_ENDPOINT']}/{S['JUICEFS_BUCKET']}",
        "MINIO_REGION": S["S3_REGION"],
        "S3_KEY": S["S3_KEY"],
        "S3_SECRET": S["S3_SECRET"],
    }
    env.update(extra or {})
    return env


def docker_unit(args, env, name, detach=False):
    command = [
        "docker",
        "run",
        "--init",
        "--network",
        "host",
        "--privileged",
        "--device",
        "/dev/fuse",
        "--name",
        name,
        "-v",
        f"{HERE}/unit:/bench:ro",
        "-v",
        f"{HOME}/data:/data:ro",
        "-w",
        "/bench",
    ]
    for key, value in env.items():
        command += ["-e", f"{key}={value}"]
    command += [S["UNIT_IMAGE"], "python3"] + args
    if detach:
        return subprocess.Popen(
            command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True
        )
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=1800)
    except subprocess.TimeoutExpired as e:
        done = subprocess.CompletedProcess(
            command, -1, e.stdout or "", f"timed out\n{e.stderr or ''}"
        )
    subprocess.run(["docker", "rm", "-f", name], capture_output=True)
    return done


def last_json(text):
    for line in reversed(text.strip().splitlines()):
        if line.startswith("{"):
            return json.loads(line)
    return {"ok": False, "error": text[-2000:]}


EXTRA_VERSIONS = os.path.join(RESULTS, "extra-versions.json")


def versions():
    """Part 1's versions, with the ones this part adds to LakeFS."""
    with open(VERSIONS_FILE) as f:
        v = json.load(f)
    if os.path.exists(EXTRA_VERSIONS):
        with open(EXTRA_VERSIONS) as f:
            v["lakefs"].update(json.load(f))
    return v


def add_versions(entries):
    extra = {}
    if os.path.exists(EXTRA_VERSIONS):
        with open(EXTRA_VERSIONS) as f:
            extra = json.load(f)
    extra.update(entries)
    with open(EXTRA_VERSIONS, "w") as f:
        json.dump(extra, f, indent=2)


def save(record):
    os.makedirs(RESULTS, exist_ok=True)
    record["at"] = time.strftime("%Y-%m-%dT%H:%M:%S")
    with open(os.path.join(RESULTS, "runs.jsonl"), "a") as f:
        f.write(json.dumps(record) + "\n")
    print(json.dumps(record), flush=True)


def setup():
    os.makedirs(RESULTS, exist_ok=True)
    with open(VERSIONS_FILE) as f:
        v = json.load(f)
    probe_files = {
        "a.txt": b"a\n",
        "a-hard.txt": b"a\n",
        "link-to-a.txt": b"a\n",
        "run.sh": b"#!/bin/sh\necho ok\n",
    }
    probes = {
        "probe": {"repo": "probe", "v1": new_repo("probe", probe_files)},
        "probe-archive": {
            "repo": "probe-archive",
            "v1": new_repo("probe-archive", {"probe.tar.zst": probe_archive()}),
        },
    }
    add_versions(probes)
    register(["probe", "probe-archive"], v["uid"])
    for fs in ("juicefs", "seaweedfs"):
        done = docker_unit(
            ["/bench/publish.py", fs], unit_env(versions()), f"vfb-publish-{fs}"
        )
        save(
            {
                "scenario": "publish",
                "candidate": fs,
                **last_json(done.stdout + done.stderr),
            }
        )


def setup_hash():
    """The Default environment with bytecode that does not check its sources' file times
    (compileall's unchecked-hash), as a LakeFS version: whether a mount that loses file times
    still makes Python recompile every module."""
    subprocess.run(
        [
            "docker",
            "run",
            "--rm",
            "-v",
            f"{HOME}/data:/data",
            S["UNIT_IMAGE"],
            "bash",
            "-euc",
            "rm -rf /data/env-hash && cp -a /data/env-default /data/env-hash && "
            "/data/env-hash/bin/python -m compileall -q -f -j 0 --invalidation-mode unchecked-hash "
            "/data/env-hash/lib/python3.12/site-packages",
        ],
        check=True,
    )
    root = os.path.join(HOME, "data", "env-hash")
    files = []
    for folder, _, names in os.walk(root):
        for name in names:
            path = os.path.join(folder, name)
            if os.path.isfile(path) and not os.path.islink(path):
                files.append(os.path.relpath(path, root))
    repo = "env-hash"
    try:
        lakefs("DELETE", f"/repositories/{repo}")
    except urllib.error.HTTPError:
        pass
    namespace = f"s3://{S['LAKEFS_BUCKET']}/{repo}-{uuid.uuid4().hex[:8]}"
    lakefs(
        "POST",
        "/repositories",
        {"name": repo, "default_branch": "main", "storage_namespace": namespace},
    )

    def upload(rel):
        with open(os.path.join(root, rel), "rb") as f:
            lakefs_upload(repo, rel, f.read())

    with futures.ThreadPoolExecutor(32) as pool:
        list(pool.map(upload, files))
    commit = lakefs(
        "POST", f"/repositories/{repo}/branches/main/commits", {"message": "v1"}
    )["id"]
    add_versions({repo: {"repo": repo, "v1": commit}})
    with open(VERSIONS_FILE) as f:
        register([repo], json.load(f)["uid"])
    print(json.dumps({"repo": repo, "v1": commit, "files": len(files)}), flush=True)


def run(scenario, candidates, repeat, restart):
    v = versions()
    for i in range(repeat):
        for candidate in candidates:
            extra = {"RESTART": restart} if restart else {}
            done = docker_unit(
                ["/bench/unit_bench.py", scenario, candidate],
                unit_env(v, extra),
                f"vfb-unit-{scenario}-{candidate}",
            )
            result = last_json(done.stdout)
            if not result.get("ok"):
                result["stderr"] = done.stderr[-1500:]
            save({"repeat": i + 1, **result})


def cpu_seconds(pids):
    """CPU time used so far by the servers: each container's cgroup, and the file service."""
    usage = {}
    for name in SERVERS:
        cid = subprocess.run(
            ["docker", "inspect", "-f", "{{.Id}}", name], capture_output=True, text=True
        ).stdout.strip()
        with open(f"/sys/fs/cgroup/system.slice/docker-{cid}.scope/cpu.stat") as f:
            usage[name] = int(f.readline().split()[1]) / 1e6
    for name, pid in pids.items():
        with open(f"/proc/{pid}/stat") as f:
            fields = f.read().rsplit(")", 1)[1].split()
        usage[name] = (int(fields[11]) + int(fields[12])) / os.sysconf("SC_CLK_TCK")
    return usage


def wait_quiet(pids, limit=60):
    """Waits until the servers are idle: RustFS finishes deferred work for a while after a run,
    which would count against the next one."""
    deadline = time.time() + limit
    previous = cpu_seconds(pids)
    while time.time() < deadline:
        time.sleep(2)
        current = cpu_seconds(pids)
        if sum(current[k] - previous[k] for k in current) < 0.2:
            return
        previous = current


def together(candidates, units, repeat):
    v = versions()
    with open(os.path.join(HOME, "file-service.pid")) as f:
        pids = {"file-service": int(f.read().strip())}
    for i in range(repeat):
        for candidate in candidates:
            wait_quiet(pids)
            start_at = time.time() + 8
            before = cpu_seconds(pids)
            running = [
                docker_unit(
                    ["/bench/unit_bench.py", "together", candidate],
                    unit_env(v, {"START_AT": str(start_at)}),
                    f"vfb-unit-together-{u}",
                    detach=True,
                )
                for u in range(units)
            ]
            outputs = [p.communicate() for p in running]
            after = cpu_seconds(pids)
            for u in range(units):
                subprocess.run(
                    ["docker", "rm", "-f", f"vfb-unit-together-{u}"],
                    capture_output=True,
                )
            results = [last_json(out) for out, _ in outputs]
            ok = [r for r in results if r.get("ok")]
            ready = sorted(r["ready_at"] - r["start_at"] for r in ok)
            save(
                {
                    "scenario": "together",
                    "candidate": candidate,
                    "repeat": i + 1,
                    "units": units,
                    "ok": len(ok) == units,
                    "failed": units - len(ok),
                    "all_ready_s": ready[-1] if ready else None,
                    "median_ready_s": ready[len(ready) // 2] if ready else None,
                    "server_cpu_s": {k: round(after[k] - before[k], 2) for k in after},
                    "errors": [r.get("error") for r in results if not r.get("ok")][:2],
                }
            )


# The whole of Part 2: (scenario, candidates, repeats, how a restart is made).
MATRIX = [
    (
        "start",
        [
            "copy-files",
            "copy-archive",
            "geesefs",
            "geesefs-cache",
            "juicefs",
            "seaweedfs",
        ],
        5,
        None,
    ),
    ("walk", ["copy-archive", "geesefs", "juicefs", "seaweedfs"], 5, None),
    ("read-large", ["copy-files", "geesefs", "juicefs", "seaweedfs"], 5, None),
    ("random-read", ["geesefs", "juicefs", "seaweedfs"], 3, None),
    ("dataset", ["copy-files", "geesefs", "juicefs", "seaweedfs"], 3, None),
    (
        "posix",
        ["copy-files", "copy-archive", "geesefs", "juicefs", "seaweedfs"],
        1,
        None,
    ),
    ("restart", ["geesefs", "juicefs", "seaweedfs"], 3, "kill"),
    ("restart", ["juicefs", "seaweedfs"], 3, "upgrade"),
]
TOGETHER = (["copy-files", "copy-archive", "geesefs", "juicefs", "seaweedfs"], 10, 3)


def run_all():
    for scenario, candidates, repeat, restart in MATRIX:
        run(scenario, candidates, repeat, restart)
    candidates, units, repeat = TOGETHER
    together(candidates, units, repeat)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("command")
    parser.add_argument("args", nargs="*")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--units", type=int, default=10)
    parser.add_argument("--restart", default=None)
    a = parser.parse_args()
    if a.command == "setup":
        setup()
    elif a.command == "setup-hash":
        setup_hash()
    elif a.command == "run":
        run(a.args[0], a.args[1:], a.repeat, a.restart)
    elif a.command == "together":
        together(a.args, a.units, a.repeat)
    elif a.command == "all":
        run_all()
    else:
        sys.exit(f"unknown command {a.command}")


if __name__ == "__main__":
    main()
