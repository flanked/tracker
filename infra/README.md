# Infrastructure & Network Testing Guide

## 1. Private Network Testing (LAN / Home / Office)

The containerized backend binds `0.0.0.0:8080` so physical **Android**, **iOS**, and **Wear OS** devices on the same private Wi-Fi network can reach it directly.

1. Start the stack:
   ```bash
   docker compose up --build
   ```
2. Find your host machine's private LAN IP (macOS):
   ```bash
   ipconfig getifaddr en0
   ```
   Example: `192.168.1.50`.
3. In `mobile/` (or the in-app **Settings** tab), point the client to:
   - REST API: `http://192.168.1.50:8080`
   - WebSocket: `ws://192.168.1.50:8080/ws`
4. Make sure macOS Firewall allows incoming connections on TCP port `8080` (or Docker Desktop).
5. **Android & iOS Cleartext HTTP**:
   - `mobile/app.json` configures `expo-build-properties` (or Android network security / iOS ATS exceptions) for local private-network HTTP/WS testing.
   - Before shipping to production, always switch to HTTPS/WSS behind a TLS terminator or cloud load balancer.

## 2. Public Cloud Deployment

The `backend/Dockerfile` builds a stateless container image that accepts `MONGODB_URI`, `PORT`, `CORS_ORIGIN`, and `API_KEY` via environment variables:

- **Database**: Point `MONGODB_URI` to MongoDB Atlas (or a managed MongoDB replica set with `2dsphere` GIS support enabled).
- **Compute**: Deploy the `backend` image to Cloud Run, AWS ECS/Fargate, Azure Container Apps, or Kubernetes (`0.0.0.0:8080`, healthcheck `GET /health`).
- **Realtime WebSockets**: Ensure your load balancer / ingress enables WebSocket upgrades on `/ws` and idle timeouts >= 60s.
