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

import io

import pytest

from core.storage.executor_inputs import ExecutorInputs
from proto.org.apache.texera.amber.core import InputVersion
from pytexera.storage import dataset_file_document
from pytexera.storage.dataset_file_document import DatasetFileDocument
from pytexera.storage.resource_type import ResourceType

DS = "/dataset/bob@x.com/ds/v1"
IRIS = "/model/bob@x.com/iris/v2"


@pytest.fixture(autouse=True)
def unit_folder(tmp_path):
    """
    A worker whose plan names version v1 of a dataset and version v2 of a model, on a
    unit that was given both, whole.
    """
    ds = tmp_path / "datasets" / "7" / "3"
    (ds / "a" / "b" / "c").mkdir(parents=True)
    (ds / "file.csv").write_bytes(b"id,name\n1,ann\n")
    (ds / "a" / "b" / "c" / "file.csv").write_bytes(b"nested")
    (ds / "empty.bin").write_bytes(b"")
    iris = tmp_path / "models" / "9" / "1"
    iris.mkdir(parents=True)
    (iris / "weights.pt").write_bytes(b"\x00\x01\x02")
    # What another run was given: a later version of the dataset, and another dataset.
    (tmp_path / "datasets" / "7" / "4").mkdir(parents=True)
    (tmp_path / "datasets" / "7" / "4" / "file.csv").write_bytes(b"v2")
    (tmp_path / "datasets" / "8" / "1").mkdir(parents=True)
    (tmp_path / "datasets" / "8" / "1" / "file.csv").write_bytes(b"other")
    ExecutorInputs.initialize(
        [
            InputVersion(name=DS, place="datasets/7/3"),
            InputVersion(name=IRIS, place="models/9/1"),
        ],
        str(tmp_path),
        wait_seconds=0.0,
    )
    yield tmp_path
    ExecutorInputs.initialize([], "")


class TestDatasetFileDocumentInit:
    def test_parses_prefixed_path(self):
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")
        assert doc.resource_type is ResourceType.DATASET
        assert doc.owner_email == "bob@x.com"
        assert doc.dataset_name == "ds"
        assert doc.version_name == "v1"
        assert doc.file_relative_path == "file.csv"
        assert doc.version_path == DS

    def test_joins_nested_relative_path_back_with_slashes(self):
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/a/b/c/file.csv")
        assert doc.file_relative_path == "a/b/c/file.csv"

    def test_strips_leading_and_trailing_slashes_before_parsing(self):
        doc = DatasetFileDocument("///dataset/bob@x.com/ds/v1/file.csv///")
        assert doc.owner_email == "bob@x.com"
        assert doc.file_relative_path == "file.csv"

    def test_reads_a_path_as_the_compile_reads_the_versions_path(self):
        # The plan names a version as the compile wrote its path: no doubled slash, no
        # space around it. A path written loosely still names that version.
        doc = DatasetFileDocument("  /dataset//bob@x.com/ds///v1//a//file.csv \n")
        assert doc.version_path == DS
        assert doc.file_relative_path == "a/file.csv"

    def test_accepts_legacy_unprefixed_path(self):
        doc = DatasetFileDocument("/bob@x.com/ds/v1/file.csv")
        assert doc.resource_type is ResourceType.DATASET
        assert doc.owner_email == "bob@x.com"
        assert doc.dataset_name == "ds"
        assert doc.version_name == "v1"
        assert doc.file_relative_path == "file.csv"
        assert doc.version_path == DS

    def test_legacy_unprefixed_path_keeps_nested_relative_path(self):
        doc = DatasetFileDocument("/bob@x.com/ds/v1/a/b/file.csv")
        assert doc.file_relative_path == "a/b/file.csv"

    def test_parses_the_path_of_a_models_file(self):
        doc = DatasetFileDocument("/model/bob@x.com/iris/v2/weights.pt")
        assert doc.resource_type is ResourceType.MODEL
        assert doc.owner_email == "bob@x.com"
        assert doc.dataset_name == "iris"
        assert doc.version_name == "v2"
        assert doc.file_relative_path == "weights.pt"
        assert doc.version_path == IRIS

    def test_unknown_leading_segment_is_read_as_a_legacy_owner(self):
        ExecutorInputs.update_versions(
            [
                InputVersion(
                    name="/dataset/notAResourceType/bob@x.com/ds", place="datasets/7/3"
                )
            ]
        )
        doc = DatasetFileDocument("/notAResourceType/bob@x.com/ds/v1/file.csv")
        assert doc.owner_email == "notAResourceType"
        assert doc.file_relative_path == "v1/file.csv"

    @pytest.mark.parametrize(
        "path",
        [
            "/dataset/bob@x.com/ds/v1",
            "/dataset/bob@x.com/ds/v1/",
            "/model/bob@x.com/iris/v2",
            "/bob@x.com/ds/v1",
            "/dataset",
            "/",
            "",
            "   ",
        ],
    )
    def test_rejects_a_path_that_names_no_file_of_a_version(self, path):
        with pytest.raises(ValueError, match="Invalid file path format"):
            DatasetFileDocument(path)

    def test_needs_no_token_and_no_address_of_the_file_service(self, monkeypatch):
        # A computing unit holds no token of its user: the file is read in its folder.
        monkeypatch.delenv("USER_JWT_TOKEN", raising=False)
        monkeypatch.delenv(
            "FILE_SERVICE_GET_DATASET_PRESIGNED_URL_ENDPOINT", raising=False
        )
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")
        assert doc.read_file().read() == b"id,name\n1,ann\n"
        assert not hasattr(doc, "jwt_token")
        assert not hasattr(doc, "presign_endpoint")
        assert not hasattr(doc, "get_presigned_url")
        assert not hasattr(dataset_file_document, "requests")


