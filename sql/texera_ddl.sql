-- Licensed to the Apache Software Foundation (ASF) under one
-- or more contributor license agreements.  See the NOTICE file
-- distributed with this work for additional information
-- regarding copyright ownership.  The ASF licenses this file
-- to you under the Apache License, Version 2.0 (the
-- "License"); you may not use this file except in compliance
-- with the License.  You may obtain a copy of the License at
--
--   http://www.apache.org/licenses/LICENSE-2.0
--
-- Unless required by applicable law or agreed to in writing,
-- software distributed under the License is distributed on an
-- "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
-- KIND, either express or implied.  See the License for the
-- specific language governing permissions and limitations
-- under the License.

-- ============================================
-- 0. Specify the database name
--    (defaults to texera_db)
--    Override the name with:
--    psql -v DB_NAME=<alternative_name> ...
-- ============================================
\if :{?DB_NAME}
\else
    \set DB_NAME 'texera_db'
\endif

-- ============================================
-- 1. Drop and recreate the database (psql only)
--    Remove if you already created texera_db
-- ============================================
\c postgres
DROP DATABASE IF EXISTS :"DB_NAME";
CREATE DATABASE :"DB_NAME";

-- ============================================
-- 2. Connect to the new database (psql only)
-- ============================================
\c :"DB_NAME"

CREATE SCHEMA IF NOT EXISTS texera_db;
SET search_path TO texera_db, public;

-- ============================================
-- 3. Drop all tables if they exist
--    (CASCADE handles FK dependencies)
-- ============================================
DROP TABLE IF EXISTS result_source CASCADE;
DROP TABLE IF EXISTS result_version CASCADE;
DROP TABLE IF EXISTS result CASCADE;
DROP TABLE IF EXISTS operator_executions CASCADE;
DROP TABLE IF EXISTS operator_port_executions CASCADE;
DROP TABLE IF EXISTS operator_port_cache CASCADE;
DROP TABLE IF EXISTS user_config CASCADE;
DROP TABLE IF EXISTS auth_provider CASCADE;
DROP TABLE IF EXISTS "user" CASCADE;
DROP TABLE IF EXISTS user_last_active_time CASCADE;
DROP TABLE IF EXISTS workflow CASCADE;
DROP TABLE IF EXISTS workflow_version CASCADE;
DROP TABLE IF EXISTS workflow_executions CASCADE;
DROP TABLE IF EXISTS dataset_upload_session CASCADE;
DROP TABLE IF EXISTS dataset_upload_session_part CASCADE;
DROP TABLE IF EXISTS dataset CASCADE;
DROP TABLE IF EXISTS dataset_version CASCADE;
DROP TABLE IF EXISTS model_upload_session CASCADE;
DROP TABLE IF EXISTS model_upload_session_part CASCADE;
DROP TABLE IF EXISTS model_version CASCADE;
DROP TABLE IF EXISTS model CASCADE;
DROP TABLE IF EXISTS dataset_contributor CASCADE;
DROP TABLE IF EXISTS workflow_user_likes CASCADE;
DROP TABLE IF EXISTS workflow_user_clones CASCADE;
DROP TABLE IF EXISTS workflow_view_count CASCADE;
DROP TABLE IF EXISTS user_action CASCADE;
DROP TABLE IF EXISTS dataset_user_likes CASCADE;
DROP TABLE IF EXISTS dataset_view_count CASCADE;
DROP TABLE IF EXISTS model_user_likes CASCADE;
DROP TABLE IF EXISTS model_view_count CASCADE;
DROP TABLE IF EXISTS site_settings CASCADE;
DROP TABLE IF EXISTS notebook CASCADE;
DROP TABLE IF EXISTS workflow_notebook_mapping CASCADE;
DROP TABLE IF EXISTS user_jupyter CASCADE;
DROP TABLE IF EXISTS execution_environment CASCADE;
DROP TABLE IF EXISTS environment_build CASCADE;
DROP TABLE IF EXISTS environment_version CASCADE;
DROP TABLE IF EXISTS environment CASCADE;
DROP TABLE IF EXISTS computing_unit_node CASCADE;
DROP TABLE IF EXISTS computing_unit_attachment CASCADE;
DROP TABLE IF EXISTS conversation_reads CASCADE;
DROP TABLE IF EXISTS message CASCADE;
DROP TABLE IF EXISTS conversation CASCADE;
DROP TABLE IF EXISTS lineage CASCADE;
DROP TABLE IF EXISTS external_resource CASCADE;
DROP TABLE IF EXISTS resource_access CASCADE;
DROP TABLE IF EXISTS resource CASCADE;

-- ============================================
-- 4. Create PostgreSQL enum types
--    to mimic MySQL ENUM fields
-- ============================================
DROP TYPE IF EXISTS user_role_enum CASCADE;
DROP TYPE IF EXISTS privilege_enum CASCADE;
DROP TYPE IF EXISTS action_enum CASCADE;
DROP TYPE IF EXISTS provider_type_enum CASCADE;
DROP TYPE IF EXISTS default_view_enum CASCADE;

CREATE TYPE user_role_enum AS ENUM ('INACTIVE', 'RESTRICTED', 'REGULAR', 'ADMIN');
CREATE TYPE action_enum AS ENUM ('like', 'unlike', 'view', 'clone');
CREATE TYPE privilege_enum AS ENUM ('NONE', 'READ', 'WRITE');
CREATE TYPE workflow_computing_unit_type_enum AS ENUM ('local', 'kubernetes');
CREATE TYPE workflow_computing_unit_termination_reason_enum AS ENUM ('USER_REQUESTED', 'GARBAGE_COLLECTED');
CREATE TYPE provider_type_enum AS ENUM ('LOCAL', 'GOOGLE', 'ORCID', 'APPLE');
CREATE TYPE user_warehouse_flavor_enum AS ENUM ('local', 'aws');
CREATE TYPE default_view_enum AS ENUM ('CANVAS', 'FORM');
-- Mirrors OutputPort.OutputMode in workflow.proto: a new mode needs a value here, a migration,
-- and a case in ExecutionsMetadataPersistService.outputModeEnumOf.
CREATE TYPE output_mode_enum AS ENUM ('SET_SNAPSHOT', 'SET_DELTA', 'SINGLE_SNAPSHOT');
-- The kinds of resource. A column of the resource table only: it resolves a rid to its kind's
-- table and lets a list span kinds.
DROP TYPE IF EXISTS resource_kind_enum CASCADE;
CREATE TYPE resource_kind_enum AS ENUM
    ('WORKFLOW', 'DATASET', 'MODEL', 'COMPUTING_UNIT', 'WAREHOUSE', 'ENVIRONMENT', 'EXECUTION', 'CONVERSATION',
     'EXTERNAL_RESOURCE', 'PROJECT', 'RESULT');
-- How far a build of an environment version has come (environment_build.status).
DROP TYPE IF EXISTS environment_build_status_enum CASCADE;
CREATE TYPE environment_build_status_enum AS ENUM ('PENDING', 'BUILDING', 'READY', 'FAILED');
-- What a build of an environment version runs on: CPUs only, or GPUs with CUDA.
DROP TYPE IF EXISTS environment_hardware_enum CASCADE;
CREATE TYPE environment_hardware_enum AS ENUM ('CPU', 'GPU');
-- What a node of a computing unit does: the master coordinates the run, a worker runs
-- operators' workers.
DROP TYPE IF EXISTS computing_unit_node_role_enum CASCADE;
CREATE TYPE computing_unit_node_role_enum AS ENUM ('MASTER', 'WORKER');
-- Where an external resource is kept.
DROP TYPE IF EXISTS external_provider_enum CASCADE;
CREATE TYPE external_provider_enum AS ENUM ('GITHUB');
-- What a row of the lineage says of its workflow version: an operation of it reads the resource,
-- a dataset or model version, or was made from the resource's code, a repository.
DROP TYPE IF EXISTS lineage_relation_enum CASCADE;
CREATE TYPE lineage_relation_enum AS ENUM ('READS', 'MADE_FROM');

