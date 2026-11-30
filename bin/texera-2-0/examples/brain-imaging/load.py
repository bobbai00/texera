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

"""Puts a neural-circuit lab's project on whole-brain imaging, as prepare.py wrote it, into a Texera deployment:
each folder of datasets/ becomes a dataset of the File Service, each folder of models/ a model, fitted or a
published formula, each with all its files in one version, and each file of workflows/ beside this script a
workflow. They are nora's, and dan may read them.

    python3 load.py                                  # ~/texera-brain-imaging into http://127.0.0.1:18080
    python3 load.py --data ~/texera-brain-imaging --gw http://127.0.0.1:18080
    python3 load.py --replace                        # nora's datasets, models and workflows of these names made again

nora, a neuroscientist, and dan, a data scientist, sign in with a password, which this script prints. Where an
administrator signs in (--admin-user and --admin-password, texera and texera on a single-node stack), they are
registered, let in while the deployment is invite-only, and given their display names; elsewhere their accounts
have to be there already.

Each of them is also given what executing a workflow takes, where they have none: a computing unit, on a
deployment whose units are local (single-node's one engine, at --unit-uri), and a warehouse for results, on a
deployment that keeps them in each user's own.

What nora already has by a name is left as it is, and only dan's access to it is checked, so a second run adds
only what is missing.

A workflow's file holds its name and its content, in which a dataset's or a model's file is written as
{{dataset:<name>/<file>}} or {{model:<name>/<file>}}: it is loaded with the path of that file in the newest
version nora has.

uploads/SIM-B0041_cell_candidates.csv stays a file on disk, for the demo to attach.

Only the standard library is used. The loading itself is ../loading.py, which the examples share.
"""

from __future__ import annotations

import json
import pathlib
import re
import sys
import urllib.error

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from loading import ID, Api, Failure, arguments, load_team, owned, share  # noqa: E402

# The team. Each signs in with the login name and the password; the display name is what the apps show.
PEOPLE = {
    "nora": {"name": "Nora Reyes", "email": "nora@example.com", "password": "nora-password"},
    "dan": {"name": "Dan Okafor", "email": "dan@example.com", "password": "dan-password"},
}
OWNER, READER = "nora", "dan"
WORKFLOWS = pathlib.Path(__file__).resolve().parent / "workflows"
UNIT_NAME = "Local unit"
WAREHOUSE_NAME = "default"


def ready_to_execute(api: Api, login: str, unit_uri: str) -> None:
    """Gives someone a computing unit and a warehouse where they have none and the deployment has them to give."""
    done = []
    if not api.must("GET", "/computing-unit") and "local" in api.must("GET", "/computing-unit/types")["typeOptions"]:
        # The service reads every field, and takes "NaN" for a limit that does not apply to the type.
        unit = {"unitType": "local", "name": UNIT_NAME, "uri": unit_uri}
        unit.update({limit: "NaN" for limit in ("cpuLimit", "memoryLimit", "gpuLimit", "jvmMemorySize", "shmSize")})
        api.must("POST", "/computing-unit/create", json_body=unit)
        done.append(f'the unit "{UNIT_NAME}" at {unit_uri}')
    warehouses = api.must("GET", "/warehouse/status")
    if warehouses["enabled"] and not warehouses["warehouses"]:
        api.must("POST", "/warehouse", json_body={"name": WAREHOUSE_NAME})
        done.append(f'the warehouse "{WAREHOUSE_NAME}"')
    print(f"   {login}: " + (", ".join(done) + " made" if done else "has what executing takes, or the deployment gives none"))


def newest_path(api: Api, mine: dict, kind: str, name: str, file: str) -> str:
    """The path of a file in the newest version of a dataset or model of the owner's."""
    if name not in mine[kind]:
        raise Failure(f"a workflow reads the {kind} {name}, which {OWNER} does not have")
    found = mine[kind][name]
    versions = api.must("GET", f"/{kind}/{found[kind][ID[kind]]}/version/list")
    newest = max(versions, key=lambda version: version["creationTime"])["name"]
    return f"/{kind}/{found['ownerEmail']}/{name}/{newest}/{file}"


def load_workflow(api: Api, file: pathlib.Path, mine: dict, existing: dict, reader: str, replace: bool) -> str:
    """Makes the workflow of a file, unless the owner has one of its name, and lets the reader open it."""
    template = json.loads(file.read_text())
    name = template["name"]
    found = existing.get(name)
    if found and not replace:
        let = share(api, "workflow", found["wid"], reader)
        print(f"   {name}: there" + (f"; {READER} may open it now" if let else ""))
        return "there"
    if found:
        api.must("POST", "/workflow/delete", json_body={"wids": [found["wid"]]})
    content = re.sub(
        r"\{\{(dataset|model):([^/}]+)/([^}]+)\}\}",
        lambda match: newest_path(api, mine, match[1], match[2], match[3]),
        json.dumps(template["content"]),
    )
    made = api.must("POST", "/workflow/create", json_body={"name": name, "content": content})["workflow"]
    if template.get("description"):
        api.must("POST", "/workflow/update/description", json_body={"wid": made["wid"], "description": template["description"]})
    share(api, "workflow", made["wid"], reader)
    print(f"   {name}: {'made again' if found else 'made'}, {len(template['content']['operators'])} operators")
    return "made"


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
        owner = team[OWNER]
        print("== what executing takes")
        for login, api in team.items():
            ready_to_execute(api, login, args.unit_uri)
        files = sorted(WORKFLOWS.glob("*.json")) if WORKFLOWS.is_dir() else []
        print(f"== workflows, {OWNER}'s; {READER} may open each" + ("" if files else ": none"))
        mine = {kind: owned(owner, kind) for kind in ("dataset", "model")}
        existing = {
            answer["workflow"]["name"]: answer["workflow"]
            for answer in owner.must("GET", "/workflow/list")
            if answer["isOwner"]
        }
        reader = team[READER].claims["email"]
        workflows = [load_workflow(owner, file, mine, existing, reader, args.replace) for file in files]
    except Failure as failure:
        sys.exit(f"load.py: {failure}")
    except urllib.error.URLError as error:
        sys.exit(f"load.py: cannot reach {gw}: {error.reason}")

    print("== not loaded")
    print(f"   {data / 'uploads' / 'SIM-B0041_cell_candidates.csv'}: a file on disk, for the demo to attach")
    made = len(outcomes) - outcomes.count("there")
    print(
        f"\n{len(outcomes)} datasets and models: {made} made, {outcomes.count('there')} there already. "
        f"Workflows: {workflows.count('made')} made, {workflows.count('there')} there already."
    )
    logins = ", or ".join(f"{login} ({who['password']})" for login, who in PEOPLE.items())
    print(f"Sign in at {gw} as {logins}.")


if __name__ == "__main__":
    main()
