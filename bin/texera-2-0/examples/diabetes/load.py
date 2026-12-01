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

"""Puts a diabetes research team's project into a Texera stack: the datasets and models prepare.py
wrote, the team's Python operators in operators/, workflows they made, and the teammate who
works in it.

    python load.py --data ~/texera-diabetes                         # http://localhost:8088, alice's, bob on the team
    python load.py --data ~/texera-diabetes --gw http://localhost:28088
    python load.py --data ~/texera-diabetes --team bob,charlie,dave  # a bigger team

What is already there by name is left as it is, so a second run adds only what is missing.

A folder brand/ beside the data gives the project a look of its own: brand.json with a `name` and
a `description`, logo-small.png and logo-large.png. The project then wears them, its description
is that one, and its chats run the platform's agent under the brand's name. --sign-in-page gives
the whole deployment that look as well, the sign-in page included, as its administrator.

Only the standard library is used.
"""

import argparse
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
# What the demos share; clean.py, scenario.py and verify.py reach these names through this module.
from loading import LOADED, Person, dataset, folders, look_of, mark, model, named, project_named, rid_of, wear, wear_everywhere  # noqa: E402,F401

PROJECT = "Diabetes research"
PROJECT_DESCRIPTION = (
    "The team's data, models and tools on diabetes, kidney and liver disease: cohorts followed for "
    "onset and survival, hospital encounters, a national survey of US adults, gene expression of "
    "beta cells, and the clinical equations the field uses."
)
# The operators' names as people say them, by the function each is.
OPERATOR_NAMES = {
    "cgm_metrics": "CGM metrics",
    "roc_auc": "ROC AUC",
    "calibration": "Risk calibration",
    "odds_ratio": "Odds ratio",
}


def workflow(person: Person, project: str, name: str, description: str, file: str, steps: list[dict]) -> str:
    """A workflow the team already made: a scan of a file, and steps in a line; the last keeps its result."""
    found = named(person, "workflows", project, name)
    if found:
        print(f"   {name}: there")
        return found["metadata"]["uri"]
    scan = {"operatorID": "readings", "operatorType": "scan", "operatorProperties": {"file": file}}
    line = [scan, *steps[:-1], {**steps[-1], "viewResult": True}]
    spec = {
        "operators": line,
        "links": [
            {
                "linkID": f"{source['operatorID']}-{target['operatorID']}",
                "source": {"operatorID": source["operatorID"], "portID": "output-0"},
                "target": {"operatorID": target["operatorID"], "portID": "input-0"},
            }
            for source, target in zip(line, line[1:])
        ],
    }
    made = person.must(
        "POST",
        "/workflows",
        {"name": name, "description": description, "parent": project, "spec": spec},
    )
    print(f"   {name}")
    return made["metadata"]["uri"]


def summary(by: list[str], outputs: list[str]) -> dict:
    return {"operatorID": "summary", "operatorType": "aggregate", "operatorProperties": {"by": by, "outputs": outputs}}


