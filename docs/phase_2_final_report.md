# Smart Emergency Dispatch Optimization System (EDOS) — Phase 2 Final Report

**Alexandria University — Faculty of Engineering | Database Systems Course Project (Part A)**  
**Team:** Yousef Walid · Ali Amr · Eyad Amr · Hany Ayman · Abdelrahman Mohamed

---

## 1. System Overview & End-to-End Architecture

The **Smart Emergency Dispatch Optimization System (EDOS)** is a real-time rapid-response dispatch platform connecting three roles: **Citizens** (reporting emergencies with GPS coordinates, severity `1–5`, and description), **Operators** (rapid-response units automatically dispatched with no accept step), and **Admins** (monitoring all units and incidents live alongside SQL-computed statistics). Every table, constraint, trigger, stored procedure, transaction, and analytics view is written in raw MySQL 8 SQL with Spring JDBC—no ORM-generated schema.

```
┌─────────────────────────┐   REST (JWT) / Raw WS (?token= or Bearer)   ┌──────────────────────────────────────────┐
│ Mobile App (Expo / RN)  │◄───────────────────────────────────────────►│  Spring Boot 3.4 / Java 21 Server        │
│ • Citizen: report/track │                                             │  • REST API (Auth, Incidents, Operators, │
│ • Operator: 2.5s GPS,   │   REST + Raw WS (/ws)                       │    Admin Snapshots & SQL Stats)          │
│   OSM+OSRM route,       │◄───────────────────────────────────────────►│  • Async DispatchService Drainer (5s fb) │
│   arrived → resolved    │                                             │  • Raw WS Handler + AdminLocationBatcher │
└─────────────────────────┘                                             └────────────────────┬─────────────────────┘
┌─────────────────────────┐                                                                  │ Spring JDBC (HikariCP)
│ Admin Web Map (Angular) │   REST (/api/admin/*) + Raw WS (/ws)                             ▼
│ • Leaflet / OSM live map│◄───────────────────────────────────────────►┌──────────────────────────────────────────┐
│ • SQL Statistics Panel  │                                             │  MySQL 8.0 Database (Raw SQL Only)       │
└─────────────────────────┘                                             │  • 6 Normalized Tables + SRID 4326 POINT │
┌─────────────────────────┐                                             │  • Composite FK Disjointness & Triggers  │
│ Load Simulators (Python)│   100–1,000 Async Ops + 1k–5k Incidents     │  • uq_assignments_incident + Virtual     │
│ • Citizen & Operator    │────────────────────────────────────────────►│    uq_active_operator (0 double-assign)  │
│ • 4,511-node OSM A* map │                                             │  • Stored Procedures (SKIP LOCKED)       │
└─────────────────────────┘                                             │  • SQL Analytics Views + priority_key    │
                                                                        └──────────────────────────────────────────┘
```

---

## 2. Database Design & Core Invariants (Extended from Phase 1)

### 2.1 EER Model, Table Rationale & Spatial Strategy

The schema consists of six core tables (`migrations/001_initial_schema.sql`), designed to isolate high-frequency GPS telemetry from dispatch state transitions while enforcing business rules directly inside InnoDB:

![EDOS Relational Schema](Images/schema_alternative_look.png)

