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
