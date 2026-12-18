"""QA Dashboard server: serves the page and a small JSON API backed by PostgreSQL.

Connection settings (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE) come from .env or the environment.
"""
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.rows import dict_row

ROOT = Path(__file__).parent
# Only these files are served, so .git, db/ and this script stay private
PAGES = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/styles.css": ("styles.css", "text/css"),
}
# API name -> (table, {JSON key: column})
TABLES = {
    "manual": ("manual_testing", {k: k for k in ("release", "jira", "cases", "bugs", "sit", "bat", "regression")}),
    "performance": ("performance_testing", {
        "project": "project", "scripts": "scripts", "testData": "test_data", "dryRun": "dry_run",
        "loadTests": "load_tests", "reports": "reports", "recommendations": "recommendations",
    }),
    "targets": ("targets", {"title": "title", "category": "category", "date": "due_date", "completed": "completed"}),
}
MAX_BODY = 1_000_000


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status


def load_env(path):
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if len(value) > 1 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if value and not key.startswith("#"):
            os.environ.setdefault(key, value)  # a variable already set in the shell wins


load_env(ROOT / ".env")


def connect():
    # shortcut: one connection per request, add psycopg_pool if many people use this at once
    return psycopg.connect(
        dbname=os.environ.get("PGDATABASE", "qa_dashboard"),
        user=os.environ.get("PGUSER", "postgres"),
        connect_timeout=5,
        row_factory=dict_row,
    )


def read_all(conn):
    result = {}
    for name, (table, columns) in TABLES.items():
        fields = [sql.SQL("{} AS {}").format(sql.Identifier(c), sql.Identifier(k)) for k, c in columns.items()]
        query = sql.SQL("SELECT id, {} FROM {} ORDER BY id").format(sql.SQL(", ").join(fields), sql.Identifier(table))
        result[name] = conn.execute(query).fetchall()
    return result


def write(conn, method, name, row_id, body):
    table, columns = TABLES[name]
    table = sql.Identifier(table)
    if method == "DELETE":
        cur = conn.execute(sql.SQL("DELETE FROM {} WHERE id = %s").format(table), [row_id])
    else:
        keys = [k for k in columns if k in body]
        if not keys:
            raise ApiError(400, "No known fields in request")
        names = [sql.Identifier(columns[k]) for k in keys]
        values = [body[k] for k in keys]
        if method == "POST":
            cur = conn.execute(sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
                table, sql.SQL(", ").join(names), sql.SQL(", ").join(sql.Placeholder() * len(names))), values)
        else:
            sets = sql.SQL(", ").join(sql.SQL("{} = %s").format(n) for n in names)
            cur = conn.execute(sql.SQL("UPDATE {} SET {} WHERE id = %s").format(table, sets), [*values, row_id])
    if cur.rowcount == 0:
        raise ApiError(404, "That record no longer exists. Refresh the page.")


class Handler(BaseHTTPRequestHandler):
    def send(self, status, content, content_type):
        self.send_response(status)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(content)

    def read_body(self):
        # Requiring JSON also stops other websites from posting here through a plain form
        if self.headers.get_content_type() != "application/json":
            raise ApiError(415, "Content-Type must be application/json")
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 <= length <= MAX_BODY:
                raise ApiError(413, "Request too large")
            body = json.loads(self.rfile.read(length))
        except ValueError:
            raise ApiError(400, "Invalid JSON")
        if not isinstance(body, dict):
            raise ApiError(400, "Expected a JSON object")
        return body

    def api(self):
        parts = self.path.strip("/").split("/")[1:]
        if self.command == "GET":
            if parts != ["data"]:
                raise ApiError(404, "Not found")
            with connect() as conn:
                return read_all(conn)

        has_id = len(parts) == 2 and parts[1].isascii() and parts[1].isdigit()
        if parts[0:1] == [] or parts[0] not in TABLES or (len(parts) != 1 if self.command == "POST" else not has_id):
            raise ApiError(404, "Not found")
        body = None if self.command == "DELETE" else self.read_body()
        with connect() as conn:
            write(conn, self.command, parts[0], int(parts[1]) if has_id else None, body)
            return read_all(conn)

    def handle_api(self):
        try:
            status, result = 200, self.api()
        except ApiError as e:
            status, result = e.status, {"error": str(e)}
        except (psycopg.DataError, psycopg.IntegrityError) as e:
            status, result = 400, {"error": e.diag.message_primary or str(e)}
        except psycopg.Error as e:
            self.log_error("database error: %s", e)
            status, result = 500, {"error": "Database error. See the server window for details."}
        self.send(status, json.dumps(result, default=str).encode(), "application/json")

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self.handle_api()
        page = PAGES.get(self.path.split("?")[0])
        if not page:
            return self.send(404, b"Not found", "text/plain")
        self.send(200, (ROOT / page[0]).read_bytes(), page[1])

    do_POST = do_PUT = do_DELETE = handle_api


class Server(ThreadingHTTPServer):
    # On Windows, address reuse would let a second server silently share the port
    allow_reuse_address = False


if __name__ == "__main__":
    # shortcut: no login, so it only listens on this computer; add authentication before exposing it
    with Server(("127.0.0.1", 8000), Handler) as server:
        print("QA Dashboard: http://127.0.0.1:8000  (Ctrl+C to stop)", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
