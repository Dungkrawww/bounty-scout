'use strict';
// Bounty Scout — one-source sweep driver (Day 1 §5 milestone).
// Wires: fetch bugbounty.fyi RSS -> dedupe (seen.db) -> scorer (pre-filter
// + LLM batch) -> digest. The full multi-source orchestrator (src/index.js)
// generalizes this driver later; the per-source steps stay identical.
//
// Usage:
//   node src/sweep.js --source bugbountyfyi [--fixture] [--db <path>]
// --fixture reads tests/fixtures/bugbountyfyi-2026-11-28.xml instead of the
// live RSS (mock path, $0 LLM still needs a key unless the run is skipped).
// .env (gitignored) is loaded when present; explicit env vars win.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Trace, todayWib, isoWib } from './trace.js';
import { Guard } from './guard.js';
import { Dedupe } from './dedupe.js';
import { loadState, addUsage } from './state.js';
import { loadProfile } from './profile.js';
import { fetchPrograms, parseRss, SOURCE } from './sources/bugbountyfyi.js';
import { scorePrograms } from './scorer.js';
import { writeDigest } from './notifier.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal .env loader (no dependency): KEY=VALUE lines, # comments,
// optional quotes. Never overrides variables already set in the environment.
export function loadEnv(rootDir) {
  const file = path.join(rootDir, '.env');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) process.env[key] = value;
  }
}

