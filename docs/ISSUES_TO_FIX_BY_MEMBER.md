# EDOS Phase 2 — Issues to Fix (By Team Member)

This document lists every bug, contract gap, and configuration issue discovered during the Phase 2 full-codebase audit (at commit `571f1dd`), grouped by owning team member with exact file paths, line numbers, impact, and concrete fix instructions.

---

## Quick Overview

| Member | Ownership Area | Critical | High | Medium | Low |
| :--- | :--- | :---: | :---: | :---: | :---: |
| **M1 — Eyad Amr** | Backend core, WebSocket layer, DB timezone/config, WS contract | 0 *(1 fixed)* | 0 | 0 *(2 fixed)* | 1 *(2 fixed)* |
| **M2 — Ali Amr** | Mobile App (`mobile/` — React Native / Expo) | 0 | 2 | 2 | 4 |
| **M3 — Yousef Walid** | Admin Web Map (`frontend/`), Admin SQL/Service, `006_demo_cleanup.sql`, `demo_live_sim.py`, Deployment | 4 | 4 | 4 | 2 |
| **M4 — Hany Ayman** | Operator Load-Test Simulator (`operator_simulator.py`, `street_router.py`, `docker-compose.yml`) | 0 | 2 | 1 | 3 |
| **M5 — Abdelrahman Mohamed** | Citizen Simulator, Benchmark Orchestrator, Load-Test Results & Indexing (`007_dispatch_priority_index.sql`) | 1 | 1 | 2 | 3 |

---

## Member 1 — Eyad Amr (Backend Core, Real-Time WebSockets & Config)

### ✅ FIXED — [CRITICAL] 1. UTC vs. MySQL Session Timezone Mismatch Corrupts Admin Stats on Non-UTC Hosts
- **Files:** `backend/src/main/resources/application.properties`, `backend/.env.example`
- **Fix Applied:** Replaced `serverTimezone=UTC` with `connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true` in `application.properties` and `backend/.env.example`, and added `spring.datasource.hikari.connection-init-sql=SET time_zone = '+00:00'` so every pooled MySQL session executes in UTC regardless of custom `DB_URL` overrides or host timezone.

### ✅ FIXED — [MEDIUM] 2. Production Config & `.env` Hygiene
- **Files:** `backend/src/main/resources/application.properties`, `backend/.env.example`
- **Fix Applied:** Added `springdoc.swagger-ui.enabled=${SWAGGER_ENABLED:true}` and `springdoc.api-docs.enabled=${SWAGGER_ENABLED:true}` to `application.properties`, and documented `DB_POOL_SIZE`, `SWAGGER_ENABLED`, and `CORS_ALLOWED_ORIGINS` production guidance in `backend/.env.example`.

### ✅ FIXED — [MEDIUM] 3. WebSocket Contract Doc Omits Close Codes `4500` and `1011`
- **File:** `docs/websocket-contract.md`
- **Fix Applied:** Added `WS 4500` (`SESSION_NOT_RELIABLE` heartbeat pong timeout / ping failure) and `WS 1011` (unexpected server error) to the close-code table.

### [LOW] 4. Minor Backend / SQL Cleanup (Mostly Fixed)
- ✅ Added `USE edos;` after `CREATE DATABASE IF NOT EXISTS edos;` in `migrations/001_initial_schema.sql`.
- ✅ Removed the no-op `@ConditionalOnProperty` annotation from `backend/src/main/java/com/edos/realtime/ManagedSession.java`.
- ✅ Cleared stale `offDutyTimestamps` entries in `backend/src/main/java/com/edos/realtime/AdminLocationBatcher.java` once an operator reports a newer on-duty location.
- **Remaining (coordinate with M5):** Keep `migrations/002_procedures.sql` and `migrations/007_dispatch_priority_index.sql` aligned once M5 finalizes the `VIRTUAL` `priority_key` migration (cannot put `priority_key` into `002` until `001` defines the column or `007` is folded in).

---

## Member 2 — Ali Amr (Mobile App — `mobile/`)

