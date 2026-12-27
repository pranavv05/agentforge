# AgentForge server in one container.
#
#   docker compose up        (see docker-compose.yml)
#
# State lives in /data: the SQLite database, the session secret and the spec-lock
# signing key. Repositories a brownfield spec reads, and the test gate runs in, are
# mounted under /repos, which is the only folder specs may point at.

# The full Debian image, not -slim, in both stages: it already carries git (the test gate
# needs it at run time) and the compilers better-sqlite3 falls back to, so the build never
# needs a package mirror. The price is a bigger image; fewer moving parts won.
FROM node:24-bookworm AS build
WORKDIR /srv/agentforge
COPY . .
# A build behind a TLS-inspecting proxy can pass its CA as a build secret named `ca`;
# a normal build ignores this.
RUN --mount=type=secret,id=ca,required=false \
  if [ -f /run/secrets/ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/ca npm_config_cafile=/run/secrets/ca; fi \
  && npm ci --no-audit --no-fund \
  && npm run build \
  && npm prune --omit=dev --no-audit --no-fund \
  # The CLIs (spec:lock, spec:drift, db:seed) run TypeScript with tsx, so it stays.
  && npm install --no-save --no-audit --no-fund --omit=dev "tsx@$(node -p "require('./package-lock.json').packages['node_modules/tsx'].version")"

FROM node:24-bookworm
# Mounted repositories usually belong to the host's user, not this container's, and git
# refuses to work in a repository someone else owns. Only /repos is trusted.
RUN mkdir -p /data /repos && chown node:node /data /repos \
  && git config --system --add safe.directory '/repos/*'
WORKDIR /srv/agentforge
COPY --from=build --chown=node:node /srv/agentforge /srv/agentforge
COPY --chown=node:node scripts/docker-entrypoint.sh /usr/local/bin/agentforge-entrypoint
ENV NODE_ENV=production \
    PORT=3000 \
    SDD_DB_PATH=/data/agentforge.db \
    SDD_REPO_ROOTS=/repos \
    BETTER_AUTH_URL=http://localhost:3000
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/sign-in').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Run with --init (compose sets init: true) so signals reach the server.
ENTRYPOINT ["agentforge-entrypoint"]
CMD ["serve"]
