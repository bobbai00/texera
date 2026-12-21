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

"""What the examples' load.py scripts share: putting a team's data, as a prepare.py wrote it, into a Texera
deployment. Each folder of datasets/ becomes a dataset of the File Service, and each folder of models/ a model,
each with all its files in one version. They are the owner's, and the reader may read them.

Where an example names a project, the owner's project of that name is made, unless the owner has one, and shared
with the reader to read. Everything is then made in it, and what the owner had already is put into it, so the
reader reads all of it through the project. Where an example names none, each thing is shared with the reader.

A folder holds a card.json (the name, the description, the version's message and, for a model, its spec) and the
files of the version. A name in Texera is letters, digits, "_" and "-", so a card's name is written with each run
of anything else as one "-". A model's framework and format are the card's where the File Service knows them, and
"other" where it does not. A dataset or model is private, unless its card says "public": true, which lets everyone
find it and read it.

Each file of the example's workflows/ folder becomes a workflow of the owner's, which the reader may open. It holds
the workflow's name, description and content (WorkflowContent, api/workflow.tsp). The content names each version of
a dataset or a model that it reads by two ids, which a deployment gives when the resource and the version are made,
so the file writes them by the resource's kind and name: a version node's "rid" is the string
"{{rid:<kind>:<name>}}" and its "vno" the string "{{vno:<kind>:<name>}}", where <kind> is dataset or model, such as
"rid": "{{rid:dataset:Checked-spots}}" and "vno": "{{vno:dataset:Checked-spots}}". Each is loaded as a number, which
replaces the quotes too: the id of the owner's dataset or model of that name (its did or mid), and the number of its
newest version among its versions. An operation reads a file of the version through a read whose "file" is the
file's path in the version. An operation whose Python needs an environment that comes with Texera names it by its
key, as the string "{{environment:<key>}}", such as "{{environment:scikit-learn}}" for code that loads a model with
joblib: it is loaded as that environment's id, the number its environment property holds.

People sign in with the passwords their example gives them, or, on a deployment others can reach, with passwords of
its own: TEXERA_<LOGIN>_PASSWORD, such as TEXERA_BOB_PASSWORD (bin/texera-2-0/aws/deploy.sh demo makes them).

Only the standard library is used.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import pathlib
import re
import urllib.error
import urllib.parse
import urllib.request

# The end-to-end tests delete every dataset and workflow whose name starts with this (testDatasetPrefix in
# frontend-react/e2e/support/backend.ts), so nothing here may be named so.
TEST_PREFIX = "e2e-"

# What the File Service takes as a model's framework and format (SUPPORTED_FRAMEWORKS and SUPPORTED_FORMATS in
# ModelResource.scala). Any other is "other".
FRAMEWORKS = {"pytorch", "tensorflow", "onnx", "sklearn", "other"}
FORMATS = {"torchscript", "state-dict", "safetensors", "onnx", "savedmodel", "joblib", "pickle", "other"}

# Files go up in parts of 50 MiB, as the apps send them; every file here is one part.
PART_SIZE = 50 * 1024 * 1024

# What a dataset and a model are called in the File Service's answers and queries.
ID = {"dataset": "did", "model": "mid"}
NAME_PARAMETER = {"dataset": "datasetName", "model": "modelName"}

# The header of a request that makes a resource, naming the project it goes into (Resources.ProjectHeader).
PROJECT_HEADER = "Texera-Project"


class Failure(Exception):
    """A call the deployment refused, with what it said."""


def claims_of(token: str) -> dict:
    """What a sign-in token says of its holder (JwtAuth.scala): userId, sub (the display name), email, role."""
    payload = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


class Api:
    """The Texera API through the gateway, as one person or as nobody. What the person makes goes into `project`,
    the rid of a project of theirs, once it is set."""

    def __init__(self, gw: str, token: str | None = None):
        self.gw = gw
        self.token = token
        self.claims = claims_of(token) if token else {}
        self.project: int | None = None

    def call(self, method: str, path: str, *, query=None, json_body=None, data=None, content_type=None):
        """The status and body of a call. Each query value is encoded once, as the React app's are."""
        url = f"{self.gw}/api{path}"
        if query:
            url += "?" + "&".join(f"{k}={urllib.parse.quote(str(v), safe='')}" for k, v in query.items())
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        if self.project is not None:
            # Only the endpoints that make a resource read it.
            headers[PROJECT_HEADER] = str(self.project)
        if json_body is not None:
            data, content_type = json.dumps(json_body).encode(), "application/json"
        if content_type:
            headers["Content-Type"] = content_type
        if data is None and method in ("POST", "PUT"):
            data = b""
        request = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(request, timeout=600) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()

    def must(self, method: str, path: str, **kwargs):
        """The answer of a call that has to succeed, read as JSON where it is JSON."""
        status, body = self.call(method, path, **kwargs)
        if status // 100 != 2:
            raise Failure(f"{method} /api{path} -> {status}: {body.decode(errors='replace')[:600]}")
        return json.loads(body) if body[:1] in (b"{", b"[") else body.decode(errors="replace")


