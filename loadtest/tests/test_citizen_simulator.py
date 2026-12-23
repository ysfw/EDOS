"""Unit and mock-integration tests for EDOS Phase 2 Citizen Load-Test Generator (Member 5)."""

from __future__ import annotations

import json
import random
import sys
import tempfile
import unittest
from pathlib import Path

from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import citizen_simulator as cit_sim
from sim_config import get_bounding_box, get_tier_config, load_simulation_config, resolve_graph_path
from street_router import StreetRouter


class TestCitizenConfigAndPayload(unittest.TestCase):
    def test_tier_dispatch_modes_and_citizen_config(self) -> None:
        cfg = load_simulation_config()
        self.assertEqual(get_tier_config(cfg, "baseline").dispatch_mode, "uniform")
        self.assertEqual(get_tier_config(cfg, "stress").dispatch_mode, "uniform")
        self.assertEqual(get_tier_config(cfg, "spike").dispatch_mode, "burst")

        cit_cfg = cfg["citizen_simulation"]
        self.assertGreaterEqual(int(cit_cfg["accounts"]), 1)
        self.assertEqual(cit_cfg["severities"], [1, 2, 3, 4, 5])
        self.assertTrue(cit_cfg["descriptions"])

    def test_random_incident_payload_bbox_and_street(self) -> None:
        cfg = load_simulation_config()
        bbox = get_bounding_box(cfg)
        router = StreetRouter(resolve_graph_path(cfg))
        rng = random.Random(42)

        for mode in ("bbox", "street"):
            for _ in range(25):
                payload = cit_sim.random_incident_payload(rng, bbox, cfg, router=router, location_mode=mode)
                self.assertTrue(bbox.contains(payload["lat"], payload["lon"]), f"Out of bbox in {mode}: {payload}")
                self.assertIn(payload["severity"], [1, 2, 3, 4, 5])
                self.assertTrue(1 <= len(payload["description"]) <= 500)

    def test_metrics_summary_with_sample_errors_and_results(self) -> None:
        m = cit_sim.CitizenMetrics()
        for idx, lat_ms in enumerate([10.0, 20.0, 30.0, 40.0, 100.0]):
            status = 500 if idx == 2 else 201
            resp = {"error": "db_timeout"} if status == 500 else {"incidentId": 100 + idx}
            m.record_http("create_incident", status, lat_ms)
            m.record_incident_result(
                index=idx,
                status=status,
                latency_ms=lat_ms,
                payload={"lat": 31.201, "lon": 29.935, "severity": (idx % 5) + 1},
                response_data=resp,
            )

        s = m.summary(tier="baseline", dispatch_mode="uniform", target_incidents=5, duration_s=2.0)
        self.assertEqual(s["overall"]["incidents_submitted"], 5)
        self.assertEqual(s["overall"]["incidents_succeeded"], 4)
        self.assertEqual(s["overall"]["incidents_failed"], 1)
        self.assertEqual(s["overall"]["min_incident_id"], 100)
        self.assertEqual(s["overall"]["max_incident_id"], 104)
        self.assertEqual(s["overall"]["create_incident_avg_ms"], 40.0)
        self.assertEqual(s["overall"]["create_incident_p95_ms"], 100.0)

        self.assertEqual(len(s["sample_errors"]), 1)
        self.assertIn("#2 status=500", s["sample_errors"][0])
        self.assertIn("db_timeout", s["sample_errors"][0])

        self.assertEqual(len(s["results"]), 5)
        self.assertEqual(s["results"][2]["index"], 2)
        self.assertEqual(s["results"][2]["status"], 500)
        self.assertEqual(s["results"][2]["lat"], 31.201)
        self.assertEqual(s["results"][2]["lon"], 29.935)
        self.assertEqual(s["results"][2]["severity"], 3)


class TestMockCitizenSimulation(unittest.IsolatedAsyncioTestCase):
    async def _run_against_mock(self, dispatch_mode: str, total_incidents: int, window_s: float) -> tuple[int, dict]:
        registered_emails: set[str] = set()
        received_incidents: list[dict] = []
        next_inc_id = 1

        async def handle_login(request: web.Request) -> web.Response:
            body = await request.json()
            if body["email"] in registered_emails:
                return web.json_response({"token": f"tok-{body['email']}", "role": "CITIZEN"})
            return web.json_response({"error": "not found"}, status=401)

        async def handle_signup(request: web.Request) -> web.Response:
            body = await request.json()
            registered_emails.add(body["email"])
            return web.json_response({"token": f"tok-{body['email']}", "role": "CITIZEN"}, status=201)

        async def handle_create_incident(request: web.Request) -> web.Response:
            nonlocal next_inc_id
            auth = request.headers.get("Authorization", "")
            if not auth.startswith("Bearer tok-"):
                return web.json_response({"error": "unauthorized"}, status=401)
            body = await request.json()
            inc_id = next_inc_id
            next_inc_id += 1
            received_incidents.append(body)
            return web.json_response({"incidentId": inc_id, "status": "PENDING"}, status=201)

        app = web.Application()
        app.router.add_post("/api/auth/login", handle_login)
        app.router.add_post("/api/auth/signup", handle_signup)
        app.router.add_post("/api/incidents", handle_create_incident)

        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]

        with tempfile.TemporaryDirectory() as tmpdir:
            metrics_path = Path(tmpdir) / "citizen_metrics.json"
            args = cit_sim.parse_args(
                [
                    "--base-url",
                    f"http://127.0.0.1:{port}",
                    "--tier",
                    "baseline",
                    "--incidents",
                    str(total_incidents),
                    "--window-seconds",
                    str(window_s),
                    "--dispatch-mode",
                    dispatch_mode,
                    "--citizen-start",
                    "1",
                    "--citizen-end",
                    "4",
                    "--seed",
                    "123",
                    "--metrics-out",
                    str(metrics_path),
                ]
            )
            exit_code = await cit_sim.run_simulation(args)
            saved = json.loads(metrics_path.read_text(encoding="utf-8"))

        await runner.cleanup()
        self.assertEqual(len(received_incidents), total_incidents)
        return exit_code, saved

    async def test_uniform_and_burst_modes(self) -> None:
        code_u, metrics_u = await self._run_against_mock("uniform", total_incidents=12, window_s=0.25)
        self.assertEqual(code_u, 0)
        self.assertEqual(metrics_u["overall"]["incidents_succeeded"], 12)
        self.assertEqual(metrics_u["overall"]["dispatch_mode"], "uniform")
        self.assertEqual(len(metrics_u["results"]), 12)
        self.assertEqual(metrics_u["sample_errors"], [])

        code_b, metrics_b = await self._run_against_mock("burst", total_incidents=15, window_s=1.0)
        self.assertEqual(code_b, 0)
        self.assertEqual(metrics_b["overall"]["incidents_succeeded"], 15)
        self.assertEqual(metrics_b["overall"]["dispatch_mode"], "burst")
        self.assertEqual(len(metrics_b["results"]), 15)


if __name__ == "__main__":
    unittest.main()
