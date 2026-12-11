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

"""Signs one of the examples' people in, and prints the header an MCP client sends to work as them:

    {"Authorization": "Bearer <token>"}

An MCP client that asks a command for its headers, such as Claude Code (`headersHelper` in the server's entry), runs
this each time it connects. The client then keeps no token, and its sign-in does not run out.

    python3 mcp_headers.py bob                                # at the gateway of the client's MCP endpoint
    python3 mcp_headers.py bob --gw http://127.0.0.1:18280    # at this gateway

The person is one a load.py beside this script names. The gateway is the one the client's MCP endpoint is at, which
Claude Code gives in CLAUDE_CODE_MCP_SERVER_URL, unless --gw names another.

Only the standard library is used.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import pathlib
import sys
import urllib.parse

import loading

EXAMPLES = pathlib.Path(__file__).resolve().parent


def people() -> dict:
    """Everyone the examples name, by login, as the load.py that names them has them."""
    known: dict = {}
    for script in sorted(EXAMPLES.glob("*/load.py")):
        spec = importlib.util.spec_from_file_location(f"{script.parent.name.replace('-', '_')}_load", script)
        example = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(example)
        for login, who in getattr(example, "PEOPLE", {}).items():
            known.setdefault(login, who)
    return known


def gateway(named: str | None) -> str:
    """Where to sign in: the gateway that was named, else the one of the MCP endpoint the client connects to."""
    if named:
        return named.rstrip("/")
    endpoint = urllib.parse.urlsplit(os.environ.get("CLAUDE_CODE_MCP_SERVER_URL", ""))
    if not (endpoint.scheme and endpoint.netloc):
        sys.exit("No gateway: name one with --gw.")
    return f"{endpoint.scheme}://{endpoint.netloc}"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("login", help="one of the examples' people, such as bob")
    parser.add_argument("--gw", help="the gateway (default: the one of CLAUDE_CODE_MCP_SERVER_URL)")
    args = parser.parse_args()

    who = people().get(args.login)
    if who is None:
        sys.exit(f"No example names {args.login}.")
    gw = gateway(args.gw)
    try:
        api = loading.sign_in(gw, args.login, loading.password_of(args.login, who))
    except (loading.Failure, OSError) as failed:
        sys.exit(f"Signing in as {args.login} at {gw} failed: {failed}")
    if api is None:
        sys.exit(f"{gw} knows no {args.login} with the example's password.")
    print(json.dumps({"Authorization": f"Bearer {api.token}"}))


if __name__ == "__main__":
    main()
