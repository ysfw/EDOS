# Smart Emergency Dispatch Optimization System (Part A, Phases 1 & 2) Decision Log
## D01

* Date: 4-12-2026
* Decision: Remove the `Admin` subtype table and `admin -> incident` / `admin -> operator` $M:N$ relationships; use `users.role ENUM('CITIZEN', 'OPERATOR', 'ADMIN')` with a disjoint, partial specialization (`citizens`, `operators`).

### Context
Early ERD drafts included an `Admin` subtype with $M:N$ links to `Incident` and `Operator`, and a later draft considered an `is_admin` boolean on `users`. Admin accounts are seeded and only view the live map and statistics panel with no admin management workflows.

### Options considered

Option 1: Separate `Admin` table with $M:N$ relationships (or `is_admin` boolean)
* Pros: Visually mirrors all three user roles as subtypes.
* Cons: $M:N$ relationships represent stored associations rather than read permissions, leaving empty junction tables; an `is_admin` boolean allows illegal states such as `is_admin = TRUE` while also appearing in `operators`.

Option 2: `users.role` ENUM + disjoint, partial specialization (`citizens`, `operators`)
* Pros: Makes all three login roles mutually exclusive by construction, removes empty admin and junction tables, and matches the auth requirements.
* Cons: `ADMIN` does not appear as a separate table in the physical schema.

### Choice and reason
Chose Option 2. Replacing `is_admin` and the `Admin` entity with `users.role` keeps the EER consistent (disjoint, partial) and drops unused tables.

### AI input
* Suggestion: Delete the `Admin` subtype and its $M:N$ read-permission relationships, and use `role ENUM('CITIZEN', 'OPERATOR', 'ADMIN')` instead of `is_admin`.
* Team's response: Accepted
* Reason: Prevents dual-role states and removes empty junction tables.

### Owner
Yousef Walid

## D02

* Date: 4-12-2026
* Decision: Enforce subtype role disjointness in DDL via composite foreign keys `(user_id, role)` and `CHECK` constraints on `citizens` and `operators`.

### Context
With single-column foreign keys (`citizens.citizen_id -> users.user_id`), MySQL cannot stop an `ADMIN` or `OPERATOR` from being inserted into `citizens`, nor can it prevent changing a user's `role` after creation.

### Options considered

Option 1: Composite foreign key + `CHECK` constraint
* Pros: Enforced directly by the database; `ON UPDATE RESTRICT` blocks post-creation role changes; child inserts acquire shared parent-row locks automatically.
* Cons: Adds a 1-byte `user_role` column to `citizens` and `operators` that must repeat the exact `ENUM` list from `users.role`.

Option 2: `BEFORE INSERT` / `BEFORE UPDATE` triggers
* Pros: Keeps `citizens` and `operators` free of the extra `user_role` column.
* Cons: Requires maintaining three or more triggers and does not acquire parent-row FK locks unless explicit `FOR SHARE` queries are written.

### Choice and reason
Chose Option 1. Composite foreign keys enforce role integrity inside the database with minimal storage overhead.

### AI input
* Suggestion: Expose `UNIQUE (user_id, role)` on `users` and reference it from `citizens` and `operators` with role-locked `CHECK` constraints.
* Team's response: Accepted
* Reason: Enforces disjointness and blocks role changes at the database level.

### Owner
Ali Amr

## D03

* Date: 4-12-2026
* Decision: Remove unused demographic attributes (`SSN`, `age`, `address`, `gender`, `phone`) from `users`.

### Context
Early drafts included demographic fields on `users`, including `age` (which goes stale) and `SSN`. Neither the Phase 1 REST API nor the Phase 2 load-test scripts use these fields.

### Options considered

Option 1: Keep demographic attributes on `users`
* Pros: Resembles a general-purpose user profile table.
* Cons: Storing `age` violates ER design rules because it goes stale; requiring unique `SSN` forces load-test scripts to generate 1,000+ dummy SSNs and complicates seeded admin rows without functional benefit.