-- ============================================
-- 5. Create tables
-- ============================================

-- "user" table
CREATE TABLE IF NOT EXISTS "user"
(
    uid                     SERIAL PRIMARY KEY,
    name                    VARCHAR(256) NOT NULL,
    email                   VARCHAR(256) UNIQUE,
    avatar                  VARCHAR(512),
    role                    user_role_enum NOT NULL DEFAULT 'INACTIVE',
    comment                 TEXT,
    account_creation_time   TIMESTAMPTZ NOT NULL DEFAULT now(),
    affiliation             VARCHAR(128),
    joining_reason          VARCHAR(500),
    -- placeholder accounts are auto-created for dataset contributors and carry no credentials until claimed
    is_placeholder          BOOLEAN NOT NULL DEFAULT FALSE
    );

CREATE TABLE IF NOT EXISTS auth_provider
(
    uid               INT                 NOT NULL,
    provider_type     provider_type_enum  NOT NULL,
    provider_id       VARCHAR(256)        NOT NULL,
    password          VARCHAR(256), -- hashed credential; only for LOCAL
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (uid, provider_type),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    CONSTRAINT uq_provider_identity UNIQUE (provider_type, provider_id),
    CONSTRAINT ck_provider_credential CHECK ((provider_type = 'LOCAL') = (password IS NOT NULL))
    );

-- Contributor emails are resolved with lower(email) lookups.
CREATE INDEX idx_user_email_lower ON "user" (lower(email));

-- The system account, uid 0, outside the sequence that numbers everyone else: it owns what
-- comes with Texera, such as the built-in environments. It has no email and no way to sign in,
-- and is never anyone's to share with.
INSERT INTO "user" (uid, name, role) VALUES (0, 'Texera', 'INACTIVE');

-- resource
-- What every kind of resource shares. A kind's own table holds only what is specific to it, in
-- a row with the same id (wid, did, mid, cuid, cid: each is a rid).
--   owner_uid  the own relationship: every resource has exactly one owner
--   created_by who made it; kept when it changes owner
--   created_in the conversation that made it (the creates relationship); NULL when a person
--              made it by hand. Whoever the conversation is shared with has the same level
--              on the resource, up to WRITE (see ResourceAccess).
--   project    the project it is in, a resource of the kind PROJECT; NULL when it is in none.
--              Whoever the project is shared with has the same level on the resource, up to
--              WRITE (see ResourceAccess). Deleting the project leaves what was in it in none.
CREATE TABLE IF NOT EXISTS resource
(
    rid           SERIAL PRIMARY KEY,
    kind          resource_kind_enum NOT NULL,
    name          VARCHAR(256) NOT NULL,
    description   TEXT,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_by    INT,
    owner_uid     INT NOT NULL,
    is_public     BOOLEAN NOT NULL DEFAULT false,
    created_in    INT,
    project       INT,
    FOREIGN KEY (created_by) REFERENCES "user"(uid) ON DELETE SET NULL,
    FOREIGN KEY (owner_uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    FOREIGN KEY (created_in) REFERENCES resource(rid) ON DELETE SET NULL,
    FOREIGN KEY (project) REFERENCES resource(rid) ON DELETE SET NULL
);

CREATE INDEX idx_resource_owner_kind ON resource (owner_uid, kind);
-- A dataset and a model are addressed by their owner and their name in the paths of their files
-- (/dataset/<owner email>/<name>/<version>/<file>), so an owner's names are unique within each.
CREATE UNIQUE INDEX uq_resource_dataset_owner_name ON resource (owner_uid, name) WHERE kind = 'DATASET';
CREATE UNIQUE INDEX uq_resource_model_owner_name ON resource (owner_uid, name) WHERE kind = 'MODEL';
-- An operator names an environment by its owner and its name, so an owner's are unique too.
CREATE UNIQUE INDEX uq_resource_environment_owner_name ON resource (owner_uid, name) WHERE kind = 'ENVIRONMENT';
CREATE INDEX idx_resource_created_in ON resource (created_in) WHERE created_in IS NOT NULL;
CREATE INDEX idx_resource_project ON resource (project) WHERE project IS NOT NULL;

-- resource_access
-- The access relationship: who a resource is shared with, at READ or WRITE. The owner has no
-- row here.
CREATE TABLE IF NOT EXISTS resource_access
(
    rid       INT NOT NULL,
    uid       INT NOT NULL,
    privilege privilege_enum NOT NULL,
    PRIMARY KEY (rid, uid),
    CHECK (privilege <> 'NONE'),
    FOREIGN KEY (rid) REFERENCES resource(rid) ON DELETE CASCADE,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE
);

CREATE INDEX idx_resource_access_uid ON resource_access (uid);

-- user_config
CREATE TABLE IF NOT EXISTS user_config
(
    uid   INT NOT NULL,
    key   VARCHAR(256) NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (uid, key),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE
    );

-- feedback
CREATE TABLE IF NOT EXISTS feedback
(
    fid           SERIAL PRIMARY KEY,
    uid           INT NOT NULL,
    message       TEXT NOT NULL,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE
    );

-- workflow
-- A resource of the kind WORKFLOW (wid is its rid): its name, its description, when it was made,
-- its owner and whether it is public are in its resource row.
CREATE TABLE IF NOT EXISTS workflow
(
    wid                INT PRIMARY KEY,
    content            TEXT NOT NULL,
    last_modified_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    -- Which view the workflow opens in by default (CANVAS or FORM); the form's definition
    -- lives in workflow.content (`formBinding`).
    default_view   default_view_enum NOT NULL DEFAULT 'CANVAS',
    -- resource.is_public is the on/off switch; published_content is the pin. NULL means the public
    -- follows the author's latest content, non-NULL is the frozen copy the public sees instead.
    -- Kept here rather than looked up in workflow_version, so the public copy is read with the workflow.
    -- published_version_id names the version row holding that copy, which is what the revision panel
    -- marks so the author can restore it.
    published_version_id  INT,
    published_content     TEXT,
    published_name        VARCHAR(256),
    published_description TEXT,
    -- Which view the pinned copy opens in: the form's definition rides inside published_content, so
    -- the switch has to freeze with it or the public gets a form view over a copy with no form.
    published_default_view default_view_enum,
    FOREIGN KEY (wid) REFERENCES resource(rid) ON DELETE CASCADE
    );

-- The published columns describe one copy, so the database keeps them together: either all
-- absent, or a whole pinned copy. A pin only means something while the workflow is public, and
-- that flag is in the resource table: WorkflowPublishService keeps the two together, by locking
-- the workflow's resource row before it writes either.
ALTER TABLE workflow
    DROP CONSTRAINT IF EXISTS workflow_pin_is_whole;
ALTER TABLE workflow
    ADD CONSTRAINT workflow_pin_is_whole
        CHECK (
            (published_content IS NULL AND published_name IS NULL
                AND published_description IS NULL AND published_version_id IS NULL
                AND published_default_view IS NULL)
                OR (published_content IS NOT NULL AND published_name IS NOT NULL
                AND published_default_view IS NOT NULL)
            );

-- workflow_version
-- A weak entity: a version is identified by its workflow and vno, numbered 1, 2, 3... within the
-- workflow in the order they are made (Versions.next). vid is the key other tables refer to.
-- content is the whole workflow as that save saved it, never changed once written; a save that
-- only moves nodes makes no version (WorkflowVersionResource.insertVersion).
CREATE TABLE IF NOT EXISTS workflow_version
(
    vid            SERIAL PRIMARY KEY,
    wid            INT NOT NULL,
    vno            INT NOT NULL,
    content        TEXT NOT NULL,
    creation_time  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE CASCADE,
    UNIQUE (wid, vno)
    );

-- workflow_cover_image (optional custom card cover image, stored as a downscaled data URL)
CREATE TABLE IF NOT EXISTS workflow_cover_image
(
    wid   INT PRIMARY KEY,
    image TEXT NOT NULL,
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE CASCADE
    );

-- conversation
-- A chat with the agent: a resource of the kind CONVERSATION (cid is its rid).
--   wid  the workflow the chat works on: one it made, or the one it was opened in
CREATE TABLE IF NOT EXISTS conversation
(
    cid               INT PRIMARY KEY,
    model_type        VARCHAR(128) NOT NULL,
    wid               INT,
    message_count     INT NOT NULL DEFAULT 0,
    last_message_time TIMESTAMP,
    FOREIGN KEY (cid) REFERENCES resource(rid) ON DELETE CASCADE,
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE SET NULL
);

CREATE INDEX idx_conversation_wid ON conversation (wid) WHERE wid IS NOT NULL;

-- message
-- A conversation's messages, in the order they were appended: a weak entity identified by its
-- conversation and seq. content is the message as the AI SDK holds it (a person's text, the
-- agent's text and tool calls, a tool's results), stored as it is and read back as it is: JSON,
-- not JSONB, which would put the keys of an object in an order of its own, and the model must
-- read a tool call exactly as it wrote it.
--   sender_uid  who sent it, for a person's message
--   meta        what the app shows with the message and the model does not read
CREATE TABLE IF NOT EXISTS message
(
    cid           INT NOT NULL,
    seq           INT NOT NULL,
    role          VARCHAR(16) NOT NULL,
    content       JSON NOT NULL,
    sender_uid    INT,
    meta          JSONB,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cid, seq),
    CHECK (role IN ('system', 'user', 'assistant', 'tool')),
    FOREIGN KEY (cid) REFERENCES conversation(cid) ON DELETE CASCADE,
    FOREIGN KEY (sender_uid) REFERENCES "user"(uid) ON DELETE SET NULL
);

