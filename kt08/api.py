import os, json, time
from pathlib import Path
from datetime import date, timezone
from typing import Annotated, Literal
import psycopg, redis, pymongo
from psycopg.rows import dict_row
from bson import Int64, ObjectId
from redis.backoff import NoBackoff
from redis.retry import Retry
from fastapi import FastAPI, HTTPException, Response
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as WebError
from starlette.responses import JSONResponse
from pydantic import BaseModel, Field, AwareDatetime

password = os.environ["LAB_PASSWORD"]
PG_HOST = os.environ.get("PG_HOST", "127.0.0.1")
PG_PORT = int(os.environ.get("PG_PORT", "55488"))
PG_USER = os.environ.get("PG_USER", "postgres")
MONGO_URI = os.environ.get("MONGO_URI", "mongodb://127.0.0.1:27088")
REDIS_HOST = os.environ.get("REDIS_HOST", "127.0.0.1")
REDIS_PORT = int(os.environ.get("REDIS_PORT", "6388"))

cache = redis.Redis(
    host=REDIS_HOST,
    port=REDIS_PORT,
    username="api",
    password=password,
    decode_responses=True,
    socket_timeout=0.5,
    socket_connect_timeout=0.5,
    retry=Retry(NoBackoff(), 0),
    protocol=2,
)
mongo = pymongo.MongoClient(MONGO_URI, timeoutMS=2000).transport_inspections


def pg():
    return psycopg.connect(
        host=PG_HOST,
        port=PG_PORT,
        user=PG_USER,
        password=password,
        connect_timeout=2,
        row_factory=dict_row,
        options="-c statement_timeout=5000",
    )


class Error(BaseModel):
    error: str


app = FastAPI(
    title="Мониторинг транспорта",
    responses={i: {"model": Error} for i in (403, 404, 409, 422, 500, 503)},
)


@app.exception_handler(WebError)
@app.exception_handler(RequestValidationError)
@app.exception_handler(psycopg.Error)
@app.exception_handler(redis.RedisError)
@app.exception_handler(pymongo.errors.PyMongoError)
@app.exception_handler(Exception)
async def failure(request, e):
    code, msg = 500, "Внутренняя ошибка"
    if isinstance(e, WebError):
        code, msg = e.status_code, e.detail
    elif isinstance(e, RequestValidationError):
        code, msg = 422, "Проверьте поле " + ".".join(map(str, e.errors()[0]["loc"]))
    elif isinstance(e, psycopg.Error) and e.sqlstate in (
        "42501",
        "P0002",
        "23514",
        "23P01",
        "23505",
    ):
        code = {"42501": 403, "P0002": 404}.get(e.sqlstate, 409)
        msg = {
            403: "Нет прав диспетчера",
            404: "Наряд не найден",
            409: "Условия выпуска не выполнены",
        }[code]
    elif isinstance(e, (redis.RedisError, psycopg.Error, pymongo.errors.PyMongoError)):
        code, msg = 503, "Хранилище недоступно"
    return JSONResponse({"error": msg}, status_code=code)


@app.middleware("http")
async def timing(request, call_next):
    t = time.perf_counter()
    response = await call_next(request)
    response.headers["Server-Timing"] = (
        f"api;dur={(time.perf_counter() - t) * 1000:.2f}"
    )
    return response


ID = Annotated[int, Field(gt=0, le=9007199254740991)]
OID = Annotated[str, Field(pattern="^[0-9a-f]{24}$")]


class Release(BaseModel, extra="forbid"):
    actor_id: ID
    at_time: AwareDatetime


class Released(BaseModel):
    duty_id: int
    status: Literal["on_line"]


@app.post("/duties/{id}/release")
def release(id: ID, body: Release) -> Released:
    with pg() as c:
        c.execute(
            "select transport.release_duty(%s,%s,%s)", (id, body.actor_id, body.at_time)
        )
        c.execute("update transport.report_version set version=gen_random_uuid()")
    return Released(duty_id=id, status="on_line")


class Schedule(BaseModel):
    route_id: int
    number: str
    planned_trips: int
    done_trips: int
    failed_trips: int
    review_trips: int
    pending_trips: int
    unreleased_trips: int
    planned_points: int
    k: int
    n: int
    percent_on_time: float | None
    unreliable_points: int


sql = (
    (Path(__file__).resolve().parents[1] / "sql/kt03/queries/01_schedule.sql")
    .read_text()
    .replace(":'period_start'", "%s")
    .replace(":'period_end'", "%s")
)


@app.get("/reports/schedule")
def schedule(
    start: AwareDatetime, end: AwareDatetime, response: Response
) -> list[Schedule]:
    if not 0 < (end - start).total_seconds() <= 366 * 86400:
        raise HTTPException(
            422, "Период должен быть положительным и не длиннее 366 дней"
        )
    with pg() as c:
        c.execute("set transaction isolation level repeatable read read only")
        v = c.execute("select version from transport.report_version").fetchone()[
            "version"
        ]
        key = f"tm:schedule:{v}:{start.astimezone(timezone.utc)}:{end.astimezone(timezone.utc)}"
        response.headers["X-Cache"] = "MISS"
        try:
            raw = cache.get(key)
            if raw is not None:
                response.headers["X-Cache"] = "HIT"
                return json.loads(raw)
        except redis.RedisError:
            response.headers["X-Cache"] = "BYPASS"
        rows = [Schedule(**x).model_dump() for x in c.execute(sql, (start, end))]
    if response.headers["X-Cache"] == "MISS":
        try:
            cache.set(key, json.dumps(rows), ex=60)
        except redis.RedisError:
            response.headers["X-Cache"] = "BYPASS"
    return rows


