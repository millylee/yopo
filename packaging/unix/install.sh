#!/bin/sh
# Current-user installer for the Yopo desktop and browser Native Messaging host.
set -eu
umask 077
export LC_ALL=C
unset CDPATH

die() {
    printf 'Yopo: %s\n' "$*" >&2
    exit 1
}

mode=install
launch=auto
chrome_id=
edge_id=
release=
while [ "$#" -gt 0 ]; do
    case "$1" in
        --uninstall|--update) mode=${1#--}; shift ;;
        --open|--no-open) launch=$1; shift ;;
        --release)
            case ${2-} in ''|0*|*[!0-9]*) die 'Invalid release sequence' ;; esac
            case ${3-} in ''|*[!a-f0-9]*) die 'Invalid release build' ;; esac
            [ "${#2}" -eq 10 ] && [ "${#3}" -eq 40 ] || die 'Invalid release identity'
            release="sequence $2 $3"
            shift 3 ;;
        --chrome-id|--edge-id)
            case ${2-} in ''|*[!a-p]*) die "Invalid extension ID for $1" ;; esac
            [ "${#2}" -eq 32 ] || die "Expected a 32-character extension ID for $1"
            if [ "$1" = --chrome-id ]; then chrome_id=$2; else edge_id=$2; fi
            shift 2 ;;
        *) die "Usage: ./install.sh [--update|--uninstall] [--open|--no-open] [--chrome-id ID] [--edge-id ID]" ;;
    esac
done

