# Bounty Scout

An autonomous bounty-program scout agent for the **Agentware** hackathon
(Hackathon Raptors, 27–30 Nov 2026), track **Research & Study**.

Bounty Scout watches five bounty sources while its owner sleeps, scores each
new program against a web business-logic niche (IDOR / auth / access
control), dedupes everything it has already seen, and alerts only on high
fits. It is **read-only by design**: the only things it ever writes are local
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
  200K tokens/day per model. One dummy scoring call during the Day 1 build
  used 636 tokens total (487 prompt + 148 completion, incl. reasoning).
  A full first sweep is measured on Day 2 — target: under 20 LLM calls.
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
5 sources (Superteam, TaskBounty, CodeHawks, Immunefi, bugbounty.fyi)
  -> deterministic pre-filter (hard filters + dedupe in seen.db)
  -> injection scan (Trap Pack patterns -> QUARANTINED)
  -> LLM batch scoring (max 5 programs/call, max 10 calls/sweep)
  -> deterministic adjustments + confidence gate (>= 0.6)
  -> decision: >=8 instant alert | 5-7 daily digest | <5 silent archive
  -> cross-check verification for scores >= 8 before any alert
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
- **CodeHawks is best-effort:** its pages return HTTP 429 + a Vercel
  Security Checkpoint from this environment (verified 24 Nov and again at
  kickoff 28 Nov). A failed source never stops the sweep.
- **Immunefi ongoing programs** are parsed from a Next.js RSC stream, which
  is fragile against page-structure changes. Parse failure is recorded as
  `source FAILED`, not hidden.
- **TaskBounty feed is usually empty.** An empty feed is normal, recorded
  as `0 new tasks`, not as a failure.
- **Trap Pack:** the official Trap Pack is distributed via the Hackathon
  Raptors Discord and was not reachable from this build environment at
  kickoff. The agent ships with the blueprint's §4.3 detection patterns and
  synthetic trap fixtures; results against the real Trap Pack are committed
  to `traces/trap-pack-results.md` on Day 2.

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
- Day 2 (29 Nov): full 5-source loop, Trap Pack run, reliability tests.
- Day 3 (30 Nov): hardening, judge simulation, demo video, submit 22:00 WIB.

## License

MIT — see [LICENSE](LICENSE).
