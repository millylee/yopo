#!/bin/sh
# curl -fsSL https://yopo.milly.me/install.sh | sh
# Parse the whole block before doing any work, even when sent through a pipe.
(
set -eu
umask 077
export LC_ALL=C
unset CDPATH TAR_OPTIONS

die() {
    printf 'Yopo: %s\n' "$*" >&2
    exit 1
}

mode=install
launch=--open
chrome_id=
edge_id=
while [ "$#" -gt 0 ]; do
    case "$1" in
        --update|--uninstall|--verify-only)
            [ "$mode" = install ] || die 'Choose one action'
            mode=${1#--}
            ;;
        --no-open) launch=--no-open ;;
        --chrome-id|--edge-id)
            case ${2-} in ''|*[!a-p]*) die "Invalid extension ID for $1" ;; esac
            [ "${#2}" -eq 32 ] || die "Expected a 32-character extension ID for $1"
            if [ "$1" = --chrome-id ]; then chrome_id=$2; else edge_id=$2; fi
            shift ;;
        --help|-h)
            echo 'Usage: sh install.sh [--update|--uninstall|--verify-only] [--no-open] [--chrome-id ID] [--edge-id ID]'
            exit 0 ;;
        *) die "Unknown option: $1" ;;
    esac
    shift
done

