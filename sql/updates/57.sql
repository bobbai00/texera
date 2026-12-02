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

-- The lineage: what each workflow version names, a row for each source an operator of it names
-- and each file and function of the source it names. A source is a dataset or model version the
-- operator reads, or a repository, an external resource, whose code the operator was made from.
-- The rows are written with each version from now on; the Dashboard service, as it starts, writes
-- those of each workflow's newest version saved before (WorkflowLineage.backfill). And the
-- executions get an index by their version, which a resource's lineage asks for them by.

BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_type t
        JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'texera_db'
          AND t.typname = 'lineage_relation_enum'
    ) THEN
        CREATE TYPE texera_db.lineage_relation_enum AS ENUM ('READS', 'MADE_FROM');
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS texera_db.lineage
(
    vid         INT NOT NULL,
    operator_id VARCHAR(200) NOT NULL,
    relation    texera_db.lineage_relation_enum NOT NULL,
    rid         INT NOT NULL,
    vno         INT,
    file        TEXT,
    symbol      TEXT,
    FOREIGN KEY (vid) REFERENCES texera_db.workflow_version(vid) ON DELETE CASCADE,
    FOREIGN KEY (rid) REFERENCES texera_db.resource(rid) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_lineage_vid_operator_source ON texera_db.lineage
    (vid, operator_id, relation, rid, COALESCE(vno, 0), md5(COALESCE(file, '')),
     md5(COALESCE(symbol, '')));
CREATE INDEX IF NOT EXISTS idx_lineage_rid ON texera_db.lineage (rid, vno);

CREATE INDEX IF NOT EXISTS idx_workflow_executions_vid ON texera_db.workflow_executions (vid);

COMMIT;
