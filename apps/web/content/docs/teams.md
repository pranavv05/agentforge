# Teams and roles

AgentForge's approvals mean something only if the people who can approve are people the
team trusts. Roles and two-person approval make sure they are.

## Roles

| Role | Can do |
|---|---|
| **Owner** | Everything a reviewer can, plus change roles and remove people |
| **Reviewer** | Create specs, run agents, answer questions, approve or send back |
| **Viewer** | Read every spec, document, trace and audit entry; change nothing |

- The **first account** on a server is the owner.
- Addresses in `SDD_ALLOWED_EMAILS` (or a whole `@domain`) join as **reviewers**.
- With `SDD_SIGNUP=open`, anyone else can sign up, but only as a **viewer**. An open door
  is not a key to the approval gate.

Owners change roles on the [Team](/team) page. A change applies on the person's next
click, not their next sign-in. The last owner cannot be demoted or removed, and removing
someone signs them out everywhere while keeping their past decisions in the audit log.

A viewer who tries to approve is refused with `403 FORBIDDEN` and told to ask an owner.

## Two-person approval

```bash
SDD_REQUIRED_APPROVALS=2
```

Each document then needs two **different** people to approve the same version before it
moves on. The rule is copied onto each spec when it is created, so changing the setting
never moves the goalposts for a spec already in review.

- The approval panel shows progress, like *Approvals: 1 of 2 (asha@team.dev)*.
- The same person approving twice is refused.
- A redraft starts the count again: approvals of an older version never count.
- The count lives in the state machine itself, so no code path can release a spec on one
  person's word.

The spec lock lists every approver. In CI, `min-approvals: 2` makes the pull-request
check insist on two approvers per document even if the lock came from a laxer server.
