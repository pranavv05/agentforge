#!/usr/bin/env bash
# Smoke test for the container image: start it in demo mode, then check that the owner
# can sign up, a stranger signs up as a viewer, the sample specs are there, a viewer's
# write is refused, and a restart keeps both the data and the session.
#
#   bash scripts/docker-smoke.sh [image]      (default agentforge:local)
set -euo pipefail

image="${1:-agentforge:local}"
name="agentforge-smoke-$$"
volume="agentforge-smoke-$$"
port="${SMOKE_PORT:-3999}"
base="http://127.0.0.1:${port}"
jar="$(mktemp -d)"

cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm -f "$volume" >/dev/null 2>&1 || true
  rm -rf "$jar"
}
trap cleanup EXIT

fail() {
  echo "✗ $1" >&2
  docker logs "$name" 2>&1 | tail -30 >&2 || true
  exit 1
}
ok() { echo "✓ $1"; }

start() {
  docker run -d --init --name "$name" -p "${port}:3000" -e AGENTFORGE_DEMO=1 \
    -e BETTER_AUTH_URL="$base" -v "${volume}:/data" "$image" >/dev/null
  for _ in $(seq 1 60); do
    if curl -fs -o /dev/null "$base/sign-in"; then return 0; fi
    sleep 1
  done
  fail "the server did not answer on $base within 60 seconds"
}

sign_up() { # email, cookie jar name
  curl -s -o /dev/null -w '%{http_code}' -c "$jar/$2" -H 'content-type: application/json' \
    -H "origin: $base" -d "{\"email\":\"$1\",\"password\":\"smoke-test-password-long\",\"name\":\"$2\"}" \
    "$base/api/auth/sign-up/email"
}

start
ok "the server starts and serves the sign-in page"

[ "$(sign_up owner@smoke.dev owner)" = 200 ] || fail "the first account could not sign up"
[ "$(sign_up visitor@smoke.dev visitor)" = 200 ] || fail "demo mode did not let a visitor sign up"
ok "the owner and a visitor can sign up"

team="$(curl -s -b "$jar/visitor" "$base/api/team")"
echo "$team" | grep -q '"email":"owner@smoke.dev","role":"owner"' || fail "the first account is not the owner: $team"
echo "$team" | grep -q '"email":"visitor@smoke.dev","role":"viewer"' || fail "the visitor is not a viewer: $team"
ok "the first account is the owner and the visitor is a viewer"

specs="$(curl -s -b "$jar/visitor" "$base/api/specs")"
[ "$(echo "$specs" | grep -o '"status":' | wc -l)" -ge 3 ] || fail "the sample specs are missing: $specs"
ok "the three sample specs are seeded"

code="$(curl -s -o /dev/null -w '%{http_code}' -b "$jar/visitor" -H 'content-type: application/json' \
  -H "origin: $base" -d '{"title":"x","description":"y","mode":"greenfield","repo_path":null}' "$base/api/specs")"
[ "$code" = 403 ] || fail "a viewer's write answered $code, not 403"
ok "a viewer cannot create a spec"

docker restart "$name" >/dev/null
for _ in $(seq 1 60); do curl -fs -o /dev/null "$base/sign-in" && break; sleep 1; done
code="$(curl -s -o /dev/null -w '%{http_code}' -b "$jar/owner" "$base/api/team")"
[ "$code" = 200 ] || fail "after a restart the owner's session answered $code"
ok "a restart keeps the data and the session secret"

echo "All container checks passed."
