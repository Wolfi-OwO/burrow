# syntax=docker/dockerfile:1
# Build context is the repository root (npm workspaces share one lockfile).
FROM mirror.gcr.io/library/node:24-slim AS build
WORKDIR /repo
COPY package.json package-lock.json tsconfig.base.json IMPRESSUM.md PRIVACY.md TERMS_OF_USE.md ./
COPY application/package.json application/
COPY application/client/package.json application/client/
RUN npm ci --ignore-scripts --workspace @burrow/api --workspace @burrow/frontend --include-workspace-root
COPY application application
RUN npm run build --workspace @burrow/frontend && npm run build --workspace @burrow/api
RUN npm ci --ignore-scripts --omit=dev --workspace @burrow/api --include-workspace-root \
    && npm rebuild argon2 sharp

FROM mirror.gcr.io/library/node:24-slim AS runtime
# The base image's own npm carries unpatched dependencies and the container never runs it, so it is removed; OS packages are upgraded for the same reason.
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/* \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/node_modules node_modules
COPY --from=build /repo/application/package.json package.json
COPY --from=build /repo/application/dist dist
COPY --from=build /repo/application/database database
COPY --from=build /repo/application/scripts scripts
COPY --from=build /repo/application/client/dist public
ARG APP_VERSION=dev
ARG APP_REVISION=
ARG APP_BUILD_DATE=
ENV APP_VERSION=$APP_VERSION APP_REVISION=$APP_REVISION APP_BUILD_DATE=$APP_BUILD_DATE BLOB_DIR=/data
LABEL org.opencontainers.image.source="https://github.com/Wolfi-OwO/burrow" org.opencontainers.image.revision=$APP_REVISION
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:8080/livez').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Migrations are idempotent and run before the server starts, so a new image never serves against an old schema.
CMD ["sh", "-c", "node scripts/run-migrations.mjs && exec node dist/server.js"]
