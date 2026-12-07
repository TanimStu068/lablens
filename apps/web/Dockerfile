# The LabLens dashboard.
#
# The dashboard is a static React app. It is served by nginx, which also
# proxies the API calls to the server so that the browser sees one origin and
# never has to deal with CORS.

# --- Build stage -------------------------------------------------------------

FROM node:20-alpine AS build

RUN corepack enable

WORKDIR /app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/ai/package.json packages/ai/
COPY packages/cli/package.json packages/cli/
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/

RUN pnpm install --frozen-lockfile

COPY packages/ packages/
COPY apps/ apps/

RUN pnpm --filter @lablens/shared build \
 && pnpm --filter @lablens/web build

# --- Runtime stage -----------------------------------------------------------

FROM nginx:1.27-alpine AS runtime

# The nginx configuration that serves the app and proxies the API.
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --quiet --tries=1 --spider http://127.0.0.1/ || exit 1

CMD ["nginx", "-g", "daemon off;"]
