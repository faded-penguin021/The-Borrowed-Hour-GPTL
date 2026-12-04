# STATE — project state & session memory

> **Length guard.** Thresholds are in `amh.conf`; the rules for compressing this file are
> `docs/RUNBOOK.md` → **Working-memory compression**, and they bind whether or not you follow this
> pointer. Compress by lifecycle, not by file size: fold a stage's narrative once the stage is
> complete, even below the compression trigger, and keep only current state, unresolved owner
> items, immediate operational gotchas and concise Changelog pointers.
>
> **Tree-relative.** That same section says what may be in `Current state` at all: what stays
> true of the checked-out tree, never world-controlled status (merged, tagged, released, PR and
> CI state, deployments, remote branches, forge settings) as current truth. Point at a live
> probe instead of storing its last answer, route an unresolved external action to the Owner
> queue, and scope a retained past observation to when it was seen. The Changelog and the
> ledger pointers are historical storage and are exempt. Prose-only — no guard judges it.

## Project

The Borrowed Hour — a fully client-side, single-page literary text adventure. No
backend: players bring their own API keys and the browser talks straight to LLM / image
/ TTS providers. Vite 8 + React 19 + TypeScript (strict), Tailwind 4, Vitest (unit) +
Playwright (e2e), ESLint 10, Node 24 in CI. The tree carries a GitHub Pages deploy
workflow on `main` (`.github/workflows/pages.yml`); whether a given deploy ran is
world-controlled and is not recorded here.

## Current state

**Shipped and in maintenance.** The 2026-07 audit + hardening pass and the improvement
phase are `done`; `docs/BACKLOG.md` is the record.

<!--
Write what a fresh clone of THIS COMMIT would still find true. Test each sentence: would it
hold tomorrow, under another branch name, after forge state had moved? If not, it belongs at a
live probe, in the Owner queue, or scoped as a dated observation — not here as fact. Do not
write "released", "tagged", "merged", "CI is green" or "deployed" as current state.
-->

`docs/plans/amh-principles-in-game.md` is **complete through G5** — AMH's memory tiering
ported into the *game*, which had working memory only. G6 is listed, not planned. That plan's
secondary track (the harness upgrade) is done; what it inventoried is now in the tree. The
plan is **retained, not yet archived**, because G6 is still open — plans end archived or
deleted, and no ledger row cites its path, so dropping G6 is all that stands between it and
disposal.

Standing harness: **AMH v14.0.0** (`amh.conf`), with the rules in `CLAUDE.md`, the playbooks
in `docs/RUNBOOK.md` and `docs/LEDGER.md` as the live ledger volume.

## Owner queue

> **Protected section.** Never delete it or silently drop items during compression; items
> leave only when done / answered / triaged, with the outcome recorded as a Changelog line or
> a ledger row. Every item carries a `Check:` that settles it from the tree or the world. A
> session's final chat message restates this queue (`docs/RUNBOOK.md` → Session discipline 5).

**Pending owner actions:**

1. **#213 (`typescript` 6.0.3→7.0.2) is upstream-blocked.** `typescript-eslint` 8.65.0
   declares `peer typescript >=4.8.4 <6.1.0`, so `npm ci` can't resolve and no rung runs.
   `overrides` / `--legacy-peer-deps` is not the move. Observed still blocked 2026-12-04
   (`typescript-eslint` 8.74.0). It is excluded from the `npm-major` Dependabot group.
   Check: `npm view typescript-eslint peerDependencies.typescript` — a range admitting 7.x
   means it is unblocked; re-run the ladder and close this.

**Open questions:** (none.)

**Incoming findings:** (none — the three from the G-track reviews were triaged by the
owner 2026-09-05; outcomes below.)

**Owner-verified only** (no rung reaches these, all need a real key):
whether the continuity rules fire at a useful rate against a live GM, whether the
story ledger holds continuity past a history prune at turn 40+, and whether live OpenAI
and Gemini models other than `gemini-3.8-flash` accept D-032's light-thinking hint (a
rejection costs one memoised retry, not a failed turn).

## Decided non-items

> Don't re-litigate without new evidence. **Protected section** — the structure guard
> hard-fails if this heading goes, so compression cannot re-open a closed decision.

