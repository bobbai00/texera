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

-- The S3 implementation of versioned file storage (storage.versioned-file.type = s3) keeps the
-- files and version manifests of each repository in S3, and in these tables each repository's
-- newest version and the changes staged on top of it.
CREATE TABLE IF NOT EXISTS texera_db.versioned_file_repository
(
    name              VARCHAR(128) PRIMARY KEY,
    head_version_hash VARCHAR(64)  DEFAULT NULL
);

-- A staged upload names the object that holds its bytes; a staged removal has no object.
CREATE TABLE IF NOT EXISTS texera_db.versioned_file_staged_change
(
    repository_name VARCHAR(128) NOT NULL,
    path            TEXT         NOT NULL,
    object_key      TEXT         DEFAULT NULL,
    size_bytes      BIGINT       DEFAULT NULL,
    etag            TEXT         DEFAULT NULL,
    staged_at       TIMESTAMPTZ  NOT NULL DEFAULT now(),

    PRIMARY KEY (repository_name, path),

    FOREIGN KEY (repository_name) REFERENCES texera_db.versioned_file_repository(name) ON DELETE CASCADE,

    CONSTRAINT chk_versioned_file_staged_change_upload
        CHECK ((object_key IS NULL) = (size_bytes IS NULL)
           AND (object_key IS NULL) = (etag IS NULL))
);

COMMIT;
