# EDOS — Smart Emergency Dispatch Optimization System

> **Alexandria University · Faculty of Engineering · Database Systems Course Project (Part A — Phases 1 & 2)**  
> **Team:** Yousef Walid · Ali Amr · Eyad Amr · Hany Ayman · Abdelrahman Mohamed

A real-time, database-first emergency dispatch platform connecting **Citizens** (reporting emergencies with GPS coordinates, severity `1–5`, and description), **Operators** (rapid-response units automatically dispatched over WebSockets with zero accept step), and **Admins** (monitoring all units and incidents on a live map alongside SQL-computed statistics).

Every table, constraint, trigger, stored procedure, transaction, and analytics view is hand-authored in **raw MySQL 8.0 SQL** using **Spring JDBC**—zero ORM-generated schema.

---

## Table of Contents

1. [System Architecture](#system-architecture)
2. [Repository Structure](#repository-structure)
3. [Phase 1 — Database Core, Concurrency Control & REST API](#phase-1--database-core-concurrency-control--rest-api)
4. [Phase 2 — Real-Time WebSockets, Clients & Load Testing](#phase-2--real-time-websockets-clients--load-testing)
5. [Quick Start & Running Each Component](#quick-start--running-each-component)
6. [REST API & WebSocket Reference](#rest-api--websocket-reference)
7. [Load-Test Results & Indexing Analysis](#load-test-results--indexing-analysis)
8. [Testing & Verification](#testing--verification)
9. [Documentation & Deliverables](#documentation--deliverables)

---

## System Architecture

```text
┌─────────────────────────┐   REST (JWT) / Raw WS (?token= or Bearer)   ┌──────────────────────────────────────────┐
│ Mobile App (Expo / RN)  │◄───────────────────────────────────────────►│  Spring Boot 3.4 / Java 21 Server        │
│ • Citizen: report/track │                                             │  • REST API (Auth, Incidents, Operators, │
│ • Operator: 2.5s GPS,   │   REST + Raw WS (/ws)                       │    Admin Snapshots & SQL Stats)          │
│   OSM+OSRM route,       │◄───────────────────────────────────────────►│  • Async DispatchService Drainer         │
│   arrived → resolved    │                                             │  • Raw WS Hub + 500ms LocationBatcher    │
└─────────────────────────┘                                             └────────────────────┬─────────────────────┘
┌─────────────────────────┐                                                                  │ Spring JDBC (HikariCP)
│ Admin Web Map (Angular) │   REST (/api/admin/*) + Raw WS (/ws)                             ▼
│ • Leaflet / OSM live map│◄───────────────────────────────────────────►┌──────────────────────────────────────────┐
│ • SQL Statistics Panel  │                                             │  MySQL 8.0 Database (100% Raw SQL)       │
└─────────────────────────┘                                             │  • 6 Normalized Tables (SRID 4326 POINT) │
┌─────────────────────────┐                                             │  • Composite FK Disjointness & Triggers  │
│ Load Simulators (Python)│   100–1,000 Async Ops + 1k–5k Incidents     │  • uq_assignments_incident + Virtual     │
│ • Citizen & Operator    │────────────────────────────────────────────►│    uq_active_operator (0 double-assign)  │
│ • 4,511-node OSM A* map │                                             │  • Stored Procedures (SKIP LOCKED)       │
└─────────────────────────┘                                             │  • SQL Analytics Views + priority_key    │
                                                                        └──────────────────────────────────────────┘
```

### Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Database** | MySQL 8.0 (InnoDB, native `POINT SRID 4326`, virtual/stored generated columns, triggers, stored procedures, SQL views) |
| **Backend Server** | Java 21, Spring Boot 3.4, Spring JDBC (`HikariCP`), Spring Security (JWT), Raw Spring WebSockets (`/ws`), Swagger / OpenAPI |
| **Mobile App** | React Native + Expo (`mobile/`), Leaflet 1.9.4 + OpenStreetMap (`react-native-webview`), OSRM street routing, `expo-secure-store`, `expo-location` |
| **Admin Web Map** | Angular 21 (`frontend/`), Leaflet 1.9.4 + OpenStreetMap, raw WebSocket client, Vercel deployment config |
| **Load Testing** | Python 3 `asyncio` + `aiohttp` + `websockets` (`loadtest/`), local 4,511-node Alexandria OSM A* street router, Docker Compose |

---

## Repository Structure

```text
EDOS/
├── backend/                     # Spring Boot 3.4 / Java 21 REST & raw WebSocket server
│   ├── src/main/java/com/edos/  # auth, citizen, operator, dispatch, admin, realtime, security
│   ├── src/test/java/com/edos/  # 69 automated unit, WebMvc, WebSocket & MySQL integration tests
│   ├── .env.example             # Environment variable template
│   ├── Dockerfile               # Multi-stage Java 21 container build (Railway-ready)
│   └── pom.xml
├── migrations/                  # Raw MySQL 8.0 DDL, procedures, triggers, seeds, views & tuning
│   ├── 001_initial_schema.sql   # 6 core tables, composite FKs, spatial & virtual unique indexes
│   ├── 002_procedures.sql       # 6 transactional stored procedures (with Phase 2 citizen_id)
│   ├── 003_triggers.sql         # 3 in-memory BEFORE UPDATE lifecycle & immutability triggers
│   ├── 004_seed_data.sql        # Seeded admins, citizens, operators & sample incidents
│   ├── 005_admin_stats_views.sql# SQL views for response times & live unit utilization
│   ├── 006_demo_cleanup.sql     # Optional dev/demo reset (preserves ADMINs; 10 ops + 10 citizens)
│   └── 007_dispatch_priority_index.sql # Generated priority_key + covering dispatch index
├── mobile/                      # Unified React Native / Expo app (Citizen & Operator roles)
│   ├── src/core/                # apiClient, AuthContext, wsClient, stores, TelemetryContext, OSRM
│   ├── src/features/            # auth, citizen (report & live track), operator (mission map & demo GPS)
│   ├── app.json & eas.json      # Expo & Android APK build configuration
├── frontend/                    # Angular 21 Admin Live Map + SQL Statistics Panel
│   ├── src/app/core/            # AuthService, AdminApiService, AdminWsService, environments
│   ├── src/app/features/        # login, dashboard (LiveMapComponent + StatsPanelComponent)
│   └── vercel.json              # SPA routing config for Vercel
├── loadtest/                    # Python asyncio load-test suite & benchmark results
│   ├── config/                  # Single shared simulation_config.json + alexandria_streets.json
│   ├── src/                     # citizen_simulator.py, operator_simulator.py, benchmark.py, street_router.py
│   ├── results/                 # Saved JSON reports: baseline.json, stress.json, spike.json
│   ├── explain_before_after.sql # 10,000-row EXPLAIN ANALYZE before/after benchmark
│   ├── tests/                   # Load-test unit tests
│   └── Dockerfile & docker-compose.yml
├── scripts/                     # Concurrency proofs, SQL invariant verifier & visual live demo
│   ├── concurrency_proof.py     # 60 simultaneous MySQL connections firing sp_dispatch_next()
│   ├── concurrency_proof_api.py # 60 simultaneous POST /api/incidents requests
│   ├── verify_no_double_assignments.sql # 5 SQL invariant checks (must all return 0)
│   └── demo_live_sim.py         # Visual 10-operator Alexandria street demo driver
└── docs/                        # Design notes, final report (PDF/TeX/MD), contract & decision log
    ├── EDOS_Phase_2_Final_Report.pdf  # Final 6-page technical report (compiled from .tex)
    ├── EDOS_Phase_2_Final_Report.tex  # Overleaf-ready LaTeX source
    ├── phase_2_final_report.md        # Markdown version of the Phase 2 final report
    ├── phase_1_design_notes.md        # Phase 1 schema, concurrency & priority design notes
    ├── decision_log.md                # 18 engineering decisions (D01–D18) across all 5 members
    ├── websocket-contract.md          # Phase 2 WebSocket wire protocol & client recovery guide
    ├── designs/                       # Detailed Phase 2 real-time layer design spec
    └── Images/                        # ERD, live Admin map screenshot & benchmark charts
```

---

## Phase 1 — Database Core, Concurrency Control & REST API

### Relational Schema & EER Design

![EDOS Physical Relational Schema](docs/Images/schema_alternative_look.png)

Six normalized InnoDB tables (`migrations/001_initial_schema.sql`) enforce all business invariants inside MySQL:

| Table | Key Columns & Constraints | Purpose |
| :--- | :--- | :--- |
| `users` | `user_id` (PK), `email` (`UNIQUE`), `role` (`CITIZEN\|OPERATOR\|ADMIN`), `UNIQUE (user_id, role)` | Shared identity & RBAC without unused demographic fields or empty admin junction tables (`D01`, `D03`). |
| `citizens` | `citizen_id` (PK), `user_role` (`CHECK = 'CITIZEN'`), composite FK to `users(user_id, role)` | Declarative DDL role disjointness (`ON UPDATE/DELETE RESTRICT`); only citizens can report incidents (`D02`). |
| `operators` | `operator_id` (PK), `user_role` (`CHECK = 'OPERATOR'`), `duty_status` (`OFF_DUTY\|AVAILABLE\|ON_MISSION`) | Indexed 3-state `ENUM` avoids anti-joining `assignments` on dispatch and prevents contradictory duty states (`D07`). |
| `operator_current_locations` | `operator_id` (PK), `coordinates` (`POINT SRID 4326`, `SPATIAL INDEX`), `updated_at` (`DATETIME(3)`) | Isolates `170–500` GPS writes/sec from dispatch row locks; explicit `updated_at` refreshes stationary heartbeats (`D08`, `D09`). |
| `incidents` | `incident_id` (PK), `citizen_id` (`1:N`), `location` (`SRID 4326`), `severity` (`1–5`), `status`, `created_at`, `priority_key` | Retains full incident history for analytics (`D04`); Phase 2 adds `priority_key` for indexed dispatch ordering (`D15`). |
| `assignments` | `assignment_id` (PK), `incident_id` (`UNIQUE`), `operator_id`, timestamps, `active_operator_id` (`VIRTUAL UNIQUE`) | Linear `1:1` mission binding with timeline `CHECK`s and storage-level single-active-operator enforcement (`D05`, `D06`). |

### Zero Double Assignment (Two-Layer Database Guarantee)

1. **Storage Constraints & In-Memory Triggers:**
   - `UNIQUE KEY uq_assignments_incident (incident_id)` blocks assigning two operators to the same incident (MySQL Error `1062`).
   - Virtual generated column `active_operator_id = CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END` with `UNIQUE KEY uq_active_operator (active_operator_id)` exploits MySQL's multiple-`NULL` rule so one operator can hold at most one active mission while preserving unlimited resolved history.
   - Three zero-I/O `BEFORE UPDATE` triggers (`migrations/003_triggers.sql`) guard forward-only status transitions (`PENDING → ASSIGNED → ARRIVED → RESOLVED`), forbid `OFF_DUTY ↔ ON_MISSION` jumps, and prevent tampering with assignment bindings/timestamps (`D12`).
2. **`READ COMMITTED` + Single-Row PK `FOR UPDATE SKIP LOCKED`:**
   - `sp_dispatch_next()` splits candidate selection (`LIMIT v_offset, 1` non-locking `SELECT`) from single-row PK locking (`FOR UPDATE SKIP LOCKED`, advancing `v_offset` on contention up to 200 attempts), always locking `incidents` before `operators` for deadlock freedom (`D11`).
   - Verified with **60/60** simultaneous SQL calls (`305 ms`) and **60/60** simultaneous `POST /api/incidents` bursts with **0 violations**.

### Effective Priority Aging Formula

$$P_{\text{eff}} = (10 \times \text{severity}) + \left(10 \times \frac{\text{waiting\_seconds}}{60}\right)$$

Severity 1–5 starts at `10–50` points and ages at `+10 points/minute` (one severity tier per minute). A severity-1 incident overtakes a newly reported severity-5 incident after **4.0 minutes**, guaranteeing zero starvation under sustained backlog. Ties break deterministically by oldest `created_at` (FIFO), then lowest `incident_id`.

---

## Phase 2 — Real-Time WebSockets, Clients & Load Testing

### 1. Real-Time WebSocket Hub & Async Dispatch (`backend/`)
- **Raw WebSockets (`/ws`)** with a versioned 4-field JSON envelope (`v: 1`, `type`, `timestamp`, `data`), strictly server-push (all mutations stay on REST + stored procedures; rollback via `WS_ENABLED=false` — `D16`).
- **Handshake JWT Auth:** Accepts `Authorization: Bearer <jwt>` (Python/mobile) or `?token=<jwt>` (browsers), rejecting invalid upgrades with HTTP `401` before session allocation; REST rejects query tokens and access logs omit query strings (`D17`).
- **Session & Scale Isolation:**
  - Async `DispatchService` drainer (`dispatchDrainExecutor` + fallback sweep) returns `201 PENDING` immediately on incident report (`D18`).
  - `AdminLocationBatcher` coalesces GPS updates every `500 ms` into `operator_locations_batch` frames (suppressing off-duty units).
  - Bounded per-session queues evict stalled consumers (`WS 4002`); "latest connection wins" (`WS 4001`) replaces zombie Operator/Citizen sockets while Admins allow multi-tab viewing.
  - Operator reconnect recovery queries `uq_active_operator` (`const` lookup) and pushes `assignment_pushed` (`ASSIGNED` or `ARRIVED`, `dispatchDistanceM: null`).
  - Verified at **1,000 live operator sockets** + Admin browser: REST `p95` rose by only **1.38%** (`23.56 → 23.89 ms`) with `0` HikariCP pending connections and `0` SQL violations.

### 2. Mobile App (`mobile/` — React Native / Expo)
- Unified **Citizen** & **Operator** mobile app (blocks `ADMIN` logins):
  - **Citizen:** Sign up/login, foreground GPS + draggable Leaflet/OSM pin, severity `1–5`, description, live status tracking via `GET /api/incidents/mine` + monotonic `incident_updated` pushes (`D13`).
  - **Operator:** Cold-start hydration (`GET /api/operators/duty`), connect-first `/ws` before `POST /duty/on`, non-overlapping `2.5 s` GPS telemetry (`PUT /api/operators/location`) with screen keep-awake, instant zero-accept `assignment_pushed`, Leaflet/OSM + OSRM driving routes (with dashed straight-line fallback), sequential `Arrived → Resolved`, two-layer off-duty logout guard (`409` abort — `D14`), and a collapsible **Demo GPS Override** panel for staging spatial edge cases.

### 3. Admin Web Map & SQL Statistics Panel (`frontend/` — Angular 21 + Leaflet)
- Seeded Admin accounts only (no admin management screen).
- Live Alexandria OpenStreetMap showing all incidents and units over WebSockets, with `Resolved` and `Off-duty` toggles and a live connection indicator.
- Statistics Panel (`15m`, `1h`, `All`) backed 100% by raw MySQL views (`migrations/005_admin_stats_views.sql`): `v_incident_response_metrics` (`response_time_sec`, `dispatch_latency_sec`) and `v_admin_unit_utilization` (`ON_MISSION / (AVAILABLE + ON_MISSION)`).

![Live EDOS Admin Web Map and SQL Statistics Panel](docs/Images/admin_web_map_live.png)

### 4. Two Load-Test Scripts & Shared Simulation Config (`loadtest/`)
- **Citizen simulator** (`loadtest/src/citizen_simulator.py`) & **Operator simulator** (`loadtest/src/operator_simulator.py`) + **Benchmark orchestrator** (`loadtest/src/benchmark.py`) all read from **one shared config** (`loadtest/config/simulation_config.json`):
  - **City area:** Fixed inland central Alexandria box (`31.195–31.213°N`, `29.928–29.949°E` = **`2.002 km × 1.997 km`**, `3.998 km²`) routed along a pre-cached OpenStreetMap street graph (`4,511` nodes, `5,199` edges, local A* shortest-path).
  - **Operator speed:** `120 km/h` (`33.3333 m/s`).
  - **Location updates:** Every `2–3 s`.
  - **On-scene time:** `0–2 s`.
  - **Multi-machine LAN splitting:** Supports `--op-start` / `--op-end` (e.g., `1–250` on Machine 2 and `251–500` on Machine 3) and Docker Compose.

---

## Quick Start & Running Each Component

### Prerequisites
- **MySQL 8.0+**, **Java 21**, **Maven 3.9+**, **Node.js 20+ & npm**, **Python 3.10+**

### 1. Database Setup (MySQL 8.0)

```bash
# Create the schema, procedures, triggers, seed data, and analytics views
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS edos;"
mysql -u root -p edos < migrations/001_initial_schema.sql
mysql -u root -p edos < migrations/002_procedures.sql
mysql -u root -p edos < migrations/003_triggers.sql
mysql -u root -p edos < migrations/004_seed_data.sql
mysql -u root -p edos < migrations/005_admin_stats_views.sql

# Apply Phase 2 dispatch priority index ONCE (replaces sp_dispatch_next with indexed version)
mysql -u root -p edos < migrations/007_dispatch_priority_index.sql

# Optional (DEV/DEMO ONLY — wipes heavy seed data, keeps ADMINs, creates 10 ops + 10 citizens):
# mysql -u root -p edos < migrations/006_demo_cleanup.sql
```

> **Seeded dev accounts** (password `Password123!`):
> - Admin: `admin.0001@edos.alex.eg`
> - Citizens: `citizen.0001@edos.alex.eg` … `citizen.0100@edos.alex.eg`
> - Operators: `op.0001@edos.alex.eg` … `op.1000@edos.alex.eg`

### 2. Backend Server (`backend/`)

```bash
cp backend/.env.example backend/.env
# Edit backend/.env with your MySQL credentials and a >= 32-char JWT_SECRET

cd backend
mvn package -DskipTests
ulimit -n 16384    # Required before 500–1,000 operator load tests
java -jar target/edos-server-0.1.0.jar
```

- Health check: `http://localhost:8080/actuator/health`
- Swagger UI: `http://localhost:8080/swagger-ui.html`
- WebSocket endpoint: `ws://localhost:8080/ws`

### 3. Admin Web Map (`frontend/`)

```bash
cd frontend
npm ci
npm start          # Dev server on http://localhost:4200 (targets http://localhost:8080)
# Or target the deployed Railway backend:
# npx ng serve --configuration=production
```

Sign in with `admin.0001@edos.alex.eg` / `Password123!`.

### 4. Mobile App (`mobile/`)

```bash
cd mobile
npm install
npx expo start
```

Open in **Expo Go** on Android/iOS (same LAN) or an Android emulator. On the Login screen, tap **Server Settings** and enter `http://<SERVER_LAN_IP>:8080` (or `http://10.0.2.2:8080` on Android emulator). Sign in as `citizen.0001@edos.alex.eg` or `op.0001@edos.alex.eg` (`Password123!`), or register a new account.

### 5. Load-Test Suite (`loadtest/`)

```bash
pip install -r loadtest/requirements.txt

# Full automated benchmark (DB reset → operators → citizens → drain → verify_no_double_assignments.sql)
python3 loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier baseline --tag run1
python3 loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress   --tag run1
python3 loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier spike    --tag run1

# Multi-machine LAN operator range splitting (e.g., Stress tier across 2 operator machines)
# Machine 2 (Operators 1–250):
python3 loadtest/src/operator_simulator.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress --op-start 1 --op-end 250
# Machine 3 (Operators 251–500):
python3 loadtest/src/operator_simulator.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress --op-start 251 --op-end 500
# Citizen generator:
python3 loadtest/src/citizen_simulator.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress
```

See [loadtest/README.md](loadtest/README.md) for Docker Compose usage and full CLI options.

---

## REST API & WebSocket Reference

### REST Endpoints

| Role | Method & Path | Description |
| :--- | :--- | :--- |
| Public | `POST /api/auth/signup` | Register a `CITIZEN` or `OPERATOR` account (`sp_register_user`) |
| Public | `POST /api/auth/login` | Authenticate and receive a JWT |
| Public | `GET /actuator/health` | Liveness check (`{"status":"UP"}`) |
| Citizen | `POST /api/incidents` | Report an incident (`lat`, `lon`, `severity`, `description`) → `201 PENDING` |
| Citizen | `GET /api/incidents/mine` | List the authenticated citizen's reported incidents |
| Auth | `GET /api/incidents/{id}` | Fetch details of an incident (Citizen owner, assigned Operator, or Admin) |
| Operator | `GET /api/operators/duty` | Hydrate current duty status and last-known coordinates |
| Operator | `POST /api/operators/duty/on` | Go `AVAILABLE` with initial `{lat, lon}` (`sp_go_on_duty`) |
| Operator | `POST /api/operators/duty/off` | Go `OFF_DUTY` (`409` if `ON_MISSION`, `sp_go_off_duty`) |
| Operator | `PUT /api/operators/location` | Stream live GPS coordinates `{lat, lon}` every 2–3 s |
| Operator | `GET /api/operators/assignments/active` | Fetch active assignment (if any) |
| Operator | `POST /api/operators/assignments/{id}/arrive` | Mark arrived on scene (`sp_mark_arrived`) |
| Operator | `POST /api/operators/assignments/{id}/resolve` | Mark resolved & return to `AVAILABLE` (`sp_mark_resolved`) |
| Admin | `GET /api/admin/incidents?limit=5000` | Snapshot of incidents (filterable by `status`) |
| Admin | `GET /api/admin/operators` | Snapshot of all operators with duty status and coordinates |
| Admin | `GET /api/admin/stats?windowMinutes=60` | SQL-computed response times, incidents/hr, and unit utilization |

### WebSocket Push Events (`/ws`)

All frames use `{"v": 1, "type": "<event>", "timestamp": "<iso-utc>", "data": {...}}` (full schema & close codes in [docs/websocket-contract.md](docs/websocket-contract.md)):

| Event | Recipients | Purpose |
| :--- | :--- | :--- |
| `connected` | Connecting client | Confirms auth (`{userId, role}`) and triggers client REST hydration |
| `assignment_pushed` | Assigned Operator | Live mission push (zero accept step) or reconnect recovery (`ARRIVED`, `dispatchDistanceM: null`) |
| `incident_created` | All Admins | New `PENDING` incident reported |
| `incident_updated` | All Admins + reporting Citizen | Lifecycle transition (`ASSIGNED` → `ARRIVED` → `RESOLVED`) |
| `operator_status_changed` | All Admins | Operator duty transition (`OFF_DUTY` / `AVAILABLE` / `ON_MISSION`) |
| `operator_locations_batch` | All Admins | Batched 500 ms GPS coordinate updates for active on-duty operators |

---

## Load-Test Results & Indexing Analysis

### Benchmark Summary (LAN: Server on `192.168.1.7:8080`, 100% Full Drain)

| Metric | Baseline (Required) | Stress (Required) | Spike (Bonus) |
| :--- | :---: | :---: | :---: |
| **Operators / Incidents / Window** | `100` / `1,000` / `5 min` | `500` / `5,000` / `5 min` | `1,000` / `1,000` burst / `30 s` |
| **Total Time Until 100% Resolved** | **`389.55 s` (6.49 min)** | **`389.43 s` (6.49 min)** | **`113.70 s` (1.90 min)** |
| **`POST /api/incidents` Avg / P95** | **`42.16 ms` / `259.90 ms`** | **`187.85 ms` / `1,439.66 ms`** | **`141.03 ms` / `467.88 ms`** |
| **Operator Overall Avg / P95** | **`28.40 ms` / `7.87 ms`** | **`109.30 ms` / `11.83 ms`** | **`107.05 ms` / `55.62 ms`** |
| **DB Avg / Min / Max Response Time** | `11.46 s` / `2.02 s` / `123.92 s` | `7.02 s` / `2.03 s` / `128.18 s` | `10.53 s` / `2.27 s` / `109.53 s` |
| **Incidents Resolved / HTTP Errors / WS Drops** | `1,000/1,000` / **`0`** / **`0`** | `5,000/5,000` / **`0`** / **`0`** | `1,000/1,000` / **`0`** / **`0`** |
| **Zero-Double-Assignment Checks (5 SQL Queries)** | **`0` Violations** | **`0` Violations** | **`0` Violations** |

![Load-Test API Latency and Full Drain Time](docs/Images/loadtest_latency_drain.png)

### Dispatch Priority Indexing (`migrations/007_dispatch_priority_index.sql`, `D15`)

Because every incident ages at the same rate (`10 pts/min`), maximizing $P_{\text{eff}} = 10 \cdot \text{severity} + 10 \cdot \text{wait}_{\min}$ is algebraically equivalent to minimizing the time-invariant generated column `priority_key = created_at - INTERVAL severity MINUTE` indexed via `idx_incidents_dispatch (status, priority_key, created_at)`:

- **Isolated `EXPLAIN ANALYZE` (`loadtest/explain_before_after.sql`, 10,000 `PENDING` rows):** `18.8 ms` (`10,000` rows + filesort) → **`0.141 ms`** (`1` row, covering index) — **133× faster**.
- **End-to-end load tests (`D15`):** `create_incident` P95 moved `260 → 286 ms` (Baseline), `1,440 → 2,575 ms` (Stress), and `468 → 444 ms` (Spike), all with `0` double-assignment violations—demonstrating that under low live `PENDING` queue depth (`0.07–0.15 s` avg dispatch latency), `STORED` column write amplification, spatial `PUT /location` updates, and Step 2's operator distance sort dominate Stress tail latency (detailed analysis in [docs/phase_2_final_report.md](docs/phase_2_final_report.md)).

![Indexing Before and After Comparison](docs/Images/indexing_before_after.png)

---

## Testing & Verification

```bash
# 1. Backend unit, WebMvc & WebSocket test suite (DB-free, 69 tests)
cd backend && mvn test

# 2. Backend live MySQL integration test (requires clean test DB)
cd backend && mvn test -Dgroups=mysql-integration -Dtest.excludedGroups=

# 3. Phase 1 Concurrency Proofs (60 simultaneous dispatchers / API requests + SQL invariant check)
python3 scripts/concurrency_proof.py
python3 scripts/concurrency_proof_api.py

# 4. Standalone Zero-Double-Assignment SQL Verification (all 5 checks must return 0)
mysql -u root -p edos < scripts/verify_no_double_assignments.sql

# 5. Load-test simulator unit tests
python3 -m unittest discover -s loadtest/tests -p "test_*.py" -v

# 6. Mobile app typecheck & Jest unit tests
cd mobile && npm run typecheck && npm test
```

---

## Documentation & Deliverables

- **Phase 2 Final Report (6 pages, submission-ready PDF):** [docs/EDOS_Phase_2_Final_Report.pdf](docs/EDOS_Phase_2_Final_Report.pdf)
- **Phase 2 Final Report (LaTeX `.tex` source, Overleaf-ready):** [docs/EDOS_Phase_2_Final_Report.tex](docs/EDOS_Phase_2_Final_Report.tex)
- **Phase 2 Final Report (Markdown):** [docs/phase_2_final_report.md](docs/phase_2_final_report.md)
- **Phase 1 Design Notes:** [docs/phase_1_design_notes.md](docs/phase_1_design_notes.md)
- **Decision Log (18 entries `D01–D18` across all 5 members):** [docs/decision_log.md](docs/decision_log.md)
- **Phase 2 WebSocket Contract:** [docs/websocket-contract.md](docs/websocket-contract.md)
- **Load-Test Suite Guide:** [loadtest/README.md](loadtest/README.md)
- **Phase 2 Real-Time Layer Design Spec:** [docs/designs/phase-2-realtime-websocket-layer.md](docs/designs/phase-2-realtime-websocket-layer.md)
