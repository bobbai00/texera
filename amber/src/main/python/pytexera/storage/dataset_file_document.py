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

from core.storage.executor_inputs import ExecutorInputs
from .resource_type import ResourceType


class DatasetFileDocument:
    """
    A file of a version of a dataset or of a model, read where the computing unit has it:
    in its folder of the file space, which holds the versions the operator's plan names.

    An operator reads the versions its parameters name. For a file of any other version,
    add a parameter to the operator's code and choose the version for it:

        self.UiParameter("data", AttributeType.STRING, value=Resource.DATASET)
    """

    def __init__(self, file_path: str):
        """
        Parses the file path into the version it names and the file's path in it.

        :param file_path:
           Expected format -
             "/dataset/ownerEmail/datasetName/versionName/fileRelativePath"
           Example:
             "/dataset/bob@texera.com/twitterDataset/v1/california/tw1.csv"
        :raises ValueError: if the path has another format, or names a version that is
            not among those the operator reads
        """
        # As the compile reads a version's path: no space around it, no doubled slash.
        parts = [part for part in file_path.strip().split("/") if part]

        invalid_format = ValueError(
            "Invalid file path format. Expected: "
            "/dataset/ownerEmail/datasetName/versionName/fileRelativePath"
        )

        # TODO(dataset-prefix): require the prefix once all stored paths are migrated (36.sql) and ml model support work is completed.
        if parts and parts[0] in {t.value for t in ResourceType}:
            if len(parts) < 5:
                raise invalid_format
            self.resource_type = ResourceType(parts[0])
            self.owner_email = parts[1]
            self.dataset_name = parts[2]
            self.version_name = parts[3]
            self.file_relative_path = "/".join(parts[4:])
        elif len(parts) >= 4:
            self.resource_type = ResourceType.DATASET
            self.owner_email = parts[0]
            self.dataset_name = parts[1]
            self.version_name = parts[2]
            self.file_relative_path = "/".join(parts[3:])
        else:
            raise invalid_format

        # The version as a plan names it.
        self.version_path = (
            f"/{self.resource_type.value}"
            f"/{self.owner_email}"
            f"/{self.dataset_name}"
            f"/{self.version_name}"
        )
        self._require_version()

    def _require_version(self) -> None:
        if not ExecutorInputs.has_version(self.version_path):
            kind = self.resource_type.name
            raise ValueError(
                f"{kind.capitalize()} version {self.version_path} is not among the "
                "datasets and models this operator reads. An operator reads the versions "
                "its parameters name: add a parameter to its code with "
                f'self.UiParameter("<name>", AttributeType.STRING, value=Resource.{kind}), '
                "choose this version for it, and run the workflow again."
            )

    def read_file(self) -> io.BytesIO:
        """
        Reads the file content from the computing unit's folder of the file space.

        :return: A file-like object.
        :raises ValueError: if the version is no longer among those the operator reads,
            or the file's path leads out of the version
        :raises FileNotFoundError: if the version has no such file
        """
        self._require_version()
        file = ExecutorInputs.file(self.version_path, self.file_relative_path)
        return io.BytesIO(file.read_bytes())
