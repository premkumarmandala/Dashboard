"""My Personal Dashboard server: serves the pages and a small JSON API backed by PostgreSQL.

Port 8000 is the full editing app, for this computer only. Port 8001 serves share links, read-only.
Connection settings (PGHOST, PGPORT, PGUSER, PGPASSWORD, PGDATABASE) and SHARE_URL come from .env or the environment.
"""
import json
import os
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

ROOT = Path(__file__).parent
# Only these files are served, so .git, db/ and this script stay private
PAGES = {
    "/": ("index.html", "text/html"),
    "/index.html": ("index.html", "text/html"),
    "/app.js": ("app.js", "text/javascript"),
    "/styles.css": ("styles.css", "text/css"),
    "/qa.html": ("qa.html", "text/html"),
    "/project.html": ("project.html", "text/html"),
    "/project.js": ("project.js", "text/javascript"),
}
# API name -> (table, {JSON key: column})
TABLES = {
    "manual": ("manual_testing", {k: k for k in ("release", "jira", "cases", "bugs", "sit", "bat", "regression")}),
    "performance": ("performance_testing", {
        "project": "project", "scripts": "scripts", "testData": "test_data", "dryRun": "dry_run",
        "loadTests": "load_tests", "reports": "reports", "recommendations": "recommendations",
    }),
    "targets": ("targets", {"title": "title", "category": "category", "date": "due_date", "completed": "completed"}),
    # shortcut: GET /api/data returns every project's data and each page filters it; add per-project reads if there are many
    "projects": ("projects", {"name": "name", "shareToken": "share_token"}),
    "tables": ("project_tables", {"projectId": "project_id", "name": "name", "columns": "columns"}),
    "rows": ("project_rows", {"tableId": "table_id", "data": "data"}),
    "projectTargets": ("project_targets", {"projectId": "project_id", "title": "title", "date": "due_date", "completed": "completed"}),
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
SHARE_PORT = 8001
# The public address of a tunnel that points at SHARE_PORT; without one, share links work only on this computer
SHARE_URL = (os.environ.get("SHARE_URL") or f"http://127.0.0.1:{SHARE_PORT}").rstrip("/")
SHARE_FILES = {"/qa.html", "/project.html", "/styles.css", "/app.js", "/project.js"}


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


def read_shared(conn, token):
    """One project's data for a share link, without any share tokens."""
    try:
        token = str(uuid.UUID(token))
    except ValueError:
        raise ApiError(404, "This share link is not valid.")
    if conn.execute("SELECT 1 FROM qa_share WHERE token = %s", [token]).fetchone():
        data = read_all(conn)
        return {k: data[k] for k in ("manual", "performance", "targets")}
    project = conn.execute("SELECT id, name FROM projects WHERE share_token = %s", [token]).fetchone()
    if not project:
        raise ApiError(404, "This share link is not valid.")
    data = read_all(conn)  # shortcut: reads every project and filters here; query per project if there are many
    tables = [t for t in data["tables"] if t["projectId"] == project["id"]]
    ids = {t["id"] for t in tables}
    return {
        "projects": [project],
        "tables": tables,
        "rows": [r for r in data["rows"] if r["tableId"] in ids],
        "projectTargets": [t for t in data["projectTargets"] if t["projectId"] == project["id"]],
    }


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
        # psycopg sends dicts and lists to jsonb columns only when wrapped
        values = [Jsonb(body[k]) if isinstance(body[k], (dict, list)) else body[k] for k in keys]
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
                qa_share = conn.execute("SELECT token FROM qa_share").fetchone()
                return {**read_all(conn), "shareUrl": SHARE_URL, "qaShareToken": qa_share and qa_share["token"]}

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


class ShareHandler(Handler):
    """Read-only server for share links: a few pages and GET /api/share/<token>, nothing that changes data.

    A separate port, not a check on the visitor's IP, because a tunnel makes every visitor look like 127.0.0.1.
    """
    def api(self):
        if self.command != "GET":
            raise ApiError(405, "Shared dashboards are view-only")
        parts = self.path.split("?")[0].strip("/").split("/")
        if len(parts) != 3 or parts[1] != "share":
            raise ApiError(404, "Not found")
        with connect() as conn:
            return read_shared(conn, parts[2])

    def do_GET(self):
        if not self.path.startswith("/api/") and self.path.split("?")[0] not in SHARE_FILES:
            return self.send(404, b"Not found", "text/plain")
        super().do_GET()


class Server(ThreadingHTTPServer):
    # On Windows, address reuse would let a second server silently share the port
    allow_reuse_address = False


if __name__ == "__main__":
    # shortcut: no login, so it only listens on this computer; add authentication before exposing it
    with Server(("127.0.0.1", 8000), Handler) as server, Server(("127.0.0.1", SHARE_PORT), ShareHandler) as share:
        threading.Thread(target=share.serve_forever, daemon=True).start()
        print("My Personal Dashboard: http://127.0.0.1:8000  (Ctrl+C to stop)")
        print(f"Share links (view only): {SHARE_URL}  - point a tunnel at port {SHARE_PORT} only, never 8000", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
