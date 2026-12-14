#!/usr/bin/env bash
set -uo pipefail
PROJ="/Users/stef/Projects/study-tools/lectern"
input=$(cat)
f=$(jq -r '.toolCall.args.Path // .toolCall.args.path // .toolCall.args.TargetFile // empty' <<<"$input" 2>/dev/null || true)
if [ -n "$f" ] && [ -f "$f" ]; then
  case "$f" in
    */packages/*.ts|*/packages/*.tsx|*/packages/*.css|*/packages/*.mjs|*/packages/*.md)
      (cd "$PROJ" && pnpm exec prettier --write "$f") >/dev/null 2>&1 || true
      ;;
  esac
fi
echo '{}'
exit 0
