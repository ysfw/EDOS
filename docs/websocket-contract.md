# EDOS Phase 2 WebSocket contract

Connect to `ws://<host>:8080/ws` using the same JWT as the REST API. Browser clients use `/ws?token=<jwt>`. Native and Python clients can send `Authorization: Bearer <jwt>` or use the query parameter. When an Authorization header is present, the handshake uses that header. REST endpoints require header authentication. Use `wss://` when the server is behind TLS.

The server sends text JSON frames and standard WebSocket Ping control frames. WebSocket clients automatically answer Ping with Pong. All application mutations go through REST. Every event contains exactly four top-level fields.

| Field | Type |
| --- | --- |
| `v` | Integer protocol version, currently `1` |
| `type` | Snake-case event name |
| `timestamp` | ISO-8601 UTC timestamp for the envelope |
| `data` | Event-specific object with camel-case fields and `lat`/`lon` coordinates |

## Events

**`connected`** goes to the connecting client.

```json
{"v":1,"type":"connected","timestamp":"2026-12-19T20:15:00.123Z","data":{"userId":12,"role":"OPERATOR"}}
```

**`assignment_pushed`** goes to the assigned Operator. `status` is `ASSIGNED` or `ARRIVED`, and `arrivedAt` is nullable. Recovery on connect or reconnect sets `dispatchDistanceM` to `null`.

```json
{"v":1,"type":"assignment_pushed","timestamp":"2026-12-19T20:15:01.123Z","data":{"assignmentId":55,"incidentId":101,"operatorId":12,"status":"ASSIGNED","severity":4,"description":"Collision near Corniche","lat":31.2001,"lon":29.9187,"assignedAt":"2026-12-19T20:15:01.120Z","arrivedAt":null,"dispatchDistanceM":243.16}}
```

**`incident_created`** goes to all Admins. The initial status is `PENDING`.

```json
{"v":1,"type":"incident_created","timestamp":"2026-12-19T20:15:01.100Z","data":{"incidentId":101,"citizenId":42,"lat":31.2001,"lon":29.9187,"severity":4,"description":"Collision near Corniche","status":"PENDING","createdAt":"2026-12-19T20:15:01.095Z"}}
```

**`incident_updated`** goes to all Admins and the Citizen who reported the incident. Status progresses through `ASSIGNED`, `ARRIVED`, and `RESOLVED`. Coordinates describe the incident. `arrivedAt` and `resolvedAt` remain nullable until the respective transitions.

```json
{"v":1,"type":"incident_updated","timestamp":"2026-12-19T20:20:00.123Z","data":{"incidentId":101,"citizenId":42,"status":"ARRIVED","operatorId":12,"assignedAt":"2026-12-19T20:15:01.120Z","arrivedAt":"2026-12-19T20:20:00.120Z","resolvedAt":null,"lat":31.2001,"lon":29.9187,"severity":4}}
```

**`operator_status_changed`** goes to all Admins. `dutyStatus` is `OFF_DUTY`, `AVAILABLE`, or `ON_MISSION`. Preserve the last-known coordinates when `lat` and `lon` are `null`. `activeIncidentId` is nullable. For newly visible operators, display `Operator #<operatorId>` or refresh the operator snapshot for the name.

```json
{"v":1,"type":"operator_status_changed","timestamp":"2026-12-19T20:15:01.124Z","data":{"operatorId":12,"dutyStatus":"ON_MISSION","lat":null,"lon":null,"activeIncidentId":101,"updatedAt":"2026-12-19T20:15:01.120Z"}}
```

**`operator_locations_batch`** goes to all Admins on the configured 500–1,000 ms tick when coordinates are available. Each item includes only coordinates, operator ID, and the location timestamp.

```json
{"v":1,"type":"operator_locations_batch","timestamp":"2026-12-19T20:15:02.000Z","data":{"updates":[{"operatorId":12,"lat":31.2002,"lon":29.9189,"updatedAt":"2026-12-19T20:15:01.988Z"}]}}
```

## Handshake and close codes