### [HIGH] 1. Permanent Operator UI Deadlock After Lost HTTP Response / `409` on `arrive` or `resolve`
- **Files:** `mobile/src/core/state/operatorStore.ts:75-87`, `mobile/src/core/realtime/RealtimeContext.tsx:139-145`, `mobile/src/features/operator/OperatorShellScreen.tsx:252-255, 297-300`
- **Problem:**
  - **`markResolved` deadlock:** If `POST .../resolve` commits on the server (`duty_status = AVAILABLE`) but the HTTP response drops on mobile, retrying returns `409` and calls `syncOperatorState()`. `operatorStore.ts:77-78` checks `state.activeMission !== null ? 'ON_MISSION' : duty.dutyStatus` and **refuses to clear `activeMission`**. Even reconnecting WS will not clear it, permanently trapping the operator in `ON_MISSION` (locking both **Go Off Duty** and **Sign Out**) until app force-kill.
  - **`markArrived` deadlock:** If `POST .../arrive` commits on the server (`status = ARRIVED`) but times out on mobile, `syncOperatorState()` skips `getActiveAssignment()` because `RealtimeContext.tsx:140` checks `activeMission === null`. The UI remains stuck on `"Mark Arrived"` (returning `409` forever) until a WS disconnect/reconnect.
- **How to fix:**
  1. In `operatorStore.ts` (`duty_loaded`), if the server reports `duty.dutyStatus !== 'ON_MISSION'`, clear `activeMission` (unless protected by a fresh chained-assignment guard) and trust server `dutyStatus`.
  2. In `RealtimeContext.tsx` (`syncOperatorState`), whenever `duty.dutyStatus === 'ON_MISSION'`, always call `getActiveAssignment()` (even when `activeMission !== null`) to reconcile `ASSIGNED → ARRIVED` or a newer `assignmentId`.

### [HIGH] 2. `ensureConnected()` Backoff Wait + Unreachable Manual "Reconnect" Button
- **Files:** `mobile/src/core/realtime/wsClient.ts:304-327`, `mobile/src/features/operator/OperatorShellScreen.tsx:166, 350-361`, `mobile/src/features/citizen/CitizenShellScreen.tsx:169-183`
- **Problem:**
  - `ensureConnected(timeoutMs)` only starts a dial when `status === 'disconnected'`, not `'reconnecting'`. If the socket is sleeping on a 10–15 s backoff timer after a brief outage, tapping **Go On Duty** (`ensureWsConnected(8000)`) times out even when the backend is reachable.
  - Both shells render the manual **Reconnect** button only when `wsStatus === 'disconnected'`, which is unreachable for an authenticated user in `'reconnecting'`.
- **How to fix:** Have `ensureConnected()` call `reconnectNow()` immediately when `status === 'reconnecting'`, and display the manual **Reconnect** button when `wsStatus === 'reconnecting' || wsStatus === 'disconnected'`.

### [MEDIUM] 3. Infinite `1006` Reconnect Loop on Server-Rejected Non-Expired JWT
- **Files:** `mobile/src/core/realtime/wsClient.ts:263-274`, `mobile/src/core/realtime/RealtimeContext.tsx:253-256`
- **Problem:** On `1006` upgrade failure, `wsClient.ts:265` only checks local JWT `exp`. If the server rejects a non-expired token with HTTP `401` (e.g., rotated `JWT_SECRET`), Citizens and `OFF_DUTY` Operators loop in `'reconnecting'` forever without triggering `onAuthInvalid()`.
- **How to fix:** After consecutive `1006` failures before `open`, probe a lightweight authenticated REST endpoint (e.g., `GET /api/operators/duty` or `GET /api/incidents/mine`) and call `onAuthInvalid()` if HTTP `401` is returned.

### [MEDIUM] 4. Logged-In Operator Trapped If Saved LAN Server IP Changes Mid-Session
- **Files:** `mobile/src/core/auth/AuthContext.tsx:255-283`, `mobile/src/features/operator/OperatorShellScreen.tsx:125-151`, `mobile/App.tsx:97`
- **Problem:** `ServerSettingsModal` is only mounted in `AuthScreen` and `RecoveryScreen`. If the LAN IP changes while an Operator is signed in, **Sign out** fails trying to reach `POST /api/operators/duty/off` on the old IP, blocking logout with no way to change Server Settings without restarting the app.
- **How to fix:** Expose **Server Settings** (or a confirmation-gated local sign-out fallback when the server is unreachable) inside `OperatorShellScreen`.

