# Launch post drafts

Drafts only. Nothing here has been posted. Every number in them comes from the repository:
re-run `npm run bench` before posting and keep the figures as it prints them.

## Show HN

**Show HN: AgentForge – coding agents have to prove a task is done before it counts**

Coding agents are good at looking finished. Ask for a feature and you may get a test that
asserts nothing, a failing test quietly deleted, or edits to files nobody asked about.

AgentForge sits between the spec and the agent. A person approves requirements, design and
tasks (each approval bound to a content hash), and only then can the agent edit files. When
it says a task is done, AgentForge runs the named tests at its commit, runs them again on
the code from before the task (they must fail there), checks which files changed and scans
for credentials. Pull requests are checked against a signed spec lock in CI.

It works with Claude Code, Cursor, Copilot, Codex and Gemini CLI. `docker compose up` to
run it; hosted, the checks run in your own GitHub Actions so the server never runs your code.

The repo has a benchmark of 16 ways an agent can fake finished work, each tried against the
real checks. All 16 are blocked, and it runs in CI. What it does not measure: how often a
model tries them.

## X / LinkedIn

Coding agents are great at *looking* done.

AgentForge makes them prove it:
- a human approves the spec, bound to the exact bytes
- the agent can't edit files until then
- "done" means the named test fails before the change and passes after
- every PR checked against the signed spec in CI

16 ways to fake finished work. 16 blocked.
Works with Claude Code, Cursor, Copilot, Codex, Gemini.
`docker compose up`.
