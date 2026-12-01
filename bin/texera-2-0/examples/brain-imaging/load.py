#!/usr/bin/env python3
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

"""Puts a brain-imaging lab's demo, as prepare.py wrote it, into a Texera deployment: each folder of datasets/
becomes a dataset of the File Service, and each folder of models/ a model, each with all its files in one version;
and each file of workflows/ beside this script a workflow, ready to open and execute. They are bob's, and alice may
read them.

    python3 load.py                                  # ~/texera-brain-imaging into http://127.0.0.1:18080
    python3 load.py --data ~/texera-brain-imaging --gw http://127.0.0.1:18080
    python3 load.py --replace                        # bob's datasets and models of these names made again

bob and alice sign in with a password, which this script prints: the one below, or, on a deployment others can
reach, one of its own from TEXERA_BOB_PASSWORD and TEXERA_ALICE_PASSWORD (bin/texera-2-0/aws/deploy.sh demo makes
them). They are the people of the diabetes demo too, so on a deployment with both, each has the other's datasets and
models to read as well. Where an administrator signs
in (--admin-user and --admin-password, texera and texera on a single-node stack), they are registered, let in
while the deployment is invite-only, and given their display names; elsewhere their accounts have to be there
already.

Each of them is also given what executing a workflow takes, where they have none: a computing unit, single-node's
one engine at --unit-uri on a deployment whose units are local, or a pod of the smallest size on Kubernetes; and a
warehouse for results, on a deployment that keeps them in each user's own.

What bob already has by a name is left as it is, and only alice's access to it is checked, so a second run adds
only what is missing.

uploads/another_brain_spots.csv stays a file on disk, for someone to bring to the chat.

Only the standard library is used. The loading itself is ../loading.py, which the examples share.
"""

from __future__ import annotations

import pathlib
import sys
import urllib.error

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from loading import Api, Failure, arguments, load_team, load_workflows  # noqa: E402

# The team, as the diabetes demo has it. Each signs in with the login name and the password; the display name is
# what the apps show. Bob builds the workflow, and shares it with Alice.
PEOPLE = {
    "bob": {"name": "Bob Builder", "email": "bob@example.com", "password": "bob-password"},
    "alice": {"name": "Alice Liddell", "email": "alice@example.com", "password": "alice-password"},
}
OWNER, READER = "bob", "alice"
WORKFLOWS = pathlib.Path(__file__).resolve().parent / "workflows"
LOCAL_UNIT_NAME = "Local unit"
POD_UNIT_NAME = "Small"
WAREHOUSE_NAME = "default"


def unit_for(api: Api, unit_uri: str) -> dict | None:
    """The computing unit to make for someone: the deployment's one engine where units are local, a pod of the
    smallest size where they are pods, and none where the deployment offers neither."""
    kinds = api.must("GET", "/computing-unit/types")["typeOptions"]
    if "local" in kinds:
        # The service reads every field, and takes "NaN" for a limit that does not apply to the type.
        unit = {"unitType": "local", "name": LOCAL_UNIT_NAME, "uri": unit_uri}
        unit.update({limit: "NaN" for limit in ("cpuLimit", "memoryLimit", "gpuLimit", "jvmMemorySize", "shmSize")})
        return unit
    if "kubernetes" in kinds:
        # The smallest choice of each, with the engine memory and the shared memory the end-to-end tests give a pod.
        limits = api.must("GET", "/computing-unit/limits")
        return {
            "unitType": "kubernetes",
            "name": POD_UNIT_NAME,
            "cpuLimit": limits["cpuLimitOptions"][0],
            "memoryLimit": limits["memoryLimitOptions"][0],
            "gpuLimit": limits["gpuLimitOptions"][0],
            "jvmMemorySize": "1G",
            "shmSize": "64Mi",
        }
    return None


def ready_to_execute(api: Api, login: str, unit_uri: str) -> None:
    """Gives someone a computing unit and a warehouse where they have none and the deployment has them to give."""
    done = []
    unit = None if api.must("GET", "/computing-unit") else unit_for(api, unit_uri)
    if unit:
        api.must("POST", "/computing-unit/create", json_body=unit)
        done.append(f'the {unit["unitType"]} unit "{unit["name"]}"')
    warehouses = api.must("GET", "/warehouse/status")
    if warehouses["enabled"] and not warehouses["warehouses"]:
        api.must("POST", "/warehouse", json_body={"name": WAREHOUSE_NAME})
        done.append(f'the warehouse "{WAREHOUSE_NAME}"')
    print(f"   {login}: " + (", ".join(done) + " made" if done else "has what executing takes, or the deployment gives none"))


def main() -> None:
    parser = arguments(__doc__, pathlib.Path.home() / "texera-brain-imaging", OWNER)
    parser.add_argument(
        "--unit-uri",
        default="http://localhost:8085",
        help="where a local computing unit is, as the deployment reaches it (default: %(default)s)",
    )
    args = parser.parse_args()
    gw = args.gw.rstrip("/")
    data = args.data.expanduser()
    if not (data / "datasets").is_dir() or not (data / "models").is_dir():
        sys.exit(f"load.py: {data} has no datasets/ and models/: run prepare.py --out {data} first")

    try:
        team, outcomes = load_team(args, PEOPLE, OWNER, READER)
        workflows = load_workflows(team, OWNER, READER, WORKFLOWS, args.replace)
        print("== what executing takes")
        for login, api in team.items():
            ready_to_execute(api, login, args.unit_uri)
    except Failure as failure:
        sys.exit(f"load.py: {failure}")
    except urllib.error.URLError as error:
        sys.exit(f"load.py: cannot reach {gw}: {error.reason}")

    print("== not loaded")
    print(f"   {data / 'uploads' / 'another_brain_spots.csv'}: a file on disk, for someone to bring to the chat")
    made = len(outcomes) - outcomes.count("there")
    print(
        f"\n{len(outcomes)} datasets and models: {made} made, {outcomes.count('there')} there already. "
        f"Workflows: {workflows.count('made')} made, {workflows.count('there')} there already."
    )
    logins = ", or ".join(f"{login} ({who['password']})" for login, who in PEOPLE.items())
    print(f"Sign in at {gw} as {logins}.")


if __name__ == "__main__":
    main()
