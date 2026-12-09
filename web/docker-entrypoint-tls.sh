#!/bin/sh
set -eu

CA_DIR="/etc/tracking-ca"
CA_CERT="${CA_DIR}/ca.crt"
CA_KEY="${CA_DIR}/ca.key"
CERT_OUT_DIR="/etc/nginx/certs"
SERVER_KEY="${CERT_OUT_DIR}/server.key"
SERVER_CSR="${CERT_OUT_DIR}/server.csr"
SERVER_CRT="${CERT_OUT_DIR}/server.crt"
FULLCHAIN_PEM="${CERT_OUT_DIR}/fullchain.pem"
EXT_FILE="${CERT_OUT_DIR}/san.ext"

mkdir -p "${CERT_OUT_DIR}"

# Fallback to an ephemeral local CA if ./scripts/generate-dev-ca.sh has not been run yet
if [ ! -f "${CA_CERT}" ] || [ ! -f "${CA_KEY}" ]; then
  echo "[tls-init] WARNING: ${CA_CERT} or ${CA_KEY} not found. Generating ephemeral self-signed CA."
  echo "[tls-init] Run ./scripts/generate-dev-ca.sh on the host for a shared CA across containers."
  mkdir -p /tmp/ephemeral-ca
  CA_CERT="/tmp/ephemeral-ca/ca.crt"
  CA_KEY="/tmp/ephemeral-ca/ca.key"
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "${CA_KEY}" \
    -out "${CA_CERT}" \
    -days 365 \
    -subj "/CN=Tracking Ephemeral Dev CA/O=Tracking Dev" \
    -addext "basicConstraints=critical,CA:TRUE" \
    -addext "keyUsage=critical,digitalSignature,cRLSign,keyCertSign"
fi

# 1. Install the shared CA into this container's system trust store
cp "${CA_CERT}" /usr/local/share/ca-certificates/tracking-dev-ca.crt
update-ca-certificates >/dev/null 2>&1 || true

# 2. Detect container's assigned Docker private network IPv4 address
CONTAINER_IP="$(hostname -i 2>/dev/null | awk '{print $1}')"
if [ -z "${CONTAINER_IP}" ]; then
  CONTAINER_IP="$(ip -4 addr show scope global 2>/dev/null | awk '/inet / {print $2}' | cut -d/ -f1 | head -n1)"
fi
CONTAINER_IP="${CONTAINER_IP:-127.0.0.1}"
CONTAINER_HOST="$(hostname 2>/dev/null || echo tracking-web)"

# Build Subject Alternative Names (SANs): container IP + localhost + Docker service hostnames + optional extras
SAN_LIST="IP:${CONTAINER_IP},IP:127.0.0.1,DNS:localhost,DNS:web,DNS:nginx,DNS:tracking-web,DNS:${CONTAINER_HOST}"
if [ -n "${TLS_EXTRA_SANS:-}" ]; then
  SAN_LIST="${SAN_LIST},${TLS_EXTRA_SANS}"
fi

cat > "${EXT_FILE}" <<EOF
authorityKeyIdentifier=keyid,issuer
basicConstraints=CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth,clientAuth
subjectAltName=${SAN_LIST}
EOF

echo "[tls-init] Generating TLS certificate for container IP ${CONTAINER_IP} (SANs: ${SAN_LIST})"
openssl genrsa -out "${SERVER_KEY}" 2048 >/dev/null 2>&1
chmod 600 "${SERVER_KEY}"

openssl req -new \
  -key "${SERVER_KEY}" \
  -out "${SERVER_CSR}" \
  -subj "/CN=${CONTAINER_IP}/O=Tracking Nginx/OU=Multitracking TLS"

openssl x509 -req \
  -in "${SERVER_CSR}" \
  -CA "${CA_CERT}" \
  -CAkey "${CA_KEY}" \
  -CAcreateserial \
  -CAserial /tmp/ca.srl \
  -out "${SERVER_CRT}" \
  -days 825 \
  -sha256 \
  -extfile "${EXT_FILE}" >/dev/null 2>&1

cat "${SERVER_CRT}" "${CA_CERT}" > "${FULLCHAIN_PEM}"
chmod 644 "${SERVER_CRT}" "${FULLCHAIN_PEM}"
rm -f "${SERVER_CSR}" "${EXT_FILE}" /tmp/ca.srl

if openssl verify "${SERVER_CRT}" >/dev/null 2>&1; then
  echo "[tls-init] Verified ${SERVER_CRT} against container CA trust store."
else
  echo "[tls-init] Note: openssl verify returned non-zero (check CA trust store)."
fi

exec nginx -g "daemon off;"
