# EDOS
A real-time emergency dispatch optimization platform that connects mobile citizen reports with the optimal rapid-response unit, complete with a live administrative map dashboard.

## Phase 2 server setup

Use Java 21, Maven, and MySQL 8. The Phase 1 `backend/.env` settings still work. For a new configuration, copy `backend/.env.example` to `backend/.env` and fill in the database credentials and JWT secret.

Before starting the Phase 2 JAR, drain the previous server and re-apply the idempotent stored procedure migration to the existing EDOS schema. Use the host, port, user, and database from `backend/.env` in place of the example values as needed.

```bash
mysql --protocol=TCP -h localhost -P 3306 -u root -p edos < migrations/002_procedures.sql
cd backend
mvn package
ulimit -n 16384
java -jar target/edos-server-0.1.0.jar
```

On Machine 1, confirm the server process has a file descriptor limit of at least 16,384 with `ulimit -n` before the benchmark. Tomcat defaults to 4,096 connections and a 1,000-entry accept queue. Allocate JVM and MySQL memory for the host, and use the optional overrides in `.env.example` for the deployment. Keep access logs free of query strings. `/actuator/health` is public and `/actuator/metrics` requires an Admin JWT.

See the [Phase 2 WebSocket contract](docs/websocket-contract.md) for authentication, events, and client recovery. Incident reporting returns `PENDING` and going on duty returns `AVAILABLE` while the background drainer processes assignments. All mutations use the existing REST API. Set `WS_ENABLED=false` and restart for REST-only operation with asynchronous dispatch.

## Verification

`mvn test` runs the DB-free suite. With the procedures applied to a test database that has no pending incidents or available operators, run the live lifecycle test with `mvn test -Dgroups=mysql-integration -Dtest.excludedGroups=`.

Use a fresh test fixture for each concurrency proof. The SQL proof needs pending incidents and located, available operators. The API proof needs a running server, a seeded citizen login, and located, available operators. Both scripts use the database settings in `.env`.

```bash
python3 scripts/concurrency_proof.py
python3 scripts/concurrency_proof_api.py
```
