#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Tracking — Deploy Container Images to a Cloud VM (No Git Checkout Required)
# ==============================================================================
#
# Default mode (VM-hosted private registry):
#   1. Starts a small private `registry:2` container on the target VM bound ONLY
#      to 127.0.0.1:<registry-port> (never exposed publicly).
#   2. Opens a temporary encrypted SSH tunnel from your machine to the VM's
#      private registry.
#   3. Builds the requested services for the VM's CPU architecture (auto-detected
#      via `uname -m`, e.g. linux/amd64) and pushes only changed layers.
#   4. Uploads ONLY minimal runtime config (`docker-compose.yml`, `infra/`) and
#      runs `docker compose pull && docker compose up -d --no-build` on the VM.
#
# Future cloud registry mode (`--registry <host/path>`):
#   Pass `--registry us-central1-docker.pkg.dev/my-proj/tracking` (or ECR/GHCR)
#   to skip the VM-local registry and push/pull via your cloud registry instead.
#
# Examples:
#   ./scripts/deploy-vm.sh --target ubuntu@203.0.113.10
#   ./scripts/deploy-vm.sh --target ubuntu@203.0.113.10 --tag v1.0.0 --env-file .env.vm
#   ./scripts/deploy-vm.sh --target ubuntu@203.0.113.10 --services "backend web"
#   ./scripts/deploy-vm.sh --target ubuntu@203.0.113.10 --registry ghcr.io/my-org --tag v1.1.0
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

TARGET="${DEPLOY_VM_TARGET:-}"
REMOTE_DIR="${DEPLOY_VM_DIR:-~/tracking}"
CLOUD_REGISTRY="${DEPLOY_REGISTRY:-}"
REGISTRY_PORT="${DEPLOY_REGISTRY_PORT:-5000}"
LOCAL_TUNNEL_PORT="${DEPLOY_LOCAL_TUNNEL_PORT:-5000}"
IMAGE_TAG="${DEPLOY_IMAGE_TAG:-latest}"
PLATFORM="${DEPLOY_PLATFORM:-}"
SERVICES="${DEPLOY_SERVICES:-backend web mqtt-router}"
ENV_FILE=""
SSH_KEY=""
SSH_PORT=""
SKIP_BUILD=false
PUSH_ONLY=false
REGISTRY_CONTAINER_NAME="tracking-registry"
REGISTRY_VOLUME_NAME="tracking_registry_data"

usage() {
  cat <<'EOF'
Usage: ./scripts/deploy-vm.sh --target <user@host> [options]

Required:
  --target <user@host>       SSH target of the cloud VM (or set DEPLOY_VM_TARGET)

Options:
  --dir <remote-dir>         Deployment directory on the VM (default: ~/tracking)
  --registry <host/path>     External cloud registry prefix (e.g. ghcr.io/my-org).
                             When omitted, uses a private registry:2 on the VM
                             over an SSH tunnel (127.0.0.1:5000).
  --registry-port <port>     Port for the VM-hosted local registry (default: 5000)
  --local-port <port>        Local SSH tunnel port on this machine (default: 5000)
  --tag <tag>                Image tag to build/push/deploy (default: latest)
  --platform <os/arch>       Target image platform (default: auto-detected from VM,
                             e.g. linux/amd64 or linux/arm64)
  --services "<list>"        Space-separated services to deploy
                             (default: "backend web mqtt-router")
  --env-file <path>          Local .env file to upload to <remote-dir>/.env
  --ssh-key <path>           Path to SSH private key (-i)
  --ssh-port <port>          SSH port on target VM
  --skip-build               Skip local image build (push & deploy existing images)
  --push-only                Build & push images to registry without restarting VM
  -h, --help                 Show this help message
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target) TARGET="$2"; shift 2 ;;
    --dir) REMOTE_DIR="$2"; shift 2 ;;
    --registry) CLOUD_REGISTRY="${2%/}"; shift 2 ;;
    --registry-port) REGISTRY_PORT="$2"; shift 2 ;;
    --local-port) LOCAL_TUNNEL_PORT="$2"; shift 2 ;;
    --tag) IMAGE_TAG="$2"; shift 2 ;;
    --platform) PLATFORM="$2"; shift 2 ;;
    --services) SERVICES="$2"; shift 2 ;;
    --env-file) ENV_FILE="$2"; shift 2 ;;
    --ssh-key) SSH_KEY="$2"; shift 2 ;;
    --ssh-port) SSH_PORT="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD=true; shift ;;
    --push-only) PUSH_ONLY=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 1 ;;
  esac
