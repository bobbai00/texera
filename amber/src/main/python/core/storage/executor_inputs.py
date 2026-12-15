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

import math
import os
import re
import stat
import time
from pathlib import Path
from typing import Dict, Iterable, NamedTuple, Optional

from proto.org.apache.texera.amber.core import InputVersion


class _Told(NamedTuple):
    # Where the unit has its folder of the file space mounted; empty on a unit that has none.
    folder: str
    # The place in the file space of each version the plan names, by the version's name.
    places: Dict[str, str]
    # How long a file may take to show in the folder, in seconds.
    wait_seconds: float
    # When, on the monotonic clock, a file that is not there is waited for no longer.
    waits_until: float


class ExecutorInputs:
    """
    What the operator of this worker reads from outside the run, as its plan states it
    (OperatorInputs): the versions of datasets and of models its code reads. Code reads
    nothing of a dataset or of a model but through this, so it reads only what its plan
    was made with.

    A version is a folder in the computing unit's own folder of the file space
    (design/file-space.md), which every machine of the unit has mounted read-only. The
    plan says where in it: the version's place in the space. The unit was given the
    whole version before it was handed the plan.

    One process serves one worker of one operator, so the process has one of these. The
    worker is told what its operator reads when its executor is set up, and the versions
    anew when its code is changed while the run is paused.
    """

    # The unit's setting of how long a file may take to show in the unit's folder
    # (file-space.units.wait-seconds), and what it is when the unit sets none.
    WAIT_SECONDS_ENV_VAR = "TEXERA_FILE_SPACE_UNITS_WAIT_SECONDS"
    _DEFAULT_WAIT_SECONDS = 5.0

    # How long after a file was not there it is looked for again, in seconds.
    _LOOKS_AGAIN_AFTER_SECONDS = 0.05

    # The folders of the file space that hold versions, and a number from 1 as a place
    # writes one.
    _KINDS = ("datasets", "models")
    _NUMBER = re.compile(r"[1-9][0-9]{0,9}")
    _MAX_NUMBER = 2**31 - 1

    _told = _Told(folder="", places={}, wait_seconds=0.0, waits_until=0.0)

    def __new__(cls, *args, **kwargs):
        raise TypeError(f"{cls.__name__} is a static class and cannot be instantiated.")

    @classmethod
    def initialize(
        cls,
        versions: Iterable[InputVersion],
        folder: str,
        wait_seconds: Optional[float] = None,
    ) -> None:
        """
        Tells the worker what its operator reads, in place of what it was told before.

        :param versions: the versions the plan names (OperatorInputs.versions)
        :param folder: where the unit has its folder of the file space mounted; empty on
            a unit that has none
        :param wait_seconds: how long a file may take to show in the folder: on a
            network filesystem a machine may see a new file a moment late. The unit's
            setting when not given.
        """
        wait = cls.configured_wait_seconds() if wait_seconds is None else wait_seconds
        cls._told = _Told(
            folder=folder or "",
            places={version.name: version.place for version in versions},
            wait_seconds=wait,
            waits_until=time.monotonic() + wait,
        )

    @classmethod
    def update_versions(cls, versions: Iterable[InputVersion]) -> None:
        """
        Tells the worker the versions its operator's changed code reads, in place of
        those the code it had read. The unit's folder stays where it is.
        """
        told = cls._told
        cls._told = told._replace(
            places={version.name: version.place for version in versions},
            waits_until=time.monotonic() + told.wait_seconds,
        )

    @classmethod
    def configured_wait_seconds(cls) -> float:
        """How long a file may take to show in the unit's folder, by the unit's setting."""
        try:
            written = float(os.environ.get(cls.WAIT_SECONDS_ENV_VAR, ""))
        except ValueError:
            return cls._DEFAULT_WAIT_SECONDS
        return (
            written
            if math.isfinite(written) and written >= 0
            else cls._DEFAULT_WAIT_SECONDS
        )

    @classmethod
    def has_version(cls, name: str) -> bool:
        """Whether the plan names a version `name` for the operator's code to read."""
        return name in cls._told.places

    @classmethod
    def file(cls, name: str, path: str) -> Path:
        """
        Where the file at `path` in the version the plan names `name` is, in the unit's
        folder. It is the file itself, read-only: nothing is copied.

        :param name: the version as the plan names it:
            /dataset/ownerEmail/datasetName/versionName
        :param path: the file's path in the version: raw/visits.csv
        :raises ValueError: if the plan names no such version, if what it gives as the
            version's place is not one, or if `path` is not the path of a file in a version
        :raises RuntimeError: if the unit has no folder of the file space
        :raises FileNotFoundError: if the file does not show in the unit's folder in
            time: the version has no such file, the unit was not given the version, or it
            was taken back
        """
        told = cls._told
        if name not in told.places:
            raise ValueError(f"The operator's plan gives it no version {name} to read.")
        if not told.folder:
            raise RuntimeError(
                f"This computing unit has no folder of the file space, so it cannot read {name}."
            )
        place = told.places[name]
        # Read as a place, so that a plan names only folders inside the unit's folder.
        if not cls._is_version_place(place):
            raise ValueError(
                f"Refusing to read {name}: '{place}' is not the place of a version of a "
                "dataset or of a model in the file space."
            )
        names = path.split("/") if isinstance(path, str) else []
        if not all(cls._is_plain(part) for part in names):
            raise ValueError(f"'{path}' is not the path of a file in a version.")
        version = Path(told.folder).joinpath(*place.split("/"))
        file = version.joinpath(*names)
        if not cls._shows(file, told.waits_until):
            if version.is_dir():
                raise FileNotFoundError(f"Version {name} has no file {path}.")
            if os.path.isdir(told.folder):
                raise FileNotFoundError(
                    f"Version {name} is not in this computing unit's folder of the file "
                    f"space ({place}): the unit was not given it, or what gave it was taken "
                    "back. Run the workflow again."
                )
            raise FileNotFoundError(
                f"This computing unit's folder of the file space is not at {told.folder}, "
                f"so it cannot read {name}."
            )
        return file

    @classmethod
    def _is_version_place(cls, place: str) -> bool:
        parts = place.split("/") if isinstance(place, str) else []
        return (
            len(parts) == 3
            and parts[0] in cls._KINDS
            and all(
                cls._NUMBER.fullmatch(number) and int(number) <= cls._MAX_NUMBER
                for number in parts[1:]
            )
        )

    @staticmethod
    def _is_plain(name: str) -> bool:
        # The name of one file or folder, which is no way out of the folder it is in.
        return name not in ("", ".", "..") and "\x00" not in name

    @classmethod
    def _shows(cls, file: Path, waits_until: float) -> bool:
        # Whether `file` is there, by the time a file may take to show.
        there = cls._is_file(file)
        while not there and time.monotonic() < waits_until:
            time.sleep(cls._LOOKS_AGAIN_AFTER_SECONDS)
            there = cls._is_file(file)
        return there

    @staticmethod
    def _is_file(file: Path) -> bool:
        # A regular file: a link is not followed.
        try:
            return stat.S_ISREG(os.lstat(file).st_mode)
        except (OSError, ValueError):
            return False
