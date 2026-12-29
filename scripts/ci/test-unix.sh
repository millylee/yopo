#!/usr/bin/env bash
# Exercise the real credential backend only inside a disposable hosted runner.
set -euo pipefail
if [[ ${GITHUB_ACTIONS:-} != true || ${YOPO_RUNNER_ENV:-} != github-hosted ]]; then
  echo "Run this test on a GitHub-hosted runner with an isolated login session." >&2
  exit 1
fi
export YOPO_EXE="$PWD/target/release/yopo" YOPO_TRAY=0
export YOPO_TEST_BIN="$YOPO_EXE"
python3 tests/unix_runtime.py

test_session() {
  # The daemon tests use throwaway directories and loopback WebDAV/S3 fixtures.
  # On Unix, normal local test runs must never write to the user's keyring.
  export YOPO_TEST_KEYRING=1
  node --test --test-concurrency=1 tests/*.test.mjs
}

case "$RUNNER_OS" in
  Linux)
    HOME=$(mktemp -d "$RUNNER_TEMP/yopo-home.XXXXXX")
    export HOME
    export XDG_RUNTIME_DIR="$HOME/run" XDG_DATA_HOME="$HOME/.local/share"
    mkdir -m 700 -p "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME"
    unset GNOME_KEYRING_CONTROL
    export -f test_session
    dbus-run-session -- bash -eu -o pipefail -c '
      openssl rand -hex 24 | gnome-keyring-daemon --unlock --components=secrets >/dev/null
      gdbus wait --session --timeout 10 org.freedesktop.secrets
      test_session
    '
    ;;
  macOS)
    # Never read or modify login items in an existing keychain.
    previous=$(security default-keychain -d user | sed -E 's/^[[:space:]]*"//;s/"$//')
    old_search=()
    while IFS= read -r path; do
      old_search+=("$path")
    done < <(security list-keychains -d user | sed -E 's/^[[:space:]]*"//;s/"$//')
    keychain="$RUNNER_TEMP/yopo-test.keychain-db"
    password=$(openssl rand -hex 24)
    security create-keychain -p "$password" "$keychain"
    cleanup() {
      security list-keychains -d user -s "${old_search[@]}"
      security default-keychain -d user -s "$previous"
      security delete-keychain "$keychain"
    }
    trap cleanup EXIT
    security unlock-keychain -p "$password" "$keychain"
    unset password
    security list-keychains -d user -s "$keychain"
    security default-keychain -d user -s "$keychain"
    test_session
    ;;
  *) exit 1 ;;
esac