def team_workflows(
    person: Person, project: str, datasets: dict[str, str], models: dict[str, str], metrics: str
) -> list[str]:
    """The workflows the team already made: one over each of its main datasets, some through its models."""
    operator = person.must("GET", f"/operators/{rid_of(metrics)}")

    def apply(folder: str) -> dict:
        return {"operatorID": folder, "operatorType": "predict", "operatorProperties": {"model": f"{models[folder]}@1"}}

    survey = "nhanes", "nhanes_2017_2018.csv"
    made = [
        workflow(
            person,
            project,
            "CGM metrics per adolescent",
            "The consensus CGM metrics of each of the seven adolescents with type 1 diabetes.",
            f"{datasets['cgm']}@1/files/cgm.csv",
            [{"operatorID": "summary", "operatorType": f"{metrics}@{operator['metadata']['head']}", "operatorProperties": {}}],
        )
    ]
    summaries = [
        (
            "Onset rate by pregnancies",
            "How often women were diagnosed within five years, by their number of pregnancies.",
            ("pima", "pima_cohort.csv"),
            [summary(["Pregnancies"], ["women = count(*)", "onset_rate = avg(Outcome)"])],
        ),
        (
            "Readmission by HbA1c result",
            "Hospital encounters by the HbA1c result and whether the patient came back.",
            ("hospitals", "encounters.csv"),
            [summary(["A1Cresult", "readmitted"], ["encounters = count(*)"])],
        ),
        (
            "Diabetes by age band",
            "The share of US adults with diabetes or prediabetes, by the survey's age band.",
            ("health-indicators", "health_indicators.csv"),
            [summary(["Age"], ["people = count(*)", "share_with_diabetes = avg(Diabetes_binary)"])],
        ),
        (
            "Diagnosis by gender",
            "How many patients were diagnosed, and how old they were, by gender.",
            ("early-stage", "early_stage.csv"),
            [summary(["diagnosis", "gender"], ["patients = count(*)", "mean_age = avg(age)"])],
        ),
        (
            "Retinopathy image findings",
            "What the retinal images with signs of retinopathy show, against those without.",
            ("retinopathy", "retinal_features.csv"),
            [summary(["signs_of_retinopathy"], ["images = count(*)", "mean_microaneurysms = avg(microaneurysms_1)"])],
        ),
        (
            "Known diabetes in US adults",
            "How many US adults were told they have diabetes, and the HbA1c of each group.",
            survey,
            [summary(["diagnosed_diabetes"], ["people = count(*)", "mean_hba1c = avg(hba1c_pct)"])],
        ),
        (
            "Kidney function of US adults",
            "Each adult's eGFR by the CKD-EPI 2021 equation, and how many stand at each stage of chronic kidney disease.",
            survey,
            [apply("egfr"), summary(["ckd_stage"], ["people = count(*)", "mean_egfr = avg(egfr)"])],
        ),
        (
            "Kidney failure risk by CKD stage",
            "The five-year risk of kidney failure of the US adults with an eGFR under 60, by stage.",
            survey,
            [
                apply("egfr"),
                apply("kidney-failure"),
                summary(["ckd_stage"], ["people = count(*)", "mean_risk_5y = avg(kidney_failure_risk_5y)"]),
            ],
        ),
        (
            "FIB-4 against measured liver stiffness",
            "Whether the FIB-4 band of an adult goes with the stiffness of the liver measured by elastography.",
            survey,
            [apply("fib4"), summary(["fibrosis_band"], ["people = count(*)", "mean_stiffness_kpa = avg(liver_stiffness_kpa)"])],
        ),
        (
            "Fatty Liver Index against measured steatosis",
            "Whether the Fatty Liver Index goes with the fat measured in the liver by elastography.",
            survey,
            [apply("fatty-liver"), summary(["fatty_liver_band"], ["people = count(*)", "mean_cap = avg(liver_steatosis_cap)"])],
        ),
        (
            "Kidney disease with and without diabetes",
            "Patients by diabetes and chronic kidney disease, and their creatinine.",
            ("kidney", "kidney_patients.csv"),
            [summary(["diabetes_mellitus", "diagnosis"], ["patients = count(*)", "mean_creatinine = avg(serum_creatinine)"])],
        ),
        (
            "Liver enzymes by hepatitis C stage",
            "AST and ALT of donors and of people at each stage of hepatitis C liver disease.",
            ("hepatitis-c", "hepatitis_c.csv"),
            [summary(["category"], ["people = count(*)", "mean_ast = avg(ast)", "mean_alt = avg(alt)"])],
        ),
        (
            "Mayo risk by how patients fared",
            "The Mayo risk score of patients with primary biliary cirrhosis, by whether they died, were transplanted or lived.",
            ("biliary-cirrhosis", "biliary_cirrhosis.csv"),
            [apply("mayo-pbc"), summary(["status"], ["patients = count(*)", "mean_risk = avg(mayo_risk)"])],
        ),
        (
            "Beta-cell expression by condition",
            "The mean expression of each gene in beta cells of donors with and without type 2 diabetes.",
            ("beta-cells", "beta_cell_expression.csv"),
            [summary(["gene", "condition"], ["mean_signal = avg(signal)"])],
        ),
    ]
    for name, description, (folder, file), steps in summaries:
        made.append(workflow(person, project, name, description, f"{datasets[folder]}@1/files/{file}", steps))
    return made


def brand_of(data: pathlib.Path) -> dict | None:
    """The look in the data folder's brand/, if it has one."""
    return look_of(data / "brand")


