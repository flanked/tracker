#!/bin/sh
set -eu

CA_CERT="/etc/tracking-ca/ca.crt"

if [ -f "${CA_CERT}" ]; then
  cp "${CA_CERT}" /usr/local/share/ca-certificates/tracking-dev-ca.crt
  update-ca-certificates >/dev/null 2>&1 || true
  export NODE_EXTRA_CA_CERTS="${CA_CERT}"
  echo "[backend-tls] Installed shared CA into container trust store and set NODE_EXTRA_CA_CERTS=${CA_CERT}"
fi

exec "$@"
