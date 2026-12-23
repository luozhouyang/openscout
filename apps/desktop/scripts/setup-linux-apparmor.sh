#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "AppArmor setup is only needed on Linux."
  exit 0
fi

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
BIN_PATH="$ROOT_DIR/apps/desktop/bin/openscout"
PROFILE_PATH="/etc/apparmor.d/openscout"

if command -v unshare >/dev/null 2>&1 && unshare -Ur true 2>/dev/null; then
  echo "Unprivileged user namespaces are already permitted; no AppArmor profile is needed."
  exit 0
fi

APPARMOR_PARSER="$(command -v apparmor_parser || true)"
if [[ -z "$APPARMOR_PARSER" && -x /usr/sbin/apparmor_parser ]]; then
  APPARMOR_PARSER=/usr/sbin/apparmor_parser
fi
if [[ -z "$APPARMOR_PARSER" ]]; then
  echo "apparmor_parser not found. Install AppArmor, or use WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 as a temporary workaround." >&2
  exit 1
fi

TMP_PROFILE="$(mktemp)"
CACHE_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_PROFILE" "$CACHE_DIR"' EXIT

cat > "$TMP_PROFILE" <<EOF
abi <abi/4.0>,
include <tunables/global>

profile openscout "$BIN_PATH" flags=(unconfined) {
  userns,

  include if exists <local/openscout>
}
EOF

# Validate syntax without root; use a private cache dir to avoid /var/cache permissions.
"$APPARMOR_PARSER" -Q -K -L "$CACHE_DIR" "$TMP_PROFILE"

if [[ -f "$PROFILE_PATH" ]] && grep -Fq -- "$BIN_PATH" "$PROFILE_PATH" \
  && command -v aa-exec >/dev/null 2>&1 \
  && aa-exec -p openscout -- unshare -Ur true 2>/dev/null; then
  echo "openscout AppArmor profile is already installed and active."
  exit 0
fi

if [[ "$(id -u)" -eq 0 ]]; then
  SUDO=()
else
  if ! command -v sudo >/dev/null 2>&1; then
    echo "Root privileges are required to install $PROFILE_PATH (sudo not found)." >&2
    exit 1
  fi
  SUDO=(sudo)
fi

"${SUDO[@]}" install -m 0644 "$TMP_PROFILE" "$PROFILE_PATH"
"${SUDO[@]}" "$APPARMOR_PARSER" -r "$PROFILE_PATH"

if command -v aa-exec >/dev/null 2>&1 && command -v unshare >/dev/null 2>&1; then
  if aa-exec -p openscout -- unshare -Ur true 2>/dev/null; then
    echo "openscout AppArmor profile installed and loaded for $BIN_PATH"
  else
    echo "Profile installed, but the userns probe under 'openscout' still failed." >&2
    exit 1
  fi
fi