### [LOW] 5. Minor UX & Edge-Case Polish
- Clear `resolutionNotice` in `OperatorShellScreen.tsx:80-82` whenever `activeMission?.assignmentId` changes so a stale *"resolved"* banner never displays above a newly pushed chained assignment.
- Include route/operator-coords readiness in `fitBoundsKey` (`operatorMapHelpers.ts:101`) so the Operator map re-fits once GPS and the OSRM route load after mission hydration.
- Hydrate Citizen's initial list directly from `AuthContext.runBootstrap` (instead of discarding the `GET /api/incidents/mine` result and waiting on WS `connected`).
- Wrap `normalizeBaseUrl(envUrl)` in `serverConfig.ts:24-28` in `try/catch`; add `nestedScrollEnabled` to `OperatorMissionMap` (`WebView`) inside `ScrollView` on Android; add an `AppState` `'active'` listener to kick `reconnectWs()` immediately when returning from background.

---

## Member 3 — Yousef Walid (Admin Web Map `frontend/`, Admin Stats SQL/API, Demo Script & Deployment)

### [CRITICAL] 1. Severe DOM Thrashing on `operator_locations_batch` (Browser Freeze Risk Under Stress/Spike)
- **Files:** `frontend/src/app/features/dashboard/live-map.component.ts:141-156, 194-199, 226-231`, `frontend/src/styles.css:93-95`
- **Problem:** On **every** `operator_locations_batch` tick (500–1,000 operators every 500 ms), `syncOperatorMarker()` unconditionally calls `existing.setIcon(icon)` and `existing.setPopupContent(popup)`. In Leaflet 1.9.4, `setIcon()` always destroys and recreates the marker's DOM `<div>` + SVG node and event listeners—causing **1,000–2,000 DOM teardowns/sec** and breaking the CSS smooth movement transition (`.edos-operator { transition: transform 0.35s linear; }`). Also `zIndexOffset` is never updated when status changes.
- **How to fix:** Track each marker's last rendered `dutyStatus` / `status` (and popup data), and **only** call `setLatLng()` on location-only updates; call `setIcon()`, `setPopupContent()`, and `setZIndexOffset()` only when status/label actually changes.

### [CRITICAL] 2. Snapshot vs. WebSocket Hydration Race Condition (No Delta Buffering)
- **Files:** `frontend/src/app/features/dashboard/dashboard.component.ts:41-50, 85-98`, `frontend/src/app/features/dashboard/live-map.component.ts:72-82`
- **Problem:** `ngOnInit()` starts `loadSnapshot()` and `ws.connect()` concurrently without buffering WS events. Any live WS events arriving while the REST snapshot is in flight are wiped when `loadSnapshot()` calls `liveMap.setSnapshot()` (`this.incidents.clear()`, `this.operators.clear()`). Overlapping `loadSnapshot()` calls are also not cancelled or added to `this.subs`.
- **How to fix:** Follow the connect-first + buffer-then-replay pattern in `docs/websocket-contract.md:65-104` (open `/ws`, buffer incoming frames until `forkJoin` resolves, apply snapshot, replay buffer, then switch to live mode; cancel prior snapshot requests via `switchMap` / tracked subscription).

### [CRITICAL] 3. Monotonic Incident Status Violated (`incident_created` / Out-of-Order Downgrade Bug)
- **Files:** `frontend/src/app/features/dashboard/dashboard.component.ts:55-66`, `frontend/src/app/features/dashboard/live-map.component.ts:84-117`
- **Problem:** A late `incident_created` frame unconditionally overwrites the incident with `PENDING` and nulls out `operatorId`, `assignedAt`, `arrivedAt`, and `resolvedAt`. `updateIncidentFromEvent()` also has no status rank check, allowing an out-of-order `ASSIGNED` frame to regress `ARRIVED`/`RESOLVED` backwards.
- **How to fix:** Define a status rank map (`PENDING: 0, ASSIGNED: 1, ARRIVED: 2, RESOLVED: 3`). On `incident_created`, merge missing metadata (`description`, `createdAt`) without downgrading an existing higher-rank incident; on `incident_updated`, ignore frames with rank lower than current state.

### [CRITICAL] 4. `operator_locations_batch` Does Not Ignore `OFF_DUTY` Units or Stale Timestamps
- **File:** `frontend/src/app/features/dashboard/live-map.component.ts:141-156`
- **Problem:** `applyLocationBatch()` does not check `if (prev?.dutyStatus === 'OFF_DUTY') continue;` (violating `docs/websocket-contract.md:65`) and does not guard against older `item.updatedAt` overwriting a newer `prev.locationUpdatedAt`.
- **How to fix:** Skip batch items whose current `dutyStatus === 'OFF_DUTY'` or whose `updatedAt` is older than `prev.locationUpdatedAt`.

