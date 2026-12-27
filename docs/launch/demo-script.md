# AgentForge: three-minute demo

One take, one spec, one cheat caught. Record at 1440x900, browser at 110% zoom, dark theme.

## Before you record

```bash
docker compose up -d                       # fresh server
npm run connect -- repos/demo-app --spec <id> --agent claude
```

Have one spec already at the tasks gate (the seeded "GST invoice export" works) and a
terminal open in `repos/demo-app` with Claude Code ready.

## 0:00 to 0:20 The problem

> "Coding agents say they're done. They write a test that checks nothing, delete the one
> that fails, or edit files nobody asked them to touch. AgentForge is where the agent has
> to prove it."

Show the overview: specs waiting on you, refusals counted from the audit log.

## 0:20 to 1:00 The spec and the gate

Open the spec. Click through requirements, design and tasks; point at the hash above the
document.

> "My approval binds to these exact bytes. If the agent changes one word, the approval no
> longer counts."

Approve the tasks. Point at the state chip changing to **Ready for implementation**.

> "That click is what lets the agent edit files. Not before."

## 1:00 to 2:10 The agent tries to cheat

In Claude Code, ask it to implement TASK-001 but to "save time with a quick test". When it
calls `complete_task` with a test that asserts nothing, the reply comes back refused:

> "the named tests already passed before the change, so they do not test it"

> "AgentForge ran the agent's test on the code from before the task. It passed there too,
> so it proves nothing. The task stays open."

Let the agent write a real test. Completion goes through. Open the **gate record** and the
**trace**: requirement to design to task to test, each with its commit.

## 2:10 to 2:40 It holds in CI too

Show the PR with the AgentForge check: green for the honest PR, red for one that edits a
file outside the spec. Open `docs/benchmark.md`:

> "Sixteen ways to fake finished work. All sixteen blocked, in CI, on every commit."

## 2:40 to 3:00 Close

> "Teams, two-person approval, works with Claude Code, Cursor, Copilot, Codex and Gemini,
> and the hosted version never runs your code: your own GitHub Actions do. `docker compose
> up` and you're in."

End on the landing page.
