"""Exercise the packaged Unix binary with a private home and fake desktop."""

import http.client
import json
import os
from pathlib import Path
import select
import signal
import stat
import struct
import subprocess
import sys
import tempfile
import time


def frame(message):
    data = json.dumps(message).encode()
    return struct.pack("=I", len(data)) + data


def read_exact(fd, length):
    result = bytearray()
    while len(result) < length:
        if not select.select([fd], [], [], 12)[0]:
            raise TimeoutError("native host response timed out")
        chunk = os.read(fd, length - len(result))
        assert chunk, "native host closed the pipe early"
        result.extend(chunk)
    return result


def cold_launch(exe, args, env):
    # A browser can close all of its host's process group after receiving a
    # reply. Include a duplicate pipe to detect leaks beyond stdin/out/err.
    reader, writer = os.pipe()
    with os.fdopen(reader, "rb"), os.fdopen(writer, "wb") as extra:
        with subprocess.Popen(
            [exe, *args], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, start_new_session=True, pass_fds=(writer,), umask=0,
        ) as host:
            extra.close()
            try:
                host.stdin.write(frame({"action": "open"}))
                host.stdin.flush()
                fd = host.stdout.fileno()
                length, = struct.unpack("=I", read_exact(fd, 4))
                reply = json.loads(read_exact(fd, length))
                assert reply["ok"], reply.get("error")
            finally:
                if host.poll() is None:
                    os.killpg(host.pid, signal.SIGKILL)
                assert host.communicate(timeout=3) == (b"", b"")
            assert select.select([reader], [], [], 2)[0], "daemon retained browser pipe"
            assert os.read(reader, 1) == b""
            return reply["url"]


def exercise(exe, root):
    home = root / "Test Home"
    home.mkdir()
    tools = root / "Desktop Tools"
    tools.mkdir()
    opener = tools / ("open" if sys.platform == "darwin" else "xdg-open")
    log = root / "browser.log"
    opener.write_text(
        '#!/bin/sh\nset -eu\ncommand -v sed >/dev/null\n'
        'printf "%s\\n" "$@" >> "$YOPO_TEST_LOG"\n'
        'exit "${YOPO_TEST_EXIT:-0}"\n'
    )
    opener.chmod(0o700)
    data = root / "测试数据"
    env = {
        "HOME": str(home), "PATH": str(tools), "XDG_DATA_HOME": str(home / "data"),
        "YOPO_DATA_DIR": str(data), "YOPO_PORT": "0", "YOPO_TEST_LOG": str(log),
    }

    def cli(*args, body=b"", check=True):
        return subprocess.run(
            [exe, *args], env=env, cwd=root, input=body, capture_output=True,
            timeout=15, check=check, umask=0,
        )

    def native(args, **message):
        response = cli(*args, body=frame(message)).stdout
        assert struct.unpack("=I", response[:4])[0] == len(response) - 4
        return json.loads(response[4:])

    # Chrome and Edge both pass chrome-extension:// origins. Firefox passes
    # the absolute host manifest path and the extension's Gecko ID.
    chrome = ["chrome-extension://" + "a" * 32 + "/"]
    edge = ["chrome-extension://" + "b" * 32 + "/"]
    firefox = [str(home / "app.yopo.native.json"), "yopo@local.yopo.app"]
    session = data / "session.json"
    stopped = data / "stopped"
    try:
        for args in (chrome, edge, firefox):
            info = native(args, action="hostInfo")
            assert info["ok"] and info["protocolVersion"] == 1
        assert not any(data.iterdir())
        print("PASS Chrome, Edge and Firefox hostInfo without creating a library")

        unrelated = root / "unrelated"
        unrelated.write_bytes(b"unchanged")
        (data / "session.tmp").symlink_to(unrelated)
        url = cold_launch(exe, chrome, env)
        assert not session.is_symlink() and unrelated.read_bytes() == b"unchanged"
        assert json.loads(cli("status").stdout)["url"] == url
        assert native(firefox, action="open")["url"] == url
        assert native(edge, action="state")["url"] == url
        assert not log.exists()
        print("PASS daemon survives native host group exit and closes browser pipes")

        key = json.loads(session.read_bytes())["key"]
        assert native(chrome, action="backup", id="test", reason="initial", backup={})["ok"]
        assert list((data / "native-backups").glob("*.json"))
        for path in [data, *data.rglob("*")]:
            expected = 0o700 if path.is_dir() else 0o600
            assert stat.S_IMODE(path.stat().st_mode) == expected, path.name
        print("PASS private session, SQLite databases and backups under umask 000")

        assert json.loads(cli("stop").stdout)["ok"]
        assert stopped.exists() and not session.exists()
        assert not native(edge, action="state", wake=False)["ok"]
        assert not session.exists()
        stale = data / "session.tmp"
        stale.write_bytes(b"interrupted")
        stale.chmod(0o644)
        reopened = native(firefox, action="open")
        assert reopened["ok"] and not stopped.exists()
        assert stat.S_IMODE(session.stat().st_mode) == 0o600
        assert json.loads(session.read_bytes())["key"] != key
        cli("stop")
        assert not session.exists()
        print("PASS explicit stop, no background wake and immediate Firefox restart")

        url = cli().stdout.decode().strip()
        port = json.loads(session.read_bytes())["port"]
        assert url == f"http://127.0.0.1:{port}"
        args = ["-psn_0_123"] if sys.platform == "darwin" else ["open"]
        assert cli(*args).stdout.decode().strip() == url
        assert log.read_text().splitlines() == [url, url]
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        conn.request("GET", "/")
        response = conn.getresponse()
        assert response.status == 200 and b"<html" in response.read()
        conn.close()
        env["YOPO_TEST_EXIT"] = "1"
        failure = cli("open", check=False)
        assert failure.returncode != 0 and url.encode() in failure.stderr
        cli("stop")
        print(f"PASS default launch, reuse, navigation HTML and {opener.name} failure reporting")

        with subprocess.Popen([exe, "serve"], env=env, stdout=subprocess.PIPE) as foreground:
            try:
                for _ in range(100):
                    if session.exists() and cli("status", check=False).returncode == 0:
                        break
                    time.sleep(0.05)
                else:
                    raise TimeoutError("foreground service failed to start")
                foreground.terminate()
                assert foreground.wait(timeout=5) == 0
                assert stopped.exists() and not session.exists()
            finally:
                if foreground.poll() is None:
                    foreground.kill()
        print("PASS SIGTERM cleans up foreground service")
    finally:
        if session.exists():
            cli("stop", check=False)


if __name__ == "__main__":
    binary = Path(os.environ.get("YOPO_TEST_BIN", ""))
    if not binary.is_absolute() or not binary.is_file():
        sys.exit("Set YOPO_TEST_BIN to the absolute path of the Unix yopo executable")
    with tempfile.TemporaryDirectory(prefix="yopo-runtime-") as temp:
        exercise(binary, Path(temp))
