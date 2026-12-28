#!/bin/sh
set -eu
if [ "$#" -ne 0 ]; then echo 'Usage: ./uninstall.sh' >&2; exit 1; fi
exec sh "$(dirname "$0")/install.sh" --uninstall