def brand_agent(person: Person, project: str, brand_name: str) -> str:
    """The platform's agent, as the project's own under the brand's name."""
    name = f"{brand_name} Agent"
    platform = named(person, "agent-templates", project, "Texera Agent", where="scope")
    spec = json.loads(json.dumps(platform["spec"]).replace("Texera Agent", name))
    found = named(person, "agent-templates", project, name)
    if found:
        if found["spec"] != spec:
            person.must("PUT", f"/agent-templates/{found['metadata']['rid']}", {"spec": spec})
            print(f"   {name}: brought level with the platform's agent")
        else:
            print(f"   {name}: there")
        return found["metadata"]["uri"]
    made = person.must(
        "POST",
        "/agent-templates",
        {"name": name, "description": platform["metadata"].get("description", ""), "parent": project, "spec": spec},
    )
    print(f"   {name}")
    return made["metadata"]["uri"]


def operator(person: Person, project: str, path: pathlib.Path) -> str:
    function = path.stem
    name = OPERATOR_NAMES.get(function, function)
    code = path.read_text()
    found = named(person, "operators", project, name)
    if found:
        # A list gives an operator's summary; its code is in the operator itself.
        found = person.must("GET", f"/operators/{found['metadata']['rid']}")
        python = (found["spec"].get("implementation") or {}).get("python") or {}
        if python.get("code") == code:
            print(f"   operator {name}: there, version {found['metadata']['head']}")
            return found["metadata"]["uri"]
        spec = {
            **found["spec"],
            "implementation": {"python": {"code": code, "function": function}},
        }
        updated = person.must(
            "PUT",
            f"/operators/{found['metadata']['rid']}",
            {"spec": spec, "message": "the code in operators/"},
        )
        print(f"   operator {name}: version {updated['metadata']['head']}")
        return found["metadata"]["uri"]
    made = person.must(
        "POST",
        "/operators",
        {
            "name": name,
            "parent": project,
            "spec": {
                "group": "Diabetes",
                "implementation": {"python": {"code": code, "function": function}},
            },
        },
    )
    inputs = len(made["spec"].get("inputPorts") or [])
    settings = sorted(made["spec"]["propertiesSchema"]["properties"])
    print(
        f"   operator {name}: {made['spec']['operatorType']}, {inputs} input, settings {', '.join(settings)}"
    )
    return made["metadata"]["uri"]


def main() -> None:
    ap = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    ap.add_argument(
        "--data", type=pathlib.Path, required=True, help="the folder prepare.py wrote"
    )
    ap.add_argument("--gw", default="http://localhost:8088", help="the gateway")
    ap.add_argument(
        "--owner",
        default="alice",
        help="whose project it is (passwords: the dev stack's, or TEXERA_PASSWORDS)",
    )
    ap.add_argument("--team", default="bob", help="who else edits it, names separated by commas; empty for nobody")
    ap.add_argument("--project", default=PROJECT, help="the project's name")
    ap.add_argument(
        "--sign-in-page",
        action="store_true",
        help="give the whole deployment the brand's look as well, as texera-admin",
    )
    args = ap.parse_args()
    gw = args.gw.rstrip("/")
    owner = Person(gw, args.owner)

    print(f"== the project, {args.owner}'s")
    project = project_named(owner, args.project, PROJECT_DESCRIPTION)
    print(f"   {args.project}: {project}")
    for name in filter(None, args.team.split(",")):
        member = Person(gw, name).must("GET", "/me")["principal"]["pid"]
        owner.must(
            "PUT", f"/resources/{project}/grants/{member}", {"relation": "editor"}
        )
        print(f"   {name} edits it")

    print("== datasets")
    datasets = {
        folder.name: dataset(owner, project, folder)
        for folder in folders(args.data / "datasets")
    }
    print("== models")
    models = {folder.name: model(owner, project, folder) for folder in folders(args.data / "models")}
    print("== operators")
    operators = {
        path.stem: operator(owner, project, path)
        for path in sorted((HERE / "operators").glob("*.py"))
    }
    print("== workflows")
    workflows = team_workflows(owner, project, datasets, models, operators["cgm_metrics"])
    loaded = [*datasets.values(), *models.values(), *operators.values(), *workflows]
    brand = brand_of(args.data)
    if brand:
        print(f"== the look of {brand['name']}")
        agent = brand_agent(owner, project, brand["name"])
        loaded.append(agent)
        wear(owner, project, brand, agentTemplate=agent)
        owner.must("PATCH", f"/resources/{project}", {"description": brand["description"]})
        if args.sign_in_page:
            wear_everywhere(gw, brand)
    mark(owner, loaded)
    print(f"\n{gw}/projects/{project}")


if __name__ == "__main__":
    main()
