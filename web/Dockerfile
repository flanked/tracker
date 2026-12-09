# syntax=docker/dockerfile:1

FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json tsconfig.base.json ./
COPY shared/package.json shared/tsconfig.json ./shared/
COPY web/package.json web/tsconfig.json web/vite.config.ts web/index.html ./web/

RUN npm install --workspace=shared --workspace=web --include-workspace-root=false

COPY shared/src ./shared/src
COPY web/src ./web/src

RUN npm --workspace=shared run build && npm --workspace=web run build

FROM nginx:1.27-alpine
RUN apk add --no-cache openssl ca-certificates
RUN mkdir -p /etc/nginx/stream.d /etc/nginx/certs

COPY web/nginx-main.conf /etc/nginx/nginx.conf
COPY web/nginx.conf /etc/nginx/conf.d/default.conf
COPY web/nginx-mqtt-stream.conf /etc/nginx/stream.d/mqtt.conf
COPY web/docker-entrypoint-tls.sh /usr/local/bin/docker-entrypoint-tls.sh
RUN chmod +x /usr/local/bin/docker-entrypoint-tls.sh

COPY --from=builder /app/web/dist /usr/share/nginx/html
EXPOSE 80 443 8883
ENTRYPOINT ["/usr/local/bin/docker-entrypoint-tls.sh"]