def password_of(login: str, who: dict) -> str:
    """What someone signs in with: the deployment's own password for them where it has one, else their example's."""
    return os.environ.get(f"TEXERA_{login.upper()}_PASSWORD") or who["password"]


def sign_in(gw: str, login: str, password: str) -> Api | None:
    """The API as someone, or None where the deployment knows no such login and password."""
    status, body = Api(gw).call("POST", "/auth/login", json_body={"username": login, "password": password})
    if status == 401:
        return None
    if status != 200:
        raise Failure(f"signing in as {login} -> {status}: {body.decode(errors='replace')[:300]}")
    return Api(gw, json.loads(body)["accessToken"])


def person(gw: str, admin: Api | None, login: str, who: dict) -> Api:
    """Signs someone of the team in: registered first where they have no account, and let in with their display
    name where an administrator is signed in. `who` has their name, email and password."""
    done = []
    status, body = Api(gw).call(
        "POST", "/auth/register", json_body={"username": login, "email": who["email"], "password": who["password"]}
    )
    if status == 200:
        if not json.loads(body).get("accessToken"):
            raise Failure(f"this deployment checks email addresses: register {login} ({who['email']}) in the app")
        done.append("registered")
    elif not (status == 406 and b"exists already" in body):
        raise Failure(f"registering {login} -> {status}: {body.decode(errors='replace')[:300]}")

    api = sign_in(gw, login, who["password"])
    if api is None:
        raise Failure(f"{login} cannot sign in with the password {who['password']}")
    if admin is not None and (api.claims["role"] == "INACTIVE" or api.claims["sub"] != who["name"]):
        user = next(u for u in admin.must("GET", "/admin/user/list") if u["uid"] == api.claims["userId"])
        role = "REGULAR" if user["role"] == "INACTIVE" else user["role"]
        admin.must(
            "PUT",
            "/admin/user/update",
            json_body={
                "uid": user["uid"],
                "name": who["name"],
                "email": user["email"],
                "role": role,
                "comment": user["comment"],
            },
        )
        done.append("let in" if role != user["role"] else "renamed")
        # A token keeps the role it was issued with.
        api = sign_in(gw, login, who["password"])
    if api.claims["role"] not in ("REGULAR", "ADMIN"):
        raise Failure(
            f"{login}'s account is {api.claims['role']}: an administrator has to let them in "
            "(--admin-user and --admin-password)"
        )
    print(
        f"   {login}: {api.claims['sub']} <{api.claims['email']}>, password {who['password']}"
        f" ({', '.join(done) or 'there'})"
    )
    return api


def resource_name(card_name: str) -> str:
    """A card's name as Texera takes one: letters, digits, "_" and "-", at most 128 of them."""
    name = re.sub(r"-{2,}", "-", re.sub(r"[^A-Za-z0-9_-]+", "-", card_name)).strip("-")[:128]
    if not name:
        raise Failure(f"{card_name!r} has no letter or digit to make a name of")
    if name.lower().startswith(TEST_PREFIX):
        raise Failure(f"{card_name!r} makes the name {name!r}, which the end-to-end tests would delete")
    return name


def label(value: str | None, known: set) -> str | None:
    """A card's framework or format as the File Service takes it: "other" for one it does not know."""
    if not value:
        return None
    value = value.strip().lower()
    return value if value in known else "other"


def owned(api: Api, kind: str) -> dict:
    """The datasets or models the person owns, by name."""
    return {answer[kind]["name"]: answer for answer in api.must("GET", f"/{kind}/list") if answer["isOwner"]}


