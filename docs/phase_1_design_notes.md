# Smart Emergency Dispatch Optimization System — Part A, Phase 1 Design Notes

**Course:** Database Systems — Faculty of Engineering, Alexandria University  
**Scope:** Phase 1 Database Architecture, Schema Design, Concurrency Control, and Priority Aging  
**Target DBMS:** MySQL 8.0 (InnoDB Storage Engine)

---

## 1. Architectural Overview & Design Goals

The Rapid Response Dispatch System connects three user roles—**Citizens** (reporting emergencies), **Operators** (rapid response units dispatched automatically), and **Admins** (monitoring live operations and statistics). Although Phase 1 is validated via REST API endpoints and concurrency scripts, the database schema is designed from day one to withstand Phase 2's high-concurrency load tests (500–1,000 simulated operators sending GPS updates every 2–3 seconds alongside 1,000–5,000 incidents inside a $2\text{ km} \times 2\text{ km}$ area of Alexandria).

Four core database engineering principles guided this design:
1. **Database-Enforced Invariants:** Critical business rules—especially zero double assignment and role disjointness—are enforced by InnoDB constraints, not solely by application code.
2. **Lock Contention Isolation:** High-frequency GPS telemetry writes are separated from lower-frequency dispatch state transitions.
3. **Strict Normalization with Targeted Denormalization:** Entities are normalized to eliminate anomalies, with minimal, procedure-guarded state columns (`incidents.status`, `operators.duty_status`) to keep hot dispatch queries fast.
4. **Full Historical Retention:** Neither `incidents` nor `assignments` deletes completed records, preserving all timestamps needed for Phase 2 response-time analytics.

---

## 2. Conceptual EER Model & Relational Mapping

The finalized Phase 1 schema consists of **six InnoDB tables**:

1. `users` — Shared authentication and identity supertype (`CITIZEN`, `OPERATOR`, `ADMIN`).
2. `citizens` — Disjoint, partial subtype of `users` for emergency reporters.
3. `operators` — Disjoint, partial subtype of `users` holding dispatch availability state.
4. `operator_current_locations` — 1:1 weak/dependent entity holding live GPS telemetry.
5. `incidents` — Emergency reports submitted by citizens.
6. `assignments` — Dispatch bindings and mission lifecycle timestamps.

### Key EER Decisions

* **Disjoint, Partial Specialization for Users:**  
  `Admin` accounts are seeded, have no unique attributes, and only read live map and statistics views. Modeling `Admin` as a separate table with M:N relationships to `Incident` and `Operator` would create empty or meaningless junction tables. Instead, `users.role` (`ENUM('CITIZEN', 'OPERATOR', 'ADMIN')`) defines mutually exclusive roles, while `citizens` and `operators` form a **disjoint, partial** specialization of `users`.
* **Declarative Role Disjointness (Composite Foreign Keys):**  
  A standard single-column foreign key (`citizens.citizen_id -> users.user_id`) cannot prevent an `ADMIN` or `OPERATOR` from being inserted into `citizens`, nor can it prevent a user's role from being altered later. To enforce disjointness strictly in DDL:
  * `users` exposes `UNIQUE KEY uq_users_id_role (user_id, role)`.
  * `citizens` and `operators` include a `user_role` column locked by a `CHECK` constraint (`user_role = 'CITIZEN'` and `user_role = 'OPERATOR'`, respectively) and reference `(user_id, role)` with `ON UPDATE RESTRICT` and `ON DELETE RESTRICT`.
* **1:N Citizen-to-Incident Relationship:**  
  Each citizen report maps cleanly to one `incident` row (`Citizen` partial `0:N`, `Incident` total `1:1`). Proximity-based M:N report merging was intentionally excluded because GPS jitter prevents schema-level deduplication and aggressive merging would distort incident counts during dense Phase 2 load tests.
* **1:1 Incident-to-Assignment Relationship:**  
  Because the dispatch lifecycle is strictly linear (`PENDING` $\rightarrow$ `ASSIGNED` $\rightarrow$ `ARRIVED` $\rightarrow$ `RESOLVED`) with no accept/reject or mid-mission reassignment step, each incident has at most one assignment over its lifetime (`Incident` partial `0:1`, `Assignment` total `1:1`), while an operator executes many assignments over time (`Operator` partial `0:N`, `Assignment` total `1:1`).

---

## 3. Table-by-Table Rationale

