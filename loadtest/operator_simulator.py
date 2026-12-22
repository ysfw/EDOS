#!/usr/bin/env python3
"""EDOS Phase 2 Concurrent Operator Load-Test Simulator (Member 4).

Each simulated operator runs as an independent asyncio task with its own
account, JWT token, dedicated WebSocket reader coroutine, and REST workflow
driving along real Alexandria streets at 120 km/h (~33.33 m/s).
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import signal
import sys
import time
from collections import defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import aiohttp
from websockets.asyncio.client import connect as ws_connect
from websockets.exceptions import ConnectionClosed, InvalidStatus

from sim_config import get_tier_config, load_simulation_config, resolve_graph_path
from street_router import StreetRouter, haversine_m, interpolate_along_route


@dataclass
class MetricsCollector:
    latencies_ms: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    status_counts: dict[str, dict[int, int]] = field(default_factory=lambda: defaultdict(lambda: defaultdict(int)))
    errors: dict[str, int] = field(default_factory=lambda: defaultdict(int))
    assignments_received: int = 0
    assignments_resolved: int = 0
    ws_connects: int = 0
    ws_reconnects: int = 0
    ws_superseded: int = 0

    def record_http(self, endpoint: str, status: int, elapsed_ms: float) -> None:
        self.latencies_ms[endpoint].append(elapsed_ms)
        self.status_counts[endpoint][status] += 1

    def record_error(self, endpoint: str) -> None:
        self.errors[endpoint] += 1

    def summary(self) -> dict[str, Any]:
        endpoints_summary: dict[str, Any] = {}
        all_latencies: list[float] = []
        for ep, vals in sorted(self.latencies_ms.items()):
            sorted_vals = sorted(vals)
            all_latencies.extend(sorted_vals)
            n = len(sorted_vals)
            endpoints_summary[ep] = {
                "count": n,
                "avg_ms": round(sum(sorted_vals) / n, 2) if n else 0.0,
                "p50_ms": round(_percentile(sorted_vals, 50), 2),
                "p95_ms": round(_percentile(sorted_vals, 95), 2),
                "p99_ms": round(_percentile(sorted_vals, 99), 2),
                "max_ms": round(sorted_vals[-1], 2) if n else 0.0,
                "statuses": dict(self.status_counts[ep]),
                "errors": self.errors.get(ep, 0),
            }

        all_latencies.sort()
        total_n = len(all_latencies)
        return {
            "overall": {
                "total_requests": total_n,
                "avg_ms": round(sum(all_latencies) / total_n, 2) if total_n else 0.0,
                "p95_ms": round(_percentile(all_latencies, 95), 2),
                "p99_ms": round(_percentile(all_latencies, 99), 2),
                "assignments_received": self.assignments_received,
                "assignments_resolved": self.assignments_resolved,
                "ws_connects": self.ws_connects,
                "ws_reconnects": self.ws_reconnects,
                "ws_superseded": self.ws_superseded,
            },
            "endpoints": endpoints_summary,
        }


def _percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(int(round((pct / 100.0) * (len(sorted_vals) - 1))), len(sorted_vals) - 1)
    return sorted_vals[idx]


def derive_ws_url(base_url: str, ws_path: str = "/ws") -> str:
    parsed = urlparse(base_url.rstrip("/"))
    scheme = "wss" if parsed.scheme == "https" else "ws"
    return f"{scheme}://{parsed.netloc}{ws_path}"


async def http_json(
    session: aiohttp.ClientSession,
    method: str,
    url: str,
    endpoint_label: str,
    metrics: MetricsCollector,
    body: dict[str, Any] | None = None,
    token: str | None = None,
    timeout_s: float = 15.0,
) -> tuple[int, dict[str, Any]]:
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    t0 = time.perf_counter()
    try:
        async with session.request(
            method,
            url,
            json=body,
            headers=headers,
            timeout=aiohttp.ClientTimeout(total=timeout_s),
        ) as resp:
            raw = await resp.text()
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            metrics.record_http(endpoint_label, resp.status, elapsed_ms)
            if not raw:
                return resp.status, {}
            try:
                return resp.status, json.loads(raw)
            except json.JSONDecodeError:
                return resp.status, {"raw": raw}
    except (aiohttp.ClientError, asyncio.TimeoutError):
        metrics.record_error(endpoint_label)
        return 0, {}


async def authenticate_operator(
    idx: int,
    session: aiohttp.ClientSession,
    base_url: str,
    cfg: dict[str, Any],
    password: str,
    metrics: MetricsCollector,
) -> str | None:
    op_cfg = cfg["operator_simulation"]
    ep_cfg = cfg["endpoints"]
    email = op_cfg["email_template"].format(id=idx)

    login_url = f"{base_url}{ep_cfg['login_path']}"
    signup_url = f"{base_url}{ep_cfg['signup_path']}"

    status, data = await http_json(
        session,
        "POST",
        login_url,
        "auth_login",
        metrics,
        body={"email": email, "password": password},
    )
    if status == 200 and "token" in data:
        return str(data["token"])

    if status in (401, 404):
        s_status, s_data = await http_json(
            session,
            "POST",
            signup_url,
            "auth_signup",
            metrics,
            body={
                "fullName": f"Operator {idx:04d}",
                "email": email,
                "password": password,
                "role": "OPERATOR",
            },
        )
        if s_status in (200, 201) and "token" in s_data:
            return str(s_data["token"])
        if s_status == 409:
            status2, data2 = await http_json(
                session,
                "POST",
                login_url,
                "auth_login",
                metrics,
                body={"email": email, "password": password},
            )
            if status2 == 200 and "token" in data2:
                return str(data2["token"])

    return None


async def run_operator(
    idx: int,
    session: aiohttp.ClientSession,
    router: StreetRouter,
    base_url: str,
    ws_url: str,
    cfg: dict[str, Any],
    password: str,
    metrics: MetricsCollector,
    stop_event: asyncio.Event,
    stagger_delay_s: float,
) -> None:
    if stagger_delay_s > 0:
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=stagger_delay_s)
            return
        except asyncio.TimeoutError:
            pass

    rng = random.Random(idx * 7919 + int(time.time()))
    token = await authenticate_operator(idx, session, base_url, cfg, password, metrics)
    if not token:
        print(f"[op.{idx:04d}] authentication failed; stopping operator task", file=sys.stderr)
        return

    op_cfg = cfg["operator_simulation"]
    ep_cfg = cfg["endpoints"]
    speed_mps = float(op_cfg["speed_mps"])
    loc_min_s = float(op_cfg["location_update_min_s"])
    loc_max_s = float(op_cfg["location_update_max_s"])
    on_scene_min_s = float(op_cfg["on_scene_min_s"])
    on_scene_max_s = float(op_cfg["on_scene_max_s"])
    arrival_threshold_m = float(op_cfg["arrival_threshold_m"])

    cur_lat, cur_lon = router.random_point(rng)
    assignments: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
    seen_assignment_ids: set[int] = set()
    ws_ready = asyncio.Event()
    superseded = asyncio.Event()

    async def ws_reader() -> None:
        nonlocal token
        attempt = 0
        while not stop_event.is_set() and not superseded.is_set():
            try:
                async with ws_connect(
                    ws_url,
                    additional_headers={"Authorization": f"Bearer {token}"},
                    ping_interval=None,
                    close_timeout=5,
                ) as socket:
                    metrics.ws_connects += 1
                    attempt = 0
                    ws_ready.set()
                    async for raw_msg in socket:
                        if stop_event.is_set():
                            break
                        try:
                            frame = json.loads(raw_msg)
                        except json.JSONDecodeError:
                            continue
                        if frame.get("type") == "assignment_pushed":
                            assignment = frame.get("data") or {}
                            aid = assignment.get("assignmentId")
                            if aid is not None and aid not in seen_assignment_ids:
                                seen_assignment_ids.add(int(aid))
                                metrics.assignments_received += 1
                                await assignments.put(assignment)
            except ConnectionClosed as exc:
                if exc.code == 4001:
                    metrics.ws_superseded += 1
                    superseded.set()
                    ws_ready.set()
                    return
                metrics.ws_reconnects += 1
            except InvalidStatus as exc:
                metrics.ws_reconnects += 1
                if getattr(exc, "response", None) and exc.response.status_code == 401:
                    new_token = await authenticate_operator(idx, session, base_url, cfg, password, metrics)
                    if new_token:
                        token = new_token
            except (OSError, asyncio.TimeoutError):
                metrics.ws_reconnects += 1

            if stop_event.is_set() or superseded.is_set():
                return

            attempt += 1
            backoff = min(30.0, (0.5 * (2 ** min(attempt, 6))) * rng.uniform(0.5, 1.5))
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=backoff)
                return
            except asyncio.TimeoutError:
                pass

    async def rest_workflow() -> None:
        nonlocal cur_lat, cur_lon
        await ws_ready.wait()
        if stop_event.is_set() or superseded.is_set():
            return

        # Go on duty after WebSocket connection is established
        duty_st, _ = await http_json(
            session,
            "POST",
            f"{base_url}{ep_cfg['duty_on_path']}",
            "duty_on",
            metrics,
            body={"lat": cur_lat, "lon": cur_lon},
            token=token,
        )
        if duty_st == 409:
            # Already ON_MISSION from a prior run; recover active assignment if not pushed
            act_st, act_data = await http_json(
                session,
                "GET",
                f"{base_url}/api/operators/assignments/active",
                "active_assignment",
                metrics,
                token=token,
            )
            if act_st == 200 and act_data.get("assignmentId") is not None:
                aid = int(act_data["assignmentId"])
                if aid not in seen_assignment_ids:
                    seen_assignment_ids.add(aid)
                    await assignments.put(act_data)

        while not stop_event.is_set() and not superseded.is_set():
            # Wait for next assignment while sending periodic location pings
            assignment: dict[str, Any] | None = None
            while not stop_event.is_set() and not superseded.is_set():
                wait_s = rng.uniform(loc_min_s, loc_max_s)
                try:
                    assignment = await asyncio.wait_for(assignments.get(), timeout=wait_s)
                    break
                except asyncio.TimeoutError:
                    await http_json(
                        session,
                        "PUT",
                        f"{base_url}{ep_cfg['location_path']}",
                        "location_update",
                        metrics,
                        body={"lat": cur_lat, "lon": cur_lon},
                        token=token,
                    )

            if assignment is None or stop_event.is_set() or superseded.is_set():
                break

            aid = int(assignment["assignmentId"])
            inc_lat = float(assignment["lat"])
            inc_lon = float(assignment["lon"])
            already_arrived = assignment.get("status") == "ARRIVED"

            if not already_arrived:
                waypoints, cum_dist = router.route(cur_lat, cur_lon, inc_lat, inc_lon)
                drive_start = time.monotonic()

                while not stop_event.is_set() and not superseded.is_set():
                    step_s = rng.uniform(loc_min_s, loc_max_s)
                    try:
                        await asyncio.wait_for(stop_event.wait(), timeout=step_s)
                        break
                    except asyncio.TimeoutError:
                        pass

                    traveled_m = (time.monotonic() - drive_start) * speed_mps
                    cur_lat, cur_lon, arrived = interpolate_along_route(waypoints, cum_dist, traveled_m)

                    await http_json(
                        session,
                        "PUT",
                        f"{base_url}{ep_cfg['location_path']}",
                        "location_update",
                        metrics,
                        body={"lat": cur_lat, "lon": cur_lon},
                        token=token,
                    )

                    if arrived or haversine_m(cur_lat, cur_lon, inc_lat, inc_lon) <= arrival_threshold_m:
                        cur_lat, cur_lon = round(inc_lat, 6), round(inc_lon, 6)
                        break

                if stop_event.is_set() or superseded.is_set():
                    break

                arrive_path = ep_cfg["arrive_path_template"].format(assignment_id=aid)
                arr_st, _ = await http_json(
                    session,
                    "POST",
                    f"{base_url}{arrive_path}",
                    "arrive",
                    metrics,
                    token=token,
                )
                if arr_st not in (200, 409):
                    continue

            # Negligible on-scene time (0-2s)
            on_scene_s = rng.uniform(on_scene_min_s, on_scene_max_s)
            if on_scene_s > 0:
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=on_scene_s)
                    break
                except asyncio.TimeoutError:
                    pass

            resolve_path = ep_cfg["resolve_path_template"].format(assignment_id=aid)
            res_st, _ = await http_json(
                session,
                "POST",
                f"{base_url}{resolve_path}",
                "resolve",
                metrics,
                token=token,
            )
            if res_st == 200:
                metrics.assignments_resolved += 1

    reader_task = asyncio.create_task(ws_reader(), name=f"op-{idx}-ws")
    work_task = asyncio.create_task(rest_workflow(), name=f"op-{idx}-work")

    try:
        done, pending = await asyncio.wait(
            (reader_task, work_task),
            return_when=asyncio.FIRST_COMPLETED,
        )
        for t in done:
            exc = t.exception()
            if exc is not None and not isinstance(exc, asyncio.CancelledError):
                print(f"[op.{idx:04d}] task error: {exc}", file=sys.stderr)
    finally:
        for t in (reader_task, work_task):
            if not t.done():
                t.cancel()
        await asyncio.gather(reader_task, work_task, return_exceptions=True)

        # Best-effort duty/off on clean shutdown when idle
        if stop_event.is_set() and not superseded.is_set():
            await http_json(
                session,
                "POST",
                f"{base_url}{ep_cfg['duty_off_path']}",
                "duty_off",
                metrics,
                token=token,
                timeout_s=5.0,
            )


async def run_simulation(args: argparse.Namespace) -> int:
    cfg = load_simulation_config(args.config)
    tier = get_tier_config(cfg, args.tier)

    op_start = args.op_start
    op_end = args.op_end if args.op_end is not None else tier.operators
    if op_start < 1 or op_end < op_start:
        raise ValueError(f"Invalid operator ID range: {op_start}..{op_end}")

    base_url = args.base_url.rstrip("/")
    ws_url = args.ws_url or derive_ws_url(base_url, cfg["endpoints"]["ws_path"])
    graph_path = resolve_graph_path(cfg, args.config)
    router = StreetRouter(graph_path)
    metrics = MetricsCollector()
    stop_event = asyncio.Event()

    loop = asyncio.get_running_loop()
    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass

    count = op_end - op_start + 1
    print(
        f"Starting EDOS Operator Simulator | tier={tier.name} | operators={op_start}..{op_end} ({count}) | "
        f"base_url={base_url} | ws_url={ws_url} | graph_nodes={len(router.nodes)}"
    )

    connector = aiohttp.TCPConnector(limit=0, ttl_dns_cache=300)
    async with aiohttp.ClientSession(connector=connector) as session:
        stagger_s = max(0.0, args.stagger_ms / 1000.0)
        tasks = [
            asyncio.create_task(
                run_operator(
                    idx=idx,
                    session=session,
                    router=router,
                    base_url=base_url,
                    ws_url=ws_url,
                    cfg=cfg,
                    password=args.password,
                    metrics=metrics,
                    stop_event=stop_event,
                    stagger_delay_s=(idx - op_start) * stagger_s,
                )
            )
            for idx in range(op_start, op_end + 1)
        ]

        async def _progress_reporter() -> None:
            start_t = time.monotonic()
            while not stop_event.is_set():
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=15.0)
                    break
                except asyncio.TimeoutError:
                    elapsed = time.monotonic() - start_t
                    print(
                        f"[{elapsed:6.1f}s] ws_connects={metrics.ws_connects} "
                        f"ws_reconnects={metrics.ws_reconnects} "
                        f"received={metrics.assignments_received} "
                        f"resolved={metrics.assignments_resolved}"
                    )

        reporter = asyncio.create_task(_progress_reporter())

        try:
            if args.duration > 0:
                await asyncio.wait_for(stop_event.wait(), timeout=args.duration)
            else:
                await stop_event.wait()
        except (asyncio.TimeoutError, KeyboardInterrupt):
            pass
        finally:
            stop_event.set()
            reporter.cancel()
            await asyncio.gather(*tasks, reporter, return_exceptions=True)

    summary = metrics.summary()
    print("\n=== Operator Simulator Summary ===")
    print(json.dumps(summary, indent=2))

    if args.metrics_out:
        out_path = Path(args.metrics_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
        print(f"Saved metrics to {out_path}")

    return 0


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    cfg = load_simulation_config(os.getenv("SIM_CONFIG"))
    default_base = os.getenv("BASE_URL", cfg["endpoints"]["default_base_url"])
    default_tier = os.getenv("TIER", "baseline")
    default_op_start = int(os.getenv("OP_START", "1"))
    default_op_end_raw = os.getenv("OP_END")
    default_op_end = int(default_op_end_raw) if default_op_end_raw else None
    default_duration = float(os.getenv("DURATION_SECONDS", "0"))
    default_stagger = float(os.getenv("STAGGER_MS", "15"))
    default_pw = os.getenv("OP_PASSWORD", cfg["operator_simulation"]["default_password"])

    parser = argparse.ArgumentParser(description="EDOS Phase 2 Concurrent Operator Load-Test Simulator")
    parser.add_argument("--config", default=os.getenv("SIM_CONFIG"), help="Path to simulation_config.json")
    parser.add_argument("--base-url", default=default_base, help="Server REST base URL (e.g. http://192.168.1.10:8080)")
    parser.add_argument("--ws-url", default=os.getenv("WS_URL"), help="Override WebSocket URL (default derived from --base-url)")
    parser.add_argument("--tier", default=default_tier, choices=list(cfg["tiers"].keys()), help="Load test tier")
    parser.add_argument("--op-start", type=int, default=default_op_start, help="First operator ID (inclusive)")
    parser.add_argument("--op-end", type=int, default=default_op_end, help="Last operator ID (inclusive; defaults to tier operators)")
    parser.add_argument("--duration", type=float, default=default_duration, help="Run duration in seconds (0 = run until Ctrl+C)")
    parser.add_argument("--stagger-ms", type=float, default=default_stagger, help="Startup stagger per operator in ms")
    parser.add_argument("--password", default=default_pw, help="Operator account password")
    parser.add_argument("--metrics-out", default=os.getenv("METRICS_OUT"), help="Optional path to write JSON metrics summary")
    return parser.parse_args(argv)


def main() -> int:
    args = parse_args()
    try:
        return asyncio.run(run_simulation(args))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
