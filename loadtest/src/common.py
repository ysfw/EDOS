"""Shared HTTP, authentication, and metrics helpers for EDOS Phase 2 load tests."""

from __future__ import annotations

import asyncio
import json
import time
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

import aiohttp


def percentile(sorted_vals: list[float], pct: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = min(int(round((pct / 100.0) * (len(sorted_vals) - 1))), len(sorted_vals) - 1)
    return sorted_vals[idx]


@dataclass
class BaseMetrics:
    latencies_ms: dict[str, list[float]] = field(default_factory=lambda: defaultdict(list))
    status_counts: dict[str, dict[int, int]] = field(default_factory=lambda: defaultdict(lambda: defaultdict(int)))
    errors: dict[str, int] = field(default_factory=lambda: defaultdict(int))

    def record_http(self, endpoint: str, status: int, elapsed_ms: float) -> None:
        self.latencies_ms[endpoint].append(elapsed_ms)
        self.status_counts[endpoint][status] += 1

    def record_error(self, endpoint: str) -> None:
        self.errors[endpoint] += 1

    def summarize_http(self) -> tuple[dict[str, Any], dict[str, Any]]:
        endpoints_summary: dict[str, Any] = {}
        all_latencies: list[float] = []
        for ep, vals in sorted(self.latencies_ms.items()):
            sorted_vals = sorted(vals)
            all_latencies.extend(sorted_vals)
            n = len(sorted_vals)
            endpoints_summary[ep] = {
                "count": n,
                "avg_ms": round(sum(sorted_vals) / n, 2) if n else 0.0,
                "p50_ms": round(percentile(sorted_vals, 50), 2),
                "p95_ms": round(percentile(sorted_vals, 95), 2),
                "p99_ms": round(percentile(sorted_vals, 99), 2),
                "max_ms": round(sorted_vals[-1], 2) if n else 0.0,
                "statuses": dict(self.status_counts[ep]),
                "errors": self.errors.get(ep, 0),
            }

        all_latencies.sort()
        total_n = len(all_latencies)
        overall_http = {
            "total_requests": total_n,
            "avg_ms": round(sum(all_latencies) / total_n, 2) if total_n else 0.0,
            "p95_ms": round(percentile(all_latencies, 95), 2),
            "p99_ms": round(percentile(all_latencies, 99), 2),
        }
        return overall_http, endpoints_summary


async def _http_json_once(
    session: aiohttp.ClientSession,
    method: str,
    url: str,
    endpoint_label: str,
    metrics: BaseMetrics,
    body: dict[str, Any] | None = None,
    token: str | None = None,
    timeout_s: float = 15.0,
) -> tuple[int, dict[str, Any], float]:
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
                return resp.status, {}, elapsed_ms
            try:
                return resp.status, json.loads(raw), elapsed_ms
            except json.JSONDecodeError:
                return resp.status, {"raw": raw}, elapsed_ms
    except (aiohttp.ClientError, asyncio.TimeoutError) as exc:
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        metrics.record_error(endpoint_label)
        return 0, {"error": str(exc) or exc.__class__.__name__}, elapsed_ms

    
async def http_json(session, method, url, endpoint_label, metrics, **kwargs):
    tries = 4 if endpoint_label in ("arrive", "resolve", "admin_incidents") else 1
    for _ in range(tries):
        result = await _http_json_once(session, method, url, endpoint_label, metrics, **kwargs)
        if result[0] != 0:
            break
        await asyncio.sleep(2)
    return result

async def authenticate_account(
    *,
    idx: int,
    role: str,
    full_name_prefix: str,
    email_template: str,
    session: aiohttp.ClientSession,
    base_url: str,
    endpoints_cfg: dict[str, Any],
    password: str,
    metrics: BaseMetrics,
) -> str | None:
    email = email_template.format(id=idx)
    login_url = f"{base_url}{endpoints_cfg['login_path']}"
    signup_url = f"{base_url}{endpoints_cfg['signup_path']}"

    status, data, _ = await http_json(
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
        s_status, s_data, _ = await http_json(
            session,
            "POST",
            signup_url,
            "auth_signup",
            metrics,
            body={
                "fullName": f"{full_name_prefix} {idx:04d}",
                "email": email,
                "password": password,
                "role": role,
            },
        )
        if s_status in (200, 201) and "token" in s_data:
            return str(s_data["token"])
        if s_status == 409:
            status2, data2, _ = await http_json(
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
