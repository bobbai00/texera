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

"""Puts a diabetes research team's data, as prepare.py wrote it, into a Texera deployment: each folder of
datasets/ becomes a dataset of the File Service, and each folder of models/ a model, fitted or a published
equation, each with all its files in one version. They are alice's, and bob may read them.

    python3 load.py                                  # ~/texera-diabetes into http://127.0.0.1:18080
    python3 load.py --data ~/texera-diabetes --gw http://127.0.0.1:18080
    python3 load.py --replace                        # alice's datasets and models of these names made again

alice and bob sign in with a password, which this script prints. Where an administrator signs in (--admin-user
and --admin-password, texera and texera on a single-node stack), they are registered, let in while the deployment
is invite-only, and given their display names; elsewhere their accounts have to be there already.

What alice already has by a name is left as it is, and only bob's access to it is checked, so a second run adds
only what is missing. A dataset or model of hers that has no version, as a run that stopped midway leaves one, is
made again.

A name in Texera is letters, digits, "_" and "-", so a card's name is written with each run of anything else as
one "-": "Pima diabetes cohort" is Pima-diabetes-cohort. A model's framework and format are the card's where the
File Service knows them, and "other" where it does not, such as an equation's "python".

Left out, as this branch has no place for them: the prototype's operators, workflows, brand, project and computing
unit. uploads/screening_cohort.csv stays a file on disk, for the demo to attach.

Only the standard library is used. The loading itself is ../loading.py, which the examples share.
"""

from __future__ import annotations

import pathlib
import sys
import urllib.error

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from loading import Failure, arguments, load_team  # noqa: E402

# The team. Each signs in with the login name and the password; the display name is what the apps show.
PEOPLE = {
    "alice": {"name": "Alice Liddell", "email": "alice@example.com", "password": "alice-password"},
    "bob": {"name": "Bob Builder", "email": "bob@example.com", "password": "bob-password"},
}
OWNER, READER = "alice", "bob"


def main() -> None:
    args = arguments(__doc__, pathlib.Path.home() / "texera-diabetes", OWNER).parse_args()
    gw = args.gw.rstrip("/")
    data = args.data.expanduser()
    if not (data / "datasets").is_dir() or not (data / "models").is_dir():
        sys.exit(f"load.py: {data} has no datasets/ and models/: run prepare.py --out {data} first")

    try:
        _, outcomes = load_team(args, PEOPLE, OWNER, READER)
    except Failure as failure:
        sys.exit(f"load.py: {failure}")
    except urllib.error.URLError as error:
        sys.exit(f"load.py: cannot reach {gw}: {error.reason}")

    print("== not loaded")
    print(f"   {data / 'uploads' / 'screening_cohort.csv'}: a file on disk, for the demo to attach")
    for left in ("brand", "operators", "workflows"):
        if (data / left).exists():
            print(f"   {data / left}: this deployment has no place for it")
    made = len(outcomes) - outcomes.count("there")
    print(f"\n{len(outcomes)} datasets and models: {made} made, {outcomes.count('there')} there already.")
    logins = ", or ".join(f"{login} ({who['password']})" for login, who in PEOPLE.items())
    print(f"Sign in at {gw} as {logins}.")


if __name__ == "__main__":
    main()
