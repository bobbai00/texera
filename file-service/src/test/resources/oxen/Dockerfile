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

# An Oxen server from its official release: Oxen publishes no image to a registry.
FROM debian:bookworm-slim
ARG VERSION=0.72.1
ARG SHA256=a309cc03f70dcf401b7cb9b716dd7845bbd79acadefdcedd9f1dc35546b3ca1c
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl libstdc++6 \
    && curl -fsSL -o /tmp/oxen.tar.gz "https://github.com/Oxen-AI/Oxen/releases/download/v${VERSION}/oxen-server-linux-x86_64.tar.gz" \
    && echo "${SHA256}  /tmp/oxen.tar.gz" | sha256sum -c - \
    && tar -xzf /tmp/oxen.tar.gz -C /usr/local/bin \
    && rm -rf /tmp/oxen.tar.gz /var/lib/apt/lists/*
# The history and staging areas of every repository live here, so this has to be a kept volume.
ENV SYNC_DIR=/var/oxen/data RUST_LOG=warn RUST_MIN_STACK=50000000
EXPOSE 3001
CMD ["oxen-server", "start", "-p", "3001", "--config", "/etc/oxen/server.toml"]
