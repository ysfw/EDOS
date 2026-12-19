# Phase 2 Real-Time Server & Raw WebSocket Layer (EDOS)

* **Author:** eyad amr
* **Status:** Approved
* **Date:** 2026-12-19

--------------------------------------------------------------------------------

## Overview

Phase 1 of the Smart Emergency Dispatch Optimization System (EDOS) delivered a MySQL 8 database and a Spring Boot 3.4.3 (`Java 21`, `Spring JDBC`, stateless JWT) REST API (verified by Postman and concurrency scripts) that accepts citizen incident reports, tracks operator duty and GPS coordinates, and matches incidents to the nearest available operator inside a MySQL transaction (`sp_dispatch_next`).

Phase 2 extends the Phase 1 REST API into a real-time dispatch server tested under multi-machine load (100–1,000 operators). This design adds a single-instance, push-only Raw WebSocket layer on the server so that:

* **Operators** (M2 React Native mobile app and M4 Python load-test simulator) receive server-pushed assignments without polling or an accept step.
* **Admins** (M3 React/Angular live web map) receive incident state changes, operator duty changes, and coalesced unit movements at 500–1,000 units without saturating browser rendering.
* **Citizens** (M2 React Native mobile app, opt-in) receive live incident status transitions (`ASSIGNED -> ARRIVED -> RESOLVED`) over WebSockets (`PENDING` is returned on the `POST /api/incidents` HTTP 201 response), while M5's Citizen load-test script skips WebSockets.

All write mutations stay on the existing Phase 1 REST endpoints and DTO shapes; because dispatch moves off HTTP worker threads to an async background drainer, `POST /api/incidents` and `POST /api/operators/duty/on` return their initial committed statuses (`PENDING` and `AVAILABLE`) while assignments are pushed over `/ws`. This document establishes the formal design and Day 1 integration contract for M2, M3, M4, and M5.

## The Problem

The Phase 1 server cannot support live Phase 2 clients or high-concurrency benchmarks for five reasons:

1. **Assignments are never delivered to operators:** `DispatchService.dispatchNext()` calls `sp_dispatch_next()` and discards the returned assignment row. Operators have no push channel to learn they were dispatched, forcing M2 and M4 into repeated HTTP polling.
2. **Admins have no live stream for the web map:** There is no WebSocket channel pushing incident lifecycle changes or operator movement to M3. Pushing 200–500 individual GPS updates per second directly to each Admin browser tab under Stress or Spike load can saturate browser rendering and grow per-session send buffers.
3. **Synchronous dispatch and a 0.2/s fallback bottleneck threaten Phase 2 load benchmarks:** `POST /api/incidents`, `POST /api/operators/duty/on`, and `POST /api/operators/assignments/{id}/resolve` currently run `sp_dispatch_next()` synchronously on Tomcat HTTP worker threads. Under a 1,000-incident Spike burst, up to 200 HTTP threads contend over a 60-connection HikariCP pool, inflating graded `avg` and `p95` REST latency. Meanwhile, skipped dispatches fall back to `sweepPending()`, which dispatches only **one row every 5 seconds** (0.2 incidents/s)—too slow to drain backlogs within the 7–8 minute benchmark window.
4. **Phase 1 security and scheduling defaults block Phase 2 clients:** `SecurityConfig` has no CORS configuration, Spring WebSocket rejects cross-origin browser upgrades by default (blocking M3 on Day 1), `JwtAuthFilter` only inspects the `Authorization: Bearer` header (blocking browser WebSocket handshakes that cannot set custom headers), and `@EnableScheduling` runs on a single thread.
5. **No recovery guarantees against connect races or dropped sockets:** Operators can be assigned in the same millisecond they call `duty/on` or `resolve`. If their WebSocket is not yet connected or drops briefly, a fire-and-forget push strands the operator indefinitely and prevents load tests from draining all incidents.

**Proposed Solution:** Add a single-instance, push-only Raw WebSocket layer on `/ws` authenticated through `JwtAuthFilter` (supporting `Authorization: Bearer` headers and a `/ws`-only `?token=<jwt>` query-parameter fallback). Decouple `sp_dispatch_next()` into a bounded async coalescing drain worker (`1–3` configurable threads) in `com.edos.common` so HTTP mutations return without waiting on dispatch or WebSocket I/O. Push self-contained `assignment_pushed` events through per-session bounded FIFO mailboxes drained via JSR-356 `RemoteEndpoint.Async`, with register-first reconnect hydration over `assignments.active_operator_id` and `4001` eviction of superseded/stale sessions. Stream immediate incident and duty transitions plus 500–1,000 ms coalesced coordinate batches to Admins, and support opt-in Citizen status pushes by adding `i.citizen_id` (plus incident severity and coordinates on arrive/resolve) to the three assignment stored procedures.

## Goals

* **Server-Pushed Operator Assignment Delivery:** Push a self-contained `assignment_pushed` event (including incident `lat`, `lon`, `severity`, `description`, and current assignment status) to the assigned Operator after `sp_dispatch_next()` commits, without polling or batching delay and requiring zero follow-up REST calls to start routing.
* **Stranded-Operator Recovery Across Connects and Drops:** Recover active assignments on Operator WebSocket connect/reconnect via indexed `active_operator_id` lookup, and close superseded/stale Operator sessions with close code `4001`.
* **Bounded Live Admin Map Streaming at High Concurrency:** Deliver incident and operator duty state transitions without batching delay while isolating WebSocket fan-out from HTTP request threads and coalescing operator location updates into 500–1,000 ms batches (short-circuited when no Admin is connected).
* **Opt-In Live Citizen Status Updates:** Deliver `ASSIGNED -> ARRIVED -> RESOLVED` updates over `/ws` to connected Citizen clients (M2), while skipping serialization and socket writes with no extra DB queries for disconnected clients (M5 load-test script).
* **Load-Tier Stability & Zero Double Assignments:** Sustain Baseline (100 operators, 1,000 incidents / 5 min), Stress (500 operators, 5,000 incidents / 5 min), and Spike (1,000 operators, 1,000 incidents / 30 s) on Machine 1 with zero double assignments, REST `avg`/`p95` latency isolated from WebSocket I/O, and full incident drain within the ~7–8 minute window.
* **Frozen Day 1 Team Contract & Phase 1 Parity:** Publish `docs/websocket-contract.md` with canonical JSON envelopes, close codes, and client reconnect and hydration rules for M2, M3, M4, and M5 while preserving all Phase 1 REST routes, DTO shapes, and `.env` backward compatibility (noting the intentional async response-status shift to `PENDING` on `POST /api/incidents` and `AVAILABLE` on `POST /api/operators/duty/on`).

## Non-Goals

* **Inbound WebSocket Writes:** Clients do not send location updates, incident reports, duty changes, or arrive/resolve mutations over WebSockets; all writes stay on Phase 1 REST endpoints.
* **Horizontal Scaling / External Brokers:** Multi-instance server clustering, Redis Pub/Sub, RabbitMQ, and STOMP/SockJS are excluded (Phase 2 benchmarks run one server instance on Machine 1).
* **Live Operator GPS Tracking for Citizens:** Citizens receive incident status transitions only; live operator coordinates are restricted to Admin sessions.
* **Client, Map UI, Stats SQL, and Load-Test Implementations:** Building the React Native app (M2), Admin web map and SQL statistics views (M3), Operator simulator (M4), and Citizen load script plus MySQL index tuning (M5) are owned by other team members.
* **Background Mobile Push Notifications:** Delivering OS-level push alerts via FCM/APNs when the mobile app is terminated is out of scope.

## Open Questions

* **Question 1 (Admin Marker Metadata for Mid-Session Operators):** When a newly registered operator goes on duty after M3 has already fetched `GET /api/admin/operators`, `operator_status_changed` omits `fullName` by default to avoid extra joins on `users` (M3 displays `Operator #<operatorId>` or re-fetches). Confirm with M3 on Day 1 whether `fullName` is required on this event.

## Critical User Journeys (CUJs)

### CUJ 1: Operator Receives Live Assignment & Recovers After Mid-Mission Drop (M2, M4)

* **Given:** An authenticated `OPERATOR` connects to `ws://<host>:8080/ws` (via `Authorization: Bearer <jwt>` or `?token=<jwt>`), calls `POST /api/operators/duty/on` with GPS coordinates, and there is a `PENDING` incident (or a citizen reports one).
* **When:** The async dispatch drainer commits an assignment in `sp_dispatch_next()` for this operator.
* **Then:** The server pushes a single self-contained `assignment_pushed` JSON envelope over the operator's WebSocket containing `assignmentId`, `incidentId`, `status` (`ASSIGNED`), `lat`, `lon`, `severity`, `description`, and `assignedAt`. If the operator's socket drops after calling `/arrive` and later reconnects, the server registers the new socket first, queries `assignments` by `active_operator_id`, and pushes `assignment_pushed` with `status: "ARRIVED"` and `arrivedAt` so the client restores its mission state idempotently by `assignmentId`.

### CUJ 2: Superseded Operator Socket Eviction Without Reconnect Loops (M2, M4)

* **Given:** An `OPERATOR` already has an active or stale/half-open WebSocket session `S1` registered on the server.
* **When:** The same `operatorId` opens a second authenticated WebSocket session `S2`.
* **Then:** The server replaces `S1` with `S2` in the registry and closes `S1` using custom close code `4001`. The asynchronous close callback for `S1` uses identity-checked removal (`remove(operatorId, S1)`) so `S2` stays registered, and the client handling `4001` does not auto-reconnect.

### CUJ 3: Admin Watches Live Map Updates Under 500–1,000 Active Units (M3)

* **Given:** An `ADMIN` web client opens `ws://<host>:8080/ws?token=<jwt>` from a cross-origin browser URL, buffers incoming WS deltas, and hydrates initial state via `GET /api/admin/operators` and `GET /api/admin/incidents?limit=5000`.
* **When:** Citizens report incidents, operators change duty/assignment state, and 500–1,000 operators send `PUT /api/operators/location` every 2–3 seconds.
* **Then:** The browser handshake succeeds with CORS/origin checks passing. Incident transitions (`incident_created`, `incident_updated`) and duty transitions (`operator_status_changed`) are server-pushed without batching delay (gated in the Admin coordinator by MySQL commit timestamps to prevent stale cyclic overwrites), while operator GPS updates arrive coalesced into periodic 500–1,000 ms `operator_locations_batch` frames (serialized once on the server, coordinate-only, evicted on `OFF_DUTY`). If an Admin browser stalls, per-session mailbox overflow or async send timeout closes that session (`4002`, or `1006` on wedged TCP drops) without delaying REST responses or other clients.

### CUJ 4: Citizen Opt-In Live Status Updates & Headless Load-Test Isolation (M2, M5)

* **Given:** A `CITIZEN` in M2's mobile app connects to `/ws` and hydrates existing reports via `GET /api/incidents/mine`, while M5's Citizen load-test script fires 1,000–5,000 `POST /api/incidents` requests without opening any WebSocket.
* **When:** Incidents progress through `ASSIGNED`, `ARRIVED`, and `RESOLVED`.
* **Then:** M2's connected Citizen receives server-pushed `incident_updated` envelopes for their own incidents without polling delay (and without operator GPS coordinates). For M5's disconnected citizen accounts, the server's `O(1)` session lookup finds no socket and skips serialization and socket writes with no extra DB queries.

### CUJ 5: Spike Load Burst & Complete Backlog Drain (M4, M5)

