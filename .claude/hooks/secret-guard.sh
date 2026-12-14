#!/bin/sh
# PreToolUse(Bash): block shell commands that name a secret file.
# Read() deny rules cover Read/Edit/Grep and parsed cat/head/tail; this catches grep, source, python -c, cp.
# Optional $1: extra ERE for this project's secrets, e.g. 'secrets/'. Fails closed without jq.
command -v jq >/dev/null 2>&1 || { echo "secret-guard: jq not found, Bash blocked" >&2; exit 2; }
cmd=$(jq -r '.tool_input.command // empty') || { echo "secret-guard: unreadable hook input, Bash blocked" >&2; exit 2; }
b="(^|[[:space:]/'\"=(<>;|&\`*{},:\$[])"
re="$b\.env|$b\.en?[*?[]"
[ -n "$1" ] && re="$re|$1"
if printf '%s\n' "$cmd" | tr -d "'\"\\\\" | sed -E 's/\.env\.(example|sample|template)//g' | grep -Eq "$re"; then
  echo "secret-guard: blocked, the command names a secret file (.env* or a project secret). Ask the owner to run it." >&2
  exit 2
fi
exit 0
