#!/usr/bin/env bash
set -euo pipefail

# Generates a local x509 Root CA certificate and private key for development.
# Containers mount ./certs/ca so each Nginx container can sign a TLS certificate
# for its own Docker private network IP (as SAN) and install ca.crt into every
# container's OS trust store.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
CA_DIR="${CA_DIR:-${REPO_ROOT}/certs/ca}"
CA_KEY="${CA_DIR}/ca.key"
CA_CERT="${CA_DIR}/ca.crt"
CA_SUBJECT="${CA_SUBJECT:-/C=US/ST=Dev/L=Local/O=Tracking Dev/OU=Multitracking PKI/CN=Tracking Local Dev Root CA}"
CA_DAYS="${CA_DAYS:-3650}"
FORCE=0

for arg in "$@"; do
  case "$arg" in
    --force|-f)
      FORCE=1
      ;;
    --help|-h)
      echo "Usage: $0 [--force]"
      echo "Environment overrides: CA_DIR, CA_SUBJECT, CA_DAYS"
      exit 0
      ;;
  esac
done

if ! command -v openssl >/dev/null 2>&1; then
  echo "Error: openssl is required to generate the local dev CA." >&2
  exit 1
fi

mkdir -p "${CA_DIR}"

if [[ -f "${CA_KEY}" && -f "${CA_CERT}" && "${FORCE}" -eq 0 ]]; then
  echo "Local Dev CA already exists at:"
  echo "  Certificate: ${CA_CERT}"
  echo "  Private Key: ${CA_KEY}"
  openssl x509 -in "${CA_CERT}" -noout -subject -dates -fingerprint -sha256
  echo "Pass --force to regenerate."
  exit 0
fi

TMP_CONF="$(mktemp)"
trap 'rm -f "${TMP_CONF}"' EXIT

cat > "${TMP_CONF}" <<EOF
[req]
default_bits       = 4096
prompt             = no
default_md         = sha256
distinguished_name = dn
x509_extensions    = v3_ca

[dn]
CN = Tracking Local Dev Root CA
O  = Tracking Dev
OU = Multitracking PKI

[v3_ca]
subjectKeyIdentifier   = hash
authorityKeyIdentifier = keyid:always,issuer
basicConstraints       = critical, CA:true, pathlen:1
keyUsage               = critical, digitalSignature, cRLSign, keyCertSign
EOF

echo "Generating 4096-bit x509 Root CA private key and certificate in ${CA_DIR}..."
openssl genrsa -out "${CA_KEY}" 4096
chmod 600 "${CA_KEY}"

openssl req \
  -x509 \
  -new \
  -nodes \
  -key "${CA_KEY}" \
  -sha256 \
  -days "${CA_DAYS}" \
  -out "${CA_CERT}" \
  -config "${TMP_CONF}" \
  -extensions v3_ca

chmod 644 "${CA_CERT}"

echo ""
echo "Local Dev Root CA generated successfully:"
echo "  Certificate: ${CA_CERT}"
echo "  Private Key: ${CA_KEY}"
openssl x509 -in "${CA_CERT}" -noout -subject -issuer -dates -fingerprint -sha256
