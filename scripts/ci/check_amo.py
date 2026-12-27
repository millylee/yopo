"""Build the reviewer ZIP in an empty workspace. No store credentials needed."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

from artifacts import DIST, check, check_archive


def rebuild(directory):
    version = json.loads((directory / "report.json").read_bytes())["version"]
    pnpm = shutil.which("pnpm.cmd" if os.name == "nt" else "pnpm")
    check(pnpm, "pnpm is required")
    with tempfile.TemporaryDirectory(prefix="yopo-amo-") as temp:
        with ZipFile(directory / f"yopo-{version}-amo-source.zip") as z:
            check_archive(z)
            z.extractall(temp)
        # RUNNER_TEMP and the checkout may use different drives and pnpm stores.
        for command in (["install", "--prefer-offline", "--frozen-lockfile"],
                        ["--filter", "@yopo/extension", "build:firefox"]):
            subprocess.run([pnpm, *command], cwd=temp, check=True)
        built = Path(temp) / "apps/extension/.output/firefox-mv3"
        files = {f.relative_to(built).as_posix() for f in built.rglob("*") if f.is_file()}
        with ZipFile(directory / f"yopo-{version}-firefox-mv3.zip") as z:
            check(files == set(z.namelist()), "Firefox source build file list differs")
            for name in files:
                check(z.read(name) == (built / name).read_bytes(), f"Firefox rebuild differs at {name}")
        print(f"Matched all {len(files)} Firefox files from the review source ZIP.")


if __name__ == "__main__":
    rebuild(DIST / "ci")