-- conversation_reads
-- The reads relationship: what a conversation opened or was handed, by version where the kind
-- has versions (vno 0: no version). A search or a list is not a read.
CREATE TABLE IF NOT EXISTS conversation_reads
(
    cid             INT NOT NULL,
    rid             INT NOT NULL,
    vno             INT NOT NULL DEFAULT 0,
    first_read_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cid, rid, vno),
    FOREIGN KEY (cid) REFERENCES conversation(cid) ON DELETE CASCADE,
    FOREIGN KEY (rid) REFERENCES resource(rid) ON DELETE CASCADE
);

-- external_resource
-- Something kept outside Texera that Texera refers to at one revision, for now a public
-- repository on GitHub: a resource of the kind EXTERNAL_RESOURCE (rid is its rid). Its name and
-- description are in its resource row, as the provider gave them when it was added.
--   url       the address a person opens: https://github.com/<owner>/<repository>
--   revision  the commit it is pinned at; whatever Texera reads of it is read there
--   ref       the branch or tag whose head the revision was when it was added
--   files     the files at the revision, in the order of their paths: [{"path": ..., "size": ...}]
--   truncated whether the provider listed fewer files than the revision holds
CREATE TABLE IF NOT EXISTS external_resource
(
    rid       INT PRIMARY KEY REFERENCES resource(rid) ON DELETE CASCADE,
    provider  external_provider_enum NOT NULL,
    url       TEXT NOT NULL,
    revision  VARCHAR(64) NOT NULL,
    ref       VARCHAR(256),
    files     JSONB NOT NULL,
    truncated BOOLEAN NOT NULL DEFAULT false
);

-- lineage
-- What each workflow version reads: a row for each read of a resource into an operation, from
-- the version's "reads" edges (design/workflow-graph.md). A read of a dataset or model version is
-- READS, with the file it reads, if it reads one; a read of an external resource, a repository
-- whose code the operation was made from, is MADE_FROM, with the file and the function. The rows
-- are written with the version, from its content, in the same transaction
-- (WorkflowLineage.record); a read of a version that is not there gives no row. Disabled
-- operations have rows too.
--   vid          the workflow version
--   operator_id  the operation the resource is read into
--   relation     whether it reads the resource or was made from it
--   rid          the resource
--   vno          the version of the dataset or model; NULL for a repository
--   file         the file in that version or repository, when the read names one
--   symbol       the function in the file, for a repository
CREATE TABLE IF NOT EXISTS lineage
(
    vid         INT NOT NULL,
    operator_id VARCHAR(200) NOT NULL,
    relation    lineage_relation_enum NOT NULL,
    rid         INT NOT NULL,
    vno         INT,
    file        TEXT,
    symbol      TEXT,
    FOREIGN KEY (vid) REFERENCES workflow_version(vid) ON DELETE CASCADE,
    FOREIGN KEY (rid) REFERENCES resource(rid) ON DELETE CASCADE
);

-- Each row once, which is also how a version's rows are found. A missing version, file or
-- function counts as one value; a file and a function are hashed, so a long one fits an entry.
CREATE UNIQUE INDEX uq_lineage_vid_operator_source ON lineage
    (vid, operator_id, relation, rid, COALESCE(vno, 0), md5(COALESCE(file, '')),
     md5(COALESCE(symbol, '')));
-- Which versions name a resource.
CREATE INDEX idx_lineage_rid ON lineage (rid, vno);

-- workflow_computing_unit
-- A resource of the kind COMPUTING_UNIT (cuid is its rid): its name, when it was made and its
-- owner are in its resource row. A unit is used by its owner alone unless the deployment lets
-- units be shared (ComputingUnits.levelOf).
CREATE TABLE IF NOT EXISTS workflow_computing_unit
(
    cuid               INT PRIMARY KEY,
    terminate_time     TIMESTAMP  DEFAULT NULL,
    termination_reason workflow_computing_unit_termination_reason_enum DEFAULT NULL,
    type               workflow_computing_unit_type_enum,
    uri                TEXT NOT NULL DEFAULT '',
    resource           TEXT DEFAULT '',
    FOREIGN KEY (cuid) REFERENCES resource(rid) ON DELETE CASCADE
);

-- does not restrict who may use the image.
CREATE TABLE IF NOT EXISTS cu_image
(
    iid            SERIAL PRIMARY KEY,
    name           VARCHAR(128) NOT NULL,
    -- What the administrator supplied, normalised to an image reference.
    source_ref     VARCHAR(512) NOT NULL,
    -- The digest source_ref resolved to when last validated; an upstream tag can move.
    source_digest  VARCHAR(128),
    status         VARCHAR(16)  NOT NULL DEFAULT 'PENDING'
        CONSTRAINT ck_cu_image_status
            CHECK (status IN ('PENDING', 'VALIDATING', 'READY', 'FAILED')),
    -- What a unit is started from: source_ref pinned to the digest above.
    -- Counts validations of this row, so a retry gets a job name of its own.
    attempt        INT          NOT NULL DEFAULT 0,
    validation_log TEXT,
    created_by     INT,
    creation_time  TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    update_time    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (created_by) REFERENCES "user" (uid) ON DELETE SET NULL,
    UNIQUE (name),
    -- One row per reference; the service's own check is a read-then-write and so cannot
    -- stop two simultaneous registrations of the same link.
    UNIQUE (source_ref)
);

CREATE INDEX IF NOT EXISTS idx_cu_image_source_digest ON cu_image (source_digest);

