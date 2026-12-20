#!/usr/bin/env python3
"""
EDOS Phase 1 Concurrency Proof
------------------------------
Opens N (default 60) simultaneous MySQL connections, synchronizes all workers
on a threading.Barrier so every connection fires `CALL sp_dispatch_next();` at
the exact same moment, then runs `scripts/verify_no_double_assignments.sql` to
prove zero double assignments and zero state-sync violations.

Zero external dependencies (Python 3 stdlib + `mysql` CLI).
Automatically reads DB settings from `.env` if present; CLI flags override.
"""

from __future__ import annotations

import argparse
import concurrent.futures
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
VERIFY_SQL_PATH = SCRIPT_DIR / "verify_no_double_assignments.sql"
SENTINEL = "__EDOS_DISPATCH_DONE__"


def load_dotenv(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if not path.is_file():
        return env
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        env[key] = value
    return env


def parse_jdbc_url(jdbc_url: str) -> tuple[str, int, str]:
    cleaned = jdbc_url.removeprefix("jdbc:")
    parsed = urlparse(cleaned)
    host = parsed.hostname or "127.0.0.1"
    port = parsed.port or 3306
    db = parsed.path.lstrip("/") or "edos"
    return host, port, db


def build_mysql_cmd(args: argparse.Namespace, batch: bool = True, skip_column_names: bool = False) -> list[str]:
    cmd = ["mysql", "-u", args.user]
    if args.socket:
        cmd.extend(["--socket", args.socket])
    else:
        cmd.extend(["--protocol=TCP", "-h", args.host, "-P", str(args.port)])
    if batch:
        cmd.append("--batch")
    if skip_column_names:
        cmd.append("--skip-column-names")
    cmd.append(args.database)
    return cmd


def mysql_env(password: str) -> dict[str, str]:
    env = os.environ.copy()
    if password:
        env["MYSQL_PWD"] = password
    else:
        env.pop("MYSQL_PWD", None)
    return env


def run_query(args: argparse.Namespace, sql: str, skip_column_names: bool = False, table: bool = False) -> str:
    cmd = build_mysql_cmd(args, batch=not table, skip_column_names=skip_column_names)
    if table:
        cmd.append("--table")
    proc = subprocess.run(
        cmd,
        input=sql,
        text=True,
        capture_output=True,
        env=mysql_env(args.password),
    )
    if proc.returncode != 0:
        raise RuntimeError(f"MySQL command failed:\n{proc.stderr.strip()}")
    return proc.stdout


def worker_dispatch(
    worker_id: int,
    args: argparse.Namespace,
    ready_barrier: threading.Barrier,
) -> dict[str, object]:
    """Pre-connect a MySQL session, wait on the barrier, then fire sp_dispatch_next()."""
    cmd = build_mysql_cmd(args, batch=True, skip_column_names=True)
    cmd.insert(1, "--unbuffered")
    proc = subprocess.Popen(
        cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        bufsize=1,
        env=mysql_env(args.password),
    )
    assert proc.stdin is not None and proc.stdout is not None and proc.stderr is not None

    try:
        # Ensure connection + authentication are complete BEFORE entering the barrier
        proc.stdin.write("SELECT 'READY';\n")
        proc.stdin.flush()
        ready_line = proc.stdout.readline().strip()
        if ready_line != "READY":
            err = proc.stderr.read().strip()
            ready_barrier.abort()
            return {"worker": worker_id, "status": "error", "error": err or f"Handshake failed: {ready_line!r}"}

        # Wait until ALL workers are connected and poised to fire together
        ready_barrier.wait()

        t0 = time.perf_counter()
        proc.stdin.write(f"CALL sp_dispatch_next();\nSELECT '{SENTINEL}';\n")
        proc.stdin.flush()

        rows: list[str] = []
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            stripped = line.strip()
            if stripped == SENTINEL:
                break
            if stripped:
                rows.append(stripped)
        latency_ms = (time.perf_counter() - t0) * 1000.0

        proc.stdin.close()
        stderr = proc.stderr.read().strip()
        rc = proc.wait(timeout=10)

        if rc != 0 or stderr:
            return {"worker": worker_id, "status": "error", "error": stderr or f"exit code {rc}", "latency_ms": latency_ms}

        if not rows:
            return {"worker": worker_id, "status": "empty", "latency_ms": latency_ms}

        cols = rows[0].split("\t")
        return {
            "worker": worker_id,
            "status": "dispatched",
            "assignment_id": int(cols[0]),
            "incident_id": int(cols[1]),
            "operator_id": int(cols[2]),
            "distance_m": float(cols[8]),
            "latency_ms": latency_ms,
        }
    except threading.BrokenBarrierError:
        return {"worker": worker_id, "status": "error", "error": "Barrier aborted by another worker"}
    finally:
        if proc.poll() is None:
            proc.kill()
            proc.wait()


def parse_args() -> argparse.Namespace:
    env_path = REPO_ROOT / "backend" / ".env"
    dotenv = load_dotenv(env_path if env_path.exists() else REPO_ROOT / ".env")
    jdbc_url = os.environ.get("DB_URL") or dotenv.get("DB_URL", "jdbc:mysql://127.0.0.1:3306/edos")
    default_host, default_port, default_db = parse_jdbc_url(jdbc_url)
    default_user = os.environ.get("DB_USER") or dotenv.get("DB_USER", "root")
    default_password = os.environ.get("DB_PASSWORD") or dotenv.get("DB_PASSWORD", "")

    parser = argparse.ArgumentParser(
        description="Fire N simultaneous sp_dispatch_next() calls and prove zero double assignments."
    )
    parser.add_argument("-n", "--workers", type=int, default=60, help="Simultaneous dispatch attempts (default: 60)")
    parser.add_argument("--host", default=default_host, help=f"MySQL host (default: {default_host})")
    parser.add_argument("--port", type=int, default=default_port, help=f"MySQL port (default: {default_port})")
    parser.add_argument("--socket", default=None, help="Optional MySQL Unix socket path (overrides host/port)")
    parser.add_argument("-u", "--user", default=default_user, help=f"MySQL user (default: {default_user})")
    parser.add_argument("-p", "--password", default=default_password, help="MySQL password (default: from .env / DB_PASSWORD)")
    parser.add_argument("-d", "--database", default=default_db, help=f"Database name (default: {default_db})")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.workers < 50:
        print(f"Warning: running with {args.workers} workers (< 50).", file=sys.stderr)

    # Snapshot pre-burst queue, fleet counts, and server max_connections
    counts_raw = run_query(
        args,
        "SELECT (SELECT COUNT(*) FROM incidents WHERE status = 'PENDING'), "
        "(SELECT COUNT(*) FROM operators o JOIN operator_current_locations l ON l.operator_id = o.operator_id "
        "WHERE o.duty_status = 'AVAILABLE'), "
        "@@max_connections;",
        skip_column_names=True,
    ).strip()
    pending_before, avail_before, max_connections = (int(x) for x in counts_raw.split("\t"))

    print("=== EDOS Phase 1 Concurrency Proof ===")
    print(f"Target DB         : {args.database} ({args.socket or f'{args.host}:{args.port}'})")
    print(f"Concurrent workers: {args.workers} (synchronized via barrier on pre-opened connections)")
    print(f"Before burst      : {pending_before} PENDING incidents, {avail_before} located AVAILABLE operators")

    if args.workers > max_connections - 5:
        print(
            f"\nError: requested {args.workers} simultaneous connections, but MySQL max_connections is {max_connections}.\n"
            f"Either lower -n (e.g. -n {min(100, max(50, max_connections - 10))}) or raise MySQL's limit first:\n"
            f"  mysql -h {args.host} -P {args.port} -u {args.user} -p -e \"SET GLOBAL max_connections = {args.workers + 50};\"",
            file=sys.stderr,
        )
        return 1

    barrier = threading.Barrier(args.workers)
    burst_start = time.perf_counter()
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = [pool.submit(worker_dispatch, i, args, barrier) for i in range(args.workers)]
        results = [f.result() for f in futures]
    burst_elapsed_ms = (time.perf_counter() - burst_start) * 1000.0

    dispatched = [r for r in results if r["status"] == "dispatched"]
    empty = [r for r in results if r["status"] == "empty"]
    errors = [r for r in results if r["status"] == "error"]

    incident_ids = [r["incident_id"] for r in dispatched]
    operator_ids = [r["operator_id"] for r in dispatched]
    assignment_ids = [r["assignment_id"] for r in dispatched]
    latencies = [float(r["latency_ms"]) for r in results if "latency_ms" in r]

    expected_dispatches = min(args.workers, pending_before, avail_before)

    print("\n--- Burst Results ---")
    print(f"Dispatched        : {len(dispatched)} (expected up to {expected_dispatches})")
    print(f"Empty (exhausted) : {len(empty)}")
    print(f"Errors            : {len(errors)}")
    print(f"Unique assignments: {len(set(assignment_ids))}/{len(assignment_ids)}")
    print(f"Unique incidents  : {len(set(incident_ids))}/{len(incident_ids)}")
    print(f"Unique operators  : {len(set(operator_ids))}/{len(operator_ids)}")
    if latencies:
        print(
            f"Call latency (ms) : min={min(latencies):.1f}, "
            f"avg={sum(latencies)/len(latencies):.1f}, max={max(latencies):.1f} "
            f"(wall={burst_elapsed_ms:.1f}ms)"
        )

    if errors:
        root_errors: dict[str, int] = {}
        aborted_count = 0
        for e in errors:
            msg = str(e["error"])
            if msg == "Barrier aborted by another worker":
                aborted_count += 1
            else:
                root_errors[msg] = root_errors.get(msg, 0) + 1
        print("\nErrors encountered:")
        for msg, count in list(root_errors.items())[:10]:
            print(f"  ({count}x) {msg}")
        if aborted_count:
            print(f"  ({aborted_count}x) Barrier aborted by another worker")

    # Run the standalone SQL verification query and display its formatted output
    verify_sql = VERIFY_SQL_PATH.read_text(encoding="utf-8")
    print(f"\n--- Verification SQL ({VERIFY_SQL_PATH.relative_to(REPO_ROOT)}) ---")
    print(run_query(args, verify_sql, table=True).rstrip())

    # Parse raw violation counts to determine exit code
    raw_checks = run_query(args, verify_sql, skip_column_names=True).strip().splitlines()
    violations = {}
    for line in raw_checks:
        name, cnt = re.split(r"\t+", line.strip())
        violations[name] = int(cnt)

    in_memory_double_assign = (
        len(set(incident_ids)) != len(incident_ids)
        or len(set(operator_ids)) != len(operator_ids)
        or len(set(assignment_ids)) != len(assignment_ids)
    )
    sql_violations = sum(violations.values())

    if (
        errors
        or in_memory_double_assign
        or sql_violations > 0
        or len(dispatched) != expected_dispatches
    ):
        print("\nRESULT: FAIL")
        return 1

    print("\nRESULT: PASS (all expected dispatches matched, zero double assignments, zero invariant violations)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
