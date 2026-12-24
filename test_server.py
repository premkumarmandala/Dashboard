"""Self-check: python test_server.py. Works in its own temporary schema, so real tables are untouched."""
import http.client
import json
import logging
import os
import socket
import tempfile
import threading
import time
from pathlib import Path

os.environ["PGOPTIONS"] = "-c search_path=qa_dashboard_test"
import server

PASSWORD = "correct horse battery"
os.environ["DASHBOARD_PASSWORD_HASH"] = server.hash_password(PASSWORD)
server.Handler.db_role = server.ShareHandler.db_role = "admin"  # the temporary schema belongs to the owner account
COOKIE = None


def request(method, path, body=None, content_type="application/json", base=None, headers=None):
    """One request, redirects not followed; the login cookie goes only to the editing server."""
    host, port = (base or BASE).split("//")[1].split(":")
    conn = http.client.HTTPConnection(host, int(port), timeout=10)
    sent = {"Content-Type": content_type, **({"Cookie": COOKIE} if COOKIE and not base else {}), **(headers or {})}
    conn.request(method, path, None if body is None else json.dumps(body), sent)
    res = conn.getresponse()
    raw = res.read()
    conn.close()
    return res.status, res, json.loads(raw) if raw.startswith(b"{") else raw


def call(method, path, body=None, content_type="application/json", base=None):
    status, _, result = request(method, path, body, content_type, base)
    return status, result


class Capture(logging.Handler):
    lines = []

    def emit(self, record):
        self.lines.append(record.getMessage())


with tempfile.TemporaryDirectory() as folder:
    env = Path(folder) / ".env"
    env.write_text("﻿# note=x\n\nQA_A = p#a=ss \nQA_B='q r'\nQA_C=\nQA_D=file\n", encoding="utf-8")
    os.environ["QA_D"] = "shell"
    server.load_env(env)
    assert [os.environ.get(k) for k in ("QA_A", "QA_B", "QA_C", "QA_D")] == ["p#a=ss", "q r", None, "shell"]
    server.save_env({"QA_B": "new", "QA_NEW": "x$y"}, env)  # keeps every other line, comments included
    assert env.read_text(encoding="utf-8") == "# note=x\n\nQA_A = p#a=ss \nQA_B=new\nQA_C=\nQA_D=file\nQA_NEW=x$y\n"
    assert os.environ["QA_NEW"] == "x$y" and not (Path(folder) / ".env.tmp").exists()

stored = server.hash_password("pw")
assert stored != server.hash_password("pw") and server.check_password("pw", stored)
assert not server.check_password("pW", stored) and not server.check_password("pw", "garbage")
limit = server.RateLimit(2)
assert [limit.hit("a") for _ in range(3)] == [True, True, False] and limit.hit("b")

with server.connect("admin") as conn:
    # A pooler that drops PGOPTIONS would point the tests at the real tables
    assert conn.execute("SHOW search_path").fetchone()["search_path"] == "qa_dashboard_test", "search_path not applied: run the tests against a direct connection"
    conn.execute("CREATE SCHEMA qa_dashboard_test")
