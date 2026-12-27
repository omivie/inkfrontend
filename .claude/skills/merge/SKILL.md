---
name: merge
description: Commit, push and merge all finished website code into main, which puts it live on inkcartridges.co.nz, with one command. Only the user starts it, by typing /merge.
disable-model-invocation: true
---

# Merge everything into main and put it live

Every push to `main` makes Vercel deploy the live shop. Typing `/merge` is the owner's yes to commit, push, merge and that deploy. Do not ask again. It is no yes for a forced push, `vercel --prod`, `--record`, `--seed`, database changes or the backend repo.

1. **Look.** `bash .claude/skills/merge/ship.sh list` shows open files here, each branch that is not in main, and other worktrees with open files.
2. **Commit** what is open in this folder, one clear message per topic. Read the diff first. The GitHub repo is public: no secrets, customer data or screenshots. If `git diff` shows only `?v=` stamps in HTML, someone ran `npm run build` here: leave those out. Work that is plainly half done stays out: name it in the report.
3. **Merge branches.** On `main`: `git merge --ff-only origin/main` if it is behind (`git merge origin/main` if both moved), then `git merge <branch>` for each finished branch, one at a time. Solve conflicts so that both sides keep working.
   - Look up each branch name in `errors.md` first. If it says "not merged", waiting on the backend, or paused, leave the branch out and name it in the report.
   - Open files in another worktree may belong to another session. Do not touch them. Compare them with main and say whether they hold anything new.
4. **Ship.** `bash .claude/skills/merge/ship.sh ship` (up to 12 minutes: run it in the background). It scans the new commits for secrets, runs all tests, pushes, waits for Vercel and checks that the live home page serves this code. It stops at the first problem. Fix the cause and run it again; never go around it or skip a test.
   - The test "`.playwright-mcp/` debug directory must not exist" fails when a browser test left its logs here. Look inside, then `mv .playwright-mcp ~/.Trash/playwright-mcp-$(date +%s)`.
   - Vercel failed: the old version stays live. Read the build log, fix, ship again.
   - Live check failed after a good deploy: tell the owner at once and offer `git revert`.
5. **Report** in a few lines, simple words: what is live now, the commit, the test result, and what was left out and why.
