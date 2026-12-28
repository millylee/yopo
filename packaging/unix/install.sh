#!/bin/sh
# Current-user installer for the Yopo desktop and browser Native Messaging host.
set -eu
umask 077
export LC_ALL=C
unset CDPATH

die() {
    printf '%s\n' "Yopo: $*" >&2
    exit 1
}

mode=install
chrome_id=amgcoppimcnphahjpmimgonlleiflgdk
edge_id=boekofglnhkncggdoiockcnokmbdfeci
while [ "$#" -gt 0 ]; do
    case "$1" in
        --uninstall) mode=uninstall; shift ;;
        --chrome-id|--edge-id)
            case ${2-} in ''|*[!a-p]*) die "Invalid extension ID for $1" ;; esac
            [ "${#2}" -eq 32 ] || die "Expected a 32-character extension ID for $1"
            if [ "$1" = --chrome-id ]; then chrome_id=$2; else edge_id=$2; fi
            shift 2 ;;
        *) die "Usage: ./install.sh [--chrome-id ID] [--edge-id ID]" ;;
    esac
done

base=$(cd -P "$(dirname "$0")" && pwd)
case ${HOME-} in /*) ;; *) die "HOME must be an absolute path" ;; esac
name=app.yopo.native
os=$(uname -s)
case "$os" in
    Darwin)
        app="$HOME/Applications/Yopo.app"
        exe="$app/Contents/MacOS/yopo"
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
        exe="$HOME/.local/bin/yopo"
        desktop="$data/applications/app.yopo.desktop"
        icon="$data/icons/hicolor/512x512/apps/app.yopo.png"
        ;;
    *) die "Unsupported system: $os" ;;
esac

# Keep the installation receipt separate from the user's library. Never read a
# deletion path from it. Only the fixed targets below can be replaced or removed.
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
if [ -f "$receipt" ]; then cp "$receipt" "$work/previous"; fi

targets() {
    if [ "$os" = Darwin ]; then
        "$1" "$app" "$base/Yopo.app"
    else
        "$1" "$exe" "$base/yopo"
        "$1" "$icon" "$base/yopo.png"
        "$1" "$desktop" "$work/yopo.desktop"
    fi
    "$1" "$chrome/$name.json" "$work/chrome.json"
    "$1" "$edge/$name.json" "$work/edge.json"
    "$1" "$firefox/$name.json" "$work/firefox.json"
}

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
    [ -f "$work/previous" ] && sum=$(fingerprint "$1") && grep -Fqx "$sum $1" "$work/previous"
}

remove_item() {
    if [ -e "$1" ] || [ -L "$1" ]; then
        if owned "$1"; then
            if [ "$os" = Darwin ] && [ "$1" = "$app" ]; then rm -rf "$1"; else rm -f "$1"; fi
        else
            printf 'Keeping modified or unmanaged file: %s\n' "$1" >&2
        fi
    fi
}

if [ "$mode" = uninstall ]; then
    targets remove_item
    rm -f "$receipt"
    rmdir "$state" 2>/dev/null || :
    echo 'Uninstalled Yopo. Bookmarks, settings and credentials were kept.'
    exit 0
fi

if [ "$os" = Darwin ]; then
    [ -x "$base/Yopo.app/Contents/MacOS/yopo" ] || die 'Missing Yopo.app executable'
else
    if [ ! -f "$base/yopo" ] || [ ! -f "$base/yopo.png" ]; then die 'Missing yopo or yopo.png'; fi
    # GLib checks the Exec binary before expanding %% escapes. Keep the user's
    # home out of the command string and let the shell expand it in quotes.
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

json_exe=$(printf '%s\n' "$exe" | sed 's/[\\"]/\\&/g')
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
manifest chrome allowed_origins "chrome-extension://$chrome_id/"
manifest edge allowed_origins "chrome-extension://$edge_id/"
manifest firefox allowed_extensions "yopo@local.yopo.app"

check_target() {
    if [ -e "$1" ] || [ -L "$1" ]; then
        owned "$1" || die "Refusing to overwrite modified or unmanaged file: $1"
    fi
}

check_item() {
    check_target "$1"
    hash=$(fingerprint "$2") || die "Invalid package file: $2"
    printf '%s %s\n' "$hash" "$1" >> "$work/receipt"
}

install_item() (
    parent=${1%/*}
    mkdir -p "$parent"
    # Use a sibling for rename, even when the user's configuration and home
    # directories are on different filesystems. Never truncate a running binary.
    stage=$(mktemp -d "$parent/.yopo.XXXXXXXX")
    trap 'if [ -d "$stage/old" ] && [ ! -e "$1" ]; then mv "$stage/old" "$1"; fi; rm -rf "$stage"' EXIT
    cp -Rp "$2" "$stage/new"
    if [ "$1" = "$exe" ]; then chmod 755 "$stage/new"; fi
    check_target "$1"
    if [ -d "$1" ]; then mv "$1" "$stage/old"; fi
    mv -f "$stage/new" "$1"
)

# Preflight all destinations before updating any. Keep both versions in the
# receipt during replacement so an interrupted upgrade can be retried.
printf '%s\n' "$header" > "$work/receipt"
targets check_item
mkdir -p "$state"
pending=$(mktemp "$state/.receipt.XXXXXXXX")
cp "$work/receipt" "$pending"
if [ -f "$work/previous" ]; then tail -n +2 "$work/previous" >> "$pending"; fi
mv -f "$pending" "$receipt"
targets install_item
pending=$(mktemp "$state/.receipt.XXXXXXXX")
cp "$work/receipt" "$pending"
mv -f "$pending" "$receipt"
printf 'Installed Yopo: %s\nRegistered Chrome, Edge and Firefox.\n' "$exe"
