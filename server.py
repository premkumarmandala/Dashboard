"""My Personal Dashboard server: serves the pages and a small JSON API backed by PostgreSQL.

Port 8000 is the editing app: this computer only, behind a login. Port 8001 serves share links, view-only.
Settings come from .env or the environment (see README):
  PGHOST, PGPORT, PGDATABASE   where the database is (PGSSLMODE=require for Supabase or any remote host)
  PGUSER, PGPASSWORD           the database owner account: only for setup, tests and backups
  APP_DB_*, SHARE_DB_*         the limited database users the servers log in as (python server.py create-db-users)
  DASHBOARD_PASSWORD_HASH      the login password, hashed (python server.py set-password)
  SHARE_URL                    the https:// address of a tunnel pointed at port 8001; on AppSail, the app's own address;
                               on Render, defaults to RENDER_EXTERNAL_URL
  X_ZOHO_CATALYST_LISTEN_PORT  set by Catalyst AppSail: then one port carries the app and its share links (see README)

Commands: python server.py [set-password | create-db-users | backup | build-appsail]
"""
import getpass
import hashlib
import hmac
import json
import logging
import math
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import uuid
from contextlib import contextmanager
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from logging.handlers import RotatingFileHandler
from pathlib import Path
from urllib.parse import parse_qs, quote, urlsplit

import psycopg
from psycopg import sql
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

