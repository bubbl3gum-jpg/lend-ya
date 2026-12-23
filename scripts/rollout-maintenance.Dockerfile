# One-off staging cutover only. No application build or database provisioning.
FROM node:24.19.0-bookworm-slim AS runtime
FROM postgres:17-bookworm
COPY --from=runtime /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY scripts/rollout-maintenance.mjs ./scripts/
RUN node --check scripts/rollout-maintenance.mjs && pg_restore --version && pg_dump --version && psql --version
ENTRYPOINT []
CMD ["node","/app/scripts/rollout-maintenance.mjs"]