Option 2: Keep only auth and identity attributes
* Pros: Minimal schema (`user_id`, `full_name`, `email`, `password_hash`, `role`, `created_at`); simplifies seeding and Phase 2 load-test account generation.
* Cons: Adding profile fields later requires an `ALTER TABLE`.

### Choice and reason
Chose Option 2. Dropping unused columns avoids stale attributes (`age`) and extra setup work in Phase 2 load tests.

### AI input
* Suggestion: Drop `SSN`, `age`, `address`, `gender`, and `phone` because the spec does not use them.
* Team's response: Accepted
* Reason: Keeps the schema tied to actual requirements and simplifies load-test scripts.

### Owner
Eyad Amr

## D04

* Date: 4-12-2026
* Decision: Model `Citizen` and `Incident` as `1:N` (`Citizen` partial `0:N`, `Incident` total `1:1`) instead of `M:N` proximity-based report merging.

### Context
The team considered an $M:N$ relationship so multiple citizens reporting the same emergency could be merged into one incident.

### Options considered

Option 1: $M:N$ with proximity deduplication
* Pros: Models multiple witnesses reporting the same event.
* Cons: GPS jitter prevents schema-level deduplication; in Phase 2 Stress tests (5,000 random incidents in a $2\text{ km} \times 2\text{ km}$ grid), proximity merging would collapse distinct simulated incidents and distort incident counts and response metrics.

Option 2: Direct `1:N` (`incidents.citizen_id` FK)
* Pros: Each citizen report maps to one `incident` row, matching Phase 2 load-test counts 1-to-1 with simpler queries and fewer tables.
* Cons: Duplicate witness reports create separate incidents.

### Choice and reason
Chose Option 2. Keeping `1:N` preserves Phase 2 load-test counts and avoids fragile spatial-temporal merging logic outside the project scope.

### AI input
* Suggestion: Use `1:N` to avoid distorting Phase 2 load-test counts in the $2\text{ km} \times 2\text{ km}$ simulation grid.
* Team's response: Accepted
* Reason: Keeps incident counts accurate under high-density load tests.

### Owner
Hany Ayman

## D05

* Date: 4-12-2026
* Decision: Put dispatch bindings and mission timestamps (`assigned_at`, `arrived_at`, `resolved_at`) in a separate `assignments` table (`1:1` with `incidents`, `1:N` with `operators`).

### Context
The team compared storing `operator_id` and mission timestamps on `incidents` vs. moving dispatch execution into `assignments`. Because reassignment is not part of the spec, each incident has at most one assignment over its lifetime.

### Options considered

Option 1: Direct `operator_id` FK and timestamps on `incidents`
* Pros: One fewer table and no join for incident-plus-assignment reads.
* Cons: Leaves sparse `NULL` columns on all `PENDING` incidents, mixes citizen reporting writes with dispatch writes, and crowds `incidents` with timeline checks and active-operator uniqueness logic.

Option 2: Separate `assignments` table (`1:1` with `incidents`, `1:N` with `operators`)
* Pros: Separates reporting from dispatch, avoids sparse `NULL` columns on `PENDING` incidents, centralizes `chk_assignments_timeline` and concurrency constraints, and keeps full historical records in both tables for Phase 2 analytics.
* Cons: Adds one table and a primary-key join when reading incident and assignment details together.

### Choice and reason
Chose Option 2. Separating `assignments` keeps `incidents` focused, isolates dispatch constraints, and supports Phase 2 response-time queries.

### AI input
* Suggestion: Promote assignment to its own entity with lifecycle timestamps, and simplify `Incident` and `Assignment` to `1:1` since reassignment is out of scope.
* Team's response: Accepted
* Reason: Separates writes, constraints, and historical analytics.

### Owner
Abdelrahman Mohamed

## D06

* Date: 4-12-2026
* Decision: Enforce zero double assignment in the database using `UNIQUE KEY uq_assignments_incident (incident_id)` and a virtual generated column `active_operator_id` with `UNIQUE KEY uq_active_operator (active_operator_id)`.