httpd = server.Server(("127.0.0.1", 0), server.Handler)
BASE = f"http://127.0.0.1:{httpd.server_port}"
threading.Thread(target=httpd.serve_forever, daemon=True).start()
share_httpd = server.Server(("127.0.0.1", 0), server.ShareHandler)
SHARE = f"http://127.0.0.1:{share_httpd.server_port}"
threading.Thread(target=share_httpd.serve_forever, daemon=True).start()
try:
    with server.connect("admin") as conn:
        for name in ("schema.sql", "seed.sql", "seed.sql"):  # seeding twice must not duplicate rows
            conn.execute((server.ROOT / "db" / name).read_text())

    # Login: everything but the login page needs it, and only requests addressed to this computer are answered
    status, res, _ = request("GET", "/qa.html?x=1")
    assert status == 302 and res.getheader("Location") == "/login.html?next=%2Fqa.html%3Fx%3D1"
    assert call("GET", "/api/data") == (401, {"error": "Please log in."})
    assert call("POST", "/api/manual", {"release": "x"})[0] == 401
    assert request("GET", "/login.html")[0] == 200 and request("GET", "/vendor/inter.woff2")[0] == 200
    for path in ("/favicon.svg", "/bg-light.svg", "/bg-dark.svg"):  # the login page and share links show them too
        for base in (None, SHARE):
            status, res, _ = request("GET", path, base=base)
            assert status == 200 and res.getheader("Content-Type").startswith("image/svg+xml"), path
    for host in ("evil.example", f"evil.example:{httpd.server_port}", f"127.0.0.1:{httpd.server_port + 1}"):
        assert request("GET", "/login.html", headers={"Host": host})[0] == 403, host
    status, res, _ = request("GET", "/login.html")
    assert "default-src 'self'" in res.getheader("Content-Security-Policy") and res.getheader("X-Frame-Options") == "DENY"
    assert res.getheader("X-Content-Type-Options") == "nosniff" and res.getheader("Referrer-Policy") == "no-referrer"
    assert call("POST", "/api/login", {"password": "wrong"}) == (401, {"error": "Wrong password."})
    assert call("POST", "/api/login", {"password": None})[0] == 401
    status, res, _ = request("POST", "/api/login", {"password": PASSWORD})
    cookie = res.getheader("Set-Cookie")
    assert status == 200 and "HttpOnly" in cookie and "SameSite=Strict" in cookie
    COOKIE = cookie.split(";")[0]

    status, res, data = request("GET", "/api/data")
    assert status == 200 and [len(data[k]) for k in ("manual", "performance", "targets")] == [6, 5, 4]
    assert res.getheader("Cache-Control") == "no-store" and "qaShareExpires" in data

    record = {"release": "O'Brien \"; DROP TABLE targets; --", "jira": 1, "cases": 2, "bugs": 0, "sit": 2, "bat": 2, "regression": 3}
    status, data = call("POST", "/api/manual", record)
    row = data["manual"][-1]
    assert status == 200 and row == {"id": row["id"], **record}
    status, data = call("PUT", f"/api/manual/{row['id']}", {"bugs": 9})
    assert status == 200 and data["manual"][-1] == {**row, "bugs": 9}
    status, data = call("DELETE", f"/api/manual/{row['id']}")
    assert status == 200 and len(data["manual"]) == 6 and len(data["targets"]) == 4
    assert call("DELETE", f"/api/manual/{row['id']}")[0] == 404

    status, data = call("POST", "/api/targets", {"title": "t", "category": "Manual", "date": "2027-01-31", "completed": False})
    assert status == 200 and data["targets"][-1]["date"] == "2027-01-31"

    for bad in ({**record, "jira": -1}, {**record, "jira": None}, {**record, "jira": "<b>"}, {"release": "x"}, {}):
        status, result = call("POST", "/api/manual", bad)
        assert status == 400 and "constraint" not in result["error"], bad  # database details stay in the log
    assert call("POST", "/api/manual", {**record, "jira": float("nan")}) == (400, {"error": "Invalid JSON"})
    assert call("POST", "/api/manual", record, "text/plain")[0] == 415
    assert call("PUT", "/api/manual", record)[0] == 404

    # User projects: tables and rows are stored as JSON, and checked at the door
    status, data = call("POST", "/api/projects", {"name": "Budget", "shareToken": "00000000-0000-4000-8000-000000000000"})
    pid = data["projects"][-1]["id"]
    assert data["projects"][-1]["shareToken"] != "00000000-0000-4000-8000-000000000000"  # only the database makes codes
    cols = [{"name": "Month", "type": "text"}, {"name": "Sales", "type": "number"}]
    status, data = call("POST", "/api/tables", {"projectId": pid, "name": "Expenses", "columns": cols})
    table = data["tables"][-1]
    assert status == 200 and table == {"id": table["id"], "projectId": pid, "name": "Expenses", "columns": cols}
    status, data = call("POST", "/api/rows", {"tableId": table["id"], "data": {"Month": "O'Brien", "Sales": 5}})
    row = data["rows"][-1]
    assert status == 200 and row["data"] == {"Month": "O'Brien", "Sales": 5}
    cols.append({"name": "Tax", "type": "number"})
    status, data = call("PUT", f"/api/tables/{table['id']}", {"columns": cols})
    assert status == 200 and data["tables"][-1]["columns"] == cols
    # Renaming columns moves the rows' values with them, even when two columns swap names
    swapped = [{"name": "Sales", "type": "text"}, {"name": "Month", "type": "number"}, {"name": "VAT", "type": "number"}]
    status, data = call("PUT", f"/api/tables/{table['id']}", {"name": "Costs", "columns": swapped, "renamed": {"Month": "Sales", "Sales": "Month", "Tax": "VAT"}})
    assert status == 200 and data["tables"][-1]["name"] == "Costs" and data["tables"][-1]["columns"] == swapped
    assert data["rows"][-1]["data"] == {"Sales": "O'Brien", "Month": 5}
    for bad, code in (({"columns": cols}, 409), ({"columns": swapped[:2]}, 409), ({"columns": swapped, "renamed": {"VAT": "Month"}}, 409),
                      ({"columns": swapped, "renamed": {"VAT": 1}}, 400), ({"columns": swapped, "renamed": []}, 400)):
        assert call("PUT", f"/api/tables/{table['id']}", bad)[0] == code, bad
    assert call("GET", "/api/data")[1]["rows"][-1]["data"] == {"Sales": "O'Brien", "Month": 5}
    assert call("PUT", "/api/tables/999999", {"columns": cols})[0] == 404
    status, data = call("PUT", f"/api/projects/{pid}", {"name": "Household"})
    assert status == 200 and data["projects"][-1]["name"] == "Household"
    status, data = call("POST", "/api/projectTargets", {"projectId": pid, "title": "t", "category": "Automation", "date": "2027-01-31", "completed": False})
    assert status == 200 and data["projectTargets"][-1]["date"] == "2027-01-31" and data["projectTargets"][-1]["category"] == "Automation"
    assert call("POST", "/api/projectTargets", {"projectId": pid, "title": "t", "category": "x" * 41, "date": "2027-01-31"})[0] == 400
    for bad in ("x", [], [{"name": "a", "type": 'text" onfocus="alert(1)'}], [{"name": " ", "type": "text"}],
                [{"name": "a", "type": "text"}, {"name": "A", "type": "number"}], [{"name": "a" * 61, "type": "text"}],
                [{"name": "a", "type": "text", "x": 1}], [{"name": "a", "type": []}], ["a"]):
        assert call("POST", "/api/tables", {"projectId": pid, "name": "x", "columns": bad})[0] == 400, bad
    for bad in ([1], {"a": {"b": 1}}, {"a": "x" * 1001}, {"a": True}, {"a": float("inf")}):
        assert call("POST", "/api/rows", {"tableId": table["id"], "data": bad})[0] == 400, bad
    assert call("POST", "/api/projects", {"name": "x" * 101})[0] == 400
    assert call("POST", "/api/tables", {"projectId": 999999, "name": "x", "columns": [{"name": "a", "type": "text"}]})[0] == 400
    assert call("PUT", f"/api/rows/{row['id']}", {"tableId": 1})[0] == 400  # a row can't move to another table
    assert call("PUT", f"/api/projects/{pid}", {"shareToken": "00000000-0000-4000-8000-000000000000"})[0] == 400
    status, data = call("DELETE", f"/api/projects/{pid}")
    assert status == 200 and [len(data[k]) for k in ("projects", "tables", "rows", "projectTargets")] == [0, 0, 0, 0]

    # Share links: read-only, one project each, never the codes, and they can be reset or given an end date
    status, data = call("GET", "/api/data")
    qa_token = data["qaShareToken"]
    status, res, shared = request("GET", f"/api/share/{qa_token}", base=SHARE)
    assert status == 200 and len(shared["manual"]) == 6 and "projects" not in shared
    assert res.getheader("Cache-Control") == "no-store" and res.getheader("X-Frame-Options") == "DENY"
    tokens, ids = [], []
    for name in ("A", "B"):
        data = call("POST", "/api/projects", {"name": name})[1]
        p = data["projects"][-1]
        t = call("POST", "/api/tables", {"projectId": p["id"], "name": f"T{name}", "columns": [{"name": "n", "type": "number"}]})[1]["tables"][-1]
        call("POST", "/api/rows", {"tableId": t["id"], "data": {"n": 1}})
        call("POST", "/api/projectTargets", {"projectId": p["id"], "title": name, "date": "2027-01-31", "completed": False})
        tokens.append(p["shareToken"])
        ids.append(p["id"])
    for name, token in zip("AB", tokens):
        status, shared = call("GET", f"/api/share/{token}", base=SHARE)
        assert status == 200 and shared["projects"][0]["name"] == name and "shareToken" not in json.dumps(shared)
        assert [t["name"] for t in shared["tables"]] == [f"T{name}"] and len(shared["rows"]) == 1
        assert [t["title"] for t in shared["projectTargets"]] == [name] and "manual" not in shared

    status, data = call("POST", "/api/share-link", {"project": ids[0], "reset": True})
    new_token = data["projects"][0]["shareToken"]
    assert status == 200 and new_token != tokens[0]
    assert call("GET", f"/api/share/{tokens[0]}", base=SHARE)[0] == 404 and call("GET", f"/api/share/{new_token}", base=SHARE)[0] == 200
    for expires, works in (("2000-01-01", False), (None, True), ("2999-12-31", True)):
        assert call("POST", "/api/share-link", {"project": ids[0], "expires": expires})[0] == 200
        assert call("GET", f"/api/share/{new_token}", base=SHARE)[0] == (200 if works else 404), expires
    assert call("POST", "/api/share-link", {"project": "qa", "expires": "2000-01-01"})[1]["qaShareExpires"] == "2000-01-01"
    assert call("GET", f"/api/share/{qa_token}", base=SHARE)[0] == 404
    status, data = call("POST", "/api/share-link", {"project": "qa", "reset": True, "expires": None})
    assert data["qaShareToken"] != qa_token and call("GET", f"/api/share/{data['qaShareToken']}", base=SHARE)[0] == 200
    for bad, code in (({"project": "x", "reset": True}, 400), ({"project": True, "reset": True}, 400),
                      ({"project": ids[0]}, 400), ({"project": 999999, "reset": True}, 404)):
        assert call("POST", "/api/share-link", bad)[0] == code, bad

    Capture.lines.clear()
    server.LOG.addHandler(Capture())
    server.LOG.setLevel(logging.INFO)
    real_connect, used = server.connect, []
    server.connect = lambda role="app": used.append(role) or real_connect(role)
    assert call("GET", "/api/share/abc", base=SHARE)[0] == 404 and used == []  # junk never reaches the database
    server.connect = real_connect
    assert call("GET", "/api/share/00000000-0000-4000-8000-000000000000", base=SHARE)[0] == 404
    assert call("GET", f"/api/share/{tokens[1]}", base=SHARE)[0] == 200
    log = "\n".join(Capture.lines)
    assert tokens[1] not in log and "/api/share/<code>" in log  # share codes never reach the log

    for path in ("/api/data", "/", "/index.html", "/home.js", "/login.html", "/server.py", f"/api/share/{tokens[0]}/x"):
        assert call("GET", path, base=SHARE)[0] == 404, path
    assert call("POST", "/api/projects", {"name": "x"}, base=SHARE)[0] == 405
    assert call("DELETE", f"/api/projects/{ids[0]}", base=SHARE)[0] == 405
    assert request("GET", "/project.html?share=x", base=SHARE, headers={"Host": "abc.trycloudflare.com"})[0] == 200
    server.SHARE_LIMIT.limit, server.SHARE_LIMIT.hits = 2, {}
    assert [call("GET", f"/api/share/{tokens[1]}", base=SHARE)[0] for _ in range(3)] == [200, 200, 429]
    server.SHARE_LIMIT.limit, server.SHARE_LIMIT.hits = 120, {}

    # AppSail: one port carries both, so share requests get the share rules and database user, everything else the login
    server.SHARE_URL, public = "https://dash.example", {"Host": "dash.example"}
    one = server.Server(("127.0.0.1", 0), server.OnePortHandler)
    ONE = f"http://127.0.0.1:{one.server_port}"
    threading.Thread(target=one.serve_forever, daemon=True).start()
    real_connect, used = server.connect, []
    server.connect = lambda role="app": used.append(role) or real_connect("admin")  # the temporary schema belongs to admin
    server.Handler.db_role, server.ShareHandler.db_role = "app", "share"
    try:
        assert request("GET", f"/api/share/{tokens[1]}", base=ONE, headers=public)[0] == 200 and used == ["share"]
        assert request("GET", "/project.html?share=x", base=ONE, headers=public)[0] == 200
        assert request("GET", "/project.js", base=ONE, headers=public)[0] == 200  # what a share page loads
        assert request("POST", f"/api/share/{tokens[1]}", {}, base=ONE, headers=public)[0] == 405
        assert request("GET", "/project.html", base=ONE, headers=public)[0] == 302  # no share code: the owner's page
        assert request("GET", "/api/data", base=ONE, headers=public)[0] == 401
        assert request("POST", "/api/projects", {"name": "x"}, base=ONE, headers=public)[0] == 401
        assert request("GET", "/login.html", base=ONE, headers={"Host": "evil.example"})[0] == 403
        assert request("GET", "/api/data", base=ONE, headers={**public, "Cookie": COOKIE})[0] == 200 and used[1:] == ["app"]
        server.LOGIN_LIMIT.hits = {}
        status, res, _ = request("POST", "/api/login", {"password": PASSWORD}, base=ONE, headers=public)
        assert status == 200 and "; Secure" in res.getheader("Set-Cookie")
    finally:
        server.connect, server.SHARE_URL = real_connect, "http://127.0.0.1:8001"
        server.Handler.db_role = server.ShareHandler.db_role = "admin"
        one.shutdown()

    # Past its connection cap a server closes new connections at once
    tiny = type("Tiny", (server.Server,), {"max_connections": 1})(("127.0.0.1", 0), server.ShareHandler)
    threading.Thread(target=tiny.serve_forever, daemon=True).start()
    hold = socket.create_connection(("127.0.0.1", tiny.server_port))  # sends nothing, so it keeps the only slot
    time.sleep(0.3)
    try:
        refused = call("GET", "/styles.css", base=f"http://127.0.0.1:{tiny.server_port}") and False
    except (ConnectionError, http.client.HTTPException):
        refused = True
    hold.close()
    tiny.shutdown()
    tiny.server_close()
    assert refused

    for path in ("/", "/qa.html", "/project.html", "/project.js", "/home.js"):
        assert request("GET", path)[0] == 200, path
    status, res, _ = request("GET", "/vendor/lucide.min.js")
    assert status == 200 and "immutable" in res.getheader("Cache-Control")
    for path in ("/server.py", "/.env", "/logs/access.log", "/backups/x.dump", "/vendor/LICENSE"):
        assert call("GET", path)[0] == 404, path

    status, res, _ = request("POST", "/api/logout", {})
    assert status == 200 and "Max-Age=0" in res.getheader("Set-Cookie")
    assert call("GET", "/api/data")[0] == 401  # the old cookie no longer works
    server.LOGIN_LIMIT.limit, server.LOGIN_LIMIT.hits = 2, {}
    assert [call("POST", "/api/login", {"password": "wrong"})[0] for _ in range(3)] == [401, 401, 429]

    # The real database users, once created: neither is a superuser, and the share user can't write
    if os.environ.get("APP_DB_USER") and os.environ.get("SHARE_DB_USER"):
        rights = "SELECT rolsuper, has_table_privilege('public.projects', 'INSERT') AS can_write FROM pg_roles WHERE rolname = current_user"
        with server.connect("app") as conn:
            assert conn.execute(rights).fetchone() == {"rolsuper": False, "can_write": True}
        with server.connect("share") as conn:
            assert conn.execute(rights).fetchone() == {"rolsuper": False, "can_write": False}
    print("all checks passed")
finally:
    httpd.shutdown()
    share_httpd.shutdown()
    with server.connect("admin") as conn:
        conn.execute("DROP SCHEMA qa_dashboard_test CASCADE")
