"""Unit and mock-integration tests for EDOS Phase 2 Benchmark Orchestrator (Member 5)."""

from __future__ import annotations

import asyncio
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from aiohttp import web

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))

import benchmark as bm


class TestBenchmarkHelpers(unittest.TestCase):
    def test_parse_jdbc_url_and_dotenv(self) -> None:
        host, port, db = bm.parse_jdbc_url("jdbc:mysql://192.168.1.50:3307/edos_prod?useSSL=false")
        self.assertEqual((host, port, db), ("192.168.1.50", 3307, "edos_prod"))

        with tempfile.TemporaryDirectory() as tmp:
            env_file = Path(tmp) / ".env"
            env_file.write_text("# comment\nDB_USER=edos_user\nDB_PASSWORD='secret'\n", encoding="utf-8")
            parsed = bm.load_dotenv(env_file)
            self.assertEqual(parsed["DB_USER"], "edos_user")
            self.assertEqual(parsed["DB_PASSWORD"], "secret")

    def test_verify_double_assignments_pass_and_fail(self) -> None:
        args = bm.parse_args(["--tier", "baseline"])
        clean_tsv = (
            "duplicate_incident_assignments\t0\n"
            "double_assigned_active_operators\t0\n"
            "incident_status_mismatches\t0\n"
            "operator_duty_status_mismatches\t0\n"
            "overlapping_operator_assignments\t0\n"
        )
        with mock.patch.object(bm, "run_mysql_query", side_effect=["table_out", clean_tsv]):
            res = bm.verify_double_assignments(args)
            self.assertTrue(res["passed"])
            self.assertEqual(res["total_violations"], 0)

        dirty_tsv = (
            "duplicate_incident_assignments\t1\n"
            "double_assigned_active_operators\t0\n"
            "incident_status_mismatches\t2\n"
            "operator_duty_status_mismatches\t0\n"
        )
        with mock.patch.object(bm, "run_mysql_query", side_effect=["table_out", dirty_tsv]):
            res_fail = bm.verify_double_assignments(args)
            self.assertFalse(res_fail["passed"])
            self.assertEqual(res_fail["total_violations"], 3)

    def test_reset_operational_db_executes_reset_sql(self) -> None:
        args = bm.parse_args(["--tier", "baseline", "--db-host", "10.0.0.5", "--db-port", "3306"])
        with mock.patch.object(bm, "run_mysql_query", return_value="") as m_query:
            bm.reset_operational_db(args)
            m_query.assert_called_once()
            self.assertIn("DELETE FROM assignments;", m_query.call_args[0][5])
            self.assertIn("UPDATE operators SET duty_status = 'AVAILABLE'", m_query.call_args[0][5])
            self.assertIn("UPDATE operators SET duty_status = 'OFF_DUTY'", m_query.call_args[0][5])


