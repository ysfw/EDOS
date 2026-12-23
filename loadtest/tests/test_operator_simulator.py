"""Unit and mock-integration tests for EDOS Phase 2 Load-Test Simulator (Member 4)."""

from __future__ import annotations

import asyncio
import json
import sys
import unittest
from pathlib import Path

from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import operator_simulator as op_sim
from sim_config import get_bounding_box, get_tier_config, load_simulation_config, resolve_graph_path
from street_router import StreetRouter, haversine_m, interpolate_along_route


class TestSimulationConfig(unittest.TestCase):
    def test_config_parameters_match_spec(self) -> None:
        cfg = load_simulation_config()
        bbox = get_bounding_box(cfg)

        # Verify ~2 km x 2 km bounding box in Alexandria
        ns_m = haversine_m(bbox.lat_min, bbox.lon_min, bbox.lat_max, bbox.lon_min)
        ew_m = haversine_m(bbox.lat_min, bbox.lon_min, bbox.lat_min, bbox.lon_max)
        self.assertAlmostEqual(ns_m, 2000.0, delta=60.0)
        self.assertAlmostEqual(ew_m, 2000.0, delta=60.0)

        op = cfg["operator_simulation"]
        self.assertEqual(op["speed_kmh"], 120.0)
        self.assertAlmostEqual(op["speed_mps"], 33.3333, places=2)
        self.assertEqual(op["location_update_min_s"], 2.0)
        self.assertEqual(op["location_update_max_s"], 3.0)
        self.assertEqual(op["on_scene_min_s"], 0.0)
        self.assertEqual(op["on_scene_max_s"], 2.0)

        baseline = get_tier_config(cfg, "baseline")
        self.assertEqual((baseline.operators, baseline.incidents, baseline.window_seconds), (100, 1000, 300))
        stress = get_tier_config(cfg, "stress")
        self.assertEqual((stress.operators, stress.incidents, stress.window_seconds), (500, 5000, 300))
        spike = get_tier_config(cfg, "spike")
        self.assertEqual((spike.operators, spike.incidents, spike.window_seconds), (1000, 1000, 30))


