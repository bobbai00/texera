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

import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

from build import (
    Base,
    BuildError,
    all_packages,
    bases_pth,
    lock_lines,
    normalized_name,
    own_packages,
    pack,
    parse_spec,
    sha256_of,
    unpack,
)

KEY = "a" * 64
BASE = "b" * 64
DEFAULT = "c" * 64
# Where each is under the root: its environment, its version, and what it is built for.
PLACE = "12/3/cpu-x86_64-aaaaaaaaaaaa"
BASE_PLACE = "7/2/cpu-x86_64-bbbbbbbbbbbb"
DEFAULT_PLACE = "1/1/cpu-x86_64-cccccccccccc"


def base(key: str = BASE, place: str = BASE_PLACE, **changes) -> dict:
    raw = {"buildKey": key, "place": place, "url": "http://store/b?sig", "sha256": "1" * 64}
    raw.update(changes)
    return raw


def spec(**changes) -> str:
    raw = {
        "buildKey": KEY,
        "place": PLACE,
        "root": "/var/lib/texera/environments",
        "arch": "x86_64",
        "upload": {"url": "http://store/texera-environments/builds/a.tar.zst?sig"},
        "requirements": ["nltk==3.9.1"],
        "constraints": ["numpy==2.1.0"],
        "bases": [base(), base(DEFAULT, DEFAULT_PLACE, url="http://store/c?sig", sha256="2" * 64)],
    }
    raw.update(changes)
    return json.dumps(raw)


class ParseSpecTest(unittest.TestCase):
    def test_reads_a_build_on_bases(self):
        parsed = parse_spec(spec(arch="amd64", torchBackend="cu129"))
        self.assertEqual(parsed.key, KEY)
        self.assertEqual(parsed.place, PLACE)
        self.assertEqual(parsed.root, Path("/var/lib/texera/environments"))
        self.assertEqual(parsed.arch, "x86_64")
        self.assertEqual([b.key for b in parsed.bases], [BASE, DEFAULT])
        self.assertEqual([b.place for b in parsed.bases], [BASE_PLACE, DEFAULT_PLACE])
        self.assertIsNone(parsed.python)
        self.assertEqual(parsed.torch_backend, "cu129")

    def test_reads_a_gpu_build_at_its_place(self):
        place = "12/3/gpu-aarch64-aaaaaaaaaaaa"
        on_arm = [base(place="7/2/gpu-aarch64-bbbbbbbbbbbb")]
        self.assertEqual(parse_spec(spec(place=place, arch="arm64", bases=on_arm)).place, place)

    def test_refuses_a_place_no_build_has(self):
        # A place is a path under the root: nothing in it may lead out of the root.
        for place in [
            "",
            "../../etc",
            "12/3",
            "/12/3/cpu-x86_64-aaaaaaaaaaaa",
            "12/3/cpu-x86_64-aaaaaaaaaaaa/venv",
            "12/../cpu-x86_64-aaaaaaaaaaaa",
            "12/3/tpu-x86_64-aaaaaaaaaaaa",
            "12/3/cpu-x86_64-AAAAAAAAAAAA",
            "0/3/cpu-x86_64-aaaaaaaaaaaa",
            "12/03/cpu-x86_64-aaaaaaaaaaaa",
            "12/3/cpu-x86_64-aaaaaaaaaaaa\n",
            KEY,
            None,
            7,
        ]:
            with self.subTest(place=place), self.assertRaisesRegex(BuildError, "place"):
                parse_spec(spec(place=place))

    def test_refuses_a_place_that_is_another_builds(self):
        with self.assertRaisesRegex(BuildError, "is not the build at"):
            parse_spec(spec(place=BASE_PLACE))

    def test_refuses_a_place_for_another_processor(self):
        with self.assertRaisesRegex(BuildError, "is for x86_64"):
            parse_spec(spec(arch="aarch64"))

    def test_refuses_a_base_that_is_at_no_place(self):
        for place in [None, "", "../..", BASE, DEFAULT_PLACE]:
            with self.subTest(place=place), self.assertRaisesRegex(BuildError, "place|build at"):
                parse_spec(spec(bases=[base(place=place)]))

    def test_refuses_two_builds_at_one_place(self):
        alike = "b" * 12 + "0" * 52
        with self.assertRaisesRegex(BuildError, "share a place"):
            parse_spec(spec(bases=[base(), base(alike, BASE_PLACE)]))

    def test_reads_a_build_of_default(self):
        parsed = parse_spec(spec(bases=[], python="3.12", constraints=[]))
        self.assertEqual(parsed.python, "3.12")
        self.assertEqual(parsed.torch_backend, "cpu")

    def test_refuses_python_on_a_build_with_bases(self):
        with self.assertRaisesRegex(BuildError, "Only a build of Default"):
            parse_spec(spec(python="3.12"))

    def test_refuses_a_build_of_default_without_python(self):
        with self.assertRaisesRegex(BuildError, "must name the Python"):
            parse_spec(spec(bases=[]))

    def test_refuses_what_is_not_a_python_version(self):
        with self.assertRaisesRegex(BuildError, "is not a Python version"):
            parse_spec(spec(bases=[], python="3.12; rm -rf /"))

    def test_refuses_a_key_that_is_not_a_digest(self):
        with self.assertRaisesRegex(BuildError, "64 hexadecimal"):
            parse_spec(spec(buildKey="../etc"))

    def test_refuses_a_relative_root(self):
        with self.assertRaisesRegex(BuildError, "absolute"):
            parse_spec(spec(root="environments"))

    def test_refuses_an_unknown_processor(self):
        with self.assertRaisesRegex(BuildError, "no processor"):
            parse_spec(spec(arch="sparc"))

    def test_refuses_a_base_without_a_digest(self):
        with self.assertRaisesRegex(BuildError, "SHA-256"):
            parse_spec(
                spec(bases=[{"buildKey": BASE, "place": BASE_PLACE, "url": "http://store/b"}])
            )

    def test_refuses_what_is_not_json(self):
        with self.assertRaisesRegex(BuildError, "not JSON"):
            parse_spec("{")


