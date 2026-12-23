#!/usr/bin/env python3
"""EDOS Phase 2 Benchmark Orchestrator (Member 5).

Coordinates end-to-end tier runs (baseline, stress, spike):
  1. Optional JVM/MySQL warmup mini-run (--warmup-run)
  2. Reset operational DB tables (default; opt-out with --no-reset-db)
  3. Pre-flight health & clean-state check via Admin API
  4. Start local operators (or wait for external LAN operators) until AVAILABLE
  5. Run Citizen load generator for the selected tier
  6. Poll Admin API until all active incidents drain (~7-8 min)
  7. Gracefully stop local operators and collect metrics
  8. Run scripts/verify_no_double_assignments.sql (default; opt-out with --no-verify-db)
  9. Save consolidated benchmark JSON report and print summary
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import aiohttp

from common import BaseMetrics, http_json
from sim_config import get_tier_config, load_simulation_config

SRC_DIR = Path(__file__).resolve().parent
LOADTEST_DIR = SRC_DIR.parent
REPO_ROOT = LOADTEST_DIR.parent
DEFAULT_VERIFY_SQL_PATH = REPO_ROOT / "scripts" / "verify_no_double_assignments.sql"
DEFAULT_RESULTS_DIR = LOADTEST_DIR / "results"

RESET_SQL = """
DELETE FROM assignments;
DELETE FROM incidents;
DELETE FROM operator_current_locations;
UPDATE operators SET duty_status = 'AVAILABLE' WHERE duty_status = 'ON_MISSION';
UPDATE operators SET duty_status = 'OFF_DUTY'  WHERE duty_status = 'AVAILABLE';
""".strip()


def load_dotenv(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}
    if not path.is_file():
        return env
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        env[key.strip()] = value.strip().strip('"').strip("'")
    return env


def parse_jdbc_url(jdbc_url: str) -> tuple[str, int, str]:
    cleaned = jdbc_url.removeprefix("jdbc:")
    parsed = urlparse(cleaned)
    return parsed.hostname or "127.0.0.1", parsed.port or 3306, parsed.path.lstrip("/") or "edos"


def run_mysql_query(
    host: str,
    port: int,
    user: str,
    password: str,
    database: str,
    sql: str,
    *,
    skip_column_names: bool = False,
    table: bool = False,
) -> str:
    cmd = ["mysql", "-u", user, "--protocol=TCP", "-h", host, "-P", str(port)]
    cmd.append("--table" if table else "--batch")
    if skip_column_names:
        cmd.append("--skip-column-names")
    cmd.append(database)

    env = os.environ.copy()
    if password:
        env["MYSQL_PWD"] = password
    else:
        env.pop("MYSQL_PWD", None)

    proc = subprocess.run(cmd, input=sql, text=True, capture_output=True, env=env)
    if proc.returncode != 0:
        raise RuntimeError(f"MySQL command failed: {proc.stderr.strip()}")
    return proc.stdout


def reset_operational_db(args: argparse.Namespace) -> None:
    print(f"[db-reset] Clearing operational tables on {args.db_host}:{args.db_port}/{args.db_name} ...")
    run_mysql_query(args.db_host, args.db_port, args.db_user, args.db_password, args.db_name, RESET_SQL)
    print("[db-reset] Operational tables cleared (accounts preserved).")


def verify_double_assignments(args: argparse.Namespace) -> dict[str, Any]:
    verify_sql_path = Path(args.verify_sql)
    verify_sql = verify_sql_path.read_text(encoding="utf-8")
    print(f"\n--- Verification SQL ({verify_sql_path}) ---")
    table_out = run_mysql_query(
        args.db_host, args.db_port, args.db_user, args.db_password, args.db_name, verify_sql, table=True
    )
    print(table_out.rstrip())

    raw_checks = (
        run_mysql_query(
            args.db_host, args.db_port, args.db_user, args.db_password, args.db_name, verify_sql, skip_column_names=True
        )
        .strip()
        .splitlines()
    )
    violations: dict[str, int] = {}
    for line in raw_checks:
        if not line.strip():
            continue
        name, cnt = re.split(r"\t+", line.strip())
        violations[name] = int(cnt)
    total = sum(violations.values())
    return {
        "violations": violations,
        "total_violations": total,
        "passed": total == 0,
    }


async def admin_login(
    session: aiohttp.ClientSession,
    base_url: str,
    cfg: dict[str, Any],
    email: str,
    password: str,
    metrics: BaseMetrics,
) -> str:
    login_url = f"{base_url}{cfg['endpoints']['login_path']}"
    status, data, _ = await http_json(
        session, "POST", login_url, "admin_login", metrics, body={"email": email, "password": password}, timeout_s=15.0
    )
    if status != 200 or not isinstance(data, dict) or "token" not in data:
        raise RuntimeError(f"Admin login failed ({status}): {data}")
    return str(data["token"])


async def fetch_active_incident_counts(
    session: aiohttp.ClientSession,
    base_url: str,
    cfg: dict[str, Any],
    admin_token: str,
    metrics: BaseMetrics,
) -> dict[str, int]:
    inc_path = cfg["endpoints"]["admin_incidents_path"]
    counts: dict[str, int] = {}
    for st_name in ("PENDING", "ASSIGNED", "ARRIVED"):
        code, body, _ = await http_json(
            session,
            "GET",
            f"{base_url}{inc_path}?status={st_name}&limit=5000",
            "admin_incidents",
            metrics,
            token=admin_token,
            timeout_s=15.0,
        )
        if code != 200:
            raise RuntimeError(f"Admin incidents query failed ({code}): {body}")
        counts[st_name] = len(body) if isinstance(body, list) else 0
    return counts


async def preflight_check(
    session: aiohttp.ClientSession,
    base_url: str,
    cfg: dict[str, Any],
    admin_token: str,
    metrics: BaseMetrics,
) -> None:
    health_url = f"{base_url}{cfg['endpoints']['health_path']}"
    h_code, h_body, _ = await http_json(session, "GET", health_url, "health_check", metrics, timeout_s=10.0)
    if h_code != 200:
        raise RuntimeError(f"Server health check failed ({h_code}): {h_body}")

    counts = await fetch_active_incident_counts(session, base_url, cfg, admin_token, metrics)
    active_total = sum(counts.values())
    if active_total > 0:
        raise RuntimeError(
            f"Database has leftover active incidents before run: {counts}. "
            "Run without --no-reset-db or clean up active incidents first."
        )
    print(f"[preflight] Server healthy | active incidents = 0 {counts}")


async def wait_for_operators_ready(
    session: aiohttp.ClientSession,
    base_url: str,
    cfg: dict[str, Any],
    admin_token: str,
    min_operators: int,
    timeout_sec: float,
    poll_interval_sec: float,
    metrics: BaseMetrics,
) -> int:
    ops_path = cfg["endpoints"]["admin_operators_path"]
    t0 = time.monotonic()
    deadline = t0 + timeout_sec
    last_count = 0
    while True:
        code, body, _ = await http_json(
            session,
            "GET",
            f"{base_url}{ops_path}?status=AVAILABLE",
            "admin_operators",
            metrics,
            token=admin_token,
            timeout_s=15.0,
        )
        if code != 200:
            raise RuntimeError(f"Admin operators query failed ({code}): {body}")
        last_count = len(body) if isinstance(body, list) else 0
        elapsed = time.monotonic() - t0
        print(f"[warmup] t+{elapsed:5.1f}s | AVAILABLE operators = {last_count}/{min_operators}", flush=True)
        if last_count >= min_operators:
            return last_count
        if time.monotonic() >= deadline:
            raise RuntimeError(
                f"Timed out after {timeout_sec}s waiting for {min_operators} AVAILABLE operators (got {last_count})."
            )
        await asyncio.sleep(poll_interval_sec)


async def wait_for_drain(
    session: aiohttp.ClientSession,
    base_url: str,
    cfg: dict[str, Any],
    admin_token: str,
    timeout_sec: float,
    poll_interval_sec: float,
    metrics: BaseMetrics,
) -> dict[str, Any]:
    stats_path = cfg["endpoints"]["admin_stats_path"]
    t0 = time.monotonic()
    deadline = t0 + timeout_sec
    last_counts: dict[str, int] = {}

    while True:
        counts = await fetch_active_incident_counts(session, base_url, cfg, admin_token, metrics)
        last_counts = counts
        active_total = sum(counts.values())
        elapsed = time.monotonic() - t0
        print(
            f"[drain] t+{elapsed:6.1f}s | PENDING={counts['PENDING']} "
            f"ASSIGNED={counts['ASSIGNED']} ARRIVED={counts['ARRIVED']}",
            flush=True,
        )
        if active_total == 0:
            _, stats_body, _ = await http_json(
                session,
                "GET",
                f"{base_url}{stats_path}?windowMinutes=60",
                "admin_stats",
                metrics,
                token=admin_token,
                timeout_s=15.0,
            )
            return {
                "drained": True,
                "drain_after_citizen_sec": round(elapsed, 2),
                "remaining": last_counts,
                "admin_stats": stats_body,
            }
        if time.monotonic() >= deadline:
            return {
                "drained": False,
                "drain_after_citizen_sec": round(elapsed, 2),
                "remaining": last_counts,
            }
        await asyncio.sleep(poll_interval_sec)


async def _spawn_operator_process(
    *,
    base_url: str,
    ws_url: str | None,
    tier: str,
    op_start: int,
    op_end: int,
    stagger_ms: float,
    password: str,
    metrics_out: Path,
    stop_file: Path,
    config_path: str | None,
) -> asyncio.subprocess.Process:
    cmd = [
        sys.executable,
        str(SRC_DIR / "operator_simulator.py"),
        "--base-url",
        base_url,
        "--tier",
        tier,
        "--op-start",
        str(op_start),
        "--op-end",
        str(op_end),
        "--stagger-ms",
        str(stagger_ms),
        "--password",
        password,
        "--metrics-out",
        str(metrics_out),
        "--stop-file",
        str(stop_file),
    ]
    if ws_url:
        cmd.extend(["--ws-url", ws_url])
    if config_path:
        cmd.extend(["--config", config_path])

    kwargs: dict[str, Any] = {}
    if os.name == "nt":
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP

    return await asyncio.create_subprocess_exec(*cmd, **kwargs)


async def _stop_operator_process(
    proc: asyncio.subprocess.Process,
    stop_file: Path | None = None,
    timeout_s: float = 20.0,
) -> None:
    if proc.returncode is not None:
        return
    try:
        if stop_file is not None:
            stop_file.write_text("stop", encoding="utf-8")
        elif os.name == "nt":
            proc.send_signal(signal.CTRL_BREAK_EVENT)
        else:
            proc.send_signal(signal.SIGINT)
        await asyncio.wait_for(proc.wait(), timeout=timeout_s)
    except (asyncio.TimeoutError, ProcessLookupError, OSError):
        try:
            proc.terminate()
            await asyncio.wait_for(proc.wait(), timeout=5.0)
        except (asyncio.TimeoutError, ProcessLookupError, OSError):
            proc.kill()
            await proc.wait()


async def _run_citizen_subprocess(
    *,
    base_url: str,
    tier: str,
    incidents: int | None,
    window_seconds: float | None,
    dispatch_mode: str | None,
    citizen_start: int,
    citizen_end: int | None,
    location_mode: str,
    max_concurrency: int,
    seed: int | None,
    metrics_out: Path,
    config_path: str | None,
) -> int:
    cmd = [
        sys.executable,
        str(SRC_DIR / "citizen_simulator.py"),
        "--base-url",
        base_url,
        "--tier",
        tier,
        "--citizen-start",
        str(citizen_start),
        "--location-mode",
        location_mode,
        "--max-concurrency",
        str(max_concurrency),
        "--metrics-out",
        str(metrics_out),
    ]
    if incidents is not None:
        cmd.extend(["--incidents", str(incidents)])
    if window_seconds is not None:
        cmd.extend(["--window-seconds", str(window_seconds)])
    if dispatch_mode:
        cmd.extend(["--dispatch-mode", dispatch_mode])
    if citizen_end is not None:
        cmd.extend(["--citizen-end", str(citizen_end)])
    if seed is not None:
        cmd.extend(["--seed", str(seed)])
    if config_path:
        cmd.extend(["--config", config_path])

    proc = await asyncio.create_subprocess_exec(*cmd)
    return await proc.wait()


async def _execute_cycle(
    *,
    session: aiohttp.ClientSession,
    args: argparse.Namespace,
    cfg: dict[str, Any],
    admin_token: str,
    metrics: BaseMetrics,
    tier: str,
    op_start: int,
    op_end: int,
    min_operators: int,
    incidents: int | None,
    window_seconds: float | None,
    external_operators: bool,
    tmp_dir: Path,
    label: str,
) -> tuple[dict[str, Any], dict[str, Any] | None, dict[str, Any]]:
    bm_cfg = cfg["benchmark"]
    op_metrics_path = tmp_dir / f"{label}_operator_metrics.json"
    op_stop_file = tmp_dir / f"{label}_operator.stop"
    cit_metrics_path = tmp_dir / f"{label}_citizen_metrics.json"

    op_proc: asyncio.subprocess.Process | None = None
    if not external_operators:
        print(f"[{label}] Spawning local operators {op_start}..{op_end} ...")
        op_proc = await _spawn_operator_process(
            base_url=args.base_url.rstrip("/"),
            ws_url=args.ws_url,
            tier=tier,
            op_start=op_start,
            op_end=op_end,
            stagger_ms=args.stagger_ms,
            password=args.op_password,
            metrics_out=op_metrics_path,
            stop_file=op_stop_file,
            config_path=args.config,
        )

    try:
        await wait_for_operators_ready(
            session=session,
            base_url=args.base_url.rstrip("/"),
            cfg=cfg,
            admin_token=admin_token,
            min_operators=min_operators,
            timeout_sec=args.warmup_timeout,
            poll_interval_sec=float(bm_cfg["warmup_poll_interval_sec"]),
            metrics=metrics,
        )

        test_start = time.monotonic()
        cit_rc = await _run_citizen_subprocess(
            base_url=args.base_url.rstrip("/"),
            tier=tier,
            incidents=incidents,
            window_seconds=window_seconds,
            dispatch_mode=args.dispatch_mode,
            citizen_start=args.citizen_start,
            citizen_end=args.citizen_end,
            location_mode=args.location_mode,
            max_concurrency=args.max_concurrency,
            seed=args.seed,
            metrics_out=cit_metrics_path,
            config_path=args.config,
        )
        if cit_rc != 0 and not cit_metrics_path.is_file():
            raise RuntimeError(f"Citizen simulator failed with exit code {cit_rc}")

        drain_info = await wait_for_drain(
            session=session,
            base_url=args.base_url.rstrip("/"),
            cfg=cfg,
            admin_token=admin_token,
            timeout_sec=args.drain_timeout,
            poll_interval_sec=float(bm_cfg["drain_poll_interval_sec"]),
            metrics=metrics,
        )
        drain_info["total_test_duration_sec"] = round(time.monotonic() - test_start, 2)
    finally:
        if op_proc is not None:
            print(f"[{label}] Stopping local operator simulator ...")
            await _stop_operator_process(op_proc, stop_file=op_stop_file)

    citizen_raw = json.loads(cit_metrics_path.read_text(encoding="utf-8"))
    citizen_summary = {
        "overall": citizen_raw.get("overall", {}),
        "sample_errors": citizen_raw.get("sample_errors", []),
        "endpoints": citizen_raw.get("endpoints", {}),
    }
    operator_summary = json.loads(op_metrics_path.read_text(encoding="utf-8")) if op_metrics_path.is_file() else None
    return citizen_summary, operator_summary, drain_info


def print_benchmark_summary(report: dict[str, Any]) -> None:
    meta = report["metadata"]
    cit = report["citizen"]["overall"]
    op = (report.get("operator") or {}).get("overall")
    drain = report["drain"]
    zda = report.get("zero_double_assignment")

    print("\n================ EDOS BENCHMARK REPORT ================")
    print(f"Tier                 : {meta['tier']} (tag={meta['tag']})")
    print(f"Citizen Incidents    : {cit.get('incidents_succeeded')}/{cit.get('incidents_submitted')} (failed={cit.get('incidents_failed')})")
    print(f"Citizen API Latency  : avg={cit.get('create_incident_avg_ms')} ms | p95={cit.get('create_incident_p95_ms')} ms | rps={cit.get('achieved_rps')}")
    if op:
        print(
            f"Operator API Latency : avg={op.get('avg_ms')} ms | p95={op.get('p95_ms')} ms | "
            f"resolved={op.get('assignments_resolved')}/{op.get('assignments_received')}"
        )
    print(f"Backlog Drain        : drained={drain['drained']} | total_duration={drain.get('total_test_duration_sec')} s")
    if zda is not None:
        print(f"Zero Double Assign   : passed={zda['passed']} | violations={zda['total_violations']}")
    print("=======================================================")


async def run_benchmark(args: argparse.Namespace) -> int:
    cfg = load_simulation_config(args.config)
    tier_cfg = get_tier_config(cfg, args.tier)
    bm_cfg = cfg["benchmark"]
    base_url = args.base_url.rstrip("/")
    metrics = BaseMetrics()

    op_start = args.op_start
    op_end = args.op_end if args.op_end is not None else tier_cfg.operators
    min_operators = args.min_operators if args.min_operators is not None else (op_end - op_start + 1)

    connector = aiohttp.TCPConnector(limit=0, ttl_dns_cache=300)
    async with aiohttp.ClientSession(connector=connector) as session:
        admin_token = await admin_login(session, base_url, cfg, args.admin_email, args.admin_password, metrics)

        with tempfile.TemporaryDirectory(prefix="edos_bm_") as tmp:
            tmp_dir = Path(tmp)

            # 1. Optional JVM/MySQL warmup run
            if args.warmup_run:
                warmup_ops = min(int(bm_cfg["warmup_run_operators"]), tier_cfg.operators)
                warmup_inc = int(bm_cfg["warmup_run_incidents"])
                warmup_win = float(bm_cfg["warmup_run_window_sec"])
                print(f"[warmup-run] Running smoke warmup ({warmup_ops} ops, {warmup_inc} incidents in {warmup_win}s) ...")
                await _execute_cycle(
                    session=session,
                    args=args,
                    cfg=cfg,
                    admin_token=admin_token,
                    metrics=metrics,
                    tier=tier_cfg.name,
                    op_start=1,
                    op_end=warmup_ops,
                    min_operators=warmup_ops,
                    incidents=warmup_inc,
                    window_seconds=warmup_win,
                    external_operators=False,
                    tmp_dir=tmp_dir,
                    label="warmup",
                )

            # 2. Reset operational DB tables (default)
            if args.reset_db:
                reset_operational_db(args)

            # 3. Pre-flight health & clean-state check
            await preflight_check(session, base_url, cfg, admin_token, metrics)

            # 4-7. Run operators + citizen load + drain + shutdown
            citizen_summary, operator_summary, drain_info = await _execute_cycle(
                session=session,
                args=args,
                cfg=cfg,
                admin_token=admin_token,
                metrics=metrics,
                tier=tier_cfg.name,
                op_start=op_start,
                op_end=op_end,
                min_operators=min_operators,
                incidents=args.incidents,
                window_seconds=args.window_seconds,
                external_operators=args.external_operators,
                tmp_dir=tmp_dir,
                label=tier_cfg.name,
            )

    # 8. Zero-double-assignment SQL verification (default)
    zda_result = verify_double_assignments(args) if args.verify_db else None

    # 9. Save consolidated report
    report: dict[str, Any] = {
        "metadata": {
            "timestamp_utc": datetime.now(timezone.utc).isoformat(),
            "tier": tier_cfg.name,
            "tag": args.tag,
            "base_url": base_url,
            "external_operators": args.external_operators,
            "reset_db": args.reset_db,
            "verify_db": args.verify_db,
        },
        "citizen": citizen_summary,
        "operator": operator_summary,
        "drain": drain_info,
        "zero_double_assignment": zda_result,
    }

    print_benchmark_summary(report)

    out_path = Path(args.output) if args.output else (DEFAULT_RESULTS_DIR / args.tag / f"{tier_cfg.name}.json")
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Saved benchmark report to {out_path}")

    if citizen_summary["overall"].get("incidents_failed", 0) > 0:
        return 2
    if not drain_info.get("drained"):
        return 3
    if zda_result is not None and not zda_result["passed"]:
        return 4
    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    cfg = load_simulation_config(os.environ.get("SIM_CONFIG"))
    bm_cfg = cfg["benchmark"]
    cit_cfg = cfg["citizen_simulation"]
    op_cfg = cfg["operator_simulation"]

    env_path = REPO_ROOT / "backend" / ".env"
    dotenv = load_dotenv(env_path if env_path.exists() else REPO_ROOT / ".env")
    jdbc_url = os.environ.get("DB_URL") or dotenv.get("DB_URL", "jdbc:mysql://127.0.0.1:3306/edos")
    db_host, db_port, db_name = parse_jdbc_url(jdbc_url)

    op_end_env = os.environ.get("OP_END")
    min_ops_env = os.environ.get("MIN_OPERATORS")
    incidents_env = os.environ.get("INCIDENTS")
    window_env = os.environ.get("WINDOW_SECONDS")
    cit_end_env = os.environ.get("CITIZEN_END")
    seed_env = os.environ.get("SEED")

    p = argparse.ArgumentParser(description="EDOS Phase 2 Benchmark Orchestrator (M5)")
    p.add_argument("--config", default=os.environ.get("SIM_CONFIG"), help="Path to simulation_config.json")
    p.add_argument("--base-url", default=os.environ.get("BASE_URL", cfg["endpoints"]["default_base_url"]), help="Server REST base URL")
    p.add_argument("--ws-url", default=os.environ.get("WS_URL"), help="Override WebSocket URL for local operators")
    p.add_argument("--tier", choices=list(cfg["tiers"].keys()), default=os.environ.get("TIER", "baseline"), help="Load test tier")
    p.add_argument("--tag", default=os.environ.get("BENCHMARK_TAG", "before_tuning"), help="Result subfolder tag (e.g. before_tuning, after_tuning)")
    p.add_argument("--output", default=os.environ.get("BENCHMARK_OUT"), help="Optional explicit output JSON report path")

    p.add_argument("--warmup-run", action="store_true", help="Run a short smoke warmup before resetting DB and starting benchmark")
    p.add_argument("--no-reset-db", dest="reset_db", action="store_false", default=True, help="Skip pre-run operational DB reset")
    p.add_argument("--no-verify-db", dest="verify_db", action="store_false", default=True, help="Skip post-run verify_no_double_assignments.sql")

    p.add_argument("--external-operators", action="store_true", help="Do not spawn local operators (use operators running on LAN machines)")
    p.add_argument("--op-start", type=int, default=int(os.environ.get("OP_START", "1")), help="First local operator ID")
    p.add_argument("--op-end", type=int, default=int(op_end_env) if op_end_env else None, help="Last local operator ID (defaults to tier operators)")
    p.add_argument("--min-operators", type=int, default=int(min_ops_env) if min_ops_env else None, help="Minimum AVAILABLE operators required before firing incidents")
    p.add_argument("--stagger-ms", type=float, default=float(os.environ.get("STAGGER_MS", "15")), help="Operator startup stagger in ms")
    p.add_argument("--op-password", default=os.environ.get("OP_PASSWORD", op_cfg["default_password"]), help="Operator password")

    p.add_argument("--incidents", type=int, default=int(incidents_env) if incidents_env else None, help="Override citizen incident count")
    p.add_argument("--window-seconds", type=float, default=float(window_env) if window_env else None, help="Override citizen time window in seconds")
    p.add_argument("--dispatch-mode", choices=("uniform", "burst"), default=os.environ.get("DISPATCH_MODE"), help="Override dispatch mode")
    p.add_argument("--citizen-start", type=int, default=int(os.environ.get("CITIZEN_START", "1")), help="First citizen ID")
    p.add_argument("--citizen-end", type=int, default=int(cit_end_env) if cit_end_env else None, help="Last citizen ID")
    p.add_argument("--location-mode", choices=("bbox", "street"), default=os.environ.get("LOCATION_MODE", cit_cfg.get("location_mode", "bbox")), help="Citizen location mode")
    p.add_argument("--max-concurrency", type=int, default=int(os.environ.get("MAX_CONCURRENCY", str(cit_cfg.get("max_concurrency", 250)))), help="Max concurrent citizen requests")
    p.add_argument("--seed", type=int, default=int(seed_env) if seed_env else None, help="Optional PRNG seed")

    p.add_argument("--admin-email", default=os.environ.get("ADMIN_EMAIL", bm_cfg["admin_email"]), help="Admin account email")
    p.add_argument("--admin-password", default=os.environ.get("ADMIN_PASSWORD", bm_cfg["admin_password"]), help="Admin account password")
    p.add_argument("--warmup-timeout", type=float, default=float(bm_cfg["warmup_timeout_sec"]), help="Operator readiness timeout in seconds")
    p.add_argument("--drain-timeout", type=float, default=float(bm_cfg["drain_timeout_sec"]), help="Backlog drain timeout in seconds")

    p.add_argument("--verify-sql", default=str(DEFAULT_VERIFY_SQL_PATH), help="Path to verify_no_double_assignments.sql")
    p.add_argument("--db-host", default=db_host, help="MySQL host")
    p.add_argument("--db-port", type=int, default=db_port, help="MySQL port")
    p.add_argument("--db-user", default=os.environ.get("DB_USER") or dotenv.get("DB_USER", "root"), help="MySQL user")
    p.add_argument("--db-password", default=os.environ.get("DB_PASSWORD") or dotenv.get("DB_PASSWORD", ""), help="MySQL password")
    p.add_argument("--db-name", default=db_name, help="MySQL database name")
    return p.parse_args(argv)


def main() -> int:
    args = parse_args()
    try:
        return asyncio.run(run_benchmark(args))
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    raise SystemExit(main())