case ${HOME-} in /*) ;; *) die 'HOME must be an absolute path' ;; esac
case $(uname -s) in
    Darwin) system=macos; data="$HOME/Library/Application Support" ;;
    Linux)
        system=linux
        data="$HOME/.local/share"
        case ${XDG_DATA_HOME-} in /*) data=$XDG_DATA_HOME ;; esac ;;
    *) die 'Supported platforms: macOS and Linux' ;;
esac
case $(uname -m) in
    x86_64|amd64) arch=x64 ;;
    arm64|aarch64) arch=arm64 ;;
    *) die 'Supported architectures: x86_64 and arm64' ;;
esac
target=$system-$arch
state="$data/app.yopo.installer"
receipt="$state/receipt"
if [ -L "$state" ] || [ -L "$receipt" ]; then die 'Unexpected installer symlink'; fi
if [ -e "$receipt" ]; then
    if [ ! -f "$receipt" ] || [ "$(head -n 1 "$receipt")" != 'Yopo installer v1' ]; then
        die "Unknown receipt: $receipt"
    fi
elif [ "$mode" = uninstall ]; then
    echo 'No Yopo installation receipt found. Nothing removed.'
    exit 0
elif [ "$mode" = update ]; then
    die 'No installation receipt found. Run the installer without --update first.'
fi

sha256() {
    digest=$(openssl dgst -sha256 < "$1") || return 1
    printf '%s\n' "${digest##* }"
}

# Current installs can uninstall locally. Older receipts need the signed
# package's uninstaller once, since they did not retain a local copy.
local_installer="$state/install.sh"
if [ "$mode" = uninstall ] && { [ -e "$local_installer" ] || [ -L "$local_installer" ]; }; then
    [ -f "$local_installer" ] && [ ! -L "$local_installer" ] &&
        hash=$(sha256 "$local_installer") &&
        grep -Fqx "$hash $local_installer" "$receipt" || die 'Modified local installer'
    exec sh "$local_installer" --uninstall
fi

for tool in curl openssl awk tar; do
    command -v "$tool" >/dev/null || die "Missing required program: $tool"
done
case ${TMPDIR:-/tmp} in /*) ;; *) die 'TMPDIR must be an absolute path' ;; esac
work=$(mktemp -d "${TMPDIR:-/tmp}/yopo-download.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
cat > "$work/release.pem" <<'KEY'
-----BEGIN PUBLIC KEY-----
MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAze00WKdUMvSEOorudA7A
TGdPAaeBEYWOLKxfw1nxEnDgZaGcE23Opuv1RjuZlA4UQEpAlQDTsJzoDVB0KTDK
I9sXeCu+hT/ytq/xWFQlOOte9BEiIlluwu79fHbjhH9nDqrECfrO/0dO7Ar2ZAox
VfFn5KPAhLFjIORdySdod78KeOxygS0Uganf0dVwBUvW5+qfZ+JRSLqpL2gA/2+0
Ew5dOOLcfqb4MW1i7J7HEvue0j/Hajre0GETvKIFkSuKQmHatvF3VcrB7O+FrTkZ
lsPpdIHYvJYzgQ2FE6fxlhUajUlKwlkdZFf9BxKTx8UcMmjbxZi/fiEO5Awm62fI
QIABzRBTQ0g3dceraj04tCeFTMLGIADICHuvfGfJLZcx8QnhCCp7ZnvYijBJZhil
oH41Q1z+p+sgwAioWuwwOZ8iRX8zssip867UKstQkgpZC14jlwHIslF4fb73kgzL
8y87sziHlFP5uCijQCnSLbIztTSmcr7cq24YnKz2pfAJAgMBAAE=
-----END PUBLIC KEY-----
KEY
fetch() {
    curl -q --fail --silent --show-error --location --max-redirs 5 \
        --proto '=https' --proto-redir '=https' --connect-timeout 15 \
        --retry 2 --max-time 300 --output "$2" "$1" || die "Download failed: $1"
}

fetch 'https://yopo.milly.me/install/manifest-v1.txt' "$work/manifest"
head -n 1 "$work/manifest" > "$work/signature.b64"
tail -n +2 "$work/manifest" > "$work/payload"
[ "$(wc -c < "$work/signature.b64")" -eq 513 ] &&
    grep -Eq '^[A-Za-z0-9+/]+$' "$work/signature.b64" &&
    tr -d '\n' < "$work/signature.b64" | openssl base64 -d -A -out "$work/signature" &&
    openssl dgst -sha256 -verify "$work/release.pem" -signature "$work/signature" \
        "$work/payload" >/dev/null || die 'Manifest signature verification failed'

# Accept exactly the signed stable-release schema. Derive URLs locally.
[ "$(wc -l < "$work/payload")" -eq 10 ] || die 'Invalid release manifest length'
awk -v target="$target" '
    function fail() { bad = 1; exit 1 }
    NR == 1 { if ($0 != "yopo-install-v1") fail(); next }
    NR == 2 { if ($0 !~ /^version [0-9]+\.[0-9]+\.[0-9]+$/) fail(); version=$2; next }
    NR == 3 { if ($0 !~ /^build [0-9a-f]+$/ || length($2)!=40) fail(); build=$2; next }
    NR == 4 { if ($0 !~ /^sequence [1-9][0-9]+$/ || length($2)!=10) fail(); seq=$2; next }
    NR == 5 { if ($0 !~ /^source (pages|github)$/) fail(); source=$2; next }
    {
        if (NF!=3 || $0 != $1 " " $2 " " $3 || seen[$1]++ ||
            length($2)!=64 || $2 !~ /^[a-f0-9]+$/) fail()
        if ($1 == "windows-x64") name="Yopo-Windows-x64-Store.zip"
        else if ($1 ~ /^(macos|linux)-(arm64|x64)$/) name="yopo-" version "-" $1 ".tar.gz"
        else fail()
        if ($3 != name) fail()
        if ($1 == target) { hash=$2; file=$3 }
    }
    END {
        if (bad || NR!=10 || !file) exit 1
        print version, build, seq, source, hash, file
    }
' "$work/payload" > "$work/release" || die 'Invalid release manifest'
read -r version build sequence source expected filename < "$work/release"
if [ -f "$receipt" ]; then
    awk -v seq="$sequence" -v build="$build" '
        $1=="sequence" && ($2>seq || ($2==seq && $3!=build)) {exit 1}
    ' "$receipt" || die 'Refusing an older or conflicting release'
fi
case "$source" in
    pages) url="https://yopo.milly.me/downloads/desktop/$build/$filename" ;;
    github) url="https://github.com/millylee/yopo/releases/download/v$version/$filename" ;;
    *) die 'Unsupported release source' ;;
esac
printf 'Downloading Yopo %s (%s)...\n' "$version" "$target"
archive="$work/$filename"
fetch "$url" "$archive"
[ "$(sha256 "$archive")" = "$expected" ] || die 'Archive SHA-256 mismatch'
printf 'Verified Yopo %s (%s), build %s, SHA-256 %s\n' "$version" "$target" "$build" "$expected"
if [ "$mode" = verify-only ]; then exit 0; fi

folder=${filename%.tar.gz}
tar -tzf "$archive" > "$work/names"
awk -v root="$folder" -F/ '$1!=root || /(^|\/)\.\.(\/|$)/ {exit 1}' "$work/names" ||
    die 'Unexpected archive path'
tar -tvzf "$archive" > "$work/types"
awk '!/^[-d]/ {exit 1}' "$work/types" || die 'Unexpected archive entry'
tar -xzf "$archive" -C "$work"
if [ "$mode" = uninstall ]; then
    sh "$work/$folder/install.sh" --uninstall
else
    set -- "$launch" --release "$sequence" "$build"
    if [ -n "$chrome_id" ]; then set -- "$@" --chrome-id "$chrome_id"; fi
    if [ -n "$edge_id" ]; then set -- "$@" --edge-id "$edge_id"; fi
    sh "$work/$folder/install.sh" "$@"
fi
) </dev/null
