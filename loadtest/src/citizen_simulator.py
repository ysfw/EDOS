#!/usr/bin/env python3
"""EDOS Phase 2 Citizen Load-Test Generator (Member 5).

Reports emergency incidents at random locations inside the configured 2 km x 2 km
Alexandria bounding box (or street nodes) across each tier's time window:
  - baseline: 1,000 incidents spread uniformly over 5 min (300 s)
  - stress:   5,000 incidents spread uniformly over 5 min (300 s)
  - spike:    1,000 incidents fired in a concurrent burst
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
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

import aiohttp

from common import BaseMetrics, authenticate_account, http_json
from sim_config import (
    BoundingBox,
    get_bounding_box,
    get_tier_config,
    load_simulation_config,
    resolve_graph_path,
)
from street_router import StreetRouter


@dataclass
class RequestResult:
    index: int
    lat: float
    lon: float
    severity: int
    status: int
    latency_ms: float
    incident_id: int | None = None
    error: str | None = None


@dataclass
class CitizenMetrics(BaseMetrics):
    results: list[RequestResult] = field(default_factory=list)
    incidents_submitted: int = 0
    incidents_succeeded: int = 0
    incidents_failed: int = 0
    min_incident_id: int | None = None
    max_incident_id: int | None = None

    def record_incident_result(
        self,
        *,
        index: int,
        status: int,
        latency_ms: float,
        payload: dict[str, Any],
        response_data: dict[str, Any],
    ) -> None:
        self.incidents_submitted += 1
        inc_id: int | None = None
        err_msg: str | None = None

        if status in (200, 201):
            self.incidents_succeeded += 1
            raw_id = response_data.get("incidentId") or response_data.get("id")
            if isinstance(raw_id, int):
                inc_id = raw_id
                self.min_incident_id = inc_id if self.min_incident_id is None else min(self.min_incident_id, inc_id)
                self.max_incident_id = inc_id if self.max_incident_id is None else max(self.max_incident_id, inc_id)
        else:
            self.incidents_failed += 1
            err_msg = json.dumps(response_data)[:200] if response_data else f"http_{status}"

        self.results.append(
            RequestResult(
                index=index,
                lat=float(payload["lat"]),
                lon=float(payload["lon"]),
                severity=int(payload["severity"]),
                status=status,
                latency_ms=round(latency_ms, 2),
                incident_id=inc_id,
                error=err_msg,
            )
        )

    def summary(self, *, tier: str, dispatch_mode: str, target_incidents: int, duration_s: float) -> dict[str, Any]:
        overall_http, endpoints_summary = self.summarize_http()
        inc_ep = endpoints_summary.get("create_incident", {})
        ordered_results = sorted(self.results, key=lambda r: r.index)
        sample_errors = [
            f"#{r.index} status={r.status} err={r.error}"
            for r in ordered_results
            if r.status not in (200, 201)
        ][:10]

        return {
            "overall": {
                "tier": tier,
                "dispatch_mode": dispatch_mode,
                "target_incidents": target_incidents,
                "incidents_submitted": self.incidents_submitted,
                "incidents_succeeded": self.incidents_succeeded,
                "incidents_failed": self.incidents_failed,
                "min_incident_id": self.min_incident_id,
                "max_incident_id": self.max_incident_id,
                "actual_duration_s": round(duration_s, 3),
                "achieved_rps": round(self.incidents_submitted / duration_s, 2) if duration_s > 0 else 0.0,
                **overall_http,
                "create_incident_avg_ms": inc_ep.get("avg_ms", 0.0),
                "create_incident_p95_ms": inc_ep.get("p95_ms", 0.0),
            },
            "sample_errors": sample_errors,
            "endpoints": endpoints_summary,
            "results": [asdict(r) for r in ordered_results],
        }


def random_incident_payload(
    rng: random.Random,
    bbox: BoundingBox,
    cfg: dict[str, Any],
    router: StreetRouter | None = None,
    location_mode: str = "bbox",
) -> dict[str, Any]:
    cit_cfg = cfg["citizen_simulation"]
    severities = [int(s) for s in cit_cfg.get("severities", [1, 2, 3, 4, 5])]
    descriptions = list(
        cit_cfg.get(
            "descriptions",
            ["Emergency incident reported via mobile app"],
        )
    )

    if location_mode == "street" and router is not None:
        lat, lon = router.random_point(rng)
        for _ in range(10):
            if bbox.contains(lat, lon):
                break
            lat, lon = router.random_point(rng)
        else:
            lat = min(max(lat, bbox.lat_min), bbox.lat_max)
            lon = min(max(lon, bbox.lon_min), bbox.lon_max)
    else:
        lat = round(rng.uniform(bbox.lat_min, bbox.lat_max), 6)
        lon = round(rng.uniform(bbox.lon_min, bbox.lon_max), 6)

    return {
        "lat": lat,
        "lon": lon,
        "severity": rng.choice(severities),
        "description": rng.choice(descriptions),
    }


async def run_simulation(args: argparse.Namespace) -> int:
    cfg = load_simulation_config(args.config)
    tier = get_tier_config(cfg, args.tier)
    bbox = get_bounding_box(cfg)
    cit_cfg = cfg["citizen_simulation"]

    total_incidents = args.incidents if args.incidents is not None else tier.incidents
    window_seconds = args.window_seconds if args.window_seconds is not None else float(tier.window_seconds)
    dispatch_mode = args.dispatch_mode or tier.dispatch_mode
    location_mode = args.location_mode or str(cit_cfg.get("location_mode", "bbox"))
    max_concurrency = args.max_concurrency or int(cit_cfg.get("max_concurrency", 250))

    cit_start = args.citizen_start
    default_accounts = int(cit_cfg.get("accounts", 100))
    cit_end = args.citizen_end if args.citizen_end is not None else (cit_start + default_accounts - 1)
    if cit_start < 1 or cit_end < cit_start:
        raise ValueError(f"Invalid citizen ID range: {cit_start}..{cit_end}")
    if total_incidents < 1:
        raise ValueError(f"incidents must be >= 1, got {total_incidents}")

    base_url = args.base_url.rstrip("/")
    create_url = f"{base_url}{cfg['endpoints']['create_incident_path']}"
    router = StreetRouter(resolve_graph_path(cfg, args.config)) if location_mode == "street" else None
    metrics = CitizenMetrics()
    stop_event = asyncio.Event()
    rng = random.Random(args.seed if args.seed is not None else int(time.time()))

    loop = asyncio.get_running_loop()
    for sig_name in ("SIGINT", "SIGTERM"):
        sig = getattr(signal, sig_name, None)
        if sig is not None:
            try:
                loop.add_signal_handler(sig, stop_event.set)
            except NotImplementedError:
                pass

    print(
        f"Starting EDOS Citizen Load Generator | tier={tier.name} | mode={dispatch_mode} | "
        f"incidents={total_incidents} | window={window_seconds}s | citizens={cit_start}..{cit_end} | "
        f"location_mode={location_mode} | base_url={base_url}"
    )

    connector = aiohttp.TCPConnector(limit=0, ttl_dns_cache=300)
    async with aiohttp.ClientSession(connector=connector) as session:
        # Pre-authenticate citizen pool so signup/BCrypt cost does not skew incident latency
        auth_sem = asyncio.Semaphore(min(32, max_concurrency))

        async def _auth_one(cid: int) -> str | None:
            async with auth_sem:
                return await authenticate_account(
                    idx=cid,
                    role="CITIZEN",
                    full_name_prefix="Citizen",
                    email_template=cit_cfg["email_template"],
                    session=session,
                    base_url=base_url,
                    endpoints_cfg=cfg["endpoints"],
                    password=args.password,
                    metrics=metrics,
                )

        auth_results = await asyncio.gather(*[_auth_one(cid) for cid in range(cit_start, cit_end + 1)])
        tokens = [t for t in auth_results if t]
        if not tokens:
            print("ERROR: No citizen accounts authenticated; aborting.", file=sys.stderr)
            return 1
        print(f"Authenticated {len(tokens)}/{cit_end - cit_start + 1} citizen accounts.")

        req_sem = asyncio.Semaphore(max_concurrency)
        in_flight: list[asyncio.Task[None]] = []
        t_start = time.monotonic()

        async def _send_one(seq: int) -> None:
            token = tokens[seq % len(tokens)]
            payload = random_incident_payload(rng, bbox, cfg, router=router, location_mode=location_mode)
            async with req_sem:
                status, data, elapsed_ms = await http_json(
                    session,
                    "POST",
                    create_url,
                    "create_incident",
                    metrics,
                    body=payload,
                    token=token,
                )
                metrics.record_incident_result(
                    index=seq,
                    status=status,
                    latency_ms=elapsed_ms,
                    payload=payload,
                    response_data=data,
                )

        async def _progress_reporter() -> None:
            while not stop_event.is_set():
                try:
                    await asyncio.wait_for(stop_event.wait(), timeout=15.0)
                    break
                except asyncio.TimeoutError:
                    elapsed = time.monotonic() - t_start
                    print(
                        f"[{elapsed:6.1f}s] submitted={metrics.incidents_submitted}/{total_incidents} "
                        f"succeeded={metrics.incidents_succeeded} failed={metrics.incidents_failed}"
                    )

        reporter = asyncio.create_task(_progress_reporter())

        try:
            if dispatch_mode == "burst" or window_seconds <= 0:
                in_flight = [asyncio.create_task(_send_one(i)) for i in range(total_incidents)]
            else:
                interval = window_seconds / total_incidents
                for i in range(total_incidents):
                    if stop_event.is_set():
                        break
                    target_t = t_start + (i * interval)
                    delay = target_t - time.monotonic()
                    if delay > 0:
                        try:
                            await asyncio.wait_for(stop_event.wait(), timeout=delay)
                            break
                        except asyncio.TimeoutError:
                            pass
                    in_flight.append(asyncio.create_task(_send_one(i)))

            if in_flight:
                await asyncio.gather(*in_flight, return_exceptions=True)
        finally:
            stop_event.set()
            reporter.cancel()
            await asyncio.gather(reporter, return_exceptions=True)

        actual_duration = time.monotonic() - t_start

    summary = metrics.summary(
        tier=tier.name,
        dispatch_mode=dispatch_mode,
        target_incidents=total_incidents,
        duration_s=actual_duration,
    )
    print("\n=== Citizen Load Generator Summary ===")
    print(json.dumps(summary, indent=2))

    if args.metrics_out:
        out_path = Path(args.metrics_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(json.dumps(summary, indent=2), encoding="utf-8")
        print(f"Saved metrics to {out_path}")

    return 0 if metrics.incidents_failed == 0 else 2


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    cfg = load_simulation_config(os.getenv("SIM_CONFIG"))
    cit_cfg = cfg["citizen_simulation"]
    default_base = os.getenv("BASE_URL", cfg["endpoints"]["default_base_url"])
    default_tier = os.getenv("TIER", "baseline")
    default_incidents_raw = os.getenv("INCIDENTS")
    default_window_raw = os.getenv("WINDOW_SECONDS")
    default_mode = os.getenv("DISPATCH_MODE")
    default_cit_start = int(os.getenv("CITIZEN_START", "1"))
    default_cit_end_raw = os.getenv("CITIZEN_END")
    default_pw = os.getenv("CITIZEN_PASSWORD", cit_cfg["default_password"])
    default_loc_mode = os.getenv("LOCATION_MODE", cit_cfg.get("location_mode", "bbox"))
    default_conc = int(os.getenv("MAX_CONCURRENCY", str(cit_cfg.get("max_concurrency", 250))))
    default_seed_raw = os.getenv("SEED")

    parser = argparse.ArgumentParser(description="EDOS Phase 2 Citizen Load-Test Generator")
    parser.add_argument("--config", default=os.getenv("SIM_CONFIG"), help="Path to simulation_config.json")
    parser.add_argument("--base-url", default=default_base, help="Server REST base URL")
    parser.add_argument("--tier", default=default_tier, choices=list(cfg["tiers"].keys()), help="Load test tier")
    parser.add_argument("--incidents", type=int, default=int(default_incidents_raw) if default_incidents_raw else None, help="Override number of incidents to report")
    parser.add_argument("--window-seconds", type=float, default=float(default_window_raw) if default_window_raw else None, help="Override time window in seconds")
    parser.add_argument("--dispatch-mode", choices=["uniform", "burst"], default=default_mode, help="Override tier dispatch mode (uniform or burst)")
    parser.add_argument("--citizen-start", type=int, default=default_cit_start, help="First citizen ID (inclusive)")
    parser.add_argument("--citizen-end", type=int, default=int(default_cit_end_raw) if default_cit_end_raw else None, help="Last citizen ID (inclusive; defaults to citizen_start + accounts - 1)")
    parser.add_argument("--password", default=default_pw, help="Citizen account password")
    parser.add_argument("--location-mode", choices=["bbox", "street"], default=default_loc_mode, help="Random location generator mode (bbox or street)")
    parser.add_argument("--max-concurrency", type=int, default=default_conc, help="Max concurrent HTTP requests")
    parser.add_argument("--seed", type=int, default=int(default_seed_raw) if default_seed_raw else None, help="Optional PRNG seed for reproducible coordinates/severities")
    parser.add_argument("--metrics-out", default=os.getenv("METRICS_OUT"), help="Optional path to write JSON metrics")
    return parser.parse_args(argv)


def main() -> int:
    args = parse_args()
    try:
        return asyncio.run(run_simulation(args))
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