class PackagesTest(unittest.TestCase):
    def test_names_a_package_as_pip_compares_names(self):
        self.assertEqual(normalized_name("Typing_Extensions==4.14.1"), "typing-extensions")
        self.assertEqual(normalized_name("ruamel.yaml>=0.18"), "ruamel-yaml")
        self.assertEqual(normalized_name("torch==2.13.0+cpu"), "torch")

    def test_reads_a_lock_without_its_comments_and_options(self):
        lock = "--index-url https://pypi.org/simple\n# a comment\nnltk==3.9.1\n\nregex==2024.11.6  # via nltk\n"
        self.assertEqual(lock_lines(lock), ["nltk==3.9.1", "regex==2024.11.6"])

    def test_installs_only_what_is_not_under_it(self):
        lock = ["nltk==3.9.1", "numpy==2.1.0", "Regex==2024.11.6"]
        below = ["numpy==2.1.0", "pandas==2.2.3"]
        self.assertEqual(own_packages(lock, below), ["nltk==3.9.1", "Regex==2024.11.6"])

    def test_lists_every_package_it_runs_with_by_name(self):
        lock = ["nltk==3.9.1", "numpy==2.1.0"]
        below = ["pandas==2.2.3", "numpy==2.1.0"]
        self.assertEqual(
            all_packages(lock, below), ["nltk==3.9.1", "numpy==2.1.0", "pandas==2.2.3"]
        )

    def test_puts_every_build_under_one_in_one_pth_nearest_first(self):
        pth = bases_pth(
            [
                Path("/r/b/venv/lib/python3.12/site-packages"),
                Path("/r/c/venv/lib/python3.12/site-packages"),
            ]
        )
        self.assertEqual(
            pth,
            "/r/b/venv/lib/python3.12/site-packages\n/r/c/venv/lib/python3.12/site-packages\n",
        )