def upload(api: Api, kind: str, owner_email: str, name: str, path: pathlib.Path) -> None:
    """Stages a file in the dataset or model as the apps do: start a multipart upload, send its parts through
    the File Service, finish. The server decodes filePath twice, so it is encoded twice."""
    content = path.read_bytes()
    where = {
        "ownerEmail": owner_email,
        NAME_PARAMETER[kind]: name,
        "filePath": urllib.parse.quote(path.name, safe=""),
    }
    started = api.must(
        "POST",
        f"/{kind}/multipart-upload",
        query={"type": "init", **where, "fileSizeBytes": len(content), "partSizeBytes": PART_SIZE, "restart": "true"},
        json_body={},
    )
    try:
        for part in started["missingParts"]:
            api.must(
                "POST",
                f"/{kind}/multipart-upload/part",
                query={**where, "partNumber": part},
                data=content[(part - 1) * PART_SIZE : part * PART_SIZE],
                content_type="application/octet-stream",
            )
        api.must("POST", f"/{kind}/multipart-upload", query={"type": "finish", **where}, json_body={})
    except Failure:
        # Frees what the server holds for the upload; the failure that matters is the one raised.
        api.call("POST", f"/{kind}/multipart-upload", query={"type": "abort", **where}, json_body={})
        raise


def share(api: Api, kind: str, rid: int, email: str, privilege: str = "READ") -> bool:
    """Lets the account with this email read the dataset, model or workflow, unless it has access already.
    Whether it was let."""
    shared = api.must("GET", f"/access/{kind}/list/{rid}")
    if any((entry.get("email") or "").lower() == email.lower() for entry in shared):
        return False
    api.must("PUT", f"/access/{kind}/grant/{rid}/{urllib.parse.quote(email, safe='')}/{privilege}")
    return True


def let_read(api: Api, kind: str, rid: int, email: str) -> bool:
    """Lets the reader, the account with this email, read the owner's dataset, model or workflow: through the
    owner's project, which the reader may read, where the owner has one, by putting it there if it is not; else
    by sharing it with them. Whether it changed anything."""
    if api.project is None:
        return share(api, kind, rid, email)
    if (api.must("GET", f"/v1/{kind}s/{rid}").get("project") or {}).get("rid") == api.project:
        return False
    api.must("PUT", f"/v1/{kind}s/{rid}/project", json_body={"project": api.project})
    return True


def load_project(api: Api, project: dict, reader: tuple[str, Api]) -> None:
    """Makes the project, its name and description, as the person's, unless they have one of its name, and lets
    the reader (their login, and the API as them) read it. Whatever the person makes from then on goes into it."""
    reader_login, reader_api = reader
    name = project["name"]
    page = api.must("GET", "/v1/projects", query={"q": name})
    mine = [p for p in page["items"] if p["name"] == name and p["owner"]["uid"] == api.claims["userId"]]
    rid = mine[0]["rid"] if mine else api.must("POST", "/v1/projects", json_body=project)["rid"]
    uid = reader_api.claims["userId"]
    entries = api.must("GET", f"/v1/projects/{rid}/access")["entries"]
    let = all(entry["user"]["uid"] != uid for entry in entries)
    if let:
        api.must("PUT", f"/v1/projects/{rid}/access/{uid}", json_body={"privilege": "READ"})
    api.project = rid
    print(f"   {name}: {'there' if mine else 'made'}" + (f"; {reader_login} may read it now" if let else ""))


def creation(kind: str, name: str, card: dict) -> dict:
    """What creating the dataset or model of a card asks for: private, unless the card says it is public, and
    downloadable by whoever may read it."""
    public = bool(card.get("public"))
    if kind == "dataset":
        return {
            "datasetName": name,
            "datasetDescription": card["description"],
            "isDatasetPublic": public,
            "isDatasetDownloadable": True,
        }
    spec = card.get("spec") or {}
    return {
        "modelName": name,
        "modelDescription": card["description"],
        "isModelPublic": public,
        "isModelDownloadable": True,
        "framework": label(spec.get("framework"), FRAMEWORKS),
        "format": label(spec.get("format"), FORMATS),
    }