### [HIGH] 5. Admin WebSocket Reconnect Bugs (`admin-ws.service.ts`)
- **File:** `frontend/src/app/core/admin-ws.service.ts:33-103`
- **Problems:**
  - `ws.onclose` does not check `if (this.socket !== ws) return;`, so closing an old socket can clobber a newly opened socket and spawn duplicates.
  - Expired JWT (`401` upgrade rejection) surfaces as `CloseEvent.code === 1006`, which retries infinitely instead of checking JWT expiry and logging out.
  - Backoff (`1s → 2s → 4s → 8s → 15s`) has no random jitter.
  - If initial page load fails while the backend is briefly down, `hasConnectedOnce` is `false` when retry succeeds, so `reconnected$` never fires and `loadSnapshot()` is never retried.
- **How to fix:** Guard `onclose`/`onmessage`/`onopen` with `if (this.socket !== ws) return;`, check JWT `exp` on `1006`, add equal jitter to reconnect delays, and trigger snapshot hydration whenever `connected` opens after an initial load error.

### [HIGH] 6. `backend/Dockerfile` Breaks Graceful Shutdown (`1001 GOING_AWAY`) & `SERVER_PORT`
- **File:** `backend/Dockerfile:8-12`
- **Problem:** `ENTRYPOINT ["sh", "-c", "java -Dserver.port=${PORT:-8080} -jar app.jar"]` omits `exec`, so `/bin/sh` runs as PID 1 and does not forward `SIGTERM` to Java—breaking Spring graceful shutdown and WS `1001 GOING_AWAY`. Also `-Dserver.port=${PORT:-8080}` silently overrides `SERVER_PORT`, and the container runs as `root`.
- **How to fix:** Use `ENTRYPOINT ["sh", "-c", "exec java -Dserver.port=${PORT:-${SERVER_PORT:-8080}} -jar app.jar"]` and add a non-root `USER` in the runtime stage.

### [HIGH] 7. Destructive Demo Script Inside Numbered `migrations/` (`006_demo_cleanup.sql`)
- **File:** `migrations/006_demo_cleanup.sql:1-79`
- **Problem:** Placed between `005` and `007`, so applying `migrations/001..007` sequentially wipes all non-admin users, operators, incidents, and assignments. Bare `DELETE`/`UPDATE` statements also fail under `SQL_SAFE_UPDATES = 1` (Error `1175`), and it leaves 0 admins if run before `004_seed_data.sql`.
- **How to fix:** Move it out of `migrations/` (e.g., to `scripts/demo_reset.sql`), add `WHERE ... > 0` safe-update predicates (or temporarily toggle `SQL_SAFE_UPDATES`), and document it as a dev-only script.

### [HIGH] 8. `scripts/demo_live_sim.py` Reads Wrong JSON Field Names from `GET /api/operators/duty`
- **File:** `scripts/demo_live_sim.py:105-107`
- **Problem:** Reads `duty.get("lat")` / `duty.get("lon")`, whereas `OperatorDutyResponse` returns `latitude` / `longitude`, so DB positions are silently ignored.
- **How to fix:** Change lines 106–107 to `duty.get("latitude")` and `duty.get("longitude")`.

### [MEDIUM] 9. Admin Stats Panel & Backend SQL Gaps
- **Files:** `frontend/src/app/features/dashboard/stats-panel.component.ts:32-68`, `backend/src/main/java/com/edos/admin/AdminService.java:51-78`, `migrations/005_admin_stats_views.sql:32-41`
- **Problems:**
  - `setInterval(..., 3000)` and `setWindow()` fire uncancelled `.subscribe()` calls, allowing a slower `All` query to overwrite a newly clicked `15m` view and piling up overlapping polls under slow DB load; in-flight subscription is not unsubscribed in `ngOnDestroy`.
  - `formatDuration(119.6)` renders `"1m 60s"` instead of `"2m 0s"` (`Math.round(seconds % 60)` can equal `60`).
  - `AdminService.getStats()` scans the entire `incidents` table every 3 s because there is no index leading with `created_at`.
  - `v_admin_response_stats_1h` in `005_admin_stats_views.sql` is defined but never queried; `windowMinutes` has no upper bound (huge values overflow MySQL `DATETIME`), `windowMinutes = 0` returns `0.0` if all incidents occurred in the same second, and `AdminService` has no unit tests.