-- Per-user warehouse registrations (#6870): one row per warehouse a user registered.
-- Base columns only; the assume-role (BYO-S3) columns come in a later change.
CREATE TABLE IF NOT EXISTS user_warehouse
(
    whid                      SERIAL PRIMARY KEY,
    uid                       INT          NOT NULL,
    name                      VARCHAR(128) NOT NULL,
    lakekeeper_warehouse_name VARCHAR(255) NOT NULL UNIQUE,
    lakekeeper_warehouse_id   UUID         NOT NULL,
    flavor                    user_warehouse_flavor_enum NOT NULL,
    s3_bucket                 VARCHAR(255),
    s3_endpoint               VARCHAR(255),
    s3_region                 VARCHAR(64),
    created_at                TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (uid, name),
    FOREIGN KEY (uid) REFERENCES "user" (uid) ON DELETE CASCADE
);

-- computing_unit_node
-- The nodes a computing unit runs on: its master, which coordinates its runs, and the workers it
-- adds for the operators' workers. A local unit has one, its master. A node keeps its role and
-- its size from the unit's creation on; released_at says when it was given back.
--   cpu, memory  Kubernetes quantities: '2', '500m'; '8Gi'
--   gpu          how many GPUs the node has
--   iid          the image it runs (cu_image); NULL for the deployment's own
--   pod_name     the pod it is, on Kubernetes
CREATE TABLE IF NOT EXISTS computing_unit_node
(
    nid         SERIAL PRIMARY KEY,
    cuid        INT NOT NULL,
    role        computing_unit_node_role_enum NOT NULL,
    cpu         VARCHAR(16) NOT NULL,
    memory      VARCHAR(16) NOT NULL,
    gpu         INT NOT NULL DEFAULT 0,
    iid         INT,
    pod_name    VARCHAR(253),
    started_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    released_at TIMESTAMP,
    CHECK (gpu >= 0),
    FOREIGN KEY (cuid) REFERENCES workflow_computing_unit(cuid) ON DELETE CASCADE,
    FOREIGN KEY (iid) REFERENCES cu_image(iid) ON DELETE SET NULL
);

CREATE INDEX idx_computing_unit_node_cuid ON computing_unit_node (cuid);

-- computing_unit_attachment
-- A version of a dataset or of a model that a computing unit reads: its files are linked into
-- the unit's folder of the file space, mounts/<cuid> (design/file-space.md). `uid` asked for
-- it, and the links stay while one who asked may still read the resource: a sweep takes away
-- the links of a version no row names.
--   whole  every file of the version is linked, not only the files a run named
CREATE TABLE IF NOT EXISTS computing_unit_attachment
(
    cuid        INT       NOT NULL,
    rid         INT       NOT NULL,
    vno         INT       NOT NULL,
    uid         INT       NOT NULL,
    whole       BOOLEAN   NOT NULL DEFAULT FALSE,
    attached_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (cuid, rid, vno, uid),
    FOREIGN KEY (cuid) REFERENCES workflow_computing_unit(cuid) ON DELETE CASCADE,
    FOREIGN KEY (rid) REFERENCES resource(rid) ON DELETE CASCADE,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE
);

-- What is attached of a resource, when it is deleted or unshared.
CREATE INDEX idx_computing_unit_attachment_rid ON computing_unit_attachment (rid);

-- environment
-- A resource of the kind ENVIRONMENT (envid is its rid): the Python an operator runs in, and the
-- packages it runs with. Its name, description, owner and whether it is public are in its
-- resource row; what it holds is in its versions.
--   builtin_key     the key of an environment that comes with Texera ('default', 'plotting',
--                   ...), made from the lists in amber/environments when the Resource Catalog
--                   Service starts; NULL for one a user made. A built-in environment is owned by
--                   the system account and public, and only an administrator adds a version to it.
--   builtin_digest  the digest of the list its newest version from amber/environments was made
--                   from: a release that changes the list adds a version, and a version an
--                   administrator added stays until then
CREATE TABLE IF NOT EXISTS environment
(
    envid          INT PRIMARY KEY,
    builtin_key    VARCHAR(64) UNIQUE,
    builtin_digest CHAR(64),
    CHECK ((builtin_key IS NULL) = (builtin_digest IS NULL)),
    FOREIGN KEY (envid) REFERENCES resource(rid) ON DELETE CASCADE
);

-- environment_version
-- A weak entity: a version is identified by its environment and vno, numbered 1, 2, 3... within
-- the environment in the order they are made (Versions.next). What a version asks for never
-- changes: a change is a new version. Every version is based on another, down to a version of
-- Default, which is based on none and brings Python itself.
--   base_evid     the version this one is based on: what it holds comes with this one, and an
--                 operator that needs the base runs in this one too. NULL for Default's versions
--   python        the Python a version of Default brings, as uv names it ('3.12'); NULL for
--                 every other version, which runs the Python of the Default it is based on
--   requirements  what it adds, one requirement each, as pip reads them ('nltk==3.9.1')
--   gpu           whether it is built for GPUs too, with CUDA builds of packages such as torch
CREATE TABLE IF NOT EXISTS environment_version
(
    evid          SERIAL PRIMARY KEY,
    envid         INT NOT NULL,
    vno           INT NOT NULL,
    base_evid     INT,
    python        VARCHAR(16),
    requirements  TEXT[] NOT NULL DEFAULT '{}',
    gpu           BOOLEAN NOT NULL DEFAULT FALSE,
    creator_uid   INT,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (envid, vno),
    CHECK ((base_evid IS NULL) = (python IS NOT NULL)),
    FOREIGN KEY (envid) REFERENCES environment(envid) ON DELETE CASCADE,
    -- A version others are based on stays, so what they hold stays whole.
    FOREIGN KEY (base_evid) REFERENCES environment_version(evid) ON DELETE RESTRICT,
    FOREIGN KEY (creator_uid) REFERENCES "user"(uid) ON DELETE SET NULL
);

CREATE INDEX idx_environment_version_base ON environment_version (base_evid) WHERE base_evid IS NOT NULL;

-- environment_build
-- A version built for one Python runtime, one kind of hardware and one processor: the packages
-- it adds to the build it stacks on, installed and packed as one archive in object storage
-- (the bucket texera-environments, at builds/<build_key>.tar.zst). The Computing Unit Managing
-- Service builds it in a sandboxed builder, and unpacks the archive into the file space, at
-- environments/<envid>/<vno>/<hardware>-<arch>-<the first 12 of build_key>. Every machine of a
-- computing unit mounts that folder of environments read-only at /var/lib/texera/environments,
-- and runs the build there. The builder builds at that same path, so a build runs unchanged
-- wherever the folder is mounted.
--   runtime_digest  a hash of pyamber's own packages (amber/requirements.txt), which every
--                   build installs or stacks on: a release that changes them builds again
--   hardware        CPU; GPU for a version marked gpu, and for the versions under it
--   arch            the processor: x86_64 or aarch64
--   base_bid        the build of the base version that this one stacks on, for the same
--                   runtime, hardware and processor; NULL for a build of Default
--   status          PENDING until the builder takes it, BUILDING, then READY or FAILED
--   error           why it failed, in uv's words or the builder's
--   attempt         how many times it was started, so a retry gets a builder of its own
--   build_key       a hash of what the build is made from, which names its archive and ends
--                   the name of its folder: known before it is built, so it can be built
--                   where it will run
--   python_full     the Python it runs, exactly ('3.12.11')
--   packages        the lock: every package it runs with, its base's included ('nltk==3.9.1')
--   archive_sha256  the archive's checksum, which the manager checks as it unpacks it
--   archive_bytes   the archive's size
CREATE TABLE IF NOT EXISTS environment_build
(
    bid            SERIAL PRIMARY KEY,
    evid           INT NOT NULL,
    runtime_digest CHAR(64) NOT NULL,
    hardware       environment_hardware_enum NOT NULL,
    arch           VARCHAR(16) NOT NULL,
    base_bid       INT,
    status         environment_build_status_enum NOT NULL DEFAULT 'PENDING',
    error          TEXT,
    attempt        INT NOT NULL DEFAULT 0,
    build_key      CHAR(64) NOT NULL UNIQUE,
    python_full    VARCHAR(32),
    packages       TEXT[],
    archive_sha256 CHAR(64),
    archive_bytes  BIGINT,
    created_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    started_at     TIMESTAMP,
    finished_at    TIMESTAMP,
    UNIQUE (evid, runtime_digest, hardware, arch),
    CHECK (arch IN ('x86_64', 'aarch64')),
    -- A READY build is one the file space holds, unpacked from the archive this names.
    CHECK (status <> 'READY' OR (archive_sha256 IS NOT NULL AND archive_bytes IS NOT NULL AND python_full IS NOT NULL AND packages IS NOT NULL)),
    FOREIGN KEY (evid) REFERENCES environment_version(evid) ON DELETE CASCADE,
    -- A build others stack on stays, as the version it is of does.
    FOREIGN KEY (base_bid) REFERENCES environment_build(bid) ON DELETE RESTRICT
);

-- What the builder's loop reads on every tick: the builds still to start or to watch.
CREATE INDEX idx_environment_build_open ON environment_build (created_at) WHERE status IN ('PENDING', 'BUILDING');
CREATE INDEX idx_environment_build_base ON environment_build (base_bid) WHERE base_bid IS NOT NULL;

-- workflow_executions
-- What the Dashboard service keeps of an execution. What its run does is not here: a computing
-- unit keeps a run's state, statistics, console and results in the lake, and writes no row.
--   vid           the version of the workflow the run sent: the Dashboard keeps what a run sends
--                 as a version, unless the newest holds it already (design/workflow-graph.md,
--                 "Step 4")
--   target        the result it runs up to, by its id on the workflow; NULL for the whole workflow
--   uid           who asked for it: the person, from the app, or the person the agent works for
--                 that asked
--   agent         the agent that asked for it for that person, by its name; NULL for a run a person
--                 asked for themselves
--   cid,          the chat message the agent answered when it asked for the run, by the chat and
--   message_seq   the message's place in it; NULL where it answered none
--   awaits_approval  whether a person has to approve it before it runs, as one that an agent asks
--                 for in manual mode: until then it has no plan and no unit has it. It stays TRUE
--                 for one that is closed without having been approved
--   approver_uid  who approved it; NULL for one nobody was asked about
CREATE TABLE IF NOT EXISTS workflow_executions
(
    eid                 SERIAL PRIMARY KEY,
    vid                 INT NOT NULL,
    target              TEXT,
    uid                 INT NOT NULL,
    agent               VARCHAR(100),
    cid                 INT,
    message_seq         INT,
    awaits_approval     BOOLEAN NOT NULL DEFAULT FALSE,
    approver_uid        INT,
    cuid                INT,
    starting_time       TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,   -- when it was created, or approved
    bookmarked          BOOLEAN DEFAULT FALSE,
    name                VARCHAR(128) NOT NULL DEFAULT 'Untitled Execution',
    log_location        TEXT,              -- where its replay log is, when it keeps one
    whid                INT,
    -- The closing record: written by the Dashboard service when the execution is over.
    outcome             SMALLINT,          -- 3 completed, 4 failed, 5 killed; NULL while open
    outcome_reason      TEXT,              -- why, in words for the user; NULL when the outcome says it all
    ended_at            TIMESTAMP,         -- NULL while open
    -- Whether the outcome is the ending the execution's log holds. FALSE for a verdict the
    -- Dashboard service made without one (unit lost, never started, compile error), which gives
    -- way to the log's ending if the log shows one later.
    outcome_from_log    BOOLEAN NOT NULL DEFAULT FALSE,
    stored_bytes        BIGINT,            -- what its tables in the lake hold: measured at its close, and when its results expire
    results_expired_at  TIMESTAMP,         -- when its results were dropped; its log and statistics stay
    notification        TEXT,              -- {"email","workflowName","workflowUrl"}; NULL sends no email
    CHECK ((cid IS NULL) = (message_seq IS NULL)),
    CHECK (NOT awaits_approval OR (agent IS NOT NULL AND approver_uid IS NULL)),
    FOREIGN KEY (vid) REFERENCES workflow_version(vid) ON DELETE CASCADE,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    -- A chat that is deleted takes its messages with it: the run then names none.
    FOREIGN KEY (cid, message_seq) REFERENCES message(cid, seq) ON DELETE SET NULL,
    FOREIGN KEY (approver_uid) REFERENCES "user"(uid) ON DELETE SET NULL,
    FOREIGN KEY (cuid) REFERENCES workflow_computing_unit(cuid) ON DELETE CASCADE,
    FOREIGN KEY (whid) REFERENCES user_warehouse(whid) ON DELETE SET NULL
);

-- Postgres indexes only the referenced side of a foreign key, so cuid needs its own index for the
-- idle computing unit sweep and every other per-computing-unit lookup on this table.
CREATE INDEX idx_workflow_executions_cuid ON workflow_executions (cuid);
-- And vid, for the executions of a workflow version, which a resource's lineage asks for.
CREATE INDEX idx_workflow_executions_vid ON workflow_executions (vid);

-- What the Dashboard service's closing job reads on every tick: the executions still open, and
-- the ones closed by a verdict of its own whose log may still show how they really ended. What
-- its expiry reads: the closed executions that still hold results.
CREATE INDEX idx_workflow_executions_open ON workflow_executions (eid) WHERE ended_at IS NULL;
CREATE INDEX idx_workflow_executions_verdict ON workflow_executions (ended_at)
    WHERE ended_at IS NOT NULL AND outcome_from_log = FALSE AND results_expired_at IS NULL;
CREATE INDEX idx_workflow_executions_unexpired ON workflow_executions (ended_at)
    WHERE ended_at IS NOT NULL AND results_expired_at IS NULL;

-- execution_environment
-- The environment each Python operator of an execution ran in: the version, and the build of it
-- the computing unit fetched. The Dashboard service writes the rows when it creates the
-- execution, from the plan it hands the unit. Deleting an environment keeps the rows, which
-- still say what ran: its name and the version's number are kept beside the ids.
--   operator_id  the operator's id in the workflow, which the execution's statistics name it by
--   bid          the version's build for the unit's runtime, hardware and processor, which
--                stacks on the builds of the versions under it (environment_build.base_bid). An
--                operator whose results the execution reads from an earlier one is recorded too:
--                they were computed in the same build, as the key they are found by names it
CREATE TABLE IF NOT EXISTS execution_environment
(
    eid              INT NOT NULL,
    operator_id      VARCHAR(512) NOT NULL,
    evid             INT,
    bid              INT,
    environment_name VARCHAR(256) NOT NULL,
    vno              INT NOT NULL,
    PRIMARY KEY (eid, operator_id),
    FOREIGN KEY (eid) REFERENCES workflow_executions(eid) ON DELETE CASCADE,
    FOREIGN KEY (evid) REFERENCES environment_version(evid) ON DELETE SET NULL,
    FOREIGN KEY (bid) REFERENCES environment_build(bid) ON DELETE SET NULL
);

-- Which executions ran in a version, and in a build, which a version's page and the cleaning up
-- of archives ask.
CREATE INDEX idx_execution_environment_evid ON execution_environment (evid) WHERE evid IS NOT NULL;
CREATE INDEX idx_execution_environment_bid ON execution_environment (bid) WHERE bid IS NOT NULL;

-- dataset
-- A resource of the kind DATASET (did is its rid): its name, its description, when it was made,
-- its owner and whether it is public are in its resource row.
CREATE TABLE IF NOT EXISTS dataset
(
    did             INT PRIMARY KEY,
    is_downloadable BOOLEAN NOT NULL DEFAULT TRUE,
    cover_image     varchar(255),
    FOREIGN KEY (did) REFERENCES resource(rid) ON DELETE CASCADE
    );

-- dataset_version
-- A weak entity: a version is identified by its dataset and vno, numbered 1, 2, 3... within the
-- dataset in the order they are made (Versions.next). dvid is the key other tables refer to.
-- Its files are a folder of the file space, datasets/<did>/<vno> (design/file-space.md), and the
-- row is what makes the version exist: digest is the SHA-256 of the folder's manifest, and
-- file_count and size_bytes are what the manifest lists.
CREATE TABLE IF NOT EXISTS dataset_version
(
    dvid          SERIAL PRIMARY KEY,
    did           INT NOT NULL,
    vno           INT NOT NULL,
    creator_uid   INT NOT NULL,
    name          VARCHAR(128) NOT NULL,
    digest        VARCHAR(64) NOT NULL,
    file_count    INT NOT NULL DEFAULT 0,
    size_bytes    BIGINT NOT NULL DEFAULT 0,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (did) REFERENCES dataset(did) ON DELETE CASCADE,
    UNIQUE (did, vno)
    );

-- dataset_contributor
CREATE TABLE IF NOT EXISTS dataset_contributor
(
    cid           SERIAL PRIMARY KEY,
    did           INT NOT NULL,
    name          VARCHAR(256) NOT NULL,
    creator       BOOLEAN NOT NULL DEFAULT FALSE,
    email         VARCHAR(256),
    affiliation   VARCHAR(256),
    comments      TEXT,
    uid           INT,
    FOREIGN KEY (did) REFERENCES dataset(did) ON DELETE CASCADE,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE SET NULL
    );

-- Per-dataset contributor emails are unique (blank emails exempt).
CREATE UNIQUE INDEX idx_dataset_contributor_did_email
    ON dataset_contributor (did, lower(trim(email)))
    WHERE email IS NOT NULL AND trim(email) <> '';

CREATE TABLE IF NOT EXISTS dataset_upload_session
(
    did                 INT          NOT NULL,
    uid                 INT          NOT NULL,
    file_path           TEXT         NOT NULL,
    upload_id           VARCHAR(256) NOT NULL UNIQUE,
    num_parts_requested INT          NOT NULL,
    file_size_bytes     BIGINT       NOT NULL,
    part_size_bytes     BIGINT       NOT NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),

    PRIMARY KEY (uid, did, file_path),

    FOREIGN KEY (did) REFERENCES dataset(did) ON DELETE CASCADE,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,

    CONSTRAINT chk_dataset_upload_session_num_parts_requested_positive
        CHECK (num_parts_requested >= 1),

    CONSTRAINT chk_dataset_upload_session_file_size_bytes_positive
        CHECK (file_size_bytes > 0),

    CONSTRAINT chk_dataset_upload_session_part_size_bytes_positive
        CHECK (part_size_bytes > 0),

    CONSTRAINT chk_dataset_upload_session_part_size_bytes_s3_upper_bound
        CHECK (part_size_bytes <= 5368709120)
);