def load(
    api: Api, kind: str, folder: pathlib.Path, mine: dict, reader: tuple[str, str] | None, replace: bool
) -> str:
    """Makes the dataset or model of a folder, all its files but card.json in one version, unless the owner has
    it already, and lets the reader (their login and email) read it, where it has one. What it did: "made", "made
    again" or "there"."""
    reader_login, reader_email = reader or (None, None)
    card = json.loads((folder / "card.json").read_text())
    name = resource_name(card["name"])
    files = [
        path
        for path in sorted(folder.iterdir())
        if path.is_file() and path.name != "card.json" and not path.name.startswith(".")
    ]
    outcome = "made"
    found = mine.get(name)
    if found:
        rid = found[kind][ID[kind]]
        versions = api.must("GET", f"/{kind}/{rid}/version/list")
        if versions and not replace:
            let = reader is not None and let_read(api, kind, rid, reader_email)
            newest = max(versions, key=lambda version: version["creationTime"])["name"]
            print(f"   {name}: there, {newest}" + (f"; {reader_login} may read it now" if let else ""))
            return "there"
        api.must("DELETE", f"/{kind}/{rid}")
        outcome = "made again"

    made = api.must("POST", f"/{kind}/create", json_body=creation(kind, name, card))
    rid = made[kind][ID[kind]]
    for path in files:
        upload(api, kind, made["ownerEmail"], name, path)
    version = api.must(
        "POST",
        f"/{kind}/{rid}/version/create",
        data=card["message"].encode(),
        content_type="text/plain; charset=utf-8",
    )
    if reader is not None:
        let_read(api, kind, rid, reader_email)
    said = ""
    if kind == "model":
        spec = card.get("spec") or {}
        model = made["model"]
        said = f"; {model.get('framework')}, {model.get('format')}"
        if (spec.get("framework"), spec.get("format")) != (model.get("framework"), model.get("format")):
            said += f" (the card says {spec.get('framework')}, {spec.get('format')})"
    print(f"   {name}: {outcome}, {version[kind + 'Version']['name']}, {len(files)} files{said}")
    return outcome


def folders(parent: pathlib.Path) -> list:
    """The folders under one, in order, and nothing a file browser leaves there."""
    return sorted(p for p in parent.iterdir() if p.is_dir() and not p.name.startswith("."))