ROOT = Path(__file__).parent
# Only these files are served, so .git, db/, .env, logs, backups and this script stay private
PAGES = {
    "/": "index.html",
    "/index.html": "index.html",
    "/home.js": "home.js",
    "/login.html": "login.html",
    "/login.js": "login.js",
    "/qa.html": "qa.html",
    "/app.js": "app.js",
    "/project.html": "project.html",
    "/project.js": "project.js",
    "/styles.css": "styles.css",
    "/theme.js": "theme.js",
    "/favicon.svg": "favicon.svg",
    "/bg-light.svg": "bg-light.svg",
    "/bg-dark.svg": "bg-dark.svg",
    "/vendor/chart.umd.min.js": "vendor/chart.umd.min.js",
    "/vendor/lucide.min.js": "vendor/lucide.min.js",
    "/vendor/inter.woff2": "vendor/inter.woff2",
    "/vendor/outfit.woff2": "vendor/outfit.woff2",
}
CONTENT_TYPES = {".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".svg": "image/svg+xml"}
# The login page and what it needs; everything else on port 8000 needs a login
PUBLIC = {"/login.html", "/login.js", "/styles.css", "/theme.js", "/favicon.svg", "/bg-light.svg", "/bg-dark.svg",
          "/vendor/inter.woff2", "/vendor/outfit.woff2", "/api/login"}
# What share links may load from port 8001
SHARE_FILES = {"/qa.html", "/app.js", "/project.html", "/project.js", "/styles.css", "/theme.js", "/favicon.svg", "/bg-light.svg", "/bg-dark.svg",
               *(p for p in PAGES if p.startswith("/vendor/"))}
SECURITY_HEADERS = {
    # Only this site's own files may run or load, so an injected script or a file hijacked elsewhere can't
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; "
                               "base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    "X-Frame-Options": "DENY",  # no other site may show these pages in a frame (clickjacking)
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",  # share codes are in URLs
}
# API name -> (table, {JSON key: column})
TABLES = {
    "manual": ("manual_testing", {k: k for k in ("release", "jira", "cases", "bugs", "sit", "bat", "regression")}),
    "performance": ("performance_testing", {
        "project": "project", "scripts": "scripts", "testData": "test_data", "dryRun": "dry_run",
        "loadTests": "load_tests", "reports": "reports", "recommendations": "recommendations",
    }),
    "targets": ("targets", {"title": "title", "category": "category", "date": "due_date", "completed": "completed"}),
    # shortcut: the owner's pages get every project's data and filter it; add per-project reads if there are many
    "projects": ("projects", {"name": "name", "shareToken": "share_token", "shareExpires": "share_expires"}),
    "tables": ("project_tables", {"projectId": "project_id", "name": "name", "columns": "columns"}),
    "rows": ("project_rows", {"tableId": "table_id", "data": "data"}),
    "projectTargets": ("project_targets", {"projectId": "project_id", "title": "title", "category": "category", "date": "due_date", "completed": "completed"}),
}
# Set only by the server (share links), or only when a record is created (the project or table it belongs to)
NOT_WRITABLE = {"POST": {"shareToken", "shareExpires"}, "PUT": {"shareToken", "shareExpires", "projectId", "tableId"}}
COLUMN_TYPES = ("text", "number", "date")
MAX_BODY = 1_000_000
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
LOG = logging.getLogger("dashboard")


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


def save_env(updates, path=ROOT / ".env"):
    """Sets keys in .env, keeping every other line, and in this process."""
    lines = path.read_text(encoding="utf-8-sig").splitlines() if path.exists() else []
    out = []
    for line in lines:
        key = line.partition("=")[0].strip()
        out.append(f"{key}={updates[key]}" if key in updates else line)
    out += [f"{k}={v}" for k, v in updates.items() if f"{k}={v}" not in out]
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text("\n".join(out) + "\n", encoding="utf-8")
    os.replace(tmp, path)  # all at once, so a crash can't leave .env half written
    os.environ.update(updates)


load_env(ROOT / ".env")
SHARE_PORT = 8001
# The public address of a tunnel that points at SHARE_PORT; without one, share links work only on this computer
# Render sets RENDER_EXTERNAL_URL to the service's own https:// address
SHARE_URL = (os.environ.get("SHARE_URL") or os.environ.get("RENDER_EXTERNAL_URL") or f"http://127.0.0.1:{SHARE_PORT}").strip().rstrip("/")
APPSAIL_PORT = os.environ.get("X_ZOHO_CATALYST_LISTEN_PORT")  # set only on Catalyst AppSail


def hash_password(password, salt=None):
    """scrypt at OWASP's recommended cost (128 MiB per try), so a stolen hash is slow to crack."""
    salt = salt or os.urandom(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**17, r=8, p=1, maxmem=2**28)
    return f"scrypt${salt.hex()}${digest.hex()}"


def check_password(password, stored):
    try:
        salt = bytes.fromhex(stored.split("$")[1])
    except (IndexError, ValueError):
        return False
    return hmac.compare_digest(hash_password(password, salt), stored)


class RateLimit:
    """At most `limit` hits per minute for each key (a visitor's IP, or "login")."""

    def __init__(self, limit):
        self.limit, self.hits, self.lock = limit, {}, threading.Lock()

    def hit(self, key):
        """Counts one hit; False once the key is over its limit."""
        now = time.monotonic()
        with self.lock:
            if len(self.hits) > 10_000:  # shortcut: caps memory by forgetting everyone at once during a flood
                self.hits.clear()
            recent = [t for t in self.hits.get(key, []) if now - t < 60]
            allowed = len(recent) < self.limit
            self.hits[key] = recent + [now] if allowed else recent
            return allowed


SESSIONS = {}  # login cookie -> when it expires; kept in memory, so restarting the server logs you out
SESSION_SECONDS = 12 * 3600
COOKIE = "dashboard_session"
LOGIN_LIMIT = RateLimit(5)  # login tries per minute, for everyone together: there is one owner
SHARE_LIMIT = RateLimit(120)  # share-link data requests per minute, per visitor

# Who each kind of connection logs in as: (user setting, password setting). The servers never use the owner account.
DB_LOGINS = {"app": ("APP_DB_USER", "APP_DB_PASSWORD"), "share": ("SHARE_DB_USER", "SHARE_DB_PASSWORD"), "admin": ("PGUSER", "PGPASSWORD")}
# At most this many open connections per kind, so a flood can't use up PostgreSQL's limit (100 by default)
DB_SLOTS = {"app": threading.BoundedSemaphore(10), "share": threading.BoundedSemaphore(5), "admin": threading.BoundedSemaphore(5)}


@contextmanager
def connect(role="app"):
    """A database connection as `role`: app (read/write), share (read-only) or admin (the owner, for setup and tests)."""
    if not DB_SLOTS[role].acquire(timeout=5):
        raise ApiError(503, "The server is busy. Try again in a moment.")
    user, password = DB_LOGINS[role]
    try:
        with psycopg.connect(
            dbname=os.environ.get("PGDATABASE", "qa_dashboard"),
            user=os.environ.get(user) or os.environ.get("PGUSER", "postgres"),
            password=os.environ.get(password) or os.environ.get("PGPASSWORD"),
            connect_timeout=5,
            row_factory=dict_row,
        ) as conn:
            yield conn
    finally:
        DB_SLOTS[role].release()


def read_table(conn, name, where=sql.SQL(""), params=()):
    table, columns = TABLES[name]
    fields = [sql.SQL("{} AS {}").format(sql.Identifier(c), sql.Identifier(k)) for k, c in columns.items()]
    query = sql.SQL("SELECT id, {} FROM {} {} ORDER BY id").format(sql.SQL(", ").join(fields), sql.Identifier(table), where)
    return conn.execute(query, params).fetchall()


def owner_data(conn):
    """Everything, for the owner's pages, plus what the home page needs to show share links."""
    qa_share = conn.execute("SELECT token, expires FROM qa_share").fetchone() or {}
    return {**{name: read_table(conn, name) for name in TABLES}, "shareUrl": SHARE_URL,
            "qaShareToken": qa_share.get("token"), "qaShareExpires": qa_share.get("expires")}


def share_token(text):
    try:
        return str(uuid.UUID(text))
    except ValueError:
        raise ApiError(404, "This share link is not valid or has expired.")


def read_shared(conn, token):
    """One project's data for a live share link, without any share codes."""
    if conn.execute("SELECT 1 FROM qa_share WHERE token = %s AND (expires IS NULL OR expires >= current_date)", [token]).fetchone():
        return {name: read_table(conn, name) for name in ("manual", "performance", "targets")}
    project = conn.execute("SELECT id, name FROM projects WHERE share_token = %s "
                           "AND (share_expires IS NULL OR share_expires >= current_date)", [token]).fetchone()
    if not project:
        raise ApiError(404, "This share link is not valid or has expired.")
    mine = sql.SQL("WHERE project_id = %s")
    return {
        "projects": [project],
        "tables": read_table(conn, "tables", mine, [project["id"]]),
        "rows": read_table(conn, "rows", sql.SQL("WHERE table_id IN (SELECT id FROM project_tables WHERE project_id = %s)"), [project["id"]]),
        "projectTargets": read_table(conn, "projectTargets", mine, [project["id"]]),
    }


def update_share_link(conn, body):
    """Gives a project a new share code (the old link stops working) and/or sets the last day its link works."""
    project = body.get("project")
    if project == "qa":
        table, token, expires, where = "qa_share", "token", "expires", sql.SQL("TRUE")
    elif type(project) is int:
        table, token, expires, where = "projects", "share_token", "share_expires", sql.SQL("id = {}").format(sql.Literal(project))
    else:
        raise ApiError(400, "Unknown project")
    sets, values = [], []
    if body.get("reset") is True:
        sets.append(sql.SQL("{} = gen_random_uuid()").format(sql.Identifier(token)))
    if "expires" in body:
        sets.append(sql.SQL("{} = %s").format(sql.Identifier(expires)))
        values.append(body["expires"] or None)
    if not sets:
        raise ApiError(400, "Nothing to change")
    cur = conn.execute(sql.SQL("UPDATE {} SET {} WHERE {}").format(sql.Identifier(table), sql.SQL(", ").join(sets), where), values)
    if cur.rowcount == 0:
        raise ApiError(404, "That project no longer exists. Refresh the page.")


def validate(name, body):
    """Checks free-form input at the door, so odd data can't break the pages (stored XSS) or bloat the database."""
    for key, value in body.items():
        if isinstance(value, str) and len(value) > (100 if key == "name" else 10_000):
            raise ApiError(400, f"{key} is too long.")
    if name == "tables" and "columns" in body:
        columns = body["columns"]
        if not isinstance(columns, list) or not 1 <= len(columns) <= 50:
            raise ApiError(400, "A table needs 1 to 50 attributes.")
        for c in columns:
            if not (isinstance(c, dict) and c.keys() == {"name", "type"} and c["type"] in COLUMN_TYPES
                    and isinstance(c["name"], str) and 0 < len(c["name"].strip()) <= 60):
                raise ApiError(400, "Each attribute needs a name of up to 60 characters and a type: text, number or date.")
        names = [c["name"].strip().lower() for c in columns]
        if len(set(names)) != len(names):
            raise ApiError(400, "Attribute names must be different.")
    if name == "rows" and "data" in body:
        data = body["data"]
        if not isinstance(data, dict) or len(data) > 50:
            raise ApiError(400, "A row holds up to 50 values.")
        for key, value in data.items():
            ok = (value is None or (isinstance(value, str) and len(value) <= 1_000)
                  or (isinstance(value, int) and not isinstance(value, bool))
                  or (isinstance(value, float) and math.isfinite(value)))
            if len(key) > 60 or not ok:
                raise ApiError(400, "Each value must be text (up to 1,000 characters), a number, a date or empty.")


def rename_columns(conn, table_id, body):
    """Rows store values under column names, so when {"renamed": {old name: new name}} renames a column, its values move too."""
    renamed = body.get("renamed", {})
    if not isinstance(renamed, dict) or not all(isinstance(n, str) for n in renamed.values()):
        raise ApiError(400, "renamed must map old attribute names to new ones.")
    table = conn.execute("SELECT columns FROM project_tables WHERE id = %s FOR UPDATE", [table_id]).fetchone()
    if not table:
        return  # the update that follows answers 404
    kept = {renamed.get(c["name"], c["name"]) for c in table["columns"]}
    if len(kept) < len(table["columns"]) or not kept <= {c["name"] for c in body["columns"]}:
        # Another tab added or renamed a column since this page loaded; saving would hide that column's values
        raise ApiError(409, "This table's columns changed in another tab. Refresh the page and try again.")
    if renamed:
        conn.execute("UPDATE project_rows SET data = (SELECT coalesce(jsonb_object_agg(coalesce(%s ->> key, key), value), '{}') "
                     "FROM jsonb_each(data)) WHERE table_id = %s", [Jsonb(renamed), table_id])


def write(conn, method, name, row_id, body):
    table, columns = TABLES[name]
    table = sql.Identifier(table)
    if method == "DELETE":
        cur = conn.execute(sql.SQL("DELETE FROM {} WHERE id = %s").format(table), [row_id])
    else:
        validate(name, body)
        if method == "PUT" and name == "tables" and "columns" in body:
            rename_columns(conn, row_id, body)
        keys = [k for k in columns if k in body and k not in NOT_WRITABLE[method]]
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


def reject_constant(name):
    raise ValueError(f"{name} is not allowed")  # Python's json would otherwise accept NaN and Infinity


class Handler(BaseHTTPRequestHandler):
    db_role = "app"
    public_host = None  # the address it also answers at on the internet: none on this computer, see OnePortHandler
    timeout = 20  # seconds a silent connection may stay open
    cookie = None  # Set-Cookie for this response, after a login or logout

    def end_headers(self):
        for key, value in SECURITY_HEADERS.items():  # on every response, error pages included
            self.send_header(key, value)
        super().end_headers()

    def send(self, status, content, content_type, cache="no-store", headers=()):
        self.send_response(status)
        if content_type.startswith(("text/", "application/json")):
            content_type += "; charset=utf-8"
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", cache)
        for key, value in headers:
            self.send_header(key, value)
        if self.cookie:
            self.send_header("Set-Cookie", self.cookie)
        self.end_headers()
        self.wfile.write(content)

    def visitor(self):
        # Behind a Cloudflare tunnel every request comes from 127.0.0.1; Cloudflare passes the visitor's IP in this header
        headers = getattr(self, "headers", None)  # missing when the request line itself was bad
        return (headers and headers.get("CF-Connecting-IP")) or self.client_address[0]

    def log_message(self, format, *args):
        # To the console and logs/access.log; share codes are blanked out: any UUID in a request line is one
        LOG.info("%s %s %s", self.db_role, self.visitor(), UUID_RE.sub("<code>", format % args))

    def session(self):
        """The visitor's login cookie, if it is one we gave out and it hasn't expired."""
        try:
            morsel = SimpleCookie(self.headers.get("Cookie", "")).get(COOKIE)
        except CookieError:
            return None
        if morsel and SESSIONS.get(morsel.value, 0) > time.time():
            return morsel.value
        if morsel:
            SESSIONS.pop(morsel.value, None)
        return None

    def authorized(self):
        """Port 8000 answers only requests addressed to this computer, and only after login. Sends any refusal itself."""
        port = self.server.server_port
        if self.headers.get("Host") not in (f"127.0.0.1:{port}", f"localhost:{port}", self.public_host):
            # A web page can point its own domain at 127.0.0.1 (DNS rebinding), but its requests still name that domain
            self.send(403, f"Open the dashboard at http://127.0.0.1:{port}".encode(), "text/plain")
            return False
        path = self.path.split("?")[0]
        if path in PUBLIC or self.session():
            return True
        if path.startswith("/api/"):
            self.send(401, b'{"error": "Please log in."}', "application/json")
        else:
            self.send(302, b"", "text/plain", headers=[("Location", "/login.html?next=" + quote(self.path, safe=""))])
        return False

    def cookie_flags(self):
        # On the internet (HTTPS) the cookie must never travel unencrypted
        return "HttpOnly; SameSite=Strict; Path=/" + ("; Secure" if self.public_host else "")

    def login(self, body):
        if not LOGIN_LIMIT.hit("login"):
            raise ApiError(429, "Too many tries. Wait a minute and try again.")
        password, stored = body.get("password"), os.environ.get("DASHBOARD_PASSWORD_HASH", "")
        if not (isinstance(password, str) and stored and check_password(password, stored)):
            self.log_message("login failed")
            raise ApiError(401, "Wrong password.")
        token = secrets.token_urlsafe(32)
        SESSIONS[token] = time.time() + SESSION_SECONDS
        self.cookie = f"{COOKIE}={token}; {self.cookie_flags()}; Max-Age={SESSION_SECONDS}"
        self.log_message("login ok")
        return {"ok": True}

    def logout(self):
        SESSIONS.pop(self.session(), None)
        self.cookie = f"{COOKIE}=; {self.cookie_flags()}; Max-Age=0"
        return {"ok": True}

    def read_body(self):
        # Requiring JSON also stops other websites from posting here through a plain form
        if self.headers.get_content_type() != "application/json":
            raise ApiError(415, "Content-Type must be application/json")
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 <= length <= MAX_BODY:
                raise ApiError(413, "Request too large")
            body = json.loads(self.rfile.read(length), parse_constant=reject_constant)
        except (ValueError, RecursionError):
            raise ApiError(400, "Invalid JSON")
        if not isinstance(body, dict):
            raise ApiError(400, "Expected a JSON object")
        return body

    def api(self):
        parts = self.path.strip("/").split("/")[1:]
        if self.command == "POST" and parts == ["login"]:
            return self.login(self.read_body())
        if self.command == "POST" and parts == ["logout"]:
            return self.logout()
        if self.command == "GET":
            if parts != ["data"]:
                raise ApiError(404, "Not found")
            with connect(self.db_role) as conn:
                return owner_data(conn)
        if self.command == "POST" and parts == ["share-link"]:
            body = self.read_body()
            with connect(self.db_role) as conn:
                update_share_link(conn, body)
                return owner_data(conn)

        has_id = len(parts) == 2 and parts[1].isascii() and parts[1].isdigit()
        if parts[0:1] == [] or parts[0] not in TABLES or (len(parts) != 1 if self.command == "POST" else not has_id):
            raise ApiError(404, "Not found")
        body = None if self.command == "DELETE" else self.read_body()
        with connect(self.db_role) as conn:
            write(conn, self.command, parts[0], int(parts[1]) if has_id else None, body)
            return owner_data(conn)

    def handle_api(self):
        try:
            status, result = 200, self.api()
        except ApiError as e:
            status, result = e.status, {"error": str(e)}
        except (psycopg.DataError, psycopg.IntegrityError) as e:
            # The details (table and constraint names) go to the log, not to the browser
            self.log_error("rejected by the database: %s", e.diag.message_primary or e)
            status, result = 400, {"error": "A value isn't allowed, or the record it belongs to no longer exists. Check it and refresh the page."}
        except psycopg.Error as e:
            self.log_error("database error: %s", e)
            status, result = 500, {"error": "Database error. See the server window for details."}
        self.send(status, json.dumps(result, default=str).encode(), "application/json")

    def do_GET(self):
        if not self.authorized():
            return
        if self.path.startswith("/api/"):
            return self.handle_api()
        name = PAGES.get(self.path.split("?")[0])
        if not name:
            return self.send(404, b"Not found", "text/plain")
        # Pinned library versions never change; our own files are checked again on every load
        cache = "max-age=31536000, immutable" if name.startswith("vendor/") else "no-cache"
        self.send(200, (ROOT / name).read_bytes(), CONTENT_TYPES[Path(name).suffix], cache)

    def do_POST(self):
        if self.authorized():
            self.handle_api()

    do_PUT = do_DELETE = do_POST


class ShareHandler(Handler):
    """View-only server for share links: a few files and GET /api/share/<code>, nothing that changes data.

    A separate port, not a check on the visitor's IP, because a tunnel makes every visitor look like 127.0.0.1.
    """
    db_role = "share"

    def authorized(self):
        return True  # no login: the share code in the link is the permission

    def api(self):
        if not SHARE_LIMIT.hit(self.visitor()):
            raise ApiError(429, "Too many requests. Wait a minute and try again.")
        if self.command != "GET":
            raise ApiError(405, "Shared dashboards are view-only")
        parts = self.path.split("?")[0].strip("/").split("/")
        if len(parts) != 3 or parts[1] != "share":
            raise ApiError(404, "Not found")
        token = share_token(parts[2])  # checked before connecting, so junk requests never reach the database
        with connect(self.db_role) as conn:
            return read_shared(conn, token)

    def do_GET(self):
        if not self.path.startswith("/api/") and self.path.split("?")[0] not in SHARE_FILES:
            return self.send(404, b"Not found", "text/plain")
        super().do_GET()


class OnePortHandler(Handler):
    """Catalyst AppSail gives one port: share-link requests get ShareHandler's view-only rules and database user, the rest the login."""

    @property
    def public_host(self):
        return urlsplit(SHARE_URL).netloc

    def parse_request(self):
        ok = super().parse_request()
        if ok:  # decided per request, as one connection can carry several
            path, _, query = self.path.partition("?")
            # A share page only with a share code; the scripts and styles it loads hold no data
            self.shared = path.startswith("/api/share/") or (
                path in SHARE_FILES and (not path.endswith(".html") or "share" in parse_qs(query)))
            self.db_role = (ShareHandler if self.shared else Handler).db_role
        return ok

    def authorized(self):
        return self.shared or super().authorized()

    def api(self):
        return ShareHandler.api(self) if self.shared else super().api()


class Server(ThreadingHTTPServer):
    allow_reuse_address = False  # on Windows, address reuse would let a second server silently share the port
    max_connections = 50

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.slots = threading.BoundedSemaphore(self.max_connections)

    def process_request(self, request, client_address):
        # Past the cap, a new connection is closed at once instead of getting yet another thread
        if self.slots.acquire(blocking=False):
            super().process_request(request, client_address)
        else:
            self.shutdown_request(request)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def set_password():
    """Asks for the login password twice and saves only its hash in .env."""
    while True:
        password = getpass.getpass("New dashboard password (at least 12 characters): ")
        if len(password) < 12:
            print("Too short, try again.")
        elif getpass.getpass("Type it again: ") != password:
            print("The two don't match, try again.")
        else:
            break
    save_env({"DASHBOARD_PASSWORD_HASH": hash_password(password)})
    print("Password saved. If the server is running, restart it.")


def create_db_users():
    """Creates the two limited database users the servers log in as, and saves their passwords in .env.

    Runs as the owner account (PGUSER/PGPASSWORD). Running it again gives both users new passwords.
    """
    users = {"APP_DB": ("dashboard_app", "SELECT, INSERT, UPDATE, DELETE"), "SHARE_DB": ("dashboard_share", "SELECT")}
    saved = {}
    with connect("admin") as conn:
        database = sql.Identifier(conn.info.dbname)
        is_super = conn.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user").fetchone()["rolsuper"]
        for prefix, (user, rights) in users.items():
            password, name = secrets.token_urlsafe(24), sql.Identifier(user)
            exists = conn.execute("SELECT 1 FROM pg_roles WHERE rolname = %s", [user]).fetchone()
            # BYPASSRLS: Supabase turns on row-level security for new tables, which with no policies hides every row.
            # The grants below are what limit these users; this app has no row-level rules.
            # Only a superuser may write NOSUPERUSER (Supabase's postgres isn't one, so it can't make superusers either); new roles default to it.
            conn.execute(sql.SQL("{} ROLE {} LOGIN {} NOCREATEDB NOCREATEROLE BYPASSRLS PASSWORD {}").format(
                sql.SQL("ALTER" if exists else "CREATE"), name, sql.SQL("NOSUPERUSER" if is_super else ""), sql.Literal(password)))
            conn.execute(sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(database, name))
            conn.execute(sql.SQL("GRANT USAGE ON SCHEMA public TO {}").format(name))
            conn.execute(sql.SQL("GRANT {} ON ALL TABLES IN SCHEMA public TO {}").format(sql.SQL(rights), name))
            # Tables that db/schema.sql adds later get the same rights
            conn.execute(sql.SQL("ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT {} ON TABLES TO {}").format(sql.SQL(rights), name))
            ref = os.environ.get("PGUSER", "").partition(".")[2]  # Supabase's pooler wants name.project-ref, like PGUSER
            saved[f"{prefix}_USER"], saved[f"{prefix}_PASSWORD"] = f"{user}.{ref}" if ref else user, password
        # Supabase's public Data API logs in as anon/authenticated, which get every new table by default: this app never uses it
        api = [r["rolname"] for r in conn.execute("SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')")]
        if api:
            names = sql.SQL(", ").join(map(sql.Identifier, api))
            conn.execute(sql.SQL("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {}").format(names))
            conn.execute(sql.SQL("ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM {}").format(names))
    save_env(saved)
    print("Database users ready: dashboard_app (read and write) and dashboard_share (read only). Their passwords are in .env.")


def backup():
    """Saves the whole database to backups/ with pg_dump, as the owner account, and keeps the newest 30 copies."""
    installed = sorted(Path("C:/Program Files/PostgreSQL").glob("*/bin/pg_dump.exe"),
                       key=lambda p: int(p.parts[-3]) if p.parts[-3].isdigit() else 0)
    pg_dump = shutil.which("pg_dump") or (installed and str(installed[-1]))
    if not pg_dump:
        sys.exit("pg_dump not found: add PostgreSQL's bin folder to PATH.")
    folder = ROOT / "backups"
    folder.mkdir(exist_ok=True)
    database = os.environ.get("PGDATABASE", "qa_dashboard")
    out = folder / f"{database}-{time.strftime('%Y%m%d-%H%M%S')}.dump"
    # Only public: on Supabase the database also holds its own schemas (auth, storage...) that the owner can't fully read
    subprocess.run([pg_dump, "--format=custom", "--schema=public", f"--file={out}", database], check=True,
                   env={**os.environ, "PGUSER": os.environ.get("PGUSER", "postgres")})
    for old in sorted(folder.glob(f"{database}-*.dump"))[:-30]:
        old.unlink()
    print(f"Backup saved: {out}")


def build_appsail():
    """Puts what AppSail runs in appsail/: server.py, the pages and the Linux build of the dependencies. Never .env, data or logs."""
    out = ROOT / "appsail"
    shutil.rmtree(out, ignore_errors=True)
    for name in ["server.py", *set(PAGES.values())]:
        (out / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, out / name)
    # shortcut: assumes AppSail's Python 3.12 on x86-64 Linux; change both if the deploy's stack or machine differs
    subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "-r", str(ROOT / "requirements.txt"), "-t", str(out),
                    "--platform", "manylinux2014_x86_64", "--python-version", "3.12", "--implementation", "cp", "--only-binary=:all:"], check=True)
    print(f"Ready to deploy: {out}")


