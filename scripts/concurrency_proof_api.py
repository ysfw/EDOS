#!/usr/bin/env python3
"""Alternative Phase 1 Concurrency Proof: fires N simultaneous POST /api/incidents requests and verifies DB invariants."""

import argparse
import concurrent.futures
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request

from concurrency_proof import REPO_ROOT, VERIFY_SQL_PATH, load_dotenv, parse_jdbc_url, run_query


def post_json(url: str, body: dict, token: str | None = None) -> tuple[int, dict]:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, data=json.dumps(body).encode(), headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            return res.status, json.loads(res.read().decode())
    except urllib.error.HTTPError as err:
        return err.code, {"error": err.read().decode()}
    except (urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as err:
        return 0, {"error": str(err)}


def parse_args() -> argparse.Namespace:
    env_path = REPO_ROOT / "backend" / ".env"
    dotenv = load_dotenv(env_path if env_path.exists() else REPO_ROOT / ".env")
    jdbc_url = os.environ.get("DB_URL") or dotenv.get("DB_URL", "jdbc:mysql://127.0.0.1:3306/edos")
    host, port, db = parse_jdbc_url(jdbc_url)

    p = argparse.ArgumentParser(description="Fire N simultaneous POST /api/incidents requests and verify DB.")
    p.add_argument("-n", "--workers", type=int, default=60)
    p.add_argument("--url", default="http://localhost:8080")
    p.add_argument("--email", default="citizen.0001@edos.alex.eg")
    p.add_argument("--password", default="Password123!")
    p.add_argument("--host", default=host)
    p.add_argument("--port", type=int, default=port)
    p.add_argument("--socket", default=None)
    p.add_argument("-u", "--user", default=os.environ.get("DB_USER") or dotenv.get("DB_USER", "root"))
    p.add_argument("-p", "--password-db", dest="password_db", default=os.environ.get("DB_PASSWORD") or dotenv.get("DB_PASSWORD", ""))
    p.add_argument("-d", "--database", default=db)
    return p.parse_args()


def main() -> int:
    args = parse_args()
    if args.workers < 50:
        print(f"Error: --workers must be >= 50 (got {args.workers}).")
        return 1

    # Snapshot DB state before burst (reuse concurrency_proof.run_query via args.password alias)
    db_args = argparse.Namespace(
        host=args.host, port=args.port, socket=args.socket,
        user=args.user, password=args.password_db, database=args.database,
    )
    avail_before, assigns_before = (
        int(x)
        for x in run_query(
            db_args,
            "SELECT (SELECT COUNT(*) FROM operators o JOIN operator_current_locations l "
            "ON l.operator_id = o.operator_id WHERE o.duty_status = 'AVAILABLE'), "
            "(SELECT COUNT(*) FROM assignments);",
            skip_column_names=True,
        ).strip().split("\t")
    )
    if avail_before == 0:
        print("Error: 0 AVAILABLE operators in DB — cannot prove assignment concurrency.")
        return 1

    status, auth = post_json(f"{args.url}/api/auth/login", {"email": args.email, "password": args.password})
    if status != 200 or "token" not in auth:
        print(f"Login failed ({status}): {auth}")
        return 1
    token = auth["token"]

    barrier = threading.Barrier(args.workers)

    def fire(i: int) -> tuple[int, dict]:
        barrier.wait(timeout=30)
        return post_json(
            f"{args.url}/api/incidents",
            {"lat": 31.2001 + (i % 10) * 0.001, "lon": 29.9187, "severity": 1 + (i % 5), "description": f"API Burst #{i}"},
            token=token,
        )

    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        results = list(pool.map(fire, range(args.workers)))

    ok = [body for code, body in results if code == 201]
    errors = [(code, body) for code, body in results if code != 201]

    expected_min = min(args.workers, avail_before)
    deadline = time.monotonic() + 5.0
    while True:
        assigns_after = int(run_query(db_args, "SELECT COUNT(*) FROM assignments;", skip_column_names=True).strip())
        new_assignments = assigns_after - assigns_before
        remaining = deadline - time.monotonic()
        if new_assignments >= expected_min or remaining <= 0:
            break
        time.sleep(min(0.1, remaining))

    verify_sql = VERIFY_SQL_PATH.read_text(encoding="utf-8")
    print(f"201 Created: {len(ok)}/{args.workers} | New DB assignments: {new_assignments} (expected >= {expected_min}) | Errors: {len(errors)}")
    print(run_query(db_args, verify_sql, table=True).rstrip())

    violations = sum(
        int(re.split(r"\t+", line.strip())[1])
        for line in run_query(db_args, verify_sql, skip_column_names=True).strip().splitlines()
    )
    if errors or violations > 0 or new_assignments < expected_min:
        if errors:
            print("Sample error:", errors[0])
        print("RESULT: FAIL")
        return 1

    print("RESULT: PASS")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
