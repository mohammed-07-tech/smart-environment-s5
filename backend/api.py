import hashlib
import hmac
import os
import secrets
import time
from contextlib import asynccontextmanager
from datetime import timedelta
from threading import Event, Lock, Thread
from typing import Literal

import psycopg
from fastapi import Cookie, Depends, FastAPI, Header, HTTPException, Query, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from engine import expire, fresh, lock, now, reconcile, request
from mqtt_worker import run
from rules import evaluate
from storage import connect, latest, migrate

ROOMS = Literal["classroom_a", "lab_b", "office_c"]
SESSION = "smartenv_session"
TTL = 8 * 3600
login_lock = Lock()
last_login = 0.0


def password_hash(value, salt):
    return hashlib.scrypt(value.encode(), salt=salt, n=16384, r=8, p=1).hex()


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


@asynccontextmanager
async def lifespan(app):
    migrate()
    with connect() as db:
        if not db.execute("SELECT 1 FROM users WHERE username='operator'").fetchone():
            password = os.getenv("OPERATOR_PASSWORD", "")
            if len(password) < 16:
                raise RuntimeError("Initial operator password must be at least 16 characters")
            salt = secrets.token_bytes(16)
            db.execute("INSERT INTO users VALUES ('operator',%s)",
                       (salt.hex() + ":" + password_hash(password, salt),))
    stop = Event()
    worker = Thread(target=run, args=(stop,), daemon=True)
    worker.start()
    try:
        yield
    finally:
        stop.set()
        worker.join(timeout=5)


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.exception_handler(RequestValidationError)
async def invalid_input(request, error):
    return JSONResponse({"detail": "Invalid request fields"}, status_code=422)


@app.exception_handler(psycopg.Error)
async def unavailable(request, error):
    return JSONResponse({"detail": "Storage unavailable"}, status_code=503)


@app.middleware("http")
async def no_cache(request, call_next):
    response = await call_next(request)
    response.headers["Cache-Control"] = "no-store"
    return response


class Login(BaseModel):
    username: str = Field(max_length=80)
    password: str = Field(max_length=256)


class Limits(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)
    temp_recovery: float = Field(ge=0, le=50)
    temp_attention: float = Field(ge=0, le=50)
    temp_critical: float = Field(ge=0, le=50)
    co2_recovery: int = Field(ge=0, le=3000)
    co2_attention: int = Field(ge=0, le=3000)
    co2_critical: int = Field(ge=0, le=3000)
    rh_critical_low: float = Field(ge=0, le=100)
    rh_attention_low: float = Field(ge=0, le=100)
    rh_attention_high: float = Field(ge=0, le=100)
    rh_critical_high: float = Field(ge=0, le=100)

    @model_validator(mode="after")
    def order(self):
        if not (self.temp_recovery < self.temp_attention < self.temp_critical
                and self.co2_recovery < self.co2_attention < self.co2_critical
                and self.rh_critical_low < self.rh_attention_low < self.rh_attention_high < self.rh_critical_high):
            raise ValueError("invalid threshold order")
        return self


class Control(BaseModel):
    target: Literal["AUTO", "ON", "OFF"]


@app.post("/api/login")
def login(body: Login, response: Response, smartenv_session: str | None = Cookie(default=None)):
    global last_login
    with login_lock:
        if time.monotonic() - last_login < 0.5:
            raise HTTPException(429, "Retry login shortly")
        last_login = time.monotonic()
    with connect() as db:
        row = db.execute("SELECT password_hash FROM users WHERE username='operator'").fetchone()
        salt, expected = row["password_hash"].split(":")
        if not hmac.compare_digest(password_hash(body.password, bytes.fromhex(salt)), expected) or body.username != "operator":
            raise HTTPException(401, "Invalid credentials")
        token, csrf = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
        db.execute("DELETE FROM sessions WHERE expires_at<=now() OR token_hash=%s", (digest(smartenv_session or ""),))
        db.execute("INSERT INTO sessions VALUES (%s,'operator',%s,%s)",
                   (digest(token), csrf, now() + timedelta(seconds=TTL)))
    response.set_cookie(SESSION, token, max_age=TTL, httponly=True, samesite="strict",
                        secure=os.getenv("SESSION_SECURE") == "1", path="/api")
    return {"csrf_token": csrf}


def session(smartenv_session: str | None = Cookie(default=None)):
    if smartenv_session:
        with connect() as db:
            row = db.execute("SELECT * FROM sessions WHERE token_hash=%s AND expires_at>now()",
                             (digest(smartenv_session),)).fetchone()
        if row:
            return row
    raise HTTPException(401, "Authentication required")


def mutation(active=Depends(session), x_csrf_token: str = Header(default="")):
    if not hmac.compare_digest(active["csrf"].encode(), x_csrf_token.encode()):
        raise HTTPException(403, "Invalid CSRF token")
    return active


@app.post("/api/logout", status_code=204)
def logout(response: Response, active=Depends(mutation)):
    with connect() as db:
        db.execute("DELETE FROM sessions WHERE token_hash=%s", (active["token_hash"],))
    response.delete_cookie(SESSION, path="/api")


@app.get("/api/session")
def session_status(active=Depends(session)):
    return {"username": active["username"], "csrf_token": active["csrf"], "expires_at": active["expires_at"]}