| Table | Primary Key | Key Columns & Constraints | Design Rationale |
| :--- | :--- | :--- | :--- |
| `users` | `user_id` | `full_name`, `email` (`UNIQUE`), `password_hash`, `role` (`ENUM`), `UNIQUE (user_id, role)` | Centralizes auth and disjoint role specialization (`CITIZEN`, `OPERATOR`, `ADMIN`) without unused demographic attributes or empty admin junction tables (`D01`, `D03`). |
| `citizens` | `citizen_id` | `user_role` (`CHECK = 'CITIZEN'`), composite FK `(citizen_id, user_role) -> users(user_id, role)` | Enforces role disjointness declaratively in DDL (`ON UPDATE/DELETE RESTRICT`), ensuring only citizens can report incidents (`D02`). |
| `operators` | `operator_id` | `user_role` (`CHECK = 'OPERATOR'`), `duty_status` (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`) | Indexed 3-state `ENUM` eliminates anti-joins on `assignments` during dispatch and makes `OFF_DUTY` and `ON_MISSION` mutually exclusive (`D07`). |
| `operator_current_locations` | `operator_id` | `coordinates` (`POINT NOT NULL SRID 4326`, `SPATIAL INDEX`), `updated_at` (`DATETIME(3)`) | Isolates `170–500` GPS writes/sec in Stress/Spike from `operators` dispatch locks; `O(1)` current-position lookup with explicit `updated_at` heartbeat refresh (`D08`, `D09`). |
| `incidents` | `incident_id` | `citizen_id` (`1:N`), `location` (`POINT SRID 4326`), `severity` (`1..5`), `status`, `created_at`, `priority_key` (Phase 2) | Retains all completed reports for analytics; `1:N` preserves exact load-test counts (`D04`); Phase 2 adds `priority_key` for indexed dispatch ordering (`D15`). |
| `assignments` | `assignment_id` | `incident_id` (`UNIQUE`), `operator_id`, `assigned_at`, `arrived_at`, `resolved_at`, `active_operator_id` (`VIRTUAL UNIQUE`) | Separates dispatch execution from reporting, enforces timeline order (`assigned_at <= arrived_at <= resolved_at`), and blocks double assignments at storage level (`D05`, `D06`). |

### 2.2 Two-Layer Concurrency Control (Zero Double Assignment)

1. **Layer 1 — Storage Constraints & In-Memory Triggers:**
   - `UNIQUE KEY uq_assignments_incident (incident_id)` prevents any incident from receiving two operators.
   - MySQL lacks partial unique indexes, so `assignments` uses a virtual generated column `active_operator_id = CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END` with `UNIQUE KEY uq_active_operator (active_operator_id)`. Active missions enforce strict uniqueness (Error `1062`), while resolved rows store `NULL` (allowing unlimited historical missions).
   - Three in-memory `BEFORE UPDATE` triggers (`migrations/003_triggers.sql`) guard forward-only incident transitions (`PENDING -> ASSIGNED -> ARRIVED -> RESOLVED`), forbid `OFF_DUTY <-> ON_MISSION` jumps, and block tampering with assignment bindings/timestamps (`D12`).
2. **Layer 2 — `READ COMMITTED` + Single-Row PK `FOR UPDATE SKIP LOCKED`:**
   - A naive `ORDER BY <expr> LIMIT 1 FOR UPDATE SKIP LOCKED` in MySQL 8 locks every scanned `PENDING` row during filesort, starving concurrent dispatchers.
   - Instead, `sp_dispatch_next()` (`migrations/002_procedures.sql`, updated in `007`) starts a `READ COMMITTED` transaction, selects a candidate via a non-locking `LIMIT v_offset, 1` query, and locks only that single PK row with `FOR UPDATE SKIP LOCKED`—always locking `incidents` before `operators` (fixed lock order prevents deadlocks, advancing `v_offset` on skip up to 200 attempts; `D11`).
   - Verified in Phase 1 with `60/60` simultaneous SQL calls (`305 ms`) and `60/60` simultaneous `POST /api/incidents` API bursts (`0` violations).

### 2.3 Effective Priority Aging Formula

$$P_{\text{eff}} = (10 \times \text{severity}) + \left(10 \times \frac{\text{waiting\_seconds}}{60}\right)$$

Base scores range from `10` (severity 1) to `50` (severity 5), gaining `10 points/minute` (one severity tier per minute). A severity-1 incident overtakes a newly reported severity-5 incident after exactly `4.0 minutes`, guaranteeing zero starvation under the 5-minute Stress backlog. Ties break deterministically by oldest `created_at` (FIFO), then lowest `incident_id`.

---

## 3. Real-Time Architecture & Client Applications (Phase 2)

### 3.1 Raw WebSocket Layer & Asynchronous Dispatch (`backend/`, `docs/websocket-contract.md`)

- **Protocol Choice (Raw WebSockets over STOMP/SockJS):** Clients connect to `ws(s)://<host>:8080/ws` using the same JWT as REST (`Authorization: Bearer <jwt>` for Python/native clients; `?token=<jwt>` for browsers). `JwtAuthFilter` validates tokens during the HTTP upgrade handshake and rejects invalid requests with HTTP `401` before allocating a WebSocket session; REST routes reject query-string tokens, and access logs exclude query strings.
- **Strictly Server-Push Contract:** All mutations remain on REST so transactional stored procedures are the single source of truth. Every WebSocket text frame uses a versioned 4-field JSON envelope (`v: 1`, `type`, `timestamp`, `data`) across six events: `connected`, `assignment_pushed` (to Operator), `incident_created` (to Admins), `incident_updated` (to Admins + reporting Citizen via `i.citizen_id` added to procedure outputs), `operator_status_changed` (to Admins), and `operator_locations_batch` (to Admins).
- **Async Dispatch Decoupling:** `POST /api/incidents` returns `201 PENDING` immediately and triggers `DispatchService`'s background worker pool (`dispatchDrainExecutor`, backed by a `5 s` `@Scheduled` fallback sweep). This keeps citizen reporting latency independent of dispatch lock contention and supports rollback to REST-only mode via `WS_ENABLED=false`.
- **Scale & Backpressure Isolation:**
  - `AdminLocationBatcher` coalesces GPS updates from up to `1,000` operators into batched `operator_locations_batch` frames every `500 ms` (suppressing off-duty units).
  - Each session uses a bounded outbound send queue with send-timeout eviction (`WS 4002`) so a stalled Admin browser never blocks dispatch or other sockets.
  - **Session Lifecycle:** "Latest connection wins" (`WS 4001`, stop auto-reconnect) prevents zombie sockets for Operators and Citizens, while Admins allow multiple concurrent tabs. Server sends Ping control frames every `25 s` (`60 s` pong timeout) and broadcasts `WS 1001 GOING_AWAY` on graceful shutdown.
  - **Reconnect Recovery:** On Operator connect/reconnect, `operatorHydrationExecutor` checks `uq_active_operator` (`EXPLAIN`: `const` lookup) and pushes `assignment_pushed` (`status: ASSIGNED|ARRIVED`, `dispatchDistanceM: null`). Citizens hydrate via `GET /api/incidents/mine`; Admins hydrate via `/api/admin/operators` and `/api/admin/incidents?limit=5000`.
  - **1,000-Operator Overhead Verification:** Connecting `1,000` live operator sockets + a cross-origin Admin browser under 200 incidents/10 s raised REST `p95` by only **`1.38%`** (`23.56 ms → 23.89 ms`) with `0` HikariCP pending connections and `0` SQL violations (`69/69` backend tests passing).

### 3.2 Mobile App (`mobile/` — React Native / Expo)

One unified Expo mobile app serves both **Citizen** and **Operator** roles (blocking `ADMIN` logins to enforce the web-only admin policy):
- **Citizen Flow:** Sign up / log in, capture foreground GPS or drag a Leaflet/OpenStreetMap pin, select severity (`1–5`) and description, submit `POST /api/incidents`, and track live status updates monotonically (`PENDING < ASSIGNED < ARRIVED < RESOLVED`, `D13`).
- **Operator Flow:** Register / log in, hydrate duty state via `GET /api/operators/duty`, open `/ws` before going on duty (`POST /api/operators/duty/on`), stream `PUT /api/operators/location` on a non-overlapping `2.5 s` loop with screen keep-awake, receive instant `assignment_pushed` missions with **no accept step**, view street-level routes via Leaflet/OSM + OSRM (automatic straight-line fallback), advance strictly `arrived → resolved`, and enforce a two-layer logout guard (`POST /api/operators/duty/off`, aborting on `409` so active missions are never abandoned — `D14`). Includes a collapsible **Demo GPS Override** panel to stage the two spatial edge cases in the demo video cleanly.

### 3.3 Admin Web Map & SQL Statistics Panel (`frontend/` — Angular 21 + Leaflet)

Seeded Admin accounts sign into a single live Alexandria OpenStreetMap dashboard (no admin management screen) updated over WebSockets, paired with a live Statistics Panel (`15m`, `1h`, `All`) computed exclusively via MySQL views (`migrations/005_admin_stats_views.sql`):
- `v_incident_response_metrics`: computes `dispatch_latency_sec = (assigned_at - created_at)` and `response_time_sec = (arrived_at - created_at)` at microsecond precision.
- `v_admin_unit_utilization`: computes live on-duty utilization `100.0 * ON_MISSION / NULLIF(AVAILABLE + ON_MISSION, 0)` with `COALESCE(..., 0.0)` zero-division safety (`D10`).
- `AdminService.getStats(windowMinutes)` aggregates `AVG`/`MIN`/`MAX` response time, average dispatch delay, and incidents per hour directly in SQL.

![Live EDOS Admin Web Map and SQL Statistics Panel](Images/admin_web_map_live.png)

---

## 4. Load Testing Methodology & Benchmark Results

### 4.1 Two Load-Test Scripts & Shared Simulation Configuration

Both Python `asyncio` load-test scripts—`loadtest/src/citizen_simulator.py` and `loadtest/src/operator_simulator.py`—plus the end-to-end orchestrator (`loadtest/src/benchmark.py`) read all parameters from **one shared file**, `loadtest/config/simulation_config.json`, matching every required benchmark setting without deviation:

| Simulation Setting | Project Requirement | Configured Value (`simulation_config.json`) |
| :--- | :--- | :--- |
| **City area** | Fixed Alexandria area, ~`2 km × 2 km`; real streets | Central Alexandria (`31.195–31.213°N`, `29.928–29.949°E`) = **`2.002 km × 1.997 km` (`3.998 km²`)**; pre-cached OSM graph (`4,511` nodes, `5,199` edges, 1 connected component) with local A* shortest-path routing (avg route `1.62 km`, max `4.45 km`) |
| **Operator speed** | `120 km/h` (~`33 m/s`) | `120.0 km/h` (`33.3333 m/s`) |
| **Location update** | Every `2–3 s` | Uniform random `[2.0 s, 3.0 s]` (`PUT /api/operators/location`) |
| **On-scene time** | Negligible (`0–2 s`) | Uniform random `[0.0 s, 2.0 s]` between `arrive` and `resolve` |
| **Multi-machine LAN** | ≥ 2 machines on same LAN; operator ID range splitting | Server + MySQL on `192.168.1.7:8080`; load scripts on separate LAN client machine; supports `--op-start` / `--op-end` (e.g. `1–250`, `251–500`) and Docker Compose splitting |

Each simulated operator runs as an independent concurrent coroutine with its own account (`op.{id:04d}@edos.alex.eg`), JWT token, dedicated WebSocket reader coroutine, and REST workflow coroutine (`duty/on`, street-routed GPS updates, `arrive`, `resolve`, `duty/off`).

### 4.2 Full Tier Results (Baseline, Stress & Bonus Spike)

All three tiers ran to **100% incident resolution** across the LAN (`loadtest/results/{baseline,stress,spike}.json`), followed by automated execution of all five SQL invariant checks in `scripts/verify_no_double_assignments.sql`:

| Metric | Baseline (Required) | Stress (Required) | Spike (Bonus) |
| :--- | :---: | :---: | :---: |
| **Simulated Operators / Incidents** | `100` / `1,000` | `500` / `5,000` | `1,000` / `1,000` (burst) |
| **Target Window / Actual Submission** | `5 min` / `299.71 s` (`3.34 rps`) | `5 min` / `299.96 s` (`16.67 rps`) | `30 s` / `0.642 s` (`1,556.6 rps`) |
| **Post-Window Drain / Total Duration** | `88.70 s` / **`389.55 s` (6.49 min)** | `88.15 s` / **`389.43 s` (6.49 min)** | `111.88 s` / **`113.70 s` (1.90 min)** |
| **`POST /api/incidents` Avg / P50 / P95** | **`42.16`** / `5.04` / **`259.90 ms`** | **`187.85`** / `4.64` / **`1,439.66 ms`** | **`141.03`** / `108.44` / **`467.88 ms`** |
| **Operator Overall Avg / P95 (Total Reqs)** | **`28.40`** / **`7.87 ms`** (`16,921`) | **`109.30`** / **`11.83 ms`** (`82,389`) | **`107.05`** / **`55.62 ms`** (`51,143`) |
| **`PUT /location` Count / Avg / P95 / P99** | `14,621` / `28.27` / `7.40` / `809.6 ms` | `70,889` / `118.44` / `9.94` / `3,907.8 ms` | `46,143` / `116.76` / `9.74` / `5,209.3 ms` |
| **DB Avg / Min / Max Response Time** | `11.46 s` / `2.02 s` / `123.92 s` | `7.02 s` / `2.03 s` / `128.18 s` | `10.53 s` / `2.27 s` / `109.53 s` |
| **DB Avg Dispatch Latency** | `0.07 s` | `0.15 s` | `5.32 s` |
| **Incidents Resolved / HTTP Errors / WS Reconnects** | `1,000/1,000` / **`0`** / **`0`** | `5,000/5,000` / **`0`** / **`0`** | `1,000/1,000` / **`0`** / **`0`** |
| **Zero-Double-Assignment SQL Violations (5 Checks)** | **`0` (PASS)** | **`0` (PASS)** | **`0` (PASS)** |

![Load-Test API Latency and Full Drain Time](Images/loadtest_latency_drain.png)

**Observations:** All `7,000` incidents across the three tiers resolved with zero errors, zero dropped WebSockets, and zero invariant violations. Notice that in Baseline and Stress, operator `avg_ms > p95_ms` (`109.3 ms` vs. `11.83 ms`): 95% of API calls complete in `4–12 ms`, while ~1–3% experience `3.8–7.3 s` tail stalls under peak write pressure.

---

## 5. Indexing & Query Optimization Analysis

### 5.1 Transformation: Indexing Dynamic Priority Aging (`migrations/007_dispatch_priority_index.sql`)

In Phase 1, `sp_dispatch_next()` selected the highest-priority `PENDING` incident by sorting every pending row on a dynamic expression referencing `v_now`:

```sql
ORDER BY (severity * 10.0) + (TIMESTAMPDIFF(MICROSECOND, created_at, v_now) / 60000000.0) * 10.0 DESC,
         created_at ASC, incident_id ASC
```

Because `v_now` changes every call, MySQL could not use a B-Tree index to avoid filesorting all `PENDING` rows. Factoring out the shared `v_now` term shows an exact algebraic equivalence:

$$P_{\text{eff}} = 10 \cdot \text{now}_{\min} - 10 \cdot (\text{created\_at}_{\min} - \text{severity})$$

Since `now` is identical across all rows during a single dispatch query, maximizing $P_{\text{eff}}$ is strictly equivalent to **minimizing the time-invariant expression `priority_key = created_at - INTERVAL severity MINUTE`**. Migration `007_dispatch_priority_index.sql` adds `priority_key` as a generated column and indexes `(status, priority_key, created_at)` (InnoDB implicitly appends PK `incident_id`), converting incident selection into a single-row covering index scan (`Using index`, no filesort).

### 5.2 Before / After Results & Root-Cause Engineering Diagnosis

![Indexing Microbenchmark vs End-to-End Load-Test Impact](Images/indexing_before_after.png)

| Benchmark Level | Metric | Before (`002`) | After (`007`) | Delta / Outcome |
| :--- | :--- | :---: | :---: | :--- |
| **Query (`EXPLAIN ANALYZE`, 10k pending)** | Execution time / rows read / sort | `18.8 ms` / `10,000` / Filesort | **`0.141 ms`** / **`1`** / Covering index | **133× faster** (`explain_before_after.sql`) |
| **End-to-End Baseline (`100` ops, `1k` inc)** | `create_incident` P95 / Violations | `260 ms` / `0` | `286 ms` / `0` | `+26 ms` (noise / write overhead) |
| **End-to-End Stress (`500` ops, `5k` inc)** | `create_incident` P95 / Violations | `1,440 ms` / `0` | `2,575 ms` / `0` | `+1,135 ms` (write amplification; see below) |
| **End-to-End Spike (`1k` ops, `1k` burst)** | `create_incident` P95 / Violations | `468 ms` / `0` | **`444 ms`** / `0` | **`-24 ms` (-5.1%)** under 1,000-row burst |

**Why a 133× query speedup did not reduce end-to-end Stress P95:**
1. **Near-zero live `PENDING` queue depth in Baseline/Stress:** Because operators keep pace with arrivals (`avgDispatchLatencySec = 0.07 s` Baseline, `0.15 s` Stress), there are typically only `0–3` `PENDING` incidents in the table at any moment. Eliminating a 3-row filesort saves microseconds, whereas Spike (`1,000` simultaneous incidents, `5.32 s` dispatch latency) saw a slight improvement (`468 → 444 ms`).
2. **Write amplification from `STORED` column + extra index:** Every incident executes 1 `INSERT` and 3 status `UPDATE`s (`PENDING → ASSIGNED → ARRIVED → RESOLVED`). Using `STORED` instead of `VIRTUAL` adds 7 bytes/row in the clustered index plus extra secondary-index maintenance on every state transition.
3. **True Stress tail-latency bottlenecks identified by telemetry:**
   - **High-frequency spatial writes:** `500–1,000` operators generate `~200–400` `PUT /location` upserts/sec updating `SPATIAL INDEX sidx_op_loc_coordinates` on `operator_current_locations` (causing `p99 = 3.9–5.2 s` checkpoint/latch stalls).
   - **Unindexed Step 2 operator distance sort:** `sp_dispatch_next()` still computes `ST_Distance_Sphere()` and filesorts all `500–1,000` `AVAILABLE` operators on every dispatch because no spatial bounding-box (`MBRContains`) pre-filter narrows the candidate set.
   - **Unindexed Admin stats scans:** `AdminService.getStats()` filters `WHERE created_at >= ...` every `3 s` without a leading index on `incidents(created_at)`.

---

## 6. Verification & Architectural Decision Log Summary

### 6.1 Concurrency & Edge-Case Verification

Every load-test run and concurrency proof executes `scripts/verify_no_double_assignments.sql` across five independent database invariants, achieving **zero violations across all runs**:
1. `duplicate_incident_assignments = 0` (no incident assigned twice).
2. `double_assigned_active_operators = 0` (no operator holds >1 active mission).
3. `incident_status_mismatches = 0` (exact parity between `incidents.status` and `assignments` timestamps).
4. `operator_duty_status_mismatches = 0` (exact parity between `operators.duty_status` and active `assignments`).
5. `overlapping_operator_assignments = 0` (no historical time-interval overlap for any operator).

**Demonstrated Video Edge Cases:**
- **One incident equidistant between two free operators:** `sp_dispatch_next()` breaks exact `ST_Distance_Sphere` ties deterministically by `ORDER BY dist_m ASC, o.operator_id ASC`, assigning the lower `operator_id` while leaving the second unit `AVAILABLE` with zero race conditions.
- **One free operator between two simultaneous incidents:** `sp_dispatch_next()` selects the higher effective priority (`severity` / `priority_key`), breaking equal-priority ties by earliest `created_at` then lowest `incident_id`; the second incident remains `PENDING` and is dispatched automatically as soon as the operator resolves the first mission.

### 6.2 Team Decision Log Summary (`docs/decision_log.md` — 18 Entries Across All 5 Members)

| IDs | Focus Area | Key Engineering Choices | Owners |
| :--- | :--- | :--- | :--- |
| **D01–D03** | Identity & Schema Normalization | `users.role` ENUM + disjoint/partial `citizens`/`operators` via composite FKs + `CHECK`; drop unused demographic fields (`SSN`, `age`). | Yousef Walid, Ali Amr, Eyad Amr |
| **D04–D07** | Incidents, Assignments & Zero-Double-Assignment | `1:N` citizen-incident; separate `assignments` table; `UNIQUE(incident_id)` + virtual `active_operator_id` `UNIQUE`; 3-state `duty_status` ENUM. | Hany Ayman, Abdelrahman Mohamed, Yousef Walid, Ali Amr |
| **D08–D10** | Geospatial & Analytics Readiness | 1:1 `operator_current_locations` table isolating GPS writes; `POINT SRID 4326` + `ST_Distance_Sphere`; snapshot utilization in SQL (`operator_duty_sessions` deferred). | Eyad Amr, Hany Ayman, Abdelrahman Mohamed |
| **D11–D12** | Transaction Locking & Guards | `READ COMMITTED` + non-locking `LIMIT v_offset, 1` + single-row PK `FOR UPDATE SKIP LOCKED` (`incidents → operators`); 3 in-memory `BEFORE UPDATE` triggers. | Hany Ayman, Abdelrahman Mohamed |
| **D13–D14** | Mobile State Reconciliation & Duty Integrity | REST-only writes + raw WS push reconciled in pure TS stores (monotonic citizen status, chained-assignment guards); two-layer operator logout guard (`409` abort). | Ali Amr |
| **D15** | Dispatch Priority Indexing | Generated column `priority_key = created_at - INTERVAL severity MINUTE` + covering index `idx_incidents_dispatch` (`133×` query speedup; end-to-end write trade-offs documented). | Abdelrahman Mohamed |
| **D16** | Real-Time Wire Protocol & Write Boundary | Raw WebSockets (`/ws`) + versioned 4-field JSON envelope strictly for server push; all state mutations remain on REST + stored procedures (`WS_ENABLED=false` rollback). | Eyad Amr |
| **D17** | WebSocket Auth & Session Eviction | Handshake JWT auth (`Authorization: Bearer` or `?token=` with HTTP `401` pre-allocation rejection, no query-string logs); "latest connection wins" (`WS 4001`) for Operators/Citizens, multi-tab for Admins. | Eyad Amr |
| **D18** | Async Draining, Batching & Citizen Push | Non-blocking `dispatchDrainExecutor` (`201 PENDING`), `500 ms` `AdminLocationBatcher` + slow-consumer eviction (`WS 4002`), and opt-in Citizen WS via `i.citizen_id` + `GET /api/incidents/mine` hydration. | Eyad Amr |
