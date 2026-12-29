"""Run with Python 3 on Linux and macOS. All installation paths are disposable."""

import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "packaging/unix"
BUNDLE = os.environ.get("YOPO_TEST_BUNDLE")
MACOS = subprocess.check_output(["uname", "-s"], text=True).strip() == "Darwin"
HOST = "app.yopo.native"
CHROME = "amgcoppimcnphahjpmimgonlleiflgdk"
EDGE = "boekofglnhkncggdoiockcnokmbdfeci"
GECKO = "yopo@local.yopo.app"
PROGRAM = Path("Yopo.app/Contents/MacOS/yopo" if MACOS else "yopo")


class Installer(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.package = self.root / "unpacked Yopo"
        self.package.mkdir()
        self.home = self.root / '用户 "Yopo" $HOME `test` & %f \\ path'
        self.home.mkdir()
        # Explicit environment, including for any real native host processes.
        self.env = dict(HOME=str(self.home), TMPDIR=str(self.root), PATH=os.environ["PATH"])
        self.source = self.package / PROGRAM
        self.source.parent.mkdir(parents=True, exist_ok=True)
        self.source.write_text("#!/bin/sh\nexit 1\n")
        self.source.chmod(0o755)
        for script in ("install.sh", "uninstall.sh"):
            shutil.copyfile(SCRIPTS / script, self.package / script)
            (self.package / script).chmod(0o755)
        shutil.copyfile(ROOT / "scripts/install.sh", self.package / "bootstrap.sh")
        if MACOS:
            (self.package / "Yopo.app/Contents/Info.plist").write_text("fixture")
            self.app = self.home / "Applications/Yopo.app"
            self.exe = self.home / "Applications" / PROGRAM
            self.data = self.home / "Library/Application Support"
            self.chrome = self.data / f"Google/Chrome/NativeMessagingHosts/{HOST}.json"
            self.edge = self.data / f"Microsoft Edge/NativeMessagingHosts/{HOST}.json"
            self.firefox = self.data / f"Mozilla/NativeMessagingHosts/{HOST}.json"
        else:
            (self.package / "yopo.png").write_bytes(b"icon")
            self.app = self.exe = self.home / ".local/bin/yopo"
            self.configure_linux(self.home / ".config", self.home / ".local/share")
        self.cli = self.home / ".local/bin/yopo"

    def configure_linux(self, config, data, chrome_config=None):
        self.data = data
        self.desktop = data / "applications/app.yopo.desktop"
        self.icon = data / "icons/hicolor/512x512/apps/app.yopo.png"
        self.chrome = (chrome_config or config) / f"google-chrome/NativeMessagingHosts/{HOST}.json"
        self.edge = config / f"microsoft-edge/NativeMessagingHosts/{HOST}.json"
        self.firefox = self.home / f".mozilla/native-messaging-hosts/{HOST}.json"

    def invoke(self, action, *args, success=True):
        result = subprocess.run(
            [self.package / f"{action}.sh", *args], cwd=self.root, env=self.env,
            text=True, capture_output=True, timeout=60,
        )
        self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
        return result.stderr

    def check_install(self, chrome_id=CHROME, edge_id=EDGE, handshake=False):
        state = self.data / "app.yopo.installer"
        for script in ("install.sh", "bootstrap.sh"):
            self.assertEqual((state / script).read_bytes(), (self.package / script).read_bytes())
        self.assertTrue(os.access(self.cli, os.X_OK))
        self.assertTrue(os.access(self.exe, os.X_OK))
        self.assertEqual(self.exe.read_bytes(), (self.package / PROGRAM).read_bytes())
        if not MACOS:
            self.assertEqual(self.icon.read_bytes(), (self.package / "yopo.png").read_bytes())
            entry = self.desktop.read_text().splitlines()
            self.assertIn(r'Exec=/bin/sh -c "exec \\"\\$HOME/.local/bin/yopo\\" open"', entry)
            self.assertIn("Icon=" + str(self.icon).replace("\\", "\\\\"), entry)
        for path, extension in [(self.chrome, chrome_id), (self.edge, edge_id), (self.firefox, GECKO)]:
            registration = json.loads(path.read_bytes())
            self.assertEqual(registration["name"], HOST)
            self.assertEqual(registration["type"], "stdio")
            self.assertEqual(registration["path"], str(self.exe))
            if extension == GECKO:
                self.assertEqual(registration["allowed_extensions"], [GECKO])
                self.assertNotIn("allowed_origins", registration)
                args = [str(path), GECKO]
            else:
                args = [f"chrome-extension://{extension}/"]
                self.assertEqual(registration["allowed_origins"], args)
                self.assertNotIn("allowed_extensions", registration)
            if handshake:
                self.host_info(registration["path"], args)

    def host_info(self, executable, args):
        body = b'{"action":"hostInfo"}'
        frame = struct.pack("=I", len(body)) + body
        result = subprocess.run(
            [executable, *args], input=frame, cwd=self.exe.parent, env=self.env,
            capture_output=True, timeout=15,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertGreater(len(result.stdout), 4)
        size, = struct.unpack("=I", result.stdout[:4])
        self.assertEqual(size, len(result.stdout) - 4)
        reply = json.loads(result.stdout[4:])
        self.assertIs(reply["ok"], True)
        version = json.loads((ROOT / "apps/extension/package.json").read_bytes())["version"]
        self.assertEqual(reply["hostVersion"], version)
        self.assertEqual(reply["protocolVersion"], 1)

    def check_uninstalled(self):
        for item in [self.app, self.cli, self.chrome, self.edge, self.firefox, self.data / "app.yopo.installer"]:
            self.assertFalse(item.exists(), item)
        if not MACOS:
            self.assertFalse(self.desktop.exists())
            self.assertFalse(self.icon.exists())

    def test_install_upgrade_uninstall(self):
        db = self.data / "Yopo/yopo.db"
        db.parent.mkdir(parents=True)
        db.write_bytes(b"preserve this library")
        self.invoke("install")
        self.check_install()
        self.source.write_text("#!/bin/sh\nexit 2\n")
        self.invoke("install", "--chrome-id", "a" * 32, "--edge-id", "p" * 32)
        self.check_install("a" * 32, "p" * 32)
        self.invoke("install")
        self.check_install("a" * 32, "p" * 32)
        self.invoke("install", "--chrome-id", CHROME, "--edge-id", EDGE)
        self.check_install()
        self.invoke("uninstall")
        self.invoke("uninstall")
        self.check_uninstalled()
        self.assertEqual(db.read_bytes(), b"preserve this library")

    def test_conflicts_before_install(self):
        self.firefox.parent.mkdir(parents=True)
        self.firefox.write_bytes(b"third-party registration")
        self.invoke("install", success=False)
        self.assertFalse(self.app.exists())
        self.assertFalse(self.chrome.exists())
        self.assertEqual(self.firefox.read_bytes(), b"third-party registration")
        self.firefox.unlink()
        self.app.parent.mkdir(parents=True)
        self.app.write_bytes(b"other program")
        self.invoke("install", success=False)
        self.invoke("uninstall")
        self.assertEqual(self.app.read_bytes(), b"other program")

    def test_upgrade_keeps_running_process(self):
        shutil.copyfile("/bin/cat", self.source)
        self.invoke("install")
        with subprocess.Popen([self.exe], env=self.env, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as old:
            self.source.write_bytes(b"new executable")
            self.invoke("install")
            self.check_install()
            output, _ = old.communicate(b"old process", timeout=5)
            self.assertEqual(output, b"old process")
        self.invoke("uninstall")
        self.check_uninstalled()

    def test_keep_modified_entries_and_symlinks(self):
        self.invoke("install")
        self.chrome.write_bytes(b"replaced registration")
        self.source.write_bytes(b"new release")
        self.invoke("install", success=False)
        self.assertNotEqual(self.exe.read_bytes(), self.source.read_bytes())
        other = self.root / "other"
        self.edge.rename(other)
        self.edge.symlink_to(other)
        if MACOS:
            extra = self.app / "user file"
        else:
            extra = self.exe
        extra.write_bytes(b"not installed by Yopo")
        self.invoke("uninstall")
        self.assertEqual(self.chrome.read_bytes(), b"replaced registration")
        self.assertTrue(self.edge.is_symlink())
        self.assertTrue(other.exists())
        self.assertEqual(extra.read_bytes(), b"not installed by Yopo")
        self.assertFalse(self.firefox.exists())

    def test_invalid_ids_and_broken_links(self):
        for args in [("--chrome-id",), ("--chrome-id", "a" * 31), ("--edge-id", "q" * 32)]:
            self.invoke("install", *args, success=False)
        self.check_uninstalled()
        self.chrome.parent.mkdir(parents=True)
        self.chrome.symlink_to(self.root / "missing")
        self.invoke("install", success=False)
        self.assertTrue(self.chrome.is_symlink())
        self.assertFalse(self.app.exists())

    def test_legacy_receipt_and_existing_bin(self):
        self.invoke("install", "--chrome-id", "a" * 32)
        # Simulate a v1 install that shipped no local maintenance scripts.
        state = self.data / "app.yopo.installer"
        receipt = state / "receipt"
        scripts = [state / "install.sh", state / "bootstrap.sh"]
        if MACOS:
            scripts.append(self.cli)
        for path in scripts:
            path.unlink()
        lines = receipt.read_text().splitlines()
        receipt.write_text("".join(line + "\n" for line in lines if not any(
            line.endswith(" " + str(path)) for path in scripts)))
        alternate = self.home / "bin/yopo"
        alternate.parent.mkdir()
        self.env["PATH"] = str(alternate.parent) + ":" + self.env["PATH"]
        self.invoke("install")
        self.check_install("a" * 32)
        self.assertEqual(shutil.which("yopo", path=self.env["PATH"]), str(alternate))
        self.env["PATH"] = os.environ["PATH"]
        self.invoke("uninstall")
        self.check_uninstalled()
        self.assertFalse(alternate.exists())

    def test_rollback_on_partial_replacement(self):
        self.invoke("install")
        state = self.data / "app.yopo.installer"
        files = (self.exe, self.chrome, self.edge, state / "receipt")
        before = [path.read_bytes() for path in files]
        self.source.write_bytes(b"replacement")
        tools = self.root / "tools"
        tools.mkdir()
        self.env.update(PATH=str(tools) + ":" + self.env["PATH"], FAIL_TARGET=str(self.edge))
        shim = tools / "mv"
        shim.write_text(
            '#!/bin/sh\ncase "$1" in */new) [ "$2" != "$FAIL_TARGET" ] || exit 1 ;; esac\n'
            'exec /bin/mv "$@"\n'
        )
        shim.chmod(0o700)
        self.invoke("install", "--chrome-id", "a" * 32, "--edge-id", "b" * 32, success=False)
        self.assertEqual(before, [path.read_bytes() for path in files])
        self.assertFalse(list(self.home.rglob(".yopo.*")))
        self.invoke("uninstall")
        self.check_uninstalled()

    @unittest.skipIf(MACOS, "Linux XDG directories")
    def test_xdg_paths(self):
        config, data, chrome = (self.root / name for name in ["config dir", "data dir", "Chrome dir"])
        self.env.update(XDG_CONFIG_HOME=str(config), XDG_DATA_HOME=str(data), CHROME_CONFIG_HOME=str(chrome))
        self.configure_linux(config, data, chrome)
        self.invoke("install")
        self.check_install()
        self.invoke("uninstall")
        self.check_uninstalled()

    @unittest.skipUnless(BUNDLE, "set YOPO_TEST_BUNDLE to an extracted release directory")
    def test_release(self):
        self.package = Path(BUNDLE)
        self.assertTrue(self.package.is_absolute())
        data = self.data / "Yopo"
        self.env["YOPO_DATA_DIR"] = str(data)
        self.invoke("install")
        self.check_install(handshake=True)
        self.assertFalse((data / "daemon.lock").exists())
        self.assertFalse((data / "yopo.db").exists())
        self.invoke("install")
        self.check_install(handshake=True)
        self.invoke("uninstall")
        self.check_uninstalled()


if __name__ == "__main__":
    unittest.main(verbosity=2)
