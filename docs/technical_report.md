# EDOS technical report

EDOS (Smart Emergency Dispatch Optimization System) is a real-time emergency dispatch platform built with MySQL 8.0, Spring Boot, Angular, and React Native.

Citizens report emergencies with GPS coordinates, a severity level from 1 to 5, and a short description. Available operators receive assignments automatically over WebSockets with no accept step. Admins monitor active units, incidents, and SQL-computed statistics on a live map. All tables, constraints, triggers, stored procedures, and analytics views are written in raw MySQL 8.0 SQL through Spring JDBC, with no ORM-generated schema.

## System overview

The Expo mobile app (Citizen and Operator roles) and the Angular 21 admin dashboard talk to a single Spring Boot 3.4 server over REST (JWT authentication) and a raw WebSocket endpoint (`/ws`). All state changes run through REST calls backed by transactional stored procedures. The server pools MySQL connections with HikariCP, drains dispatch assignments asynchronously, and batches operator GPS updates for admin browsers. A Python asyncio simulator drives central Alexandria street traffic against the same endpoints for load testing.

## Database design and core invariants

The schema has six normalized InnoDB tables (`migrations/001_initial_schema.sql`) designed to keep high-frequency GPS writes separate from dispatch locks while enforcing business rules directly in MySQL:

![EDOS relational schema](Images/schema_alternative_look.png)

