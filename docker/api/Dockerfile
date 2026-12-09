# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --workspace apps/api --include-workspace-root

COPY apps/api ./apps/api

RUN DATABASE_URL="postgresql://hra_build:placeholder@127.0.0.1:5432/hra_build" \
  npx --workspace apps/api prisma generate \
  && npm run build --workspace apps/api

FROM builder AS migrator
USER node
CMD ["npx", "--workspace", "apps/api", "prisma", "migrate", "deploy"]

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --omit=dev --workspace apps/api --include-workspace-root \
  && npm cache clean --force

COPY --from=builder --chown=node:node /app/apps/api/dist ./apps/api/dist

USER node
EXPOSE 4000

CMD ["node", "apps/api/dist/index.js"]
