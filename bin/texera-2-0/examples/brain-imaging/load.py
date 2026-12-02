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

"""Puts a brain-imaging lab's demo, as prepare.py wrote it, into a Texera stack: a project of bob's
with its four datasets and three models, each with all its files in one version, two workflows the
team already made, and alice on its team, so that the agent may make and change things in it when
she asks in a chat bob shares.

    python3 load.py --data ~/texera-prototype-brain-imaging --gw http://localhost:28088
    python3 load.py --data ~/texera-prototype-brain-imaging --gw http://localhost:28088 --project "Brain imaging lab 2"
    python3 load.py --data ~/texera-prototype-brain-imaging --gw https://texera.example.edu --look ~/texera-diabetes/brand

bob then works in the project: his first page is its chat. What is already there by name is left
as it is, so a second run adds only what is missing. uploads/another_brain_spots.csv stays a file
on disk, for someone to bring to the chat.

The last line printed is the project's address. Only the standard library is used.
"""

import argparse
import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from loading import Person, dataset, folders, look_of, mark, model, project_named, summary, wear_everywhere, workflow  # noqa: E402

PROJECT = "Brain imaging lab"
PROJECT_DESCRIPTION = (
    "A lab that scans whole mouse brains to see which regions send signals to CA1, in the hippocampus: "
    "the bright spots a scan finds, the spots checked by eye, and the model that tells a neuron from junk."
)
# Names as the demo's instructions say them, by the folder prepare.py wrote.
NAMES = {
    "mouse-brain-spots": "Mouse-brain-spots",
    "checked-spots": "Checked-spots",
    "brain-regions": "Brain-regions",
    "published-input-strengths": "Published-input-strengths",
    "neuron-finder": "Neuron-finder",
    "neuron-density": "Neuron-density",
    "connection-strength-index": "Connection-strength-index",
}


def team_workflows(person: Person, project: str, datasets: dict[str, str]) -> list[str]:
    """Two summaries the team already made, so that the lab shows work of its own beside the demo's."""
    return [
        workflow(
            person,
            project,
            "Checked spots by kind",
            "How many of the checked spots are neurons, and how many are each kind of junk, with their mean size.",
            f"{datasets['checked-spots']}@1/files/checked_spots.csv",
            [summary(["label"], ["spots = count(*)", "mean_diameter_um = avg(diameter_um)"])],
        ),
        workflow(
            person,
            project,
            "Brain regions by part of the brain",
            "How many of the atlas's regions each part of the brain has, and their volume together.",
            f"{datasets['brain-regions']}@1/files/brain_regions.csv",
            [summary(["division_name"], ["regions = count(*)", "volume_mm3 = sum(volume_mm3)"])],
        ),
    ]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=pathlib.Path, default=pathlib.Path.home() / "texera-prototype-brain-imaging", help="the folder prepare.py wrote")
    ap.add_argument("--gw", default="http://localhost:8088", help="the gateway")
    ap.add_argument("--owner", default="bob", help="whose project it is (passwords: the dev stack's, or TEXERA_PASSWORDS)")
    ap.add_argument("--team", default="alice", help="who else works in the lab, names separated by commas; empty for nobody")
    ap.add_argument("--project", default=PROJECT, help="the project's name")
    ap.add_argument(
        "--look",
        type=pathlib.Path,
        help="a brand folder (brand.json, logo-small.png, logo-large.png) whose look the whole deployment wears, "
        "the sign-in page included, given as texera-admin",
    )
    args = ap.parse_args()
    gw = args.gw.rstrip("/")
    data = args.data.expanduser()
    if not (data / "datasets").is_dir() or not (data / "models").is_dir():
        sys.exit(f"load.py: {data} has no datasets/ and models/: run prepare.py --out {data} first")
    owner = Person(gw, args.owner)

    print(f"== the project, {args.owner}'s")
    project = project_named(owner, args.project, PROJECT_DESCRIPTION)
    print(f"   {args.project}: {project}")
    for name in filter(None, args.team.split(",")):
        member = Person(gw, name).must("GET", "/me")["principal"]["pid"]
        owner.must("PUT", f"/resources/{project}/grants/{member}", {"relation": "editor"})
        print(f"   {name} works in it")

    print("== datasets")
    datasets = {folder.name: dataset(owner, project, folder, NAMES.get(folder.name)) for folder in folders(data / "datasets")}
    print("== models")
    models = [model(owner, project, folder, NAMES.get(folder.name)) for folder in folders(data / "models")]
    print("== workflows")
    workflows = team_workflows(owner, project, datasets)
    mark(owner, [*datasets.values(), *models, *workflows])

    preferences = owner.must("GET", "/me").get("preferences") or {}
    owner.must("PUT", "/me/preferences", {**preferences, "project": project})
    print(f"== {args.owner} works in {args.project}")
    if args.look:
        brand = look_of(args.look.expanduser())
        if not brand:
            sys.exit(f"load.py: {args.look} has no brand.json")
        wear_everywhere(gw, brand)
        print(f"== the deployment wears the look of {brand['name']}")
    print(f"   not loaded: {data / 'uploads' / 'another_brain_spots.csv'}, for someone to bring to the chat")
    print(f"\n{gw}/projects/{project}")


if __name__ == "__main__":
    main()
