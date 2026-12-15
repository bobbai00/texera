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

import os
import threading
import time

import pytest

from core.storage.executor_inputs import ExecutorInputs
from proto.org.apache.texera.amber.core import InputVersion

SALES = "/dataset/bob@x.com/sales/v1"
IRIS = "/model/bob@x.com/iris/v2"


def versions(**places):
    """The versions a plan names: SALES and IRIS, unless told others."""
    named = {SALES: "datasets/7/3", IRIS: "models/9/1"} if not places else places
    return [InputVersion(name=name, place=place) for name, place in named.items()]


@pytest.fixture(autouse=True)
def no_inputs():
    """A worker that was told nothing, before and after each case."""
    ExecutorInputs.initialize([], "")
    yield
    ExecutorInputs.initialize([], "")


@pytest.fixture
def unit_folder(tmp_path):
    """A unit's folder that was given the sales version, whole, and the iris model."""
    sales = tmp_path / "datasets" / "7" / "3"
    (sales / "raw").mkdir(parents=True)
    (sales / "raw" / "visits.csv").write_bytes(b"id\n1\n")
    (sales / "notes ü.txt").write_bytes(b"notes")
    iris = tmp_path / "models" / "9" / "1"
    iris.mkdir(parents=True)
    (iris / "weights.pt").write_bytes(b"\x00\x01")
    # A version of the same dataset the plan does not name, which another run was given.
    other = tmp_path / "datasets" / "7" / "4"
    other.mkdir(parents=True)
    (other / "secret.csv").write_bytes(b"secret")
    return tmp_path


def told(folder, named=None, wait_seconds=0.0):
    ExecutorInputs.initialize(
        versions() if named is None else named, str(folder), wait_seconds=wait_seconds
    )


class TestVersionsOfThePlan:
    def test_a_worker_that_was_told_nothing_reads_no_version(self):
        assert not ExecutorInputs.has_version(SALES)

    def test_knows_the_versions_its_plan_names_and_no_other(self, unit_folder):
        told(unit_folder)
        assert ExecutorInputs.has_version(SALES)
        assert ExecutorInputs.has_version(IRIS)
        assert not ExecutorInputs.has_version("/dataset/bob@x.com/sales/v2")
        assert not ExecutorInputs.has_version("/dataset/bob@x.com/sales")
        assert not ExecutorInputs.has_version("datasets/7/3")
        assert not ExecutorInputs.has_version("")

    def test_a_change_names_the_versions_anew_and_keeps_the_folder(self, unit_folder):
        told(unit_folder)
        ExecutorInputs.update_versions(versions(**{IRIS: "models/9/1"}))
        assert not ExecutorInputs.has_version(SALES)
        assert ExecutorInputs.file(IRIS, "weights.pt") == (
            unit_folder / "models" / "9" / "1" / "weights.pt"
        )

    def test_a_change_that_names_no_version_leaves_none(self, unit_folder):
        told(unit_folder)
        ExecutorInputs.update_versions([])
        assert not ExecutorInputs.has_version(SALES)
        assert not ExecutorInputs.has_version(IRIS)

    def test_being_told_again_forgets_what_was_told_before(self, unit_folder):
        told(unit_folder)
        told(unit_folder, versions(**{IRIS: "models/9/1"}))
        assert not ExecutorInputs.has_version(SALES)

    def test_is_no_object(self):
        with pytest.raises(TypeError):
            ExecutorInputs()


