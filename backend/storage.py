import os
from pathlib import Path

import psycopg
from psycopg.rows import dict_row


def connect():
    return psycopg.connect(host="database", dbname="smart_environment", user="postgres",
                           password=os.environ["POSTGRES_PASSWORD"], connect_timeout=3, row_factory=dict_row)


def migrate():
    with connect() as db:
        db.execute("SELECT pg_advisory_xact_lock(403340)")
        db.execute("CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY)")
        for migration in sorted(Path(__file__).with_name("migrations").glob("*.sql")):
            if not db.execute("SELECT 1 FROM schema_migrations WHERE version=%s", (migration.name,)).fetchone():
                db.execute(migration.read_text())
                db.execute("INSERT INTO schema_migrations VALUES (%s)", (migration.name,))


def latest(db, table, room):
    # Table names originate only from internal call sites.
    return db.execute(f"SELECT * FROM {table} WHERE room_id=%s ORDER BY timestamp DESC,message_id DESC LIMIT 1",
                      (room,)).fetchone()
