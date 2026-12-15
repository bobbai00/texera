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

from core.architecture.handlers.control.initialize_executor_handler import (
    InitializeExecutorHandler,
)
from core.storage.executor_inputs import ExecutorInputs
from proto.org.apache.texera.amber.core import (
    InputVersion,
    OpExecInitInfo,
    OpExecWithCode,
    OperatorInputs,
)
from proto.org.apache.texera.amber.engine.architecture.rpc import (
    EmptyReturn,
    InitializeExecutorRequest,
)

SALES = "/dataset/bob@x.com/sales/v1"


def _initialize(handler, **kwargs) -> EmptyReturn:
    request = InitializeExecutorRequest(
        total_worker_count=1,
        op_exec_init_info=OpExecInitInfo(
            op_exec_with_code=OpExecWithCode(code="# code", language="python")
        ),
        is_source=False,
        **kwargs,
    )
    return asyncio.run(handler.initialize_executor(request))


@pytest.fixture(autouse=True)
def no_inputs(monkeypatch):
    """A worker process that was told nothing, before and after each case."""
    monkeypatch.setenv(ExecutorInputs.WAIT_SECONDS_ENV_VAR, "0")
    ExecutorInputs.initialize([], "")
    yield
    ExecutorInputs.initialize([], "")


def _reading_sales() -> OperatorInputs:
    return OperatorInputs(versions=[InputVersion(name=SALES, place="datasets/7/3")])


@pytest.fixture
def handler() -> InitializeExecutorHandler:
    context = SimpleNamespace(
        executor_manager=MagicMock(),
        loop_start_port_uris={},
    )
    return InitializeExecutorHandler(context)


class TestInitializeExecutorHandler:
    def test_returns_empty_return_and_initializes_executor(self, handler):
        result = _initialize(handler)
        assert isinstance(result, EmptyReturn)
        handler.context.executor_manager.initialize_executor.assert_called_once_with(
            "# code", False, "python"
        )

    def test_stores_loop_start_port_uris_on_context(self, handler):
        # The loop-back write addresses (LoopStart op id -> its input port's
        # state URI) are per-operator setup config delivered on this RPC; the
        # handler must expose them on the context for a Loop End's
        # _jump_to_loop_start to select by the frame-carried loop_start_id.
        _initialize(handler, loop_start_port_uris={"loop-start-1": "vfs:///x"})
        assert handler.context.loop_start_port_uris == {"loop-start-1": "vfs:///x"}

    def test_defaults_to_empty_map_for_plans_without_loops(self, handler):
        # betterproto defaults an absent map field to {}; the handler must
        # store that default rather than leaving stale config behind (a
        # recreated worker re-runs initialize_executor every region run).
        handler.context.loop_start_port_uris = {"stale": "vfs:///old"}
        _initialize(handler)
        assert handler.context.loop_start_port_uris == {}

    def test_tells_the_worker_what_its_code_reads_and_where_the_unit_has_it(
        self, handler, tmp_path
    ):
        # The versions of datasets and of models the plan names, and the unit's folder of
        # the file space, are delivered on this RPC: DatasetFileDocument reads by them.
        version = tmp_path / "datasets" / "7" / "3"
        version.mkdir(parents=True)
        (version / "visits.csv").write_bytes(b"id")
        _initialize(handler, inputs=_reading_sales(), input_folder=str(tmp_path))
        assert ExecutorInputs.file(SALES, "visits.csv") == version / "visits.csv"

    def test_loads_the_code_once_the_worker_knows_what_it_reads(self, handler):
        # Code may read as it loads.
        known = []
        handler.context.executor_manager.initialize_executor.side_effect = (
            lambda *_: known.append(ExecutorInputs.has_version(SALES))
        )
        _initialize(
            handler, inputs=_reading_sales(), input_folder="/var/lib/texera/mounts/42"
        )
        assert known == [True]

    def test_a_plan_that_names_no_version_leaves_none(self, handler):
        # A recreated worker is initialized again: what it was told before must not stay.
        ExecutorInputs.initialize(
            _reading_sales().versions, "/var/lib/texera/mounts/42"
        )
        _initialize(handler)
        assert not ExecutorInputs.has_version(SALES)
