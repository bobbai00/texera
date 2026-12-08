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

"""Puts what a few more people share into a Texera deployment, so that not everything there is alice's or bob's:
five small datasets and six small models of charlie's, dana's and erin's. Each is shared with alice and bob, whose
lists then say who shared it, by name. Most are also public, for everyone to find and read; one dataset and one
model of dana's are not.

    python3 load.py                                  # into http://127.0.0.1:18080
    python3 load.py --gw http://127.0.0.1:18280
    python3 load.py --replace                        # their datasets and models of these names made again
    python3 load.py --remove                         # their datasets and models of these names deleted

Nothing is prepared first. The datasets are made-up numbers, written here, the same on every run: no real person
is in them. The models are published equations, the files of equations/, computed as written. Each model reads
columns that a dataset of the same person has, so a workflow can put the two together.

charlie, dana and erin sign in with a password, which this script prints: the one below, or, on a deployment others
can reach, one of its own from TEXERA_CHARLIE_PASSWORD and so on. Where an administrator signs in (--admin-user and
--admin-password, texera and texera on a single-node stack), they are registered, let in while the deployment is
invite-only, and given their display names; elsewhere their accounts have to be there already. alice and bob are
the people of the other examples: where the deployment does not have them, nothing is shared with them.

What a person already has by a name is left as it is, so a second run adds only what is missing. --remove deletes
the datasets and models and leaves the three accounts.

Only the standard library is used. The loading itself is ../loading.py, which the examples share.
"""

from __future__ import annotations

import ast
import csv
import json
import math
import pathlib
import random
import sys
import tempfile
import urllib.error

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from loading import ID, Failure, deployment_arguments, load, owned, resource_name, share, sign_team_in  # noqa: E402

EQUATIONS = pathlib.Path(__file__).resolve().parent / "equations"

# The people who share. Each signs in with the login name and the password; the display name is what the apps show.
PEOPLE = {
    "charlie": {"name": "Charlie Rivera", "email": "charlie@example.com", "password": "charlie-password"},
    "dana": {"name": "Dana Whitfield", "email": "dana@example.com", "password": "dana-password"},
    "erin": {"name": "Erin Park", "email": "erin@example.com", "password": "erin-password"},
}
# The people of the other examples, by login: everything here is shared with them.
READERS = {"alice": "alice@example.com", "bob": "bob@example.com"}

MADE_UP = "Made-up numbers for trying things out, the same on every run of the loader: no real person is in them."


def clamp(value: float, low: float, high: float) -> float:
    return max(low, min(high, value))


def lipid_panel(rng: random.Random) -> list:
    """120 clinic patients. Total cholesterol is what LDL, HDL and a fifth of the triglycerides add up to."""
    rows = []
    for number in range(1, 121):
        sex = rng.choice("FM")
        diabetic = rng.random() < 0.3
        hba1c = clamp(rng.gauss(7.8, 1.2) if diabetic else rng.gauss(5.5, 0.35), 4.4, 12.5)
        ldl = clamp(rng.gauss(118, 30), 45, 230)
        hdl = clamp(rng.gauss(57 if sex == "F" else 47, 12), 22, 98)
        triglycerides = clamp(rng.lognormvariate(math.log(150 if diabetic else 115), 0.5), 38, 720)
        rows.append(
            [
                f"LP-{number:04d}",
                rng.randint(28, 82),
                sex,
                round(ldl + hdl + triglycerides / 5),
                round(hdl),
                round(triglycerides),
                round(hba1c, 1),
            ]
        )
    return rows


def glucose_meter(rng: random.Random) -> list:
    """12 people, 14 days, three readings a day."""
    rows = []
    for person in range(1, 13):
        usual = rng.choice([92, 96, 104, 118, 126, 131, 140, 152, 168])
        for day in range(1, 15):
            fasting = rng.gauss(usual, 9)
            readings = (
                ("fasting", fasting),
                ("after_meal", fasting + rng.gauss(48, 18)),
                ("bedtime", fasting + rng.gauss(18, 14)),
            )
            for time_of_day, glucose in readings:
                rows.append([f"GM-{person:02d}", day, time_of_day, round(clamp(glucose, 55, 390))])
    return rows


def kidney_clinic(rng: random.Random) -> list:
    """150 patients of a kidney clinic, three in ten with a kidney that works less well."""
    rows = []
    for number in range(1, 151):
        sex = rng.choice("FM")
        impaired = rng.random() < 0.3
        creatinine = rng.lognormvariate(math.log(0.82 if sex == "F" else 1.0), 0.18)
        if impaired:
            creatinine *= rng.uniform(1.6, 3.8)
        rows.append(
            [
                f"KC-{number:04d}",
                rng.randint(24, 88),
                sex,
                round(clamp(rng.gauss(70 if sex == "F" else 83, 13), 42, 140), 1),
                round(clamp(creatinine, 0.4, 7.5), 2),
                round(clamp(rng.lognormvariate(math.log(140 if impaired else 14), 1.1), 2, 3500)),
                round(clamp(rng.gauss(142 if impaired else 128, 15), 92, 198)),
            ]
        )
    return rows


