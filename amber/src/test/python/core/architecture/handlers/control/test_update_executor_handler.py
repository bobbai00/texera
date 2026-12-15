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

import asyncio
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

from core.architecture.handlers.control.update_executor_handler import (
    UpdateExecutorHandler,
)
from core.storage.executor_inputs import ExecutorInputs
from proto.org.apache.texera.amber.core import (
    InputVersion,
    OpExecInitInfo,
    OpExecWithCode,
)
from proto.org.apache.texera.amber.engine.architecture.rpc import (
    EmptyReturn,
    UpdateExecutorRequest,
)

SALES = InputVersion(name="/dataset/bob@x.com/sales/v1", place="datasets/7/3")
IRIS = InputVersion(name="/model/bob@x.com/iris/v2", place="models/9/1")


def _update(handler, code: str, **kwargs) -> EmptyReturn:
    request = UpdateExecutorRequest(
        new_exec_init_info=OpExecInitInfo(op_exec_with_code=OpExecWithCode(code=code)),
        **kwargs,
    )
    return asyncio.run(handler.update_executor(request))


@pytest.fixture(autouse=True)
def reading_sales(monkeypatch, tmp_path):
    """A worker whose code reads the sales version, on a unit that was given it."""
    monkeypatch.setenv(ExecutorInputs.WAIT_SECONDS_ENV_VAR, "0")
    for place in ("datasets/7/3", "models/9/1"):
        (tmp_path / place).mkdir(parents=True)
    (tmp_path / "models" / "9" / "1" / "weights.pt").write_bytes(b"w")
    ExecutorInputs.initialize([SALES], str(tmp_path))
    yield tmp_path
    ExecutorInputs.initialize([], "")


@pytest.fixture
def handler() -> UpdateExecutorHandler:
    executor_manager = MagicMock()
    executor_manager.executor = SimpleNamespace(is_source=False)
    context = SimpleNamespace(executor_manager=executor_manager)
    return UpdateExecutorHandler(context)


class TestUpdateExecutorHandler:
    def test_returns_empty_return(self, handler):
        result = _update(handler, "# code")
        assert isinstance(result, EmptyReturn)

    def test_delegates_extracted_code_to_executor_manager(self, handler):
        _update(handler, "user-code-v2")
        handler.context.executor_manager.update_executor.assert_called_once_with(
            "user-code-v2", False
        )

    def test_propagates_current_executor_is_source_not_request_field(self, handler):
        # The handler passes the *current* executor's is_source flag forward,
        # not anything derived from the request payload. Pin this so a future
        # change that reads is_source from the request is reviewed.
        handler.context.executor_manager.executor.is_source = True
        _update(handler, "source-code")
        handler.context.executor_manager.update_executor.assert_called_once_with(
            "source-code", True
        )

    def test_extracts_code_via_get_one_of_for_op_exec_with_code(self, handler):
        # OpExecInitInfo is a sealed-oneof of {with_class_name, with_code,
        # source}. The handler relies on get_one_of to surface the populated
        # variant; if the request carries a different variant the handler must
        # not silently call the manager with stale data — instead the call
        # surfaces an attribute error on `.code`. Pin the contract explicitly.
        from proto.org.apache.texera.amber.core import OpExecWithClassName

        request = UpdateExecutorRequest(
            new_exec_init_info=OpExecInitInfo(
                op_exec_with_class_name=OpExecWithClassName(class_name="X")
            )
        )
        with pytest.raises(AttributeError):
            asyncio.run(handler.update_executor(request))
        handler.context.executor_manager.update_executor.assert_not_called()

    def test_tells_the_worker_the_versions_the_new_code_reads(
        self, handler, reading_sales
    ):
        # The new code names a model in place of the dataset: the worker reads the model
        # in the folder the unit has had since the executor was set up.
        _update(handler, "user-code-v2", versions=[IRIS])
        assert not ExecutorInputs.has_version(SALES.name)
        assert ExecutorInputs.file(IRIS.name, "weights.pt") == (
            reading_sales / "models" / "9" / "1" / "weights.pt"
        )

    def test_new_code_that_names_no_version_reads_none(self, handler):
        _update(handler, "user-code-v2")
        assert not ExecutorInputs.has_version(SALES.name)

    def test_loads_the_new_code_once_the_worker_knows_what_it_reads(self, handler):
        # Code may read as it loads.
        known = []
        handler.context.executor_manager.update_executor.side_effect = (
            lambda *_: known.append(
                (
                    ExecutorInputs.has_version(SALES.name),
                    ExecutorInputs.has_version(IRIS.name),
                )
            )
        )
        _update(handler, "user-code-v2", versions=[IRIS])
        assert known == [(False, True)]

    def test_a_request_that_carries_no_code_changes_no_version(self, handler):
        from proto.org.apache.texera.amber.core import OpExecWithClassName

        request = UpdateExecutorRequest(
            new_exec_init_info=OpExecInitInfo(
                op_exec_with_class_name=OpExecWithClassName(class_name="X")
            ),
            versions=[IRIS],
        )
        with pytest.raises(AttributeError):
            asyncio.run(handler.update_executor(request))
        assert ExecutorInputs.has_version(SALES.name)
        assert not ExecutorInputs.has_version(IRIS.name)