class Finding(BaseModel, extra="forbid"):
    step: str = Field(min_length=1, max_length=128)
    outcome: Literal["pass", "fault"]
    symptomIds: list[OID] = Field(max_length=8)


class Inspection(BaseModel, extra="forbid"):
    deviceId: ID
    procedureId: OID
    observedAt: AwareDatetime
    findings: list[Finding] = Field(min_length=1, max_length=32)


class Created(BaseModel):
    id: OID


@app.post("/inspections", status_code=201)
def inspect(body: Inspection) -> Created:
    p = ObjectId(body.procedureId)
    proc = mongo.procedures.find_one({"_id": p})
    if not proc or proc["steps"] != [f.step for f in body.findings]:
        raise HTTPException(422, "Проверьте процедуру и порядок шагов")
    doc = body.model_dump()
    doc.update(deviceId=Int64(body.deviceId), procedureId=p)
    ids = set()
    for f in doc["findings"]:
        s = f["symptomIds"]
        if len(set(s)) != len(s) or bool(s) != (f["outcome"] == "fault"):
            raise HTTPException(
                422, "Укажите уникальные симптомы только для неисправного шага"
            )
        f["symptomIds"] = list(map(ObjectId, s))
        ids.update(f["symptomIds"])
    if mongo.symptoms.count_documents({"_id": {"$in": list(ids)}}) != len(ids):
        raise HTTPException(422, "Неизвестный симптом")
    return Created(id=str(mongo.inspections.insert_one(doc).inserted_id))


class Symptom(BaseModel):
    symptomId: OID
    label: str
    count: int


@app.get("/reports/inspection-symptoms")
def symptoms(deviceId: ID | None = None) -> list[Symptom]:
    return list(
        mongo.inspections.aggregate(
            [
                {"$match": {} if deviceId is None else {"deviceId": deviceId}},
                {"$unwind": "$findings"},
                {"$match": {"findings.outcome": "fault"}},
                {"$unwind": "$findings.symptomIds"},
                {"$group": {"_id": "$findings.symptomIds", "count": {"$sum": 1}}},
                {
                    "$lookup": {
                        "from": "symptoms",
                        "localField": "_id",
                        "foreignField": "_id",
                        "as": "s",
                    }
                },
                {"$unwind": "$s"},
                {"$sort": {"count": -1, "_id": 1}},
                {
                    "$project": {
                        "_id": 0,
                        "symptomId": {"$toString": "$_id"},
                        "label": "$s.label",
                        "count": 1,
                    }
                },
            ]
        )
    )


class Position(BaseModel):
    vehicle_id: int
    latitude: float
    longitude: float
    generated_at: AwareDatetime
    revision: int


class Nearby(Position):
    distance_km: float


class Vehicle(BaseModel):
    id: int
    registration_no: str
    transport_kind: str
    capacity: int
    active: bool
    admitted_until: date


class Overview(BaseModel):
    vehicle: Vehicle
    position: Position | None


geo, pos = "tm:geo", "tm:pos"
# Fixed-width decimal strings preserve bigint ordering in Lua.
update = """
local prev=redis.call('HGET',KEYS[2],ARGV[1])
if prev and cjson.decode(prev).order>ARGV[2] then return 0 end
if math.abs(tonumber(ARGV[4]))>85.05112878 then
 redis.call('ZREM',KEYS[1],ARGV[1])
else
 redis.call('GEOADD',KEYS[1],ARGV[3],ARGV[4],ARGV[1])
end
redis.call('HSET',KEYS[2],ARGV[1],ARGV[5])
return 1
"""


def project(p):
    order = f"{p.revision:019}"
    payload = json.dumps(dict(order=order, **p.model_dump(mode="json")))
    return cache.eval(
        update, 2, geo, pos, p.vehicle_id, order, p.longitude, p.latitude, payload
    )


def restore():
    with pg() as c:
        for row in c.execute("select * from transport.current_position"):
            project(Position(**row))
    cache.set("tm:ready", "1")


def ready():
    if not cache.get("tm:ready"):
        raise HTTPException(503, "Требуется восстановление координат")


def fresh(raw):
    if raw:
        p = Position.model_validate_json(raw)
        if 0 <= time.time() - p.generated_at.timestamp() < 300:
            return p


search = """
local hits=redis.call('GEOSEARCH',KEYS[1],'FROMLONLAT',ARGV[1],ARGV[2],'BYRADIUS',ARGV[3],'km','ASC','WITHDIST')
local rows={}
for i,h in ipairs(hits) do
 rows[i]={redis.call('HGET',KEYS[2],h[1]),h[2]}
end
return rows
"""


@app.get("/vehicles/nearby")
def nearby(
    latitude: Annotated[float, Field(ge=-85, le=85)],
    longitude: Annotated[float, Field(ge=-180, le=180)],
    radius_km: Annotated[float, Field(gt=0, le=50)] = 1,
) -> list[Nearby]:
    ready()
    hits = cache.eval(search, 2, geo, pos, longitude, latitude, radius_km)
    return [
        Nearby(**p.model_dump(), distance_km=dist)
        for raw, dist in hits
        if (p := fresh(raw))
    ]


@app.get("/vehicles/{id}/overview")
def overview(id: ID) -> Overview:
    with pg() as c:
        row = c.execute("select * from transport.vehicle where id=%s", (id,)).fetchone()
    if not row:
        raise HTTPException(404, "Транспорт не найден")
    ready()
    return Overview(vehicle=Vehicle(**row), position=fresh(cache.hget(pos, id)))


if __name__ == "__main__":
    restore()
