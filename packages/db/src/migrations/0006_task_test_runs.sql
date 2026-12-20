-- The test gate's record: every run of a repository's tests that a task completion asked
-- for, pass or fail, bound to the commit it ran against.
--
-- Before this, `complete_task` accepted any non-empty evidence string, so a task closed on
-- the implementing agent's word. Completion now runs the repository's test command against
-- the commit the agent names and refuses on a failure. This table is what makes that
-- refusal checkable after the fact: a failed run is recorded *and* the completion is
-- refused, so the audit trail shows the agent tried to close a task on red.
--
-- Append-only on the same terms as audit_log and approvals (see 0002): no UPDATE ever, and
-- no DELETE while the parent spec exists, so a failed run cannot be quietly removed to make
-- the history look clean. Deleting the whole spec still cascades.

CREATE TABLE task_test_runs (
  id              TEXT PRIMARY KEY,
  spec_id         TEXT NOT NULL REFERENCES specs (id) ON DELETE CASCADE,
  task_key        TEXT NOT NULL,
  -- Full 40-character hash of HEAD at the time the tests ran. Never the agent's
  -- abbreviation: the gate resolves it.
  commit_sha      TEXT NOT NULL CHECK (length(commit_sha) = 40),
  command         TEXT NOT NULL,
  -- Null when the process was killed (timeout or signal) and produced no exit code.
  exit_code       INTEGER,
  passed          INTEGER NOT NULL CHECK (passed IN (0, 1)),
  -- JSON array of {criterion_id, test_ref}: which test the agent says covers which
  -- acceptance criterion. This is what the trace matrix's last column is built from.
  test_refs       TEXT NOT NULL DEFAULT '[]',
  -- The last few kilobytes of combined stdout/stderr, so a refusal can say what failed.
  output_tail     TEXT NOT NULL,
  duration_ms     INTEGER NOT NULL CHECK (duration_ms >= 0),
  requested_by    TEXT NOT NULL,
  correlation_id  TEXT,
  created_at      TEXT NOT NULL,

  CHECK (passed = 0 OR exit_code = 0)
);

CREATE INDEX idx_task_test_runs_spec ON task_test_runs (spec_id, task_key);

CREATE TRIGGER task_test_runs_no_update
BEFORE UPDATE ON task_test_runs
BEGIN
  SELECT RAISE(ABORT, 'task_test_runs is append-only');
END;

CREATE TRIGGER task_test_runs_no_delete
BEFORE DELETE ON task_test_runs
WHEN EXISTS (SELECT 1 FROM specs WHERE id = OLD.spec_id)
BEGIN
  SELECT RAISE(ABORT, 'task_test_runs is append-only');
END;
