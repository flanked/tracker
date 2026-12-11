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

COPY package.json ./
COPY shared/package.json ./shared/
COPY backend/package.json ./backend/

RUN npm install --omit=dev --workspace=shared --workspace=backend --include-workspace-root=false

COPY --from=builder /app/shared/dist ./shared/dist
COPY --from=builder /app/backend/dist ./backend/dist

EXPOSE 8080 1883
CMD ["node", "backend/dist/index.js"]