| Table | Primary Key | Key Columns & Constraints | Why This Table Exists |
| :--- | :--- | :--- | :--- |
| `users` | `user_id` | `full_name`, `email` (`UNIQUE`), `password_hash`, `role` (`ENUM`), `created_at` | Centralizes authentication and role-based access control without storing unused demographic fields (`SSN`, `age`, `address`). |
| `citizens` | `citizen_id` | `user_role` (`CHECK = 'CITIZEN'`), composite FK to `users` | Enforces at the foreign-key level that only `CITIZEN` accounts can report incidents. |
| `operators` | `operator_id` | `user_role` (`CHECK = 'OPERATOR'`), `duty_status` (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`) | Isolates operational dispatch state. Using a 3-state `ENUM` instead of a boolean `is_on_duty` allows direct indexed lookup of `AVAILABLE` units without anti-joining `assignments`. |
| `operator_current_locations` | `operator_id` | `coordinates` (`POINT SRID 4326`), `updated_at` (`DATETIME(3)`) | **Vertical partitioning for concurrency.** Under the Stress/Spike tiers (170–500 GPS writes/sec), isolating location heartbeats prevents InnoDB row-lock contention with dispatch transactions updating `operators.duty_status`. Replaces an append-only location log, eliminating expensive greatest-N-per-group queries on the dispatch hot path. |
| `incidents` | `incident_id` | `citizen_id`, `location` (`POINT SRID 4326`), `severity` (`CHECK 1..5`), `description`, `status`, `created_at` | Stores every emergency report (active and historical). Effective priority is intentionally omitted as a stored column because it changes continuously with time and is derived dynamically in queries. |
| `assignments` | `assignment_id` | `incident_id` (`UNIQUE`), `operator_id`, `assigned_at`, `arrived_at`, `resolved_at`, `active_operator_id` (`VIRTUAL UNIQUE`) | Separates dispatch execution from incident reporting. Avoids sparse `NULL` columns on `PENDING` incidents, centralizes timeline validation (`arrived_at >= assigned_at` and `resolved_at >= arrived_at`), and houses the active-operator uniqueness invariant. |

### Intentional Denormalization & Synchronization
`incidents.status` and `operators.duty_status` can technically be derived from `assignments`. Storing them directly is an intentional optimization so the dispatch engine can filter pending incidents and available operators via compact B-Tree indexes. To prevent update anomalies, all lifecycle transitions (`assign`, `arrive`, `resolve`, `go_on_duty`, `go_off_duty`) are executed atomically inside MySQL stored procedures within a single transaction.

---

## 4. Indexing & Spatial Strategy

* **Dispatch Queue Index:** `incidents (status, created_at)` — Rapidly isolates `PENDING` incidents for priority evaluation.
* **Available Fleet Index:** `operators (duty_status)` — Filters `AVAILABLE` operators before distance calculation.
* **Spatial Indexes (`SRID 4326`):** `operator_current_locations (coordinates)` and `incidents (location)` store WGS-84 geographic coordinates (`POINT NOT NULL SRID 4326`) for native `ST_Distance_Sphere()` calculations. *(Implementation note: MySQL 8.0 EPSG:4326 WKT uses `(latitude, longitude)` axis order in `ST_GeomFromText('POINT(lat lon)', 4326)`, while `ST_SRID(POINT(lng, lat), 4326)` produces the identical internal `(X=lng, Y=lat)` geometry.)*
* **History & Reporting Indexes:** `assignments (operator_id, assigned_at)` and `incidents (citizen_id)` support operator mission history and citizen incident status lookups.
* **Explicit Timestamp Updates:** `operator_current_locations.updated_at` uses millisecond precision (`DATETIME(3)`) and is updated explicitly on every upsert rather than via `ON UPDATE CURRENT_TIMESTAMP`, ensuring stationary operators still refresh their heartbeat timestamp.

---

## 5. Preventing Double Assignment Under High Concurrency

The system must guarantee two strict invariants even when 50+ dispatch requests arrive simultaneously:
1. **One incident can never be assigned to two operators.**
2. **One operator can never hold two active incidents at the same time.**

We enforce this using a **two-layer defense**: hard storage-engine constraints as an unbreakable safety net, paired with pessimistic row-level locking for clean concurrency throughput.

### Layer 1: Hard Database Constraints & Lifecycle Triggers (The Safety Net)
* **Incident Uniqueness:** `UNIQUE KEY uq_assignments_incident (incident_id)` guarantees at the B-Tree index level that an `incident_id` can appear in `assignments` at most once. Any concurrent second insert fails with MySQL error `1062` (Duplicate entry).
* **Active Operator Uniqueness:** Because MySQL does not support partial unique indexes (`WHERE resolved_at IS NULL`), `assignments` defines a virtual generated column with a `UNIQUE` index:
  ```sql
  active_operator_id BIGINT UNSIGNED GENERATED ALWAYS AS (
      CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END
  ) VIRTUAL,
  UNIQUE KEY uq_active_operator (active_operator_id)
  ```
  * While a mission is active (`resolved_at IS NULL`), `active_operator_id` equals `operator_id`. Any concurrent attempt to assign a second active incident to that operator violates `uq_active_operator` and is rejected by InnoDB.
  * Once resolved (`resolved_at IS NOT NULL`), `active_operator_id` becomes `NULL`. Because InnoDB `UNIQUE` indexes permit unlimited `NULL` values, the operator can immediately take new assignments while retaining full historical records.
* **Lifecycle & Immutability Triggers (`migrations/003_triggers.sql`):**
  * `trg_incidents_status_guard` enforces strictly forward transitions (`PENDING -> ASSIGNED -> ARRIVED -> RESOLVED`).
  * `trg_operators_duty_guard` blocks direct `OFF_DUTY <-> ON_MISSION` jumps.
  * `trg_assignments_immutable_guard` prevents modifying `incident_id`, `operator_id`, or `assigned_at`, and prevents clearing or overwriting `arrived_at`/`resolved_at` once set.

### Layer 2: Transaction Locking (`READ COMMITTED` + Single-Row PK `FOR UPDATE`)
Constraints alone prevent corruption, but without locking, 50 concurrent dispatch transactions would all select the same top-priority incident and nearest operator, causing 49 unnecessary rollbacks. Because InnoDB locks every scanned row before filesorting an `ORDER BY <expression> LIMIT 1 FOR UPDATE SKIP LOCKED` query (which would lock the entire `PENDING` queue), `sp_dispatch_next()` in `migrations/002_procedures.sql` uses a two-step single-row PK claim loop under `READ COMMITTED`:
1. Fast-exit cleanly (returning an empty result set) if no `PENDING` incident or located `AVAILABLE` operator exists.
2. Start a `READ COMMITTED` transaction (`SET TRANSACTION ISOLATION LEVEL READ COMMITTED; START TRANSACTION;`).
3. **Claim Incident:** Rank `PENDING` incidents via a non-locking `SELECT ... ORDER BY eff_priority DESC, created_at ASC, incident_id ASC LIMIT 1`, then lock only that single PK row with `WHERE incident_id = ? AND status = 'PENDING' FOR UPDATE`. If another worker claimed it first, retry cleanly under `READ COMMITTED`.
4. **Claim Operator:** Rank located `AVAILABLE` operators (`INNER JOIN operator_current_locations`) via a non-locking `ORDER BY ST_Distance_Sphere(...) ASC, operator_id ASC LIMIT 1`, then lock only that single PK row with `WHERE operator_id = ? AND duty_status = 'AVAILABLE' FOR UPDATE`, retrying if claimed concurrently.
5. Atomically `INSERT` into `assignments`, update `incidents.status = 'ASSIGNED'`, and update `operators.duty_status = 'ON_MISSION'`, then `COMMIT`.

Always acquiring `incidents` before `operators` guarantees a strict lock order with zero deadlocks and single-row lock scope.

---

## 6. Effective Priority Aging Formula

To ensure urgent emergencies are dispatched first while preventing low-severity incidents from starving under backlog, every `PENDING` incident is ranked in `sp_dispatch_next()` by a derived **effective priority** score:

$$P_{\text{eff}} = (W_s \times \text{severity}) + \left(R_a \times \frac{\text{waiting\_seconds}}{60}\right)$$

**Implemented Parameters (`migrations/002_procedures.sql`, Tunable):**
* **Severity Weight ($W_s$):** $10$ (base scores range from $10$ for severity 1 to $50$ for severity 5).
* **Aging Rate ($R_a$):** $10\text{ points per minute}$ (one severity tier gained per minute of waiting).

### Justification Under Simulation Dynamics
* **Immediate Urgency:** A newly reported severity 5 incident ($P_{\text{eff}} = 50$) always outranks a newly reported severity 1 incident ($P_{\text{eff}} = 10$) by a 40-point margin.
* **Bounded Starvation Under Load:** Each simulated operator resolves an incident in roughly 40 seconds, and the load-test window spans 5 minutes (with backlog draining over ~7–8 minutes). At $W_s = 10$ and $R_a = 10\text{ pts/min}$:
  * A severity 1 incident overtakes a brand-new severity 2 incident after $1.0\text{ minute}$.
  * A severity 1 incident overtakes a brand-new severity 5 incident after $4.0\text{ minutes}$.
* **Non-Preemptive Dispatch:** Once an operator is assigned, the mission runs to completion without preemption, preserving the single-active-mission invariant.
* **Deterministic Tie-Breaking:** Ties in $P_{\text{eff}}$ break by oldest `created_at` (FIFO), then lowest `incident_id`.

---

## 7. Phase 2 Readiness & Deferred Decisions

* **Unit Utilization Metric:** With the current 6-table Phase 1 schema, Phase 2 SQL views can compute average/min/max response times (dispatch latency, travel time, and total citizen wait), incidents per hour, and **live snapshot utilization** (`ON_MISSION / (AVAILABLE + ON_MISSION)`).
* **Deferred to Phase 2 (`operator_duty_sessions`):** Computing **time-weighted utilization** across an entire 7–8 minute test run requires recording shift intervals (`started_at`, `ended_at`). Adding `operator_duty_sessions` has been intentionally deferred to Phase 2 so Phase 1 stays focused on the core dispatch schema and concurrency proof, with a clean additive migration path when building the admin statistics panel.