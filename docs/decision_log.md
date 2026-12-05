# Smart Emergency Dispatch Optimization System (Part A, Phase 1) Decision Log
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
* Decision: Order database scripts in `migrations/` as `001_initial_schema.sql`, `002_procedures.sql`, `003_triggers.sql`, `004_seed_data.sql`.

### Context
The team needed a convention separating SQL definitions from Spring Java code in `src/main/java` so seed data is validated by active procedures and triggers.

### Options considered

Option 1: Put all SQL in one file or run seed data before procedures and triggers
* Pros: Fewer files to execute.
* Cons: Harder to review in Git; running seed data before triggers and procedures skips state checks and duplicates `users` + subtype `INSERT` logic.

Option 2: Numbered scripts in `migrations/` (Schema -> Procedures -> Triggers -> Seed)
* Pros: Modular files, `004_seed_data.sql` loads after procedures and triggers are in place, triggers validate seed data on load, and the naming adapts directly to Flyway (`src/main/resources/db/migration/`) if needed later.
* Cons: Must be run in numeric order.

### Choice and reason
Chose Option 2. Numbered migration files keep database definitions modular, reviewable, and separate from Java source code.

### AI input
* Suggestion: Place procedures (`002`) and triggers (`003`) in `migrations/` between `001_initial_schema.sql` and `004_seed_data.sql`, keeping `src/main/java` for `JdbcTemplate` calls.
* Team's response: Accepted
* Reason: Keeps the repository layout organized and lets seed data run with constraints and triggers active.

### Owner
Ali Amr

## D12

* Date: 5-12-2026
* Decision: Use the linear aging formula $P_{\text{eff}} = (\text{severity} \times 10) + (\text{minutes\_waiting} \times 10)$ with deterministic tie-breakers (`created_at ASC, incident_id ASC` and `operator_id ASC`).

### Context
Incidents must be ordered by severity while aging over time so low-severity incidents do not starve during Phase 2's 5-minute backlog (draining over 7 to 8 minutes). Effective priority changes continuously and cannot be stored as a static column.

### Options considered

Option 1: Stored priority column updated by a cron job
* Pros: Can be indexed directly.
* Cons: Goes stale between runs and adds background write load on `incidents`.

Option 2: Derived linear formula ($W_s = 10$, $R_a = 10\text{ pts/min}$) computed at dispatch time
* Pros: Exact to microsecond precision (`TIMESTAMPDIFF(MICROSECOND, created_at, v_now) / 60000000.0`); a severity-1 incident gains one severity tier per minute and overtakes a new severity-5 incident after 4 minutes (observable within the 5-minute load window); deterministic tie-breakers handle equidistant Phase 2 video edge cases.
* Cons: Sorts active `PENDING` incidents at dispatch time.

### Choice and reason
Chose Option 2. Dynamic calculation avoids stale priorities and extra writes, and the 1-tier-per-minute aging rate fits the compressed Phase 2 simulation timeline.

### AI input
* Suggestion: Keep `eff_priority` derived, tune $W_s = 10$ and $R_a = 10\text{ pts/min}$ for the 5 to 8 minute simulation window, and add deterministic FIFO and `operator_id` tie-breakers.
* Team's response: Accepted
* Reason: Prevents starvation within the load-test window and makes equidistant edge cases deterministic.

### Owner
Eyad Amr

## D13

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

## D14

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
