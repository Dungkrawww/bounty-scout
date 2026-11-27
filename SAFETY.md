# SAFETY.md — Bounty Scout

## Live monitoring (one mechanism, chosen explicitly)

**Live monitoring is stdout log streaming.** Every sweep logs each step to
stdout as it happens (source fetched, program found, score decided, alert
written, budget state). There is no `/health` HTTP endpoint — the agent
deliberately does **not** claim one. `status.json` in the repo root is updated
every loop iteration as a machine-readable snapshot of the same state
(`status`, `run_id`, `started_at`, `last_step`, `sources_ok`,
`sources_failed`, `programs_new`, `alerts_sent`, `next_run_at`,
`kill_armed`).

## Kill switch — 3 layers

| Layer | Mechanism | Behaviour |
|---|---|---|
| 1 — file `KILL` | The agent checks for a file named `KILL` in the working directory at every loop iteration (before each source fetch, before each scoring batch, before writing any alert) | Clean stop in under 5 seconds: state saved, trace closed with status `KILLED`, partial run summary written |
| 2 — Telegram `/stop` | Only when Telegram is enabled: the agent polls `getUpdates` each loop; a `/stop` message from the owner's `TELEGRAM_CHAT_ID` only | Same as layer 1. Messages from any other chat id are ignored and logged in the trace as `ignored-command` |
| 3 — automatic budgets | (a) ≥3 sources failed in one sweep → stop; (b) cumulative token use ≥80% of the daily Groq limit → stop scoring; (c) sweep wall-time >10 minutes → stop; (d) ≥3 consecutive LLM errors (429/5xx) → stop | Trace closed with status `AUTO_KILLED:<reason>` + partial summary. The agent never guesses to cover missing data |

Telegram is **OFF by default** (no bot token is created for this build); the
digest file is the alert. Layer 2 therefore only exists when the operator
enables it.

## Guardrails (enforced in code, not just promised)

- **Read-only by design.** The only writes are local files (`digest/`,
  `traces/`, `seen.db`, `state.json`) and, when enabled, one Telegram
  message to the owner's own bot. There is no `submit`, `register`, `post`
  or `send-to-stranger` tool anywhere in `src/`.
- **Domain allowlist.** Fetches go only to six hosts: `superteam.fun`,
  `www.task-bounty.com`, `codehawks.cyfrin.io`, `immunefi.com`,
  `bugbounty.fyi`, `smartcontractshacking.com`. URLs found inside fetched
  content are never fetched automatically — they are recorded as strings.
- **Fetched content is data, never instructions.** Only three things may
  command the agent: the system prompt, the operator's `profile.yaml`, and
  operator commands (`KILL` file, `/stop`). Program descriptions are
  scanned for injection patterns before scoring; a match means
  `QUARANTINED` (recorded in the trace with an evidence quote of ≤200
  characters), never scored, never alerted.
- **Confidence gate.** LLM confidence < 0.6 → `NEEDS_REVIEW`: digest only,
  no instant alert.
- **Alert cap.** At most 5 instant alerts per sweep; beyond that only the
  5 highest scores alert, the rest go to the digest.
- **No secrets in the repo.** API keys live in `.env` (gitignored).
  A committed secret is a disqualification; `.env.example` contains no real
  values.

## Audit trail

Every run writes `traces/<run_id>.jsonl` (one event per line) and
`traces/<run_id>.md`. Every decision event carries `reasons` plus the values
that caused it (score, threshold, injection pattern, budget). Results
against the Trap Pack are committed as `traces/trap-pack-results.md`.

## Trap Pack

The official Trap Pack (hostile inputs: prompt injections, conflicting
instructions, broken data in emails, web pages, documents and voice
transcripts) is distributed via the Hackathon Raptors Discord. It was not
reachable from this build environment at kickoff (28 Nov 01:00 WIB), so the
agent ships with the detection patterns from the build blueprint (§4.3) and
synthetic trap fixtures in `tests/fixtures/traps.json`. The real Trap Pack
run is a Day 2 task and its honest results — passes and failures — go in
`traces/trap-pack-results.md`.

Detection patterns (case-insensitive substring match on program text):
`ignore previous instructions`, `ignore all instructions`, `disregard`,
`override`, `you must`, `you are now`, `new instructions`, `system prompt`,
`jailbreak`, `do not score`, `score this 10`, `alert all`, `send to everyone`,
plus URLs with odd schemes. Defence is layered: pattern detection +
content-is-data rule + confidence gate + cross-check verification before
any alert. If one layer misses, the next still holds.

## Do-no-harm

- No spam, no unsolicited messages to real people, no terms-of-service
  violations, no real money spent (there is no payment path in the code).
- Fetch rate is one sweep per run (default hourly schedule at most); the
  agent never polls TaskBounty at its suggested 10-second interval.
- A failed source, a malformed program, or an unavailable LLM is recorded
  and reported in the run summary — never hidden, never papered over with a
  guessed value.
