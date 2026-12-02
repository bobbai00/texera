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

"""What the demos' loaders share: signing in, calling the catalog through the gateway, and making a
dataset or a model from a folder that prepare.py wrote (its files, and a card.json with the name,
the description and the version's message).

Only the standard library is used.
"""

import base64
import json
import os
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

# What a loader puts in a project carries this label: the demo's own work does not, which is how
# clean.py tells them apart.
LOADED = "texera.demo"


def password_of(user: str) -> str:
    """A person's password: on the dev stack their own name (`admin` for the administrator); a
    deployment with passwords of its own gives them in TEXERA_PASSWORDS, a JSON object by name."""
    own = json.loads(os.environ.get("TEXERA_PASSWORDS") or "{}")
    return {"texera-admin": "admin", **own}.get(user, user)


def token(gw: str, user: str) -> str:
    data = urllib.parse.urlencode(
        {
            "grant_type": "password",
            "client_id": "texera-app",
            "username": user,
            "password": password_of(user),
        }
    ).encode()
    with urllib.request.urlopen(
        f"{gw}/auth/realms/texera/protocol/openid-connect/token", data, timeout=60
    ) as r:
        return json.load(r)["access_token"]


class Person:
    """One caller of the catalog API through the gateway."""

    def __init__(self, gw: str, user: str):
        self.gw, self.user, self.token = gw, user, token(gw, user)

    def call(
        self,
        method: str,
        path: str,
        body=None,
        *,
        raw: bytes | None = None,
        content_type: str = "application/json",
    ):
        headers = {
            "Authorization": f"Bearer {self.token}",
            "Content-Type": content_type,
        }
        data = (
            raw
            if raw is not None
            else (None if body is None else json.dumps(body).encode())
        )
        req = urllib.request.Request(
            f"{self.gw}/catalog/v1{path}", method=method, headers=headers, data=data
        )
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                out = r.read()
                return r.status, (json.loads(out) if out[:1] in (b"{", b"[") else out)
        except urllib.error.HTTPError as e:
            out = e.read()
            return e.code, (
                json.loads(out) if out[:1] == b"{" else out.decode(errors="replace")
            )

    def must(self, method: str, path: str, body=None, **kw):
        status, out = self.call(method, path, body, **kw)
        if status // 100 != 2:
            sys.exit(f"{method} {path} -> {status}: {str(out)[:600]}")
        return out


def rid_of(uri: str) -> str:
    return uri.split("/")[-1].split("@")[0]


def named(person: Person, plural: str, project: str, name: str, where: str = "project"):
    """The resource of a kind named so in the project, or what the project can use with `scope`, if there is one."""
    query = urllib.parse.urlencode({where: project, "limit": 500})
    for item in person.must("GET", f"/{plural}?{query}")["items"]:
        if item["metadata"]["name"] == name:
            return item
    return None


def project_named(person: Person, name: str, description: str) -> str:
    """The rid of the person's project of that name, made when they have none."""
    found = next(
        (p for p in person.must("GET", "/projects?limit=500")["items"] if p["metadata"]["name"] == name),
        None,
    )
    made = found or person.must("POST", "/projects", {"name": name, "description": description, "spec": {}})
    return made["metadata"]["rid"]


def folders(parent: pathlib.Path) -> list[pathlib.Path]:
    """The folders under one, in order, and nothing a file browser leaves there."""
    return sorted(p for p in parent.iterdir() if p.is_dir() and not p.name.startswith("."))


def upload(
    person: Person, plural: str, rid: str, folder: pathlib.Path, skip=("card.json",)
) -> None:
    for path in sorted(folder.iterdir()):
        if path.is_file() and path.name not in skip and not path.name.startswith("."):
            kind = "text/csv" if path.suffix == ".csv" else "application/octet-stream"
            person.must(
                "PUT",
                f"/{plural}/{rid}/files/{path.name}",
                raw=path.read_bytes(),
                content_type=kind,
            )


def dataset(person: Person, project: str, folder: pathlib.Path, name: str | None = None) -> str:
    """A dataset version from its folder, named by its card unless a name is given."""
    card = json.loads((folder / "card.json").read_text())
    name = name or card["name"]
    found = named(person, "datasets", project, name)
    if found and found["metadata"]["head"] > 0:
        print(f"   dataset {name}: there, version {found['metadata']['head']}")
        return found["metadata"]["uri"]
    made = found or person.must(
        "POST",
        "/datasets",
        {
            "name": name,
            "description": card["description"],
            "parent": project,
            "spec": {"format": "csv"},
        },
    )
    upload(person, "datasets", made["metadata"]["rid"], folder)
    version = person.must(
        "POST",
        f"/datasets/{made['metadata']['rid']}/commit",
        {"message": card["message"]},
    )
    print(f"   dataset {name}: version {version['vno']}, {len(version['content']['files'])} files")
    return made["metadata"]["uri"]


def model(person: Person, project: str, folder: pathlib.Path, name: str | None = None) -> str:
    """A model version from its folder, named by its card unless a name is given; its contract.json
    says what it reads and adds."""
    card = json.loads((folder / "card.json").read_text())
    name = name or card["name"]
    found = named(person, "models", project, name)
    if found and found["metadata"]["head"] > 0:
        print(f"   model {name}: there, version {found['metadata']['head']}")
        return found["metadata"]["uri"]
    made = found or person.must(
        "POST",
        "/models",
        {
            "name": name,
            "description": card["description"],
            "parent": project,
            "spec": card["spec"],
        },
    )
    upload(person, "models", made["metadata"]["rid"], folder)
    person.must("POST", f"/models/{made['metadata']['rid']}/commit", {"message": card["message"]})
    print(f"   model {name}: {card['metrics']}")
    return made["metadata"]["uri"]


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


def mark(person: Person, uris: list[str]) -> None:
    """Labels what a loader put in a project, keeping any other labels."""
    for uri in uris:
        rid = rid_of(uri)
        labels = person.must("GET", f"/resources/{rid}")["metadata"].get("labels") or {}
        if LOADED not in labels:
            person.must("PATCH", f"/resources/{rid}", {"labels": {**labels, LOADED: "team"}})


def data_url(path: pathlib.Path) -> str:
    return "data:image/png;base64," + base64.b64encode(path.read_bytes()).decode()


def look_of(folder: pathlib.Path) -> dict | None:
    """The look a brand folder gives: brand.json with a `name` and a `description`, logo-small.png
    and logo-large.png; None where the folder has no brand.json."""
    if not (folder / "brand.json").exists():
        return None
    return {
        **json.loads((folder / "brand.json").read_text()),
        "logoUrl": data_url(folder / "logo-small.png"),
        "logoLargeUrl": data_url(folder / "logo-large.png"),
    }


def wear(person: Person, project: str, brand: dict, **defaults) -> None:
    """Gives a project a look, keeping the rest of its settings."""
    spec = person.must("GET", f"/projects/{project}").get("spec") or {}
    spec["branding"] = brand
    if defaults:
        spec["defaults"] = {**(spec.get("defaults") or {}), **defaults}
    person.must("PUT", f"/projects/{project}", {"spec": spec})


def wear_everywhere(gw: str, brand: dict) -> None:
    """Gives the whole deployment a look, the sign-in page included: Texera's, the root project that
    every project inherits from, as its administrator."""
    admin = Person(gw, "texera-admin")
    wear(admin, admin.must("GET", "/me")["rootProject"], brand)
