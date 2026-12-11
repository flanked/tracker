#!/bin/sh
set -eu

CERT_OUT_DIR="/etc/nginx/certs"
SERVER_KEY="${CERT_OUT_DIR}/server.key"
SERVER_CRT="${CERT_OUT_DIR}/server.crt"

mkdir -p "${CERT_OUT_DIR}"

if [ -n "${TLS_CERT_PEM:-}" ] && [ -n "${TLS_KEY_PEM:-}" ]; then
  echo "[tls-init] Loading TLS certificate and private key from TLS_CERT_PEM / TLS_KEY_PEM"
  printf '%b\n' "${TLS_CERT_PEM}" > "${SERVER_CRT}"
  printf '%b\n' "${TLS_KEY_PEM}" > "${SERVER_KEY}"
elif [ -n "${TLS_CERT_B64:-}" ] && [ -n "${TLS_KEY_B64:-}" ]; then
  echo "[tls-init] Decoding TLS certificate and private key from TLS_CERT_B64 / TLS_KEY_B64"
  printf '%s' "${TLS_CERT_B64}" | base64 -d > "${SERVER_CRT}"
  printf '%s' "${TLS_KEY_B64}" | base64 -d > "${SERVER_KEY}"
elif [ -n "${TLS_CERT_PATH:-}" ] && [ -n "${TLS_KEY_PATH:-}" ] && [ -f "${TLS_CERT_PATH}" ] && [ -f "${TLS_KEY_PATH}" ]; then
  echo "[tls-init] Loading TLS certificate and private key from ${TLS_CERT_PATH} / ${TLS_KEY_PATH}"
  cp "${TLS_CERT_PATH}" "${SERVER_CRT}"
  cp "${TLS_KEY_PATH}" "${SERVER_KEY}"
else
  TLS_CN="${TLS_COMMON_NAME:-localhost}"
  TLS_DAYS="${TLS_CERT_DAYS:-365}"
  echo "[tls-init] Generating self-signed TLS certificate (CN=${TLS_CN}, days=${TLS_DAYS})"
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "${SERVER_KEY}" \
    -out "${SERVER_CRT}" \
    -days "${TLS_DAYS}" \
    -subj "/CN=${TLS_CN}/O=Tracking/OU=Nginx TLS" >/dev/null 2>&1
fi

chmod 600 "${SERVER_KEY}"
chmod 644 "${SERVER_CRT}"

exec nginx -g "daemon off;"
