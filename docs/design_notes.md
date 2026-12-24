# EDOS database design notes

## 1. Overview and design goals

EDOS connects three roles: Citizens (reporting emergencies), Operators (rapid-response units dispatched automatically), and Admins (monitoring live operations and statistics). The database schema is built for load tests simulating 500 to 1,000 operators sending GPS updates every 2 to 3 seconds alongside 1,000 to 5,000 incidents inside a $2\text{ km} \times 2\text{ km}$ area of Alexandria.

Four principles shaped this schema:

1. Core business rules, especially zero double assignment and role disjointness, are enforced by database constraints alongside application code.
2. Frequent GPS telemetry writes are separated from lower-frequency dispatch state transitions to avoid lock contention.
3. Entities are normalized to eliminate anomalies, while `incidents.status` and `operators.duty_status` stay on their respective tables and update inside stored procedures to keep dispatch queries fast.
4. Neither `incidents` nor `assignments` deletes completed records, preserving the timestamps needed for response-time analytics.

## 2. Conceptual EER model and relational mapping

The initial schema (`migrations/001_initial_schema.sql`) has six tables:

1. `users`: shared authentication and identity supertype (`CITIZEN`, `OPERATOR`, `ADMIN`).
2. `citizens`: disjoint, partial subtype of `users` for emergency reporters.
3. `operators`: disjoint, partial subtype of `users` holding dispatch availability state.
4. `operator_current_locations`: 1:1 dependent entity holding live GPS telemetry.
5. `incidents`: emergency reports submitted by citizens.
6. `assignments`: dispatch bindings and mission lifecycle timestamps.

### Key EER decisions

- Admin accounts are seeded, have no unique attributes, and only read live map and statistics views. Modeling `Admin` as a separate table with M:N links to `Incident` and `Operator` would leave empty junction tables. Instead, `users.role` (`ENUM('CITIZEN', 'OPERATOR', 'ADMIN')`) defines mutually exclusive roles, and `citizens` and `operators` form a disjoint, partial specialization of `users`.
- A single-column foreign key (`citizens.citizen_id -> users.user_id`) cannot stop an `ADMIN` or `OPERATOR` from being inserted into `citizens` or stop a user's role from changing later. To enforce disjointness in DDL, `users` exposes `UNIQUE KEY uq_users_id_role (user_id, role)`, and `citizens` and `operators` carry a `user_role` column locked by a `CHECK` constraint (`user_role = 'CITIZEN'` and `user_role = 'OPERATOR'`) referencing `(user_id, role)` with `ON UPDATE RESTRICT` and `ON DELETE RESTRICT`.
- Each citizen report maps to one `incident` row (`Citizen` partial `0:N`, `Incident` total `1:1`). Proximity-based M:N report merging was left out because GPS jitter prevents schema-level deduplication and merging would skew incident counts under dense load tests.
- The dispatch lifecycle is linear (`PENDING` to `ASSIGNED` to `ARRIVED` to `RESOLVED`) with no accept/reject or mid-mission reassignment step. Each incident has at most one assignment over its lifetime (`Incident` partial `0:1`, `Assignment` total `1:1`), while an operator takes many assignments over time (`Operator` partial `0:N`, `Assignment` total `1:1`).

## 3. Table-by-table rationale