class TestMockBenchmarkRun(unittest.IsolatedAsyncioTestCase):
    async def test_end_to_end_benchmark_external_operators_flow(self) -> None:
        registered_emails: set[str] = {"admin.0001@edos.alex.eg"}
        created_incidents: list[dict] = []
        drain_checks = 0

        async def handle_health(request: web.Request) -> web.Response:
            return web.json_response({"status": "UP"})

        async def handle_login(request: web.Request) -> web.Response:
            body = await request.json()
            if body["email"] in registered_emails:
                role = "ADMIN" if body["email"].startswith("admin.") else "CITIZEN"
                return web.json_response({"token": f"tok-{body['email']}", "role": role})
            return web.json_response({"error": "not found"}, status=401)

        async def handle_signup(request: web.Request) -> web.Response:
            body = await request.json()
            registered_emails.add(body["email"])
            return web.json_response({"token": f"tok-{body['email']}", "role": "CITIZEN"}, status=201)

        async def handle_create_incident(request: web.Request) -> web.Response:
            body = await request.json()
            inc_id = len(created_incidents) + 1
            created_incidents.append(body)
            return web.json_response({"incidentId": inc_id, "status": "PENDING"}, status=201)

        async def handle_admin_operators(request: web.Request) -> web.Response:
            return web.json_response([{"operatorId": 1}, {"operatorId": 2}])

        async def handle_admin_incidents(request: web.Request) -> web.Response:
            nonlocal drain_checks
            # Preflight runs 3 calls (PENDING, ASSIGNED, ARRIVED) before incidents exist -> return []
            if not created_incidents:
                return web.json_response([])
            drain_checks += 1
            if drain_checks <= 2 and request.query.get("status") == "PENDING":
                return web.json_response([{"incidentId": 1, "status": "PENDING"}])
            return web.json_response([])

        async def handle_admin_stats(request: web.Request) -> web.Response:
            return web.json_response({"avgResponseTimeSec": 9.4, "incidentsPerHour": 240.0, "unitUtilizationPct": 42.0})

        app = web.Application()
        app.router.add_get("/actuator/health", handle_health)
        app.router.add_post("/api/auth/login", handle_login)
        app.router.add_post("/api/auth/signup", handle_signup)
        app.router.add_post("/api/incidents", handle_create_incident)
        app.router.add_get("/api/admin/operators", handle_admin_operators)
        app.router.add_get("/api/admin/incidents", handle_admin_incidents)
        app.router.add_get("/api/admin/stats", handle_admin_stats)

        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]

        with tempfile.TemporaryDirectory() as tmp:
            out_path = Path(tmp) / "before_tuning" / "baseline.json"
            args = bm.parse_args(
                [
                    "--base-url",
                    f"http://127.0.0.1:{port}",
                    "--tier",
                    "baseline",
                    "--tag",
                    "before_tuning",
                    "--output",
                    str(out_path),
                    "--external-operators",
                    "--min-operators",
                    "2",
                    "--incidents",
                    "6",
                    "--window-seconds",
                    "0.1",
                    "--citizen-start",
                    "1",
                    "--citizen-end",
                    "2",
                    "--seed",
                    "99",
                ]
            )

            with (
                mock.patch.object(bm, "reset_operational_db") as m_reset,
                mock.patch.object(
                    bm,
                    "verify_double_assignments",
                    return_value={"violations": {"duplicate_incident_assignments": 0}, "total_violations": 0, "passed": True},
                ) as m_verify,
            ):
                rc = await bm.run_benchmark(args)

            m_reset.assert_called_once()
            m_verify.assert_called_once()
            self.assertEqual(rc, 0)
            self.assertEqual(len(created_incidents), 6)

            saved = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["metadata"]["tier"], "baseline")
            self.assertEqual(saved["citizen"]["overall"]["incidents_succeeded"], 6)
            self.assertTrue(saved["drain"]["drained"])
            self.assertEqual(saved["drain"]["admin_stats"]["avgResponseTimeSec"], 9.4)
            self.assertTrue(saved["zero_double_assignment"]["passed"])

        await runner.cleanup()

    async def test_local_operator_stop_file_collects_metrics(self) -> None:
        async def handle_login(request: web.Request) -> web.Response:
            return web.json_response({"token": "tok-op-1", "role": "OPERATOR"})

        async def handle_ws(request: web.Request) -> web.WebSocketResponse:
            ws = web.WebSocketResponse()
            await ws.prepare(request)
            await ws.send_json({"v": 1, "type": "connected", "timestamp": "2026-12-23T00:00:00Z", "data": {}})
            async for _ in ws:
                pass
            return ws

        async def handle_duty_on(request: web.Request) -> web.Response:
            return web.json_response({"dutyStatus": "AVAILABLE"})

        async def handle_duty_off(request: web.Request) -> web.Response:
            return web.json_response({"dutyStatus": "OFF_DUTY"})

        async def handle_location(request: web.Request) -> web.Response:
            return web.json_response({"dutyStatus": "AVAILABLE"})

        app = web.Application()
        app.router.add_post("/api/auth/login", handle_login)
        app.router.add_get("/ws", handle_ws)
        app.router.add_post("/api/operators/duty/on", handle_duty_on)
        app.router.add_post("/api/operators/duty/off", handle_duty_off)
        app.router.add_put("/api/operators/location", handle_location)

        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            metrics_out = tmp_dir / "op_metrics.json"
            stop_file = tmp_dir / "op.stop"
            proc = await bm._spawn_operator_process(
                base_url=f"http://127.0.0.1:{port}",
                ws_url=None,
                tier="baseline",
                op_start=1,
                op_end=1,
                stagger_ms=0,
                password="Password123!",
                metrics_out=metrics_out,
                stop_file=stop_file,
                config_path=None,
            )
            await asyncio.sleep(1.5)
            await bm._stop_operator_process(proc, stop_file=stop_file, timeout_s=10.0)
            self.assertEqual(proc.returncode, 0)
            self.assertTrue(metrics_out.is_file())
            op_metrics = json.loads(metrics_out.read_text(encoding="utf-8"))
            self.assertGreaterEqual(op_metrics["overall"]["ws_connects"], 1)
            self.assertIn("duty_on", op_metrics["endpoints"])
            self.assertIn("duty_off", op_metrics["endpoints"])

        await runner.cleanup()


if __name__ == "__main__":
    unittest.main()
