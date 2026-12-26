-- Team roles and two-person approval.
--
-- 1. specs.required_approvals: how many different people must approve each artifact.
--    Copied from SDD_REQUIRED_APPROVALS when the spec is created, so changing the setting
--    later never moves the goalposts for a spec already under review. Existing specs keep
--    the old rule, one approval.
--
-- 2. user.role becomes an authorisation role (owner, reviewer, viewer) instead of free
--    text shown beside a decision. Every existing account could approve before this, so
--    each keeps that power as a reviewer, and the oldest account becomes the owner. No one
--    loses access they had.

ALTER TABLE specs ADD COLUMN required_approvals INTEGER NOT NULL DEFAULT 1
  CHECK (required_approvals BETWEEN 1 AND 5);

UPDATE user SET role = 'reviewer'
WHERE role IS NULL OR role NOT IN ('owner', 'reviewer', 'viewer');

UPDATE user SET role = 'owner'
WHERE id = (SELECT id FROM user ORDER BY createdAt, id LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM user WHERE role = 'owner');