base=$(cd -P "$(dirname "$0")" && pwd)
case ${HOME-} in /*) ;; *) die "HOME must be an absolute path" ;; esac
case ${TMPDIR:-/tmp} in /*) ;; *) die 'TMPDIR must be an absolute path' ;; esac
name=app.yopo.native
cli="$HOME/.local/bin/yopo"
alternate="$HOME/bin/yopo"
os=$(uname -s)
case "$os" in
    Darwin)
        app="$HOME/Applications/Yopo.app"
        exe="$app/Contents/MacOS/yopo"
        package_exe="$base/Yopo.app/Contents/MacOS/yopo"
        data="$HOME/Library/Application Support"
        chrome="$data/Google/Chrome/NativeMessagingHosts"
        edge="$data/Microsoft Edge/NativeMessagingHosts"
        firefox="$data/Mozilla/NativeMessagingHosts"
        ;;
    Linux)
        # XDG relative paths are invalid and must be ignored.
        config="$HOME/.config"
        data="$HOME/.local/share"
        case ${XDG_CONFIG_HOME-} in /*) config=$XDG_CONFIG_HOME ;; esac
        case ${XDG_DATA_HOME-} in /*) data=$XDG_DATA_HOME ;; esac
        chrome_config=$config
        case ${CHROME_CONFIG_HOME-} in /*) chrome_config=$CHROME_CONFIG_HOME ;; esac
        chrome="$chrome_config/google-chrome/NativeMessagingHosts"
        edge="$config/microsoft-edge/NativeMessagingHosts"
        firefox="$HOME/.mozilla/native-messaging-hosts"
        app=$cli
        exe=$cli
        package_exe="$base/yopo"
        desktop="$data/applications/app.yopo.desktop"
        icon="$data/icons/hicolor/512x512/apps/app.yopo.png"
        ;;
    *) die "Unsupported system: $os" ;;
esac

# Read ownership hashes, never deletion paths, from the old v1 receipt.
case "$exe$data$chrome$edge" in *[[:cntrl:]]*) die "Control characters in paths are unsupported" ;; esac
state="$data/app.yopo.installer"
receipt="$state/receipt"
header='Yopo installer v1'
if [ -L "$state" ] || [ -L "$receipt" ]; then die "Unexpected symlink at $state or $receipt"; fi
if [ -e "$receipt" ]; then
    if [ ! -f "$receipt" ] || [ "$(head -n 1 "$receipt")" != "$header" ]; then
        die "Unknown file: $receipt"
    fi
elif [ "$mode" = uninstall ]; then
    echo 'No Yopo installation receipt found. Nothing removed.'
    exit 0
fi

work=$(mktemp -d "${TMPDIR:-/tmp}/yopo.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
fingerprint() (
    [ ! -L "$1" ] || exit 1
    if [ -d "$1" ] && [ "$os" = Darwin ]; then
        # Include every entry in the app so extra user files prevent removal.
        cd "$1" || exit 1
        find . ! -type d ! -type f -print > "$work/unexpected" || exit 1
        [ ! -s "$work/unexpected" ] || exit 1
        find . -type f -exec shasum -a 256 {} + > "$work/files" || exit 1
        find . -type d -print >> "$work/files" || exit 1
        sort "$work/files" > "$work/tree" || exit 1
        set -- "$work/tree"
    fi
    [ -f "$1" ] || exit 1
    if [ "$os" = Darwin ]; then
        hash=$(shasum -a 256 < "$1") || exit 1
    else
        hash=$(sha256sum < "$1") || exit 1
    fi
    printf '%s\n' "${hash%% *}"
)

owned() {
    [ -f "$receipt" ] && sum=$(fingerprint "$1") && grep -Fqx "$sum $1" "$receipt"
}

if [ "$mode" = update ]; then
    owned "$state/bootstrap.sh" || die 'Missing or modified updater. Re-run the one-line installer.'
    set -- --update
    if [ "$launch" = --no-open ]; then set -- "$@" --no-open; fi
    if [ -n "$chrome_id" ]; then set -- "$@" --chrome-id "$chrome_id"; fi
    if [ -n "$edge_id" ]; then set -- "$@" --edge-id "$edge_id"; fi
    sh "$state/bootstrap.sh" "$@"
    exit 0
fi

use_alternate=no
targets() {
    if [ "$os" = Darwin ]; then
        "$1" app "$app" "$base/Yopo.app"
        "$1" cli "$cli" "$work/launcher"
    else
        "$1" app "$exe" "$base/yopo"
        "$1" icon "$icon" "$base/yopo.png"
        "$1" desktop "$desktop" "$work/yopo.desktop"
    fi
    if [ "$use_alternate" = yes ]; then "$1" alternate "$alternate" "$work/launcher"; fi
    "$1" chrome "$chrome/$name.json" "$work/chrome.json"
    "$1" edge "$edge/$name.json" "$work/edge.json"
    "$1" firefox "$firefox/$name.json" "$work/firefox.json"
    "$1" installer "$state/install.sh" "$base/install.sh"
    "$1" bootstrap "$state/bootstrap.sh" "$base/bootstrap.sh"
}

# Stage beside each destination for same-filesystem rename, including the
# receipt. Keep all old items until the new daemon has successfully started.
check_item() {
    printf '%s\n' "$2" >> "$work/paths"
    if [ -e "$2" ] || [ -L "$2" ]; then
        if owned "$2"; then
            touch "$work/$1.existed"
        elif [ "$mode" = uninstall ]; then
            printf 'Keeping modified or unmanaged file: %s\n' "$2" >&2
            return
        else
            die "Refusing to overwrite modified or unmanaged file: $2"
        fi
    elif [ "$mode" = uninstall ]; then
        return
    fi
    if [ "$mode" = install ]; then
        hash=$(fingerprint "$3") || die "Invalid package file: $3"
        printf '%s %s\n' "$hash" "$2" >> "$work/receipt"
        if [ -f "$work/$1.existed" ] && [ "$hash" = "$sum" ]; then return; fi
    fi
    touch "$work/$1.change"
}

stage_item() {
    [ -f "$work/$1.change" ] || return 0
    parent=${2%/*}
    mkdir -p "$parent"
    stage=$(mktemp -d "$parent/.yopo.XXXXXXXX")
    printf '%s\n' "$stage" > "$work/$1.stage"
    if [ "$mode" = install ]; then
        cp -Rp "$3" "$stage/new"
        case "$1" in app|cli|alternate) chmod 755 "$stage/new" ;; esac
        if [ "$1" != receipt ]; then
            hash=$(fingerprint "$stage/new") && grep -Fqx "$hash $2" "$work/receipt" ||
                die "Staged file differs from package: $2"
        fi
        touch "$work/$1.ready"
    fi
}

replace_item() {
    [ -f "$work/$1.stage" ] || return 0
    stage=$(cat "$work/$1.stage")
    if [ -f "$work/$1.existed" ]; then
        if [ "$1" = receipt ]; then
            cmp -s "$work/previous" "$receipt" || die 'Receipt changed during installation'
        else
            owned "$2" || die "File changed during installation: $2"
        fi
        mv "$2" "$stage/old"
    elif [ -e "$2" ] || [ -L "$2" ]; then
        die "Unexpected new file: $2"
    fi
    if [ "$mode" = install ]; then mv "$stage/new" "$2"; fi
}

cleanup_item() {
    [ -f "$work/$1.stage" ] || return 0
    stage=$(cat "$work/$1.stage") || return 1
    if [ "$committed" = no ]; then
        if [ "$mode" = install ] && [ ! -e "$stage/new" ] && [ -f "$work/$1.ready" ]; then
            mv "$2" "$stage/new" || return 1
        fi
        if [ -e "$stage/old" ]; then
            mv "$stage/old" "$2" || return 1
        fi
    fi
    rm -rf "$stage"
}

all_items() {
    targets "$1"
    "$1" receipt "$receipt" "$work/receipt"
}

finish() {
    rc=$?
    trap - EXIT
    trap '' HUP INT TERM
    set +e
    all_items cleanup_item
    if [ "$committed" = no ] && [ "$restart" = yes ]; then
        "$exe" start || printf 'Check the previous service: %s start\n' "$exe" >&2
    fi
    rmdir "$state/lock" "$state" 2>/dev/null
    rm -rf "$work"
    exit "$rc"
}

committed=no
restart=no
mkdir -p "$state"
mkdir "$state/lock" 2>/dev/null || die "Yopo installer is locked: $state/lock"
trap finish EXIT
if [ -f "$receipt" ]; then
    cp "$receipt" "$work/previous"
    touch "$work/receipt.existed"
    # A PATH change must not orphan an existing managed launcher.
    if cut -d ' ' -f2- "$receipt" | grep -Fqx "$alternate"; then use_alternate=yes; fi
fi
touch "$work/receipt.change"

previous_id() {
    if owned "$1"; then
        sed -n 's|^  "allowed_origins": \["chrome-extension://\([a-p]\{32\}\)/"\]$|\1|p' "$1"
    fi
}

manifest() {
    cat > "$work/$1.json" <<EOF
{
  "name": "$name",
  "description": "Yopo Native Messaging Host",
  "path": "$json_exe",
  "type": "stdio",
  "$2": ["$3"]
}
EOF
}

if [ "$mode" = install ]; then
    if [ "$os" = Darwin ]; then
        [ -x "$package_exe" ] || die 'Missing Yopo.app executable'
        printf '%s\n' '#!/bin/sh' 'exec "$HOME/Applications/Yopo.app/Contents/MacOS/yopo" "$@"' > "$work/launcher"
    else
        [ -f "$package_exe" ] && [ -f "$base/yopo.png" ] || die 'Missing yopo or yopo.png'
        printf '%s\n' '#!/bin/sh' 'exec "$HOME/.local/bin/yopo" "$@"' > "$work/launcher"
        # Keep the user's home out of Exec to avoid GLib expanding field codes.
        icon_path=$(printf '%s\n' "$icon" | sed 's/\\/\\\\/g')
        cat > "$work/yopo.desktop" <<'EOF'
[Desktop Entry]
Type=Application
Name=Yopo
Exec=/bin/sh -c "exec \\"\\$HOME/.local/bin/yopo\\" open"
Terminal=false
Categories=Utility;
EOF
        printf 'Icon=%s\n' "$icon_path" >> "$work/yopo.desktop"
    fi
    case $(command -v yopo || :) in
        ''|"$cli"|"$exe") ;;
        "$alternate") [ "$use_alternate" = yes ] || die "Another yopo is installed at $alternate" ;;
        *) die "Another yopo command is already on PATH. Check its installation first." ;;
    esac
    case ":$PATH:" in
        *":$HOME/.local/bin:"*) ;;
        *":$HOME/bin:"*)
            if [ -d "$HOME/bin" ] && [ ! -L "$HOME/bin" ]; then use_alternate=yes; fi ;;
    esac
    if [ -z "$chrome_id" ]; then chrome_id=$(previous_id "$chrome/$name.json"); fi
    if [ -z "$edge_id" ]; then edge_id=$(previous_id "$edge/$name.json"); fi
    json_exe=$(printf '%s\n' "$exe" | sed 's/[\\"]/\\&/g')
    manifest chrome allowed_origins "chrome-extension://${chrome_id:-amgcoppimcnphahjpmimgonlleiflgdk}/"
    manifest edge allowed_origins "chrome-extension://${edge_id:-boekofglnhkncggdoiockcnokmbdfeci}/"
    manifest firefox allowed_extensions "yopo@local.yopo.app"
    printf '%s\n' "$header" > "$work/receipt"
    if [ -f "$receipt" ]; then
        old_release=$(grep '^sequence ' "$receipt" || :)
        if [ -z "$release" ]; then release=$old_release; fi
        if [ -n "$old_release" ] && [ "$release" != "$old_release" ]; then
            [ "$(echo "$release" | cut -d ' ' -f2)" -gt "$(echo "$old_release" | cut -d ' ' -f2)" ] ||
                die 'Refusing an older or conflicting release'
        fi
    fi
    if [ -n "$release" ]; then printf '%s\n' "$release" >> "$work/receipt"; fi
fi

targets check_item
if [ -f "$receipt" ]; then
    awk 'NR==FNR {paths[$0]=1; next}
        length($1)==64 && !(substr($0,66) in paths) {exit 1}' "$work/paths" "$receipt" ||
        die 'Installation paths changed. Restore the original HOME and XDG/browser directory settings.'
fi
all_items stage_item

# Only the managed CLI can verify and stop its own daemon. For legacy or
# unrelated installs, refuse to touch a running service with unknown ownership.
library=${YOPO_DATA_DIR:-$data/Yopo}
if [ -f "$work/app.change" ] && { [ -e "$library/daemon.lock" ] || [ -e "$library/session.json" ]; }; then
    if [ -f "$work/app.existed" ] && owned "$state/install.sh"; then
        if "$exe" status >/dev/null; then
            "$exe" stop >/dev/null || die 'Could not stop Yopo safely'
            restart=yes
        elif [ "$?" != 3 ]; then
            die 'Check the running Yopo service and stop it manually before continuing.'
        fi
    elif [ "$mode" = install ]; then
        "$package_exe" status >/dev/null 2>&1 && die 'Stop the other Yopo installation before continuing.'
        [ "$?" = 3 ] || die 'Stop the previous Yopo service manually before upgrading.'
    elif [ -e "$library/session.json" ]; then
        die 'Stop the previous Yopo service manually before uninstalling.'
    fi
fi

all_items replace_item
if [ "$mode" = uninstall ]; then
    committed=yes
    echo 'Uninstalled Yopo. Bookmarks, settings and credentials were kept.'
    exit 0
fi
if [ "$restart" = yes ] || [ "$launch" = --open ]; then
    "$exe" start </dev/null || die 'Could not start Yopo. Restoring the previous installation.'
fi
committed=yes
printf 'Installed Yopo: %s\nRegistered Chrome, Edge and Firefox.\n' "$exe"
case $(command -v yopo || :) in
    "$cli"|"$exe"|"$alternate") ;;
    *) printf '%s\n' 'To use yopo in this shell: export PATH="$HOME/.local/bin:$PATH"' ;;
esac
printf '%s\n' 'Commands: yopo open | yopo doctor | yopo update | yopo uninstall'
if [ "$launch" = --open ]; then
    "$exe" open </dev/null || echo 'Yopo is running. Use the local URL above or run yopo open.' >&2
fi
