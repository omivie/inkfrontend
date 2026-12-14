# CLAUDE.md

Project instructions for Claude Code in this repo (InkCartridges.co.nz).

## 🚨 Before anything else, on EVERY task

Before starting work on **any** task or prompt in this repo — before reading files,
searching, planning, or editing — run **both** of these plugins:

1. **caveman** — `Skill(caveman:caveman)` (or `/caveman`)
2. **ponytail** — `Skill(ponytail:ponytail)` (or `/ponytail`)

Run them in that order, on every prompt, no exceptions. This applies to one-line
questions and small edits too, not just large tasks.

Both are installed at **user scope** from their own GitHub marketplaces
(`JuliusBrussee/caveman` v2.7.0, `DietrichGebert/ponytail` v4.10.0). Each also
registers `SessionStart` + `UserPromptSubmit` hooks, so they self-activate — the
rule above is the backstop for when a hook does not fire, and for the manual
`/caveman-*` and `/ponytail-*` commands.

If either plugin is **not available** in the session (uninstalled, disabled, or the
skill name does not resolve), say so explicitly in the reply and stop to ask — do
not silently proceed without it. **A skip is not a pass.**

### Where they conflict with this repo

caveman compresses prose; ponytail pushes for the shortest thing that works. This
repo's conventions pull the other way in three specific places, and those win:

- **Fail-soft must be LOUD** — partial-ness belongs in the return value and the UI.
  Do not let compression drop a provenance flag or a partial-data warning.
- **Probes state their mode and own their safety** — a probe's READ-ONLY/recording
  banner, its negative control, and its rollback are not boilerplate to trim.
- **Report measurements, not intentions** — a shortened claim must still say what
  was measured, not what was meant.

## Project facts

- Stack: vanilla JS + HTML + CSS in `inkcartridges/`, no bundler. Supabase Auth, Stripe. Hosted on Vercel; backend is a separate repo (`ink-backend-zaeq.onrender.com`).
- Run: `npm run dev` (serves `inkcartridges/` on port 3000). Build: `npm run build` (stamps asset versions). Test: `npm test`.
- Done = `npm test` passes. Live-site probes (`npm run probe:*`, `audit:*`) are evidence, not the done check.
- Memory and logs: `.claude/memory/` (errors, decisions, conventions, repo map, backend-fixes). Log backend bugs in `errors.md` and `backend-fixes.md`.

## Never

- Read or print `.env` (a secret-guard hook blocks shell access to it).
- Compute final prices in the frontend. The backend is the source of truth.
- Create a local HTML escape function. Use `Security.escapeHtml()` (`security.js`), also in HTML exports.
- Duplicate the colour map. Use `ProductColors` from `utils.js`.
- Link to `/html/login.html`. The login page is `/html/account/login.html`.
- Deploy (`vercel --prod`), record fixtures (`--record`) or seed live carts (`--seed`) without asking.
