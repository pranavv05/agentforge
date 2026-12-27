-- The CI gate: a spec's tasks verified by the team's own CI instead of this server.
--
-- A hosted AgentForge must never run a stranger's test command. With the CI gate, an
-- agent's complete_task records a claim here; the repository's CI picks it up, runs the
-- same gate (named tests, fail-before proof, scope, secrets) on its own runner, and sends
-- the result back, authenticated by GitHub's OIDC token for that repository. The result
-- lands in task_test_runs like any other run, so the trace, the lock and drift watch read
-- it the same way.
--
-- specs.github_repo: owner/name of the repository whose CI may verify the spec.
-- ci_claims.status: pending until CI answers; superseded when the agent claims the same
-- task again before that; passed or refused once CI has run.

ALTER TABLE specs ADD COLUMN github_repo TEXT
  CHECK (github_repo IS NULL OR (length(github_repo) <= 201 AND github_repo LIKE '%_/_%'));

CREATE TABLE ci_claims (
  id            TEXT PRIMARY KEY,
  spec_id       TEXT NOT NULL REFERENCES specs (id) ON DELETE CASCADE,
  task_key      TEXT NOT NULL,
  commit_sha    TEXT NOT NULL CHECK (length(commit_sha) BETWEEN 7 AND 40),
  tests         TEXT NOT NULL DEFAULT '[]',
  evidence      TEXT NOT NULL,
  requested_by  TEXT NOT NULL,
  status        TEXT NOT NULL CHECK (status IN ('pending', 'superseded', 'passed', 'refused')),
  test_run_id   TEXT,
  detail        TEXT,
  created_at    TEXT NOT NULL,
  resolved_at   TEXT
);

CREATE INDEX idx_ci_claims_spec ON ci_claims (spec_id, status);
CREATE UNIQUE INDEX uq_ci_claims_pending ON ci_claims (spec_id, task_key) WHERE status = 'pending';

-- A claim CI has answered is a record: it cannot change again or vanish while its spec
-- exists.
CREATE TRIGGER ci_claims_settled
BEFORE UPDATE ON ci_claims
WHEN OLD.status <> 'pending'
BEGIN
  SELECT RAISE(ABORT, 'a settled CI claim cannot change');
END;

CREATE TRIGGER ci_claims_no_delete
BEFORE DELETE ON ci_claims
WHEN EXISTS (SELECT 1 FROM specs WHERE id = OLD.spec_id)
BEGIN
  SELECT RAISE(ABORT, 'ci_claims is append-only while its spec exists');
END;
