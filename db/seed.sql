-- One-time import of the rows that used to live in app.js. Each table is skipped if it already has rows.

INSERT INTO manual_testing (release, jira, cases, bugs, sit, bat, regression)
SELECT * FROM (VALUES
    ('11.5 Release', 7, 80, 3, 80, 80, 350),
    ('11.4 Release', 8, 100, 5, 100, 100, 350),
    ('11.3 and 11.2 Release', 9, 100, 4, 100, 100, 350),
    ('11.1 and 11.0 Release', 12, 130, 4, 130, 130, 350),
    ('10.9 Release', 8, 100, 2, 100, 100, 350),
    ('10.7 Release', 6, 50, 3, 50, 50, 350)
) AS rows
WHERE NOT EXISTS (SELECT 1 FROM manual_testing);

INSERT INTO performance_testing (project, scripts, test_data, dry_run, load_tests, reports, recommendations)
SELECT * FROM (VALUES
    ('Load Test_PST 1', 10, 100, 'Passed', 5, 'Load Test_PST 1 Report: Completed. Response time under 200ms at peak load (500 virtual users). Zero failures recorded.', ''),
    ('Load Test_PST 2', 10, 100, 'Passed', 5, 'Load Test_PST 2 API Load Report: Completed. CPU usage peaked at 85% with 200 concurrent requests/sec. Latency within SLA.', ''),
    ('Load Test_PST 3', 10, 100, 'Passed', 5, 'Load Test_PST 3 Benchmark Report: Completed. Checked all 10 endpoints under load. Average latency: 150ms.', ''),
    ('Load Test_PST 4', 5, 10000, 'Passed', 3, 'Load Test_PST 4 High Volume Report: Completed. Processed 10,000 data records under load.', ''),
    ('Load Test_PST 5', 6, 10000, 'Passed', 4, 'Load Test_PST 5 Load Test Report: Completed with 10,000 dataset size.', '')
) AS rows
WHERE NOT EXISTS (SELECT 1 FROM performance_testing);

INSERT INTO targets (title, category, due_date, completed)
SELECT * FROM (VALUES
    ('Complete automated API test suite for Release 11.5', 'Automation', CURRENT_DATE + 7, false),
    ('Run scalability benchmark tests for Load Test_PST 4', 'Performance', CURRENT_DATE + 14, false),
    ('Set up bug triage workflow with Jira webhooks', 'Infrastructure', CURRENT_DATE - 2, true),
    ('Review 11.5 Release regression results with stakeholders', 'Manual', CURRENT_DATE, true)
) AS rows
WHERE NOT EXISTS (SELECT 1 FROM targets);
