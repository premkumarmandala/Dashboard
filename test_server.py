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


def call(method, path, body=None, content_type="application/json"):
    data = None if body is None else json.dumps(body).encode()
    req = urllib.request.Request(BASE + path, data, {"Content-Type": content_type}, method=method)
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
    assert call("GET", "/server.py")[0] == 404 and call("GET", "/.env")[0] == 404
    print("all checks passed")
finally:
    httpd.shutdown()
    with server.connect() as conn:
        conn.execute("DROP SCHEMA qa_dashboard_test CASCADE")