class TestAVersionThePlanDoesNotName:
    @pytest.mark.parametrize(
        "path, version",
        [
            # A later version of the dataset, which the unit has: another run was given it.
            ("/dataset/bob@x.com/ds/v2/file.csv", "/dataset/bob@x.com/ds/v2"),
            ("/dataset/bob@x.com/other/v1/file.csv", "/dataset/bob@x.com/other/v1"),
            ("/dataset/ann@x.com/ds/v1/file.csv", "/dataset/ann@x.com/ds/v1"),
            ("/bob@x.com/other/v1/file.csv", "/dataset/bob@x.com/other/v1"),
            # The model's name and version, asked for as a dataset's.
            ("/dataset/bob@x.com/iris/v2/weights.pt", "/dataset/bob@x.com/iris/v2"),
            ("/model/bob@x.com/iris/v3/weights.pt", "/model/bob@x.com/iris/v3"),
            # A place in the file space is no path of a version.
            ("/datasets/7/4/file.csv", "/dataset/datasets/7/4"),
        ],
    )
    def test_is_refused_with_how_to_name_it(self, path, version):
        with pytest.raises(ValueError) as refused:
            DatasetFileDocument(path)
        message = str(refused.value)
        assert version in message
        assert "not among the datasets and models this operator reads" in message
        # What to do about it: name the version in a parameter of the operator.
        assert "UiParameter" in message
        assert "Resource.DATASET" in message or "Resource.MODEL" in message

    def test_tells_a_model_to_be_named_as_a_model(self):
        with pytest.raises(ValueError, match="Resource.MODEL"):
            DatasetFileDocument("/model/bob@x.com/iris/v3/weights.pt")
        with pytest.raises(ValueError, match="Resource.DATASET"):
            DatasetFileDocument("/dataset/bob@x.com/ds/v2/file.csv")

    def test_a_worker_whose_plan_names_none_reads_none(self):
        ExecutorInputs.update_versions([])
        with pytest.raises(ValueError, match="not among the datasets and models"):
            DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")

    def test_a_version_a_change_names_no_longer_is_refused(self):
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")
        ExecutorInputs.update_versions([InputVersion(name=IRIS, place="models/9/1")])
        with pytest.raises(ValueError, match="/dataset/bob@x.com/ds/v1"):
            doc.read_file()
        with pytest.raises(ValueError, match="not among the datasets and models"):
            DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")


class TestReadFile:
    def test_returns_bytesio_of_the_files_content(self):
        buf = DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv").read_file()
        assert isinstance(buf, io.BytesIO)
        assert buf.read() == b"id,name\n1,ann\n"

    def test_reads_a_nested_file(self):
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/a/b/c/file.csv")
        assert doc.read_file().read() == b"nested"

    def test_reads_an_empty_file(self):
        assert (
            DatasetFileDocument("/dataset/bob@x.com/ds/v1/empty.bin").read_file().read()
            == b""
        )

    def test_reads_the_same_file_under_its_legacy_path(self):
        assert DatasetFileDocument("/bob@x.com/ds/v1/file.csv").read_file().read() == (
            DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv").read_file().read()
        )

    def test_reads_a_file_of_a_model(self):
        doc = DatasetFileDocument("/model/bob@x.com/iris/v2/weights.pt")
        assert doc.read_file().read() == b"\x00\x01\x02"

    def test_reads_the_version_the_plan_names_where_the_plan_says_it_is(
        self, unit_folder
    ):
        # The same name, pinned by another compile to the later version of the dataset.
        ExecutorInputs.update_versions([InputVersion(name=DS, place="datasets/7/4")])
        assert (
            DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv").read_file().read()
            == b"v2"
        )

    def test_each_read_is_the_file_anew(self):
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")
        first = doc.read_file()
        first.read()
        assert doc.read_file().read() == b"id,name\n1,ann\n"

    def test_a_file_the_version_does_not_have_is_not_found(self):
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/missing.csv")
        with pytest.raises(FileNotFoundError, match="has no file missing.csv"):
            doc.read_file()

    @pytest.mark.parametrize(
        "path",
        [
            "/dataset/bob@x.com/ds/v1/../4/file.csv",
            "/dataset/bob@x.com/ds/v1/a/../../4/file.csv",
            "/dataset/bob@x.com/ds/v1/..",
            "/dataset/bob@x.com/ds/v1/./file.csv",
        ],
    )
    def test_reads_no_file_outside_the_version(self, path):
        with pytest.raises(ValueError, match="is not the path of a file in a version"):
            DatasetFileDocument(path).read_file()

    def test_says_when_the_unit_has_no_folder_of_the_file_space(self):
        ExecutorInputs.initialize(
            [InputVersion(name=DS, place="datasets/7/3")], "", wait_seconds=0.0
        )
        doc = DatasetFileDocument("/dataset/bob@x.com/ds/v1/file.csv")
        with pytest.raises(RuntimeError, match="has no folder of the file space"):
            doc.read_file()
