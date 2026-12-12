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

# The environment builder (environment-builder/): it makes the builds of Python
# environments with uv. It is the one image that resolves and installs packages, and so the
# one that runs their build code: it holds no credentials, and writes only to the presigned
# address each build is given. A Kubernetes Job runs build.py with the build's spec in
# TEXERA_BUILD_SPEC; on Docker the image runs serve.py, which the computing-unit manager
# sends builds to.

FROM ghcr.io/astral-sh/uv:0.13.14@sha256:c27ad011934a5ce853963fef628d402706dac38f6621bf9ccdae416e8fb225e8 AS uv

# The builder's own Python runs build.py and serve.py, never a build: a build of Default
# installs the Python it names with uv, and every other build runs that one.
FROM docker.io/library/python:3.12-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64

ARG PACKAGE_SNAPSHOT
RUN --mount=type=bind,source=bin/dockerfiles/snapshot,target=/snapshot \
    bash /snapshot/install.sh apt zstd ca-certificates

COPY --from=uv /uv /usr/local/bin/uv

WORKDIR /opt/environment-builder
COPY environment-builder/build.py environment-builder/serve.py ./

# A build is made where every machine unpacks it, so the paths it holds are right there.
RUN useradd --uid 1000 --create-home builder \
 && mkdir -p /var/lib/texera/environments \
 && chown builder /var/lib/texera/environments
USER 1000

ENV PYTHONUNBUFFERED=1
EXPOSE 8090
CMD ["python3", "serve.py"]
