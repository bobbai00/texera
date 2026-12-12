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

"""Runs builds that the computing-unit manager asks for, where it cannot start a Job.

On Kubernetes each build is a Job of its own. On Docker the manager has no Docker
client, so this service runs beside it and makes the builds it is sent, a few at a
time, each in a process of its own (build.py). It keeps what it knows in memory: a
build it does not know, after a restart, is one the manager asks for again.

    POST   /builds        {"id": ..., "spec": {...}}  queues a build; 202, or 200 if known
    GET    /builds/{id}   its state: QUEUED, RUNNING, SUCCEEDED or FAILED; 404 if unknown
    DELETE /builds/{id}   forgets it, stopping it if it runs
    GET    /healthz       200
"""

from __future__ import annotations

import json
import os
import queue
import re
import subprocess
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from build import ERROR_MARKER, RESULT_MARKER

_ID = re.compile(r"[A-Za-z0-9._-]{1,128}")
_LOG_LINES = 200
_BUILD = Path(__file__).with_name("build.py")


class Builds:
    """The builds this service knows, by id, and the workers that make them."""

    def __init__(self, workers: int) -> None:
        self._lock = threading.Lock()
        self._builds: dict[str, dict] = {}
        self._processes: dict[str, subprocess.Popen] = {}
        self._queue: queue.Queue[str] = queue.Queue()
        for n in range(workers):
            threading.Thread(target=self._work, name=f"builder-{n}", daemon=True).start()

    def submit(self, build_id: str, spec: dict) -> bool:
        """Queues a build; False when one of this id is known already."""
        with self._lock:
            if build_id in self._builds:
                return False
            self._builds[build_id] = {"state": "QUEUED", "spec": spec, "log": []}
        self._queue.put(build_id)
        return True

    def view(self, build_id: str) -> dict | None:
        with self._lock:
            build = self._builds.get(build_id)
            if build is None:
                return None
            shown = {k: v for k, v in build.items() if k not in ("spec", "log")}
            shown["log"] = "\n".join(build["log"][-_LOG_LINES:])
            return shown

    def forget(self, build_id: str) -> bool:
        with self._lock:
            known = self._builds.pop(build_id, None) is not None
            process = self._processes.pop(build_id, None)
        if process is not None:
            process.kill()
        return known

    def _work(self) -> None:
        while True:
            build_id = self._queue.get()
            with self._lock:
                build = self._builds.get(build_id)
                if build is None:
                    continue
                build["state"] = "RUNNING"
                spec = json.dumps(build["spec"])
            try:
                self._run(build_id, spec)
            except Exception as e:  # noqa: BLE001 - a worker must outlive any build
                self._finish(build_id, {"state": "FAILED", "error": f"The builder failed: {e}"})

    def _run(self, build_id: str, spec: str) -> None:
        process = subprocess.Popen(
            [sys.executable, str(_BUILD)],
            env={**os.environ, "TEXERA_BUILD_SPEC": spec},
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
        )
        with self._lock:
            if build_id not in self._builds:
                process.kill()
                return
            self._processes[build_id] = process
        outcome = {"state": "FAILED", "error": "The build stopped before it said how it went."}
        for line in process.stdout:
            line = line.rstrip("\n")
            if line.startswith(RESULT_MARKER):
                outcome = {"state": "SUCCEEDED", "result": json.loads(line[len(RESULT_MARKER) :])}
            elif line.startswith(ERROR_MARKER):
                outcome = {"state": "FAILED", "error": json.loads(line[len(ERROR_MARKER) :])}
            with self._lock:
                if build_id in self._builds:
                    self._builds[build_id]["log"].append(line)
        process.wait()
        self._finish(build_id, outcome)

    def _finish(self, build_id: str, outcome: dict) -> None:
        with self._lock:
            self._processes.pop(build_id, None)
            build = self._builds.get(build_id)
            if build is not None:
                build.update(outcome)


def handler_for(builds: Builds) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def _answer(self, status: HTTPStatus, body: dict | None = None) -> None:
            data = json.dumps(body if body is not None else {}).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _build_id(self) -> str | None:
            parts = self.path.split("?", 1)[0].strip("/").split("/")
            if len(parts) == 2 and parts[0] == "builds" and _ID.fullmatch(parts[1]):
                return parts[1]
            return None

        # do_GET and its kin are the names http.server calls.
        def do_GET(self) -> None:
            if self.path == "/healthz":
                return self._answer(HTTPStatus.OK, {"status": "ok"})
            build_id = self._build_id()
            view = builds.view(build_id) if build_id else None
            if view is None:
                return self._answer(HTTPStatus.NOT_FOUND, {"error": "No such build."})
            self._answer(HTTPStatus.OK, view)

        def do_POST(self) -> None:
            if self.path != "/builds":
                return self._answer(HTTPStatus.NOT_FOUND, {"error": "No such route."})
            try:
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length))
                build_id, spec = body["id"], body["spec"]
                if not isinstance(build_id, str) or not _ID.fullmatch(build_id):
                    raise ValueError("id")
                if not isinstance(spec, dict):
                    raise TypeError("spec")
            except (ValueError, KeyError, TypeError):
                return self._answer(HTTPStatus.BAD_REQUEST, {"error": "Send an id and a spec."})
            created = builds.submit(build_id, spec)
            self._answer(HTTPStatus.ACCEPTED if created else HTTPStatus.OK, builds.view(build_id))

        def do_DELETE(self) -> None:
            build_id = self._build_id()
            if build_id is None or not builds.forget(build_id):
                return self._answer(HTTPStatus.NOT_FOUND, {"error": "No such build."})
            self._answer(HTTPStatus.OK, {})

        def log_message(self, format: str, *args) -> None:
            # Polling is constant; only what changes something is worth a line.
            if self.command != "GET":
                super().log_message(format, *args)

    return Handler


def main() -> None:
    port = int(os.environ.get("TEXERA_BUILDER_PORT", "8090"))
    workers = int(os.environ.get("TEXERA_BUILDER_CONCURRENCY", "2"))
    server = ThreadingHTTPServer(("0.0.0.0", port), handler_for(Builds(workers)))
    print(f"Environment builder on port {port}, {workers} build(s) at a time.", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