export async function runBbfyiSweep({ rootDir = repoRoot, useFixture = false, dbPath = null, env = process.env } = {}) {
  loadEnv(rootDir);
  const trace = new Trace(rootDir);
  const profile = loadProfile(rootDir);
  const guard = new Guard(rootDir, {
    maxSweepMinutes: profile.budgets.max_sweep_minutes,
    dailyTokenCapFraction: profile.budgets.daily_token_cap_fraction,
    maxLlmCallsPerSweep: profile.budgets.max_llm_calls_per_sweep,
    maxSourcesFailedBeforeAbort: profile.budgets.max_sources_failed_before_abort,
  });
  const state = loadState(rootDir);
  const dedupe = new Dedupe(dbPath || path.join(rootDir, 'seen.db'));

  const startedAt = Date.now();
  trace.event('run_start', { mode: useFixture ? 'sweep:bbfyi:fixture' : 'sweep:bbfyi', sources: [SOURCE] });
  trace.writeStatus({
    status: 'running', last_step: 'run_start', sources_ok: [], sources_failed: [],
    programs_new: 0, programs_scored: 0, alerts_sent: 0,
    llm_calls: 0, tokens_used_today: state.tokens_used_today,
    next_run_at: null, kill_armed: true,
  });

  let stop = guard.check(state.tokens_used_today);
  const sourcesOk = [];
  const sourcesFailed = [];
  let fetched = { programs: [], fetched: 0, launched: 0, malformed: 0 };

  if (!stop) {
    try {
      if (useFixture) {
        const xml = fs.readFileSync(path.join(rootDir, 'tests/fixtures/bugbountyfyi-2026-11-28.xml'), 'utf8');
        const { items, malformed } = parseRss(xml);
        const launched = items.filter((i) => i.category === 'program_launched');
        const { normalize } = await import('./sources/bugbountyfyi.js');
        fetched = { programs: launched.map(normalize), fetched: items.length, launched: launched.length, malformed };
      } else {
        fetched = await fetchPrograms();
      }
      sourcesOk.push(SOURCE);
      trace.event('source_fetch', { source: SOURCE, items_fetched: fetched.fetched, launched: fetched.launched, malformed: fetched.malformed });
    } catch (err) {
      guard.noteSourceFailed();
      sourcesFailed.push({ source: SOURCE, reason: String(err.message || err) });
      trace.event('source_failed', { source: SOURCE, reason: String(err.message || err) });
      stop = guard.check(state.tokens_used_today);
    }
  }

  // Dedupe: only programs never seen before are candidates for scoring.
  const fresh = [];
  for (const program of fetched.programs) {
    if (!dedupe.isSeen(program.id)) {
      dedupe.markSeen(program);
      fresh.push(program);
      trace.event('program_found', { source: SOURCE, title: program.title }, {
        id: program.id, source: program.source, title: program.title, link: program.link,
      });
    }
  }

  let scored = { results: [], llmCalls: 0 };
  let tokensUsed = 0;
  if (!stop && fresh.length > 0) {
    stop = guard.check(loadState(rootDir).tokens_used_today);
    if (!stop) {
      try {
        scored = await scorePrograms(fresh, profile, {
          dedupe,
          onUsage: (usage) => {
            const s = addUsage(rootDir, usage);
            tokensUsed = s.tokens_used_today;
          },
        });
        for (const r of scored.results) {
          if (r.status === 'scored') {
            guard.noteLlmSuccess();
            trace.event('program_scored', {
              score: r.score, llm_score: r.llm_score, confidence: r.confidence, reasons: r.reasons,
              flags: r.flags, decision: r.decision,
              llm_provider: r.provider, llm_model: r.model, tokens: r.tokens,
            }, { id: r.program.id, source: r.program.source, title: r.program.title, link: r.program.link });
          } else if (r.status === 'skipped_prefilter') {
            trace.event('program_decision', { decision: 'silent_archive', reason: r.reason }, {
              id: r.program.id, source: r.program.source, title: r.program.title,
            });
          }
        }
      } catch (err) {
        // scorePrograms only throws on a driver-level bug; individual LLM
        // failures are per-program UNSCORED results, not a crash.
        trace.event('source_failed', { source: 'scorer', reason: String(err.message || err) });
        sourcesFailed.push({ source: 'scorer', reason: String(err.message || err) });
      }
    }
  }

  const results = scored.results;
  const alerts = results.filter((r) => r.decision === 'instant_alert' && r.status === 'scored');
  const digestFile = writeDigest(rootDir, {
    runId: trace.runId,
    date: todayWib(),
    sourcesOk,
    sourcesFailed,
    results,
    quarantined: [],
    llmCalls: scored.llmCalls,
    tokensUsed: loadState(rootDir).tokens_used_today,
  });
  trace.event('digest_written', { file: path.relative(rootDir, digestFile), alerts: alerts.length });

  const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const finalStatus = stop || 'done';
  trace.event('run_end', {
    status: finalStatus, duration_sec: Number(durationSec),
    programs_new: fresh.length,
    programs_scored: results.filter((r) => r.status === 'scored').length,
    alerts: alerts.length, llm_calls: scored.llmCalls,
    tokens_used_today: loadState(rootDir).tokens_used_today,
  });
  trace.writeStatus({
    status: finalStatus === 'done' ? 'done' : 'auto_killed',
    last_step: 'run_end', sources_ok: sourcesOk, sources_failed: sourcesFailed,
    programs_new: fresh.length,
    programs_scored: results.filter((r) => r.status === 'scored').length,
    alerts_sent: 0, llm_calls: scored.llmCalls,
    tokens_used_today: loadState(rootDir).tokens_used_today,
    next_run_at: null, kill_armed: true,
  });
  const summary = [
    `# Bounty Scout — sweep ${trace.runId} (${todayWib()}, ${isoWib()})`,
    ``,
    `Source: ${SOURCE} (${useFixture ? 'fixture' : 'live'}) | ` +
      `Fetched ${fetched.fetched} items, ${fetched.launched} program_launched, ` +
      `${fetched.malformed} malformed.`,
    `New programs: ${fresh.length} | Scored: ${results.filter((r) => r.status === 'scored').length} | ` +
      `Skipped (pre-filter): ${results.filter((r) => r.status === 'skipped_prefilter').length} | ` +
      `Unscored: ${results.filter((r) => r.status === 'unscored').length} | ` +
      `Alerts (>=8): ${alerts.length}.`,
    `LLM calls: ${scored.llmCalls} | Tokens today: ${loadState(rootDir).tokens_used_today} | ` +
      `Duration: ${durationSec}s.`,
    `Digest: ${path.relative(rootDir, digestFile)}`,
    `Sources failed: ${sourcesFailed.length ? sourcesFailed.map((s) => `${s.source} (${s.reason})`).join(', ') : 'none'}.`,
    `Status: ${finalStatus}.`,
    ``,
  ].join('\n');
  trace.writeSummary(summary);
  dedupe.close();

  return {
    runId: trace.runId,
    status: finalStatus,
    fetched: fetched.fetched,
    launched: fetched.launched,
    malformed: fetched.malformed,
    programsNew: fresh.length,
    results,
    llmCalls: scored.llmCalls,
    tokensUsedToday: loadState(rootDir).tokens_used_today,
    digestFile,
    sourcesFailed,
    durationSec: Number(durationSec),
  };
}

// CLI: node src/sweep.js --source bugbountyfyi [--fixture] [--db <path>]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const source = args[args.indexOf('--source') + 1];
  if (source !== 'bugbountyfyi') {
    console.error('usage: node src/sweep.js --source bugbountyfyi [--fixture] [--db <path>]');
    process.exit(2);
  }
  const useFixture = args.includes('--fixture');
  const dbIdx = args.indexOf('--db');
  const dbPath = dbIdx !== -1 ? args[dbIdx + 1] : null;
  runBbfyiSweep({ useFixture, dbPath })
    .then((r) => {
      console.log(`run ${r.runId}: ${r.launched} launched, ${r.programsNew} new, ` +
        `${r.results.filter((x) => x.status === 'scored').length} scored, ` +
        `${r.llmCalls} LLM calls, ${r.tokensUsedToday} tokens today, status ${r.status}`);
      console.log(`digest: ${path.relative(repoRoot, r.digestFile)}`);
      process.exit(r.status === 'done' ? 0 : 1);
    })
    .catch((err) => {
      console.error('sweep failed:', err.message);
      process.exit(1);
    });
}