def dialysis_sessions(rng: random.Random) -> list:
    """8 patients, 12 sessions each: what they weigh going in, with the fluid they gained, and coming out."""
    rows = []
    for patient in range(1, 9):
        dry = clamp(rng.gauss(74, 12), 48, 110)
        for session in range(1, 13):
            before = round(dry + clamp(rng.gauss(2.4, 0.8), 0.6, 4.8), 1)
            after = round(dry + rng.gauss(0.1, 0.2), 1)
            rows.append(
                [
                    f"DL-{patient:02d}",
                    session,
                    before,
                    after,
                    rng.choice([180, 210, 240, 240, 240]),
                    round(before - after, 1),
                ]
            )
    return rows


def community_screening(rng: random.Random) -> list:
    """200 adults at a screening day. Glucose and triglycerides go up a little with weight and age."""
    rows = []
    for number in range(1, 201):
        sex = rng.choice("FM")
        age = rng.randint(18, 79)
        height = clamp(rng.gauss(163 if sex == "F" else 176, 7), 142, 202)
        bmi = clamp(rng.lognormvariate(math.log(26.5), 0.19), 16.5, 48)
        glucose = rng.gauss(90 + 0.9 * (bmi - 25) + 0.2 * (age - 45), 9)
        if rng.random() < 0.07:
            glucose += rng.uniform(35, 110)
        triglycerides = rng.lognormvariate(math.log(max(60, 105 + 4.5 * (bmi - 25))), 0.42)
        rows.append(
            [
                f"CS-{number:04d}",
                age,
                sex,
                round(height),
                round(bmi * (height / 100) ** 2, 1),
                round(clamp(40 + 2 * bmi + (6 if sex == "M" else 0) + rng.gauss(0, 5), 56, 152)),
                round(clamp(glucose, 62, 320)),
                round(clamp(triglycerides, 35, 650)),
            ]
        )
    return rows


