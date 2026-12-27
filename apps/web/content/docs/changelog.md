# Changelog

## December 2026

### Ready for other people

- **Teams and roles.** Owners, reviewers and viewers. Invited addresses review, open
  sign-up only reads, and owners manage the team on the Team page.
- **Two-person approval.** `SDD_REQUIRED_APPROVALS=2` makes each document wait for two
  different people. The count is part of the state machine, and the spec lock lists every
  approver.
- **One-command install.** `docker compose up -d`, with the database, a generated session
  secret and the signing key in one volume. Demo mode seeds sample specs for read-only
  visitors.
- **The CI gate.** Link a spec to its GitHub repository and task completions are verified
  by that repository's own GitHub Actions, proven by GitHub's OIDC token. A hosted server
  never runs your code.
- **Any coding agent.** `npm run connect -- --agent all` sets up Claude Code, Cursor,
  GitHub Copilot, Codex and Gemini CLI, each with an edit guard.
- **PR spec check and drift watch.** Every pull request is checked against its signed
  spec lock, and drift watch reports when merged code stops matching an approved spec.
- **Benchmark.** 16 ways a coding agent can fake finished work, each tried against the
  real gate. All 16 are blocked; it runs in CI.

## November 2026

### The implementation phase, proven

- The pipeline no longer appears to stop after the Task Agent. Task claims and
  completions are derived from the task rows and shown in the thread with the evidence
  the implementing agent recorded, and live task progress sits beside `tasks.md` —
  which cannot show it itself, being frozen at the hash it was approved under.
- `release_task` closes the last undriven edge in the transition table. A session that
  claimed a task and stopped used to strand a spec in `IMPLEMENTING` with nothing in
  progress, because `start_task` refuses a second claim while one is open.
- Case A was run end to end in a real Claude Code session with the plugin loaded. The
  hook denied an unattributed write; the same session, with a task claimed, implemented
  it and recorded traceable evidence.

### Governance

- Tasks now have their own approval gate. Approving them is what releases a spec for
  implementation, and that edge is human-only — it is the point at which file edits
  become permitted, so an agent should not be able to cross it.
- A reachability audit requires every edge in the transition table to name what drives
  it. The number of edges nothing drives is now zero, and a new one fails the build.

### Grounding and compliance

- The grounding verdict is lifted out of the context document: the unverified-claim
  rate, the counts, and every failed claim with the verifier's own reason. Inside the
  prose, a verified claim and a failed one read identically.
- The marketing pages read the shipped compliance pack rather than their own copy of it,
  so the rule count and version on the site cannot drift from the pack the agents inject.

### Measurement

- Estimated costs are gone. Every figure quoted in the product comes from the `llm_calls`
  table, and the price model is re-verified against the gateway on every smoke run.
- The retrieval ablation publishes recall@10 across four arms and two repositories,
  including the result that the lexical index beats grep 15× on one repository and loses
  to it on the other.

### Interface

- The workspace was rebuilt as a three-pane, chat-driven dashboard: the conversation on
  the left, the document and its decision controls together on the right. Approval is
  not a button in the chat, because binding your name to a content hash should require
  opening the document.
- A new marketing site, documentation, comparisons and resources.
- Narrow screens stack rather than hiding the thread list, which previously left a phone
  with no navigation and no way to get it back.
