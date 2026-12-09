import argparse
import json
import os
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import httpx
import api

HERE = Path(__file__).resolve().parent


def dc(*args: str, check: bool = True, capture: bool = False) -> subprocess.CompletedProcess:
    cmd = ["docker", "compose", *args]
    return subprocess.run(
        cmd,
        cwd=HERE,
        check=check,
        text=True,
        capture_output=capture,
    )


def wait_until(predicate, timeout_s: float = 25.0, interval_s: float = 0.25) -> float:
    start = time.perf_counter()
    deadline = start + timeout_s
    last_err = None
    while time.perf_counter() < deadline:
        try:
            if predicate():
                return round((time.perf_counter() - start) * 1000, 2)
        except Exception as exc:
            last_err = exc
        time.sleep(interval_s)
    raise TimeoutError(f"Timeout waiting for condition after {timeout_s}s (last_err={last_err})")


def main() -> None:
    parser = argparse.ArgumentParser(description="Automated failover tests for KT-08")
    parser.add_argument("--output", type=Path, default=None, help="Path to write JSON report")
    args = parser.parse_args()

    base_url = os.environ.get("API_BASE_URL", "http://127.0.0.1:8088")
    client = httpx.Client(base_url=base_url, timeout=12, trust_env=False)

    schedule_url = "/reports/schedule?start=2026-09-22T00:00:00Z&end=2026-09-23T00:00:00Z"
    nearby_url = "/vehicles/nearby?longitude=82.92&latitude=55.03"
    overview_url = "/vehicles/1/overview"
    symptoms_url = "/reports/inspection-symptoms?deviceId=777"
    release_body = {"actor_id": 2, "at_time": "2026-09-22T09:00:00+07:00"}
    inspection_body = {
        "deviceId": 777,
        "procedureId": "0" * 23 + "1",
        "observedAt": release_body["at_time"],
        "findings": [
            {
                "step": "ping",
                "outcome": "fault",
                "symptomIds": ["0" * 23 + "2"],
            }
        ],
    }

    report: dict = {
        "status": "FAIL",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "compose_project": os.environ.get("COMPOSE_PROJECT_NAME", "default"),
        "base_url": base_url,
        "baseline": {},
        "scenarios": [],
    }

    def req(
        method: str,
        path: str,
        expected_status: int,
        body: dict | None = None,
        expected_cache: str | None = None,
    ) -> tuple[dict, object]:
        t0 = time.perf_counter()
        r = client.request(method, path, json=body)
        elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
        x_cache = r.headers.get("X-Cache")
        server_timing = r.headers.get("Server-Timing")
        data = r.json()
        assert r.status_code == expected_status, (
            f"{method} {path}: expected {expected_status}, got {r.status_code}: {data}"
        )
        if expected_cache is not None:
            assert x_cache == expected_cache, (
                f"{method} {path}: expected X-Cache={expected_cache}, got {x_cache}"
            )
        if expected_status >= 400:
            assert set(data) == {"error"} and isinstance(data["error"], str), (
                f"{method} {path}: invalid error payload {data}"
            )
        entry = {
            "method": method,
            "path": path.split("?")[0],
            "status": r.status_code,
            "x_cache": x_cache,
            "server_timing": server_timing,
            "latency_ms": elapsed_ms,
            "ok": True,
        }
        print(
            f"  {method} {entry['path']} -> {r.status_code} "
            f"X-Cache={x_cache or '-'} {server_timing or ''} ({elapsed_ms} ms)"
        )
        return entry, data

    try:
        print("=== Baseline ===")
        with api.pg() as c:
            c.execute((HERE / "demo.sql").read_text())
        api.restore()

        b_checks = []
        e, baseline_points = req("GET", nearby_url, 200)
        assert [x["vehicle_id"] for x in baseline_points] == [1, 2]
        b_checks.append(e)

        e, ov = req("GET", overview_url, 200)
        assert ov["position"] is not None
        b_checks.append(e)

        e, sched = req("GET", schedule_url, 200, expected_cache="MISS")
        assert sched[0]["pending_trips"] == 0
        b_checks.append(e)

        e, _ = req("GET", schedule_url, 200, expected_cache="HIT")
        b_checks.append(e)

        e, _ = req("POST", "/inspections", 201, body=inspection_body)
        b_checks.append(e)

        e, sym = req("GET", symptoms_url, 200)
        assert sym[0]["count"] == 1
        b_checks.append(e)

        report["baseline"] = {
            "status": "PASS",
            "checks": b_checks,
            "baseline_vehicles": [x["vehicle_id"] for x in baseline_points],
        }

        # Scenario 1: Redis SIGKILL + AOF always recovery
        print("\n=== Scenario 1: Redis SIGKILL ===")
        s1_outage = []
        s1_recovery = []
        dc("kill", "-s", "SIGKILL", "redis")
        wait_until(lambda: _redis_down(), timeout_s=10.0, interval_s=0.1)

        e, _ = req("GET", nearby_url, 503)
        s1_outage.append(e)
        e, _ = req("GET", overview_url, 503)
        s1_outage.append(e)
        e, sched = req("GET", schedule_url, 200, expected_cache="BYPASS")
        assert sched[0]["pending_trips"] == 0
        s1_outage.append(e)
        e, rel = req("POST", "/duties/1/release", 200, body=release_body)
        assert rel["status"] == "on_line"
        s1_outage.append(e)
        e, sched = req("GET", schedule_url, 200, expected_cache="BYPASS")
        assert sched[0]["pending_trips"] == 2
        s1_outage.append(e)
        e, _ = req("POST", "/inspections", 201, body=inspection_body)
        s1_outage.append(e)
        e, sym = req("GET", symptoms_url, 200)
        assert sym[0]["count"] == 2
        s1_outage.append(e)

        dc("up", "-d", "redis")
        s1_recovery_ms = wait_until(lambda: bool(api.cache.ping()))

        # Verify AOF recovery WITHOUT calling api.restore()
        e, pts_after = req("GET", nearby_url, 200)
        assert pts_after == baseline_points, "AOF recovery mismatch for /vehicles/nearby"
        s1_recovery.append(e)
        e, sched = req("GET", schedule_url, 200, expected_cache="MISS")
        assert sched[0]["pending_trips"] == 2
        s1_recovery.append(e)
        e, _ = req("GET", schedule_url, 200, expected_cache="HIT")
        s1_recovery.append(e)

        redis_logs = dc("logs", "redis", capture=True).stdout
        assert "CRITICAL" not in redis_logs, "CRITICAL found in Redis logs"
        assert "NOPERM" not in redis_logs, "NOPERM found in Redis logs"

        report["scenarios"].append(
            {
                "name": "redis_sigkill",
                "fault_injection": "docker compose kill -s SIGKILL redis",
                "status": "PASS",
                "recovery_ms": s1_recovery_ms,
                "aof_intact_without_restore": True,
                "redis_logs_clean": True,
                "outage_checks": s1_outage,
                "recovery_checks": s1_recovery,
            }
        )

        # Scenario 2: MongoDB stop
        print("\n=== Scenario 2: MongoDB stop ===")
        s2_outage = []
        s2_recovery = []
        dc("stop", "mongo")

        e, _ = req("POST", "/inspections", 503, body=inspection_body)
        s2_outage.append(e)
        e, _ = req("GET", symptoms_url, 503)
        s2_outage.append(e)
        e, sched = req("GET", schedule_url, 200, expected_cache="HIT")
        assert sched[0]["pending_trips"] == 2
        s2_outage.append(e)
        e, pts_during_mongo = req("GET", nearby_url, 200)
        assert pts_during_mongo == baseline_points
        s2_outage.append(e)
        e, ov = req("GET", overview_url, 200)
        assert ov["position"] is not None
        s2_outage.append(e)

        dc("up", "-d", "mongo")
        s2_recovery_ms = wait_until(lambda: _mongo_up())

        e, sym = req("GET", symptoms_url, 200)
        assert sym[0]["count"] == 2
        s2_recovery.append(e)

        report["scenarios"].append(
            {
                "name": "mongo_stop",
                "fault_injection": "docker compose stop mongo",
                "status": "PASS",
                "recovery_ms": s2_recovery_ms,
                "outage_checks": s2_outage,
                "recovery_checks": s2_recovery,
            }
        )

        # Scenario 3: PostgreSQL stop
        print("\n=== Scenario 3: PostgreSQL stop ===")
        s3_outage = []
        s3_recovery = []
        dc("stop", "pg")

        e, _ = req("GET", schedule_url, 503)
        s3_outage.append(e)
        e, _ = req("POST", "/duties/2/release", 503, body=release_body)
        s3_outage.append(e)
        e, _ = req("GET", overview_url, 503)
        s3_outage.append(e)
        e, pts_during_pg = req("GET", nearby_url, 200)
        assert pts_during_pg == baseline_points
        s3_outage.append(e)
        e, sym = req("GET", symptoms_url, 200)
        assert sym[0]["count"] == 2
        s3_outage.append(e)

        dc("up", "-d", "--wait", "pg")
        s3_recovery_ms = wait_until(lambda: _pg_up())

        e, ov = req("GET", overview_url, 200)
        assert ov["position"] is not None
        s3_recovery.append(e)
        e, sched = req("GET", schedule_url, 200, expected_cache="HIT")
        assert sched[0]["pending_trips"] == 2
        s3_recovery.append(e)
        e, rel = req("POST", "/duties/2/release", 200, body=release_body)
        assert rel["status"] == "on_line"
        s3_recovery.append(e)
        e, sched = req("GET", schedule_url, 200, expected_cache="MISS")
        assert sched[0]["pending_trips"] == 3
        s3_recovery.append(e)

        report["scenarios"].append(
            {
                "name": "pg_stop",
                "fault_injection": "docker compose stop pg",
                "status": "PASS",
                "recovery_ms": s3_recovery_ms,
                "outage_checks": s3_outage,
                "recovery_checks": s3_recovery,
            }
        )

        report["status"] = "PASS"
        if args.output:
            args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n")
        print("\nFAILOVER PASS")
    finally:
        dc("up", "-d", "--wait", check=False)


def _redis_down() -> bool:
    try:
        api.cache.ping()
        return False
    except Exception:
        return True


def _mongo_up() -> bool:
    api.mongo.command("ping")
    return True


def _pg_up() -> bool:
    with api.pg() as c:
        c.execute("SELECT 1")
    return True


if __name__ == "__main__":
    main()