# What each person shares with the readers. What is `public` is also for everyone to find and read. A dataset is
# one file of rows, which `rows` makes from a random number generator started at `seed`; a model is one of the
# equations, with the columns it reads and the columns it adds, each with its type.
SHARED = {
    "dataset": [
        {
            "owner": "charlie",
            "public": True,
            "name": "Clinic lipid panel",
            "description": "Made-up data for trying things out: the fasting lipid panel and HbA1c of 120 clinic "
            "patients.",
            "file": "lipid_panel.csv",
            "seed": 11,
            "rows": lipid_panel,
            "columns": {
                "patient_id": "The patient's number in this file",
                "age_years": "Age, years",
                "sex": "F or M",
                "total_cholesterol_mg_dl": "Total cholesterol, mg/dL",
                "hdl_mg_dl": "HDL cholesterol, mg/dL",
                "triglycerides_mg_dl": "Fasting triglycerides, mg/dL",
                "hba1c_percent": "HbA1c, percent",
            },
        },
        {
            "owner": "charlie",
            "public": True,
            "name": "Home glucose meter readings",
            "description": "Made-up data for trying things out: the meter readings of 12 people over two weeks, three "
            "a day: fasting, after a meal and at bedtime.",
            "file": "glucose_meter_readings.csv",
            "seed": 12,
            "rows": glucose_meter,
            "columns": {
                "person_id": "The person's number in this file",
                "day": "The day of the two weeks, 1 to 14",
                "time_of_day": "fasting, after_meal or bedtime",
                "glucose_mg_dl": "The reading, mg/dL",
            },
        },
        {
            "owner": "dana",
            "public": True,
            "name": "Kidney clinic follow-up",
            "description": "Made-up data for trying things out: 150 patients of a kidney clinic, with their weight, "
            "serum creatinine, urine albumin and blood pressure.",
            "file": "kidney_clinic_follow_up.csv",
            "seed": 21,
            "rows": kidney_clinic,
            "columns": {
                "patient_id": "The patient's number in this file",
                "age_years": "Age, years",
                "sex": "F or M",
                "weight_kg": "Weight, kg",
                "creatinine_mg_dl": "Serum creatinine, mg/dL",
                "urine_albumin_mg_g": "Urine albumin-to-creatinine ratio, mg/g",
                "systolic_mm_hg": "Systolic blood pressure, mm Hg",
            },
        },
        {
            "owner": "dana",
            "public": False,
            "name": "Dialysis session log",
            "description": "Made-up data for trying things out: 12 dialysis sessions each of 8 patients, with the "
            "weight before and after and how long the session ran.",
            "file": "dialysis_sessions.csv",
            "seed": 22,
            "rows": dialysis_sessions,
            "columns": {
                "patient_id": "The patient's number in this file",
                "session": "The session, 1 to 12",
                "weight_before_kg": "Weight going in, kg",
                "weight_after_kg": "Weight coming out, kg",
                "minutes": "How long the session ran, minutes",
                "fluid_removed_l": "The weight lost in the session, taken as litres of fluid",
            },
        },
        {
            "owner": "erin",
            "public": True,
            "name": "Community health screening",
            "description": "Made-up data for trying things out: 200 adults measured at a community screening day: "
            "height, weight, waist, fasting glucose and triglycerides.",
            "file": "community_screening.csv",
            "seed": 31,
            "rows": community_screening,
            "columns": {
                "person_id": "The person's number in this file",
                "age_years": "Age, years",
                "sex": "F or M",
                "height_cm": "Height, cm",
                "weight_kg": "Weight, kg",
                "waist_cm": "Waist, cm",
                "fasting_glucose_mg_dl": "Fasting glucose, mg/dL",
                "triglycerides_mg_dl": "Fasting triglycerides, mg/dL",
            },
        },
    ],
    "model": [
        {
            "owner": "charlie",
            "public": True,
            "name": "Estimated average glucose (ADAG)",
            "description": "The average glucose an HbA1c stands for (eAG), in mg/dL and mmol/L: the equation of the "
            "A1c-Derived Average Glucose study.",
            "equation": "estimated_average_glucose.py",
            "inputs": {"hba1c_percent": "double"},
            "outputs": {"eag_mg_dl": "double", "eag_mmol_l": "double"},
        },
        {
            "owner": "charlie",
            "public": True,
            "name": "Friedewald LDL cholesterol",
            "description": "LDL and non-HDL cholesterol from total cholesterol, HDL and fasting triglycerides, where "
            "LDL was not measured.",
            "equation": "friedewald_ldl.py",
            "inputs": {"total_cholesterol_mg_dl": "double", "hdl_mg_dl": "double", "triglycerides_mg_dl": "double"},
            "outputs": {"ldl_mg_dl": "double", "non_hdl_mg_dl": "double"},
        },
        {
            "owner": "dana",
            "public": True,
            "name": "Cockcroft-Gault creatinine clearance",
            "description": "Creatinine clearance (mL/min) from age, sex, weight and serum creatinine: the estimate "
            "that drug doses are adjusted by.",
            "equation": "cockcroft_gault.py",
            "inputs": {"age_years": "integer", "sex": "string", "weight_kg": "double", "creatinine_mg_dl": "double"},
            "outputs": {"creatinine_clearance_ml_min": "double"},
        },
        {
            "owner": "dana",
            "public": False,
            "name": "Albuminuria category (KDIGO)",
            "description": "The KDIGO albuminuria category, A1 to A3, of a urine albumin-to-creatinine ratio, and "
            "what it means.",
            "equation": "albuminuria_category.py",
            "inputs": {"urine_albumin_mg_g": "double"},
            "outputs": {"albuminuria_category": "string", "albuminuria": "string"},
        },
        {
            "owner": "erin",
            "public": True,
            "name": "TyG insulin resistance index",
            "description": "A sign of insulin resistance from fasting triglycerides and fasting glucose, where no "
            "insulin was measured.",
            "equation": "tyg_index.py",
            "inputs": {"triglycerides_mg_dl": "double", "fasting_glucose_mg_dl": "double"},
            "outputs": {"tyg_index": "double"},
        },
        {
            "owner": "erin",
            "public": True,
            "name": "BMI and weight class",
            "description": "Body mass index from height and weight, and the WHO weight class of an adult: "
            "underweight, normal weight, overweight or obese.",
            "equation": "bmi_weight_class.py",
            "inputs": {"height_cm": "double", "weight_kg": "double"},
            "outputs": {"bmi": "double", "weight_class": "string"},
        },
    ],
}


def write_dataset(folder: pathlib.Path, entry: dict) -> None:
    """A dataset's folder, as ../loading.py reads one: its rows, a README that says what each column is, a card."""
    with (folder / entry["file"]).open("w", newline="") as file:
        writer = csv.writer(file)
        writer.writerow(entry["columns"])
        writer.writerows(entry["rows"](random.Random(entry["seed"])))
    table = "\n".join(f"| {column} | {meaning} |" for column, meaning in entry["columns"].items())
    (folder / "README.md").write_text(
        f"# {entry['name']}\n\n{entry['description']}\n\n{MADE_UP}\n\n| Column | Meaning |\n| --- | --- |\n{table}\n"
    )
    card = {"name": entry["name"], "description": entry["description"], "message": "Made-up rows, the same on every run"}
    (folder / "card.json").write_text(json.dumps({**card, "public": entry["public"]}, indent=1))


