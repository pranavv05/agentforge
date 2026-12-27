# Hosting and the CI gate

AgentForge runs anywhere Docker does. What changes when other people use your server is
one rule: **the server must never run their code.** The CI gate is how.

## Run it

```bash
docker compose up -d
```

Everything the server keeps (database, session secret, spec-lock signing key) lives in
the `agentforge-data` volume. Set `BETTER_AUTH_URL` to the address people open, and put
the server behind HTTPS for anything but localhost.

| Setting | What it does |
|---|---|
| `AGENTFORGE_PORT` | The port to serve on; the sign-in address follows it |
| `SDD_ALLOWED_EMAILS` | Who may join as a reviewer |
| `SDD_REQUIRED_APPROVALS` | `2` for two-person approval |
| `SDD_GATE=ci` | Never run a test command on this server |
| `AGENTFORGE_DEMO=1` | Sample specs, and anyone may sign up as a read-only viewer |

## The CI gate

1. Link a spec to its GitHub repository: **Link GitHub** in the spec header.
2. Add [`docs/github/agentforge-gate.yml`](https://github.com/pranavv05/agentforge/blob/main/docs/github/agentforge-gate.yml)
   to that repository and set the repository variable `AGENTFORGE_URL`.
3. When the agent calls `complete_task`, AgentForge records a claim and runs nothing.
4. On push, your workflow runs the same gate on your own runner (named tests, the
   before-and-after proof, scope, secrets) and sends the verdict back.

The server trusts a verdict only with a GitHub Actions OIDC token for the linked
repository, checked against GitHub's signing keys. No secret is shared: the workflow
needs `permissions: id-token: write` and nothing else.

**What it trusts.** A verdict is as honest as your CI. Make the workflow required and put
`.github/workflows/` under CODEOWNERS, so a pull request cannot rewrite the job that
judges it.

## A demo server

`AGENTFORGE_DEMO=1` seeds three sample specs and opens sign-up to viewers, who can read
everything and change nothing. That makes a public demo safe without any special demo
code.
