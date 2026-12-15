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

"""Makes one build of a version of a Python environment.

A build holds what its version adds, installed at the path every machine runs it at:
``<root>/<place>``, where its place is under its environment and its version
(``<environment>/<version>/<hardware>-<processor>-<start of its key>``), as it is in
the folder of environments every computing unit mounts at the root. A build holds its
own path, so it is made at it. The build of a version of Default holds Python itself,
installed by uv, and a virtual environment with the packages pyamber runs with. Any
other build holds a virtual environment of Default's Python with the packages its
version adds, and a ``.pth`` file that puts the site-packages of the builds under it,
each at its own place, after its own, so it runs with everything they hold without
holding it again.

What a build installs is resolved against what the builds under it hold, pinned as
constraints, so a package they have is never installed at another version above them.
It is packed as its own folder, the last part of its place, in a tar archive
compressed with zstd, and uploaded to the presigned address it is given: the builder
holds no credentials and mounts nothing.

The build is described by a JSON spec (``TEXERA_BUILD_SPEC``, a file named on the
command line, or standard input). The last line it prints is its outcome:
``TEXERA_BUILD_RESULT=`` and a JSON object, or ``TEXERA_BUILD_ERROR=`` and a JSON
string that says why it failed, in words for the person whose environment it is.
"""

from __future__ import annotations

import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

RESULT_MARKER = "TEXERA_BUILD_RESULT="
ERROR_MARKER = "TEXERA_BUILD_ERROR="

# What a machine's architecture is called, whichever way its platform spells it.
ARCHES = {"x86_64": "x86_64", "amd64": "x86_64", "aarch64": "aarch64", "arm64": "aarch64"}

_KEY = re.compile(r"[0-9a-f]{64}")
# How much of a build's key its place ends with.
_KEY_DIGITS = 12
# A build's place under the root: three plain names, the first two the numbers of its
# environment and its version, as the catalog counts them.
_PLACE = re.compile(r"[1-9][0-9]{0,9}/[1-9][0-9]{0,9}/(?:cpu|gpu)-(x86_64|aarch64)-([0-9a-f]{12})")
_PYTHON = re.compile(r"[0-9]{1,2}\.[0-9]{1,3}(?:\.[0-9]{1,3})?")
# The name in a requirement: what comes before the first character that is not part of
# a package's name (PEP 508).
_NAME = re.compile(r"\s*([A-Za-z0-9][A-Za-z0-9._-]*)")
# How much of a failed command's output is kept: the end, where uv says why.
_TAIL_LINES = 40
_CHUNK = 1 << 20


class BuildError(Exception):
    """A build that cannot be made, with the reason its environment's owner is shown."""


@dataclass(frozen=True)
class Base:
    """A build this one stacks on: its key, its place, where its archive is read, its digest."""

    key: str
    place: str
    url: str
    sha256: str


@dataclass(frozen=True)
class Spec:
    """What to build, and where to put it."""

    key: str
    place: str
    root: Path
    arch: str
    upload_url: str
    requirements: list[str]
    constraints: list[str] = field(default_factory=list)
    python: str | None = None
    bases: list[Base] = field(default_factory=list)
    torch_backend: str = "cpu"
    index_url: str | None = None
    python_mirror: str | None = None


