#!/usr/bin/env bash
set -u
PROJ="/Users/stef/Projects/study-tools/lectern"
input=$(cat)
cmd=$(jq -r '.toolCall.args.CommandLine // empty' <<<"$input" 2>/dev/null || true)
cwd=$(jq -r '.cwd // empty' <<<"$input" 2>/dev/null || true)
err=$(jq -r '.error // empty' <<<"$input" 2>/dev/null || true)
board="$PROJ/.agents/skills/roadmap/board.sh"

runs() { grep -qE "(^|[;&|(] *)$1" <<<"$cmd"; }

pr_body() {
  local file
  file=$(grep -oE -- '(--body-file|-F)[= ]+[^ ;&|]+' <<<"$cmd" | head -1 | sed -E 's/^(--body-file|-F)[= ]+//; s/^["'\'']//; s/["'\'']$//')
  printf '%s\n' "$cmd"
  [ -n "$file" ] && [ -f "$file" ] && cat "$file"
}

closed_issues() {
  grep -oiE '\b(close[sd]?|fix(e[sd])?|resolve[sd]?) #[0-9]+' | grep -oE '[0-9]+' | sort -u
}

no_issue() { grep -q 'No issue: '; }

review() {
  local n
  for n in "$@"; do
    "$board" set "$n" Status "In review" >/dev/null 2>&1 && printf '#%s ' "$n"
  done
}

case "${1:-}" in
  before-bash)
    if ! runs 'gh pr create'; then
      echo '{"decision":"allow"}'
      exit 0
    fi
    body=$(pr_body)
    if [ -n "$(closed_issues <<<"$body")" ] || no_issue <<<"$body"; then
      echo '{"decision":"allow"}'
      exit 0
    fi
    jq -n '{decision: "deny", reason: "Roadmap: a PR names its issue with \"Closes #N\" in its body, so the issue moves to In review now and to Done when the PR merges into v3. If no issue fits, write \"No issue: <why>\" in the body instead."}'
    ;;
  after-bash)
    [ -z "$err" ] || { echo '{}'; exit 0; }
    if runs 'gh pr create'; then
      review $(pr_body | closed_issues) >/dev/null 2>&1 || true
    elif runs 'gh stack submit'; then
      [ -z "$cwd" ] || cd "$cwd" || { echo '{}'; exit 0; }
      prs=$(gh stack view --json 2>/dev/null | jq -r '.branches[] | select(.pr.state == "OPEN") | .pr.number') || { echo '{}'; exit 0; }
      [ -n "$prs" ] || { echo '{}'; exit 0; }
      bodies=$(gh pr list --state open --limit 200 --json number,body 2>/dev/null || echo '[]')
      issues=""
      for pr in $prs; do
        body=$(jq -r --argjson n "$pr" '.[] | select(.number == $n) | .body' <<<"$bodies")
        found=$(closed_issues <<<"$body")
        [ -n "$found" ] && issues+=" $found"
      done
      review $(tr ' ' '\n' <<<"$issues" | sort -u) >/dev/null 2>&1 || true
    fi
    echo '{}'
    ;;
  *)
    echo '{}'
    ;;
esac
exit 0