@app.get("/api/health")
def health():
    with connect() as db:
        db.execute("SELECT 1")
    return {"storage": "ready"}


@app.get("/api/rooms", dependencies=[Depends(session)])
def rooms():
    result = []
    with connect() as db:
        expire(db, now())
        for room in db.execute("SELECT * FROM rooms ORDER BY id").fetchall():
            key = room["id"]
            reading = latest(db, "measurements", key)
            limits = db.execute("SELECT limits FROM thresholds WHERE room_id=%s", (key,)).fetchone()["limits"]
            control = db.execute("SELECT mode,target FROM control_settings WHERE room_id=%s", (key,)).fetchone()
            command = db.execute("SELECT * FROM commands WHERE room_id=%s ORDER BY issued_at DESC,id DESC LIMIT 1",
                                 (key,)).fetchone()
            severity = evaluate(reading, limits)[0] if reading else None
            result.append(dict(room, reading=reading, stale=not fresh(reading, now()), severity=severity,
                               actual=latest(db, "actuator_states", key), control=control, command=command,
                               thresholds=limits))
    return result


@app.put("/api/rooms/{room}/thresholds", dependencies=[Depends(mutation)])
def thresholds(room: ROOMS, body: Limits):
    with connect() as db:
        lock(db, room)
        at = now()
        expire(db, at, room)
        db.execute("UPDATE thresholds SET limits=%s WHERE room_id=%s", (Jsonb(body.model_dump()), room))
        reconcile(db, room, at, reevaluate_stale=True)
    return body


@app.put("/api/rooms/{room}/ventilation", dependencies=[Depends(mutation)])
def control(room: ROOMS, body: Control):
    mode = "AUTO" if body.target == "AUTO" else "MANUAL"
    with connect() as db:
        lock(db, room)
        at = now()
        expire(db, at, room)
        if mode == "AUTO":
            db.execute("UPDATE control_settings SET mode='AUTO' WHERE room_id=%s", (room,))
            if not fresh(latest(db, "measurements", room), at):
                db.execute("UPDATE commands SET outcome='superseded' WHERE room_id=%s AND outcome='pending' AND sent_at IS NULL",
                           (room,))
            reconcile(db, room, at)
        else:
            db.execute("UPDATE control_settings SET mode='MANUAL',target=%s WHERE room_id=%s", (body.target, room))
            request(db, room, body.target, at)
    return {"mode": mode}


HISTORIES = {
    "measurements": ("measurements", "room_id", "timestamp", "message_id"),
    "states": ("actuator_states", "room_id", "timestamp", "message_id"),
    "commands": ("commands", "room_id", "issued_at", "id"),
    "alerts": ("alerts", "room_id", "opened_at", "id"),
    "alert-transitions": ("alert_transitions JOIN alerts ON alerts.id=alert_transitions.alert_id",
                          "alerts.room_id", "alert_transitions.timestamp", "alert_transitions.id")
}


def filters(room, start, end, room_column="room_id", time_column="timestamp"):
    if start and end and start >= end:
        raise HTTPException(422, "from must precede to")
    conditions, args = [], []
    for value, clause in ((room, f"{room_column}=%s"), (start, f"{time_column}>=%s"), (end, f"{time_column}<%s")):
        if value is not None:
            conditions.append(clause)
            args.append(value)
    return (" WHERE " + " AND ".join(conditions) if conditions else ""), args


@app.get("/api/history/{kind}", dependencies=[Depends(session)])
def history(kind: Literal["measurements", "states", "commands", "alerts", "alert-transitions"],
            room: ROOMS | None = None, start: AwareDatetime | None = Query(None, alias="from"),
            end: AwareDatetime | None = Query(None, alias="to"), limit: int = Query(100, ge=1, le=1000),
            offset: int = Query(0, ge=0, le=100000)):
    table, room_col, time_col, identifier = HISTORIES[kind]
    selected = "alert_transitions.*,alerts.room_id" if kind == "alert-transitions" else "*"
    where, args = filters(room, start, end, room_col, time_col)
    with connect() as db:
        if kind == "commands":
            expire(db, now())
        return db.execute(f"SELECT {selected} FROM {table}{where} ORDER BY {time_col} DESC,{identifier} DESC LIMIT %s OFFSET %s",
                          (*args, limit, offset)).fetchall()


@app.get("/api/statistics", dependencies=[Depends(session)])
def statistics(room: ROOMS | None = None, start: AwareDatetime | None = Query(None, alias="from"),
               end: AwareDatetime | None = Query(None, alias="to")):
    where, args = filters(room, start, end)
    fields = ("temperature_c", "humidity_pct", "co2_ppm")
    aggregates = ",".join(f"{operation}({field}) AS {field}_{operation}"
                          for field in fields for operation in ("min", "avg", "max"))
    with connect() as db:
        return db.execute(f"""SELECT rooms.id AS room_id,coalesce(stats.samples,0) AS samples,
            {','.join(f'stats.{field}_{op}' for field in fields for op in ('min','avg','max'))}
            FROM rooms LEFT JOIN (SELECT room_id,count(*) AS samples,{aggregates}
            FROM measurements{where} GROUP BY room_id) AS stats ON stats.room_id=rooms.id
            {"WHERE rooms.id=%s" if room else ""} ORDER BY rooms.id""", (*args, *((room,) if room else ()))).fetchall()