- **How to fix:** Use `switchMap` + RxJS `timer(0, 3000)` with teardown in `stats-panel.component.ts`, round total seconds before computing minutes/seconds in `formatDuration`, add `KEY idx_incidents_created_at (created_at)` on `incidents`, cap `windowMinutes` (e.g., `<= 525600`), and add `AdminServiceTest.java`.

### [MEDIUM] 10. Frontend Auth UX, Broken Default Test & Deployment Notes
- **Files:** `frontend/src/app/app.spec.ts:17-22`, `frontend/src/app/features/login/login.component.ts:38-48`, `frontend/src/app/app.routes.ts:7`, `frontend/src/app/core/auth.service.ts:44-48`, `frontend/vercel.json`
- **Problems:**
  - `app.spec.ts` still asserts `<h1>Hello, admin-web</h1>` (fails `ng test`).
  - `login.component.ts:42` misreports network/CORS outages (`status: 0`) as `"Invalid email or password."`.
  - No guest guard on `/login`, and `AuthService.isAuthenticated()` does not check JWT `exp`.
  - `vercel.json` lacks `"outputDirectory": "dist/admin-web/browser"` (relies on manual Vercel project settings).
- **How to fix:** Update `app.spec.ts` to match `<router-outlet />`, check `err.status === 0` first in `login.component.ts`, inspect JWT `exp` in `isAuthenticated()`, and verify Vercel's Output Directory setting.

---

## Member 4 — Hany Ayman (Operator Load-Test Simulator & Street Router)

### [HIGH] 1. `operator_simulator.py` Crashes with `KeyError: 'lat'` on HTTP `409` Duty-On Recovery
- **File:** `loadtest/src/operator_simulator.py:195-209, 233-236`
- **Problem:** When `POST /api/operators/duty/on` returns `409` (operator already `ON_MISSION`), it fetches `GET /api/operators/assignments/active` (which returns `AssignmentResponse`: no `lat`/`lon`, and `incidentStatus` instead of `status`) and pushes it directly into the WS `assignments` queue. Line 234 (`float(assignment["lat"])`) immediately raises `KeyError: 'lat'`, tearing down the operator coroutine.
- **How to fix:** After fetching `/api/operators/assignments/active`, call `GET /api/incidents/{incidentId}` to retrieve `lat` and `lon`, normalize `status = active["incidentStatus"]`, and then enqueue the normalized dict.

### [HIGH] 2. `loadtest/docker-compose.yml` Silently Overrides `simulation_config.json` & Breaks on Linux
- **File:** `loadtest/docker-compose.yml:7, 11, 27, 32`
- **Problem:**
  - `OP_END: ${OP_END:-100}` caps `TIER=stress` (`500`) and `TIER=spike` (`1000`) at 100 operators unless `OP_END` is manually passed.
  - `LOCATION_MODE: ${LOCATION_MODE:-bbox}` overrides `simulation_config.json`'s `"street"` mode.
  - `http://host.docker.internal:8080` fails on Linux Docker without `extra_hosts: ["host.docker.internal:host-gateway"]`.
- **How to fix:** Leave `OP_END` and `LOCATION_MODE` unset by default so the Python scripts fall back to `simulation_config.json`, and add `extra_hosts: ["host.docker.internal:host-gateway"]` to both services.

### [MEDIUM] 3. Operator Drops Failed Missions Permanently (Can Stall Backlog Drain)
- **File:** `loadtest/src/operator_simulator.py:279-280, 292-301`
- **Problem:** If `arrive` or `resolve` fails after retries (e.g., transient `500` or timeout), the operator returns to waiting for new assignments while still `ON_MISSION` in MySQL—stalling backlog drain permanently. Also, a retried `resolve` that returns `409` (because the server committed on the timed-out first attempt) does not increment `assignments_resolved`.
- **How to fix:** On `arrive`/`resolve` failure or `409`, reconcile via `GET /api/operators/assignments/active` and retry until the assignment is actually cleared (incrementing `assignments_resolved` when server confirms resolved).

### [LOW] 4. Minor Config Alignment & Cleanup
- `operator_simulator.py:111` reads only `speed_mps` and ignores `speed_kmh` (derive `speed_mps = speed_kmh / 3.6` or validate both match).
- `parse_args()` (`operator_simulator.py:442`) loads `SIM_CONFIG` before parsing `--config`, so passing `--config custom.json` on CLI does not update argparse defaults.
- Move hardcoded `/api/operators/assignments/active` (`line 200`) and `STAGGER_MS` (`line 449`) into `simulation_config.json`, read bbox in `street_router.py:31` from `simulation_config.json` rather than `alexandria_streets.json`, and remove unused `defaultdict`/`field` imports (`lines 19-20`).

