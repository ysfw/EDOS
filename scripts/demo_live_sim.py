#!/usr/bin/env python3
"""Live visual demo: reports incidents on Alexandria streets and drives 10 operators along real roads."""

import argparse
import concurrent.futures
import json
import random
import time
import urllib.error
import urllib.request

# Land-only street anchors across central Alexandria (avoids the Mediterranean coastline)
ALEX_LAND_ANCHORS = [
    (31.2001, 29.8995),  # Raml Station
    (31.1994, 29.8944),  # Mansheya
    (31.1965, 29.9035),  # Attarin
    (31.1917, 29.9167),  # Moharam Bek
    (31.2035, 29.9125),  # Bab Sharq
    (31.2133, 29.9278),  # Chatby / Azarita
    (31.2105, 29.9365),  # Camp Caesar
    (31.2125, 29.9435),  # Ibrahimia
    (31.2197, 29.9417),  # Sporting
    (31.2175, 29.9510),  # Cleopatra
    (31.2190, 29.9465),  # Sidi Gaber
    (31.2105, 29.9565),  # Smouha
    (31.2292, 29.9511),  # Roushdy
    (31.2255, 29.9585),  # Kafr Abdu
    (31.2347, 29.9489),  # Stanley
    (31.2422, 29.9617),  # Gleem
    (31.2478, 29.9722),  # San Stefano
    (31.2495, 29.9815),  # Victoria
    (31.2360, 29.9690),  # Fleming
    (31.2310, 29.9650),  # Bacchus
]

INITIAL_OPERATOR_POSITIONS = {
    1: (31.199400, 29.894400),
    2: (31.219700, 29.941700),
    3: (31.210500, 29.946500),
    4: (31.242200, 29.961700),
    5: (31.234700, 29.948900),
    6: (31.264700, 29.992200),
    7: (31.191700, 29.916700),
    8: (31.213300, 29.927800),
    9: (31.229200, 29.951100),
    10: (31.247800, 29.972200),
}


def http_json(method: str, url: str, body: dict | None = None, token: str | None = None) -> tuple[int, dict]:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=10) as res:
            raw = res.read().decode()
            return res.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as err:
        return err.code, {"error": err.read().decode()}
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as err:
        return 0, {"error": str(err)}


def snap_to_street(lat: float, lon: float) -> tuple[float, float]:
    code, data = http_json("GET", f"https://router.project-osrm.org/nearest/v1/driving/{lon},{lat}")
    if code == 200 and data.get("waypoints"):
        snapped_lon, snapped_lat = data["waypoints"][0]["location"]
        return round(snapped_lat, 6), round(snapped_lon, 6)
    return round(lat, 6), round(lon, 6)


def street_waypoints(lat1: float, lon1: float, lat2: float, lon2: float, steps: int) -> list[tuple[float, float]]:
    url = (
        f"https://router.project-osrm.org/route/v1/driving/"
        f"{lon1},{lat1};{lon2},{lat2}?overview=full&geometries=geojson"
    )
    code, data = http_json("GET", url)
    if code == 200 and data.get("routes"):
        coords = data["routes"][0]["geometry"]["coordinates"]
        if len(coords) >= 2:
            if len(coords) <= steps:
                return [(c[1], c[0]) for c in coords[1:]]
            return [
                (coords[idx][1], coords[idx][0])
                for idx in (round(i * (len(coords) - 1) / steps) for i in range(1, steps + 1))
            ]
    return [
        (lat1 + (lat2 - lat1) * (i / steps), lon1 + (lon2 - lon1) * (i / steps))
        for i in range(1, steps + 1)
    ]


def run_operator(idx: int, base_url: str, password: str, deadline: float, steps: int) -> int:
    email = f"op.{idx:04d}@edos.alex.eg"
    code, auth = http_json("POST", f"{base_url}/api/auth/login", {"email": email, "password": password})
    if code != 200 or "token" not in auth:
        print(f"[{email}] login failed: {code} {auth}")
        return 0
    token = auth["token"]
    resolved_count = 0

    cur_lat, cur_lon = INITIAL_OPERATOR_POSITIONS.get(idx, (31.2156, 29.9553))
    duty_code, duty = http_json("GET", f"{base_url}/api/operators/duty", token=token)
    if duty_code == 200 and duty.get("lat") is not None and duty.get("lon") is not None:
        cur_lat, cur_lon = duty["lat"], duty["lon"]

    while time.monotonic() < deadline:
        st, active = http_json("GET", f"{base_url}/api/operators/assignments/active", token=token)
        if st != 200:
            time.sleep(1.0)
            continue

        assignment_id = active["assignmentId"]
        incident_id = active["incidentId"]
        inc_st, inc = http_json("GET", f"{base_url}/api/incidents/{incident_id}", token=token)
        if inc_st != 200:
            time.sleep(1.0)
            continue

        target_lat, target_lon = inc["lat"], inc["lon"]
        if active.get("arrivedAt") is None:
            for lat, lon in street_waypoints(cur_lat, cur_lon, target_lat, target_lon, steps):
                if time.monotonic() >= deadline:
                    return resolved_count
                http_json("PUT", f"{base_url}/api/operators/location", {"lat": lat, "lon": lon}, token=token)
                cur_lat, cur_lon = lat, lon
                time.sleep(0.35)
            http_json("POST", f"{base_url}/api/operators/assignments/{assignment_id}/arrive", token=token)
            time.sleep(0.5)

        res_code, _ = http_json("POST", f"{base_url}/api/operators/assignments/{assignment_id}/resolve", token=token)
        if res_code == 200:
            resolved_count += 1
        time.sleep(0.5)

    return resolved_count


def main() -> int:
    p = argparse.ArgumentParser(description="Live demo: report incidents on streets and move 10 operators.")
    p.add_argument("--url", default="http://localhost:8080")
    p.add_argument("--incidents", type=int, default=15)
    p.add_argument("--duration", type=int, default=45, help="Seconds to run operator simulation")
    p.add_argument("--steps", type=int, default=18, help="Street waypoints per incident")
    p.add_argument("--password", default="Password123!")
    args = p.parse_args()

    code, auth = http_json("POST", f"{args.url}/api/auth/login", {
        "email": "citizen.0001@edos.alex.eg",
        "password": args.password,
    })
    if code != 200:
        print(f"Citizen login failed ({code}): {auth}")
        return 1
    cit_token = auth["token"]

    rng = random.Random(int(time.time()))
    created = 0
    for i in range(args.incidents):
        base_lat, base_lon = rng.choice(ALEX_LAND_ANCHORS)
        lat, lon = snap_to_street(
            base_lat + rng.uniform(-0.002, 0.002),
            base_lon + rng.uniform(-0.002, 0.002),
        )
        st, _ = http_json("POST", f"{args.url}/api/incidents", {
            "lat": lat,
            "lon": lon,
            "severity": 1 + (i % 5),
            "description": f"Live demo incident #{i + 1}",
        }, token=cit_token)
        if st == 201:
            created += 1
    print(f"Reported {created}/{args.incidents} street incidents. Moving 10 operators for {args.duration}s...")

    deadline = time.monotonic() + args.duration
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
        totals = list(pool.map(lambda idx: run_operator(idx, args.url, args.password, deadline, args.steps), range(1, 11)))

    print(f"Done. Total assignments resolved during demo: {sum(totals)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
