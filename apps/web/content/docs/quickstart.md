# Quickstart

Run AgentForge, write a spec, cross three approval gates, and hand the tasks to your
coding agent. About five minutes, plus however long your agent takes.

## 1. Start the server

```bash
git clone https://github.com/pranavv05/agentforge && cd agentforge
docker compose up -d
```

Open [localhost:3000](http://localhost:3000). The first account you create is the
**owner**. Add `ANTHROPIC_API_KEY` (or `OPENROUTER_API_KEY`) to the environment so the
agents can draft; without a key everything else still works.

Prefer Node to Docker? `npm install && npm run db:migrate && npm run dev` does the same
from source.

## 2. Bring your team

Sign-up is invite-only. Put teammates' addresses (or a whole `@yourcompany.com`) in
`SDD_ALLOWED_EMAILS` and they join as **reviewers**, who can create specs and approve.
Anyone else needs an owner to let them in. Owners change roles on the [Team](/team) page.

Want two people on every approval? Set `SDD_REQUIRED_APPROVALS=2`. See
[Teams and roles](/docs/teams).

## 3. Describe the feature

Open the workspace and say what you want built, in plain prose (Hinglish is fine).
Choose **New code** for a greenfield feature, or **Existing repo** to have every claim
the agent makes about your code checked against real files. Repositories live under
`./repos`, which the server sees as `/repos`.

## 4. Approve requirements, design and tasks

Each document stops for a person. Your approval binds to the exact bytes you read: if
the document changes before you decide, the approval is refused and nothing is recorded.
Approving the **tasks** is the step that lets a coding agent edit files.

## 5. Connect your coding agent

```bash
npm run connect -- /path/to/your/repo --spec spec_... --agent all
```

That sets up Claude Code, Cursor, GitHub Copilot, Codex and Gemini CLI in one go: the
MCP server with the approved spec, and an edit guard that refuses file edits until a
task is claimed. Start your agent in the repository as usual.

## 6. Watch the gate do its job

The agent takes a task, writes code and a test, commits, and calls `complete_task` with
a test for each acceptance criterion. AgentForge then runs the named tests at that
commit, runs them again on the code from before the task (they must fail there), checks
which files changed, and scans for leaked credentials. Any failure keeps the task open
and tells the agent why.

On a hosted server, link the spec to its GitHub repository and the same checks run in
your own GitHub Actions instead. See [Hosting and the CI gate](/docs/hosting).

## 7. Keep the spec true

Export the approved spec into the repository (**Spec lock** in the spec header) and add
the AgentForge check to CI. Every pull request is then checked against the spec, and
drift watch tells you when a merged change stops matching it.
