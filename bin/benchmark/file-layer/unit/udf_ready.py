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

"""What a Python UDF's worker does before its first tuple: import Texera's Python worker (with
everything it imports from the environment), import pytexera, define a UDF and run it once.
Prints one JSON line."""

import json
import sys
import time

start = time.perf_counter()
sys.path.insert(0, "/texera/amber/src/main/python")

from core.python_worker import PythonWorker  # noqa: E402,F401
from pytexera import Tuple, UDFOperatorV2  # noqa: E402


class EchoOperator(UDFOperatorV2):
    def process_tuple(self, tuple_, port):
        yield tuple_


result = list(EchoOperator().process_tuple(Tuple({"n": 1}), 0))
assert len(result) == 1
print(
    json.dumps({"imports_s": time.perf_counter() - start, "modules": len(sys.modules)})
)