done

if [[ -z "$TARGET" ]]; then
  echo "Error: --target <user@host> is required." >&2
  usage
  exit 1
fi

if [[ -n "$ENV_FILE" && ! -f "$ENV_FILE" ]]; then
  echo "Error: --env-file not found: $ENV_FILE" >&2
  exit 1
fi

SSH_OPTS=(-o BatchMode=no -o StrictHostKeyChecking=accept-new -o ServerAliveInterval=30)
SCP_OPTS=(-o StrictHostKeyChecking=accept-new)
if [[ -n "$SSH_KEY" ]]; then
  SSH_OPTS+=(-i "$SSH_KEY")
  SCP_OPTS+=(-i "$SSH_KEY")
fi
if [[ -n "$SSH_PORT" ]]; then
  SSH_OPTS+=(-p "$SSH_PORT")
  SCP_OPTS+=(-P "$SSH_PORT")
fi

TUNNEL_PID=""
cleanup() {
  if [[ -n "$TUNNEL_PID" ]] && kill -0 "$TUNNEL_PID" 2>/dev/null; then
    echo "[deploy-vm] Closing SSH registry tunnel (pid $TUNNEL_PID)..."
    kill "$TUNNEL_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

ssh_run() {
  ssh "${SSH_OPTS[@]}" "$TARGET" "$@"
}

# 1. Verify SSH + Docker on VM and auto-detect target CPU architecture
echo "[deploy-vm] Checking SSH connectivity and Docker on ${TARGET}..."
REMOTE_ARCH="$(ssh_run 'docker --version >/dev/null && docker compose version >/dev/null && uname -m')"
REMOTE_ARCH="$(echo "$REMOTE_ARCH" | tr -d '\r\n ')"

if [[ -z "$PLATFORM" ]]; then
  case "$REMOTE_ARCH" in
    x86_64|amd64) PLATFORM="linux/amd64" ;;
    aarch64|arm64) PLATFORM="linux/arm64" ;;
    *)
      echo "Error: Unsupported remote architecture '${REMOTE_ARCH}'. Pass --platform explicitly." >&2
      exit 1
      ;;
  esac
fi

if [[ -n "$CLOUD_REGISTRY" ]]; then
  PUSH_REGISTRY="$CLOUD_REGISTRY"
  VM_PULL_REGISTRY="$CLOUD_REGISTRY"
  REGISTRY_MODE="cloud (${CLOUD_REGISTRY})"
else
  PUSH_REGISTRY="127.0.0.1:${LOCAL_TUNNEL_PORT}"
  VM_PULL_REGISTRY="127.0.0.1:${REGISTRY_PORT}"
  REGISTRY_MODE="vm-local (127.0.0.1:${REGISTRY_PORT} via SSH tunnel)"
fi

echo "============================================================"
echo " Tracking VM Container Deployment"
echo "============================================================"
echo " Target VM       : ${TARGET}"
echo " Remote Dir      : ${REMOTE_DIR}"
echo " Target Platform : ${PLATFORM} (VM arch: ${REMOTE_ARCH})"
echo " Registry Mode   : ${REGISTRY_MODE}"
echo " Image Tag       : ${IMAGE_TAG}"
echo " Services        : ${SERVICES}"
echo "============================================================"

# 2. If using the VM-hosted local registry, start registry:2 on the VM and open SSH tunnel
if [[ -z "$CLOUD_REGISTRY" ]]; then
  echo "[deploy-vm] Ensuring private registry:2 container (${REGISTRY_CONTAINER_NAME}) is running on VM..."
  ssh_run "bash -s" <<EOF
set -euo pipefail
if ! docker ps -a --format '{{.Names}}' | grep -qx '${REGISTRY_CONTAINER_NAME}'; then
  docker run -d \
    --name '${REGISTRY_CONTAINER_NAME}' \
    --restart unless-stopped \
    -p 127.0.0.1:${REGISTRY_PORT}:5000 \
    -v ${REGISTRY_VOLUME_NAME}:/var/lib/registry \
    registry:2
elif ! docker ps --format '{{.Names}}' | grep -qx '${REGISTRY_CONTAINER_NAME}'; then
  docker start '${REGISTRY_CONTAINER_NAME}'
