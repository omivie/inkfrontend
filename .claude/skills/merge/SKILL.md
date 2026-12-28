---
name: merge
description: Commit, push and merge all finished website and backend code into main, which puts it live on inkcartridges.co.nz, with one command. Only the user starts it, by typing /merge.
disable-model-invocation: true
---

# Merge everything into main and put it live

Two repos: the website (this folder, Vercel deploys each push to `main`) and the backend (`../ink_backend`, Render deploys each push to `main`). Typing `/merge` is the owner's yes to commit, push, merge and deploy both (owner, 28 Dec 2026). Do not ask again. It is no yes for a forced push, `--no-verify`, `vercel --prod`, `--record`, `--seed`, database changes or a script that writes to production.

Always ship the backend first: new website code may need it.

1. **Look.** `bash .claude/skills/merge/ship.sh list` shows, for both repos, each branch that is not in main, worktrees with open files and open backend pull requests.
2. **Commit** what is open in this folder and in `../ink_backend`, one clear message per topic. Read the diff first. The website repo is public: no secrets, customer data or screenshots. If `git diff` shows only `?v=` stamps in HTML, someone ran `npm run build` here: leave those out. Work that is plainly half done stays out: name it in the report.
3. **Merge branches.** On `main`: `git merge --ff-only origin/main` if it is behind (`git merge origin/main` if both moved), then `git merge <branch>` for each finished branch, one at a time. Solve conflicts so that both sides keep working.
   - Look up each branch name in `errors.md` first. If it says "not merged", waiting on the backend, or paused, leave the branch out and name it in the report.
   - Open files in another worktree may belong to another session. Do not touch them. Compare them with main and say whether they hold anything new.
   - Backend: `cd ../ink_backend`, `git switch main`, `git merge --ff-only origin/main`, then merge the same way. Read its `CLAUDE.md` first. Merge a pull request by its branch with a merge commit: GitHub marks it merged after the push. Read a draft with extra care. Leave out a branch whose pull request was closed.
   - GitHub's red test on a backend pull request means nothing while its message says "job was not started" (billing). The tests on this Mac decide.
   - New files in the backend's `sql` folder: check with a read-only query that the change is in the live database. If not, leave the branch out and name it.
4. **Ship the backend** if it has something new: `bash .claude/skills/merge/ship.sh backend` in the background. It scans for secrets, pushes (the push itself runs lint and all tests, and refuses 02:55-03:15 and 13:55-15:30 UTC because of the nightly jobs), then waits until the live API runs this commit and still returns products. Set `MIGRATIONS_APPLIED=1` only after the check above. If the live check fails, tell the owner at once, offer `git revert`, and do not ship the website.
5. **Ship the website.** `bash .claude/skills/merge/ship.sh ship` (up to 12 minutes: run it in the background). It scans the new commits for secrets, runs all tests, pushes, waits for Vercel and checks that the live home page serves this code. It stops at the first problem. Fix the cause and run it again; never go around it or skip a test.
   - The test "`.playwright-mcp/` debug directory must not exist" fails when a browser test left its logs here. Look inside, then `mv .playwright-mcp ~/.Trash/playwright-mcp-$(date +%s)`.
   - Vercel failed: the old version stays live. Read the build log, fix, ship again.
   - Live check failed after a good deploy: tell the owner at once and offer `git revert`.
6. **Report** in a few lines, simple words: what is live now in each repo, the commits, the test results, and what was left out and why.