### Context
The database must guarantee that one incident never gets two operators and one operator never holds two active incidents at once. A single composite `UNIQUE(operator_id, incident_id)` does not block `(op_1, inc_1)` + `(op_1, inc_2)` or `(op_1, inc_1)` + `(op_2, inc_1)`.

### Options considered

Option 1: Application-level locking / composite `UNIQUE(operator_id, incident_id)`
* Pros: Simpler DDL.
* Cons: Composite uniqueness fails to block double assignment across different incidents or operators; relying only on application locks violates the spec.

Option 2: Two independent unique indexes (`incident_id` + virtual `active_operator_id`)
* Pros: `UNIQUE(incident_id)` blocks assigning two operators to one incident; `active_operator_id = CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END` with `UNIQUE` uses MySQL's multiple-`NULL` rule to allow unlimited resolved history while blocking two concurrent active missions for one operator (Error `1062`).
* Cons: Uses MySQL 8.0 virtual generated column syntax.

### Choice and reason
Chose Option 2. The database rejects any duplicate incident or duplicate active operator even under 50+ simultaneous dispatch calls.

### AI input
* Suggestion: Replace composite `(operator_id, incident_id)` uniqueness with two independent unique keys, using a virtual generated column for MySQL's missing partial unique index.
* Team's response: Accepted
* Reason: Enforces zero double assignment inside the database.

### Owner
Yousef Walid

## D07

* Date: 4-12-2026
* Decision: Replace boolean `is_on_duty` on `operators` with `duty_status ENUM('OFF_DUTY', 'AVAILABLE', 'ON_MISSION')`.

### Context
With only a boolean `is_on_duty`, finding free operators during dispatch requires anti-joining `assignments` (`WHERE resolved_at IS NULL`) on every dispatch cycle and does not prevent an operator from being `OFF_DUTY` while `ON_MISSION`.

### Options considered

Option 1: Boolean `is_on_duty`
* Pros: Derived solely from `assignments`.
* Cons: Forces anti-joins on the dispatch hot path and allows contradictory states (`is_on_duty = FALSE` while assigned).

