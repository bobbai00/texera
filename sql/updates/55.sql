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

BEGIN;

-- A result an execution keeps can be reused by a later execution of the workflow, in place of
-- computing it again. The row of a kept result is what finds it: cache_key_hash is the key of
-- its output port, a SHA-256 over the port's operator and everything upstream of it, and
-- result_count, which was never written until now, is set when the execution closes and marks
-- the row as one to reuse. An execution that reuses a result names the same table in a row of
-- its own, with reused_from the execution that wrote it.
--
-- The rows that exist keep both new columns NULL, and no count: none of them is reused.
ALTER TABLE texera_db.operator_port_executions
    ADD COLUMN IF NOT EXISTS cache_key_hash CHAR(64),
    ADD COLUMN IF NOT EXISTS reused_from INT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.table_constraints
        WHERE table_schema = 'texera_db'
          AND table_name = 'operator_port_executions'
          AND constraint_name = 'operator_port_executions_reused_from_fkey'
    ) THEN
        ALTER TABLE texera_db.operator_port_executions
            ADD CONSTRAINT operator_port_executions_reused_from_fkey
            FOREIGN KEY (reused_from) REFERENCES texera_db.workflow_executions(eid) ON DELETE SET NULL;
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_operator_port_executions_cache_key
    ON texera_db.operator_port_executions (cache_key_hash, global_port_id)
    WHERE result_count IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_operator_port_executions_result_uri
    ON texera_db.operator_port_executions (result_uri);

COMMIT;
