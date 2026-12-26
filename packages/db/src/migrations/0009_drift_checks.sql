-- Drift watch: whether an approved spec is still true of the code after later merges.
--
-- Specs go stale: a test that proved a criterion is deleted or starts failing, or the code
-- a requirement cited moves away. Nothing recorded that before, so a spec read as approved
-- forever. Each row is one check of one spec against one commit: what it found, and the
-- verdict (fresh, at_risk or stale).
--
-- findings: JSON array of {kind, file, criterion_id, detail}. Append-only on the same terms
-- as task_test_runs: a stale verdict cannot be quietly removed while the spec exists.

CREATE TABLE drift_checks (
  id           TEXT PRIMARY KEY,
  spec_id      TEXT NOT NULL REFERENCES specs (id) ON DELETE CASCADE,
  commit_sha   TEXT NOT NULL CHECK (length(commit_sha) = 40),
  status       TEXT NOT NULL CHECK (status IN ('fresh', 'at_risk', 'stale')),
  findings     TEXT NOT NULL DEFAULT '[]',
  tests_run    INTEGER NOT NULL CHECK (tests_run IN (0, 1)),
  checked_by   TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE INDEX idx_drift_checks_spec ON drift_checks (spec_id, created_at);

CREATE TRIGGER drift_checks_no_update
BEFORE UPDATE ON drift_checks
BEGIN
  SELECT RAISE(ABORT, 'drift_checks is append-only');
END;

CREATE TRIGGER drift_checks_no_delete
BEFORE DELETE ON drift_checks
WHEN EXISTS (SELECT 1 FROM specs WHERE id = OLD.spec_id)
BEGIN
  SELECT RAISE(ABORT, 'drift_checks is append-only');
END;
