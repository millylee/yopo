"""Exercise upgrade, replay, restore and a matched rollback in fresh temporary data.

YOPO_PRIOR_BIN and YOPO_TEST_BIN must name the two local builds. No contact
with the daily profile, a browser, the registry or a cloud provider.
"""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import build_opener, ProxyHandler, Request

ROOT = Path(__file__).resolve().parents[1]
HTTP = build_opener(ProxyHandler({}))


def exercise(work):
    app = work / "app"
    app.mkdir()
    data = work / "data"
    backup = work / "checkpoint"
    exe = app / "yopo.exe"
    old = Path(os.environ["YOPO_PRIOR_BIN"]).resolve()
    new = Path(os.environ["YOPO_TEST_BIN"]).resolve()
    assert old != new and old.is_file() and new.is_file()
    session = data / "session.json"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    env = {**os.environ, "YOPO_DATA_DIR":str(data),"YOPO_PORT":"0","YOPO_TRAY":"0"}

    def roundtrip(binary, callback, tray=False):
        shutil.copy2(binary, exe)
        proc = subprocess.Popen([exe,"serve"], cwd=app, env={**env, "YOPO_TRAY":"1" if tray else "0"},
                                creationflags=flags, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        try:
            for _ in range(240):
                if session.exists() or proc.poll() is not None:
                    break
                time.sleep(.05)
            assert session.exists() and proc.poll() is None
            base = "http://127.0.0.1:" + str(json.loads(session.read_bytes())["port"])

            def request(command=None):
                url = base + ("/api/command" if command else "/api/state")
                body = json.dumps(command).encode() if command else None
                resp = HTTP.open(Request(url,body,headers={"Content-Type":"application/json","X-Yopo":"1"}),timeout=12)
                result = json.load(resp)
                assert result["ok"]
                return result
            callback(request)
        finally:
            if proc.poll() is None and session.exists():
                subprocess.run([exe,"stop"],cwd=app,env=env,capture_output=True,creationflags=flags,
                               timeout=10,check=True)
                proc.wait(timeout=15)
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=5)
            diag = proc.stderr.read().decode(errors="replace")
            assert proc.returncode == 0 and not session.exists(), diag
            if tray:
                assert "tray unavailable" not in diag, diag

    seed = {"id":"sample","title":"Sample","spaceId":"work","url":"https://example.test/page",
            "type":"bookmark","parentId":None,"deletedAt":None,"sort":1024}
    op = {"action":"apply","id":"op","clientId":"demo","changes":[{"before":None,"after":seed}]}

    def create(request):
        request(op)
        request({"action":"snapshot"})
        assert request()["nodes"] == [seed]

    def upgrade(request):
        state = request()
        assert state["nodes"] == [seed] and state["protocolVersion"] == 1
        request(op)
        assert request()["revision"] == state["revision"]
        request({"action":"apply","id":"edit","clientId":"demo",
                 "changes":[{"before":seed,"after":{**seed,"title":"Another"}}]})
        sid = state["snapshots"][0]["id"]
        delta = request({"action":"previewRestore","snapshotId":sid})
        assert len(delta["changes"]) == 1 and delta["changes"][0]["after"] == seed
        request({"action":"restore","snapshotId":sid,"revision":delta["revision"]})
        assert request()["nodes"] == [seed]
        request({"action":"preferences","syncPaused":True,"locale":"en"})

    def rollback(request):
        assert request()["nodes"] == [seed]
        assert len(request()["snapshots"]) == 1

    roundtrip(old, create)
    shutil.copytree(data, backup)
    roundtrip(new, upgrade, tray=os.environ.get("YOPO_REHEARSE_TRAY")=="1")
    # Keep the newer state, including post-upgrade edits, for inspection.
    data.rename(work / "post-upgrade")
    shutil.copytree(backup,data)
    roundtrip(old,rollback)
    for db in (data/"yopo.db",work/"post-upgrade"/"yopo.db"):
        conn = sqlite3.connect(db.as_uri()+"?mode=ro",uri=True)
        assert conn.execute("pragma integrity_check").fetchone()[0]=="ok"
        conn.close()
    print("PASS: same-path upgrade, idempotent replay, restore diff, matched program/data rollback")


if __name__=="__main__":
    scratch=ROOT / "work"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="rehearse-upgrade-",dir=scratch) as root:
        exercise(Path(root).resolve())