CREATE TABLE IF NOT EXISTS dataset_upload_session_part
(
    upload_id   VARCHAR(256) NOT NULL,
    part_number INT          NOT NULL,
    etag        TEXT         NOT NULL DEFAULT '',

    PRIMARY KEY (upload_id, part_number),

    CONSTRAINT chk_part_number_positive CHECK (part_number > 0),

    FOREIGN KEY (upload_id)
        REFERENCES dataset_upload_session(upload_id)
        ON DELETE CASCADE
);

-- model
-- A resource of the kind MODEL (mid is its rid): its name, its description, when it was made,
-- its owner and whether it is public are in its resource row.
CREATE TABLE IF NOT EXISTS model
(
    mid             INT PRIMARY KEY,
    is_downloadable BOOLEAN NOT NULL DEFAULT TRUE,
    cover_image     varchar(255),
    framework       VARCHAR(32),
    format          VARCHAR(32),
    FOREIGN KEY (mid) REFERENCES resource(rid) ON DELETE CASCADE
    );

-- model_version
-- A weak entity: a version is identified by its model and vno, numbered 1, 2, 3... within the
-- model in the order they are made (Versions.next). mvid is the key other tables refer to.
-- Its files are a folder of the file space, models/<mid>/<vno>, as a dataset version's are.
CREATE TABLE IF NOT EXISTS model_version
(
    mvid          SERIAL PRIMARY KEY,
    mid           INT NOT NULL,
    vno           INT NOT NULL,
    creator_uid   INT NOT NULL,
    name          VARCHAR(128) NOT NULL,
    digest        VARCHAR(64) NOT NULL,
    file_count    INT NOT NULL DEFAULT 0,
    size_bytes    BIGINT NOT NULL DEFAULT 0,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (mid) REFERENCES model(mid) ON DELETE CASCADE,
    UNIQUE (mid, vno),
    -- FileResolver resolves a version by (mid, name) with fetchOneInto.
    CONSTRAINT uq_model_version_mid_name UNIQUE (mid, name)
    );

