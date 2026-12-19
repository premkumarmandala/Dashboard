"""Self-check: python test_server.py. Works in its own temporary schema, so real tables are untouched."""
import json
import os
import tempfile
import threading
import urllib.error
import urllib.request
from pathlib import Path

os.environ["PGOPTIONS"] = "-c search_path=qa_dashboard_test"
import server


def call(method, path, body=None, content_type="application/json", base=None):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request((base or BASE) + path, data, {"Content-Type": content_type}, method=method)
    try:
        with urllib.request.urlopen(req) as res:
            return res.status, json.load(res)
    except urllib.error.HTTPError as e:
        raw = e.read()
        return e.code, json.loads(raw) if raw.startswith(b"{") else raw


with tempfile.TemporaryDirectory() as folder:
    env = Path(folder) / ".env"
    env.write_text("\ufeff# note=x\n\nQA_A = p#a=ss \nQA_B='q r'\nQA_C=\nQA_D=file\n", encoding="utf-8")
    os.environ["QA_D"] = "shell"
    server.load_env(env)
    assert [os.environ.get(k) for k in ("QA_A", "QA_B", "QA_C", "QA_D")] == ["p#a=ss", "q r", None, "shell"]

with server.connect() as conn:
    conn.execute("CREATE SCHEMA qa_dashboard_test")
httpd = server.Server(("127.0.0.1", 0), server.Handler)
BASE = f"http://127.0.0.1:{httpd.server_port}"
threading.Thread(target=httpd.serve_forever, daemon=True).start()
share_httpd = server.Server(("127.0.0.1", 0), server.ShareHandler)
SHARE = f"http://127.0.0.1:{share_httpd.server_port}"
threading.Thread(target=share_httpd.serve_forever, daemon=True).start()
try:
    with server.connect() as conn:
        for name in ("schema.sql", "seed.sql", "seed.sql"):  # seeding twice must not duplicate rows
            conn.execute((server.ROOT / "db" / name).read_text())

    status, data = call("GET", "/api/data")
    assert status == 200 and [len(data[k]) for k in ("manual", "performance", "targets")] == [6, 5, 4]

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
        assert call("POST", "/api/manual", bad)[0] == 400, bad
    assert call("POST", "/api/manual", record, "text/plain")[0] == 415
    assert call("PUT", "/api/manual", record)[0] == 404

    # User projects: tables and rows are stored as JSON
    status, data = call("POST", "/api/projects", {"name": "Budget"})
    pid = data["projects"][-1]["id"]
    cols = [{"name": "Month", "type": "text"}, {"name": "Sales", "type": "number"}]
    status, data = call("POST", "/api/tables", {"projectId": pid, "name": "Expenses", "columns": cols})
    table = data["tables"][-1]
    assert status == 200 and table == {"id": table["id"], "projectId": pid, "name": "Expenses", "columns": cols}
    status, data = call("POST", "/api/rows", {"tableId": table["id"], "data": {"Month": "O'Brien", "Sales": 5}})
    assert status == 200 and data["rows"][-1]["data"] == {"Month": "O'Brien", "Sales": 5}
    cols.append({"name": "Tax", "type": "number"})
    status, data = call("PUT", f"/api/tables/{table['id']}", {"columns": cols})
    assert status == 200 and data["tables"][-1]["columns"] == cols
    status, data = call("POST", "/api/projectTargets", {"projectId": pid, "title": "t", "date": "2027-01-31", "completed": False})
    assert status == 200 and data["projectTargets"][-1]["date"] == "2027-01-31"
    assert call("POST", "/api/tables", {"projectId": pid, "name": "x", "columns": "x"})[0] == 400
    assert call("POST", "/api/rows", {"tableId": table["id"], "data": [1]})[0] == 400
    assert call("POST", "/api/tables", {"projectId": 999999, "name": "x", "columns": []})[0] == 400
    status, data = call("DELETE", f"/api/projects/{pid}")
    assert status == 200 and [len(data[k]) for k in ("projects", "tables", "rows", "projectTargets")] == [0, 0, 0, 0]
    # Share links: read-only, one project each, never the tokens
    status, data = call("GET", "/api/data")
    assert data["shareUrl"] and data["qaShareToken"]
    status, shared = call("GET", f"/api/share/{data['qaShareToken']}", base=SHARE)
    assert status == 200 and len(shared["manual"]) == 6 and "projects" not in shared
    tokens = []
    for name in ("A", "B"):
        data = call("POST", "/api/projects", {"name": name})[1]
        p = data["projects"][-1]
        t = call("POST", "/api/tables", {"projectId": p["id"], "name": f"T{name}", "columns": [{"name": "n", "type": "number"}]})[1]["tables"][-1]
        call("POST", "/api/rows", {"tableId": t["id"], "data": {"n": 1}})
        call("POST", "/api/projectTargets", {"projectId": p["id"], "title": name, "date": "2027-01-31", "completed": False})
        tokens.append(p["shareToken"])
    for name, token in zip("AB", tokens):
        status, shared = call("GET", f"/api/share/{token}", base=SHARE)
        assert status == 200 and shared["projects"][0]["name"] == name and "shareToken" not in json.dumps(shared)
        assert [t["name"] for t in shared["tables"]] == [f"T{name}"] and len(shared["rows"]) == 1
        assert [t["title"] for t in shared["projectTargets"]] == [name] and "manual" not in shared
    assert call("GET", "/api/share/abc", base=SHARE)[0] == 404
    assert call("GET", "/api/share/00000000-0000-4000-8000-000000000000", base=SHARE)[0] == 404
    for path in ("/api/data", "/", "/index.html", "/server.py", f"/api/share/{tokens[0]}/x"):
        assert call("GET", path, base=SHARE)[0] == 404, path
    assert call("POST", "/api/projects", {"name": "x"}, base=SHARE)[0] == 405
    assert call("DELETE", f"/api/projects/{shared['projects'][0]['id']}", base=SHARE)[0] == 405
    assert urllib.request.urlopen(SHARE + "/project.html?share=x").status == 200

    assert all(urllib.request.urlopen(BASE + p).status == 200 for p in ("/", "/qa.html", "/project.html", "/project.js"))

    assert call("GET", "/server.py")[0] == 404 and call("GET", "/.env")[0] == 404
    print("all checks passed")
finally:
    httpd.shutdown()
    share_httpd.shutdown()
    with server.connect() as conn:
        conn.execute("DROP SCHEMA qa_dashboard_test CASCADE")
