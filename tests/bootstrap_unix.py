"""Exercise the public sh pipe with an ephemeral signing key and no network."""

import base64
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
TARGETS = ["windows-x64", "linux-x64", "linux-arm64", "macos-x64", "macos-arm64"]
BUILD = "a" * 40
VERSION = "1.2.3"
CHANNEL = "https://yopo.milly.me/install/manifest-v1.txt"
SYSTEM = "macos" if os.uname().sysname == "Darwin" else "linux"
ARCH = "arm64" if os.uname().machine in ("aarch64", "arm64") else "x64"
TARGET = f"{SYSTEM}-{ARCH}"


def name(target):
    if target == "windows-x64":
        return "Yopo-Windows-x64-Store.zip"
    return f"yopo-{VERSION}-{target}.tar.gz"


def script(path, body):
    path.write_text("#!/bin/sh\nset -eu\n" + body)
    path.chmod(0o755)


class Bootstrap(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        work = tempfile.TemporaryDirectory()
        cls.addClassCleanup(work.cleanup)
        cls.key = Path(work.name) / "fixture.pem"
        subprocess.run(["openssl", "genrsa", "-out", cls.key, "3072"], check=True, capture_output=True)
        public = subprocess.check_output(["openssl", "rsa", "-in", cls.key, "-pubout"], stderr=subprocess.PIPE)
        prod = (ROOT / "packaging/install-public.pem").read_bytes().strip()
        original = (ROOT / "scripts/install.sh").read_bytes()
        if original.count(prod) != 1:
            raise AssertionError("Bootstrap signing key differs from the published public key")
        cls.bootstrap = original.replace(prod, public.strip())

    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name).resolve()
        self.home = self.root / '临时 Home "A"'
        self.home.mkdir()
        self.tools = self.root / "tools"
        self.tools.mkdir()
        self.data = self.home / ("Library/Application Support" if SYSTEM == "macos" else ".local/share")
        self.state = self.data / "app.yopo.installer"
        self.library = self.home / "my library"
        self.library.mkdir(mode=0o700)
        self.database = self.library / "yopo.db"
        self.database.write_bytes(b"fake bookmarks and settings")
        self.env = dict(
            HOME=str(self.home), TMPDIR=str(self.root), PATH=f"{self.tools}:/usr/bin:/bin:/usr/sbin:/sbin",
            YOPO_DATA_DIR=str(self.library), FIXTURES=str(self.root),
            OS=os.uname().sysname, MACHINE=os.uname().machine,
        )
        self.manifest = self.root / "manifest"
        self.archive = self.root / "archive"
        self.requests = self.root / "requests"
        self.log = self.root / "service"
        self.local = self.state / "install.sh"
        self.receipt = self.state / "receipt"
        self.exe = self.home / ("Applications/Yopo.app/Contents/MacOS/yopo" if SYSTEM == "macos" else ".local/bin/yopo")
        script(self.tools / "uname", """
case "$1" in
    -s) echo "$OS" ;;
    -m) echo "$MACHINE" ;;
    *) exit 9 ;;
esac
""")
        # Only allow HTTPS with redirects restricted to HTTPS. The stub never
        # makes a connection, even on malformed arguments or an unknown URL.
        script(self.tools / "curl", """
[ "$1" = -q ]
case " $* " in *' --proto =https --proto-redir =https '*) ;; *) exit 9 ;; esac
while [ "$1" != --output ]; do shift; done
echo "$3" >> "$FIXTURES/requests"
case "$3" in
    https://yopo.milly.me/install/manifest-v1.txt) src=manifest ;;
    https://yopo.milly.me/downloads/desktop/*|https://github.com/millylee/yopo/releases/download/*) src=archive ;;
    *) exit 10 ;;
esac
cp "$FIXTURES/$src" "$2"
""")
        self.package = self.root / name(TARGET).removesuffix(".tar.gz")
        self.package.mkdir()
        for filename in ("install.sh", "uninstall.sh"):
            shutil.copyfile(ROOT / "packaging/unix" / filename, self.package / filename)
        (self.package / "bootstrap.sh").write_bytes(self.bootstrap)
        self.program = self.package / ("Yopo.app/Contents/MacOS/yopo" if SYSTEM == "macos" else "yopo")
        self.program.parent.mkdir(parents=True, exist_ok=True)
        (self.package / "yopo.png").write_bytes(b"fixture")
        self.bundle()

    def bundle(self, revision=1, extra=None):
        script(self.program, f"revision={revision}\n" + """
echo "$revision $1" >> "$FIXTURES/service"
case "$1" in
    start)
        [ "$revision" != 99 ] || exit 5
        touch "$YOPO_DATA_DIR/daemon.lock" "$YOPO_DATA_DIR/session.json" ;;
    open) [ -f "$YOPO_DATA_DIR/session.json" ] ;;
    status) [ -f "$YOPO_DATA_DIR/session.json" ] || exit 3 ;;
    stop) rm "$YOPO_DATA_DIR/session.json" ;;
    *) exit 2 ;;
esac
""")
        with tarfile.open(self.archive, "w:gz") as archive:
            archive.add(self.package, arcname=self.package.name)
            if extra:
                archive.add(self.program, arcname=extra)
        self.sign()

    def sign(self, sequence=1900000000, source="pages", transform=None):
        sha = hashlib.sha256(self.archive.read_bytes()).hexdigest()
        lines = [
            "yopo-install-v1", f"version {VERSION}", f"build {BUILD}",
            f"sequence {sequence}", f"source {source}",
            *(f"{target} {sha} {name(target)}" for target in TARGETS),
        ]
        payload = ("\n".join(lines) + "\n").encode()
        if transform:
            payload = transform(payload)
        sig = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", self.key], input=payload)
        self.manifest.write_bytes(base64.b64encode(sig) + b"\n" + payload)

    def invoke(self, *args, local=False, ok=True, pipe=None):
        result = subprocess.run(
            ["sh", self.local if local else "-s", *([] if local else ["--"]), *args],
            input=b"" if local else (self.bootstrap if pipe is None else pipe),
            cwd=self.root, capture_output=True, env=self.env, timeout=60,
        )
        self.assertEqual(result.returncode == 0, ok, (result.stdout, result.stderr))
        self.assertEqual(self.database.read_bytes(), b"fake bookmarks and settings")
        self.assertFalse(list(self.root.glob("yopo-download.*")))
        return (result.stdout + result.stderr).decode()

    def test_pipe_update_no_downgrade_and_offline_uninstall(self):
        self.invoke("--chrome-id", "p" * 32)
        self.assertEqual(self.log.read_text().splitlines(), ["1 start", "1 open"])
        self.assertEqual(self.exe.read_bytes(), self.program.read_bytes())
        self.assertIn(f"sequence 1900000000 {BUILD}", self.receipt.read_text())
        self.bundle(2)
        self.sign(sequence=1900000001, source="github")
        self.invoke("--update", "--no-open", local=True)
        self.assertEqual(self.log.read_text().splitlines()[-3:], ["1 status", "1 stop", "2 start"])
        self.assertEqual(self.requests.read_text().splitlines(), [
            CHANNEL, f"https://yopo.milly.me/downloads/desktop/{BUILD}/{name(TARGET)}",
            CHANNEL, f"https://github.com/millylee/yopo/releases/download/v{VERSION}/{name(TARGET)}",
        ])
        chrome = next(self.home.rglob("*hrome/NativeMessagingHosts/app.yopo.native.json"))
        self.assertEqual(json.loads(chrome.read_bytes())["allowed_origins"], ["chrome-extension://" + "p" * 32 + "/"])
        previous = self.exe.read_bytes(), self.receipt.read_bytes()
        self.sign()
        self.assertIn("older", self.invoke(ok=False))
        self.assertEqual((self.exe.read_bytes(), self.receipt.read_bytes()), previous)
        self.manifest.unlink()
        requests = self.requests.read_bytes()
        self.invoke("--uninstall")
        self.invoke("--uninstall")
        self.assertEqual(self.requests.read_bytes(), requests)
        self.assertEqual(self.log.read_text().splitlines()[-2:], ["2 status", "2 stop"])
        self.assertFalse(self.state.exists() or self.exe.exists())

    def test_start_failure_rolls_back_install_and_restarts_previous_service(self):
        self.invoke()
        old = self.exe.read_bytes(), self.receipt.read_bytes()
        self.bundle(99)
        self.sign(sequence=1900000002)
        self.assertIn("Restoring", self.invoke("--update", local=True, ok=False))
        self.assertEqual((self.exe.read_bytes(), self.receipt.read_bytes()), old)
        self.assertEqual(self.log.read_text().splitlines()[-4:], ["1 status", "1 stop", "99 start", "1 start"])
        self.invoke("--uninstall", local=True)
        self.invoke(ok=False)
        self.assertFalse(self.state.exists() or self.exe.exists())

    def test_verify_only_all_targets_and_unsupported_arch(self):
        for system, machine, target in [
            ("Linux", "x86_64", "linux-x64"), ("Linux", "aarch64", "linux-arm64"),
            ("Darwin", "x86_64", "macos-x64"), ("Darwin", "arm64", "macos-arm64"),
        ]:
            self.env.update(OS=system, MACHINE=machine)
            self.assertIn("Verified", self.invoke("--verify-only"))
            self.assertEqual(self.requests.read_text().splitlines()[-1],
                             f"https://yopo.milly.me/downloads/desktop/{BUILD}/{name(target)}")
        self.env["MACHINE"] = "riscv64"
        self.invoke(ok=False)
        self.assertEqual(len(self.requests.read_text().splitlines()), 8)
        self.assertFalse(self.data.exists() or self.log.exists())

    def test_reject_bad_downloads_before_writes(self):
        self.invoke(pipe=self.bootstrap[:-32], ok=False)
        self.assertFalse(self.requests.exists())
        self.manifest.write_bytes(self.manifest.read_bytes().replace(b"1.2.3", b"1.2.4"))
        self.assertIn("signature", self.invoke(ok=False))
        for transform in [
            lambda data: data.replace(b"source pages", b"source https://elsewhere.invalid"),
            lambda data: data.replace(b"linux-x64.tar.gz", b"../../file.tar.gz"),
            lambda data: data.replace(b"macos-arm64", b"linux-x64"),
            lambda data: data.rstrip(),
        ]:
            self.sign(transform=transform)
            self.invoke(ok=False)
        self.assertEqual(self.requests.read_text().splitlines(), [CHANNEL] * 5)
        self.sign()
        self.archive.write_bytes(b"bad download")
        self.assertIn("SHA-256 mismatch", self.invoke(ok=False))
        self.bundle(extra="../outside")
        self.invoke(ok=False)
        self.assertFalse((self.root / "outside").exists())
        self.assertFalse(self.data.exists() or self.log.exists())

    def test_local_updater_and_uninstaller_are_checked(self):
        self.invoke("--no-open")
        self.assertFalse(self.log.exists())
        helper = self.state / "bootstrap.sh"
        helper.write_text("exit 0\n")
        self.invoke("--update", local=True, ok=False)
        self.local.write_text("exit 0\n")
        self.invoke("--uninstall", ok=False)
        self.assertTrue(self.exe.exists())
        self.assertEqual(len(self.requests.read_text().splitlines()), 2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
