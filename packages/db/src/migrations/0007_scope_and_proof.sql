-- The two checks the test gate could not make on its own.
--
-- 0006 proved the suite passed at the commit the agent named. It could not say whether the
-- change stayed inside the task, or whether the named tests test the change at all: a test
-- that asserts nothing passes before and after. Both need to know where the task began, so
-- the commit HEAD pointed at when a task was claimed is now recorded.
--
-- * tasks.start_commit: set by start_task, cleared by release_task. Null for a task claimed
--   outside a git checkout, or before this migration.
-- * task_test_runs.scope_report: the files changed between start_commit and the gate
--   commit, each marked in or out of the task, as JSON. Null when there was no start commit.
-- * task_test_runs.proof: the named tests run against the start commit. They must FAIL
--   there; a test that already passes before the change does not prove the change. JSON,
--   null when there was no start commit or the check is switched off.
--
-- task_test_runs stays append-only: the triggers from 0006 still refuse UPDATE and DELETE.

ALTER TABLE tasks ADD COLUMN start_commit TEXT
  CHECK (start_commit IS NULL OR length(start_commit) = 40);

ALTER TABLE task_test_runs ADD COLUMN scope_report TEXT;

ALTER TABLE task_test_runs ADD COLUMN proof TEXT;