| Table | Primary key | Columns and constraints | Why this table exists |
| :--- | :--- | :--- | :--- |
| `users` | `user_id` | `full_name`, `email` (`UNIQUE`), `password_hash`, `role` (`ENUM`), `created_at` | Centralizes authentication and role-based access control without unused demographic fields (`SSN`, `age`, `address`). |
| `citizens` | `citizen_id` | `user_role` (`CHECK = 'CITIZEN'`), composite FK to `users` | Enforces at the foreign-key level that only `CITIZEN` accounts can report incidents. |
| `operators` | `operator_id` | `user_role` (`CHECK = 'OPERATOR'`), `duty_status` (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`) | Isolates operational dispatch state. A 3-state enum allows direct indexed lookup of `AVAILABLE` units without anti-joining `assignments`. |
| `operator_current_locations` | `operator_id` | `coordinates` (`POINT SRID 4326`), `updated_at` (`DATETIME(3)`) | Isolates 170 to 500 GPS writes/sec from dispatch transactions updating `operators.duty_status`, avoiding row-lock contention and greatest-N-per-group queries. |
| `incidents` | `incident_id` | `citizen_id`, `location` (`POINT SRID 4326`), `severity` (`CHECK 1..5`), `description`, `status`, `created_at` | Stores active and historical emergency reports. Effective priority is omitted as a physical stored value because it changes with time. |
| `assignments` | `assignment_id` | `incident_id` (`UNIQUE`), `operator_id`, `assigned_at`, `arrived_at`, `resolved_at`, `active_operator_id` (`VIRTUAL UNIQUE`) | Separates dispatch execution from incident reporting, avoids sparse `NULL` columns on `PENDING` incidents, checks timeline order (`arrived_at >= assigned_at`, `resolved_at >= arrived_at`), and enforces single-active-operator uniqueness. |

### Intentional denormalization and synchronization

`incidents.status` and `operators.duty_status` can be derived from `assignments`, and storing them directly lets the dispatch engine filter pending incidents and available operators with compact B-Tree indexes. All lifecycle transitions (`sp_dispatch_next`, `sp_mark_arrived`, `sp_mark_resolved`, `sp_go_on_duty`, `sp_go_off_duty`) and role-safe account creation (`sp_register_user`) run atomically inside MySQL stored procedures (`migrations/002_procedures.sql`) so those columns stay in sync.

## 4. Indexing and spatial strategy

- `incidents (status, created_at)` isolates `PENDING` incidents for priority evaluation (later superseded for dispatch ordering by the virtual `priority_key` index in `migrations/007_dispatch_priority_index.sql`).
- `operators (duty_status)` filters `AVAILABLE` operators before distance calculation.
- `incidents (location)` and `operator_current_locations (coordinates)` store WGS-84 coordinates (`POINT NOT NULL SRID 4326`) for `ST_Distance_Sphere()`. MySQL 8.0 EPSG:4326 WKT uses `(latitude, longitude)` axis order in `ST_GeomFromText('POINT(lat lon)', 4326)`, while `ST_SRID(POINT(lng, lat), 4326)` produces the same internal `(X=lng, Y=lat)` geometry. The R-tree index on `operator_current_locations.coordinates` was later dropped in `migrations/008_location_update_perf.sql` because `sp_dispatch_next()` sorts by `ST_Distance_Sphere()` without using it.
- `assignments (operator_id, assigned_at)` and `incidents (citizen_id)` support operator mission history and citizen incident lookups.
- `operator_current_locations.updated_at` uses millisecond precision (`DATETIME(3)`) and is set explicitly on every upsert so stationary operators still refresh their heartbeat timestamp (which `ON UPDATE CURRENT_TIMESTAMP` would skip when `coordinates` are unchanged).

## 5. Preventing double assignment under high concurrency

The system enforces two invariants even when 50 or more dispatch requests arrive at once:

1. One incident can never be assigned to two operators.
2. One operator can never hold two active incidents at the same time.

Both are enforced with storage-engine constraints backed by single-row locking.

### Layer 1: database constraints and lifecycle triggers

- `UNIQUE KEY uq_assignments_incident (incident_id)` guarantees in the B-Tree index that an `incident_id` appears in `assignments` at most once. Any concurrent second insert fails with MySQL error `1062` (Duplicate entry).
- Because MySQL lacks partial unique indexes (`WHERE resolved_at IS NULL`), `assignments` defines a virtual generated column with a `UNIQUE` index:
  ```sql
  active_operator_id BIGINT UNSIGNED GENERATED ALWAYS AS (
      CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END
  ) VIRTUAL,
  UNIQUE KEY uq_active_operator (active_operator_id)
  ```
  While a mission is active (`resolved_at IS NULL`), `active_operator_id` equals `operator_id`, so a second active insert for that operator violates `uq_active_operator`. Once resolved (`resolved_at IS NOT NULL`), `active_operator_id` becomes `NULL`. Because MySQL `UNIQUE` indexes allow unlimited `NULL` values, the operator can take new assignments while keeping historical rows intact.
- Three triggers (`migrations/003_triggers.sql`) guard transitions: `trg_incidents_status_guard` enforces forward transitions (`PENDING -> ASSIGNED -> ARRIVED -> RESOLVED`), `trg_operators_duty_guard` blocks direct `OFF_DUTY <-> ON_MISSION` jumps, and `trg_assignments_immutable_guard` prevents modifying `incident_id`, `operator_id`, or `assigned_at`, or clearing or modifying `arrived_at`/`resolved_at` once set.

### Layer 2: transaction locking (`READ COMMITTED` and `FOR UPDATE SKIP LOCKED`)

Without locking, 50 concurrent dispatch transactions would all select the same top-priority incident and nearest operator, causing 49 rollbacks. Because MySQL locks every scanned row before filesorting an `ORDER BY <expression> LIMIT 1 FOR UPDATE SKIP LOCKED` query (locking the entire `PENDING` queue), `sp_dispatch_next()` in `migrations/002_procedures.sql` splits the read from the lock under `READ COMMITTED`:

1. Exit early (returning an empty result set) if no `PENDING` incident or located `AVAILABLE` operator exists.
2. Start a `READ COMMITTED` transaction (`SET TRANSACTION ISOLATION LEVEL READ COMMITTED; START TRANSACTION;`).
3. Claim an incident: rank `PENDING` incidents with a non-locking `SELECT ... LIMIT v_offset, 1`, then lock that single PK row with `WHERE incident_id = ? AND status = 'PENDING' FOR UPDATE SKIP LOCKED`. If another worker holds that row, `v_offset` advances immediately without blocking (wrapping back to `0` if it overshoots, and rolling back after 200 attempts).
4. Claim an operator: rank located `AVAILABLE` operators (`INNER JOIN operator_current_locations`) with a non-locking `ORDER BY ST_Distance_Sphere(...) ASC, operator_id ASC LIMIT v_offset, 1`, then lock that single PK row with `WHERE operator_id = ? AND duty_status = 'AVAILABLE' FOR UPDATE SKIP LOCKED`, advancing `v_offset` on skip (up to 200 attempts).
5. `INSERT` into `assignments`, update `incidents.status = 'ASSIGNED'`, update `operators.duty_status = 'ON_MISSION'`, and `COMMIT`.

Always locking `incidents` before `operators` keeps a fixed lock order with single-row lock scope and avoids deadlocks. In the Spring Boot server (`DispatchService`), `sp_dispatch_next()` runs asynchronously after incident creation, `goOnDuty`, and `markResolved` with one retry on `TransientDataAccessException`, backed by a scheduled fallback sweep. Seed data (`migrations/004_seed_data.sql`) and concurrency scripts (`scripts/concurrency_proof.py`, `scripts/concurrency_proof_api.py`, `scripts/verify_no_double_assignments.sql`) verify these invariants.

## 6. Effective priority aging formula

To dispatch urgent emergencies first while preventing low-severity incidents from starving under backlog, every `PENDING` incident is ranked in `sp_dispatch_next()` by an effective priority score:

```math
P_{\text{eff}} = (W_s \times \text{severity}) + \left(R_a \times \frac{\text{waiting\_seconds}}{60}\right)
```

In `migrations/002_procedures.sql`, the severity weight $W_s$ is $10$ (base scores from $10$ for severity 1 to $50$ for severity 5) and the aging rate $R_a$ is $10\text{ points per minute}$ (one severity tier gained per minute of waiting).

### Behavior under load

- A new severity 5 incident ($P_{\text{eff}} = 50$) outranks a new severity 1 incident ($P_{\text{eff}} = 10$) by 40 points.
- Each simulated operator resolves an incident in about 40 seconds, and the load-test window runs for 5 minutes (with backlog draining over 7 to 8 minutes). At $W_s = 10$ and $R_a = 10\text{ pts/min}$, a severity 1 incident overtakes a new severity 2 incident after $1.0\text{ minute}$ and overtakes a new severity 5 incident after $4.0\text{ minutes}$.
- Once an operator is assigned, the mission runs to completion without preemption, preserving the single-active-mission invariant.
- Ties in $P_{\text{eff}}$ break by oldest `created_at` (FIFO), then lowest `incident_id`.

## 7. Analytics readiness and deferred tables

- With the 6-table schema, SQL views (`migrations/005_admin_stats_views.sql`) compute average, min, and max response times (dispatch latency, travel time, and total citizen wait), incidents per hour, and live snapshot utilization (`ON_MISSION / (AVAILABLE + ON_MISSION)`).
- Computing time-weighted utilization across a full test run would require shift intervals (`started_at`, `ended_at`) in an `operator_duty_sessions` table, which is deferred to keep the schema focused on core dispatch and concurrency.
