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

# The Bio MCP service: biomedical tools for the agent, such as a search of PubMed, over MCP's streamable HTTP.
# Built from the repository root, as the agent service's image is:
#   docker build -f bio-mcp-service/Dockerfile .

FROM docker.io/oven/bun:1.3.3-alpine@sha256:d2bc1fbc3afcd3d70afc2bb2544235bf559caae2a3084e9abed126e233797511

WORKDIR /app

COPY bio-mcp-service/package.json bio-mcp-service/bun.lock ./
RUN bun install --frozen-lockfile --production \
 && rm -rf /root/.bun/install/cache

COPY bio-mcp-service/src ./src
COPY bio-mcp-service/tsconfig.json ./
COPY LICENSE NOTICE DISCLAIMER ./

USER bun

# Where the agent service is told to find it: AGENT_MCP_SERVERS names http://<host>:23010/bio-mcp.
ENV PORT=23010 MCP_PATH=/bio-mcp
EXPOSE 23010

CMD ["bun", "run", "src/index.ts"]
