/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

-- Names are schema-qualified because the two runners disagree about the search path: the
-- liquibase runner in sql/docker-compose.yml strips `SET search_path` out of these files before
-- applying them, while bin/local-dev.sh keeps it.

\c texera_db

SET search_path TO texera_db;

-- A new kind of resource, the project: a place for one piece of work that several people share.
-- It has no table of its own: its name, description, owner and members (its access list) are
-- what every resource has. A resource is in one project at most, named by its new column
-- `project`; whoever the project is shared with has the same level on what is in it, up to
-- WRITE. Deleting a project leaves what was in it in no project.
--
-- The new value of the kinds is added on its own, before the transaction: a value added in a
-- transaction cannot be used until that transaction commits.
ALTER TYPE texera_db.resource_kind_enum ADD VALUE IF NOT EXISTS 'PROJECT';

BEGIN;

ALTER TABLE texera_db.resource
    ADD COLUMN IF NOT EXISTS project INT REFERENCES texera_db.resource(rid) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_resource_project ON texera_db.resource (project)
    WHERE project IS NOT NULL;

COMMIT;