Option 2: 3-state `duty_status` ENUM (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`)
* Pros: Allows a compact B-Tree index (`idx_operators_duty_status`) for direct `AVAILABLE` lookups, makes `OFF_DUTY` and `ON_MISSION` mutually exclusive, and stays in sync inside stored procedures.
* Cons: Controlled denormalization requiring procedure-level synchronization with `assignments`.

### Choice and reason
Chose Option 2. The indexed 3-state ENUM speeds up candidate operator lookups under Phase 2 load and simplifies state checks.

### AI input
* Suggestion: Use a 3-state `duty_status` ENUM synchronized inside stored procedures.
* Team's response: Accepted
* Reason: Removes anti-joins on the dispatch hot path and prevents contradictory duty states.

### Owner
Ali Amr

## D08

* Date: 5-12-2026
* Decision: Partition live GPS telemetry into a 1:1 `operator_current_locations` table instead of an append-only `location` log or storing coordinates on `operators`.

### Context
In Phase 2, 500 to 1,000 operators send GPS updates every 2 to 3 seconds (about 170 to 500 writes/sec). Storing coordinates on `operators` causes row-lock contention with dispatch transactions, while an append-only log forces greatest-N-per-group queries on every dispatch.

### Options considered

Option 1: Append-only `location(operator_id, time, coordinates)` log (or columns on `operators`)
* Pros: Append-only keeps full route history; inline columns avoid a join.
* Cons: Append-only grows by 100k to 240k+ rows per test and slows dispatch reads; inline columns contend for row locks with `duty_status` updates.

Option 2: 1:1 `operator_current_locations` table (upserted with explicit `updated_at`)
* Pros: Isolates frequent GPS writes from `operators` row locks, gives $O(1)$ current-position lookup per operator, and refreshes heartbeats for stationary operators by setting `updated_at = CURRENT_TIMESTAMP(3)` explicitly.
* Cons: Does not keep historical GPS trails (not required by the spec); adds one PK join during dispatch.

### Choice and reason
Chose Option 2. It removes lock contention and greatest-N-per-group overhead from the hottest write path.

### AI input
* Suggestion: Replace the append-only 1:N `location` weak entity with a 1:1 `operator_current_locations` table and update `updated_at` explicitly on every upsert.
* Team's response: Accepted
* Reason: Protects Phase 2 write throughput and keeps dispatch lookups $O(1)$ per operator.

### Owner
Eyad Amr

## D09

* Date: 5-12-2026
* Decision: Store coordinates as `POINT NOT NULL SRID 4326` with `SPATIAL INDEX` and use `ST_SRID(POINT(lng, lat), 4326)` with `ST_Distance_Sphere()` for meter-accurate distance ranking.

### Context
The system needs geographic distance calculations in Alexandria for nearest-operator dispatch and map rendering. MySQL 8.0 has an axis-order difference between `ST_SRID(POINT(x, y), 4326)` and WKT `ST_GeomFromText`.

### Options considered

Option 1: Separate `DOUBLE` / `DECIMAL(9,6)` `lat` and `lng` columns with manual Haversine SQL
* Pros: Simple JSON mapping and no SRID axis-order pitfalls.
* Cons: Verbose trigonometric expressions in SQL; cannot use native MySQL spatial functions or spatial indexes.

Option 2: Native `POINT NOT NULL SRID 4326` + `ST_Distance_Sphere()`
* Pros: Native meter-accurate spherical distance via `ST_Distance_Sphere()`, `SPATIAL INDEX` support, and `ST_Latitude()` / `ST_Longitude()` extraction.
* Cons: Requires consistent `(lng, lat)` order inside `ST_SRID(POINT(p_lng, p_lat), 4326)` to avoid swapping axes.

### Choice and reason
Chose Option 2. Native `SRID 4326` points give accurate meter calculations and spatial indexing once `(lng, lat)` constructor order is kept consistent.

### AI input
* Suggestion: Use `POINT NOT NULL SRID 4326` and `ST_Distance_Sphere()`; later corrected the `ST_SRID(POINT(...), 4326)` argument order from `(lat, lng)` to `(lng, lat)`.
* Team's response: Accepted (with axis-order fix verified)
* Reason: Prevents swapped coordinates while using MySQL 8.0 geospatial functions.

### Owner
Hany Ayman

## D10

* Date: 5-12-2026
* Decision: Defer `operator_duty_sessions` (time-weighted unit utilization) to Phase 2, keeping the 6-table schema with live snapshot utilization for Phase 1.

### Context
Phase 2's admin statistics panel requires unit utilization computed in SQL. Without shift start and end records, SQL can compute live snapshot utilization (`ON_MISSION / (AVAILABLE + ON_MISSION)`), not time-weighted utilization over a 7 to 8 minute load test.

### Options considered

Option 1: Add `operator_duty_sessions` in Phase 1
* Pros: Supports time-weighted utilization from the start.
* Cons: Expands Phase 1 DDL, seed data, and `sp_go_on_duty` / `sp_go_off_duty` complexity before Phase 2 analytics are built.

Option 2: Keep the 6-table schema in Phase 1; add `operator_duty_sessions` in Phase 2 if needed
* Pros: Keeps Phase 1 focused on dispatch correctness and concurrency proof, with an additive migration path in Phase 2 that leaves existing tables untouched.
* Cons: Time-weighted utilization queries wait until the Phase 2 migration.

### Choice and reason
Chose Option 2. Deferring shift-interval tracking keeps Phase 1 lean while leaving a clean additive migration path for Phase 2.

### AI input
* Suggestion: Add `operator_duty_sessions` early if time-weighted utilization is wanted now, or defer it to Phase 2.
* Team's response: Modified (deferred to Phase 2)
* Reason: Prioritizes Phase 1 dispatch delivery without adding tables before they are used.

### Owner
Abdelrahman Mohamed

## D11

* Date: 5-12-2026
* Decision: In `sp_dispatch_next`, use `SET TRANSACTION ISOLATION LEVEL READ COMMITTED` with a non-locking `LIMIT v_offset, 1` candidate `SELECT` followed by a single-row primary-key `FOR UPDATE SKIP LOCKED` loop (locking `incidents` then `operators`).

### Context
Under MySQL 8.0, running `ORDER BY <priority_expr> LIMIT 1 FOR UPDATE SKIP LOCKED` forces a filesort that locks every scanned `PENDING` row before sorting, causing concurrent dispatchers to skip all rows and exit empty. Conversely, plain `FOR UPDATE` on the top row makes all other workers block behind Worker 1.

### Options considered

Option 1: Single-query `ORDER BY ... LIMIT 1 FOR UPDATE SKIP LOCKED` under `REPEATABLE READ` (or blocking `FOR UPDATE`)
* Pros: Shorter SQL.
* Cons: Filesort `FOR UPDATE SKIP LOCKED` locks all candidate rows during the sort and starves concurrent workers; plain `FOR UPDATE` creates a blocking queue behind Worker 1.

Option 2: `READ COMMITTED` + non-locking `LIMIT v_offset, 1` `SELECT` + single-row PK `FOR UPDATE SKIP LOCKED` loop
* Pros: Each transaction locks only 1 incident row and 1 operator row; if another worker holds the candidate, `SKIP LOCKED` returns empty without blocking and `v_offset` advances immediately (wrapping to `0` if it overshoots, capped at 200 attempts); fixed lock order (`incidents` then `operators`) prevents deadlocks.
* Cons: More procedural code (`LOOP`, `v_offset`, `NOT FOUND` handler).

### Choice and reason
Chose Option 2. It avoids both filesort lock pileups and blocking queues, dispatching 60/60 concurrent calls cleanly in 305 ms with zero errors.

### AI input
* Suggestion: Split the non-locking `ORDER BY ... LIMIT v_offset, 1` sort from the single-row PK `FOR UPDATE SKIP LOCKED` lock under `READ COMMITTED`.
* Team's response: Accepted (verified at 60/60 concurrent dispatches)
* Reason: Eliminates both dispatcher starvation and lock-convoy blocking.

### Owner
Hany Ayman

## D12

* Date: 5-12-2026
* Decision: Add three in-memory `BEFORE UPDATE` guard triggers (`trg_incidents_status_guard`, `trg_operators_duty_guard`, `trg_assignments_immutable_guard`) and keep `FOR UPDATE` PK locking in `sp_mark_arrived` and `sp_mark_resolved`.

### Context
MySQL `CHECK` constraints can only inspect `NEW` row values, not `OLD` vs. `NEW` transitions. Mobile network retries or overlapping `arrive`/`resolve` calls can also race on the same assignment.

### Options considered

Option 1: Rely only on stored procedure `IF` checks without triggers or `FOR UPDATE` on `arrive`/`resolve`
* Pros: Less SQL to maintain.
* Cons: Direct SQL updates could skip states (`PENDING -> RESOLVED`) or reopen finished assignments (`resolved_at = NULL`); a retried `sp_mark_resolved` without `FOR UPDATE` could overwrite `ON_MISSION` back to `AVAILABLE` after the operator was already dispatched to a new incident.

Option 2: Three in-memory `BEFORE UPDATE` triggers + PK `FOR UPDATE` on `arrive`/`resolve`
* Pros: Triggers compare `OLD` vs. `NEW` in memory with no extra I/O or locks, blocking illegal status skips, `OFF_DUTY <-> ON_MISSION` jumps, and assignment tampering; PK `FOR UPDATE` on `assignments` serializes duplicate mobile retries.
* Cons: Adds three trigger definitions to `003_triggers.sql`.

### Choice and reason
Chose Option 2. It guards the state machine at the database layer with no Phase 2 I/O overhead and prevents stale-retry races on `arrive`/`resolve`.

### AI input
* Suggestion: Keep triggers in-memory (`OLD` vs. `NEW` only, no trigger on `operator_current_locations`) and keep `FOR UPDATE` on `sp_mark_arrived` / `sp_mark_resolved` to guard against duplicate client retries.
* Team's response: Accepted
* Reason: Fulfills the trigger requirement without hurting Phase 2 throughput.

### Owner
Abdelrahman Mohamed

## D13

* Date: 24-12-2026
* Decision: Use REST for all mutations and raw WebSockets for server push only, reconciled in pure TypeScript stores with ID-guarded assignment clearing, bounded resolved-ID replay guards, and monotonic citizen status merging (`PENDING < ASSIGNED < ARRIVED < RESOLVED`) with metadata preservation.

### Context
Backend `/ws` is strictly server-push. Asynchronous dispatch can deliver a chained `assignment_pushed` over WebSocket before `POST .../resolve` returns `200`, and slower REST snapshots can race with live `incident_updated` pushes.

### Options considered

Option 1: Send mutations over WebSockets or overwrite local state directly on every REST/WS message
* Pros: Fewer state-reconciliation rules.
* Cons: Backend `/ws` does not accept client mutations, and naive overwrites drop chained assignments or revert citizen statuses when a slower REST response arrives after a live push.

Option 2: REST writes + server-push WS reconciled through pure TypeScript stores with ID-guarded assignment clearing, bounded resolved-ID replay guards, and monotonic citizen status merging
* Pros: Prevents chained-dispatch clobbering and stale-snapshot regressions while keeping reconciliation logic pure and unit-testable in Node Jest.
* Cons: Adds explicit reducer guard logic.

### Choice and reason
Chose Option 2. Pure reducer guards stop REST/WS race conditions while keeping real-time state deterministic and directly unit-tested.

### AI input
* Suggestion: Corrected the initial assumption that mutations could run over WebSockets and exposed both the chained-dispatch and slow-snapshot race conditions.
* Team's response: Accepted
* Reason: Enforces exact REST/WS contract invariants and verifies the race guards with unit tests.

### Owner
Ali Amr

## D14

* Date: 24-12-2026
* Decision: Enforce a two-layer operator logout guard that blocks sign-out while `ON_MISSION` and calls `POST /api/operators/duty/off` before deleting the local JWT, aborting sign-out on HTTP `409`.

### Context
Deleting the local JWT on sign-out without transitioning the operator off duty leaves orphaned `AVAILABLE` or `ON_MISSION` operator rows in MySQL, which distorts unit utilization metrics and causes the dispatcher to assign incidents to an operator who is no longer signed in.

### Options considered

Option 1: Local-only JWT deletion on sign-out
* Pros: Minimal logout code and works without a network round-trip.
* Cons: Leaves the operator `AVAILABLE` or `ON_MISSION` on the server, skewing Admin unit utilization stats and allowing assignments to a signed-out device.

Option 2: Two-layer operator logout guard (`POST /api/operators/duty/off` before clearing local JWT, aborting on `409`)
* Pros: Blocks sign-out locally when `ON_MISSION`, transitions `AVAILABLE` operators cleanly to `OFF_DUTY` before wiping credentials, and catches last-millisecond assignments via HTTP `409` so active missions are never abandoned.
* Cons: Requires backend reachability for a clean operator sign-out.

### Choice and reason
Chose Option 2. It prevents abandoned active missions and keeps Admin unit utilization metrics accurate across operator sign-outs.

### AI input
* Suggestion: Proposed calling `POST /api/operators/duty/off` before clearing the local JWT and aborting logout on HTTP `409`.
* Team's response: Accepted
* Reason: Prevents orphaned on-duty operators and protects active missions from being dropped on sign-out.

### Owner
Ali Amr

## D15

* Date: 24-12-2026
* Decision: Order dispatch by a stored generated column `priority_key = created_at - INTERVAL severity MINUTE`, indexed with `idx_incidents_dispatch (status, priority_key, created_at)`.

### Context
`sp_dispatch_next` calculated `severity * 10 + minutes waiting * 10` for every `PENDING` incident and sorted them all to pick one. The expression depends on the current time, so it cannot be indexed, and the cost grows with the backlog. All incidents age at the same rate, so their relative order never changes: highest priority first is the same order as earliest `priority_key` first.

### Options considered

Option 1: Keep computing and sorting the priority on every dispatch
* Pros: No schema change; the formula is written directly in the query.
* Cons: Reads and sorts every `PENDING` row on each dispatch.

Option 2: Stored generated column + composite index
* Pros: Same priority order with no sort step; the database keeps the column up to date.
* Cons: Extra column and index to maintain on writes; the formula is now implicit, and changing the severity weight or aging rate requires changing the column.

### Choice and reason
Chose Option 2 (`007_dispatch_priority_index.sql`). In `EXPLAIN ANALYZE` on a temporary test table with 10,000 pending incidents, query time fell from 18.8 ms to 0.141 ms. Load tests (one run per tier, unseeded) showed no end-to-end improvement: create-incident p95 went from 260 to 286 ms (Baseline), 1440 to 2575 ms (Stress) and 468 to 444 ms (Spike), with zero double assignments before and after. The cause of the slower results has not been diagnosed.

### AI input
* Suggestion: Replace the computed `ORDER BY` with an indexed `priority_key` column that gives the same order.
* Team's response: Accepted
* Reason: Removes the sort from the dispatch query and lets it scale better with the backlog.

### Owner
Abdelrahman Mohamed

## D16

* Date: 19-12-2026
* Decision: Use raw WebSockets (`/ws`) with a versioned 4-field JSON envelope (`v`, `type`, `timestamp`, `data`) strictly for server push, keeping all state mutations on the existing REST API.

### Context
Phase 2 requires real-time delivery to three heterogeneous clients: a React Native mobile app, an Angular admin web map, and a Python `asyncio` load-test simulator scaling to 1,000 concurrent operators. The team needed a wire protocol and mutation boundary that would stay simple across all three stacks without weakening MySQL stored-procedure transactional guarantees.

### Options considered

Option 1: STOMP over SockJS with bidirectional WebSocket mutations
* Pros: Built-in Spring topic routing and pub/sub abstractions.
* Cons: Adds STOMP framing overhead and client-library friction in React Native and Python `asyncio` at 1,000 concurrent sockets; duplicating REST mutation handlers over WebSockets splits validation, HTTP status semantics, and transactional audit paths.

Option 2: Raw WebSockets (`/ws`) + versioned 4-field JSON envelope, push-only (all writes on REST)
* Pros: Native zero-dependency WebSocket support in browsers, React Native, and Python `websockets`; minimal per-frame overhead at 1,000 sockets; keeps every write on the proven Phase 1 REST + MySQL stored-procedure path; clean rollback via `WS_ENABLED=false`.
* Cons: Requires implementing role-based session routing, heartbeats, and reconnect hydration in the Spring server.

### Choice and reason
Chose Option 2. Raw server-push WebSockets minimize client complexity across all three stacks and keep REST + stored procedures as the single source of truth for all writes.

### AI input
* Suggestion: Compared raw WebSockets vs. STOMP/SockJS and push-only vs. bidirectional GPS writes, recommending raw WebSockets with REST-only mutations and a versioned 4-field envelope.
* Team's response: Accepted
* Reason: Eliminates STOMP library friction for M2/M3/M4 and avoids duplicating transactional write paths.

### Owner
Eyad Amr

## D17

* Date: 19-12-2026
* Decision: Authenticate WebSocket connections during the HTTP upgrade handshake via `Authorization: Bearer <jwt>` or `?token=<jwt>` (rejecting invalid clients with HTTP `401` before session allocation) and enforce "latest connection wins" (`WS 4001`) for Operators and Citizens while allowing multi-tab sessions for Admins.

### Context
Browser `WebSocket` APIs cannot attach custom `Authorization` headers, while Python and native clients prefer header-based JWTs. Additionally, mobile network switches can leave zombie sockets in memory for an operator who has already reconnected.

### Options considered

Option 1: Accept unauthenticated sockets first and require an in-band `{"type": "auth", "token": "..."}` message within a timeout; reject duplicate connections
* Pros: Keeps JWTs out of browser upgrade URLs.
* Cons: Adds an unauthenticated-socket state machine, per-socket auth timers, and an extra round-trip under a 1,000-operator Spike burst; rejecting new connections instead of closing stale zombie sockets would lock out reconnecting mobile operators.

Option 2: Handshake JWT validation (`Authorization` header or `?token=` query param, rejecting REST query tokens and omitting query strings from access logs) + "latest connection wins" (`WS 4001`) for Operators/Citizens and multi-tab support for Admins
* Pros: Rejects bad tokens with HTTP `401` before allocating WebSocket session state; one-line client setup for M2/M3/M4; cleanly evicts zombie sockets (`4001`, stop auto-reconnect) without blocking reconnecting devices; allows Admins to monitor from multiple tabs.
* Cons: Browser clients pass the JWT in the WebSocket URL, requiring strict log hygiene (no query-string logging) and `wss://` in production.

### Choice and reason
Chose Option 2. Handshake auth avoids unauthenticated-socket complexity under Spike bursts, and "latest connection wins" prevents zombie mobile sockets from stealing live assignments.

### AI input
* Suggestion: Outlined the trade-off between handshake `?token=` validation vs. an in-band auth state machine, and proposed `WS 4001` single-session replacement for Operators/Citizens alongside multi-tab Admin sessions.
* Team's response: Accepted
* Reason: Simpler handshake under 1,000-socket bursts and safer recovery when mobile clients reconnect.

### Owner
Eyad Amr

## D18

* Date: 20-12-2026
* Decision: Decouple dispatch into an asynchronous background drainer (`dispatchDrainExecutor`) returning `201 PENDING` immediately, coalesce Admin GPS updates in 500 ms batches with slow-consumer eviction (`WS 4002`), and support opt-in live Citizen WebSocket pushes by adding `i.citizen_id` to stored-procedure outputs (with Citizens hydrating via `GET /api/incidents/mine`).

### Context
Under Stress and Spike tiers (500–1,000 operators sending GPS every 2–3 s and 1,000-incident bursts), synchronous dispatch inside `POST /api/incidents` and unbatched per-ping Admin broadcasts would stall HTTP threads and overwhelm Admin browsers. Citizens using the mobile app also needed live incident status updates without forcing the M5 Citizen load-test script to open 100+ WebSockets.

### Options considered

Option 1: Keep synchronous dispatch inside HTTP handlers, push every GPS ping individually to Admins, and keep Citizens polling-only
* Pros: Fewer background executors and no change to stored-procedure result columns.
* Cons: Ties citizen report latency to dispatch lock contention; floods Admin browsers with up to 500 individual WS frames/sec; leaves mobile Citizens polling for status changes.

Option 2: Async `DispatchService` drainer + 500 ms `AdminLocationBatcher` with bounded per-session queues (`WS 4002`) + opt-in Citizen WS via `i.citizen_id` in procedure outputs and `GET /api/incidents/mine` hydration
* Pros: Keeps `POST /api/incidents` fast and non-blocking; caps Admin GPS traffic to 2 batched frames/sec; isolates slow browsers (`4002`) so dispatch and other clients are unaffected; gives mobile Citizens live `incident_updated` pushes while M5 load scripts stay WS-free and reconnects reuse `GET /api/incidents/mine` without extra DB queries on connect.
* Cons: Requires a `5 s` `@Scheduled` fallback sweep and re-applying `002_procedures.sql` to expose `i.citizen_id`.

### Choice and reason
Chose Option 2. In the 1,000-operator benchmark, REST `p95` rose by only 1.38% (`23.56 ms -> 23.89 ms`) with `0` HikariCP pending connections, clean slow-consumer eviction, and `0` SQL invariant violations.

### AI input
* Suggestion: Proposed the async drainer, 500 ms location batcher with `4002` slow-consumer eviction, and adding `i.citizen_id` to the three lifecycle stored procedures while making Citizen WebSockets opt-in with `GET /api/incidents/mine` hydration.
* Team's response: Accepted
* Reason: Protects REST latency under Spike bursts and delivers live Citizen updates without burdening load tests.

### Owner
Eyad Amr
