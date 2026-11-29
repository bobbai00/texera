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

Only the standard library is used.
"""

from __future__ import annotations

import argparse
import base64
import json
import pathlib
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

# The team. Each signs in with the login name and the password; the display name is what the apps show.
PEOPLE = {
    "alice": {"name": "Alice Liddell", "email": "alice@example.com", "password": "alice-password"},
    "bob": {"name": "Bob Builder", "email": "bob@example.com", "password": "bob-password"},
}
OWNER, READER = "alice", "bob"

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


class Failure(Exception):
    """A call the deployment refused, with what it said."""


def claims_of(token: str) -> dict:
    """What a sign-in token says of its holder (JwtAuth.scala): userId, sub (the display name), email, role."""
    payload = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))


class Api:
    """The Texera API through the gateway, as one person or as nobody."""

    def __init__(self, gw: str, token: str | None = None):
        self.gw = gw
        self.token = token
        self.claims = claims_of(token) if token else {}

    def call(self, method: str, path: str, *, query=None, json_body=None, data=None, content_type=None):
        """The status and body of a call. Each query value is encoded once, as the React app's are."""
        url = f"{self.gw}/api{path}"
        if query:
            url += "?" + "&".join(f"{k}={urllib.parse.quote(str(v), safe='')}" for k, v in query.items())
        headers = {"Authorization": f"Bearer {self.token}"} if self.token else {}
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


def sign_in(gw: str, login: str, password: str) -> Api | None:
    """The API as someone, or None where the deployment knows no such login and password."""
    status, body = Api(gw).call("POST", "/auth/login", json_body={"username": login, "password": password})
    if status == 401:
        return None
    if status != 200:
        raise Failure(f"signing in as {login} -> {status}: {body.decode(errors='replace')[:300]}")
    return Api(gw, json.loads(body)["accessToken"])


def person(gw: str, admin: Api | None, login: str) -> Api:
    """Signs someone of the team in: registered first where they have no account, and let in with their display
    name where an administrator is signed in."""
    who = PEOPLE[login]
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


def share(api: Api, kind: str, rid: int, email: str) -> bool:
    """Lets the account with this email read the dataset or model, unless it may already. Whether it was let."""
    shared = api.must("GET", f"/access/{kind}/list/{rid}")
    if any((entry.get("email") or "").lower() == email.lower() for entry in shared):
        return False
    api.must("PUT", f"/access/{kind}/grant/{rid}/{urllib.parse.quote(email, safe='')}/READ")
    return True


def creation(kind: str, name: str, card: dict) -> dict:
    """What creating the dataset or model of a card asks for: private, and downloadable by whoever may read it."""
    if kind == "dataset":
        return {
            "datasetName": name,
            "datasetDescription": card["description"],
            "isDatasetPublic": False,
            "isDatasetDownloadable": True,
        }
    spec = card.get("spec") or {}
    return {
        "modelName": name,
        "modelDescription": card["description"],
        "isModelPublic": False,
        "isModelDownloadable": True,
        "framework": label(spec.get("framework"), FRAMEWORKS),
        "format": label(spec.get("format"), FORMATS),
    }


def load(api: Api, kind: str, folder: pathlib.Path, mine: dict, reader: str, replace: bool) -> str:
    """Makes the dataset or model of a folder, all its files but card.json in one version, unless the owner has
    it already, and lets the reader read it. What it did: "made", "made again" or "there"."""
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
            let = share(api, kind, rid, reader)
            newest = max(versions, key=lambda version: version["creationTime"])["name"]
            print(f"   {name}: there, {newest}" + (f"; {READER} may read it now" if let else ""))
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
    share(api, kind, rid, reader)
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


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument(
        "--data",
        type=pathlib.Path,
        default=pathlib.Path.home() / "texera-diabetes",
        help="the folder prepare.py wrote (default: ~/texera-diabetes)",
    )
    parser.add_argument("--gw", default="http://127.0.0.1:18080", help="the gateway (default: %(default)s)")
    parser.add_argument(
        "--admin-user", default="texera", help="an administrator, to register the team (default: %(default)s)"
    )
    parser.add_argument(
        "--admin-password", default="texera", help="the administrator's password (default: %(default)s)"
    )
    parser.add_argument(
        "--replace",
        action="store_true",
        help="make alice's datasets and models of these names again, rather than leave them as they are",
    )
    args = parser.parse_args()
    gw = args.gw.rstrip("/")
    data = args.data.expanduser()
    if not (data / "datasets").is_dir() or not (data / "models").is_dir():
        sys.exit(f"load.py: {data} has no datasets/ and models/: run prepare.py --out {data} first")

    try:
        admin = sign_in(gw, args.admin_user, args.admin_password)
        if admin is not None and admin.claims["role"] != "ADMIN":
            admin = None
        print("== people" + ("" if admin else f" (no administrator signed in as {args.admin_user})"))
        team = {login: person(gw, admin, login) for login in PEOPLE}
        owner, reader = team[OWNER], team[READER].claims["email"]

        outcomes = []
        for kind, plural in (("dataset", "datasets"), ("model", "models")):
            print(f"== {plural}, {OWNER}'s; {READER} may read each")
            mine = owned(owner, kind)
            for folder in folders(data / plural):
                outcomes.append(load(owner, kind, folder, mine, reader, args.replace))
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
