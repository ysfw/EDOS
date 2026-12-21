# Phase 2 Member 2 Handoff Guide (M1, M3, M4, M5)

The Phase 2 mobile app (`mobile/`, React Native + Expo Go) and the supporting read-only operator duty endpoint (`GET /api/operators/duty`) are complete on branch `mobile-app`.

---

## All Teammates (Running the Mobile App Locally)

1. Start MySQL and Spring Boot on port `8080` (with `migrations/002_procedures.sql` applied; optionally load `migrations/006_demo_cleanup.sql` for a lightweight dataset where all seeded accounts use `Password123!`).
2. Install dependencies and start Expo Metro:

   ```bash
   cd mobile
   npm install
   npx expo start
   ```
3. Open **Expo Go** on an Android/iOS device on the same LAN (or an Android emulator) and scan the QR code.
4. On the **Login** screen, tap **Server Settings** and enter `http://<YOUR_LAN_IP>:8080` (or `10.0.2.2:8080` on Android emulator). The app probes `GET /actuator/health` before saving and derives `ws://<host>/ws` automatically.
5. **Role gating:** `ADMIN` logins are blocked on mobile (`Admin accounts must use the web dashboard.`). Use `citizen.0001@edos.alex.eg` or `op.0001@edos.alex.eg` (password `Password123!`), or register a new `CITIZEN`/`OPERATOR` account.

---

## New Backend Endpoint Added (Backward-Compatible)

* **`GET /api/operators/duty`** (`ROLE_OPERATOR`, added in `OperatorController` and `OperatorService`)
  * **Purpose:** Allows cold-start hydration of an operator's server-side duty state (`OFF_DUTY`, `AVAILABLE`, `ON_MISSION`) when no active mission exists.
  * **Query:** `operators LEFT JOIN operator_current_locations ON operator_id`.
  * **Response (`200 OK`):** Reuses `OperatorDutyResponse`:

    ```json
    {
      "operatorId": 12,
      "dutyStatus": "OFF_DUTY",
      "latitude": null,
      "longitude": null,
      "updatedAt": null
    }
    ```
  * **Error codes:** `401` unauthenticated, `403` non-operator role, `404` if the authenticated `operator_id` no longer exists in `operators`.
  * **No schema, migration, trigger, procedure, or WebSocket changes** were made.

---

## Notes by Teammate

### For M1 (Real-Time Server & Backend)

* All 69 backend unit/WebMvc/WebSocket tests pass (`mvn test` in `backend/`).
* Mobile strictly respects the Phase 2 WebSocket contract:
  * Connects to `ws://<host>/ws?token=<jwt>` before calling `POST /api/operators/duty/on`.
  * Sends zero outbound WebSocket frames (all writes stay on REST).
  * Treats `assignment_pushed` as idempotent by `assignmentId`, preserves newer chained missions if `assignment_pushed` arrives ahead of `POST .../resolve`, and handles `4001` as terminal local-only session eviction (no auto-reconnect and no `POST /api/operators/duty/off` call).

### For M3 (Admin Web Map & Stats SQL)

* Mobile matches `frontend/src/` Slate light tokens, status hexes, and Leaflet SVG marker shapes.
* Mobile enforces sequential `Arrived -> Resolved` transitions and calls `POST /api/operators/duty/off` before operator logout (blocking logout while `ON_MISSION` and aborting on `409`), keeping `v_incident_response_metrics` (`response_time_sec`) and `v_admin_unit_utilization` (`utilization_pct`) accurate.
* While an operator is `AVAILABLE` or `ON_MISSION`, mobile sends `PUT /api/operators/location` on a non-overlapping `2.5s` loop and holds screen keep-awake so live unit movement renders on the Admin map.

### For M4 & M5 (Load Tests, Benchmarks & Demo Scripts)

* **Contract note on `scripts/demo_live_sim.py`:** `GET /api/operators/duty` is now live, and it returns `OperatorDutyResponse` with field names **`latitude` and `longitude`** (matching `duty/on`, `duty/off`, and `PUT /location`). `scripts/demo_live_sim.py` currently reads `duty["lat"]` / `duty["lon"]`, so update those two key lookups if you run that script.
* **Staging the Phase 2 Video Spatial Edge Cases:** The Operator screen includes a collapsible **Demo GPS Override** panel (off by default; real device GPS is used normally). Switching to **Manual Override** enables exact coordinate entry, Alexandria presets, and tap-to-move on the map (triggering immediate `PUT /api/operators/location` updates) to stage equidistant operators and simultaneous incidents cleanly alongside the Admin map.
* **Routing:** Operator mission maps fetch street routes from public OSRM (`router.project-osrm.org`, throttled on movement/time) and degrade automatically to a dashed straight-line fallback with a `Retry route` action if OSRM is unreachable.