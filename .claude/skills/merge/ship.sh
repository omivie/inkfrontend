#!/bin/bash
# ship.sh list   shows what is not in main yet (changes nothing)
# ship.sh check  secret scan and all tests for the commits on main (pushes nothing)
# ship.sh ship   check, push main, wait for Vercel, check the live home page
# ship.sh live   only the live check
set -euo pipefail
cd "$(dirname "$0")/../../.."
SITE=https://www.inkcartridges.co.nz
stop() { echo "STOP: $*"; exit 1; }

list() {
	echo "main: $(git rev-list --count origin/main..main) commits to push, $(git rev-list --count main..origin/main) behind"
	git for-each-ref --format='%(refname:short)' refs/heads refs/remotes/origin | while read -r b; do
		n=$(git rev-list --count "main..$b")
		[ "$n" -eq 0 ] || echo "not in main: $b, $n commits, $(git log -1 --format='%cr: %s' "$b")"
	done
	git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r w; do
		[ -d "$w" ] || continue
		n=$(git -C "$w" status --porcelain | wc -l | tr -d ' ')
		[ "$n" -eq 0 ] || echo "open files: $w, $n"
	done
}

check() {
	[ "$(git branch --show-current)" = main ] || stop "not on main"
	[ -z "$(git status --porcelain)" ] || stop "open files, commit them first"
	git merge-base --is-ancestor origin/main HEAD || stop "main is behind origin/main, merge that first"
	# Every new commit, not only the end result: a push publishes all of them.
	# ponytail: known key formats only, use gitleaks if other kinds of secrets show up
	# The eyJ part is a Supabase service_role JWT (three base64 alignments); the public anon key does not match.
	new=$(mktemp)
	git log -p -m --text --no-color --no-ext-diff --no-textconv --format='commit %h' origin/main..HEAD >"$new" || stop "secret scan could not read the commits"
	rc=0
	hits=$(LC_ALL=C grep -acE '^\+.*((sk|rk)_live_[A-Za-z0-9]{16}|whsec_[A-Za-z0-9]{24}|sb_secret_[A-Za-z0-9_]{16}|gh[pousr]_[A-Za-z0-9]{30}|github_pat_[A-Za-z0-9_]{30}|-----BEGIN [A-Z ]*PRIVATE KEY|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*(c2VydmljZV9yb2xl|NlcnZpY2Vfcm9sZ|zZXJ2aWNlX3JvbG))' "$new") || rc=$?
	rm -f "$new"
	[ "$rc" -le 1 ] || stop "secret scan failed"
	[ "$hits" -eq 0 ] || stop "$hits new lines look like a secret key. Nothing was pushed."

	log=$(mktemp) # node runs the test files in parallel by itself; splitting them further gave no speed
	ok=1
	node --test --test-reporter=tap tests/*.test.js >"$log" 2>&1 || ok=0
	grep -E '^# (tests|pass|fail|skipped) ' "$log" | tr '\n' ' '; echo
	[ $ok = 1 ] || { grep -E '^ *not ok' "$log" || true; stop "tests failed, full output in $log"; }
}

live() { # each script and style on the live home page must have the hash of the local file
	page=$(curl -fsSL -m 30 "$SITE/") || { echo "home page does not load"; return 1; }
	refs=$(grep -oE '/(js|css)/[A-Za-z0-9_./-]+\.(js|css)\?v=[0-9a-f]{8}' <<<"$page" | sort -u)
	[ -n "$refs" ] || { echo "no version stamps on the home page"; return 1; }
	bad=0
	for r in $refs; do
		f=${r%%\?*}
		want=$(node -e 'process.stdout.write(require("crypto").createHash("md5").update(require("fs").readFileSync(process.argv[1])).digest("hex").slice(0,8))' "inkcartridges$f")
		[ "${r##*=}" = "$want" ] || { echo "old version live: $f"; bad=1; }
	done
	[ $bad = 0 ] && echo "live: $SITE serves this code ($(wc -l <<<"$refs" | tr -d ' ') files compared)"
}

ship() {
	head=$(git rev-parse HEAD)
	[ "$head" != "$(git rev-parse origin/main)" ] || { echo "nothing to push"; live; return; }
	check
	[ "$(git rev-parse HEAD)" = "$head" ] && [ -z "$(git status --porcelain)" ] || stop "files changed during the tests, run it again"
	git push -q origin "$head:refs/heads/main"
	echo "pushed $(git rev-parse --short HEAD)"
	state=pending
	for _ in $(seq 60); do # up to 10 minutes
		state=$(gh api "repos/{owner}/{repo}/commits/$head/status" --jq '[.statuses[] | select(.context == "Vercel")][0].state // "pending"' || echo pending)
		[ "$state" = pending ] || break
		sleep 10
	done
	[ "$state" = success ] || stop "Vercel says $state for $head"
	for _ in 1 2 3 4 5 6; do live && return; sleep 10; done
	stop "Vercel is done, but the live home page does not match"
}

git fetch -q origin
case ${1:-} in list | check | ship | live) "$1" ;; *) stop "use: ship.sh list|check|ship|live" ;; esac
