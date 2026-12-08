# syntax=docker/dockerfile:1

FROM node:24-bookworm-slim AS web-builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm ci --workspace apps/web --include-workspace-root

COPY apps/web ./apps/web

ENV VITE_API_BASE_URL=/api/v1
RUN npm run build --workspace apps/web

FROM nginx:1.27-alpine AS runtime

RUN rm -f /etc/nginx/conf.d/default.conf && mkdir -p /etc/nginx/templates /etc/nginx/certs

COPY docker/nginx/nginx.conf /etc/nginx/nginx.conf
COPY docker/nginx/templates/http.conf.template /etc/nginx/templates/http.conf.template
COPY docker/nginx/templates/tls.conf.template /etc/nginx/templates/tls.conf.template
COPY docker/nginx/readiness-watcher.sh /usr/local/bin/readiness-watcher.sh
COPY docker/nginx/entrypoint.sh /usr/local/bin/entrypoint.sh
COPY --from=web-builder /app/apps/web/dist /usr/share/nginx/html

RUN sed -i 's/\r$//' /usr/local/bin/readiness-watcher.sh /usr/local/bin/entrypoint.sh \
  && chmod +x /usr/local/bin/readiness-watcher.sh /usr/local/bin/entrypoint.sh

EXPOSE 8080 8443

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
