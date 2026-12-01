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

-- A new kind of resource, the external resource: something kept outside Texera that Texera
-- refers to at one revision, for now a public repository on GitHub. Its name and description
-- are in its resource row, like every kind's; its own row says where it is kept, the commit it
-- is pinned at, and the files there.
--
-- The new value of the kinds is added on its own, before the transaction: a value added in a
-- transaction cannot be used until that transaction commits.
ALTER TYPE texera_db.resource_kind_enum ADD VALUE IF NOT EXISTS 'EXTERNAL_RESOURCE';

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'texera_db'
          AND t.typname = 'external_provider_enum'
    ) THEN
        CREATE TYPE texera_db.external_provider_enum AS ENUM ('GITHUB');
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS texera_db.external_resource
(
    rid       INT PRIMARY KEY REFERENCES texera_db.resource(rid) ON DELETE CASCADE,
    provider  texera_db.external_provider_enum NOT NULL,
    url       TEXT NOT NULL,
    revision  VARCHAR(64) NOT NULL,
    ref       VARCHAR(256),
    files     JSONB NOT NULL,
    truncated BOOLEAN NOT NULL DEFAULT false
);

COMMIT;
