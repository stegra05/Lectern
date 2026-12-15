#!/usr/bin/env bash
set -u
PROJ="/Users/stef/Projects/study-tools/lectern"
cd "$PROJ" || { echo '{}'; exit 0; }
input=$(cat)
id=$(jq -r '.conversationId // empty' <<<"$input" 2>/dev/null || true)
[ -n "$id" ] || { [ "${1:-}" = "before-bash" ] && echo '{"decision":"allow"}' || echo '{}'; exit 0; }
dir="${TMPDIR:-/tmp}/lectern-stop-gate"
mkdir -p "$dir"
marker="$dir/$id"
paths=(packages)

src_state() {
  {
    git status --porcelain -- "${paths[@]}"
    git diff -- "${paths[@]}"
    git ls-files -z --others --exclude-standard -- "${paths[@]}" | xargs -0 shasum 2>/dev/null
  } | shasum
}

case "${1:-}" in
  mark)
    touch "$marker"
    echo '{}'
    ;;
  before-bash)
    src_state >"$marker.bash"
    echo '{"decision":"allow"}'
    ;;
  after-bash)
    if [ -e "$marker.bash" ]; then
      [ "$(src_state)" = "$(cat "$marker.bash")" ] || touch "$marker"
      rm -f "$marker.bash"
    fi
    echo '{}'
    ;;
  check)
    if [ "$(jq -r '.continuationActive // false' <<<"$input" 2>/dev/null || echo false)" = "true" ]; then
      echo '{}'
      exit 0
    fi
    if [ ! -e "$marker" ]; then
      echo '{}'
      exit 0
    fi
    if ! git status --porcelain -- "${paths[@]}" | grep -q .; then
      rm -f "$marker"
      echo '{}'
      exit 0
    fi
    if ! out=$(pnpm typecheck 2>&1); then
      tail_out=$(printf '%s\n' "$out" | tail -30)
      jq -n --arg r "Stop gate: typecheck failing:
$tail_out" '{decision: "continue", reason: $r}'
      exit 0
    fi
    if ! out=$(pnpm test 2>&1); then
      tail_out=$(printf '%s\n' "$out" | tail -30)
      jq -n --arg r "Stop gate: tests failing:
$tail_out" '{decision: "continue", reason: $r}'
      exit 0
    fi
    rm -f "$marker"
    echo '{}'
    ;;
  *)
    echo '{}'
    ;;
esac
exit 0