def main(command):
    if command == "set-password":
        return set_password()
    if command == "create-db-users":
        return create_db_users()
    if command == "backup":
        return backup()
    if command == "build-appsail":
        return build_appsail()
    if command:
        sys.exit("Usage: python server.py [set-password | create-db-users | backup | build-appsail]")
    if not SHARE_URL.startswith(("https://",) if APPSAIL_PORT else ("https://", f"http://127.0.0.1:{SHARE_PORT}")):
        sys.exit("SHARE_URL must be an https:// address (your tunnel, or on AppSail the app's own address). See README.")
    if not (os.environ.get("APP_DB_USER") and os.environ.get("SHARE_DB_USER")):
        sys.exit("The servers need their own limited database users. Run once: python server.py create-db-users")
    for role in ("app", "share"):
        with connect(role) as conn:
            if conn.execute("SELECT rolsuper FROM pg_roles WHERE rolname = current_user").fetchone()["rolsuper"]:
                sys.exit(f"{os.environ[DB_LOGINS[role][0]]} must not be a database superuser. Run: python server.py create-db-users")
    if not os.environ.get("DASHBOARD_PASSWORD_HASH"):
        if APPSAIL_PORT:
            sys.exit("Set DASHBOARD_PASSWORD_HASH in AppSail's environment variables (copy it from .env). See README.")
        print("First run: choose the password you will log in with.")
        set_password()
    handlers = [logging.StreamHandler()]
    if not APPSAIL_PORT:  # AppSail keeps what the app prints in its own logs
        (ROOT / "logs").mkdir(exist_ok=True)
        handlers.append(RotatingFileHandler(ROOT / "logs" / "access.log", maxBytes=1_000_000, backupCount=5, encoding="utf-8"))
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s", handlers=handlers)
    if APPSAIL_PORT:
        # Catalyst's HTTPS is in front: this one port carries the app, behind the login, and the share links
        with Server(("0.0.0.0", int(APPSAIL_PORT)), OnePortHandler) as server:
            print(f"My Personal Dashboard on AppSail: {SHARE_URL}", flush=True)
            server.serve_forever()
        return
    # Port 8000 has no HTTPS, so it listens only on this computer: never point a tunnel at it
    with Server(("127.0.0.1", 8000), Handler) as server, Server(("127.0.0.1", SHARE_PORT), ShareHandler) as share:
        threading.Thread(target=share.serve_forever, daemon=True).start()
        print("My Personal Dashboard: http://127.0.0.1:8000  (Ctrl+C to stop)")
        print(f"Share links (view only): {SHARE_URL}  - point a tunnel at port {SHARE_PORT} only, never 8000", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main(" ".join(sys.argv[1:]))