@unittest.skipUnless(shutil.which("tar") and shutil.which("zstd"), "needs tar and zstd")
class PlacesTest(unittest.TestCase):
    """A build is packed as its own folder, and unpacked at its place under any root."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.root = self.dir / "root"
        self.work = self.dir / "work"
        self.root.mkdir()
        self.work.mkdir()

    def made(self, place: str) -> Path:
        """A build at its place under the root it was made at, as it is before it is packed."""
        folder = self.dir / "made" / place
        (folder / "venv" / "bin").mkdir(parents=True)
        (folder / "venv" / "bin" / "python").write_text("#!/bin/sh\n")
        (folder / "venv" / "pyvenv.cfg").write_text(f"made at {place}\n")
        return folder

    def packed(self, place: str) -> Path:
        archive = self.dir / f"{Path(place).name}.tar.zst"
        pack(self.made(place), archive)
        return archive

    def under_root(self) -> list[str]:
        return sorted(p.relative_to(self.root).as_posix() for p in self.root.rglob("*"))

    def test_packs_a_build_as_its_own_folder(self):
        archive = self.packed(BASE_PLACE)
        listed = subprocess.run(
            ["tar", "--zstd", "-tf", str(archive)], check=True, capture_output=True, text=True
        ).stdout.split()
        self.assertIn("cpu-x86_64-bbbbbbbbbbbb/venv/pyvenv.cfg", listed)
        # Neither its environment nor its version is in the archive: its place says them.
        self.assertEqual({entry.split("/")[0] for entry in listed}, {"cpu-x86_64-bbbbbbbbbbbb"})

    def test_unpacks_a_base_at_its_place(self):
        archive = self.packed(BASE_PLACE)
        unpack(Base(BASE, BASE_PLACE, archive.as_uri(), sha256_of(archive)), self.root, self.work)
        self.assertEqual(
            (self.root / BASE_PLACE / "venv" / "pyvenv.cfg").read_text(),
            f"made at {BASE_PLACE}\n",
        )
        # Its environment's folder, its version's, and the build: nothing left beside them.
        self.assertEqual(
            [entry for entry in self.under_root() if not entry.startswith(BASE_PLACE + "/")],
            ["7", "7/2", BASE_PLACE],
        )
        self.assertEqual(list(self.work.iterdir()), [])

    def test_unpacks_two_builds_of_one_version_side_by_side(self):
        on_gpu, gpu_place = "d" * 64, "7/2/gpu-x86_64-dddddddddddd"
        for key, place in [(BASE, BASE_PLACE), (on_gpu, gpu_place)]:
            archive = self.packed(place)
            unpack(Base(key, place, archive.as_uri(), sha256_of(archive)), self.root, self.work)
        self.assertEqual(
            sorted(p.name for p in (self.root / "7" / "2").iterdir()),
            ["cpu-x86_64-bbbbbbbbbbbb", "gpu-x86_64-dddddddddddd"],
        )

    def test_leaves_a_base_that_is_there(self):
        (self.root / BASE_PLACE).mkdir(parents=True)
        (self.root / BASE_PLACE / "kept").write_text("as it was")
        # Its archive is not read: the address leads nowhere.
        unpack(Base(BASE, BASE_PLACE, (self.dir / "none").as_uri(), "1" * 64), self.root, self.work)
        self.assertEqual((self.root / BASE_PLACE / "kept").read_text(), "as it was")

    def test_refuses_a_base_that_is_not_what_was_built(self):
        archive = self.packed(BASE_PLACE)
        with self.assertRaisesRegex(BuildError, "is not what was built"):
            unpack(Base(BASE, BASE_PLACE, archive.as_uri(), "1" * 64), self.root, self.work)
        self.assertFalse((self.root / BASE_PLACE).exists())

    def test_refuses_an_archive_that_holds_another_build(self):
        # Default's archive, given as this base's.
        archive = self.packed(DEFAULT_PLACE)
        with self.assertRaisesRegex(BuildError, "holds more than that build"):
            unpack(
                Base(BASE, BASE_PLACE, archive.as_uri(), sha256_of(archive)), self.root, self.work
            )
        self.assertFalse((self.root / BASE_PLACE).exists())
        self.assertEqual([p.name for p in self.root.rglob(".unpacking-*")], [])

    def test_refuses_a_base_whose_archive_is_not_there(self):
        with self.assertRaisesRegex(BuildError, "could not be read"):
            unpack(
                Base(BASE, BASE_PLACE, (self.dir / "none").as_uri(), "1" * 64), self.root, self.work
            )


if __name__ == "__main__":
    unittest.main()
