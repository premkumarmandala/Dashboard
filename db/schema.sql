CREATE TABLE IF NOT EXISTS manual_testing (
    id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    release    text    NOT NULL,
    jira       integer NOT NULL CHECK (jira >= 0),
    cases      integer NOT NULL CHECK (cases >= 0),
    bugs       integer NOT NULL CHECK (bugs >= 0),
    sit        integer NOT NULL CHECK (sit >= 0),
    bat        integer NOT NULL CHECK (bat >= 0),
    regression integer NOT NULL CHECK (regression >= 0)
);

CREATE TABLE IF NOT EXISTS performance_testing (
    id              integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project         text    NOT NULL,
    scripts         integer NOT NULL CHECK (scripts >= 0),
    test_data       integer NOT NULL CHECK (test_data >= 0),
    dry_run         text    NOT NULL CHECK (dry_run IN ('Passed', 'Failed', 'Pending')),
    load_tests      integer NOT NULL CHECK (load_tests >= 0),
    reports         text    NOT NULL,
    recommendations text    NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS targets (
    id        integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title     text    NOT NULL,
    category  text    NOT NULL CHECK (category IN ('Manual', 'Performance', 'Automation', 'Infrastructure')),
    due_date  date    NOT NULL,
    completed boolean NOT NULL DEFAULT false
);

-- User-built projects. A user's table is a row in project_tables; its rows are JSON, so no SQL is built from names the user typed
CREATE TABLE IF NOT EXISTS projects (
    id   integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text    NOT NULL CHECK (name <> '')
);

CREATE TABLE IF NOT EXISTS project_tables (
    id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
    name       text    NOT NULL CHECK (name <> ''),
    columns    jsonb   NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(columns) = 'array')  -- [{"name": "Month", "type": "text|number|date"}]
);

CREATE TABLE IF NOT EXISTS project_rows (
    id       integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    table_id integer NOT NULL REFERENCES project_tables ON DELETE CASCADE,
    data     jsonb   NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(data) = 'object')  -- {"Month": "Jan", "Sales": 120}
);

CREATE TABLE IF NOT EXISTS project_targets (
    id         integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    project_id integer NOT NULL REFERENCES projects ON DELETE CASCADE,
    title      text    NOT NULL,
    due_date   date    NOT NULL,
    completed  boolean NOT NULL DEFAULT false
);

-- Share links: an unguessable token per project, served read-only on the share port
ALTER TABLE projects ADD COLUMN IF NOT EXISTS share_token uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS projects_share_token ON projects (share_token);
CREATE TABLE IF NOT EXISTS qa_share (token uuid PRIMARY KEY DEFAULT gen_random_uuid());  -- the one token for Project 1, the QA dashboard
INSERT INTO qa_share (token) SELECT gen_random_uuid() WHERE NOT EXISTS (SELECT 1 FROM qa_share);

-- The last day a share link works; empty means it has no end date
ALTER TABLE projects ADD COLUMN IF NOT EXISTS share_expires date;
ALTER TABLE qa_share ADD COLUMN IF NOT EXISTS expires date;

-- A project target's category, as on the QA page; empty for targets made before categories existed
ALTER TABLE project_targets ADD COLUMN IF NOT EXISTS category text
    CHECK (category IN ('Manual', 'Performance', 'Automation', 'Infrastructure'));
-- User projects aren't about testing, so their target category is free text (the line above adds the check on a new database)
ALTER TABLE project_targets DROP CONSTRAINT IF EXISTS project_targets_category_check;
ALTER TABLE project_targets DROP CONSTRAINT IF EXISTS project_targets_category_length;
ALTER TABLE project_targets ADD CONSTRAINT project_targets_category_length CHECK (length(category) <= 40);
