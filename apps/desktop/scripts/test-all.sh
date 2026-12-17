#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
DESKTOP="$ROOT/apps/desktop"

echo "==> Frontend tests"
pnpm --filter @openscout/web test

echo "==> Frontend build (required for embedded assets)"
pnpm --filter @openscout/web build

echo "==> Go vet"
(cd "$DESKTOP" && go vet ./...)

echo "==> Go tests (race)"
(cd "$DESKTOP" && go test ./... -race -count=1)

echo "==> Extension tests"
pnpm --filter @openscout/extension test

echo "==> Extension build"
pnpm --filter @openscout/extension build

echo "All checks passed."