class TestStreetRouter(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cfg = load_simulation_config()
        cls.router = StreetRouter(resolve_graph_path(cfg))

    def test_graph_loaded_and_routing_works(self) -> None:
        self.assertGreater(len(self.router.nodes), 1000)
        p1 = self.router.nodes[0]
        p2 = self.router.nodes[len(self.router.nodes) // 2]
        waypoints, cum_dist = self.router.route(p1[0], p1[1], p2[0], p2[1])
        self.assertGreaterEqual(len(waypoints), 2)
        self.assertGreater(cum_dist[-1], 0.0)

        lat_mid, lon_mid, arrived_mid = interpolate_along_route(waypoints, cum_dist, cum_dist[-1] * 0.5)
        self.assertFalse(arrived_mid)
        self.assertTrue(31.19 <= lat_mid <= 31.22)
        self.assertTrue(29.92 <= lon_mid <= 29.96)

        lat_end, lon_end, arrived_end = interpolate_along_route(waypoints, cum_dist, cum_dist[-1] + 10.0)
        self.assertTrue(arrived_end)
        self.assertAlmostEqual(lat_end, waypoints[-1][0], places=5)
        self.assertAlmostEqual(lon_end, waypoints[-1][1], places=5)

    def test_random_point_stays_inside_bbox(self) -> None:
        bbox = get_bounding_box(load_simulation_config())
        import random
        rng = random.Random(123)
        for _ in range(100):
            lat, lon = self.router.random_point(rng)
            self.assertTrue(bbox.contains(lat, lon), f"Point outside bbox: {(lat, lon)}")


class TestOperatorSimulatorHelpers(unittest.TestCase):
    def test_derive_ws_url(self) -> None:
        self.assertEqual(op_sim.derive_ws_url("http://192.168.1.10:8080"), "ws://192.168.1.10:8080/ws")
        self.assertEqual(op_sim.derive_ws_url("https://edos.example.com/"), "wss://edos.example.com/ws")

    def test_metrics_summary(self) -> None:
        m = op_sim.MetricsCollector()
        for v in [10.0, 20.0, 30.0, 40.0, 100.0]:
            m.record_http("location_update", 200, v)
        s = m.summary()
        self.assertEqual(s["endpoints"]["location_update"]["count"], 5)
        self.assertEqual(s["endpoints"]["location_update"]["avg_ms"], 40.0)
        self.assertEqual(s["endpoints"]["location_update"]["p95_ms"], 100.0)


class TestMockOperatorLifecycle(unittest.IsolatedAsyncioTestCase):
    async def test_ws_connects_before_duty_on_and_handles_immediate_redispatch(self) -> None:
        events: list[str] = []
        ws_clients: list[web.WebSocketResponse] = []
        resolved_ids: list[int] = []

        async def handle_login(request: web.Request) -> web.Response:
            events.append("login")
            return web.json_response({"token": "fake-jwt-1", "userId": 1, "role": "OPERATOR"})

        async def handle_ws(request: web.Request) -> web.WebSocketResponse:
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            ws_clients.append(ws)
            events.append("ws_connected")
            await ws.send_json({"v": 1, "type": "connected", "timestamp": "2026-12-22T00:00:00Z", "data": {"userId": 1, "role": "OPERATOR"}})
            async for _ in ws:
                pass
            return ws

        async def handle_duty_on(request: web.Request) -> web.Response:
            events.append("duty_on")
            # Push assignment 101 twice (test deduplication)
            frame = {
                "v": 1,
                "type": "assignment_pushed",
                "timestamp": "2026-12-22T00:00:01Z",
                "data": {
                    "assignmentId": 101,
                    "incidentId": 201,
                    "operatorId": 1,
                    "status": "ASSIGNED",
                    "severity": 4,
                    "description": "Test incident 1",
                    "lat": 31.2020,
                    "lon": 29.9350,
                },
            }
            for ws in ws_clients:
                await ws.send_json(frame)
                await ws.send_json(frame)
            return web.json_response({"dutyStatus": "AVAILABLE"})

        async def handle_location(request: web.Request) -> web.Response:
            events.append("location")
            return web.json_response({"dutyStatus": "ON_MISSION"})

        async def handle_arrive(request: web.Request) -> web.Response:
            aid = int(request.match_info["aid"])
            events.append(f"arrive_{aid}")
            return web.json_response({"assignmentId": aid, "status": "ARRIVED"})

        async def handle_resolve(request: web.Request) -> web.Response:
            aid = int(request.match_info["aid"])
            events.append(f"resolve_{aid}")
            resolved_ids.append(aid)
            # Simulate immediate re-dispatch BEFORE /resolve HTTP response returns
            if aid == 101:
                for ws in ws_clients:
                    await ws.send_json(
                        {
                            "v": 1,
                            "type": "assignment_pushed",
                            "timestamp": "2026-12-22T00:00:05Z",
                            "data": {
                                "assignmentId": 102,
                                "incidentId": 202,
                                "operatorId": 1,
                                "status": "ASSIGNED",
                                "severity": 5,
                                "description": "Test incident 2",
                                "lat": 31.2021,
                                "lon": 29.9351,
                            },
                        }
                    )
            return web.json_response({"assignmentId": aid, "status": "RESOLVED"})

        async def handle_duty_off(request: web.Request) -> web.Response:
            events.append("duty_off")
            return web.json_response({"dutyStatus": "OFF_DUTY"})

        app = web.Application()
        app.router.add_post("/api/auth/login", handle_login)
        app.router.add_get("/ws", handle_ws)
        app.router.add_post("/api/operators/duty/on", handle_duty_on)
        app.router.add_post("/api/operators/duty/off", handle_duty_off)
        app.router.add_put("/api/operators/location", handle_location)
        app.router.add_post("/api/operators/assignments/{aid}/arrive", handle_arrive)
        app.router.add_post("/api/operators/assignments/{aid}/resolve", handle_resolve)

        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]

        cfg = load_simulation_config()
        # Speed up timing for unit test
        cfg["operator_simulation"]["speed_mps"] = 10000.0
        cfg["operator_simulation"]["location_update_min_s"] = 0.02
        cfg["operator_simulation"]["location_update_max_s"] = 0.03
        cfg["operator_simulation"]["on_scene_min_s"] = 0.01
        cfg["operator_simulation"]["on_scene_max_s"] = 0.02

        router = StreetRouter(resolve_graph_path(cfg))
        metrics = op_sim.MetricsCollector()
        stop_event = asyncio.Event()

        import aiohttp
        async with aiohttp.ClientSession() as session:
            op_task = asyncio.create_task(
                op_sim.run_operator(
                    idx=1,
                    session=session,
                    router=router,
                    base_url=f"http://127.0.0.1:{port}",
                    ws_url=f"ws://127.0.0.1:{port}/ws",
                    cfg=cfg,
                    password="Password123!",
                    metrics=metrics,
                    stop_event=stop_event,
                    stagger_delay_s=0.0,
                )
            )
            # Wait until both assignments 101 and 102 are resolved
            for _ in range(100):
                if len(resolved_ids) >= 2:
                    break
                await asyncio.sleep(0.05)
            stop_event.set()
            await asyncio.wait_for(op_task, timeout=5.0)

        await runner.cleanup()

        self.assertEqual(resolved_ids, [101, 102])
        self.assertEqual(metrics.assignments_received, 2)
        self.assertEqual(metrics.assignments_resolved, 2)
        self.assertLess(events.index("ws_connected"), events.index("duty_on"))
        self.assertIn("arrive_101", events)
        self.assertIn("resolve_101", events)
        self.assertIn("arrive_102", events)
        self.assertIn("resolve_102", events)


if __name__ == "__main__":
    unittest.main()
