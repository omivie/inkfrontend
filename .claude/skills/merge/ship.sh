#!/bin/bash
# ship.sh list   shows what is not in main yet (changes nothing)
# ship.sh check  secret scan and all tests for the commits on main (pushes nothing)
# ship.sh ship   check, push main, wait for Vercel, check the live home page
# ship.sh live   only the live check
# ship.sh backend  the same for ../ink_backend: check, push main, wait until the live API runs it
set -euo pipefail
cd "$(dirname "$0")/../../.."
SITE=https://www.inkcartridges.co.nz
API=https://api.inkcartridges.co.nz
BACKEND=../ink_backend
stop() { echo "STOP: $*"; exit 1; }

list() {
	echo "== website"
	list_repo
	echo "== backend"
	(cd "$BACKEND" && git fetch -q origin && list_repo && gh pr list --json number,title,headRefName,isDraft \
		--jq '.[] | "open PR #\(.number)\(if .isDraft then " (draft)" else "" end): \(.headRefName), \(.title)"')
}

list_repo() {
	echo "main: $(git rev-list --count origin/main..main) commits to push, $(git rev-list --count main..origin/main) behind"
	git for-each-ref --format='%(refname:short)' refs/heads refs/remotes/origin | while read -r b; do
		! git merge-base --is-ancestor "$b" main || continue
		# A commit that is in main as a copy under another id does not count.
		n=$(git rev-list --count --no-merges --cherry-pick --right-only "origin/main...$b")
		[ "$n" -eq 0 ] || echo "not in main: $b, $n commits, $(git log -1 --format='%cr: %s' "$b")"
	done
	git worktree list --porcelain | sed -n 's/^worktree //p' | while read -r w; do
		[ -d "$w" ] || continue
		n=$(git -C "$w" status --porcelain | grep -cv '^?? node_modules$' || true)
		[ "$n" -eq 0 ] || echo "open files: $w, $n"
	done
}

ready() { # the repo in this folder: main, clean, not behind, no secret in the new commits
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
}

check() {
	ready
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

backend_live() { # $1 = commit. The API must run it, reach the database and still sell products
	health=$(curl -fsS -m 20 "$API/health") || return 1
	jq -e --arg c "$1" '.ok and .data.commit == $c and .data.db == "connected" and .data.catalog == "readable"' >/dev/null <<<"$health" || return 1
	curl -fsS -m 20 "$API/api/products?limit=1" | jq -e '.ok and ([.data.products[]? | select(.retail_price > 0)] | length > 0)' >/dev/null
}

backend() {
	cd "$BACKEND"
	git fetch -q origin
	head=$(git rev-parse HEAD)
	if [ "$head" = "$(git rev-parse origin/main)" ]; then
		echo "backend: nothing to push"
	else
		ready
		# Code that needs a database change breaks the shop when it goes live first.
		sql=$(git diff --name-only origin/main HEAD -- sql)
		[ -z "$sql" ] || [ "${MIGRATIONS_APPLIED:-}" = 1 ] || stop "database changes in these commits, are they applied? $sql"
		log=$(mktemp) # the pre-push hook runs lint and all tests, and refuses the nightly job times
		git push origin "$head:refs/heads/main" >"$log" 2>&1 || { tail -30 "$log"; stop "backend push refused, full output in $log"; }
		grep -E '^Tests:' "$log" || true
		echo "pushed backend $(git rev-parse --short HEAD)"
	fi
	for _ in $(seq 90); do # up to 15 minutes
		backend_live "$head" && { echo "live: $API runs $(git rev-parse --short HEAD), database and products answer"; return; }
		sleep 10
	done
	stop "the live API does not run $head, or does not answer well"
}

git fetch -q origin
case ${1:-} in list | check | ship | live | backend) "$1" ;; *) stop "use: ship.sh list|check|ship|live|backend" ;; esac