* **Given:** Machine 1 runs MySQL + Spring Boot with tuned file descriptor and Tomcat limits, and Machine 2+ runs 1,000 concurrent Operator WebSockets (each reading WS in a background task into an `asyncio.Queue`) and fires 1,000 incidents in 30 seconds alongside 330–500 location pings/second.
* **When:** All 1,000 incidents enter `PENDING` and operators continuously drive, arrive, and resolve until the backlog clears.
* **Then:**
  * HTTP write endpoints commit their primary state transition and return without blocking on `sp_dispatch_next()` or WebSocket I/O.
  * The bounded async dispatch drainer clears all incidents without being limited to the 0.2/s fallback timer.
  * `scripts/verify_no_double_assignments.sql` reports zero violations across all checks.
  * Operators re-dispatched after `POST /api/operators/assignments/{id}/resolve` receive their next `assignment_pushed` without missing frames.

## Technical Plan (Architecture)

### 1. System Architecture & Data Flow

All write mutations remain on Phase 1 REST endpoints. WebSockets operate strictly as a server-to-client push channel over `/ws`, decoupled from Tomcat HTTP threads and MySQL transactions through bounded async executors and per-session mailboxes.

```text
  M2 (React Native) / M4 (Python) / M5 (Citizen Load)       M3 (Admin Browser) / M2 / M4
                  |                                                      ^
         REST Writes (JWT Bearer)                             Raw WS Push (/ws?token= or Bearer)
                  v                                                      |
  +-----------------------------------+                     +---------------------------+
  | Spring Security (JwtAuthFilter)   |-------------------->| EdosWebSocketHandler      |
  | - CORS enabled for M3             |  /ws upgrade only   | - Register-first on open  |
  | - ?token= fallback ONLY on /ws    |                     | - Non-blocking Pings      |
  +-----------------------------------+                     +---------------------------+
                  |                                              ^                |
                  v                                              |                | (OPERATOR open)
  +-----------------------------------+                     +---------+           v
  | Phase 1 Domain Services           |                     |WsSession|  +---------------------+
  | - IncidentService (report)        |                     |Registry |  |OperatorRecoveryQuery|
  | - OperatorService (duty, loc,     |                     |Per-Sess |  |(8-thread, 2048-q,   |
  |   arrive, resolve)                |                     |Mailbox  |  | active_operator_id) |
  +-----------------------------------+                     |(AsyncIO)|  +---------------------+
       |              |              |                      +---------+  +---------------------+
       | DB Commit    | Emit Event   | signalDispatch()          ^
       v              |              v                           |
  +---------+         |       +------------------------+         |
  | MySQL 8 |<--------+-------| DispatchService        |         |
  | (SPs +  |         |       | (3-thread coalescing  |         |
  |  Locks) |         |       |  sp_dispatch_next loop)|         |
  +---------+         |       +------------------------+         |
                      |              |                           |
                      v              v (dispatched row)          |
              +------------------------------+                   |
              | RealtimeEventPublisher       |                   |
              +------------------------------+                   |
                |                          |                     |
                | Admin events & pings     | Operator / Citizen  |
                v                          | point-to-point      |
      +---------------------------+        |                     |
      | Admin Coordinator (1 thr) |        |                     |
      | - Timestamp status gate   |        |                     |
      | - AdminLocationBatcher    |        |                     |
      |   (500-1000ms flush,      |        |                     |
      |    serialize once)        |        |                     |
      +---------------------------+        |                     |
                |                          |                     |
                +------------+-------------+                     |
                             | non-blocking queue.offer(frame)   |
                             v                                   |
              +--------------------------------+                 |
              | Per-Session Bounded Mailboxes  |-----------------+
              | - ArrayBlockingQueue (64/256)  |
              | - JSR-356 RemoteEndpoint.Async |
              |   (2s / 5s timeout -> 4002)    |
              +--------------------------------+
```

### 2. Core Components & Acyclic Dependency Boundaries

All real-time code lives in a new package `com.edos.realtime` alongside Phase 1 packages (`auth`, `citizen`, `operator`, `admin`, `common`, `security`). Dependencies stay strictly acyclic: Phase 1 domain services (`IncidentService`, `OperatorService`, `DispatchService`) depend only on a `RealtimeEventPublisher` interface—never on `WebSocketSession`, Jackson, or `WsSessionRegistry`. Dispatch and scheduling executors live unconditionally in `com.edos.common` so restarting with `app.ws.enabled=false` wires a no-op `RealtimeEventPublisher` without breaking Spring startup.

* **`SecurityConfig` & `JwtAuthFilter` (Modified):**
  * `/ws` stays protected inside `SecurityFilterChain` (no `permitAll()` bypass).
  * `JwtAuthFilter` reads `Authorization: Bearer <jwt>` first; **only** when `"/ws".equals(request.getServletPath())` and that header is absent does it fall back to `request.getParameter("token")`. Invalid or expired tokens clear the context and return HTTP `401` before any WebSocket session is allocated, recording a categorized rejection metric (`missing_token`, `expired_jwt`, `invalid_jwt`) without logging raw query strings or tokens.
  * Adds `.cors(...)` configuration in `SecurityConfig` driven by a single env-configurable property `app.cors.allowed-origin-patterns` (`CORS_ALLOWED_ORIGINS`, defaulting to `*` with `allowCredentials(false)` for LAN/dev) so M3's browser REST hydration succeeds.
  * Explicitly permits `/actuator/health` for liveness checks and restricts `/actuator/**` (including `/actuator/metrics`) to `Roles.ADMIN`.
* **`WebSocketConfig` (`com.edos.realtime`) & `AsyncConfig` (`com.edos.common`):**
  * `AsyncConfig` (`com.edos.common`, unconditional) defines `dispatchDrainExecutor` (`app.dispatch.worker-threads=3`) so `DispatchService` works even when `app.ws.enabled=false`. Multi-thread scheduling uses Spring Boot's native `spring.task.scheduling.pool.size=4` property directly.
  * All `com.edos.realtime` components (`WebSocketConfig`, `WsSessionRegistry`, `AdminLocationBatcher`, `OperatorRecoveryQuery`, `EdosWebSocketHandler`, `WsRealtimeEventPublisher`) are gated on `@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)` so restarting with `WS_ENABLED=false` boots cleanly with `NoOpRealtimeEventPublisher` and zero active WebSocket scheduled tasks.
  * `WebSocketConfig` registers `EdosWebSocketHandler` on `/ws` with `.setAllowedOriginPatterns(...)` bound to `app.cors.allowed-origin-patterns` (`CORS_ALLOWED_ORIGINS`), caps inbound buffers (`4096` bytes), and defines `adminOutboundExecutor` (`1` thread), `operatorHydrationExecutor` (`8` threads, queue capacity `2048`), and a lightweight `pingExecutor` (`4` threads) for 25 s RFC 6455 Ping sweeps.
