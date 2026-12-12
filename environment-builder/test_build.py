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
import unittest
from pathlib import Path

from build import (
    BuildError,
    all_packages,
    bases_pth,
    lock_lines,
    normalized_name,
    own_packages,
    parse_spec,
)

KEY = "a" * 64
BASE = "b" * 64
DEFAULT = "c" * 64


def spec(**changes) -> str:
    raw = {
        "buildKey": KEY,
        "root": "/var/lib/texera/environments",
        "arch": "x86_64",
        "upload": {"url": "http://store/texera-environments/builds/a.tar.zst?sig"},
        "requirements": ["nltk==3.9.1"],
        "constraints": ["numpy==2.1.0"],
        "bases": [
            {"buildKey": BASE, "url": "http://store/b?sig", "sha256": "1" * 64},
            {"buildKey": DEFAULT, "url": "http://store/c?sig", "sha256": "2" * 64},
        ],
    }
    raw.update(changes)
    return json.dumps(raw)


class ParseSpecTest(unittest.TestCase):
    def test_reads_a_build_on_bases(self):
        parsed = parse_spec(spec(arch="amd64", torchBackend="cu129"))
        self.assertEqual(parsed.key, KEY)
        self.assertEqual(parsed.root, Path("/var/lib/texera/environments"))
        self.assertEqual(parsed.arch, "x86_64")
        self.assertEqual([b.key for b in parsed.bases], [BASE, DEFAULT])
        self.assertIsNone(parsed.python)
        self.assertEqual(parsed.torch_backend, "cu129")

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
            parse_spec(spec(bases=[{"buildKey": BASE, "url": "http://store/b"}]))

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


if __name__ == "__main__":
    unittest.main()
