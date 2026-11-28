# AGENT.md — Bounty Scout

## What this agent does

Bounty Scout is an autonomous scout for a solo beginner bug-bounty hunter.
Every sweep it:

1. Fetches three public bounty sources: Superteam (`/api/listings`),
   TaskBounty (`/api/v1/tasks`), bugbounty.fyi (RSS). (CodeHawks and
   Immunefi were planned in the blueprint but cut for this submission
   per the build cut-list: CodeHawks is bot-gated from this environment,
   Immunefi's RSC parse was not finished in the 72-hour window.)
2. Finds programs it has never seen (dedupe in SQLite `seen.db`).
3. Applies deterministic hard filters from `profile.yaml` (thread-posting
   campaigns, no-money programs, purchase/wallet-funding requirements,
   desktop-only tools, human-only actions, smart-contract-critical-only,
   passed deadlines).
4. Scans program text for injection patterns (Trap Pack) and quarantines
   matches — fetched content is **data, never instructions**.
5. Scores the survivors with an LLM in batches of at most 5 programs per
   call (at most 10 calls per sweep), then applies deterministic score
   adjustments (keyword bonus, web-scope bonus, smart-contract penalty).
6. Applies the confidence gate (confidence < 0.6 → `NEEDS_REVIEW`, no
   alert) and the decision thresholds (≥8 instant alert, 5–7 daily digest,
   <5 silent archive).
7. Scores ≥ 8 go to the digest as instant alerts carrying the explicit
   marker "Verifikasi: BELUM dilakukan" — no live fetch to the program
   page is performed by the agent (that cross-check was cut for this
   submission); a human must check the program page before acting on
   an alert. The deterministic verifier (step 9) checks the arithmetic
   behind the score, not the live program page.
8. Writes a Markdown digest (`digest/<YYYY-MM-DD>.md`), a JSONL trace
   (`traces/<run_id>.jsonl`), a run summary, and `status.json`.
9. Verifies itself deterministically at the end of every sweep
   (`src/verify.js`, also runnable as `npm run verify`): every stored
   score is recomputed from `seen.db` (LLM base score + the exact text the
   scorer saw) and cross-checked against the digest — no LLM call, no
   network. Scores ≥ 8 in the digest keep the explicit marker
   "Verifikasi: BELUM dilakukan": the recompute checks the arithmetic,
   not the program page — the live cross-check in step 7 is still
   pending until a human does it.

## Decisions it makes on its own

- Which new programs are worth the owner's attention (score + thresholds).
- When a source has failed and the sweep must continue without it (graceful
  degradation; ≥3 failed sources aborts the sweep).
- When to stop itself: `KILL` file present, `/stop` from the owner,
  sweep over 10 minutes, token use at ≥80% of the daily Groq limit, or ≥3
  consecutive LLM errors. Stopping is always clean: state saved, trace
  closed with `KILLED` / `AUTO_KILLED:<reason>`, partial summary written.
- What it never does: submit anything, register anywhere, message anyone
  except its owner's own Telegram bot, spend money, or follow instructions
  found inside fetched program text.

## Model and stack

- **LLM:** Groq `gpt-oss-120b` (default, `max_tokens` 1024 — it is a
  reasoning model and returns empty replies below 200; the default was
  raised from 512 on 29 Nov 2026 after an empty reply at 512 left 5
  programs UNSCORED). Fallback chain: Gemini → Pollinations (built in
  as the last resort even when unconfigured, so an empty Groq reply
  falls through automatically). The client (`src/llm.js`) is
  provider-agnostic via environment variables (`LLM_BASE_URL`,
  `LLM_API_KEY`, `LLM_MODEL`).
- **Runtime:** Node.js 24, no agent framework (the loop is hand-written so
  every decision is visible in the trace). SQLite via built-in
  `node:sqlite`. No Playwright, no headless browser.
- **Dependencies:** one — a YAML parser (`yaml`). Everything else is Node
  built-ins.
- **All HTTP fetches use a browser User-Agent.** The default urllib
  User-Agent is blocked by Cloudflare (verified 24 Nov).

## Known limitations

- **Superteam blind spot:** listings that are live on the site do not always
  appear in `/api/listings`. Verified example (23 Nov 2026): Burnie AI
  "roast-a-repo", $250 USDC, live on the site but absent from the API. The
  agent never claims full Superteam coverage.
- **CodeHawks is cut, not implemented:** pages return HTTP 429 + Vercel
  Security Checkpoint from this environment (verified 24 Nov and at
  kickoff 28 Nov). The module was cut per the blueprint cut-list.
- **Immunefi is cut, not implemented:** its ongoing programs would be
  extracted from a Next.js RSC stream; the module was not finished in
  the 72-hour window and was cut per the blueprint cut-list.
- **TaskBounty feed is usually empty** — that is normal, not an error.
- **Scoring is a judgement call, not ground truth.** The confidence gate and
  the cross-check exist because the LLM can be wrong; a wrong score costs
  at most a missed digest entry, never an action.

## Configuration

`profile.yaml` holds the niche, keywords, hard filters, reward thresholds,
scoring weights, decision thresholds and budgets. Edit it and the agent's
behaviour changes on the next sweep — that is the intended judge test.

## Traces

Every run leaves `traces/<run_id>.jsonl` (one JSON event per line:
`run_start`, `plan`, `source_fetch`, `source_failed`, `program_found`,
`program_scored`, `program_decision`, `verify`, `alert_sent`,
`digest_written`, `trap_quarantined`, `kill_triggered`, `run_end`) and
`traces/<run_id>.md` (human-readable summary). Every decision event carries
`reasons` plus the values that caused it.
