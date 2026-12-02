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

"""Puts the brain-imaging lab back as load.py left it, between rehearsals of the demo: everything in
it that load.py did not put there goes, whoever made it (chats, workflows and their executions, a
dataset someone kept, a unit made in the lab). What load.py loaded and labelled stays, with the
executions of the team's own workflows. It says what would go, and changes nothing until --apply:
read that list first.

    python3 clean.py --gw https://texera.example.edu            # what would go
    python3 clean.py --gw https://texera.example.edu --apply    # gone

Only the standard library is used. Passwords come from TEXERA_PASSWORDS, as for load.py.
"""

import argparse
import pathlib
import sys
import urllib.parse

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from loading import LOADED, Person  # noqa: E402

PROJECT = "Brain imaging lab"
# Deleted in this order, so that nothing goes while something still reads it.
ORDER = ["workflow", "conversation", "dataset", "model", "computing-unit"]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--gw", default="http://localhost:8088", help="the gateway")
    ap.add_argument("--owner", default="bob", help="whose lab it is")
    ap.add_argument("--project", default=PROJECT, help="the lab's name")
    ap.add_argument("--apply", action="store_true", help="really do it")
    args = ap.parse_args()
    owner = Person(args.gw.rstrip("/"), args.owner)
    lab = next((p["metadata"]["rid"] for p in owner.must("GET", "/projects?limit=500")["items"] if p["metadata"]["name"] == args.project), None)
    if not lab:
        sys.exit(f"clean.py: {args.owner} has no project named {args.project}")
    query = urllib.parse.urlencode({"project": lab, "limit": 500})
    items = owner.must("GET", f"/resources?{query}")["items"]
    extra = [i for i in items if i["kind"] in ORDER and LOADED not in (i["metadata"].get("labels") or {})]
    extra.sort(key=lambda i: ORDER.index(i["kind"]))
    if not extra:
        print(f"{args.project}: as load.py left it")
        return
    for item in extra:
        rid, name = item["metadata"]["rid"], item["metadata"]["name"]
        print(f"{'deleting' if args.apply else 'would delete'} {item['kind']} {name}")
        if not args.apply:
            continue
        if item["kind"] == "workflow":
            for execution in owner.must("GET", f"/workflows/{rid}/executions?limit=200")["items"]:
                owner.must("DELETE", f"/workflows/{rid}/executions/{execution['metadata']['rid']}")
        if item["kind"] == "computing-unit":
            owner.call("POST", f"/computing-units/{rid}/terminate", {})
        owner.must("DELETE", f"/resources/{rid}")
    if not args.apply:
        print("nothing changed: run again with --apply")


if __name__ == "__main__":
    main()