fi
EOF

  echo "[deploy-vm] Opening SSH tunnel 127.0.0.1:${LOCAL_TUNNEL_PORT} -> VM 127.0.0.1:${REGISTRY_PORT}..."
  ssh "${SSH_OPTS[@]}" -N -o ExitOnForwardFailure=yes \
    -L "127.0.0.1:${LOCAL_TUNNEL_PORT}:127.0.0.1:${REGISTRY_PORT}" \
    "$TARGET" &
  TUNNEL_PID=$!

  # Wait until registry /v2/ responds through the tunnel
  READY=false
  for _ in $(seq 1 20); do
    if curl -fsS "http://127.0.0.1:${LOCAL_TUNNEL_PORT}/v2/" >/dev/null 2>&1; then
      READY=true
      break
    fi
    sleep 0.5
  done
  if [[ "$READY" != "true" ]]; then
    echo "Error: Could not reach private registry through SSH tunnel on 127.0.0.1:${LOCAL_TUNNEL_PORT}." >&2
    exit 1
  fi
  echo "[deploy-vm] Private registry reachable over SSH tunnel."
fi

# 3. Build target-architecture images and push to the active registry
read -r -a SERVICE_LIST <<< "$SERVICES"

if [[ "$SKIP_BUILD" != "true" ]]; then
  echo "[deploy-vm] Building (${SERVICES}) for ${PLATFORM}..."
  (
    cd "$PROJECT_ROOT"
    DOCKER_DEFAULT_PLATFORM="$PLATFORM" \
    IMAGE_REGISTRY="$PUSH_REGISTRY" \
    IMAGE_TAG="$IMAGE_TAG" \
    docker compose build "${SERVICE_LIST[@]}"
  )
fi

for svc in "${SERVICE_LIST[@]}"; do
  IMG_REF="${PUSH_REGISTRY}/tracking-${svc}:${IMAGE_TAG}"
  echo "[deploy-vm] Pushing ${IMG_REF}..."
  docker push "$IMG_REF"
done

if [[ "$PUSH_ONLY" == "true" ]]; then
  echo "[deploy-vm] --push-only specified; images pushed successfully."
  exit 0
fi

# 4. Upload ONLY minimal runtime files (no source code or git repo) to the VM
echo "[deploy-vm] Syncing runtime compose & infra config to ${TARGET}:${REMOTE_DIR}..."
ssh_run "mkdir -p ${REMOTE_DIR}/infra/mosquitto"

scp "${SCP_OPTS[@]}" \
  "${PROJECT_ROOT}/docker-compose.yml" \
  "${PROJECT_ROOT}/.env.example" \
  "${TARGET}:${REMOTE_DIR}/"

scp "${SCP_OPTS[@]}" \
  "${PROJECT_ROOT}/infra/mongo-init.js" \
  "${TARGET}:${REMOTE_DIR}/infra/"

scp "${SCP_OPTS[@]}" \
  "${PROJECT_ROOT}/infra/mosquitto/mosquitto.conf" \
  "${TARGET}:${REMOTE_DIR}/infra/mosquitto/"

if [[ -n "$ENV_FILE" ]]; then
  echo "[deploy-vm] Uploading custom env file (${ENV_FILE}) -> ${REMOTE_DIR}/.env..."
  scp "${SCP_OPTS[@]}" "$ENV_FILE" "${TARGET}:${REMOTE_DIR}/.env"
fi

# 5. Update IMAGE_REGISTRY / IMAGE_TAG in remote .env and pull + restart via docker compose
echo "[deploy-vm] Pulling images and starting stack on ${TARGET} via docker compose..."
ssh_run "bash -s" <<EOF
set -euo pipefail
cd ${REMOTE_DIR}

if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "[vm] Initialized .env from .env.example (review AUTH_SECRET, PUBLIC_WEB_URL, and TLS settings)."
fi

upsert_env() {
  local key="\$1"
  local val="\$2"
  if grep -qE "^\${key}=" .env; then
    sed -i.bak "s|^\${key}=.*|\${key}=\${val}|" .env && rm -f .env.bak
  else
    printf '\n%s=%s\n' "\${key}" "\${val}" >> .env
  fi
}

upsert_env "IMAGE_REGISTRY" "${VM_PULL_REGISTRY}"
upsert_env "IMAGE_TAG" "${IMAGE_TAG}"

docker compose pull ${SERVICES}
docker compose up -d --no-build --remove-orphans
docker compose ps
EOF

echo ""
echo "[deploy-vm] Deployment complete!"
echo "  Registry on VM : ${VM_PULL_REGISTRY}"
echo "  Deployed tag   : ${IMAGE_TAG}"
echo "  Tip: To switch to a cloud registry later, re-run with:"
echo "    ./scripts/deploy-vm.sh --target ${TARGET} --registry <cloud-registry-url> --tag <tag>"
