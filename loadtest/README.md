# EDOS Phase 2 Load-Test Simulator (Members 4 & 5)

## Shared Simulation Config (`config/simulation_config.json`)

Both Member 4 (Operator simulator) and Member 5 (Citizen load generator) share [simulation_config.json](config/simulation_config.json) and [sim_config.py](src/sim_config.py):

- **City area**: Fixed 2 km × 2 km land-only box in central Alexandria (`lat: 31.1950..31.2130`, `lon: 29.9280..29.9490`).
- **Street routing**: Pre-cached OpenStreetMap road network ([alexandria_streets.json](config/alexandria_streets.json), 4,511 nodes / 5,199 edges) with A* shortest-path routing in [street_router.py](src/street_router.py) (zero external OSRM rate limits during 500–1,000 operator runs).
- **Operator speed**: `120 km/h` (`33.3333 m/s`).
- **Location updates**: every `2–3 s`.
- **On-scene time**: `0–2 s`.
- **Tiers**:
  - `baseline`: 100 operators, 1,000 incidents, 5 min (`300 s`, `uniform`)
  - `stress`: 500 operators, 5,000 incidents, 5 min (`300 s`, `uniform`)
  - `spike`: 1,000 operators, 1,000 incidents at once (`burst`), `30 s`

## Running Locally

```bash
pip install -r loadtest/requirements.txt

# Terminal 1: Operator simulator
python loadtest/src/operator_simulator.py --base-url http://localhost:8080 --tier baseline

# Terminal 2: Citizen incident generator
python loadtest/src/citizen_simulator.py --base-url http://localhost:8080 --tier baseline

# Run unit tests
python -m unittest discover -s loadtest/tests -p "test_*.py" -v
```

## Multi-Machine LAN Execution (ID Range Splitting)

Run the server + MySQL on Machine 1 (`<SERVER_LAN_IP>:8080`), then split operator IDs across Machine 2 and Machine 3:

```bash
# Machine 2 (Operators 1-250)
python loadtest/src/operator_simulator.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress --op-start 1 --op-end 250

# Machine 3 (Operators 251-500)
python loadtest/src/operator_simulator.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress --op-start 251 --op-end 500
```

Or using Docker Compose:

```bash
cd loadtest
BASE_URL=http://<SERVER_LAN_IP>:8080 TIER=stress OP_START=1 OP_END=250 docker compose up --build

# Or run the citizen generator container:
BASE_URL=http://<SERVER_LAN_IP>:8080 TIER=stress docker compose --profile citizen up --build citizen-sim
```

## Full Benchmark Runner (`src/benchmark.py`)

Runs the full Phase 2 benchmark lifecycle (optional `--warmup-run`, DB reset, pre-flight check, operator readiness wait, citizen load, backlog drain polling, operator shutdown, `verify_no_double_assignments.sql`, and JSON report export to `loadtest/results/<tag>/<tier>.json`):

```bash
# Single machine (local operators + local MySQL)
python loadtest/src/benchmark.py --tier baseline --tag before_tuning --warmup-run

# Multi-machine LAN (operators running externally on Machine 2 & Machine 3)
python loadtest/src/benchmark.py --base-url http://<SERVER_LAN_IP>:8080 --tier stress --tag before_tuning --external-operators --db-host <SERVER_LAN_IP>
```

## Dispatch Query Tuning (`007_dispatch_priority_index.sql`)

### Problem

`sp_dispatch_next` calculated a priority for every `PENDING` incident and sorted them all to pick one:

```
priority = severity * 10 + minutes waiting * 10
```

### Change

All incidents age at the same rate, so highest priority first is the same order as earliest `created_at - severity minutes` first. That value is now stored in a generated column, `priority_key`, with an index on `(status, priority_key, created_at)`. The procedure orders by it.

Apply once, from the repository root, after migrations 001 to 003:

```bash
mysql -u root -p edos -e "source migrations/007_dispatch_priority_index.sql"
```

### Query result (`EXPLAIN ANALYZE`, 10,000 pending incidents, temporary test table)

| | Before | After |
|---|---|---|
| Query time | 18.8 ms | 0.141 ms |
| Rows read from the index | 10,000 | 1 |
| Sort step | Yes | No |
| Access method | Index lookup, then sort | Covering index lookup |

The query is about 133 times faster in this test. This measures the incident selection query only, not the whole system: the load tests did not show a matching end-to-end improvement.