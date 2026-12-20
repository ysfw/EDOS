# Phase 2 Member 1 Handoff Guide (M2, M3, M4, M5)

The Phase 2 real-time WebSocket server layer is live on branch `feat/phase2-realtime-websockets`. Refer to [websocket-contract.md](./websocket-contract.md) for full JSON event examples, close codes, and copy-paste starter snippets.

---

## All Teammates (Before Running Locally)

* Pull branch `feat/phase2-realtime-websockets` (or `main` once merged).
* **Re-apply `migrations/002_procedures.sql`** on your local MySQL `edos` database before starting Spring Boot. The script is idempotent (`DROP PROCEDURE IF EXISTS`)—no need to wipe tables or seed data.
* Copy `.env.example` to `.env` with your own local MySQL credentials and a 32+ character `JWT_SECRET`.
* **Phase 1 -> Phase 2 REST behavior change:** Dispatch now runs asynchronously in the background. `POST /api/incidents` returns `status: "PENDING"` immediately, and `POST /api/operators/duty/on` returns `"AVAILABLE"` immediately—assignments are pushed over `/ws`.

---

## For M2 (React Native Mobile App — Citizen & Operator)

* **Single WebSocket URL:** `ws://<host>:8080/ws?token=<jwt>` (or `Authorization: Bearer <jwt>` header). WebSocket is **server-push only**—keep all writes (`POST /api/incidents`, `duty/on`, `duty/off`, `PUT /api/operators/location`, `/arrive`, `/resolve`) on Phase 1 REST.
* **Operator flow:**
  * Connect `/ws` **before** calling `POST /api/operators/duty/on`.
  * `assignment_pushed` is self-contained (`assignmentId`, `incidentId`, `status`, `severity`, `description`, `lat`, `lon`, `assignedAt`, `arrivedAt`, `dispatchDistanceM`)—no follow-up `GET /api/incidents/{id}` call is needed.
  * Treat `assignment_pushed` as **idempotent by `assignmentId`**. On reconnect mid-mission, the server automatically re-pushes the active assignment with its live `status` (`ASSIGNED` or `ARRIVED`), `arrivedAt`, and `dispatchDistanceM: null`.
* **Citizen flow (opt-in):**
  * Connect `/ws` and load initial reports via `GET /api/incidents/mine`.
  * `POST /api/incidents` returns `PENDING`; live `incident_updated` pushes deliver `ASSIGNED -> ARRIVED -> RESOLVED` (no live operator GPS coordinates—those are Admin-only).
* **Reconnect rules:**
  * **Do NOT auto-reconnect on close code `4001`** (superseded by a newer login/socket).
  * On `4002`, `1001`, `1013`, or `1006`, reconnect with jittered exponential backoff (if `1006` occurs during connect, verify/refresh the JWT before retrying).

---

## For M3 (Admin Web Map & Stats SQL)

* **URL & Auth:** Connect to `ws://<host>:8080/ws?token=<jwt>` (CORS and WebSocket cross-origin checks are enabled; copy-paste JS snippet is in [websocket-contract.md](./websocket-contract.md)).
* **Hydration order (to avoid races and truncation):**
  1. Open `/ws` **first** and buffer incoming events.
  2. Fetch `GET /api/admin/operators` and `GET /api/admin/incidents?limit=5000` (**must** pass `?limit=5000` or active-status filters—the default `limit` is `500` and will truncate Stress/Spike runs).
  3. Apply the snapshot, then replay buffered events.
* **Event handling rules:**
  * `incident_created` / `incident_updated`: enforce monotonic status order (`PENDING < ASSIGNED < ARRIVED < RESOLVED`), merging late `incident_created` metadata (`description`, `createdAt`) without downgrading status.
  * `operator_status_changed`: `lat` and `lon` are `null` on `ON_MISSION`, `OFF_DUTY`, and post-resolve `AVAILABLE`—**preserve the unit's last-known coordinates when `lat`/`lon` are `null`**. If an unknown `operatorId` appears mid-session, display `Operator #<operatorId>` or re-fetch `/api/admin/operators`.
  * `operator_locations_batch`: arrives every ~500 ms with `{ updates: [{ operatorId, lat, lon, updatedAt }] }`—ignore updates for `OFF_DUTY` units.
* **Reconnect rules:** Reconnect with jittered backoff and re-hydrate on `4002` (stalled tab), `1001`, `1013` (20-Admin cap), or `1006`.

---

## For M4 (Python `asyncio` Operator Load-Test Simulator)

* **URL & Auth:** Connect to `ws://<host>:8080/ws` using `additional_headers={"Authorization": f"Bearer {jwt}"}` (copy-paste Python `websockets` + `asyncio.Queue` snippet is in [websocket-contract.md](./websocket-contract.md)).
* **Critical `asyncio` concurrency rule:** `POST /api/operators/assignments/{id}/resolve` triggers immediate re-dispatch, so the **next** `assignment_pushed` can arrive **before** the `/resolve` HTTP response returns. Each simulated operator **must** run a continuous background reader task pushing deduplicated `assignment_pushed` events into an `asyncio.Queue`—never wait to call `ws.recv()` only after `/resolve` finishes.
* **Connect order & writes:** Connect `/ws` **before** calling `POST /api/operators/duty/on`. Keep all writes (`duty/on`, `PUT /api/operators/location` every 2–3 s, `/arrive`, `/resolve`) on REST—do not send inbound JSON or custom ping frames over `/ws` (`websockets` answers the server's 25 s RFC 6455 Ping frames automatically).
* **Reconnect rules:** Stop reconnecting on `4001`; use **jittered** exponential backoff on `4002`, `1001`, `1013`, or `1006` so 500–1,000 operators do not reconnect on the exact same millisecond.

---

## For M5 (Citizen Load-Test Script & Benchmarks)

* **Do not open WebSockets** in the Citizen load script—only send `POST /api/incidents` (HTTP `201` returns `PENDING`).
* On Machine 1 before Stress/Spike runs:
  * Ensure `ulimit -n >= 16384` (or `ulimits.nofile` in Docker Compose).
  * Re-apply `migrations/002_procedures.sql`.
  * Use `/actuator/health` (public) and `/actuator/metrics` (`ADMIN` Bearer token) to inspect HikariCP, Tomcat, and `ws.sessions.active` metrics during tuning.
