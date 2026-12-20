-- A committed credential is the one mistake an agent makes that a passing suite never
-- catches, and it cannot be undone by a later commit: once pushed, the key is out. The
-- gate now scans the lines a task added for credential-shaped strings and refuses the
-- completion on any.
--
-- task_test_runs.secret_findings: JSON array of {path, line, kind, preview}. The secret
-- itself is never stored, only its first four characters. Null when the scan did not run
-- (no start commit). The table stays append-only under the triggers from 0006.

ALTER TABLE task_test_runs ADD COLUMN secret_findings TEXT;
