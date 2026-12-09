# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY backend/package.json backend/tsconfig.json ./backend/

RUN npm install --workspace=shared --workspace=backend --include-workspace-root=false

COPY shared/src ./shared/src
COPY backend/src ./backend/src

RUN npm --workspace=shared run build && npm --workspace=backend run build

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt

RUN apk add --no-cache ca-certificates openssl

COPY package.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/

RUN npm install --omit=dev --workspace=shared --workspace=backend --include-workspace-root=false

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/backend/dist ./backend/dist
COPY backend/docker-entrypoint.sh /usr/local/bin/backend-entrypoint.sh
RUN chmod +x /usr/local/bin/backend-entrypoint.sh

EXPOSE 8080 1883
ENTRYPOINT ["/usr/local/bin/backend-entrypoint.sh"]
CMD ["node", "backend/dist/index.js"]
