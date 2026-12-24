# Next batch — recommended next three items

Rewritten 2026-12-24 at the end of the "monthly cycle can't silently go wrong" long batch (PRs #111–#117 + docs; see `docs/DELIVERY-LOG.md`).

**Valid while** `git log -1 --format=%h -- ROADMAP.md` equals `git log -1 --format=%h -- docs/NEXT-BATCH.md` (both changed in the same commit). If they differ, the roadmap moved on — re-derive from `ROADMAP.md` + `BACKLOG.md` instead of trusting this file, and say so.

## Preconditions to check first

1. CI on `main` green, both jobs (`audit` can go red with no code change), and the health check green. `cron-last-run` red now means something inside the run failed: read `cron_runs.error`.
2. The owner's prod list of rejected readings for B-59 (delivery log): every rejection intended, none with `confirmed_at` set? If not, repair those readings first.
3. Did the December statement draft and bill correctly? It is the first month on the new rules.
4. Ask about ship autonomy and merge permission fresh.

## The three

### 1. B-63 — catch up missed reminders (S)

Completes B-60: a failed day is now visible, but its reminders are still lost.

### 2. B-62 — correct a verified reading (M)

Since B-59 there is no way to fix a typo the owner confirmed.

### 3. B-09 — generated Supabase types (M)

Kept out of the last batch because it touches the same lines as B-11.

## Alternatives

- **B-44** taxation module (L) — timely after year end; reconfirm the tax rules against NAV first.
- **B-04** Sentry (S) — needs the owner's project/DSN.

## Session logistics

`/verify`; DB tests are CI-only (except self-cleaning ones); real verification on **dev** (`kqrzqbocruwafvuodatb`) against a local **production build** — check `.next/BUILD_ID`'s time, start `next start` only *after* the build finishes, run nothing heavy beside a build; scripts that import `server-only` modules need `NODE_OPTIONS=--conditions=react-server`; `tests/e2e/*.local.ts` are git-excluded (`fixture.local.ts` builds an owner + flat + meters); the smoke sweep takes about a minute per role and locale; stop the server with `pgrep -f "^next-server" | xargs -r kill`; `gh run list` after every push.