-- model_upload_session
CREATE TABLE IF NOT EXISTS model_upload_session
(
    mid                 INT          NOT NULL,
    uid                 INT          NOT NULL,
    file_path           TEXT         NOT NULL,
    upload_id           VARCHAR(256) NOT NULL UNIQUE,
    num_parts_requested INT          NOT NULL,
    file_size_bytes     BIGINT       NOT NULL,
    part_size_bytes     BIGINT       NOT NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),

    PRIMARY KEY (uid, mid, file_path),

    FOREIGN KEY (mid) REFERENCES model(mid) ON DELETE CASCADE,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,

    CONSTRAINT chk_model_upload_session_num_parts_requested_positive
        CHECK (num_parts_requested >= 1),

    CONSTRAINT chk_model_upload_session_file_size_bytes_positive
        CHECK (file_size_bytes > 0),

    CONSTRAINT chk_model_upload_session_part_size_bytes_positive
        CHECK (part_size_bytes > 0),

    CONSTRAINT chk_model_upload_session_part_size_bytes_s3_upper_bound
        CHECK (part_size_bytes <= 5368709120)
);

-- model_upload_session_part
CREATE TABLE IF NOT EXISTS model_upload_session_part
(
    upload_id   VARCHAR(256) NOT NULL,
    part_number INT          NOT NULL,
    etag        TEXT         NOT NULL DEFAULT '',

    PRIMARY KEY (upload_id, part_number),

    CONSTRAINT chk_model_part_number_positive CHECK (part_number > 0),

    FOREIGN KEY (upload_id)
        REFERENCES model_upload_session(upload_id)
        ON DELETE CASCADE
);

