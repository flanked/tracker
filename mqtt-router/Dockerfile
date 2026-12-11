# syntax=docker/dockerfile:1

FROM golang:1.23-alpine AS builder
WORKDIR /src

RUN apk add --no-cache git ca-certificates

COPY mqtt-router/go.mod ./
COPY mqtt-router/*.go ./

RUN go mod tidy && CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/mqtt-router .

FROM alpine:3.20
RUN apk add --no-cache ca-certificates tzdata
WORKDIR /app
COPY --from=builder /out/mqtt-router /usr/local/bin/mqtt-router

EXPOSE 8090
CMD ["/usr/local/bin/mqtt-router"]