class TestFileOfAVersion:
    def test_is_at_the_versions_place_in_the_units_folder(self, unit_folder):
        told(unit_folder)
        assert ExecutorInputs.file(SALES, "raw/visits.csv") == (
            unit_folder / "datasets" / "7" / "3" / "raw" / "visits.csv"
        )
        assert ExecutorInputs.file(SALES, "notes ü.txt").read_bytes() == b"notes"
        assert ExecutorInputs.file(IRIS, "weights.pt").read_bytes() == b"\x00\x01"

    def test_a_version_under_two_names_is_read_at_its_one_place(self, unit_folder):
        told(
            unit_folder,
            versions(
                **{
                    SALES: "datasets/7/3",
                    "/dataset/bob@x.com/sales/latest": "datasets/7/3",
                }
            ),
        )
        assert ExecutorInputs.file(SALES, "raw/visits.csv") == ExecutorInputs.file(
            "/dataset/bob@x.com/sales/latest", "raw/visits.csv"
        )

    def test_refuses_a_version_the_plan_does_not_name(self, unit_folder):
        told(unit_folder)
        with pytest.raises(ValueError, match="no version /dataset/bob@x.com/sales/v2"):
            ExecutorInputs.file("/dataset/bob@x.com/sales/v2", "secret.csv")

    def test_refuses_on_a_unit_that_has_no_folder(self):
        ExecutorInputs.initialize(versions(), "", wait_seconds=0.0)
        with pytest.raises(RuntimeError, match="has no folder of the file space"):
            ExecutorInputs.file(SALES, "raw/visits.csv")

    @pytest.mark.parametrize(
        "place",
        [
            "../../etc",
            "/etc",
            "datasets/7/../../..",
            "datasets/7/3/raw",
            "datasets/7/3/",
            "/datasets/7/3",
            "mounts/43/datasets/7/3",
            "environments/1/1",
            "staging/7/3",
            "datasets/0/3",
            "datasets/7/0",
            "datasets/07/3",
            "datasets/7/-3",
            "datasets/7/3 ",
            "datasets/7",
            "datasets/99999999999/3",
            "",
        ],
    )
    def test_refuses_a_place_that_is_no_versions(self, unit_folder, place):
        # A plan is data: what it gives as a place never leads out of the unit's folder.
        told(unit_folder, versions(**{SALES: place}))
        with pytest.raises(ValueError, match="is not the place of a version"):
            ExecutorInputs.file(SALES, "raw/visits.csv")

    @pytest.mark.parametrize(
        "path",
        [
            "../4/secret.csv",
            "raw/../../4/secret.csv",
            "..",
            ".",
            "raw/./visits.csv",
            "/etc/passwd",
            "raw//visits.csv",
            "raw/",
            "raw/visits.csv\x00.txt",
            "",
        ],
    )
    def test_refuses_a_path_that_is_no_file_of_the_version(self, unit_folder, path):
        told(unit_folder)
        with pytest.raises(ValueError, match="is not the path of a file in a version"):
            ExecutorInputs.file(SALES, path)

    def test_a_file_the_version_does_not_have_is_not_found(self, unit_folder):
        told(unit_folder)
        with pytest.raises(FileNotFoundError, match="has no file raw/visit.csv"):
            ExecutorInputs.file(SALES, "raw/visit.csv")

    def test_a_folder_of_the_version_is_no_file(self, unit_folder):
        told(unit_folder)
        with pytest.raises(FileNotFoundError, match="has no file raw"):
            ExecutorInputs.file(SALES, "raw")

    def test_a_link_out_of_the_folder_is_no_file(self, unit_folder, tmp_path_factory):
        outside = tmp_path_factory.mktemp("outside") / "passwd"
        outside.write_bytes(b"root")
        os.symlink(outside, unit_folder / "datasets" / "7" / "3" / "passwd")
        told(unit_folder)
        with pytest.raises(FileNotFoundError, match="has no file passwd"):
            ExecutorInputs.file(SALES, "passwd")

    def test_a_version_the_unit_was_not_given_is_not_found(self, unit_folder):
        told(unit_folder, versions(**{SALES: "datasets/8/1"}))
        with pytest.raises(FileNotFoundError, match="the unit was not given it"):
            ExecutorInputs.file(SALES, "raw/visits.csv")

    def test_says_when_the_units_folder_is_not_there(self, tmp_path):
        told(tmp_path / "not-mounted")
        with pytest.raises(FileNotFoundError, match="is not at .*not-mounted"):
            ExecutorInputs.file(SALES, "raw/visits.csv")


class TestAFileThatShowsLate:
    def test_waits_for_a_file_that_shows_a_moment_late(self, unit_folder):
        # A network filesystem may show a machine a new file a moment late.
        told(unit_folder, wait_seconds=5.0)
        late = unit_folder / "datasets" / "7" / "3" / "late.csv"
        timer = threading.Timer(0.2, lambda: late.write_bytes(b"late"))
        timer.start()
        try:
            assert ExecutorInputs.file(SALES, "late.csv").read_bytes() == b"late"
        finally:
            timer.join()

    def test_gives_up_once_the_wait_is_over(self, unit_folder):
        told(unit_folder, wait_seconds=0.3)
        began = time.monotonic()
        with pytest.raises(FileNotFoundError):
            ExecutorInputs.file(SALES, "never.csv")
        assert 0.25 <= time.monotonic() - began < 3.0

    def test_waits_once_for_all_the_files_it_was_told_of(self, unit_folder):
        # What a worker reads was given to its unit before the worker was told of it: once
        # the wait since then is over, a file that is not there is not waited for again.
        told(unit_folder, wait_seconds=0.3)
        with pytest.raises(FileNotFoundError):
            ExecutorInputs.file(SALES, "never.csv")
        began = time.monotonic()
        with pytest.raises(FileNotFoundError):
            ExecutorInputs.file(SALES, "never-either.csv")
        assert time.monotonic() - began < 0.2

    def test_a_change_waits_anew(self, unit_folder):
        told(unit_folder, wait_seconds=0.3)
        with pytest.raises(FileNotFoundError):
            ExecutorInputs.file(SALES, "never.csv")
        ExecutorInputs.update_versions(versions())
        began = time.monotonic()
        with pytest.raises(FileNotFoundError):
            ExecutorInputs.file(SALES, "never.csv")
        assert time.monotonic() - began >= 0.25

    def test_a_file_that_is_there_is_not_waited_for(self, unit_folder):
        told(unit_folder, wait_seconds=30.0)
        began = time.monotonic()
        ExecutorInputs.file(SALES, "raw/visits.csv")
        assert time.monotonic() - began < 1.0


class TestHowLongItWaits:
    def test_waits_five_seconds_unless_the_unit_is_told_otherwise(self, monkeypatch):
        monkeypatch.delenv("TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS", raising=False)
        assert ExecutorInputs.configured_wait_seconds() == 5.0

    def test_waits_as_long_as_the_units_setting_says(self, monkeypatch):
        monkeypatch.setenv("TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS", "12")
        assert ExecutorInputs.configured_wait_seconds() == 12.0

    @pytest.mark.parametrize("written", ["", "soon", "-1", "nan", "inf"])
    def test_a_setting_that_is_no_time_is_not_used(self, monkeypatch, written):
        monkeypatch.setenv("TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS", written)
        assert ExecutorInputs.configured_wait_seconds() == 5.0

    def test_a_setting_of_zero_waits_for_nothing(self, monkeypatch):
        monkeypatch.setenv("TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS", "0")
        assert ExecutorInputs.configured_wait_seconds() == 0.0