def deployment_arguments(description: str) -> argparse.ArgumentParser:
    """What every load.py is told of the deployment on its command line."""
    parser = argparse.ArgumentParser(description=description, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--gw", default="http://127.0.0.1:18080", help="the gateway (default: %(default)s)")
    parser.add_argument(
        "--admin-user", default="texera", help="an administrator, to register the team (default: %(default)s)"
    )
    parser.add_argument(
        "--admin-password", default="texera", help="the administrator's password (default: %(default)s)"
    )
    return parser


def arguments(description: str, data: pathlib.Path, owner: str) -> argparse.ArgumentParser:
    """What the load.py of a folder that a prepare.py wrote is told on its command line."""
    parser = deployment_arguments(description)
    parser.add_argument(
        "--data",
        type=pathlib.Path,
        default=data,
        help=f"the folder prepare.py wrote (default: {str(data).replace(str(pathlib.Path.home()), '~')})",
    )
    parser.add_argument(
        "--replace",
        action="store_true",
        help=f"make {owner}'s datasets, models and workflows of these names again, rather than leave them as they are",
    )
    return parser


def sign_team_in(args: argparse.Namespace, people: dict) -> dict:
    """Signs a team in, each registered and let in first where they have to be: the API as each, by login."""
    gw = args.gw.rstrip("/")
    admin = sign_in(gw, args.admin_user, args.admin_password)
    if admin is not None and admin.claims["role"] != "ADMIN":
        admin = None
    # A deployment others can reach gives the people passwords of its own, which are not in the example's file.
    for login, who in people.items():
        who["password"] = password_of(login, who)
    print("== people" + ("" if admin else f" (no administrator signed in as {args.admin_user})"))
    return {login: person(gw, admin, login, who) for login, who in people.items()}


def load_team(
    args: argparse.Namespace, people: dict, owner: str, reader: str, project: dict | None = None
) -> tuple[dict, list]:
    """Signs the team in and loads the folder's datasets and models as the owner's, which the reader may read: in
    the owner's project, where a project (its name and description) is given. The team's APIs by login, and what
    was done with each dataset and model."""
    data = args.data.expanduser()
    team = sign_team_in(args, people)
    if project:
        print(f"== project, {owner}'s; {reader} may read it, and all that is in it")
        load_project(team[owner], project, (reader, team[reader]))
    outcomes = []
    for kind, plural in (("dataset", "datasets"), ("model", "models")):
        print(f"== {plural}, {owner}'s; {reader} may read each")
        mine = owned(team[owner], kind)
        for folder in folders(data / plural):
            outcomes.append(load(team[owner], kind, folder, mine, (reader, team[reader].claims["email"]), args.replace))
    return team, outcomes


def newest_version(api: Api, mine: dict, known: dict, kind: str, name: str) -> dict:
    """The ids of the newest version of a dataset or model of the owner's, as a workflow's version node holds them:
    the resource's id, "rid" (its did or mid), and the version's number among its versions, "vno". The ids of each
    are read once, into `known`."""
    if (kind, name) not in known:
        if name not in mine[kind]:
            raise Failure(f"a workflow reads the {kind} {name}, which its owner does not have")
        rid = mine[kind][name][kind][ID[kind]]
        versions = api.must("GET", f"/{kind}/{rid}/version/list")
        if not versions:
            raise Failure(f"a workflow reads the {kind} {name}, which has no version")
        known[(kind, name)] = {"rid": rid, "vno": max(version["vno"] for version in versions)}
    return known[(kind, name)]


def builtin_environment(api: Api, known: dict, key: str) -> str:
    """The id of the environment that comes with Texera of this key, such as scikit-learn. The ids are read once,
    into `known`, from every page of the environments the person may use."""
    if not known:
        cursor = None
        while True:
            page = api.must("GET", "/v1/environments", query={"limit": 100, **({"cursor": cursor} if cursor else {})})
            known.update({item["builtinKey"]: item["rid"] for item in page["items"] if item.get("builtinKey")})
            cursor = page.get("nextCursor")
            if not cursor:
                break
    if key not in known:
        raise Failure(f"a workflow needs the environment {key}, which this Texera does not have")
    return str(known[key])


def load_workflows(team: dict, owner: str, reader: str, folder: pathlib.Path, replace: bool) -> list:
    """Makes the workflow of each file of the folder as the owner's, unless the owner has one of its name, and lets
    the reader open it. What was done with each."""
    api = team[owner]
    files = sorted(folder.glob("*.json")) if folder.is_dir() else []
    print(f"== workflows, {owner}'s; {reader} may open each" + ("" if files else ": none"))
    mine = {kind: owned(api, kind) for kind in ("dataset", "model")}
    existing = {answer["workflow"]["name"]: answer["workflow"] for answer in api.must("GET", "/workflow/list") if answer["isOwner"]}
    email = team[reader].claims["email"]
    environments: dict = {}
    versions: dict = {}
    outcomes = []
    for file in files:
        template = json.loads(file.read_text())
        name = template["name"]
        found = existing.get(name)
        if found and not replace:
            let = let_read(api, "workflow", found["wid"], email)
            print(f"   {name}: there" + (f"; {reader} may open it now" if let else ""))
            outcomes.append("there")
            continue
        # An environment, a string in the file, goes in as its id, a number: the quotes are replaced with it.
        content = re.sub(
            r'"\{\{environment:([a-z0-9-]+)\}\}"',
            lambda match: builtin_environment(api, environments, match[1]),
            json.dumps(template["content"]),
        )
        # So does each id of a version, a string in the file by its resource's kind and name: the owner's resource of
        # that name, and its newest version.
        content = re.sub(
            r'"\{\{(rid|vno):(dataset|model):([^"}]+)\}\}"',
            lambda match: str(newest_version(api, mine, versions, match[2], match[3])[match[1]]),
            content,
        )
        # Only once the content is whole: where a version it reads is not found, the workflow there stays as it was.
        if found:
            api.must("POST", "/workflow/delete", json_body={"wids": [found["wid"]]})
        made = api.must("POST", "/workflow/create", json_body={"name": name, "content": content})["workflow"]
        if template.get("description"):
            api.must("POST", "/workflow/update/description", json_body={"wid": made["wid"], "description": template["description"]})
        let_read(api, "workflow", made["wid"], email)
        print(f"   {name}: {'made again' if found else 'made'}, {len(template['content']['operations'])} operations")
        outcomes.append("made")
    return outcomes