-- operator_port_executions
-- The results an execution keeps, one row for each output port whose result the workflow keeps:
-- written by the Dashboard service when it creates the execution, from the plan it hands the
-- computing unit, which writes those tables and no row. With the output mode, the results can be
-- listed without the plan or opening each table (#8994). result_size is not recorded.
--
-- A row is also what a later execution finds a result by, to reuse it instead of computing it
-- again. cache_key_hash is the key of the port: a SHA-256 over its operator and everything
-- upstream of it (CacheKeyUtil), the same in every execution of an unchanged workflow; NULL for
-- a port that is never reused, as in a workflow with a loop. result_count is how many rows the
-- result holds, set when the execution closes, for a port whose operator completed: a row with
-- a count is one a later execution of the workflow by the same user may reuse. An execution
-- that reuses a result keeps no copy of it: it has a row for each saved result it reads, whether
-- or not the workflow keeps that port's result, which names the same table (result_uri), with
-- the count, and reused_from is the execution that wrote the table. A result table is kept for
-- as long as a row or a version of a kept result names it, and dropped once none does.
--
-- A port whose result the workflow keeps (design/workflow-graph.md, "Step 3") has the result's
-- node, name and sources in its row, as the run's workflow had them when the execution was
-- created: once the execution counts the result, which it computed itself, the result becomes a
-- version of that kept result (result_version), unless one has its key already.
--   result_node     the id of the result's node in the workflow
--   result_name     the name the kept result is made with, if this run makes it
--   result_sources  every resource the result was made from (result_source)
CREATE TABLE operator_port_executions
(
    workflow_execution_id INT NOT NULL,
    global_port_id        VARCHAR(200) NOT NULL,
    result_uri            TEXT,
    result_size           BIGINT DEFAULT 0,
    output_mode           output_mode_enum,
    result_count          BIGINT,
    cache_key_hash        CHAR(64),
    reused_from           INT,
    result_node           VARCHAR(200),
    result_name           VARCHAR(256),
    result_sources        INT[],
    PRIMARY KEY (workflow_execution_id, global_port_id),
    FOREIGN KEY (workflow_execution_id) REFERENCES workflow_executions(eid) ON DELETE CASCADE,
    FOREIGN KEY (reused_from) REFERENCES workflow_executions(eid) ON DELETE SET NULL
);

-- What a create looks a port's saved result up by, among the rows that can be reused; and what
-- dropping a result table asks first, whether a row still names it.
CREATE INDEX idx_operator_port_executions_cache_key ON operator_port_executions (cache_key_hash, global_port_id)
    WHERE result_count IS NOT NULL;
CREATE INDEX idx_operator_port_executions_result_uri ON operator_port_executions (result_uri);

-- operator_executions
-- The record of each operation a run had (design/workflow-graph.md, "Step 4"): a row for each
-- operation of the plan an execution was created with, written by the Dashboard service when it
-- creates the execution, and completed when it closes it. An operation the plan did not have,
-- outside what a run up to one result needs, has none. The rest of the record is kept where it
-- is: the operation as it ran is its node in the workflow version the execution names; what it
-- read is that version's reads (lineage), and where the rows of the results it read came from,
-- the rows of the ports that made them (operator_port_executions); what it made, the rows of its
-- own ports; what it ran in, execution_environment.
--   operator_id  the operation's id in the workflow
--   reused       whether the run read saved results of it in place of executing it
--   outcome      how it ended, in the codes of workflow_executions.outcome: 3 completed, 4 failed,
--                5 stopped; NULL while the execution is open, and when how it ended could
--                not be read
--   error        why it failed, in the engine's words
CREATE TABLE IF NOT EXISTS operator_executions
(
    workflow_execution_id INT NOT NULL,
    operator_id           VARCHAR(200) NOT NULL,
    reused                BOOLEAN NOT NULL DEFAULT FALSE,
    outcome               SMALLINT,
    error                 TEXT,
    PRIMARY KEY (workflow_execution_id, operator_id),
    CHECK (outcome IS NULL OR outcome IN (3, 4, 5)),
    FOREIGN KEY (workflow_execution_id) REFERENCES workflow_executions(eid) ON DELETE CASCADE
);

-- result
-- A resource of the kind RESULT (rid is its rid): a result that a workflow keeps
-- (design/workflow-graph.md, "Step 3"). It is made by the first run that computes it, and its
-- owner is whoever asked for that run; its name is its operation's when it was made. It is the
-- result of one node of its workflow, and each run that computes that result anew adds a version.
--   wid   the workflow it is kept in; NULL once the workflow is deleted
--   node  the id of the result's node in the workflow
CREATE TABLE IF NOT EXISTS result
(
    rid  INT PRIMARY KEY REFERENCES resource(rid) ON DELETE CASCADE,
    wid  INT REFERENCES workflow(wid) ON DELETE SET NULL,
    node VARCHAR(200) NOT NULL,
    UNIQUE (wid, node)
);

-- result_version
-- A weak entity: what one run computed of a kept result, numbered 1, 2, 3... within the result
-- in the order they are made (Versions.next). A run makes one only when no version of the result
-- has the key of its port (operator_port_executions.cache_key_hash), so a change to the operation
-- or to anything upstream of it makes a new version, and the old ones stay. A version never
-- changes, and nothing expires it: its table is dropped only once no row and no version names it.
--   eid          the run that computed it; NULL once that run is deleted
--   creator_uid  who asked for the run
--   result_uri   the table that holds its rows, in the namespace of the run that wrote it
--   row_count    how many rows it holds
--   columns      its columns, in their order: [{"attributeName": ..., "attributeType": ...}]
--   output_mode  how the run wrote it, as operator_port_executions.output_mode says: a
--                visualization is one page of HTML, sent whole
--   key_hash     the key of its port; NULL for a run of a plan with a loop, which has none
CREATE TABLE IF NOT EXISTS result_version
(
    rvid          SERIAL PRIMARY KEY,
    rid           INT NOT NULL REFERENCES result(rid) ON DELETE CASCADE,
    vno           INT NOT NULL,
    eid           INT REFERENCES workflow_executions(eid) ON DELETE SET NULL,
    creator_uid   INT NOT NULL,
    creation_time TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    result_uri    TEXT NOT NULL,
    row_count     BIGINT NOT NULL,
    columns       JSONB NOT NULL,
    output_mode   output_mode_enum,
    key_hash      CHAR(64),
    FOREIGN KEY (creator_uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    UNIQUE (rid, vno)
);

-- What a run looks a saved result up by among the versions, and whether a version names a table.
CREATE INDEX idx_result_version_key ON result_version (key_hash) WHERE key_hash IS NOT NULL;
CREATE INDEX idx_result_version_result_uri ON result_version (result_uri);

-- result_source
-- What a kept result was made from: the workflow it is kept in, and each dataset, model and
-- external resource that one of its versions read upstream of it, with what a kept result read
-- upstream was made from. Whoever may read all of them may read the result (ResourceAccess). A
-- source is no foreign key: once one is deleted, its row stays, and only the result's owner may
-- read the result.
CREATE TABLE IF NOT EXISTS result_source
(
    rid    INT NOT NULL REFERENCES result(rid) ON DELETE CASCADE,
    source INT NOT NULL,
    PRIMARY KEY (rid, source)
);

-- operator_port_cache
-- Caches a materialized output port result so it can be reused across executions.
-- A row is identified by (workflow_id, global_port_id, cache_key_hash), where
-- cache_key_hash is a SHA-256 hash of the upstream sub-DAG that produces the port (its
-- operators, their parameters and exec info, schemas, and wiring). cache_key_hash is the
-- lookup key; cache_key_json is the JSON the hash was computed from, kept so a hash match
-- can be confirmed against the full content (collision safety). A different upstream
-- computation (for example an operator parameter or version change) produces a different
-- cache_key_hash and therefore a new row, so existing entries are never overwritten: each
-- row is the result of one specific computation of one port. tuple_count is the result's
-- row count, kept so the coordinator can report a reused region's output stats without a
-- second query to the Iceberg catalog.
CREATE TABLE operator_port_cache
(
    workflow_id         INT NOT NULL,
    global_port_id      VARCHAR(200) NOT NULL,
    cache_key_hash      CHAR(64) NOT NULL,
    cache_key_json      TEXT NOT NULL,
    storage_uri         TEXT NOT NULL,
    tuple_count         BIGINT,
    source_execution_id BIGINT,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (workflow_id, global_port_id, cache_key_hash),
    FOREIGN KEY (workflow_id) REFERENCES workflow(wid) ON DELETE CASCADE
);

-- workflow_user_likes
CREATE TABLE IF NOT EXISTS workflow_user_likes
(
    uid INT NOT NULL,
    wid INT NOT NULL,
    PRIMARY KEY (uid, wid),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE CASCADE
    );

-- workflow_user_clones
CREATE TABLE IF NOT EXISTS workflow_user_clones
(
    uid INT NOT NULL,
    wid INT NOT NULL,
    PRIMARY KEY (uid, wid),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE CASCADE
    );

-- workflow_view_count
CREATE TABLE IF NOT EXISTS workflow_view_count
(
    wid        INT NOT NULL PRIMARY KEY,
    view_count INT NOT NULL DEFAULT 0,
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE CASCADE
    );

-- user_action table
CREATE TABLE IF NOT EXISTS user_action (
    user_action_id BIGSERIAL PRIMARY KEY,
    uid            INTEGER,
    ip             VARCHAR(15),
    action_time    TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    resource_type  VARCHAR(15) NOT NULL,
    resource_id    INTEGER NOT NULL,
    action         texera_db.action_enum NOT NULL,
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE SET NULL
);

-- dataset_user_likes table
CREATE TABLE IF NOT EXISTS dataset_user_likes
(
    uid INTEGER NOT NULL,
    did INTEGER NOT NULL,
    PRIMARY KEY (uid, did),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    FOREIGN KEY (did) REFERENCES dataset(did) ON DELETE CASCADE
    );

-- dataset_view_count table
CREATE TABLE IF NOT EXISTS dataset_view_count
(
    did        INTEGER NOT NULL,
    view_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (did),
    FOREIGN KEY (did) REFERENCES dataset(did) ON DELETE CASCADE
    );

-- model_user_likes table
CREATE TABLE IF NOT EXISTS model_user_likes
(
    uid INTEGER NOT NULL,
    mid INTEGER NOT NULL,
    PRIMARY KEY (uid, mid),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE,
    FOREIGN KEY (mid) REFERENCES model(mid) ON DELETE CASCADE
    );

-- model_view_count table
CREATE TABLE IF NOT EXISTS model_view_count
(
    mid        INTEGER NOT NULL,
    view_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (mid),
    FOREIGN KEY (mid) REFERENCES model(mid) ON DELETE CASCADE
    );

-- site_settings table
CREATE TABLE IF NOT EXISTS site_settings
(
    key         VARCHAR(255) PRIMARY KEY,
    value       TEXT NOT NULL,
    updated_by  VARCHAR(50),
    updated_at  TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );

-- user_last_active_time table
CREATE TABLE IF NOT EXISTS user_last_active_time
(
    uid            INT          NOT NULL
        PRIMARY KEY
        REFERENCES "user"(uid),
    last_active_time     TIMESTAMPTZ
);

-- notebook table
CREATE TABLE IF NOT EXISTS notebook
(
    nid         SERIAL  NOT NULL PRIMARY KEY,
    wid         INT     NOT NULL UNIQUE,
    notebook    JSONB   NOT NULL,
    UNIQUE (wid, nid),
    FOREIGN KEY (wid) REFERENCES workflow(wid) ON DELETE CASCADE
);

-- workflow_notebook_mapping table
CREATE TABLE IF NOT EXISTS workflow_notebook_mapping
(
    wid         INT     NOT NULL,
    vid         INT     NOT NULL,
    nid         INT     NOT NULL,
    mapping     JSONB   NOT NULL,
    PRIMARY KEY (wid, vid, nid),
    FOREIGN KEY (vid) REFERENCES workflow_version(vid) ON DELETE CASCADE,
    FOREIGN KEY (wid, nid) REFERENCES notebook(wid, nid) ON DELETE CASCADE
);

-- Per-user JupyterLab registration: one row per provisioned user, so the service resolves
-- endpoints per user instead of from process-wide config. Both URLs are stored rather than
-- derived, matching workflow_computing_unit.uri, so addressing can change without a code
-- change: internal_url is what the service calls, public_url is what the browser loads.
-- The token is derived from a server secret and the uid, so it is not stored.
CREATE TABLE IF NOT EXISTS user_jupyter
(
    uid          INT          NOT NULL PRIMARY KEY,
    internal_url VARCHAR(512) NOT NULL,
    public_url   VARCHAR(512) NOT NULL,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    FOREIGN KEY (uid) REFERENCES "user"(uid) ON DELETE CASCADE
);

-- START Fulltext search index creation (DO NOT EDIT THIS LINE)
CREATE EXTENSION IF NOT EXISTS pgroonga;

DO $$
DECLARE
  r RECORD;
  stem_filter TEXT := '';
  plugin_status TEXT;
BEGIN
  -- Drop all GIN and PGroonga indexes
  FOR r IN
    SELECT indexname FROM pg_indexes
    WHERE (indexdef ILIKE '%USING gin%' OR indexdef ILIKE '%USING pgroonga%')
    AND tablename IN ('resource', 'workflow', 'user', 'dataset_version')
  LOOP
    EXECUTE format('DROP INDEX IF EXISTS %I;', r.indexname);
  END LOOP;

  -- Check if TokenFilterStem plugin is registered
  WITH plugin_registration AS (
    SELECT pgroonga_command('plugin_register token_filters/stem') AS result
  )
  SELECT
    CASE
      WHEN result::jsonb @> '[true]' THEN 'Plugin registered successfully'
      ELSE 'Plugin registration failed'
    END INTO plugin_status
  FROM plugin_registration;

  -- Set the stem_filter based on plugin status
  IF plugin_status = 'Plugin registered successfully' THEN
    stem_filter := ', plugins=''token_filters/stem'', token_filters=''TokenFilterStem''';
    RAISE NOTICE 'Using TokenMecab + TokenFilterStem';
  ELSE
    RAISE NOTICE 'Using TokenMecab only';
  END IF;

  -- Create PGroonga indexes dynamically with correct TokenFilterStem usage. A resource's name and
  -- description are searched in the resource table, whatever its kind, and a workflow's content
  -- in its own. Each expression must match the one the query builds against these columns.
  FOR r IN
    SELECT tablename,
           CASE
             WHEN tablename = 'workflow' THEN
               'COALESCE(content, '''')'
             WHEN tablename = 'resource' THEN
               '(COALESCE(name, '''') || '' '' || COALESCE(description, ''''))'
             ELSE
               'COALESCE(name, '''')'
           END AS index_column
    FROM (VALUES ('resource'), ('workflow'), ('user'), ('dataset_version')) AS t(tablename)
  LOOP
    -- Create PGroonga index with proper TokenFilterStem usage
    EXECUTE format(
      'CREATE INDEX idx_%s_pgroonga ON %I USING pgroonga (%s) WITH (tokenizer = ''TokenMecab''%s);',
      r.tablename, r.tablename, r.index_column, stem_filter
    );
  END LOOP;

  -- Public search matches the pinned copy -- name, description and content together -- rather than
  -- the author's live values, so it needs its own index alongside idx_workflow_pgroonga. The
  -- expression must match the one the query builds against these columns.
  EXECUTE format(
    'CREATE INDEX idx_workflow_published_pgroonga ON workflow USING pgroonga ' ||
    '((COALESCE(published_name, '''') || '' '' || COALESCE(published_description, '''') || '' '' || COALESCE(published_content, ''''))) ' ||
    'WITH (tokenizer = ''TokenMecab''%s);',
    stem_filter
  );
END $$;

-- END Fulltext search index creation (DO NOT EDIT THIS LINE)
