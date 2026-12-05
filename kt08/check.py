import json, subprocess, statistics, time
from contextlib import contextmanager
from pathlib import Path
import httpx, api, redis

client = httpx.Client(base_url="http://127.0.0.1:8088", timeout=12, trust_env=False)
assert client.get("/openapi.json").json() == json.loads(
    Path("openapi.json").read_text()
)


def call(path, status=200, body=None, mode=None):
    r = client.request("POST" if body else "GET", path, json=body)
    print(
        path.split("?")[0],
        r.status_code,
        r.headers.get("X-Cache", ""),
        r.headers.get("Server-Timing"),
        r.text,
    )
    assert r.status_code == status
    if mode:
        assert r.headers["X-Cache"] == mode
    if status >= 400:
        assert set(r.json()) == {"error"}
    return r.json()


@contextmanager
def offline(service):
    subprocess.run(["docker", "compose", "stop", service], check=True)
    try:
        yield
    finally:
        subprocess.run(["docker", "compose", "up", "-d", "--wait", service], check=True)
        time.sleep(1)


report = "/reports/schedule?start=2026-09-22T00:00:00Z&end=2026-09-23T00:00:00Z"
near = "/vehicles/nearby?longitude=82.92&latitude=55.03"
card = "/vehicles/1/overview"
sym = "/reports/inspection-symptoms?deviceId=42"
release = {"actor_id": 2, "at_time": "2026-09-22T09:00:00+07:00"}
inspection = {
    "deviceId": 42,
    "procedureId": "0" * 23 + "1",
    "observedAt": release["at_time"],
    "findings": [{"step": "ping", "outcome": "fault", "symptomIds": ["0" * 23 + "2"]}],
}
with api.pg() as c:
    c.execute(Path("demo.sql").read_text())
api.restore()
points = call(near)
assert [x["vehicle_id"] for x in points] == [1, 2]
assert call("/vehicles/3/overview")["position"] is None
p = api.Position(**call(card)["position"])
assert (
    api.project(p.model_copy(update={"revision": p.revision - 1, "longitude": 0})) == 0
)
assert call(near) == points
try:
    api.cache.get("outside")
except redis.exceptions.NoPermissionError:
    print("ACL denied outside")
else:
    raise AssertionError()
call("/vehicles/999/overview", 404)
call("/inspections", 422, dict(inspection, deviceId="demo-device-1"))
call("/inspections", 201, inspection)
assert call(sym)[0]["count"] == 1
assert call(report, mode="MISS")[0]["pending_trips"] == 0
call(report, mode="HIT")
call("/duties/1/release", body=release)
call("/duties/1/release", 409, release)
assert call(report, mode="MISS")[0]["pending_trips"] == 2
for mode in ["MISS", "HIT"]:
    times = []
    for i in range(30):
        url = report.replace("23T00:00:00", f"23T00:01:{i:02}")
        r = client.get(url)
        assert r.status_code == 200 and r.headers["X-Cache"] == mode
        times.append(r.elapsed.total_seconds() * 1000)
    print(
        mode,
        len(times),
        "median,p95 ms",
        round(statistics.median(times), 2),
        round(sorted(times)[28], 2),
    )
with offline("redis"):
    call(near, 503)
    call("/duties/2/release", body=release)
    assert call(report, mode="BYPASS")[0]["pending_trips"] == 3
assert call(near) == points
assert call(report, mode="MISS")[0]["pending_trips"] == 3
with offline("mongo"):
    call(sym, 503)
assert call(sym)[0]["count"] == 1
with offline("pg"):
    call(report, 503)
    assert call(near) == points
call(card)
assert b"CRITICAL" not in subprocess.check_output(["docker", "compose", "logs", "redis"])

print("PASS")