- **Meta mode is allowed to spill the story's secrets** (owner, 2026-09-05). The chronicle
  regex (`gameLoop.ts` ~350, `([\s\S]*)$`) captures past `[Player action]` into
  `[GM-PRIVATE]`, so `hidden_state` reaches the meta model whose output the player reads.
  That is the feature: meta mode is where the player steps out of the hour and asks about
  it. Not a leak, not a unit. Same day: a literal `[Player action]` in model text
  defeating `stripHistoricalUser` (first-match) is **accepted**, no fix planned.
- **Story-ledger rows stay GM-only; G5 surfaces continuity findings, not rows** (owner,
  2026-09-05, option (a) of the G5 fork). Keeping rows behind the `hidden_state` wall is
  what lets the tier hold a fact the player has not learned yet — the main reason
  permanence is worth having. Rejected: player-safe rows (pushes unrevealed facts back
  into `hidden_state`, the exact weakness the plan fixes) and a two-kind projection
  (honest but disproportionate). Revisit only if findings alone prove too thin a surface.
- **Harness shape** (owner, 2026-07, revised 2026-09-06): AMH runs at the **`light` profile**
  plus both tiers light withholds: `docs/LEDGER.md`, which predates the install and was kept,
  and `docs/RUNBOOK.md`, split out of a 616-line `CLAUDE.md` on 2026-09-06 at the owner's call.
  The constitution states the rules; the runbook holds the playbooks; neither repeats the
  other, and `scripts/guards/doc-navigation.sh` checks the headings AND the pointers between
  them, since guarding only the heading is how a relocation becomes a silent repeal.
  **Shipped AMH scripts are never edited locally** — a local edit turns every future
  upgrade from a copy into a silent merge, so changes go to `amh.conf`,
  `scripts/guards/*.sh` or `scripts/verify.sh`. The install rail keeps its
  **`BORROWED_DEP_CHANGE=1` opt-out** "in its narrow and well-defined scope" — narrow is
  load-bearing, the prefix exempts only the segment it prefixes, pinned by
  `install-guard.sh --self-test`. **`scripts/redact.sh` is the secret scan, not an output
  filter**: no output-rewriting hook exists, so piping stays manual.
- **Process, settled 2026-07** (owner): `docs/BACKLOG.md` stays the forward backlog, not
  archived; `docs/LEDGER.md` is append-only permanent memory and durable facts go there,
  never into STATE; fresh-context review is the one subagent exception (D-004) and never
  holds the checkpoint (D-012); merge mode is branch-per-change with branches cut from
  `main` (PR #215's blob was a one-time exception, not precedent — D-014);
  eslint-plugin-react-hooks v7's new rules stay off (~34 findings, several effect-timing
  sensitive — a unit, not a dep-bump side effect).
- **Product invariants**: **no backend of this project's own** — all state in the browser,
  keys straight from browser to provider, a user's own BYOB proxy is theirs
  (`THREAT_MODEL.md`); **saves & chronicles are local plaintext** (2026-07-16, `48712bd`)
  — story state, not secrets; only API keys are encrypted at rest.

## Changelog

One line per shipped change or completed unit (newest first). Detail lives in git; the
durable lessons live in `docs/LEDGER.md`.

- 2026-12-04 — **Reasoning budgets (D-032):** Gemini 2.5+ and OpenAI reasoning models get
  thinking headroom on every cap and a light-thinking hint on prose calls, inline `<think>`
  blocks are stripped, and a capped narration stream now offers Continue. Glue review: 5
  findings plus a pre-existing stall bug (a stalled stream returned as finished), all fixed
  with tests (D-033).
- 2026-11-05 → 12-04 — catalogue refreshes (`check-models` candidates newest first, NEWER
  never capped), Gemini 4 Neon/Hydrogen, Dependabot monthly and fully grouped.
- 2026-09-05 → 09-12 — AMH 4.2.0 → 14.0.0 and its owner review (D-021…D-029), the
  `docs/RUNBOOK.md` split and its rule review (D-030), the G1–G5 in-game memory track
  (D-018…D-020), the load-save/abort race, two CodeQL test-code fixes, Vitest 5.
- 2026-07-18 → 08-30 — harness v1.8 → AMH v4.2.0 (D-008…D-016), catalogue refreshes, the
  `@eslint/js` 10 fallout, Gemini `temperature` omitted for 3.5+ (D-001).
