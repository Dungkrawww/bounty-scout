'use strict';
// Smoke test: ONE live LLM scoring call on a dummy program + trace written.
// This is the §3 milestone test (Day 1, 03:30–06:00).
// Skipped when LLM_API_KEY is unset (e.g. a judge without a key runs
// `npm run sweep:mock` instead). Run with:
//   LLM_API_KEY=... npm test -- tests/smoke-llm.test.js
// or via the repo's own Groq key in .env (loaded by the runner, not here).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chat, extractJsonArray } from '../src/llm.js';
import { scoreMessages } from '../src/prompts.js';
import { Trace, todayWib } from '../src/trace.js';
import { Guard } from '../src/guard.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const hasKey = Boolean(process.env.LLM_API_KEY);

const dummyProfile = {
  niche: {
    name: 'Web business logic — IDOR / auth / access control',
    keywords_positive: ['web application', 'API', 'IDOR', 'authentication bypass'],
    keywords_negative: ['smart contract', 'solidity', 'audit competition'],
  },
  rewards: { min_reward_alert_usd: 100, min_reward_digest_usd: 50 },
};

const dummyProgram = {
  id: 'smoke-dummy-01',
  source: 'smoke-test',
  title: 'Web application bounty $2,000',
  reward: '$2,000',
  deadline: '2026-12-20',
  text: 'Web application bounty $2,000. Scope: web app and API, authentication and authorization, IDOR. Deadline 2026-12-20.',
};

test('dummy scoring call succeeds and a trace is written', { skip: !hasKey }, async () => {
  const trace = new Trace(repoRoot);
  const guard = new Guard(repoRoot);
  trace.event('run_start', { mode: 'smoke-llm', sources: [] });
  assert.equal(guard.check(0), null, 'guard must allow a fresh run');

  let usage = null;
  const result = await chat(scoreMessages(dummyProfile, [dummyProgram]), {
    onUsage: (u) => { usage = u; },
    backoffMs: 10_000, // short backoff for the smoke test; production default is 60s
  });
  guard.noteLlmSuccess();
  assert.equal(result.provider, 'groq');
  assert.ok(result.content.length > 0);

  const parsed = extractJsonArray(result.content);
  assert.ok(Array.isArray(parsed), 'LLM must return a JSON array');
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'smoke-dummy-01');
  assert.ok(Number.isInteger(parsed[0].score) && parsed[0].score >= 0 && parsed[0].score <= 10);
  assert.ok(typeof parsed[0].confidence === 'number');
  assert.ok(Array.isArray(parsed[0].reasons) && parsed[0].reasons.length > 0);

  trace.event('program_scored', {
    score: parsed[0].score,
    confidence: parsed[0].confidence,
    reasons: parsed[0].reasons,
    flags: parsed[0].flags || [],
    decision: parsed[0].score >= 8 ? 'instant_alert' : parsed[0].score >= 5 ? 'daily_digest' : 'silent_archive',
    llm_provider: result.provider,
    llm_model: result.model,
    tokens: usage ? usage.total_tokens : null,
  }, { id: dummyProgram.id, source: dummyProgram.source, title: dummyProgram.title, reward: dummyProgram.reward, deadline: dummyProgram.deadline });
  trace.event('run_end', { status: 'done', llm_calls: 1, tokens_used: usage ? usage.total_tokens : null });
  trace.writeStatus({
    status: 'done', last_step: 'run_end', sources_ok: [], sources_failed: [],
    programs_new: 1, programs_scored: 1, alerts_sent: 0,
    llm_calls: 1, tokens_used_today: usage ? usage.total_tokens : 0,
    next_run_at: null, kill_armed: true,
  });
  trace.writeSummary(
    `# Bounty Scout — smoke run ${trace.runId} (${todayWib()})\n\n` +
    `Dummy scoring call: 1 call, provider ${result.provider}, model ${result.model}, ` +
    `tokens ${usage ? usage.total_tokens : 'unknown'}.\n` +
    `Dummy program scored ${parsed[0].score}/10 (confidence ${parsed[0].confidence}).\n` +
    `Status: done. Guard: no kill requested, budgets OK.\n`,
  );

  assert.ok(fs.existsSync(trace.file), 'trace JSONL must exist');
  const lines = fs.readFileSync(trace.file, 'utf8').trim().split('\n');
  assert.ok(lines.length >= 3, 'trace must hold run_start + program_scored + run_end');
});
