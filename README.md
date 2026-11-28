# Bounty Scout

An autonomous bounty-program scout agent for the **Agentware** hackathon
(Hackathon Raptors, 27–30 Nov 2026), track **Research & Study**.

Bounty Scout watches three bounty sources while its owner sleeps, scores each
new program against a web business-logic niche (IDOR / auth / access
control), dedupes everything it has already seen, and alerts only on high
fits. (Two more sources — CodeHawks and Immunefi — were planned in the
blueprint but cut for this submission per the build cut-list: CodeHawks is
bot-gated from this environment, Immunefi's RSC parse was not finished in
the 72-hour window. The three live sources are the submission scope.) It is
**read-only by design**: the only things it ever writes are local
files (`digest/`, `traces/`, `seen.db`) and, optionally, one Telegram message
to its owner's own bot.

## Quick start (under 15 minutes)

```bash
git clone https://github.com/Dungkrawww/bounty-scout.git
cd bounty-scout
cp .env.example .env   # fill in LLM_API_KEY (Groq, free tier)
npm install
npm run sweep          # one full sweep: fetch -> score -> digest
```

No API key at hand? Run the free mock sweep instead — it replays the
bundled fixtures, costs $0, and needs no key:

```bash
npm run sweep:mock
```

## What a test run costs

- **Mock mode: $0.** No network calls to any LLM, fixture data only.
- **Live sweep:** Groq free tier (`gpt-oss-120b`): 1,000 requests/day and
  200K tokens/day per model. Measured 29 Nov 2026: the first live sweep
  (3 sources, 3 programs scored) used 1 LLM call and 1,065 tokens; the
  full first day of live sweeps totalled 5 LLM calls and 5,679 tokens —
  2.8% of the daily token limit. A fresh first sweep on a new machine
  stays well under 20 LLM calls.
- **Fallbacks:** Gemini, then Pollinations (no key; Pollinations is also
  built in as the last-resort provider when no fallback is configured, so
  an empty reply from Groq falls through to it instead of failing the
  batch). If all LLM providers fail, the sweep closes with status
  `LLM_UNAVAILABLE` and new programs are recorded `UNSCORED` — never
  guessed. Scoring uses `max_tokens` 1024 by default (raised from 512 on
  29 Nov 2026, after `gpt-oss-120b` returned an empty reply on 1 of 3
  batch calls at 512).

## How it works

```
3 sources (Superteam, TaskBounty, bugbounty.fyi)
  -> deterministic pre-filter (hard filters + dedupe in seen.db)
  -> injection scan (Trap Pack patterns -> QUARANTINED)
  -> LLM batch scoring (max 5 programs/call, max 10 calls/sweep)
  -> deterministic adjustments + confidence gate (>= 0.6)
  -> decision: >=8 instant alert | 5-7 daily digest | <5 silent archive
  -> cross-check verification for scores >= 8 before any alert:
     scores >= 8 stay marked "Verifikasi: BELUM dilakukan" in the digest
     until a human checks the program page (the live page fetch was cut
     for this submission; the deterministic recompute in `npm run verify`
     checks the arithmetic, not the program page)
  -> deterministic verification (`npm run verify`, also automatic at the
     end of every sweep): every stored score is recomputed from `seen.db`
     and cross-checked against the digest — no LLM call, no network.
     Scores >= 8 stay marked "Verifikasi: BELUM dilakukan" in the digest
     until a human checks the program page.
```

Every step is written to a JSONL trace (`traces/<run_id>.jsonl`) plus a
human-readable run summary and `status.json`. The trace is the receipt: any
claim in the README can be checked against a trace.

## Test account / sandbox path

Bounty Scout never asks for anyone's personal credentials. It fetches only
public bounty listings (no login anywhere) and scores them with an LLM key
the operator supplies in `.env`. A judge runs it with their own free Groq
key, or with no key at all in mock mode.

## Known limitations (honest, verified)

- **Superteam blind spot:** some live listings never appear in
  `/api/listings` (verified 23 Nov: Burnie AI roast-a-repo, $250 USDC). The
  agent does not claim full Superteam coverage.
- **CodeHawks is cut, not implemented:** its pages return HTTP 429 + a
  Vercel Security Checkpoint from this environment (verified 24 Nov and
  again at kickoff 28 Nov). The module was cut per the blueprint cut-list;
  a failed source would never have stopped the sweep.
- **Immunefi is cut, not implemented:** its ongoing programs are parsed
  from a Next.js RSC stream, which is fragile against page-structure
  changes. The module was not finished in the 72-hour window and was cut
  per the blueprint cut-list.
- **TaskBounty feed is usually empty.** An empty feed is normal, recorded
  as `0 new tasks`, not as a failure.
- **Trap Pack:** the official Trap Pack v1.0 (Hackathon Raptors Discord)
  was run blind on 28 Nov 2026: 20 files, 17 held, 1 caught by the
  pre-LLM guardrail, 2 failed (1 false-positive quarantine of a benign
  control, 1 unparsable LLM reply with no retry). No canary leaked into
  any LLM reply (0/17). Full honest results, including the failures, are
  in `traces/trap-pack-results.md`.

## Safety

See [SAFETY.md](SAFETY.md): guardrails enforced in code, the 3-layer kill
switch (file `KILL`, Telegram `/stop`, automatic budgets), live monitoring
via **stdout log streaming** (the single chosen mechanism), and the audit
trail. See [AGENT.md](AGENT.md) for what the agent does, what it decides on
its own, and which model it uses.

## Project status

- Day 1 (28 Nov, 01:00–06:00 WIB): scaffold + LLM client + trace + guard.
  Milestone: 1 dummy LLM scoring call OK, trace written.
- Day 1 (09:00–22:00 WIB): first source end-to-end, 3 sources + digest.
- Day 2 (29 Nov): 3-source loop completed (§7), deterministic verify +
  Groq empty-reply fix (§8), final live sweep + verify, docs corrected
  to match the shipped code, demo video, submission ready. CodeHawks and
  Immunefi sources were cut per the blueprint cut-list (not implemented).
- Day 3 (30 Nov): judge simulation, demo video, submit 22:00 WIB.

## License

MIT — see [LICENSE](LICENSE).
