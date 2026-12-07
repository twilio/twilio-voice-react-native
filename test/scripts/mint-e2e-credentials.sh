#!/usr/bin/env bash
# Mint the short-lived credentials every e2e run needs.
#
# Shared by every runner so they cannot drift. A runner that does not mint TURN
# credentials leaves the ice-test valid-* variants running against whatever a
# previous run left behind. Those carry a one hour TTL, so they fail rather than
# skip once expired, which reads as an SDK fault.
#
# Usage: mint-e2e-credentials.sh <repo-root> <android|ios>
set -uo pipefail

REPO="${1:?usage: mint-e2e-credentials.sh <repo-root> <android|ios>}"
PLATFORM="${2:?usage: mint-e2e-credentials.sh <repo-root> <android|ios>}"
SCRIPTS="$(dirname "${BASH_SOURCE[0]}")"

if [ ! -f "$REPO/test/e2e.env" ]; then
  echo "    no test/e2e.env; reusing any existing credentials" >&2
  exit 0
fi

set -a; . "$REPO/test/e2e.env"; set +a

# A failed mint stops the run, because a stale token.json fails every call suite
# with a misleading error. The identity is written beside the token so the
# orchestrator knows which client to place an incoming call to.
node "$SCRIPTS/mint-access-token.mjs" \
  --platform "$PLATFORM" \
  --out "$REPO/test/appium-orchestrator/token.json" \
  || exit 1

# Only ice-test needs TURN credentials, so a failure here warns and the run
# continues.
node "$SCRIPTS/mint-turn-credentials.mjs" \
  --transport "${E2E_TURN_TRANSPORT:-udp}" \
  --out "$REPO/test/appium-harness/src/utilities/token/e2e-tests-ice-server.ts" \
  || echo "    continuing without fresh TURN credentials" >&2
