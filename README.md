<div align="center">

<img src="frontend/public/favicon.svg" alt="EDOS logo" width="64" height="64" />

# EDOS

**Smart Emergency Dispatch Optimization System**

Real-time emergency dispatch platform built with MySQL 8.0, Spring Boot, Angular, and React Native.

<p>
  <img src="https://img.shields.io/badge/MySQL-8.0-4479A1?style=flat-square&logo=mysql&logoColor=white" alt="MySQL 8.0" />
  <img src="https://img.shields.io/badge/Java-21-ED8B00?style=flat-square&logo=openjdk&logoColor=white" alt="Java 21" />
  <img src="https://img.shields.io/badge/Spring%20Boot-3.4-6DB33F?style=flat-square&logo=springboot&logoColor=white" alt="Spring Boot 3.4" />
  <img src="https://img.shields.io/badge/Angular-21-DD0031?style=flat-square&logo=angular&logoColor=white" alt="Angular 21" />
  <img src="https://img.shields.io/badge/React%20Native-Expo-000020?style=flat-square&logo=expo&logoColor=white" alt="React Native Expo" />
</p>

<p>
  <a href="#demo">Demo</a> ·
  <a href="#architecture-and-stack">Architecture</a> ·
  <a href="#database-design">Database</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#api-overview">API</a> ·
  <a href="#benchmarks">Benchmarks</a> ·
  <a href="#verification">Verification</a> ·
  <a href="#documentation">Docs</a>
</p>

</div>

Citizens report emergencies with GPS coordinates, a severity level from 1 to 5, and a short description. Available operators receive assignments automatically over WebSockets with no accept step. Admins monitor active units, incidents, and SQL-computed statistics on a live map. All tables, constraints, triggers, stored procedures, and analytics views are written in raw MySQL 8.0 SQL through Spring JDBC, with no ORM-generated schema.

## Demo

https://github.com/user-attachments/assets/b1297848-d91a-4157-a411-1ed2a97e20a7

## Architecture and stack

The mobile app (Citizen and Operator roles) and the Angular admin dashboard connect to one Spring Boot server over REST (JWT auth) and a raw WebSocket endpoint (`/ws`). The server pushes live updates over WebSockets, runs mutations through REST calls backed by stored procedures, and pools MySQL connections with HikariCP. A Python `asyncio` simulator drives Alexandria street traffic against the same APIs for load testing.

| Layer | Technology |
| :--- | :--- |
| Database | MySQL 8.0 (InnoDB, `POINT SRID 4326`, virtual generated columns, triggers, stored procedures, views) |
| Backend | Java 21, Spring Boot 3.4, Spring JDBC (`HikariCP`), Spring Security (JWT), raw WebSockets (`/ws`), OpenAPI/Swagger |
| Mobile app | React Native, Expo, Leaflet 1.9.4 + OpenStreetMap (`react-native-webview`), OSRM routing, `expo-location`, `expo-secure-store` |
| Admin web app | Angular 21, Leaflet 1.9.4 + OpenStreetMap, raw WebSocket client, Vercel config |
| Load testing | Python 3 `asyncio`, `aiohttp`, `websockets`, local 4,511-node Alexandria OSM street graph with A* routing, Docker Compose |

<details>
<summary>Repository layout</summary>

```text
EDOS/
├── backend/       Spring Boot 3.4 REST and WebSocket server, Dockerfile, .env.example
├── migrations/    Raw MySQL 8.0 schema, stored procedures, triggers, seeds, views, tuning
├── mobile/        Unified React Native / Expo app for Citizens and Operators
├── frontend/      Angular 21 admin live map and SQL statistics dashboard
├── loadtest/      Python asyncio simulators, shared config, street graph, saved results
├── scripts/       Concurrency proofs, SQL invariant verifier, live demo driver
└── docs/          Technical report (PDF/LaTeX/Markdown), WebSocket contract, decision log, images
```

</details>

## Database design

<p align="center">
  <img src="docs/Images/schema_alternative_look.png" alt="EDOS relational schema" width="820" />
</p>

Six normalized InnoDB tables (`migrations/001_initial_schema.sql`) enforce the domain rules inside MySQL:

- `users` stores shared identity, unique email, and role (`CITIZEN`, `OPERATOR`, or `ADMIN`).
- `citizens` and `operators` enforce disjoint roles declaratively with `CHECK` constraints and composite foreign keys to `users(user_id, role)`. Operators track a 3-state `duty_status` enum (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`).
- `operator_current_locations` separates high-frequency GPS writes from dispatch locks and refreshes `updated_at` (`DATETIME(3)`) on each ping.
- `incidents` keeps full history for reporting, coordinates (`SRID 4326`), severity (`1` to `5`), status, and a virtual `priority_key` column used for dispatch ordering.
- `assignments` enforces a 1:1 link to each incident and records assignment, arrival, and resolution timestamps.

### Concurrency and double-assignment prevention

Two layers prevent double assignment under concurrency:

1. Storage constraints and triggers. `UNIQUE KEY uq_assignments_incident (incident_id)` stops two operators from claiming the same incident. A virtual column `active_operator_id = CASE WHEN resolved_at IS NULL THEN operator_id ELSE NULL END` with a `UNIQUE` index lets each operator hold at most one active mission while keeping unlimited resolved history. Three `BEFORE UPDATE` triggers (`migrations/003_triggers.sql`) restrict status transitions to `PENDING -> ASSIGNED -> ARRIVED -> RESOLVED`, block direct `OFF_DUTY` to `ON_MISSION` jumps, and prevent edits to assignment bindings or timestamps.
2. Row locking in `sp_dispatch_next()`. Under `READ COMMITTED`, the procedure separates candidate selection from single-row locking with `FOR UPDATE SKIP LOCKED`, advances the offset when a row is contended (up to 200 attempts), and always locks `incidents` before `operators` to avoid deadlocks. Both `scripts/concurrency_proof.py` and `scripts/concurrency_proof_api.py` ran 60 simultaneous dispatch attempts with 0 violations.

### Priority aging

Effective priority ages linearly so low-severity incidents do not starve:

```math
P_{\text{eff}} = (10 \times \text{severity}) + \left(10 \times \frac{\text{waiting\_seconds}}{60}\right)
```

A severity-1 incident overtakes a new severity-5 incident after 4 minutes. Ties break by oldest `created_at`, then lowest `incident_id`. Because every incident ages at the same rate, ordering by `P_eff` descending equals ordering by the time-invariant virtual column `priority_key = created_at - INTERVAL severity MINUTE` ascending (`migrations/007_dispatch_priority_index.sql`).

## Real-time layer and clients

### Backend WebSocket hub

The server exposes a raw WebSocket endpoint at `/ws` with a versioned JSON envelope (`v`, `type`, `timestamp`, `data`). All writes stay on REST endpoints backed by stored procedures, and WebSockets can be disabled with `WS_ENABLED=false`.

Clients authenticate during the handshake with `Authorization: Bearer <jwt>` or `?token=<jwt>` (for browsers), and invalid upgrades return HTTP `401` before a session is created. Incident reporting returns `201 PENDING` immediately while an async `DispatchService` drainer assigns operators. `AdminLocationBatcher` coalesces GPS updates every `500 ms` into `operator_locations_batch` frames and skips off-duty units. Slow consumers are evicted with close code `4002`, and new operator or citizen sockets replace stale ones with close code `4001`. On reconnect, operators recover any active mission (`ASSIGNED` or `ARRIVED`) through `uq_active_operator`.

### Mobile app

The Expo app handles Citizen and Operator accounts and blocks `ADMIN` logins. Citizens sign up or log in, pick a location with foreground GPS or a draggable Leaflet map pin, submit a severity (`1` to `5`) and description, and follow status updates in real time.

Operators hydrate their duty status on startup, connect to `/ws` before going on duty, and send GPS updates every `2.5 s` while keeping the screen awake. Assignments arrive directly on the map with OSRM driving routes (falling back to a dashed straight line if OSRM is unavailable). Operators step through `Arrived` and `Resolved` in order, cannot log out or go off duty while on a mission (`409`), and have a collapsible Demo GPS Override panel for testing.

### Admin web map

The Angular 21 dashboard uses seeded admin accounts only. It plots incidents and operators on an Alexandria OpenStreetMap view over WebSockets, with toggles for resolved incidents and off-duty units plus a connection indicator. The statistics panel (`15m`, `1h`, and `All` windows) reads directly from two raw SQL views in `migrations/005_admin_stats_views.sql`: `v_incident_response_metrics` and `v_admin_unit_utilization`.

<p align="center">
  <img src="docs/Images/admin_web_map_live.png" alt="EDOS admin web map and SQL statistics panel" width="880" />
</p>

## Quick start

Prerequisites: MySQL 8.0+, Java 21, Maven 3.9+, Node.js 20+ with npm, and Python 3.10+.

### 1. Database

```bash
mysql -u root -p -e "CREATE DATABASE IF NOT EXISTS edos;"
mysql -u root -p edos < migrations/001_initial_schema.sql
mysql -u root -p edos < migrations/002_procedures.sql
mysql -u root -p edos < migrations/003_triggers.sql
mysql -u root -p edos < migrations/004_seed_data.sql
mysql -u root -p edos < migrations/005_admin_stats_views.sql
mysql -u root -p edos < migrations/007_dispatch_priority_index.sql
mysql -u root -p edos < migrations/008_location_update_perf.sql

# Optional dev reset (keeps admins, creates 10 operators and 10 citizens):
# mysql -u root -p edos < migrations/006_demo_cleanup.sql
```

<details>
<summary>Seeded dev accounts (password: <code>Password123!</code>)</summary>

- Admin: `admin.0001@edos.alex.eg`
- Citizens: `citizen.0001@edos.alex.eg` through `citizen.0100@edos.alex.eg`
- Operators: `op.0001@edos.alex.eg` through `op.1000@edos.alex.eg`

</details>

### 2. Backend server

```bash
cp backend/.env.example backend/.env
# Fill in your MySQL credentials and a JWT_SECRET of at least 32 characters

cd backend
mvn package -DskipTests
ulimit -n 16384    # Needed for 500 to 1,000 concurrent operator sockets
java -jar target/edos-server-0.1.0.jar
```

Run the JAR from inside `backend/` so Spring Boot picks up `backend/.env` automatically (`DB_URL` defaults to `jdbc:mysql://localhost:3306/edos`).

| Service | Local URL |
| :--- | :--- |
| Health check | `http://localhost:8080/actuator/health` |
| Swagger UI | `http://localhost:8080/swagger-ui.html` |
| WebSocket | `ws://localhost:8080/ws` |

### 3. Admin web app

```bash
cd frontend
npm ci
npm start          # http://localhost:4200, targets http://localhost:8080
```

`npm start` uses `frontend/src/app/core/environment.ts` (`http://localhost:8080` and `ws://localhost:8080/ws`). Production builds (`npm run build`, or `ng serve --configuration=production`) replace that file with `frontend/src/app/core/environment.prod.ts`, which points to `https://edos-production.up.railway.app`. Change `environment.prod.ts` (or pass `--configuration=development`) if you build for a local or self-hosted backend.

Sign in with `admin.0001@edos.alex.eg` and `Password123!`.

### 4. Mobile app

```bash
cd mobile
npm install
npx expo start
```

By default the app targets `http://10.0.2.2:8080` on the Android emulator and `http://localhost:8080` on iOS or web. On a physical phone running Expo Go over the same LAN, open Server Settings on the login screen and enter `http://<SERVER_LAN_IP>:8080`, or set `EXPO_PUBLIC_API_BASE_URL` before starting Expo. If you build an APK with EAS, replace `EXPO_PUBLIC_API_BASE_URL` in `mobile/eas.json` (both `preview` and `production` profiles currently point to `https://edos-production.up.railway.app`). Sign in with a seeded citizen or operator account, or register a new one.

### 5. Load-test suite

```bash
pip install -r loadtest/requirements.txt

# Automated end-to-end runs (baseline, stress, spike)
python3 loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier baseline --tag run1
python3 loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress --tag run1
python3 loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier spike --tag run1
```

All simulators share `loadtest/config/simulation_config.json` (a 2 km x 2 km central Alexandria area on a pre-cached 4,511-node street graph, operator speed of 120 km/h, GPS pings every 2 to 3 s, and 0 to 2 s on scene). Pass `--op-start` and `--op-end` to split operators across multiple machines. See [loadtest/README.md](loadtest/README.md) for Docker Compose and full flags.

## API overview

Full endpoint schemas are served by Swagger UI at `/swagger-ui.html`. The WebSocket event payloads and close codes are documented in [docs/websocket-contract.md](docs/websocket-contract.md).

| Role | Endpoints |
| :--- | :--- |
| Public | `POST /api/auth/signup`, `POST /api/auth/login`, `GET /actuator/health` |
| Citizen | `POST /api/incidents`, `GET /api/incidents/mine`, `GET /api/incidents/{id}` |
| Operator | `GET /api/operators/duty`, `POST /api/operators/duty/on`, `POST /api/operators/duty/off`, `PUT /api/operators/location`, `GET /api/operators/assignments/active`, `POST /api/operators/assignments/{id}/arrive`, `POST /api/operators/assignments/{id}/resolve` |
| Admin | `GET /api/admin/incidents?limit=5000`, `GET /api/admin/operators`, `GET /api/admin/stats?windowMinutes=60` |

WebSocket events pushed from `/ws`: `connected`, `assignment_pushed`, `incident_created`, `incident_updated`, `operator_status_changed`, and `operator_locations_batch`.

## Benchmarks

The latest saved results in `loadtest/results/after_tuning/` reflect two database optimizations: switching `priority_key` to a `VIRTUAL` generated column with covering index `idx_incidents_dispatch` (`migrations/007_dispatch_priority_index.sql`), and dropping the unused R-tree spatial index while moving GPS writes into `sp_update_operator_location` (`migrations/008_location_update_perf.sql`).

| Metric (after tuning) | Baseline | Stress | Spike |
| :--- | :---: | :---: | :---: |
| Operators / incidents / window | 100 / 1,000 / 5 min | 500 / 5,000 / 5 min | 1,000 / 1,000 burst (0.69 s) |
| Total time until 100% resolved | 408.41 s | 406.94 s | 119.83 s |
| `POST /api/incidents` avg / p95 | 6.41 ms / 8.28 ms | 23.26 ms / 12.03 ms | 139.37 ms / 421.28 ms |
| Operator API avg / p95 / p99 | 6.33 / 8.52 / 12.61 ms | 17.48 / 8.41 / 164.76 ms | 6.67 / 8.10 / 89.23 ms |
| Avg / min / max response time | 10.88 s / 2.03 s / 123.51 s | 6.38 s / 2.03 s / 121.33 s | 11.13 s / 2.69 s / 116.01 s |
| Resolved / HTTP failures / WS reconnects | 1,000 / 0 / 0 | 5,000 / 0 / 0 | 1,000 / 0 / 0 |
| SQL double-assignment violations | 0 | 0 | 0 |

Compared with `loadtest/results/before_tuning/`, the 1,000-operator Spike burst saw `POST /api/incidents` p95 drop from `663.68 ms` to `421.28 ms`, and operator API latency drop from `56.02 ms` avg (`82.66 ms` p95, `1,987.07 ms` p99) to `6.67 ms` avg (`8.10 ms` p95, `89.23 ms` p99). In an isolated `EXPLAIN ANALYZE` test on 10,000 `PENDING` rows (`loadtest/explain_before_after.sql`), dispatch selection fell from `18.8 ms` (full scan with filesort) to `0.141 ms` (1-row index lookup).

## Verification

```bash
# Backend unit, WebMvc, and WebSocket tests (no database required)
cd backend && mvn test

# Backend live MySQL integration tests
cd backend && mvn test -Dgroups=mysql-integration -Dtest.excludedGroups=

# Concurrency proofs (60 simultaneous dispatchers or API calls)
python3 scripts/concurrency_proof.py
python3 scripts/concurrency_proof_api.py

# Five SQL invariant checks (all must return 0)
mysql -u root -p edos < scripts/verify_no_double_assignments.sql

# Load-test unit tests
python3 -m unittest discover -s loadtest/tests -p "test_*.py" -v

# Mobile typecheck and Jest tests
cd mobile && npm run typecheck && npm test
```

## Documentation

| Document | Contents |
| :--- | :--- |
| [Technical report](docs/technical_report.md) ([PDF](docs/EDOS_Technical_Report.pdf)) | Architecture, database design, tuning analysis, and benchmark tables |
| [WebSocket contract](docs/websocket-contract.md) | Event payloads, handshake auth, close codes, and client patterns |
| [Decision log](docs/decision_log.md) | Engineering trade-offs and rejected alternatives |
| [Design notes](docs/design_notes.md) | Schema rationale, locking strategy, and priority aging math |
| [Load-test guide](loadtest/README.md) | Simulator CLI flags, Docker Compose setup, and benchmark workflow |