def parse_spec(text: str) -> Spec:
    """The spec `text` holds, refused with a BuildError when it is not one."""
    try:
        raw = json.loads(text)
    except json.JSONDecodeError as e:
        raise BuildError(f"The build's spec is not JSON: {e}") from e
    if not isinstance(raw, dict):
        raise BuildError("The build's spec is not a JSON object.")

    def text_of(name: str, required: bool = True) -> str | None:
        value = raw.get(name)
        if value is None and not required:
            return None
        if not isinstance(value, str) or not value.strip():
            raise BuildError(f"The build's spec has no {name}.")
        return value.strip()

    def lines_of(name: str) -> list[str]:
        value = raw.get(name, [])
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            raise BuildError(f"The build's {name} are not a list of text.")
        return [v.strip() for v in value if v.strip()]

    key = text_of("buildKey")
    if not _KEY.fullmatch(key):
        raise BuildError("The build's key is not 64 hexadecimal digits.")
    root = Path(text_of("root"))
    if not root.is_absolute():
        raise BuildError("The build's root is not an absolute path.")
    arch = ARCHES.get(text_of("arch").lower())
    if arch is None:
        raise BuildError(f"The build is for no processor this builder knows: {raw['arch']}.")
    place = place_of(key, raw.get("place"), arch)
    upload = raw.get("upload")
    if not isinstance(upload, dict) or not isinstance(upload.get("url"), str):
        raise BuildError("The build's spec has no address to upload it to.")

    bases = []
    for entry in raw.get("bases", []):
        if not isinstance(entry, dict):
            raise BuildError("A base of the build is not a JSON object.")
        base_key, url, digest = entry.get("buildKey"), entry.get("url"), entry.get("sha256")
        if not (isinstance(base_key, str) and _KEY.fullmatch(base_key)):
            raise BuildError("A base of the build has no key of 64 hexadecimal digits.")
        base_place = place_of(base_key, entry.get("place"), arch)
        if not isinstance(url, str) or not url:
            raise BuildError(f"The base {base_key} has no address to read it from.")
        if not (isinstance(digest, str) and _KEY.fullmatch(digest)):
            raise BuildError(f"The base {base_key} has no SHA-256 digest.")
        bases.append(Base(base_key, base_place, url, digest))
    places = [place] + [b.place for b in bases]
    if len(set(places)) != len(places):
        raise BuildError("Two builds of this spec share a place.")

    python = text_of("python", required=False)
    if bases and python is not None:
        raise BuildError("Only a build of Default names its Python: the others run Default's.")
    if not bases:
        if python is None:
            raise BuildError("A build on no base must name the Python it brings.")
        if not _PYTHON.fullmatch(python):
            raise BuildError(f'"{python}" is not a Python version.')

    return Spec(
        key=key,
        place=place,
        root=root,
        arch=arch,
        upload_url=upload["url"],
        requirements=lines_of("requirements"),
        constraints=lines_of("constraints"),
        python=python,
        bases=bases,
        torch_backend=text_of("torchBackend", required=False) or "cpu",
        index_url=text_of("indexUrl", required=False),
        python_mirror=text_of("pythonMirror", required=False),
    )


def place_of(key: str, place: object, arch: str) -> str:
    """`place`, when it is the place of the build `key` for `arch`: else a BuildError.

    A place is a path under the root, so it is checked to be three plain names before
    anything is made or removed there.
    """
    match = _PLACE.fullmatch(place) if isinstance(place, str) else None
    if match is None:
        raise BuildError(f"The build {key} is at no place a build has: {place!r}.")
    if match.group(2) != key[:_KEY_DIGITS]:
        raise BuildError(f"The build {key} is not the build at {place}.")
    if match.group(1) != arch:
        raise BuildError(f"The place {place} is for {match.group(1)}, and the build for {arch}.")
    return place


def normalized_name(requirement: str) -> str:
    """The package a requirement names, as pip compares names (PEP 503)."""
    match = _NAME.match(requirement)
    if not match:
        raise BuildError(f'"{requirement}" names no package.')
    return re.sub(r"[-_.]+", "-", match.group(1)).lower()


def lock_lines(text: str) -> list[str]:
    """The pinned requirements of a lock uv compiled, without its comments and options."""
    lines = []
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if line and not line.startswith("-"):
            lines.append(line)
    return lines


def own_packages(lock: list[str], constraints: list[str]) -> list[str]:
    """What the lock holds that the builds under this one do not: what this one installs."""
    below = {normalized_name(line) for line in constraints}
    return [line for line in lock if normalized_name(line) not in below]


def all_packages(lock: list[str], constraints: list[str]) -> list[str]:
    """Every package a build runs with, its own and those under it, by name."""
    by_name = {normalized_name(line): line for line in constraints}
    by_name.update({normalized_name(line): line for line in lock})
    return [by_name[name] for name in sorted(by_name)]


def bases_pth(site_packages: list[Path]) -> str:
    """The .pth file that puts the site-packages of the builds under one after its own.

    Python reads a .pth file only in a site directory, never in a directory another
    .pth file added, so one file names every build under this one, nearest first.
    """
    return "".join(f"{path}\n" for path in site_packages)


