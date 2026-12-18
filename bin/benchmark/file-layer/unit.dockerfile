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

# A stand-in for a computing unit's machine: the Python of the unit's image (Ubuntu 24.04,
# Python 3.12), Texera's Python worker with its generated protobuf code, and the clients of
# every mount the benchmark compares. Build it from the repository root:
#
#   docker build -f bin/benchmark/file-layer/unit.dockerfile -t texera-bench-unit .

FROM docker.io/library/ubuntu:24.04 AS proto
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv curl unzip ca-certificates \
 && rm -rf /var/lib/apt/lists/*
COPY bin/protoc-version.txt /tmp/protoc-version.txt
RUN curl -fsSL -o /tmp/protoc.zip \
      "https://github.com/protocolbuffers/protobuf/releases/download/v$(cat /tmp/protoc-version.txt)/protoc-$(cat /tmp/protoc-version.txt)-linux-x86_64.zip" \
 && unzip -q /tmp/protoc.zip -d /usr/local \
 && python3 -m venv /opt/protoc \
 && /opt/protoc/bin/pip install --no-cache-dir -q "betterproto[compiler]==2.0.0b7"
COPY amber/src/main/python /src/amber/src/main/python
COPY amber/src/main/protobuf /src/amber/src/main/protobuf
COPY common/workflow-core/src/main/protobuf /src/common/workflow-core/src/main/protobuf
RUN mkdir -p /src/amber/src/main/python/proto \
 && PATH=/opt/protoc/bin:$PATH protoc --python_betterproto_out=/src/amber/src/main/python/proto \
      -I/usr/local/include -I/src/amber/src/main/protobuf -I/src/common/workflow-core/src/main/protobuf \
      $(find /src/amber/src/main/protobuf /src/common/workflow-core/src/main/protobuf -name '*.proto' | LC_ALL=C sort)

FROM docker.io/library/ubuntu:24.04
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv fuse3 ca-certificates curl zstd \
      procps psmisc attr util-linux \
 && rm -rf /var/lib/apt/lists/* \
 && echo user_allow_other >> /etc/fuse.conf
ARG GEESEFS_VERSION=v0.43.8
ARG JUICEFS_VERSION=1.4.2
RUN curl -fsSL -o /usr/local/bin/geesefs \
      "https://github.com/yandex-cloud/geesefs/releases/download/${GEESEFS_VERSION}/geesefs-linux-amd64" \
 && chmod 755 /usr/local/bin/geesefs \
 && curl -fsSL "https://github.com/juicedata/juicefs/releases/download/v${JUICEFS_VERSION}/juicefs-${JUICEFS_VERSION}-linux-amd64.tar.gz" \
      | tar -xz -C /usr/local/bin juicefs
COPY --from=docker.io/chrislusf/seaweedfs:4.58 /usr/bin/weed /usr/local/bin/weed
COPY --from=proto /src/amber/src/main/python /texera/amber/src/main/python
COPY amber/requirements.txt /texera/requirements.txt
