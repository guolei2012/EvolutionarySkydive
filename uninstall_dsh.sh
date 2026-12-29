#!/bin/bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd -P)"
exec node "$ROOT/plugin/dsh-skydive/scripts/manage.js" uninstall "$@"