def machine_arch() -> str:
    machine = platform.machine().lower()
    return ARCHES.get(machine, machine)


def tail(text: str) -> str:
    return "\n".join(text.strip().splitlines()[-_TAIL_LINES:])


def run(command: list[str], what: str, env: dict[str, str] | None = None) -> str:
    """Runs `command`, and refuses the build with the end of its output when it fails."""
    print(f"+ {' '.join(command)}", file=sys.stderr, flush=True)
    done = subprocess.run(command, check=False, capture_output=True, text=True, env=env)
    if done.stdout.strip():
        print(done.stdout.rstrip(), file=sys.stderr, flush=True)
    if done.stderr.strip():
        print(done.stderr.rstrip(), file=sys.stderr, flush=True)
    if done.returncode != 0:
        raise BuildError(f"{what} failed:\n{tail(done.stderr or done.stdout)}")
    return done.stdout


def uv_env(spec: Spec, work: Path, python_dir: Path | None) -> dict[str, str]:
    """The environment uv runs in: no user config, its cache in the work directory."""
    env = dict(os.environ)
    env.update(
        {
            "UV_NO_CONFIG": "1",
            "UV_CACHE_DIR": str(work / "uv-cache"),
            # Executables of an installed Python go nowhere a unit sees.
            "UV_PYTHON_BIN_DIR": str(work / "python-bin"),
            "UV_PYTHON_DOWNLOADS": "automatic" if python_dir else "never",
        }
    )
    if python_dir:
        env["UV_PYTHON_INSTALL_DIR"] = str(python_dir)
    if spec.python_mirror:
        env["UV_PYTHON_INSTALL_MIRROR"] = spec.python_mirror
    return env


def index_options(spec: Spec) -> list[str]:
    options = ["--torch-backend", spec.torch_backend]
    if spec.index_url:
        options += ["--index-url", spec.index_url]
    return options


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(_CHUNK), b""):
            digest.update(chunk)
    return digest.hexdigest()


def download(url: str, to: Path) -> None:
    with urllib.request.urlopen(url) as response, to.open("wb") as f:
        shutil.copyfileobj(response, f, _CHUNK)


def pack(target: Path, archive: Path) -> None:
    """Packs the build at `target` as its own folder: the last part of its place.

    Its environment and its version are not in the archive: whoever unpacks it knows its
    place, and puts the folder there.
    """
    run(
        ["tar", "-C", str(target.parent), "-I", "zstd -T0 -9", "-cf", str(archive), target.name],
        "Packing the build",
    )


def unpack(base: Base, root: Path, work: Path) -> None:
    """Puts the build `base` at its place under `root`, checked against its digest.

    It is unpacked beside the places and moved to its own, so a build that is there is
    whole, and two builds that stack on it at once share it.
    """
    target = root / base.place
    if target.is_dir():
        return
    archive = work / f"{base.key}.tar.zst"
    staging = Path(tempfile.mkdtemp(prefix=".unpacking-", dir=root))
    try:
        try:
            download(base.url, archive)
        except OSError as e:
            raise BuildError(f"The build {base.key} under this one could not be read: {e}") from e
        if sha256_of(archive) != base.sha256:
            raise BuildError(f"The build {base.key} under this one is not what was built.")
        run(["tar", "--zstd", "-xf", str(archive), "-C", str(staging)], "Unpacking a base")
        if [p.name for p in staging.iterdir()] != [target.name]:
            raise BuildError(f"The archive of the build {base.key} holds more than that build.")
        target.parent.mkdir(parents=True, exist_ok=True)
        try:
            (staging / target.name).rename(target)
        except OSError:
            if not target.is_dir():
                raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)
        archive.unlink(missing_ok=True)


def site_packages_of(venv: Path) -> Path:
    found = sorted(venv.glob("lib/python*/site-packages"))
    if len(found) != 1:
        raise BuildError(f"{venv} has no one site-packages directory.")
    return found[0]


def upload(url: str, archive: Path) -> None:
    size = archive.stat().st_size
    with archive.open("rb") as body:
        request = urllib.request.Request(
            url,
            data=body,
            method="PUT",
            headers={"Content-Length": str(size), "Content-Type": "application/zstd"},
        )
        try:
            with urllib.request.urlopen(request) as response:
                response.read()
        except OSError as e:
            raise BuildError(f"The build could not be uploaded: {e}") from e


