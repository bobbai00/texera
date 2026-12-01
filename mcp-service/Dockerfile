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

# The Texera MCP Server: the tools of the Texera API for agents, over MCP's streamable HTTP.
# Built from the repository root, as the Bio MCP service's image is:
#   docker build -f mcp-service/Dockerfile .

FROM docker.io/oven/bun:1.3.3-alpine@sha256:d2bc1fbc3afcd3d70afc2bb2544235bf559caae2a3084e9abed126e233797511

WORKDIR /app

COPY mcp-service/package.json mcp-service/bun.lock ./
RUN bun install --frozen-lockfile --production \
 && rm -rf /root/.bun/install/cache

COPY mcp-service/src ./src
COPY mcp-service/tsconfig.json ./
COPY LICENSE NOTICE DISCLAIMER ./

USER bun

# Where an agent finds it: http://<host>:9099/mcp. TEXERA_API_ENDPOINT names the Texera API it calls,
# such as http://gateway:8080/api.
ENV PORT=9099 MCP_PATH=/mcp
EXPOSE 9099

CMD ["bun", "run", "src/index.ts"]