| Code | Meaning | Client action |
| --- | --- | --- |
| HTTP `401` | Missing, invalid, or expired JWT | Re-authenticate via `POST /api/auth/login` before retrying. |
| WS `4001` | A newer Operator or Citizen connection superseded this connection | Stop automatic reconnect. |
| WS `4002` | Slow consumer or send timeout | Reconnect with jittered exponential backoff and hydrate again. |
| WS `1001` | Server going away during shutdown | Reconnect with jittered exponential backoff and hydrate again. |
| WS `1013` | Admin session cap or Operator recovery queue exhausted | Reconnect with jittered exponential backoff and hydrate again. |
| WS `1011` | Unexpected server error while handling the session | Reconnect with jittered exponential backoff and hydrate again. |
| WS `4500` | Heartbeat pong timeout or ping delivery failure (`SESSION_NOT_RELIABLE`) | Reconnect with jittered exponential backoff and hydrate again. |
| WS `1006` | Abnormal disconnect, including a stalled connection or an upgrade rejection surfaced by the client | Check token validity after a failed upgrade and re-authenticate when necessary. Otherwise reconnect with jittered exponential backoff and hydrate again. |

## M3 Admin browser

Connect first and buffer deltas while fetching both REST snapshots. Apply incidents in status order `PENDING < ASSIGNED < ARRIVED < RESOLVED`, merging late metadata from `incident_created` without downgrading status. Ignore location updates for off-duty units. Use a clean benchmark database or active-status filters to stay within the 5,000-incident snapshot cap.

```javascript
async function openAdminFeed(apiBase, jwt, applySnapshot, applyEvent) {
  const api = new URL(apiBase);
  const endpoint = new URL("/ws", api);
  endpoint.protocol = api.protocol === "https:" ? "wss:" : "ws:";
  endpoint.searchParams.set("token", jwt);
  const socket = new WebSocket(endpoint);
  let buffered = [];
  socket.addEventListener("message", ({ data }) => {
    const event = JSON.parse(data);
    if (buffered) buffered.push(event);
    else applyEvent(event);
  });
  try {
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("close", reject, { once: true });
    });
    const get = async (path) => {
      const response = await fetch(new URL(path, api), {
        headers: { Authorization: `Bearer ${jwt}` },
      });
      if (!response.ok) throw new Error(`Snapshot HTTP ${response.status}`);
      return response.json();
    };
    const [operators, incidents] = await Promise.all([
      get("/api/admin/operators"),
      get("/api/admin/incidents?limit=5000"),
    ]);
    applySnapshot({ operators, incidents });
    for (const event of buffered) applyEvent(event);
    buffered = null;
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}
```

## M2 React Native

Operators connect before calling `POST /api/operators/duty/on`. Handle `assignment_pushed` idempotently by `assignmentId`. Hydrated `ARRIVED` frames restore the active mission state. Citizens can opt in and hydrate with `GET /api/incidents/mine`, then apply their own incident transitions in status order. Keep the assignment deduplication state and status view across reconnects.

```javascript
function openEdosFeed(host, jwt, onEvent, onClose) {
  const socket = new WebSocket(`ws://${host}:8080/ws?token=${encodeURIComponent(jwt)}`);
  socket.onmessage = ({ data }) => onEvent(JSON.parse(data));
  socket.onclose = (event) => {
    if (event.code !== 4001) onClose(event);
  };
  return socket;
}
```

## M4 Python Operator simulator

Read frames continuously in a dedicated coroutine and queue assignments by ID. Keep the reader alive during REST calls. The next assignment can arrive before the previous resolve response returns.

```python
import asyncio
import json

from websockets.asyncio.client import connect


async def run_operator(host, jwt, run_rest_workflow):
    assignments = asyncio.Queue()
    seen = set()
    async with connect(
        f"ws://{host}:8080/ws",
        additional_headers={"Authorization": f"Bearer {jwt}"},
    ) as socket:
        async def read_assignments():
            async for message in socket:
                frame = json.loads(message)
                if frame["type"] == "assignment_pushed":
                    assignment = frame["data"]
                    assignment_id = assignment["assignmentId"]
                    if assignment_id not in seen:
                        seen.add(assignment_id)
                        await assignments.put(assignment)

        reader = asyncio.create_task(read_assignments())
        workflow = asyncio.create_task(run_rest_workflow(assignments))
        try:
            done, _ = await asyncio.wait(
                (reader, workflow), return_when=asyncio.FIRST_COMPLETED
            )
            for task in done:
                task.result()
        finally:
            reader.cancel()
            workflow.cancel()
            await asyncio.gather(reader, workflow, return_exceptions=True)
```

## M5 Citizen load generator

Send `POST /api/incidents` with the Citizen JWT in the Authorization header. The HTTP `201` response returns `PENDING`. Leave WebSockets disconnected during the Citizen load run.

## Command-line connection check

```bash
wscat -c "ws://localhost:8080/ws" -H "Authorization: Bearer ${EDOS_JWT}"
```