def build(spec: Spec, work: Path) -> dict:
    """Makes the build `spec` describes, uploads it, and says what it holds."""
    if machine_arch() != spec.arch:
        raise BuildError(f"This builder runs on {machine_arch()} and cannot build for {spec.arch}.")
    spec.root.mkdir(parents=True, exist_ok=True)
    target = spec.root / spec.place
    shutil.rmtree(target, ignore_errors=True)
    target.parent.mkdir(parents=True, exist_ok=True)
    for base in spec.bases:
        unpack(base, spec.root, work)

    if spec.bases:
        python_dir = None
        interpreter = spec.root / spec.bases[0].place / "venv" / "bin" / "python"
        env = uv_env(spec, work, None)
    else:
        python_dir = target / "python"
        env = uv_env(spec, work, python_dir)
        run(["uv", "python", "install", spec.python], f"Installing Python {spec.python}", env)
        found = run(
            ["uv", "python", "find", "--managed-python", spec.python],
            "Finding the Python just installed",
            env,
        ).strip()
        interpreter = Path(os.path.realpath(found))
        if python_dir.resolve() not in interpreter.parents:
            raise BuildError(f"uv found Python {spec.python} outside the build, at {found}.")

    venv = target / "venv"
    run(
        ["uv", "venv", str(venv), "--python", str(interpreter), "--no-project"],
        "Making the virtual environment",
        env,
    )
    python = venv / "bin" / "python"
    if spec.bases:
        below = [site_packages_of(spec.root / base.place / "venv") for base in spec.bases]
        (site_packages_of(venv) / "_texera_bases.pth").write_text(bases_pth(below))

    lock: list[str] = []
    if spec.requirements:
        (work / "requirements.in").write_text("\n".join(spec.requirements) + "\n")
        (work / "constraints.txt").write_text("\n".join(spec.constraints) + "\n")
        compiled = run(
            [
                "uv",
                "pip",
                "compile",
                str(work / "requirements.in"),
                "--constraint",
                str(work / "constraints.txt"),
                "--python",
                str(python),
                "--no-header",
                "--no-annotate",
                *index_options(spec),
            ],
            "Resolving the packages",
            env,
        )
        lock = lock_lines(compiled)

    own = own_packages(lock, spec.constraints)
    if own:
        (work / "own.txt").write_text("\n".join(own) + "\n")
        run(
            [
                "uv",
                "pip",
                "install",
                "--python",
                str(python),
                "--no-deps",
                "--compile-bytecode",
                "-r",
                str(work / "own.txt"),
                *index_options(spec),
            ],
            "Installing the packages",
            env,
        )
    python_full = run(
        [str(python), "-c", "import platform; print(platform.python_version())"],
        "Running the environment's Python",
    ).strip()

    archive = work / f"{spec.key}.tar.zst"
    pack(target, archive)
    result = {
        "python": python_full,
        "packages": all_packages(lock, spec.constraints),
        "sha256": sha256_of(archive),
        "bytes": archive.stat().st_size,
    }
    upload(spec.upload_url, archive)
    shutil.rmtree(target, ignore_errors=True)
    return result


def read_spec(argv: list[str]) -> str:
    if os.environ.get("TEXERA_BUILD_SPEC"):
        return os.environ["TEXERA_BUILD_SPEC"]
    if len(argv) > 1:
        return Path(argv[1]).read_text()
    return sys.stdin.read()


def main(argv: list[str]) -> int:
    try:
        spec = parse_spec(read_spec(argv))
        with tempfile.TemporaryDirectory(prefix="texera-build-") as work:
            result = build(spec, Path(work))
    except BuildError as e:
        print(ERROR_MARKER + json.dumps(str(e)), flush=True)
        return 1
    except Exception as e:  # noqa: BLE001 - every failure must end in the marker
        print(ERROR_MARKER + json.dumps(f"The builder failed: {type(e).__name__}: {e}"))
        return 2
    print(RESULT_MARKER + json.dumps(result), flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