def write_model(folder: pathlib.Path, entry: dict) -> None:
    """A model's folder, as ../loading.py reads one: the equation, what it reads and adds, a README, a card."""
    source = (EQUATIONS / entry["equation"]).read_text()
    (folder / "model.py").write_text(source)
    attributes = lambda columns: [{"attributeName": name, "attributeType": kind} for name, kind in columns.items()]  # noqa: E731
    contract = {
        "framework": "python",
        "entry": "model.py",
        "inputs": attributes(entry["inputs"]),
        "outputs": attributes(entry["outputs"]),
    }
    (folder / "contract.json").write_text(json.dumps(contract, indent=2) + "\n")
    named = lambda columns: ", ".join(f"`{name}`" for name in columns)  # noqa: E731
    (folder / "README.md").write_text(
        f"# {entry['name']}\n\n{entry['description']}\n\n"
        "A published equation, computed as written: nothing here was fitted.\n\n"
        f"{ast.get_docstring(ast.parse(source))}\n\n"
        f"It reads {named(entry['inputs'])}, and adds {named(entry['outputs'])}. "
        "A row missing any of what it reads gets no value.\n"
    )
    card = {
        "name": entry["name"],
        "description": entry["description"],
        "spec": {"framework": "python", "format": "python", "task": "clinical equation"},
        "message": "The published equation, computed as written",
        "public": entry["public"],
    }
    (folder / "card.json").write_text(json.dumps(card, indent=1))


WRITE = {"dataset": write_dataset, "model": write_model}


def share_all(team: dict, replace: bool) -> list:
    """Makes each person's datasets and models, unless they have them, and lets the readers read them. What was
    done with each."""
    outcomes = []
    with tempfile.TemporaryDirectory() as written:
        for login in PEOPLE:
            api = team[login]
            print(f"== {login}'s datasets and models")
            for kind, entries in SHARED.items():
                mine = owned(api, kind)
                for number, entry in enumerate(e for e in entries if e["owner"] == login):
                    folder = pathlib.Path(written) / login / kind / str(number)
                    folder.mkdir(parents=True)
                    WRITE[kind](folder, entry)
                    outcomes.append(load(api, kind, folder, mine, None, replace))
                # Each is shared with the readers, those of them the deployment has.
                mine = owned(api, kind)
                for entry in entries:
                    if entry["owner"] != login:
                        continue
                    name = resource_name(entry["name"])
                    for reader, email in READERS.items():
                        try:
                            if share(api, kind, mine[name][kind][ID[kind]], email):
                                print(f"   {name}: {reader} may read it now")
                        except Failure as failure:
                            print(f"   {name}: not shared with {reader}: {failure}")
    return outcomes


def remove_all(team: dict) -> int:
    """Deletes each person's datasets and models of these names. How many there were."""
    removed = 0
    for login in PEOPLE:
        api = team[login]
        print(f"== {login}'s datasets and models")
        for kind, entries in SHARED.items():
            mine = owned(api, kind)
            for entry in entries:
                name = resource_name(entry["name"])
                if entry["owner"] == login and name in mine:
                    api.must("DELETE", f"/{kind}/{mine[name][kind][ID[kind]]}")
                    print(f"   {name}: deleted")
                    removed += 1
    return removed


def main() -> None:
    parser = deployment_arguments(__doc__)
    parser.add_argument(
        "--replace",
        action="store_true",
        help="make their datasets and models of these names again, rather than leave them as they are",
    )
    parser.add_argument(
        "--remove",
        action="store_true",
        help="delete their datasets and models of these names, and make none; their accounts stay",
    )
    args = parser.parse_args()
    gw = args.gw.rstrip("/")

    try:
        team = sign_team_in(args, PEOPLE)
        if args.remove:
            print(f"\n{remove_all(team)} datasets and models deleted. The accounts of {', '.join(PEOPLE)} stay.")
            return
        outcomes = share_all(team, args.replace)
    except Failure as failure:
        sys.exit(f"load.py: {failure}")
    except urllib.error.URLError as error:
        sys.exit(f"load.py: cannot reach {gw}: {error.reason}")

    made = len(outcomes) - outcomes.count("there")
    print(f"\n{len(outcomes)} datasets and models: {made} made, {outcomes.count('there')} there already.")
    logins = ", or ".join(f"{login} ({who['password']})" for login, who in PEOPLE.items())
    print(f"Sign in at {gw} as {logins}.")


if __name__ == "__main__":
    main()
