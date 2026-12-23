// Licensed to the Apache Software Foundation (ASF) under one
// or more contributor license agreements.  See the NOTICE file
// distributed with this work for additional information
// regarding copyright ownership.  The ASF licenses this file
// to you under the Apache License, Version 2.0 (the
// "License"); you may not use this file except in compliance
// with the License.  You may obtain a copy of the License at
//
//   http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

// The resource catalog: what every kind of resource has in common (its name, its owner, its
// versions, who it is shared with), the access check, the users a resource is shared with,
// and the kinds that have routes of their own.
import "./core.tsp";
import "./resources.tsp";
import "./access.tsp";
import "./users.tsp";
import "./kinds/conversation.tsp";
import "./kinds/execution.tsp";
import "./kinds/external-resource.tsp";
import "./kinds/project.tsp";
import "./kinds/workflow.tsp";
import "./kinds/environment.tsp";
import "./lineage.tsp";
import "./operator-executions.tsp";