| Table | Primary key | Columns and constraints | Rationale |
| :--- | :--- | :--- | :--- |
| `users` | `user_id` | `full_name`, `email` (`UNIQUE`), `password_hash`, `role` (`ENUM`), `UNIQUE (user_id, role)` | Centralizes auth and mutually exclusive roles (`CITIZEN`, `OPERATOR`, `ADMIN`) without unused demographic fields or empty admin junction tables. |
| `citizens` | `citizen_id` | `user_role` (`CHECK = 'CITIZEN'`), composite FK `(citizen_id, user_role) -> users(user_id, role)` | Enforces role disjointness in DDL (`ON UPDATE/DELETE RESTRICT`) so only citizens can report incidents. |
| `operators` | `operator_id` | `user_role` (`CHECK = 'OPERATOR'`), `duty_status` (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`) | Indexed 3-state enum avoids anti-joins on `assignments` during dispatch and prevents contradictory duty states. |
| `operator_current_locations` | `operator_id` | `coordinates` (`POINT NOT NULL SRID 4326`), `updated_at` (`DATETIME(3)`) | Isolates 170 to 500 GPS writes/sec from `operators` dispatch locks; explicit `updated_at` refreshes stationary heartbeats. |
| `incidents` | `incident_id` | `citizen_id` (1:N), `location` (`POINT SRID 4326`), `severity` (1 to 5), `status`, `created_at`, `priority_key` | Retains completed reports for analytics; virtual `priority_key` supports indexed dispatch ordering. |
| `assignments` | `assignment_id` | `incident_id` (`UNIQUE`), `operator_id`, `assigned_at`, `arrived_at`, `resolved_at`, `active_operator_id` (`VIRTUAL UNIQUE`) | Separates dispatch execution from reporting, enforces timeline order (`assigned_at <= arrived_at <= resolved_at`), and blocks double assignments in storage. |

### Two-layer concurrency control

1. Storage constraints and triggers. `UNIQUE KEY uq_assignments_incident (incident_id)` stops two operators from claiming the same incident (MySQL error `1062`). Because MySQL lacks partial unique indexes, `assignments` uses a virtual generated column `active_operator_id = CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END` with `UNIQUE KEY uq_active_operator (active_operator_id)`: active rows stay strictly unique while resolved rows hold `NULL` and preserve full history. Three `BEFORE UPDATE` triggers (`migrations/003_triggers.sql`) restrict status transitions to `PENDING -> ASSIGNED -> ARRIVED -> RESOLVED`, block direct `OFF_DUTY` to `ON_MISSION` jumps, and prevent edits to assignment bindings or timestamps.
2. Row locking in `sp_dispatch_next()`. Under `READ COMMITTED`, a naive `ORDER BY <expr> LIMIT 1 FOR UPDATE SKIP LOCKED` locks every scanned `PENDING` row during filesort. Instead, `sp_dispatch_next()` (`migrations/002_procedures.sql`, updated in `007_dispatch_priority_index.sql`) separates candidate selection (`LIMIT v_offset, 1` non-locking read) from single-row PK locking with `FOR UPDATE SKIP LOCKED`. It advances `v_offset` on contention (up to 200 attempts) and always locks `incidents` before `operators` to prevent deadlocks. Both `scripts/concurrency_proof.py` (direct SQL) and `scripts/concurrency_proof_api.py` (HTTP bursts) passed 60 simultaneous dispatch calls with 0 violations.

### Effective priority aging

```math
P_{\text{eff}} = (10 \times \text{severity}) + \left(10 \times \frac{\text{waiting\_seconds}}{60}\right)
```

Base scores range from 10 (severity 1) to 50 (severity 5) and grow at 10 points per minute (one severity tier per minute). A severity-1 incident overtakes a new severity-5 incident after exactly 4.0 minutes, preventing starvation under sustained load. Ties break by oldest `created_at`, then lowest `incident_id`.

## Real-time layer and clients

### Raw WebSocket hub and async dispatch

Clients connect to `ws(s)://<host>:8080/ws` using the same JWT as REST (`Authorization: Bearer <jwt>` for native and Python clients, `?token=<jwt>` for browsers). `JwtAuthFilter` validates the token during the HTTP upgrade handshake and rejects invalid requests with HTTP `401` before allocating a session. REST routes reject query-string tokens, and access logs omit query strings.

All writes stay on REST endpoints backed by stored procedures so the database remains the single source of truth. Every WebSocket text frame uses a four-field JSON envelope (`v: 1`, `type`, `timestamp`, `data`) across six events: `connected`, `assignment_pushed` (to the assigned operator), `incident_created` (to admins), `incident_updated` (to admins and the reporting citizen), `operator_status_changed` (to admins), and `operator_locations_batch` (to admins). See [websocket-contract.md](websocket-contract.md) for full schemas and close codes.

`POST /api/incidents` returns `201 PENDING` immediately and wakes `DispatchService`'s background worker pool (`dispatchDrainExecutor`, backed by a scheduled fallback sweep). WebSockets can be disabled with `WS_ENABLED=false` for REST-only rollback.

- `AdminLocationBatcher` coalesces GPS updates every `500 ms` into `operator_locations_batch` frames and skips off-duty units.
- Each session has a bounded outbound queue with send-timeout eviction (`WS 4002`), so a slow browser cannot block dispatch or other sockets.
- Operator and citizen sockets use "latest connection wins" (`WS 4001`, stop auto-reconnect) to clear stale connections, while admins can keep multiple tabs open.
- On operator connect or reconnect, `operatorHydrationExecutor` checks `uq_active_operator` (`const` lookup) and pushes `assignment_pushed` (`ASSIGNED` or `ARRIVED`, `dispatchDistanceM: null`). Citizens hydrate through `GET /api/incidents/mine`, and admins hydrate through `/api/admin/operators` and `/api/admin/incidents?limit=5000`.
- Connecting 1,000 live operator sockets and an admin browser under 200 incidents over 10 s raised REST p95 by 1.38% (`23.56 ms` to `23.89 ms`) with 0 HikariCP pending connections and 0 SQL violations.

### Mobile app

One React Native / Expo app (`mobile/`) serves Citizen and Operator accounts and blocks `ADMIN` logins:

- Citizens sign up or log in, pick a location via foreground GPS or a draggable Leaflet/OpenStreetMap pin, choose severity 1 to 5 and a description, submit `POST /api/incidents`, and track monotonic status updates (`PENDING < ASSIGNED < ARRIVED < RESOLVED`).
- Operators hydrate duty status via `GET /api/operators/duty`, open `/ws` before calling `POST /api/operators/duty/on`, send GPS pings every `2.5 s` with screen keep-awake, and receive `assignment_pushed` missions immediately without an accept step. Routes render with Leaflet/OSM and OSRM (falling back to a dashed straight line). Operators step through `Arrived` and `Resolved` in order and cannot log out or go off duty while on a mission (`409`). A collapsible Demo GPS Override panel supports testing spatial edge cases.

### Admin web map and SQL statistics

Seeded admin accounts sign into an Angular 21 dashboard (`frontend/`) with a live Alexandria OpenStreetMap updated over WebSockets and a statistics panel (`15m`, `1h`, `All`) backed by two raw SQL views in `migrations/005_admin_stats_views.sql`:

- `v_incident_response_metrics` calculates `dispatch_latency_sec = (assigned_at - created_at)` and `response_time_sec = (arrived_at - created_at)`.
- `v_admin_unit_utilization` calculates `100.0 * ON_MISSION / NULLIF(AVAILABLE + ON_MISSION, 0)` with `COALESCE(..., 0.0)` to avoid division by zero.
- `AdminService.getStats(windowMinutes)` aggregates average, min, and max response time, average dispatch latency, and incidents per hour directly in SQL.

![EDOS admin web map and SQL statistics panel](Images/admin_web_map_live.png)

## Load testing and benchmark results

### Shared simulation config

The Python `asyncio` simulators (`loadtest/src/citizen_simulator.py`, `loadtest/src/operator_simulator.py`) and benchmark orchestrator (`loadtest/src/benchmark.py`) read all settings from `loadtest/config/simulation_config.json`:

| Setting | Configured value |
| :--- | :--- |
| City area | Central Alexandria (`31.195` to `31.213°N`, `29.928` to `29.949°E`, about 2 km x 2 km); pre-cached OSM street graph (`4,511` nodes, `5,199` edges) with local A* routing |
| Operator speed | `120.0 km/h` (`33.3333 m/s`) |
| Location updates | Uniform random `2.0 s` to `3.0 s` (`PUT /api/operators/location`) |
| On-scene time | Uniform random `0.0 s` to `2.0 s` between `arrive` and `resolve` |
| Distributed runs | Supports `--op-start` and `--op-end` to split operators across LAN machines or Docker Compose containers |

Each simulated operator runs as an independent coroutine with its own account, JWT, WebSocket reader task, and REST workflow task.

### Saved results after tuning

All three tiers in `loadtest/results/after_tuning/` ran to 100% incident resolution and passed all five SQL invariant checks in `scripts/verify_no_double_assignments.sql`:

| Metric | Baseline | Stress | Spike |
| :--- | :---: | :---: | :---: |
| Operators / incidents | 100 / 1,000 | 500 / 5,000 | 1,000 / 1,000 (burst) |
| Target window / submission time | 5 min / 299.72 s (3.34 rps) | 5 min / 299.96 s (16.67 rps) | 30 s / 0.69 s (1,440.75 rps) |
| Post-window drain / total duration | 107.33 s / 408.41 s | 105.24 s / 406.94 s | 117.69 s / 119.83 s |
| `POST /api/incidents` avg / p95 | 6.41 ms / 8.28 ms | 23.26 ms / 12.03 ms | 139.37 ms / 421.28 ms |
| Operator API avg / p95 / p99 | 6.33 / 8.52 / 12.61 ms | 17.48 / 8.41 / 164.76 ms | 6.67 / 8.10 / 89.23 ms |
| Operator requests | 17,862 | 88,897 | 55,809 |
| DB avg / min / max response time | 10.88 s / 2.03 s / 123.51 s | 6.38 s / 2.03 s / 121.33 s | 11.13 s / 2.69 s / 116.01 s |
| DB avg dispatch latency | 0.00 s | 0.04 s | 4.27 s |
| Resolved / HTTP errors / WS reconnects | 1,000 / 0 / 0 | 5,000 / 0 / 0 | 1,000 / 0 / 0 |
| SQL invariant violations (5 checks) | 0 | 0 | 0 |

All 7,000 incidents across the three tiers resolved with zero HTTP failures, zero WebSocket reconnects, and zero invariant violations. Under Stress, `avg_ms` exceeds `p95_ms` (`23.26` vs `12.03 ms` on incident creation, `17.48` vs `8.41 ms` on operator requests) because 95% of requests stay fast while a small tail stalls under peak write load.

## Indexing and SQL tuning

### Virtual `priority_key` index (`migrations/007_dispatch_priority_index.sql`)

Originally, `sp_dispatch_next()` sorted every `PENDING` row using a dynamic expression containing `v_now`:

```sql
ORDER BY (severity * 10.0) + (TIMESTAMPDIFF(MICROSECOND, created_at, v_now) / 60000000.0) * 10.0 DESC,
         created_at ASC, incident_id ASC
```

Because `v_now` changes on every call, MySQL had to filesort all `PENDING` rows. Factoring out `v_now` shows an exact equivalence:

```math
P_{\text{eff}} = 10 \cdot \text{now}_{\min} - 10 \cdot (\text{created\_at}_{\min} - \text{severity})
```

Maximizing $P_{\text{eff}}$ is identical to minimizing the time-invariant generated column `priority_key = created_at - INTERVAL severity MINUTE`. Migration `007_dispatch_priority_index.sql` defines `priority_key` as a `VIRTUAL` generated column (replacing any earlier `STORED` column to remove clustered-index write overhead) and adds `idx_incidents_dispatch (status, priority_key, created_at)`. InnoDB appends the primary key `incident_id` implicitly, turning dispatch selection into a 1-row covering index lookup.

In an isolated `EXPLAIN ANALYZE` test on 10,000 `PENDING` rows (`loadtest/explain_before_after.sql`), query execution dropped from `18.8 ms` (10,000 rows read + filesort) to `0.141 ms` (1 row read, covering index).

### Location write tuning (`migrations/008_location_update_perf.sql`)

`sp_dispatch_next()` sorts `AVAILABLE` operators with `ST_Distance_Sphere()` and does not use the R-tree index on `operator_current_locations.coordinates`. Migration `008_location_update_perf.sql` drops the unused `sidx_op_loc_coordinates` index to remove R-tree latch overhead on every 2 to 3 s GPS update and moves location writes into `sp_update_operator_location`.

### Before and after tuning (`loadtest/results/`)

Both `before_tuning` and `after_tuning` runs used the same InnoDB settings (`innodb_flush_log_at_trx_commit=2`, `sync_binlog=0`, 1 GB buffer pool) so per-commit disk fsync stalls did not hide SQL and index changes.

| Tier | Metric | Before tuning | After tuning |
| :--- | :--- | :---: | :---: |
| Baseline | `POST /api/incidents` avg / p95 | 7.64 / 8.84 ms | 6.41 / 8.28 ms |
| Baseline | Operator API avg / p95 / p99 | 7.62 / 8.84 / 19.57 ms | 6.33 / 8.52 / 12.61 ms |
| Baseline | `PUT /api/operators/location` p99 / max | 12.93 / 712.13 ms | 11.00 / 39.96 ms |
| Stress | `POST /api/incidents` avg / p95 | 18.87 / 8.69 ms | 23.26 / 12.03 ms |
| Stress | Operator API avg / p95 / p99 | 15.31 / 8.40 / 291.62 ms | 17.48 / 8.41 / 164.76 ms |
| Stress | `PUT /api/operators/location` p99 / max | 345.84 / 2,862.61 ms | 189.06 / 2,782.02 ms |
| Spike | `POST /api/incidents` avg / p95 | 168.48 / 663.68 ms | 139.37 / 421.28 ms |
| Spike | Operator API avg / p95 / p99 | 56.02 / 82.66 / 1,987.07 ms | 6.67 / 8.10 / 89.23 ms |
| Spike | `PUT /api/operators/location` p99 / max | 2,141.79 / 5,748.98 ms | 12.75 / 501.62 ms |

The largest gains appeared on the 1,000-operator Spike burst, where `POST /api/incidents` p95 fell from `663.68 ms` to `421.28 ms`, operator API p99 fell from `1,987.07 ms` to `89.23 ms`, and `PUT /api/operators/location` p99 fell from `2,141.79 ms` to `12.75 ms` (max `5,748.98 ms` to `501.62 ms`). Remaining Stress tail latency comes from `sp_dispatch_next()` computing `ST_Distance_Sphere()` across all `AVAILABLE` operators without a bounding-box pre-filter, plus periodic admin stats queries scanning `incidents` by `created_at` without a leading index on `created_at`.

## Verification and edge cases

Every benchmark run and concurrency proof executes five SQL checks in `scripts/verify_no_double_assignments.sql`, all returning 0 violations:

1. `duplicate_incident_assignments`: no incident is assigned more than once.
2. `double_assigned_active_operators`: no operator holds more than one active mission.
3. `incident_status_mismatches`: `incidents.status` matches `assignments` timestamps.
4. `operator_duty_status_mismatches`: `operators.duty_status` matches active `assignments`.
5. `overlapping_operator_assignments`: no operator has overlapping historical mission intervals.

Two tie-breaking edge cases are also verified deterministically:

- One incident equidistant between two free operators: `ORDER BY dist_m ASC, o.operator_id ASC` assigns the lower `operator_id` and leaves the other unit `AVAILABLE`.
- One free operator between two simultaneous incidents: the higher effective priority (`priority_key`) dispatches first, with ties broken by oldest `created_at` then lowest `incident_id`; the remaining incident stays `PENDING` until the operator resolves the first mission.

## Decision log summary

Full context, rejected options, and rationales for `D01` through `D18` live in [decision_log.md](decision_log.md).

| IDs | Area | Decisions |
| :--- | :--- | :--- |
| D01 to D03 | Identity and schema | `users.role` enum with disjoint `citizens`/`operators` subtypes via composite FKs and `CHECK` constraints; drop unused demographic columns. |
| D04 to D07 | Incidents and assignments | 1:N citizen-incident; separate `assignments` table; `UNIQUE(incident_id)` and virtual `active_operator_id` `UNIQUE`; 3-state `duty_status` enum. |
| D08 to D10 | Geospatial and stats | Separate `operator_current_locations` table for GPS writes; `POINT SRID 4326` with `ST_Distance_Sphere`; snapshot utilization computed in SQL. |
| D11 to D12 | Locking and guards | `READ COMMITTED` with non-locking `LIMIT v_offset, 1` and single-row PK `FOR UPDATE SKIP LOCKED` (`incidents` before `operators`); 3 `BEFORE UPDATE` triggers. |
| D13 to D14 | Mobile state and logout | REST-only writes with WS updates reconciled monotonically in TypeScript stores; two-layer operator logout guard (`409` abort). |
| D15 | Dispatch priority index | `priority_key = created_at - INTERVAL severity MINUTE` with covering index `idx_incidents_dispatch` (later switched to `VIRTUAL` in `007`). |
| D16 | WebSocket protocol | Raw `/ws` with 4-field JSON envelope for server push only; mutations stay on REST + stored procedures; `WS_ENABLED=false` rollback. |
| D17 | WebSocket auth and lifecycle | Handshake JWT auth (HTTP `401` before session allocation, no query-string logs); latest-connection-wins (`4001`) for operators/citizens, multi-tab for admins. |
| D18 | Async drain and batching | Non-blocking `dispatchDrainExecutor` (`201 PENDING`), `500 ms` `AdminLocationBatcher` with `4002` slow-consumer eviction, and opt-in citizen WS push. |
