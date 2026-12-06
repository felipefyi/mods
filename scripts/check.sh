#!/usr/bin/env bash
# Validate and test every mod in this folder: any directory holding
# .claude-plugin/plugin.json. Exits non-zero if any mod fails.
set -u
cd "$(dirname "$0")/.."
status=0
claude plugin validate . || status=1
for manifest in */.claude-plugin/plugin.json; do
  mod="${manifest%%/*}"
  echo "== $mod"
  claude plugin validate "$mod" || status=1
  if compgen -G "$mod/hooks/*.test.ts*" > /dev/null; then
    claude plugin test "$mod" || status=1
  fi
done
exit $status
