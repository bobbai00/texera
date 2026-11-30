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

# The React app as an image: nginx serving the build at /alpha/, the path the app is built for. Built from the
# repository root, since the app takes its logo and the operators' icons from the Angular app's assets:
#   docker build -f frontend-react/Dockerfile -t texera/react-frontend .
# Dockerfile.dockerignore beside this file says what of the repository the build is given.
# A deployment's gateway sends /alpha to the image. What the app asks for besides (/api, /wsapi,
# /shared-editing) goes to the services behind the same gateway, so the image is told nothing about them.

FROM docker.io/library/node:24.19.0-slim@sha256:a9f5f7c91a432850b2a8a7797adf5eadb6c733ceed61167806cee7ea7fbc29df AS build
WORKDIR /src/frontend-react
COPY frontend-react/package.json frontend-react/yarn.lock frontend-react/.yarnrc.yml ./
RUN corepack enable && yarn install --immutable
COPY frontend/src/assets/logos /src/frontend/src/assets/logos
COPY frontend/src/assets/operator_images /src/frontend/src/assets/operator_images
COPY frontend-react/ ./
RUN yarn build

FROM docker.io/library/nginx:1.30.5-alpine@sha256:0985e772fb9f729e6fa0980da05fca5d9c468e870eed43071545afa9d2e27d94
COPY frontend-react/nginx.conf /etc/nginx/nginx.conf
COPY --from=build /src/frontend-react/dist /srv/frontend-react/dist
USER nginx
EXPOSE 8080