---

## Member 5 — Abdelrahman Mohamed (Citizen Simulator, Benchmark Runner, Results & Indexing `007`)

### [CRITICAL] 1. Missing "After Tuning" Result JSONs, Raw `EXPLAIN` Output & Undiagnosed Stress Regression
- **Files:** `loadtest/results/baseline.json`, `loadtest/results/stress.json`, `loadtest/results/spike.json`, `docs/decision_log.md:427`, `loadtest/README.md:86-95`
- **Problem:**
  - All 3 saved JSON files in `loadtest/results/` are tagged `"before_v2"` **only** — no `"after"` result JSON files or saved raw `EXPLAIN ANALYZE` outputs are committed.
  - `D15` reports that after `007`, Stress `create_incident` P95 regressed (`1,440 → 2,575 ms`) and Baseline went `260 → 286 ms`.
- **How to fix:**
  1. Convert `priority_key` from `STORED` to `VIRTUAL` (see #2 below) and optionally investigate the real Stress bottleneck (spatial `PUT /location` write contention + Step 2's full `ST_Distance_Sphere` sort across 500–1,000 `AVAILABLE` operators).
  2. Re-run Baseline, Stress, and Spike cleanly (using identical conditions / multiple runs) and commit **both** `before` and `after` JSON files (e.g., `loadtest/results/before_tuning/*.json` and `loadtest/results/after_tuning/*.json`) plus saved raw `EXPLAIN ANALYZE` output.

### [HIGH] 2. `migrations/007_dispatch_priority_index.sql` Is Non-Idempotent, Uses `STORED` & Diverges from `002_procedures.sql`
- **Files:** `migrations/007_dispatch_priority_index.sql:6-9, 17, 64`, `migrations/002_procedures.sql:280-288`
- **Problems:**
  - Running `007` twice fails with `ERROR 1060: Duplicate column name 'priority_key'` before recreating `sp_dispatch_next()`.
  - Re-applying `migrations/002_procedures.sql` silently overwrites `sp_dispatch_next()` back to the unindexed filesort query.
  - `STORED` writes 7 extra bytes per clustered row and forces `ALGORITHM=COPY`, whereas MySQL 8 InnoDB indexes `VIRTUAL` generated columns with the exact same `0.141 ms` covering index scan and lower write amplification (`ALGORITHM=INPLACE`).
  - Dead variable `v_now` is still declared and assigned on lines 17 and 64.
- **How to fix:** Switch `priority_key` to `VIRTUAL`, guard the `ALTER TABLE` (or document/make it idempotent via `information_schema` check), remove unused `v_now`, and keep `sp_dispatch_next()` in sync with `002_procedures.sql` (coordinate with M1).

### [MEDIUM] 3. `benchmark.py` Reporting & Multi-Machine Caveats
- **Files:** `loadtest/src/benchmark.py:263-272, 556, 608`, `loadtest/Dockerfile`
- **Problems:**
  - `GET /api/admin/stats` is called only **after** drain finishes, so `admin_stats.utilizationPct` is always `0.0` in saved JSONs.
  - Running with `--external-operators` (multi-machine operator split) leaves `"operator": null` with no merge option for external operator metric JSONs.
  - Combining `--warmup-run` with `--external-operators` spawns local ops `1..10` (evicting external ops `1..10` with `4001`) and resets DB duty status behind external operators' backs.
  - `loadtest/Dockerfile` lacks the `mysql` CLI and `scripts/verify_no_double_assignments.sql`, so `benchmark.py` cannot run inside Docker with DB reset/verification.
- **How to fix:** Sample peak/average `utilizationPct` during the active window before drain finishes; add an optional `--merge-operator-metrics <files...>` flag; disallow or guard `--warmup-run` when `--external-operators` is set.

### [LOW] 4. Minor Script & Unit-Test Cleanup
- Fix two-pass `--config` parsing in `citizen_simulator.py:319` and `benchmark.py:623` so CLI `--config` overrides argparse defaults.
- Fix mock field name in `loadtest/tests/test_benchmark.py:108`: change `unitUtilizationPct` to `utilizationPct` to match `AdminStatsResponse.java:18`.
- Remove unused `defaultdict` import in `citizen_simulator.py:21`.
