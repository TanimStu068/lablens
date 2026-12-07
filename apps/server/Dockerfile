# The LabLens server.
#
# The build is done in stages so that the layer with the installed
# dependencies is cached separately from the layer with the source. A code
# change does not re-run `pnpm install`.

# --- Build stage -------------------------------------------------------------

FROM node:20-alpine AS build

# `corepack` gives us the pnpm version the lockfile expects, rather than
# whatever happens to be in the base image.
RUN corepack enable

WORKDIR /app

# The manifests first, so that the install layer is cached until a dependency
# actually changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/ai/package.json packages/ai/
COPY packages/cli/package.json packages/cli/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile

# Now the source.
COPY packages/ packages/
COPY apps/ apps/

# The shared package has to be built first: the server imports its output.
RUN pnpm --filter @lablens/shared build \
 && pnpm --filter @lablens/server build

# Reduce the installed packages to what the server actually needs to run.
RUN pnpm --filter @lablens/server --prod deploy /tmp/server-deploy

# --- Runtime stage -----------------------------------------------------------

FROM node:20-alpine AS runtime

# The server does not need a compiler, and it does not need the web assets.
# It does need the platform binary for SQLite.
RUN apk add --no-cache tini

WORKDIR /app

ENV NODE_ENV=production

# The database lives on a volume, not in the image, so that the data survives
# a container replacement.
VOLUME /data

COPY --from=build /tmp/server-deploy/node_modules ./node_modules
COPY --from=build /app/apps/server/dist ./dist
COPY --from=build /app/packages/shared/dist ./shared/dist
COPY --from=build /app/package.json ./package.json

# Run as a non-root user. The `node` user ships with the base image.
RUN mkdir -p /data && chown -R node:node /data /app
USER node

ENV LABLENS_DATABASE_PATH=/data/lablens.sqlite
ENV LABLENS_SERVER_HOST=0.0.0.0
ENV LABLENS_SERVER_PORT=4317

EXPOSE 4317

# The health endpoint needs no token, which makes it the right thing to probe.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.LABLENS_SERVER_PORT||4317)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# `tini` reaps the processes a Node server leaves behind, so that SIGTERM
# actually stops the container.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/main.js"]