* **`ManagedSession` & `WsSessionRegistry` (`com.edos.realtime`):**
  * Eliminates shared blocking sender threads (`ConcurrentWebSocketSessionDecorator` blocks single-threaded callers for up to Tomcat's 20 s blocking write timeout without firing `sendTimeLimit`). Instead, each `ManagedSession` owns a bounded FIFO mailbox (`ArrayBlockingQueue<TextMessage>`: `64` frames for Operator/Citizen, `256` frames for Admin) holding pre-serialized text frames, plus `lastLiveAssignmentId` and `lastPongAt`.
  * All fan-out performs non-blocking `O(1)` `mailbox.offer(frame)`. Each session drains its own mailbox independently through Tomcat's JSR-356 `RemoteEndpoint.Async` (`asyncRemote.setSendTimeout`: `2000 ms` Operator/Citizen, `5000 ms` Admin) using an iterative trampoline loop (`AtomicBoolean sending` + `SendHandler` callback) so synchronous Tomcat `onResult` callbacks cannot cause `StackOverflowError`. On mailbox overflow (`offer() == false`) or `SendHandler` timeout/failure, the server attempts to close that session with `4002` and unregisters it—zero head-of-line blocking across sessions or schedulers.
  * Because Jakarta WebSocket's `RemoteEndpoint.sendPing(ByteBuffer)` is synchronous with no `SendHandler` overload, each native session configures Tomcat's `org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT` (`2000L`/`5000L`), and the 25 s heartbeat sweep dispatches `sendPing` onto `pingExecutor` (synchronized per session and never invoked from `SendHandler` or the scheduler thread), closing sessions with no Pong for `> 60 s`.
  * Stores sessions by role:
    * `operatorSessions`: `ConcurrentHashMap<Long, ManagedSession>` (1:1 per `operatorId`). Replacing an existing session closes the superseded socket asynchronously with custom close code `4001`. Removal in `afterConnectionClosed` uses identity-checked CAS (`operatorSessions.remove(operatorId, closingSession)`) so closing a superseded socket can never evict the new session.
    * `adminSessions`: `Set<ManagedSession>` (backed by `ConcurrentHashMap.newKeySet()`), capped at `app.ws.max-admin-sessions` (default `20`; sessions beyond the cap are closed with `1013 Try Again Later`).
    * `citizenSessions`: `ConcurrentHashMap<Long, ManagedSession>` (1:1 latest-connection-wins per `citizenId`, closing superseded sessions with `4001`, matching Operators). When M5 skips Citizen WebSockets, lookup is a single `O(1)` null check with no JSON serialization or `TextMessage` allocation.
* **`EdosWebSocketHandler` (`com.edos.realtime`):**
  * Extracts `AuthUser` with an `instanceof` guard on `session.getPrincipal()` and stores the `ManagedSession` reference in `session.getAttributes()` for subsequent `handlePongMessage`/`afterConnectionClosed` lookups.
  * `afterConnectionEstablished`: registers the `ManagedSession` **first** (register-first invariant), immediately enqueues the `connected` welcome envelope onto that session's mailbox (guaranteeing `connected` precedes any recovery frame), and if `role == OPERATOR`, submits an async recovery task to `operatorHydrationExecutor` calling `OperatorRecoveryQuery` (closing the connecting session with `1013 Try Again Later` if the 2048-entry queue rejects the task).
  * `handleTextMessage`: ignores unexpected client text frames (logs at `DEBUG`).
  * `handlePongMessage`: updates `lastPongAt`.
  * `afterConnectionClosed` / `handleTransportError`: runs identity-checked cleanup and logs close code/reason.
  * Implements `SmartLifecycle` (stopping in `DEFAULT_PHASE`, before Spring Boot 3.4's `WebServerGracefulShutdownLifecycle`) to close all active sessions with `CloseStatus.GOING_AWAY (1001)` before Tomcat tears down the connector.
* **`OperatorRecoveryQuery` (`com.edos.realtime`):**
  * Read-only component injecting `JdbcTemplate` directly (never `OperatorService`, avoiding circular dependencies).
  * Queries `assignments a JOIN incidents i ON i.incident_id = a.incident_id WHERE a.active_operator_id = ?`.
  * Uses `UNIQUE KEY uq_active_operator (active_operator_id)` for a single-row index lookup and builds the same self-contained `assignment_pushed` payload (including `status`: `ASSIGNED` or `ARRIVED`, `arrivedAt`, `lat`, `lon`, `severity`, `description`, and `dispatchDistanceM: null` because original dispatch distance is not persisted in `assignments`). Drops any hydrated row whose `assignmentId` is older than `ManagedSession.lastLiveAssignmentId`.
* **`AdminLocationBatcher` (`com.edos.realtime`):**
  * `record(operatorId, lat, lon, updatedAt, dutyStatus)` immediately returns if `!wsSessionRegistry.hasAdmins()` or if `dutyStatus == OFF_DUTY` (no recording or flushing during headless M4/M5 runs and prevents off-duty pings from re-entering the buffer).
  * Stores only `(operatorId, lat, lon, updatedAt)`—never `dutyStatus`—in `ConcurrentHashMap<Long, OperatorLocationEntry>`.
  * `evict(operatorId)` removes the operator entry on `goOffDuty()`. Both `evict()` (bundled with `OFF_DUTY` emission) and the periodic `500 ms` `flush()` execute on the single-threaded `adminOutboundExecutor` so a delayed batch can never overtake `OFF_DUTY` and re-emit coordinates for an off-duty unit.
  * Each flush drains changed keys per key (`dirtyMap.keySet()` -> `dirtyMap.remove(opId)`), serializes the batch **once** into a `TextMessage`, and performs non-blocking `mailbox.offer(frame)` to all Admin sessions.
* **`DispatchService` (Modified to Async Coalescing Drainer):**
  * Exposes non-blocking `signalDispatch(String trigger)` using an atomic work-pending flag with a double-checked post-decrement re-check so wakeups arriving as the last worker exits are never lost.
  * Runs on `dispatchDrainExecutor` (`app.dispatch.worker-threads=3`), looping `CALL sp_dispatch_next()` until 0 rows return, retrying once on `TransientDataAccessException`. On post-retry lock contention or pool timeout, yields that worker slot (`break`) when `activeWorkers > 1` (keeping `pendingSignal` armed), or sleeps `100 ms` when it is the last active worker; wraps loop iterations in `try/catch/finally` so exceptions never leak worker slots.
  * For every committed assignment row returned by `sp_dispatch_next()` (which now includes `i.citizen_id`), invokes `realtimeEventPublisher.publishAssignmentDispatched(...)`.
  * `@Scheduled(fixedDelayString = "${app.dispatch.fallback-ms:2000}")` calls `signalDispatch("fallback_sweep")` to retry dispatch after transient lock contention.

### 3. Single-Emitter Ownership & Ordering Guarantees

Primary mutations emit their own events **after DB commit and before calling `signalDispatch()`** to prevent self-triggered out-of-order emission on the common path. Because active background drain workers can still claim a committed row before the HTTP thread enqueues its event onto `adminOutboundExecutor`, ordering is enforced deterministically in two layers:

1. **Incidents (monotonic):** M3 applies monotonic status rank (`PENDING < ASSIGNED < ARRIVED < RESOLVED`), merging late-arriving `incident_created` metadata (`description`, `createdAt`) without downgrading an already-`ASSIGNED` incident. `IncidentService.report()` passes an explicit UTC `Instant` (truncated to milliseconds) into `INSERT INTO incidents (..., created_at)` and constructs `IncidentCreatedPayload` / `IncidentResponse` directly without a post-commit `SELECT`.
2. **Operators (cyclic `AVAILABLE <-> ON_MISSION`):** Every operator transition carries a MySQL `DATETIME(3)` timestamp captured **before `COMMIT`** (adding `v_updated_at = CURRENT_TIMESTAMP(3)` before `COMMIT` in `sp_go_off_duty`). The single-threaded Admin coordinator tracks the last emitted `(timestamp, dutyStatus)` per `operatorId`, dropping any late `operator_status_changed` with a strictly older timestamp (`<`) and applying a deterministic same-millisecond tie-break (`==`): `ON_MISSION` supersedes `AVAILABLE` (a mission cannot arrive and resolve in `< 1 ms`), and `OFF_DUTY` supersedes `AVAILABLE`. It also serializes `OFF_DUTY` + `evict()` against `AdminLocationBatcher.flush()`.

| Trigger | Emitter | Timing | Events Emitted & Recipients |
| --- | --- | --- | --- |
| `POST /api/incidents` | `IncidentService.report` | After `INSERT`, **before** `signalDispatch` | `incident_created` -> `ADMIN` |
| `POST /api/operators/duty/on` | `OperatorService.goOnDuty` | After `sp_go_on_duty` (reading SP result directly), **before** `signalDispatch` | `operator_status_changed (AVAILABLE)` with `lat`/`lon` -> `ADMIN` |
| `POST /api/operators/duty/off` | `OperatorService.goOffDuty` | After `sp_go_off_duty` | `AdminLocationBatcher.evict(opId)` + `operator_status_changed (OFF_DUTY)` (`lat`/`lon: null`) -> `ADMIN` |
| `PUT /api/operators/location` | `OperatorService.updateLocation` | After DB upsert (if not `OFF_DUTY`) | `AdminLocationBatcher.record(opId, lat, lon, updatedAt)` -> batched to `ADMIN` |
| `sp_dispatch_next()` match | `DispatchService` drain worker | After SP returns row | `assignment_pushed` -> target `OPERATOR`; `incident_updated (ASSIGNED)` -> `ADMIN` + owner `CITIZEN`; `operator_status_changed (ON_MISSION)` (`lat`/`lon: null`) -> `ADMIN` |
| `POST /api/operators/assignments/{id}/arrive` | `OperatorService.markArrived` | After `sp_mark_arrived` | `incident_updated (ARRIVED)` -> `ADMIN` + owner `CITIZEN` |
| `POST /api/operators/assignments/{id}/resolve` | `OperatorService.markResolved` | After `sp_mark_resolved`, **before** `signalDispatch` | `incident_updated (RESOLVED)` -> `ADMIN` + owner `CITIZEN`; `operator_status_changed (AVAILABLE)` (`lat`/`lon: null`) -> `ADMIN` |
| Operator WS connect/reconnect | `EdosWebSocketHandler` -> `OperatorRecoveryQuery` | After registering session & enqueuing `connected` | `assignment_pushed` (with live `status`, `arrivedAt`, `dispatchDistanceM: null`) -> connecting `OPERATOR` (if active row exists) |

### 4. Day 1 WebSocket Wire Contract

All WebSocket payloads standardize on `camelCase` JSON keys, `lat`/`lon` coordinates (replacing Phase 1's mixed `lat`/`lon` and `latitude`/`longitude` field names), ISO-8601 UTC timestamps, and `snake_case` event `type` names. *(Mapping from placeholder names in `phase_2_task_split_dependencies.md`: `assignment_pushed` -> `assignment_pushed`; `location_update` -> `operator_locations_batch`; `map_state_update` -> `incident_created`, `incident_updated`, `operator_status_changed`.)*

#### Connection URL & Envelope

* **URL:** `ws://<host>:8080/ws`
  * Browser clients (M3): `ws://<host>:8080/ws?token=<jwt>`
  * Native / Python clients (M2, M4): `Authorization: Bearer <jwt>` handshake header (or `?token=<jwt>`).
* **Envelope Schema:**
  ```json
  {
    "v": 1,
    "type": "assignment_pushed",
    "timestamp": "2026-12-19T20:15:00.123Z",
    "data": { }
  }
  ```

#### Event Catalog

| `type` | Recipients | `data` Fields |
| --- | --- | --- |
| `connected` | Connecting client | `userId`, `role` |
| `assignment_pushed` | Target `OPERATOR` | `assignmentId`, `incidentId`, `operatorId`, `status` (`"ASSIGNED"` \| `"ARRIVED"`), `severity`, `description`, `lat`, `lon`, `assignedAt`, `arrivedAt` (nullable), `dispatchDistanceM` (nullable; `null` on reconnect) |
| `incident_created` | All `ADMIN`s | `incidentId`, `citizenId`, `lat`, `lon`, `severity`, `description`, `status` (`"PENDING"`), `createdAt` |
| `incident_updated` | All `ADMIN`s + owner `CITIZEN` | `incidentId`, `citizenId`, `status` (`"ASSIGNED"` \| `"ARRIVED"` \| `"RESOLVED"`), `operatorId`, `assignedAt`, `arrivedAt` (nullable), `resolvedAt` (nullable), `lat`, `lon`, `severity` |
| `operator_status_changed` | All `ADMIN`s | `operatorId`, `dutyStatus` (`"OFF_DUTY"` \| `"AVAILABLE"` \| `"ON_MISSION"`), `lat` (nullable — preserve last-known coords when `null`), `lon` (nullable), `activeIncidentId` (nullable), `updatedAt` |
| `operator_locations_batch` | All `ADMIN`s (500–1,000 ms tick, omitted when empty) | `updates`: array of `{ "operatorId", "lat", "lon", "updatedAt" }` |

#### Status Codes & Client Reconnect Behavior

| Code | Meaning | Required Client Action |
| --- | --- | --- |
| HTTP `401` | Missing, invalid, or expired JWT on handshake | Do not tight-loop reconnect; re-authenticate via `/api/auth/login`. (Browsers and React Native surface `1006` on handshake rejection and must verify token validity before retrying.) |
| WS `4001` | Operator or Citizen session superseded by a newer connection | **Stop auto-reconnect** to prevent kick loops. |
| WS `4002` (or `1006`) | Slow consumer (mailbox overflow or async send timeout; wedged TCP drops may surface as `1006`) | Reconnect with jittered exponential backoff and re-hydrate via REST. |
| WS `1001` / `1013` | Server graceful shutdown (`1001`) or Admin session cap reached (`1013`) | Reconnect with jittered exponential backoff and re-hydrate. |

* **M2 (Operator) & M4 (Python Operator Simulator):** Connect `/ws` before `POST /api/operators/duty/on`. Treat `assignment_pushed` as idempotent by `assignmentId`. M4 must run a dedicated background coroutine reading `/ws` continuously into an `asyncio.Queue` (deduplicated by `assignmentId`), because `POST /api/operators/assignments/{id}/resolve` wakes the dispatch drainer and the next `assignment_pushed` can arrive before the HTTP resolve response finishes returning.
* **M3 (Admin Web Map):** Connect `/ws` first, buffer incoming frames, hydrate via `GET /api/admin/operators` and `GET /api/admin/incidents?limit=5000` (assuming a clean DB per benchmark tier, or filtering active statuses so historical rows do not trigger Phase 1's 5,000-row cap), then apply buffered events using monotonic incident status order (`PENDING < ASSIGNED < ARRIVED < RESOLVED`), preserving last-known coordinates when `operator_status_changed` has `null` `lat`/`lon`, and ignoring `operator_locations_batch` entries for `OFF_DUTY` units.
* **M2 (Citizen) & M5 (Citizen Load Script):** M2 connects `/ws` (opt-in) and hydrates via `GET /api/incidents/mine`. M5 does **not** connect `/ws` and only sends `POST /api/incidents`.

### 5. Database & Stored Procedure Changes

* **Additive incident-metadata & timestamp projections:**
  * `sp_dispatch_next`: add `i.citizen_id` to the final `SELECT`.
  * `sp_mark_arrived` and `sp_mark_resolved`: add `i.citizen_id, i.severity, ST_Latitude(i.location) AS incident_lat, ST_Longitude(i.location) AS incident_lng` to the final `SELECT`.
  * `sp_go_off_duty`: capture `SET v_updated_at = CURRENT_TIMESTAMP(3);` inside the transaction **before `COMMIT`** and append `v_updated_at AS updated_at` to the final `SELECT` so all operator status transitions share MySQL's `DATETIME(3)` clock without post-commit clock skew.
  * All procedures already join the required tables, adding zero extra SQL queries and preserving every existing Phase 1 column name.
* **Expand-first migration safety:** Update `migrations/002_procedures.sql` (already idempotent via `DROP PROCEDURE IF EXISTS`) and apply during a brief drain/init step before booting the Phase 2 JAR. Phase 1 REST DTOs (`AssignmentResponse`, `IncidentResponse`, `OperatorDutyResponse`, `OperatorResponse`) remain unchanged; `citizenId` stays inside internal service/SP records.
* **Indexed recovery query:** `OperatorRecoveryQuery` queries `WHERE a.active_operator_id = ?`, using `UNIQUE KEY uq_active_operator (active_operator_id)` from `migrations/001_initial_schema.sql`.

## Alternatives Considered

### Alternative A: STOMP over WebSockets (with or without SockJS)

* **Pros:** Built-in Spring `@MessageMapping` / `SimpMessagingTemplate` abstractions, topic routing (`/topic/admin`), user queues (`/user/queue/assignments`), and automatic thread-safe outbound channel handling without writing a custom session registry.
* **Cons:** Forces every consumer to integrate a STOMP client library. Standard Python STOMP libraries (such as `stomp.py`) are blocking/threaded rather than `asyncio`-native, requiring thread-pool wrappers or blocking the event loop in M4's 500–1,000 coroutine simulator. In React Native (M2), `@stomp/stompjs` under Hermes frequently requires `TextEncoder`/`TextDecoder` polyfills. Enabling SockJS adds extra HTTP `/info` pre-flight probes during 1,000-operator Spike startup.
* **Reason for Rejection:** Rejected by author: the server has only three fixed consumer roles and no dynamic pub/sub topics, so STOMP adds client-library risk and handshake overhead on the `M1 -> M4 -> M5` critical path without addressing any requirement in scope.

### Alternative B: Inbound WebSocket Frames for Operator Location Updates

* **Pros:** Eliminates repeated HTTP headers and per-request JWT signature verification across 200–500 GPS pings/second under Stress and Spike tiers.
* **Cons:** Forces maintaining two write paths (since `PUT /api/operators/location` remains required for Phase 1 parity and M2's parallel REST build), risks blocking Tomcat WebSocket I/O threads on MySQL writes unless offloaded, leaves MySQL spatial write load unchanged, and removes location pings from standard HTTP `avg`/`p95` API latency metrics required by the Phase 2 grading rubric.
* **Reason for Rejection:** Rejected by author: MySQL is the primary bottleneck rather than HTTP keep-alive parsing, and keeping all mutations on REST gives M2, M4, and M5 a single write path and consistent HTTP latency metrics.

### Alternative C: Per-Ping Immediate Location Broadcast to Admin Web Map

* **Pros:** Zero batching delay on operator marker movement and no in-memory dirty map on the server.
* **Cons:** Under Stress and Spike tiers (200–500 location updates/second), pushing individual JSON frames to every Admin browser tab causes UI render thrashing, high per-session serialization CPU, and send-buffer overflow on backgrounded or slow browser tabs.
* **Reason for Rejection:** Rejected by author: coalescing coordinate updates into 500–1,000 ms coordinate-only batches (while keeping incident and duty state transitions unbatched) protects browser stability and server memory with a 500–1,000 ms display delay.

### Alternative D: First-Frame JSON Authentication (`{"type": "auth", "token": "..."}`)

* **Pros:** Keeps JWTs out of WebSocket upgrade URLs, eliminating query-string log exposure across reverse proxies.
* **Cons:** Forces the server to accept and hold unauthenticated sockets open with per-connection auth timeout timers, adds a pre-auth state machine vulnerable to connect-burst memory pressure at 1,000 operators, and requires an extra handshake round-trip across M2, M3, and M4.
* **Reason for Rejection:** Rejected by author: handshake authentication via `JwtAuthFilter` (reading `Authorization: Bearer` for native/Python clients and `?token=<jwt>` strictly on `/ws` for browsers) rejects invalid clients with HTTP 401 before allocating any WebSocket session and keeps query strings out of Machine 1 Tomcat/application logs.

### Alternative E: Custom `WsAuthHandshakeInterceptor` with `permitAll()` on `/ws/**` and Separate Role Paths

* **Pros:** Keeps `JwtAuthFilter` strictly header-only and returns explicit HTTP 403 errors if a client connects to the wrong role path (`/ws/admin`, `/ws/operator`, `/ws/citizen`).
* **Cons:** Punches a `permitAll()` bypass in `SecurityConfig` that depends on the interceptor staying wired, duplicates JWT verification and 401/403 error writing already handled by Spring Security, and forces M2 to manage two separate WebSocket URLs for Citizen and Operator roles.
* **Reason for Rejection:** Rejected by author: reusing `JwtAuthFilter` on a single protected `/ws` endpoint routed by verified `AuthUser.role()` requires less security code, leaves no `permitAll()` hole, and lets M2/M4 use `Authorization: Bearer` headers automatically.

### Alternative F: Keeping Synchronous `sp_dispatch_next()` on HTTP Request Threads

* **Pros:** Preserves Phase 1's HTTP 201 response semantics (`POST /api/incidents` returns `ASSIGNED` when an operator is free) and keeps Phase 1's `scripts/concurrency_proof_api.py` passing without waiting for background drain.
* **Cons:** Under 1,000-incident Spike bursts, up to 200 Tomcat HTTP threads contend simultaneously inside `sp_dispatch_next()` against a 60-connection HikariCP pool, inflating graded REST `p95` latency and causing lock-contention skips that drain at only 0.2/s under the Phase 1 5-second `sweepPending()` timer.
* **Reason for Rejection:** Rejected by author: extracting `sp_dispatch_next()` into a bounded async coalescing drain worker (`1–3` threads) isolates HTTP `p95` latency, eliminates the 0.2/s drain bottleneck, ensures `incident_created` precedes `incident_updated (ASSIGNED)` on the common path, and still exercises concurrent MySQL transactions.

### Alternative G: Startup-Warmed In-Memory Active-Assignment Cache for Operator Reconnect Hydration

* **Pros:** Hydrates reconnecting Operators in `O(1)` memory with zero MySQL queries even during a simultaneous 1,000-operator reconnect storm.
* **Cons:** Silently drifts out of sync whenever MySQL is re-seeded or modified directly during local development, demo-video setup, or direct SQL testing without restarting Spring Boot, and adds cache-invalidation state across dispatch, arrive, and resolve transitions.
* **Reason for Rejection:** Rejected by author: a bounded async lookup (`8` threads, `2048`-entry queue) against `UNIQUE KEY uq_active_operator (active_operator_id)` prevents HikariCP starvation while keeping MySQL as the sole source of truth.

### Alternative H: Client-Only Polling Fallback on Operator Disconnect

* **Pros:** Keeps WebSocket connection setup free of database queries.
* **Cons:** Vulnerable to startup races (calling `duty/on` before the WebSocket connects) and mid-run network drops stranding an operator `ON_MISSION` indefinitely, stalling the 7–8 minute incident drain benchmark if M2 or M4 misses a reconnect hook.
* **Reason for Rejection:** Rejected by author: register-first server-side reconnect hydration recovers active assignments on connect and reconnect across both startup races and transient drops.

### Alternative I: Dropping Citizen WebSockets in Favor of M2 REST Polling

* **Pros:** Avoids editing the three Phase 1 stored procedures (`sp_dispatch_next`, `sp_mark_arrived`, `sp_mark_resolved`) and removes the Citizen session map.
* **Cons:** Adds 3–5 second polling lag and timer lifecycle code to M2's Citizen screen during the live demo video.
* **Reason for Rejection:** Rejected by author: with a single `/ws` endpoint and stored procedures that already `JOIN incidents`, adding `i.citizen_id` adds no extra SQL queries, skips serialization and socket writes when M5 opens no Citizen WebSockets, and gives M2 server-pushed status transitions without polling delay.

### Alternative J: Admin Initial Full-State WebSocket Snapshot & Custom JSON `ping`/`pong` Heartbeats

* **Pros:** Avoids REST hydration calls on Admin connect and makes heartbeats visible as JSON text frames.
* **Cons:** Serializing 1,000 operators and 5,000 incidents into one initial WebSocket frame risks buffer overflow and duplicates `AdminController` endpoints; custom JSON heartbeats add timer boilerplate to M2, M3, and M4.
* **Reason for Rejection:** REST hydration (`GET /api/admin/operators` + `GET /api/admin/incidents?limit=5000`) with buffered WS deltas avoids oversized frames, and server-initiated RFC 6455 `PingMessage` control frames are answered automatically by all target clients with zero client code.

--------------------------------------------------------------------------------

## Non-Functional Requirements

### Security & Privacy

* **Authentication & Token Hygiene:** All `/ws` handshakes require a valid Phase 1 JWT signed with `app.jwt.secret`. `JwtAuthFilter` accepts `?token=<jwt>` **only** on exact path `/ws` when `Authorization: Bearer` is absent; all `/api/**` routes remain header-only. Tomcat access logging stays disabled (or excludes `%q`), and application logs and exception handlers must never print raw query strings or JWT values.
* **Role Isolation, Actuator Access & CORS:** `EdosWebSocketHandler` routes sessions strictly by verified `AuthUser.role()`. Citizens never receive operator coordinates or other citizens' incidents; Operators receive only their own `assignment_pushed` events. `/actuator/health` is permitted for liveness checks while `/actuator/**` (including `/actuator/metrics`) is restricted to `Roles.ADMIN`. CORS and WebSocket `allowedOriginPatterns` share `app.cors.allowed-origin-patterns` (`CORS_ALLOWED_ORIGINS`, defaulting to `*` with `allowCredentials(false)` for LAN testing).
* **Inbound Abuse Protection:** Inbound text/binary WebSocket frame buffers are capped at `4 KB`, and unexpected client frames are ignored rather than processed.

### Performance, Latency & Resource Limits (Machine 1)

* **REST Latency Isolation:** No JSON serialization, session iteration, or socket write executes on Tomcat HTTP request threads. `DispatchService` drains asynchronously on `1–3` threads so `POST /api/incidents`, `POST /api/operators/duty/on`, and `POST /api/operators/assignments/{id}/resolve` commit and return without waiting on `sp_dispatch_next()` or WebSocket I/O.
* **Slow-Consumer Bounding:** Each `ManagedSession` bounds its own FIFO mailbox (`64` frames Operator/Citizen, `256` frames Admin) and sets JSR-356 `RemoteEndpoint.Async` send timeouts (`2000 ms` Operator/Citizen, `5000 ms` Admin), closing stalled sessions (`4002`, or `1006` on wedged TCP drops) without blocking healthy clients or schedulers.
* **Host & Tomcat Limits:** Machine 1 runs with `ulimit -n >= 16384` (for 1,000+ WS connections + 60 HikariCP sockets + REST keep-alives), `server.tomcat.max-connections=4096`, `server.tomcat.accept-count=1000`, `server.shutdown=graceful`, and explicit JVM/MySQL RAM partitioning in Machine 1's deployment environment.
* **Observability:** Add `spring-boot-starter-actuator` (`/actuator/health` and `/actuator/metrics`) exposing built-in HikariCP/Tomcat metrics plus lightweight WebSocket/dispatch gauges and counters (`ws.sessions.active{role}` with strong-reference fixed-role gauges, `ws.handshake.rejected.total{reason}`, `ws.push.total{type,role,outcome}`, `ws.sessions.evicted.total`, `ws.sessions.slow_consumer_closed.total`, `ws.hydration.assignment_pushed.total`, `ws.admin.location_batch.size`, `dispatch.attempts.total{trigger,outcome}`).

### Rollout & Rollback

* **Expand-First SQL Migration:** Re-apply idempotent `migrations/002_procedures.sql` before starting the Phase 2 JAR. Because all Phase 1 column names and REST DTOs remain unchanged, rolling back the application JAR to Phase 1 works safely without rolling back MySQL.
* **Feature Toggle & `.env` Compatibility:** Every new property in `application.properties` has an explicit backward-compatible default so unmodified Phase 1 `.env` files boot without errors. Restarting with `WS_ENABLED=false` (`app.ws.enabled=false`) disables `/ws` registration and wires a no-op `RealtimeEventPublisher`, keeping REST-only operation while retaining async background dispatch.
* **Graceful Shutdown:** On shutdown, `EdosWebSocketHandler` closes all active sessions with `1001 Going Away` so clients reconnect with jittered backoff and re-hydrate.

## Risks & Mitigations

* **1,000-Operator Reconnect Storm Against HikariCP (`60` connections):** Simultaneous connect hydration can queue up during Spike startup or after a restart. *Mitigation:* Bound `operatorHydrationExecutor` to `8` threads with a `2048`-entry queue, close the connecting session with `1013 Try Again Later` on overflow rather than blocking Tomcat I/O threads, and require client-side jittered exponential backoff.
* **Heartbeat Pings Blocking Scheduler Threads:** Jakarta WebSocket's `RemoteEndpoint.sendPing(ByteBuffer)` is synchronous and can block on wedged sockets. *Mitigation:* Set Tomcat's `org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT` (`2000L`/`5000L`) on each native session and dispatch the 25 s Ping sweep onto dedicated `pingExecutor` (`4` threads, synchronized per session) so `AdminLocationBatcher` and fallback dispatch schedulers are never blocked.
* **Dispatch Coalescing Lost Wakeup & Multi-Worker Filesort Contention:** A signal arriving as the last drain worker exits can stall until the 2 s fallback sweep; running too many concurrent workers multiplies `sp_dispatch_next()` `v_offset` filesorts. *Mitigation:* Use a double-checked post-decrement re-check of the work-pending flag, default `app.dispatch.worker-threads=3` (configurable `1–3`), and on repeated lock contention yield the worker slot when `activeWorkers > 1` or sleep `100 ms` when it is the last active worker.
* **Phase 1 `scripts/concurrency_proof_api.py` Timing Assumption:** Because `POST /api/incidents` returns `PENDING` before async dispatch finishes, immediate post-burst `SELECT COUNT(*) FROM assignments` can undercount mid-drain. *Mitigation:* Update `scripts/concurrency_proof_api.py` to poll for drain completion (up to 5 s) before running `scripts/verify_no_double_assignments.sql`.
* **24-Hour Admin JWT in Browser `?token=` URLs:** Query-string JWTs remain valid for 24 h (`JWT_EXPIRATION_MS=86400000`) if exposed in browser history or external proxies. *Mitigation:* Accepted for Phase 2 LAN-only deployment with Tomcat access-log query logging disabled and app log redaction; native/Python clients use `Authorization: Bearer` headers; single-use WS tickets are tracked under Future Improvements.
* **Location Write DB Query Amplification (up to 1,000 QPS):** `OperatorService.updateLocation()` runs two DB queries per ping (UPSERT + `SELECT_DUTY_SQL`). *Mitigation:* Preserve write-through persistence for M1's baseline so M5 gets clean before/after tuning measurements, and track removing the redundant `SELECT` as a primary M5 optimization lever.

## Additional Resources

* [Phase 1 Design Notes](../phase_1_design_notes.md)
* [Phase 1 Decision Log](../decision_log.md)
* [Phase 1 Schema](../../migrations/001_initial_schema.sql) and [Stored Procedures](../../migrations/002_procedures.sql)
* [Brainstorm Concepts Brief](../../concepts_brief.md)

## Future Improvements

* **Short-Lived Single-Use WebSocket Tickets:** Replace `?token=<jwt>` for browser clients with a `POST /api/auth/ws-ticket` endpoint issuing single-use 30-second opaque tickets so JWTs never appear in browser WebSocket URLs even behind third-party reverse proxies.
* **Eliminating Redundant Post-UPSERT `SELECT` on `PUT /api/operators/location`:** Coordinate with M5 during Stress/Spike tuning to measure whether removing the second `SELECT_DUTY_SQL` query inside `OperatorService.updateLocation()` (cutting location DB queries from up to 1,000 QPS to 500 QPS) improves `p95` latency.
* **Multi-Instance Horizontal Scaling:** Swap the in-memory `RealtimeEventPublisher` adapter for a Redis Pub/Sub or Kafka-backed publisher and externalize session registry and location-batcher state if EDOS ever scales beyond Machine 1.

--------------------------------------------------------------------------------

## Detailed Implementation Plan

Work is organized into four incremental phases. Each phase leaves the repository compiling and passing automated tests before the next phase starts.

### Phase 1: Build, Configuration, Stored Procedures, Security & CORS

#### 1. `pom.xml` (Modify)
* **Type / Scope:** Build Configuration (Maven)
* **Rationale:** Add raw WebSocket support and Actuator/Micrometer runtime metrics.
* **Proposed Changes:**
  * Add `org.springframework.boot:spring-boot-starter-websocket` (managed by Spring Boot 3.4.3 parent).
  * Add `org.springframework.boot:spring-boot-starter-actuator` (includes Micrometer and `/actuator/health`, `/actuator/metrics`).
  * Add `<test.excludedGroups>mysql-integration</test.excludedGroups>` in `<properties>` and `<excludedGroups>${test.excludedGroups}</excludedGroups>` inside `maven-surefire-plugin` so plain `mvn test` stays DB-free while `-Dgroups=mysql-integration -Dtest.excludedGroups=` runs live MySQL tests.

#### 2. `src/main/resources/application.properties` and `.env.example` (Modify)
* **Type / Scope:** Application Configuration & Environment Template
* **Rationale:** Configure Machine 1 Tomcat limits, graceful shutdown, multi-thread Spring scheduling, CORS/WebSocket origin defaults, dispatch worker sizing, and Actuator exposure while keeping backward-compatible defaults so unmodified Phase 1 `.env` files boot without error.
* **Proposed Changes:**
  * Tomcat, scheduling, and shutdown settings: `server.shutdown=graceful`, `spring.lifecycle.timeout-per-shutdown-phase=15s`, `spring.task.scheduling.pool.size=4`, `server.tomcat.max-connections=${TOMCAT_MAX_CONNECTIONS:4096}`, `server.tomcat.accept-count=${TOMCAT_ACCEPT_COUNT:1000}`, `server.tomcat.accesslog.enabled=false`.
  * CORS and WebSocket operational properties (permissive LAN/development defaults):
    * `app.ws.enabled=${WS_ENABLED:true}`
    * `app.cors.allowed-origin-patterns=${CORS_ALLOWED_ORIGINS:*}` (shared by both CORS and WebSocket `allowedOriginPatterns`, bound as comma-separated `List<String>`)
    * `app.ws.admin-location-batch-ms=${WS_ADMIN_BATCH_MS:500}`
    * `app.ws.ping-interval-ms=${WS_PING_INTERVAL_MS:25000}`
    * `app.ws.pong-timeout-ms=${WS_PONG_TIMEOUT_MS:60000}`
    * `app.ws.max-admin-sessions=${WS_MAX_ADMIN_SESSIONS:20}`
    * `app.ws.operator-send-timeout-ms=2000`, `app.ws.operator-mailbox-capacity=64`
    * `app.ws.admin-send-timeout-ms=5000`, `app.ws.admin-mailbox-capacity=256`
    * `app.ws.hydration-threads=8`, `app.ws.hydration-queue-capacity=2048`
  * Dispatch drainer properties: `app.dispatch.worker-threads=${DISPATCH_WORKERS:3}`, `app.dispatch.fallback-ms=${DISPATCH_FALLBACK_MS:2000}`.
  * Actuator & HikariCP settings: `management.endpoints.web.exposure.include=health,metrics`, and `spring.datasource.hikari.leak-detection-threshold=${DB_LEAK_DETECTION_MS:0}` (disabled by default).
  * Document optional Phase 2 override variables as commented entries in `.env.example`.

#### 3. `migrations/002_procedures.sql` (Modify)
* **Type / Scope:** MySQL Stored Procedures (Canonical Idempotent Script)
* **Rationale:** `migrations/002_procedures.sql` already runs `DROP PROCEDURE IF EXISTS` before every procedure and can be re-applied directly to an existing Phase 1 database without touching tables or data. Updating it in place avoids dual-file drift.
* **Proposed Changes:**
  * `sp_dispatch_next`: append `i.citizen_id` to the final `SELECT` projection (keeping all Phase 1 column names intact).
  * `sp_mark_arrived`: append `i.citizen_id`, `i.severity`, `ST_Latitude(i.location) AS incident_lat`, `ST_Longitude(i.location) AS incident_lng` to the final `SELECT`.
  * `sp_mark_resolved`: append `i.citizen_id`, `i.severity`, `ST_Latitude(i.location) AS incident_lat`, `ST_Longitude(i.location) AS incident_lng` to the final `SELECT`.
  * `sp_go_off_duty`: declare `v_updated_at DATETIME(3)`, execute `SET v_updated_at = CURRENT_TIMESTAMP(3);` inside the transaction **before `COMMIT`**, and append `v_updated_at AS updated_at` to the final `SELECT`.

#### 4. `src/main/java/com/edos/common/constants/ApiRoutes.java` and `src/main/java/com/edos/common/constants/SecurityConstants.java` (Modify)
* **Type / Scope:** Shared Route & Security Constants
* **Rationale:** Centralize WebSocket and Actuator paths and the token parameter name.
* **Proposed Changes:**
  * Add `WS_ENDPOINT = "/ws"`, `ACTUATOR_HEALTH = "/actuator/health"`, and `ACTUATOR_ALL = "/actuator/**"` to `ApiRoutes`.
  * Add `WS_TOKEN_PARAM = "token"` to `SecurityConstants`.

#### 5. `src/main/java/com/edos/security/JwtAuthFilter.java` and `src/main/java/com/edos/security/SecurityConfig.java` (Modify)
* **Type / Scope:** Authentication, CORS, and Endpoint Authorization
* **Rationale:** Keep `/ws` inside `SecurityFilterChain` (no `permitAll()` exemption), allow browser `?token=<jwt>` handshakes strictly on `/ws`, prevent token leakage into logs, categorize `/ws` 401 rejections, enforce `/actuator/**` admin authorization, and enable CORS for the Admin web map.
* **Proposed Changes:**
  * `JwtAuthFilter`:
    * Inject `JwtService` and `MeterRegistry`.
    * Read `Authorization` header first. If present and starts with `Bearer `, verify it; if present with a non-Bearer scheme on `/ws`, reject without falling back to `?token=` (increment `ws.handshake.rejected.total{reason="invalid_jwt"}`).
    * **Only** when `ApiRoutes.WS_ENDPOINT.equals(request.getServletPath())` and no `Authorization` header is present, read `request.getParameter(SecurityConstants.WS_TOKEN_PARAM)`. If missing or blank on `/ws`, increment `ws.handshake.rejected.total{reason="missing_token"}` and log a `WARN` with remote address and reason only (never raw query strings or tokens).
    * Catch `com.auth0.jwt.exceptions.TokenExpiredException` before `JWTVerificationException` to increment `ws.handshake.rejected.total{reason="expired_jwt"}` vs. `reason="invalid_jwt"` on `/ws`.
  * `SecurityConfig`:
    * Enable `.cors(Customizer.withDefaults())` and declare a `CorsConfigurationSource` bean binding comma-separated `app.cors.allowed-origin-patterns`, setting `setAllowCredentials(false)`, allowing `GET`, `POST`, `PUT`, `DELETE`, `OPTIONS`, and `Authorization`/`Content-Type` headers, and registering `source.registerCorsConfiguration("/**", config)`.
    * Register `.requestMatchers(ApiRoutes.ACTUATOR_HEALTH).permitAll()` **before** `.requestMatchers(ApiRoutes.ACTUATOR_ALL).hasRole(Roles.ADMIN)`.
    * Keep `/ws` covered by `.anyRequest().authenticated()` so any authenticated user (`CITIZEN`, `OPERATOR`, `ADMIN`) can upgrade while unauthenticated requests fail with HTTP `401`.

#### 6. `src/test/java/com/edos/security/JwtAuthFilterTest.java` (Create)
* **Type / Scope:** Unit Tests (Security)
* **Rationale:** Verify `/ws`-only `?token=` isolation, malformed header rejection, and rejection metric tags before writing WebSocket handlers.
* **Proposed Changes:**
  * Use `MockHttpServletRequest` (calling `request.setServletPath("/ws")` explicitly so `getServletPath()` matches `/ws`), `MockHttpServletResponse`, and `new SimpleMeterRegistry()`.
  * Assert: valid `?token=` succeeds on `/ws` and fails on `/api/incidents/mine`; valid `Authorization: Bearer` succeeds on `/ws`; malformed `Authorization` header on `/ws` does not fall back to `?token=`; missing/expired/invalid tokens on `/ws` increment `ws.handshake.rejected.total` with the corresponding `reason` tags.

* **Phase 1 Checkpoint:** Run `mvn test` (all Phase 1 tests + `JwtAuthFilterTest` pass) and apply `migrations/002_procedures.sql` to local MySQL 8 without errors.

---

### Phase 2: Async Coalescing Dispatch Drainer & Transport-Agnostic Domain Hooks

#### 7. `src/main/java/com/edos/common/AsyncConfig.java` (Create)
* **Type / Scope:** Unconditional Concurrency Configuration
* **Rationale:** Keep `dispatchDrainExecutor` unconditional in `com.edos.common` so restarting with `WS_ENABLED=false` boots without `NoSuchBeanDefinitionException`.
* **Proposed Changes:**
  * Unconditional `@Configuration` declaring `dispatchDrainExecutor` (`ThreadPoolTaskExecutor`, core/max pool size bound to `app.dispatch.worker-threads`, thread prefix `edos-dispatch-`, `setWaitForTasksToCompleteOnShutdown(true)`).

#### 8. `src/main/java/com/edos/realtime/RealtimeEventPublisher.java` and `src/main/java/com/edos/realtime/NoOpRealtimeEventPublisher.java` (Create)
* **Type / Scope:** Unidirectional Domain-to-Realtime Interface & Rollback Adapter
* **Rationale:** Keep Phase 1 services independent of WebSockets and allow config-driven rollback on restart via `WS_ENABLED=false`.
* **Proposed Changes:**
  * `RealtimeEventPublisher` interface:
    * `publishIncidentCreated(IncidentCreatedPayload event)`
    * `publishAssignmentDispatched(AssignmentPushedPayload assignment, long citizenId)`
    * `publishIncidentUpdated(IncidentUpdatedPayload event)`
    * `publishOperatorStatusChanged(OperatorStatusChangedPayload event)`
    * `publishOperatorLocation(long operatorId, double lat, double lon, Instant updatedAt, String dutyStatus)`
    * `publishOperatorOffDuty(long operatorId, Instant updatedAt)` (evicts the location buffer and emits `OFF_DUTY` in one Admin-lane task)
  * `NoOpRealtimeEventPublisher`: `@Component`, `@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "false")`; all methods no-op.

#### 9. `src/main/java/com/edos/realtime/contract/` Contract Files (Create)
* **Type / Scope:** Frozen Day 1 Wire Contract Models (created in Phase 2 so `RealtimeEventPublisher` signatures compile)
* **Rationale:** Define immutable Java `record` types and constants with canonical `camelCase` keys and `lat`/`lon` coordinates, matching the 4-field `WsEnvelope`.
* **Proposed Changes (`.java` files):**
  * `src/main/java/com/edos/realtime/contract/WsEnvelope.java`: `record WsEnvelope<T>(int v, String type, Instant timestamp, T data)`
  * `src/main/java/com/edos/realtime/contract/WsEventTypes.java`: constants `CONNECTED`, `ASSIGNMENT_PUSHED`, `INCIDENT_CREATED`, `INCIDENT_UPDATED`, `OPERATOR_STATUS_CHANGED`, `OPERATOR_LOCATIONS_BATCH`
  * `src/main/java/com/edos/realtime/contract/WsCloseCodes.java`: constants `SUPERSEDED (4001)`, `SLOW_CONSUMER (4002)`
  * `src/main/java/com/edos/realtime/contract/ConnectedPayload.java`: `record ConnectedPayload(long userId, String role)`
  * `src/main/java/com/edos/realtime/contract/AssignmentPushedPayload.java`: `record AssignmentPushedPayload(long assignmentId, long incidentId, long operatorId, String status, int severity, String description, double lat, double lon, Instant assignedAt, Instant arrivedAt, Double dispatchDistanceM)`
  * `src/main/java/com/edos/realtime/contract/IncidentCreatedPayload.java`: `record IncidentCreatedPayload(long incidentId, long citizenId, double lat, double lon, int severity, String description, String status, Instant createdAt)`
  * `src/main/java/com/edos/realtime/contract/IncidentUpdatedPayload.java`: `record IncidentUpdatedPayload(long incidentId, long citizenId, String status, Long operatorId, Instant assignedAt, Instant arrivedAt, Instant resolvedAt, double lat, double lon, int severity)`
  * `src/main/java/com/edos/realtime/contract/OperatorStatusChangedPayload.java`: `record OperatorStatusChangedPayload(long operatorId, String dutyStatus, Double lat, Double lon, Long activeIncidentId, Instant updatedAt)`
  * `src/main/java/com/edos/realtime/contract/OperatorLocationItem.java`: `record OperatorLocationItem(long operatorId, double lat, double lon, Instant updatedAt)`
  * `src/main/java/com/edos/realtime/contract/OperatorLocationsBatchPayload.java`: `record OperatorLocationsBatchPayload(List<OperatorLocationItem> updates)`

#### 10. `src/main/java/com/edos/common/DispatchService.java` (Modify)
* **Type / Scope:** Async Coalescing Dispatch Drainer
* **Rationale:** Remove synchronous `sp_dispatch_next()` from HTTP worker threads, drain burst backlogs concurrently via bounded background workers, capture `i.citizen_id`, and act as sole emitter of dispatch-driven events.
* **Proposed Changes:**
  * Replace Lombok `@RequiredArgsConstructor` with an explicit constructor (this repository has no `lombok.config` copying `@Qualifier`/`@Value` onto generated parameters) injecting `JdbcTemplate`, `RealtimeEventPublisher`, `MeterRegistry`, `@Qualifier("dispatchDrainExecutor") Executor`, and `@Value("${app.dispatch.worker-threads:3}") int maxWorkers`.
  * Replace public `dispatchNext()` with non-blocking `signalDispatch(String trigger)` backed by `AtomicBoolean pendingSignal` and `AtomicInteger activeWorkers` (capped at `maxWorkers`), with a double-checked `pendingSignal` re-check after decrementing `activeWorkers` so no wakeup is lost.
  * Package-private `DispatchAttempt dispatchNextOnce(String trigger)` (returning `record DispatchAttempt(DispatchOutcome outcome, DispatchedAssignmentRow row)` with `enum DispatchOutcome { DISPATCHED, EMPTY, CONTENTION, ERROR }`) calls `CALL sp_dispatch_next()` via `jdbc.query(...)`, retries once on `TransientDataAccessException`, maps both `retry_exhausted` and `CannotGetJdbcConnectionException` to `CONTENTION`, and records `dispatch.attempts.total{trigger,outcome}` (`dispatched`, `empty`, `retry_exhausted`, `error`).
  * Drain loop branches on `DispatchOutcome`: on `DISPATCHED`, invokes `realtimeEventPublisher.publishAssignmentDispatched(...)` and continues; on `EMPTY`, exits cleanly; on `CONTENTION`, yields the worker slot (`break`, keeping `pendingSignal` armed and skipping the immediate post-decrement self-resubmit so remaining active workers drain) when `activeWorkers.get() > 1`, or sleeps `100 ms` when last active worker; wraps iteration in `try/catch/finally` so failed iterations never leak worker slots.
  * `@Scheduled(fixedDelayString = "${app.dispatch.fallback-ms:2000}") sweepPending()` invokes `signalDispatch("fallback_sweep")`.

#### 11. `src/main/java/com/edos/citizen/IncidentService.java` and `src/main/java/com/edos/operator/OperatorService.java` (Modify)
* **Type / Scope:** Phase 1 Domain Services
* **Rationale:** Preserve Phase 1 REST DTO schemas while emitting primary events before `signalDispatch()` with consistent millisecond timestamps and zero post-commit read races.
* **Proposed Changes:**
  * `IncidentService`:
    * Inject `RealtimeEventPublisher`.
    * In `report()`: generate `Instant createdAt = Instant.now().truncatedTo(ChronoUnit.MILLIS)` and trim `req.description()`, passing explicit `created_at` (`Timestamp.from(createdAt)`) into `INSERT INTO incidents (citizen_id, location, severity, description, created_at)`.
    * Construct `IncidentResponse` (`status = "PENDING"`, `operatorId = null`) and `IncidentCreatedPayload` directly (removing the post-commit `getById()` read). Emit `publishIncidentCreated(...)`, **then** call `dispatchService.signalDispatch("incident_report")`, and return `IncidentResponse`.
  * `OperatorService`:
    * Inject `RealtimeEventPublisher`.
    * In `goOnDuty()`: map the result set returned directly by `CALL sp_go_on_duty(?, ?, ?)` (removing the redundant second `SELECT_DUTY_SQL`). Emit `publishOperatorStatusChanged(AVAILABLE)` with `lat`/`lon`/`updatedAt` from the SP (do **not** also call `publishOperatorLocation`), **then** call `dispatchService.signalDispatch("operator_on_duty")`, and return `OperatorDutyResponse`.
    * In `goOffDuty()`: map `operator_id`, `duty_status`, and MySQL `updated_at` from `CALL sp_go_off_duty(?)`, call `publishOperatorOffDuty(operatorId, updatedAt)`, and return `OperatorDutyResponse` (keeping `updatedAt` `null` in REST response for Phase 1 parity).
    * In `updateLocation()`: after DB upsert and `OperatorDutyResponse`, call `publishOperatorLocation(operatorId, lat, lon, updatedAt, dutyStatus)`.
    * In `markArrived()`: map internal SP fields (`citizen_id`, `severity`, `incident_lat`, `incident_lng`) alongside existing fields, emit `publishIncidentUpdated(ARRIVED)`, and return unchanged `AssignmentResponse`.
    * In `markResolved()`: map internal SP fields (`citizen_id`, `severity`, `incident_lat`, `incident_lng`), emit `publishIncidentUpdated(RESOLVED)` and `publishOperatorStatusChanged(operatorId, "AVAILABLE", null, null, null, resolvedAt)`, **then** call `dispatchService.signalDispatch("assignment_resolved")`, and return unchanged `AssignmentResponse`.
    * Update `SELECT_ACTIVE_ASSIGNMENT_SQL` to filter `WHERE a.active_operator_id = ?`.

#### 12. Phase 2 Unit Tests (Modify / Create)
* **Target Files:**
  * `src/test/java/com/edos/common/DispatchServiceTest.java` (Modify): pass `RealtimeEventPublisher`, `new SimpleMeterRegistry()`, direct/bounded `Executor`, and `maxWorkers = 3`; verify multi-row drain until empty, single retry on `DeadlockLoserDataAccessException`, `CONTENTION` yield (without spin-resubmit) and `100 ms` backoff, `finally` slot recovery on unexpected exception, `dispatch.attempts.total` tags, and `publishAssignmentDispatched` with `citizenId`.
  * `src/test/java/com/edos/citizen/IncidentServiceTest.java` (Modify): pass `RealtimeEventPublisher`; verify `report()` passes explicit `created_at` in `INSERT`, emits `publishIncidentCreated` (`status = "PENDING"`) before `signalDispatch("incident_report")`, and does not execute a post-insert `SELECT`.
  * `src/test/java/com/edos/operator/OperatorServiceTest.java` (Create): verify `goOnDuty` reads SP result directly and emits only `operator_status_changed(AVAILABLE)` before `signalDispatch`; verify `goOffDuty` passes SP `updatedAt` to `publishOperatorOffDuty` while preserving `null` in `OperatorDutyResponse`; verify `updateLocation` forwards `dutyStatus`; verify `markArrived` and `markResolved` emit expected payloads before `signalDispatch` while leaving `AssignmentResponse` unchanged.

* **Phase 2 Checkpoint:** Run `mvn test` (all Phase 1 + Phase 2 unit tests pass). Note: booting the JAR before Phase 3 adds `WsRealtimeEventPublisher` requires `WS_ENABLED=false`.

---

### Phase 3: Raw WebSocket Layer, Per-Session Mailboxes, Admin Coordinator & Recovery

All classes in `com.edos.realtime` created in Phase 3 (except `NoOpRealtimeEventPublisher` and contract records) are annotated `@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)`.

#### 13. `src/main/java/com/edos/realtime/ManagedSession.java` (Create)
* **Type / Scope:** Per-Session Bounded Mailbox & JSR-356 Async Sender
* **Rationale:** Isolate slow consumers without head-of-line blocking healthy sockets or triggering Tomcat's 20 s blocking write timeout.
* **Proposed Changes:**
  * Holds Spring `WebSocketSession`, unwrapped `jakarta.websocket.Session` (`((StandardWebSocketSession) raw).getNativeSession()`), `RemoteEndpoint.Async`, `AuthUser`, bounded `ArrayBlockingQueue<TextMessage>` (`64` Operator/Citizen, `256` Admin), `Executor closeAndPingExecutor` (`pingExecutor`), `Consumer<ManagedSession> onSlowConsumer`, `AtomicBoolean sending`, `AtomicBoolean closed`, `AtomicLong lastPongAtMs`, `AtomicLong lastLiveAssignmentId`, and a per-session `Object pingLock`.
  * Constructor accepts `long sendTimeoutMs` (explicit `long`, never `int`, because Tomcat 10.1's `getBlockingSendTimeout()` checks `obj instanceof Long` and ignores boxed `Integer`), calls `asyncRemote.setSendTimeout(sendTimeoutMs)`, and sets `nativeSession.getUserProperties().put("org.apache.tomcat.websocket.BLOCKING_SEND_TIMEOUT", sendTimeoutMs)`.
  * `enqueue(TextMessage frame)`: return `false` immediately if `closed.get()` is `true`; otherwise call non-blocking `mailbox.offer(frame)`. If `false`, trigger `closeSlowConsumer()` and return `false`. Otherwise call `drainLoop()`.
  * `drainLoop()`: iterative trampoline using `AtomicBoolean sending` so synchronous Tomcat `SendHandler.onResult` completions advance a loop flag rather than recursing on the call stack; re-checks `!mailbox.isEmpty()` after releasing `sending` so offered frames are never stranded; on `!result.isOK()`, invokes `closeSlowConsumer()`.
  * `closeSlowConsumer()`: guarded by `closed.compareAndSet(false, true)` (at-most-once execution even if overflow and an in-flight `SendHandler` failure race); clears mailbox, invokes `onSlowConsumer.accept(this)` (which increments `ws.sessions.slow_consumer_closed.total` and calls `unregister(this)` immediately), and submits `raw.close(new CloseStatus(4002, "Slow consumer"))` to `pingExecutor`.
  * `sendPing()`: synchronized on `pingLock`, calls `asyncRemote.sendPing(ByteBuffer.allocate(0))` (invoked only from `pingExecutor`, bounded by `BLOCKING_SEND_TIMEOUT`), closing the session on `IOException`.
  * `closeAsync(CloseStatus status)`: sets `closed`, clears mailbox, and submits `raw.close(status)` to `pingExecutor` idempotently (never blocking `adminOutboundExecutor` or handshake threads).

#### 14. `src/main/java/com/edos/realtime/WsSessionRegistry.java` (Create)
* **Type / Scope:** Role-Partitioned Session Registry & Heartbeat Sweep
* **Rationale:** Manage at least 1,000 concurrent sessions with 1:1 `4001` eviction for Operators and Citizens, `1013` cap for Admins, and 25 s Ping/Pong cleanup offloaded from the scheduler thread.
* **Proposed Changes:**
  * Explicit constructor injecting `@Qualifier("pingExecutor") Executor`, `MeterRegistry`, and `long` timeout/capacity `@Value` properties.
  * Stores `operatorSessions` (`ConcurrentHashMap<Long, ManagedSession>`), `citizenSessions` (`ConcurrentHashMap<Long, ManagedSession>`), and `adminSessions` (`Set<ManagedSession>` via `ConcurrentHashMap.newKeySet()`, guarded by a dedicated `Object adminLock` on register to prevent concurrent Admin handshakes from racing past `maxAdminSessions`).
  * `register(WebSocketSession raw, AuthUser user)`:
    * `ADMIN`: synchronized on `adminLock`, if `adminSessions.size() >= maxAdminSessions`, submit `raw.close(CloseStatus.SERVICE_OVERLOAD)` (`1013`) and return `Optional.empty()`; otherwise add `ManagedSession`.
    * `OPERATOR` / `CITIZEN`: create `ManagedSession` with `onSlowConsumer` callback (`ws.sessions.slow_consumer_closed.total` + `unregister`), `put` into the role map; if a previous session existed, call `previous.closeAsync(new CloseStatus(4001, "Superseded"))` and increment `ws.sessions.evicted.total`.
  * `unregister(ManagedSession closing)`: uses atomic compare-and-remove (`map.remove(userId, closing)`) for Operators and Citizens, and `adminSessions.remove(closing)` for Admins.
  * `hasAdmins()`: returns `!adminSessions.isEmpty()`.
  * `@Scheduled(fixedDelayString = "${app.ws.ping-interval-ms:25000}") sweepHeartbeats()`: iterates active sessions; calls `closeAsync` on any where `now - lastPongAtMs > pongTimeoutMs`, and submits `session::sendPing` to `pingExecutor` for healthy sessions.
  * `closeAllGracefully()`: closes all active sessions with `CloseStatus.GOING_AWAY (1001)`.
  * Registers strong-reference fixed-role Micrometer gauges for `ws.sessions.active{role}` (`OPERATOR`, `ADMIN`, `CITIZEN`) so Micrometer `WeakReference` GC cannot return `NaN`.

#### 15. `src/main/java/com/edos/realtime/OperatorRecoveryQuery.java` (Create)
* **Type / Scope:** Read-Only Reconnect Hydration Repository
* **Rationale:** Query active assignments via `UNIQUE KEY uq_active_operator (active_operator_id)` without depending on `OperatorService`.
* **Proposed Changes:**
  * Inject `JdbcTemplate`.
  * `Optional<AssignmentPushedPayload> findActiveAssignment(long operatorId)` executes `SELECT a.assignment_id, a.incident_id, a.operator_id, i.status, i.severity, i.description, ST_Latitude(i.location) AS lat, ST_Longitude(i.location) AS lon, a.assigned_at, a.arrived_at FROM assignments a JOIN incidents i ON i.incident_id = a.incident_id WHERE a.active_operator_id = ?`, returning `dispatchDistanceM = null`.

#### 16. `src/main/java/com/edos/realtime/AdminLocationBatcher.java` (Create)
* **Type / Scope:** Coalesced Admin GPS Batcher (Serialized on Admin Coordinator Lane)
* **Rationale:** Coalesce 200–500 location pings/second into periodic 500 ms coordinate-only batches serialized once, strictly ordered against `OFF_DUTY` eviction.
* **Proposed Changes:**
  * Explicit constructor injecting `WsSessionRegistry`, Spring Boot's auto-configured `ObjectMapper`, `@Qualifier("adminOutboundExecutor") Executor`, and `MeterRegistry`.
  * Maintain `ConcurrentHashMap<Long, OperatorLocationItem> dirtyLocations`.
  * `record(long operatorId, double lat, double lon, Instant updatedAt, String dutyStatus)`: return immediately if `!wsSessionRegistry.hasAdmins()` or `"OFF_DUTY".equals(dutyStatus)`; otherwise `dirtyLocations.put(operatorId, item)`.
  * `evictOnAdminLane(long operatorId)`: package-private helper called directly on `adminOutboundExecutor` (bundled with `OFF_DUTY` status emission) executing `dirtyLocations.remove(operatorId)`.
  * `@Scheduled(fixedDelayString = "${app.ws.admin-location-batch-ms:500}") scheduleFlush()`: if `wsSessionRegistry.hasAdmins()` and `!dirtyLocations.isEmpty()`, submits `this::flushOnAdminLane` to `adminOutboundExecutor`.
  * `flushOnAdminLane()`: drains entries per key using `dirtyLocations.remove(opId)` while iterating `dirtyLocations.keySet()` so concurrent `put()` calls are not lost (returning early if drained list is empty or `!wsSessionRegistry.hasAdmins()`), wraps collected items in `WsEnvelope(1, OPERATOR_LOCATIONS_BATCH, Instant.now(), ...)`, serializes once into a `TextMessage`, calls `session.enqueue(frame)` on every Admin session, and records `DistributionSummary` `ws.admin.location_batch.size`.

#### 17. `src/main/java/com/edos/realtime/WsRealtimeEventPublisher.java` (Create)
* **Type / Scope:** Concrete WebSocket Event Publisher & Admin Coordinator
* **Rationale:** Enforce Admin FIFO + MySQL-timestamp cyclic status gating, isolate Tomcat HTTP threads from JSON serialization and socket writes, perform serialize-once Admin fan-out, and avoid JSON serialization/`TextMessage` allocation for offline Citizens or headless Admins.
* **Proposed Changes:**
  * Explicit constructor injecting `WsSessionRegistry`, `AdminLocationBatcher`, Spring Boot's auto-configured `ObjectMapper`, `@Qualifier("adminOutboundExecutor") Executor`, and `MeterRegistry`.
  * Maintain single-thread-confined `Map<Long, OperatorStatusStamp>` (`lastOperatorStatus`, storing `(Instant updatedAt, String dutyStatus)`) accessed exclusively on `adminOutboundExecutor`.
  * Timestamp gate on `adminOutboundExecutor`: drop `operator_status_changed` if `event.updatedAt().isBefore(prev.updatedAt())`, or if `event.updatedAt().equals(prev.updatedAt())` and `("ON_MISSION".equals(prev.dutyStatus()) || "OFF_DUTY".equals(prev.dutyStatus())) && "AVAILABLE".equals(event.dutyStatus())`. After updating `lastOperatorStatus`, skip JSON serialization if `!wsSessionRegistry.hasAdmins()`.
  * `publishIncidentCreated(...)`, `publishOperatorStatusChanged(...)`, and `publishIncidentUpdated(...)` all execute Admin serialization and fan-out asynchronously on `adminOutboundExecutor` (never on Tomcat HTTP threads). In `publishIncidentUpdated(...)`, check `wsSessionRegistry.getCitizen(citizenId)` first; only when non-null, offload Citizen JSON serialization and `enqueue()` onto `adminOutboundExecutor`.
  * `publishAssignmentDispatched(AssignmentPushedPayload assignment, long citizenId)` (called from `dispatchDrainExecutor`) fans out all three events:
    1. Target `OPERATOR`: check `wsSessionRegistry.getOperator(operatorId)` before constructing `WsEnvelope` / serializing JSON; if present, update `session.recordLiveAssignmentId(assignment.assignmentId())` and `session.enqueue(frame)`.
    2. Owner `CITIZEN`: check `wsSessionRegistry.getCitizen(citizenId)` before constructing `WsEnvelope` / serializing JSON; if present, enqueue `incident_updated` (`ASSIGNED`).
    3. All `ADMIN`s (on `adminOutboundExecutor`): update `lastOperatorStatus`, and if `hasAdmins()`, serialize once and enqueue `incident_updated` (`ASSIGNED`, `arrivedAt=null`, `resolvedAt=null`) and timestamp-gated `operator_status_changed` (`ON_MISSION`, `lat=null`, `lon=null`, `activeIncidentId=incidentId`, `updatedAt=assignedAt`).
  * `publishOperatorOffDuty(long operatorId, Instant updatedAt)`: submits one task to `adminOutboundExecutor` calling `adminLocationBatcher.evictOnAdminLane(operatorId)` and emitting timestamp-gated `operator_status_changed(OFF_DUTY, lat=null, lon=null, activeIncidentId=null, updatedAt)`.
  * Record `ws.push.total{type,role,outcome}` (`delivered`, `recipient_offline`, `send_failed`) and catch serialization/enqueue exceptions internally.

#### 18. `src/main/java/com/edos/realtime/EdosWebSocketHandler.java` and `src/main/java/com/edos/realtime/WebSocketConfig.java` (Create)
* **Type / Scope:** WebSocket Endpoint Handler, Graceful `SmartLifecycle`, & Realtime Spring Config
* **Rationale:** Wire `/ws`, enforce register-first recovery with `1013` overflow protection, avoid circular bean dependencies on Spring Boot 3.4, and flush `1001` closes before Tomcat tears down the connector.
* **Proposed Changes:**
  * `EdosWebSocketHandler` (extends `TextWebSocketHandler`, implements `SmartLifecycle`, explicit constructor injecting `@Qualifier("operatorHydrationExecutor") Executor`):
    * Extracts `AuthUser` via `session.getPrincipal() instanceof Authentication auth && auth.getPrincipal() instanceof AuthUser user`; closes with `1008` if absent.
    * `afterConnectionEstablished`: registers `ManagedSession` in `WsSessionRegistry` **first** (returns early if Admin cap closed with `1013`), stores `ManagedSession` in `session.getAttributes()`, and enqueues the `connected` envelope onto `managedSession.enqueue(...)`.
    * For `OPERATOR` sessions, submits a recovery task to `operatorHydrationExecutor` (catching `RejectedExecutionException` to close with `1013` and unregister). The task queries `OperatorRecoveryQuery.findActiveAssignment(userId)` and enqueues `assignment_pushed` only if `managedSession` is still open and `assignment.assignmentId() > managedSession.lastLiveAssignmentId()` (incrementing `ws.hydration.assignment_pushed.total`).
    * `handleTextMessage`: ignores inbound frames (push-only; logs at `DEBUG`).
    * `handlePongMessage`: updates `managedSession.recordPong()`.
    * `afterConnectionClosed` / `handleTransportError`: looks up `ManagedSession` from `session.getAttributes()` and calls `wsSessionRegistry.unregister(managedSession)`.
    * `SmartLifecycle.stop()` (in `DEFAULT_PHASE`, before `WebServerGracefulShutdownLifecycle`): calls `wsSessionRegistry.closeAllGracefully()`.
  * `WebSocketConfig` (`@Configuration`, `@EnableWebSocket`, `@ConditionalOnProperty(name = "app.ws.enabled", havingValue = "true", matchIfMissing = true)`):
    * Registers `EdosWebSocketHandler` on `ApiRoutes.WS_ENDPOINT` with `.setAllowedOriginPatterns(...)` bound to `app.cors.allowed-origin-patterns`.
    * Configures `ServletServerContainerFactoryBean` (`maxTextMessageBufferSize = 4096`, `maxBinaryMessageBufferSize = 4096`).
    * Declares `adminOutboundExecutor` (`1` thread, prefix `edos-admin-ws-`), `operatorHydrationExecutor` (core/max = `app.ws.hydration-threads` default `8`, queue capacity = `app.ws.hydration-queue-capacity` default `2048`, `AbortPolicy`, prefix `edos-hydration-`), and `pingExecutor` (`4` threads, prefix `edos-ws-ping-`) as **`static @Bean`** methods (accepting `@Value` properties as method parameters) to prevent `BeanCurrentlyInCreationException` with `EdosWebSocketHandler`.

#### 19. Phase 3 Concurrency & Integration Tests (Create)
* **Target Files:**
  * `src/test/java/com/edos/realtime/WsSessionRegistryTest.java` (Create): verify Operator & Citizen 1:1 latest-connection-wins closes prior socket with `4001`; verify async `unregister(oldSession)` does not evict newer session `S2`; verify 21st Admin closes with `1013`; verify mailbox overflow increments `ws.sessions.slow_consumer_closed.total`, unregisters immediately, and closes with `4002` without blocking healthy sessions; verify Pong timeout closes stale sessions; verify `SmartLifecycle.stop()` sends `1001`.
  * `src/test/java/com/edos/realtime/AdminLocationBatcherTest.java` (Create): verify short-circuit when no Admin is connected or when `dutyStatus == OFF_DUTY`; verify `evictOnAdminLane` + `OFF_DUTY` never emits coordinates after `OFF_DUTY`; verify per-key `remove()` drain under 50 concurrent producer threads loses zero final coordinates; verify `lastOperatorStatus` drops stale `AVAILABLE` on `<` and same-ms `==` ties against `ON_MISSION`.
  * `src/test/java/com/edos/realtime/WebSocketIntegrationTest.java` (Create): `@SpringBootTest(webEnvironment = RANDOM_PORT, properties = { "app.jwt.secret=test-secret-key-at-least-32-bytes-long!" })` with `DataSourceAutoConfiguration` excluded and `@MockitoBean` for `JdbcTemplate`/`OperatorRecoveryQuery` (runs DB-free in `mvn test`), using `java.net.http.HttpClient.newWebSocketBuilder()`:
    * Missing/invalid/expired `?token=` -> HTTP `401`; `/api/incidents/mine?token=...` -> HTTP `401` (`?token=` rejected on REST endpoints).
    * Valid `?token=` with cross-origin `Origin: http://localhost:5173` -> HTTP `101` + 4-field `connected` envelope.
    * Valid `Authorization: Bearer <jwt>` handshake -> HTTP `101`.
    * Operator reconnect recovery -> pushes `assignment_pushed` (`ARRIVED`, `dispatchDistanceM == null`) and drops stale hydrated rows older than live `assignmentId`.
  * `src/test/java/com/edos/realtime/WebSocketDisabledBootTest.java` (Create): `@SpringBootTest(properties = { "app.ws.enabled=false", "app.jwt.secret=test-secret-key-at-least-32-bytes-long!", "spring.autoconfigure.exclude=org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration" })` with `@MockitoBean JdbcTemplate` (does not mock disabled `OperatorRecoveryQuery`), asserting Spring context boots cleanly and `realtimeEventPublisher instanceof NoOpRealtimeEventPublisher`.
  * `src/test/java/com/edos/realtime/WebSocketMysqlIntegrationTest.java` (Create, annotated `@Tag("mysql-integration")`): live MySQL 8 causal lifecycle test (`report -> dispatch -> arrive -> resolve`) verifying Operator, Admin, and Citizen WebSocket events and cleanup.

* **Phase 3 Checkpoint:** Run `mvn test` across 3 consecutive runs (all DB-free unit, concurrency, and integration tests pass; `mysql-integration` excluded by default).

---

### Phase 4: Day 1 Team Contract, Operational Docs & Concurrency Proof Update

#### 20. `docs/websocket-contract.md` (Create) and `README.md` (Modify)
* **Type / Scope:** Day 1 Team Contract & Operational Setup Docs
* **Rationale:** Raw WebSockets are not documented by Swagger UI; M2, M3, M4, and M5 require a frozen contract and Machine 1 runbook.
* **Proposed Changes:**
  * Create `docs/websocket-contract.md`: `/ws` URL and auth headers/`?token=`, 4-field `WsEnvelope` JSON schema, JSON examples for all 6 event types, close code table (`401`, `4001`, `4002`, `1001`, `1013`, `1006`), copy-paste snippets for Browser JS/TS (M3), React Native (M2), Python `websockets` + `asyncio.Queue` (M4), and `wscat`, plus Admin initial REST snapshot query (`GET /api/admin/incidents?limit=5000`) for M3 and REST-only usage for the Citizen load generator (M5).
  * Update `README.md`: document re-applying `migrations/002_procedures.sql` before booting the Phase 2 JAR, Machine 1 `ulimit -n >= 16384` guidance, and link to `docs/websocket-contract.md`.

#### 21. `scripts/concurrency_proof_api.py` (Modify)
* **Type / Scope:** Phase 1 Concurrency Proof Script
* **Rationale:** Because `POST /api/incidents` returns `PENDING` before async dispatch finishes, immediate post-burst `SELECT COUNT(*) FROM assignments` can undercount mid-drain.
* **Proposed Changes:**
  * Add `import time` and a bounded poll loop (up to 5 s, checking every 100 ms) immediately after the HTTP `201` requests complete until `new_assignments >= expected_min` before running `scripts/verify_no_double_assignments.sql`.

### Verification Plan

* **Compilation & Build:**
  * Run `mvn clean test-compile` and verify zero compile errors and no new compiler warnings in changed files.
* **Unit, Concurrency & DB-Free Integration Tests:**
  * Run `mvn test` for 3 consecutive passes (covering all Phase 1 tests, `JwtAuthFilterTest`, `DispatchServiceTest`, `IncidentServiceTest`, `OperatorServiceTest`, `WsSessionRegistryTest`, `AdminLocationBatcherTest`, `WebSocketIntegrationTest`, and `WebSocketDisabledBootTest`).
* **SQL Migration & Live MySQL Integration Verification:**
  * Re-apply `migrations/002_procedures.sql` against a seeded Phase 1 MySQL 8 database and verify:
    * `EXPLAIN SELECT ... FROM assignments WHERE active_operator_id = 1` performs a `const` lookup on `uq_active_operator`.
    * `CALL sp_dispatch_next()` returns all Phase 1 columns plus `citizen_id`.
    * `CALL sp_mark_arrived()` and `CALL sp_mark_resolved()` return all Phase 1 columns plus `citizen_id`, `severity`, `incident_lat`, and `incident_lng`.
    * `CALL sp_go_off_duty()` returns `operator_id`, `duty_status`, and `updated_at`.
  * Run `mvn test -Dgroups=mysql-integration -Dtest.excludedGroups=` to execute `WebSocketMysqlIntegrationTest`.
* **Concurrency & Zero-Double-Assignment Proof:**
  * Run `python3 scripts/concurrency_proof.py` and `python3 scripts/concurrency_proof_api.py` against the running Phase 2 server and confirm `scripts/verify_no_double_assignments.sql` reports `0` violations across every check.
* **Multi-Client Scale & Rollback Smoke Test (Machine 1):**
  * Boot with an unmodified Phase 1 `.env` file (verifying defaults) and restart with `WS_ENABLED=false` (verifying REST-only fallback).
  * On Machine 1 (`ulimit -n >= 16384`), open 1,000 concurrent Python `websockets` Operator connections + 1 cross-origin Admin browser tab + 1 deliberately stalled Admin socket, submit 200 incidents over 10 s alongside location pings every 2–3 s, and verify three separate checks:
    1. **Metrics (`/actuator/metrics`):** `ws.sessions.active{role="OPERATOR"} == 1000`, `ws.sessions.slow_consumer_closed.total >= 1` for the stalled Admin socket, and `hikaricp.connections.pending == 0` in steady state.
    2. **Server Logs:** Zero `IllegalStateException` (`TEXT_FULL_WRITING`) entries, zero connection-timeout exceptions, and zero raw `?token=` strings in logs.
    3. **SQL & Latency:** All 200 incidents reach `status = 'RESOLVED'`, `scripts/verify_no_double_assignments.sql` reports `0` violations, and REST `p95` latency stays within 15% of the baseline without the stalled Admin socket.

--------------------------------------------------------------------------------

*Drafted with EGM*
