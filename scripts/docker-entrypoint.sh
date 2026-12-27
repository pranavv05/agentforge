#!/bin/sh
# Starts AgentForge in its container.
#
# The one thing a first run cannot do without is a session secret: sessions sign
# approvals, so a missing or default secret would make approvals forgeable. If none is
# given, one is generated once and kept in the data volume (owner-only), so restarts keep
# everyone signed in and a new container never silently reuses someone else's.
set -eu

secret_file=/data/.auth-secret
if [ -z "${BETTER_AUTH_SECRET:-}" ]; then
  if [ ! -s "$secret_file" ]; then
    umask 077
    node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64'))" > "$secret_file"
    echo "agentforge: generated a session secret in $secret_file"
  fi
  BETTER_AUTH_SECRET=$(cat "$secret_file")
  export BETTER_AUTH_SECRET
fi

cd /srv/agentforge

# The sample specs include one that reads this checkout's own code, to show evidence
# checks on a real repository. Only the seed process may point at it (a repository must
# sit inside an allowed folder, so the allowed folder is /srv); the server keeps the
# /repos rule.
seed() {
  SDD_REPO_ROOTS="${SDD_REPO_ROOTS:-/repos},/srv" npm run --silent db:seed
}

case "${1:-serve}" in
  serve)
    # Demo mode: sample specs on first start, and anyone may sign up, as a viewer who can
    # read everything and change nothing. A demo server is safe to share for that reason.
    if [ "${AGENTFORGE_DEMO:-}" = "1" ]; then
      export SDD_SIGNUP=open
      if [ ! -f /data/.demo-seeded ]; then
        seed && touch /data/.demo-seeded
      fi
    fi
    exec npx --no-install next start apps/web -p "${PORT:-3000}" -H 0.0.0.0
    ;;
  db:seed)
    seed
    ;;
  *)
    # Anything else is a repository command, e.g. `spec:lock -- spec_123 --repo /repos/app`.
    exec npm run --silent "$@"
    ;;
esac
