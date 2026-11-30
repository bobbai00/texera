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

# What this deployment keeps to itself, where the chart's defaults are in the repository: the key Texera's
# services sign tokens with, and the administrator's password. They are in this module's state, and
# deploy.sh hands them to the chart.
resource "random_password" "token_key" {
  length  = 64
  special = false
}

resource "random_password" "administrator" {
  length  = 24
  special = false
}
