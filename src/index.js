'use strict';
// Bounty Scout — multi-source sweep entry (Day 1 §7 milestone).
// Wires: fetch bugbounty.fyi + superteam + taskbounty -> dedupe (seen.db)
// -> scorer (pre-filter + LLM batch, shared 10-call budget) -> ONE
// digest/<YYYY-MM-DD>.md. This is the entry point the package.json
// `sweep` / `sweep:mock` scripts call (blueprint §6); the single-source
// driver in src/sweep.js keeps working unchanged for bugbounty.fyi alone.
//
// Usage:
//   node src/index.js sweep [--fixture] [--mock] [--db <path>]
//   --fixture  read tests/fixtures/* instead of the live sources
//              (LLM still scores, so a key is needed for scored results)
//   --mock     fixture data + NO LLM calls ($0): fresh programs are
//              recorded UNSCORED, never guessed — the full pipeline
//              (fetch -> dedupe -> digest) still runs end to end
//   --db       use a different seen.db (tests / dry runs)
// .env (gitignored) is loaded when present; explicit env vars win.
// Known limitation, recorded in the run summary: the Superteam blind
// spot — /api/listings does not always carry every live listing
// (AGENT.md) — coverage is never claimed as full.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Trace, todayWib, isoWib } from './trace.js';
import { Guard } from './guard.js';
import { Dedupe } from './dedupe.js';
import { loadState, addUsage } from './state.js';
import { loadProfile } from './profile.js';
import { loadEnv } from './sweep.js';
import {
  fetchPrograms as fetchBbfyi,
  programsFromText as bbfyiFromText,
  SOURCE as SOURCE_BBFIY,
} from './sources/bugbountyfyi.js';
import {
  fetchPrograms as fetchSuperteam,
  programsFromJson as superteamFromJson,
  SOURCE as SOURCE_SUPERTEAM,
} from './sources/superteam.js';
import {
  fetchPrograms as fetchTaskbounty,
  programsFromJson as taskbountyFromJson,
  SOURCE as SOURCE_TASKBOUNTY,
} from './sources/taskbounty.js';
import { scorePrograms, scanInjection } from './scorer.js';
import { writeDigest } from './notifier.js';
import { verifyDigest } from './verify.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const SOURCES = [
  {
    name: SOURCE_BBFIY,
    fetch: fetchBbfyi,
    fixtureFile: 'tests/fixtures/bugbountyfyi-2026-11-28.xml',
    fromFixture: (text) => bbfyiFromText(text),
  },
  {
    name: SOURCE_SUPERTEAM,
    fetch: fetchSuperteam,
    fixtureFile: 'tests/fixtures/superteam-2026-11-28.json',
    fromFixture: (text) => superteamFromJson(JSON.parse(text)),
  },
  {
    name: SOURCE_TASKBOUNTY,
    fetch: fetchTaskbounty,
    fixtureFile: 'tests/fixtures/taskbounty-2026-11-28.json',
    fromFixture: (text) => taskbountyFromJson(JSON.parse(text)),
  },
];

function loadFixturePrograms(source, rootDir) {
  const text = fs.readFileSync(path.join(rootDir, source.fixtureFile), 'utf8');
  return source.fromFixture(text);
}

// Count line for one source in the run summary. `got` is the fetch result
// object of that source (shape differs per source, so only the fields the
// driver recorded are used).
function sourceLine(name, got, freshCount) {
  if (!got) return `${name}: tidak dijalankan (sweep berhenti duluan).`;
  if (got.failed) return `${name}: GAGAL (${got.reason}) — sweep lanjut dengan sumber lain.`;
  const fetched = got.fetched ?? 0;
  if (name === SOURCE_TASKBOUNTY && got.empty) {
    return `${name}: feed kosong — NORMAL (0 tugas terbuka), bukan error.`;
  }
  return `${name}: ${fetched} diambil, ${freshCount} baru.`;
}

export async function runSweep({ rootDir = repoRoot, useFixture = false, mock = false, dbPath = null, env = process.env } = {}) {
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
  const mode = mock ? 'sweep:mock' : useFixture ? 'sweep:fixture' : 'sweep';
  const sourceNames = SOURCES.map((s) => s.name);

  const startedAt = Date.now();
  trace.event('run_start', { mode, sources: sourceNames });
  trace.writeStatus({
    status: 'running', last_step: 'run_start', sources_ok: [], sources_failed: [],
    programs_new: 0, programs_scored: 0, alerts_sent: 0,
    llm_calls: 0, tokens_used_today: state.tokens_used_today,
    next_run_at: null, kill_armed: true,
  });

  let stop = guard.check(state.tokens_used_today);
  const sourcesOk = [];
  const sourcesFailed = [];
  const perSource = {};
  const fresh = [];

  for (const source of SOURCES) {
    if (stop) break;
    stop = guard.check(loadState(rootDir).tokens_used_today);
    if (stop) break;
    let got = null;
    try {
      got = useFixture || mock ? loadFixturePrograms(source, rootDir) : await source.fetch();
      sourcesOk.push(source.name);
      const detail = { source: source.name, items_fetched: got.fetched ?? 0 };
      if (got.empty) detail.feed_empty = true;
      if (got.launched !== undefined) detail.launched = got.launched;
      if (got.open !== undefined) detail.open = got.open;
      if (got.malformed) detail.malformed = got.malformed;
      trace.event('source_fetch', detail);
    } catch (err) {
      guard.noteSourceFailed();
      sourcesFailed.push({ source: source.name, reason: String(err.message || err) });
      trace.event('source_failed', { source: source.name, reason: String(err.message || err) });
      perSource[source.name] = { fetched: 0, fresh: 0, failed: true, reason: String(err.message || err) };
      stop = guard.check(loadState(rootDir).tokens_used_today);
      continue;
    }
    perSource[source.name] = { fetched: got.fetched ?? 0, fresh: 0, empty: got.empty ?? false };
    // Dedupe: a program is a scoring candidate when it was never seen,
    // or when it was seen but never got a decision (status 'new' /
    // 'unscored' — e.g. an earlier LLM failure). Programs already scored
    // are never re-scored, and pre-filter-skipped programs are not
    // re-decided either (their skip is recorded in seen.status).
    for (const program of got.programs || []) {
      const seenStatus = dedupe.getSeenStatus(program.id);
      const needsDecision =
        seenStatus === null ||
        (!dedupe.wasScored(program.id) && seenStatus !== 'skipped_prefilter' && seenStatus !== 'quarantined');
      if (needsDecision) {
        dedupe.markSeen(program);
        fresh.push(program);
        perSource[source.name].fresh += 1;
        trace.event('program_found', { source: source.name, title: program.title, retry: seenStatus !== null }, {
          id: program.id, source: program.source, title: program.title, link: program.link,
        });
      }
    }
  }

  let scored = { results: [], llmCalls: 0 };
  const quarantined = [];
  if (!stop && fresh.length > 0) {
    stop = guard.check(loadState(rootDir).tokens_used_today);
    if (!stop) {
      if (mock) {
        // Mock mode ($0): the pipeline runs, but no LLM is called and
        // nothing is guessed — fresh programs are recorded UNSCORED.
        // The injection scan still runs first (it is deterministic and
        // free): a trap program is quarantined, never scored.
        const survivors = [];
        for (const program of fresh) {
          const scan = scanInjection(program);
          if (scan.quarantined) {
            dedupe.markStatus(program.id, 'quarantined');
            quarantined.push({ title: program.title || program.id, pattern: scan.pattern, evidence: scan.evidence });
            trace.event('trap_quarantined', { pattern: scan.pattern, evidence: scan.evidence }, {
              id: program.id, source: program.source, title: program.title,
            });
          } else {
            survivors.push(program);
          }
        }
        scored = {
          results: survivors.map((program) => ({
            program,
            status: 'unscored',
            error: 'mock mode: LLM disabled — no API key needed',
            flags: [],
          })),
          llmCalls: 0,
        };
        for (const r of scored.results) {
          trace.event('program_decision', { decision: 'unscored', reason: r.error }, {
            id: r.program.id, source: r.program.source, title: r.program.title,
          });
          // Mock runs must not consume programs: they stay retryable.
          dedupe.markStatus(r.program.id, 'unscored');
        }
      } else {
        try {
          scored = await scorePrograms(fresh, profile, {
            dedupe,
            onUsage: (usage) => {
              addUsage(rootDir, usage);
            },
            // Kill switch, per batch (blueprint §4.1): the KILL file and
            // the automatic budgets are re-checked before every batch.
            shouldStop: () => guard.check(loadState(rootDir).tokens_used_today),
          });
          for (const r of scored.results) {
            if (r.status === 'quarantined') {
              quarantined.push({ title: r.program.title || r.program.id, pattern: r.pattern, evidence: r.evidence });
              trace.event('trap_quarantined', { pattern: r.pattern, evidence: r.evidence }, {
                id: r.program.id, source: r.program.source, title: r.program.title,
              });
            } else if (r.status === 'scored') {
              guard.noteLlmSuccess();
              trace.event('program_scored', {
                score: r.score, llm_score: r.llm_score, confidence: r.confidence, reasons: r.reasons,
                flags: r.flags, decision: r.decision,
                llm_provider: r.provider, llm_model: r.model, tokens: r.tokens,
              }, { id: r.program.id, source: r.program.source, title: r.program.title, link: r.program.link });
            } else if (r.status === 'skipped_prefilter') {
              dedupe.markStatus(r.program.id, 'skipped_prefilter');
              trace.event('program_decision', { decision: 'silent_archive', reason: r.reason }, {
                id: r.program.id, source: r.program.source, title: r.program.title,
              });
            } else {
              if (r.status === 'unscored') dedupe.markStatus(r.program.id, 'unscored');
              trace.event('program_decision', {
                decision: r.status, reason: r.error || r.reason || null,
              }, {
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
        if (scored.stopped) {
          stop = scored.stopped;
          trace.event('kill_triggered', { reason: scored.stopped });
        }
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
    quarantined,
    llmCalls: scored.llmCalls,
    tokensUsed: loadState(rootDir).tokens_used_today,
  });
  trace.event('digest_written', { file: path.relative(rootDir, digestFile), alerts: alerts.length });

  // Deterministic verification (Day 1 §8): recompute every stored score
  // from seen.db + cross-check the digest just written — no LLM call, no
  // network. A mismatch never crashes the sweep; it is recorded in the
  // trace + summary and in the returned verification object.
  let verification = null;
  try {
    verification = verifyDigest({ rootDir, digestFile, profile, dedupe });
    trace.event('verify', {
      ok: verification.ok,
      rows_checked: verification.rowsChecked,
      full_recompute: verification.full,
      legacy: verification.legacy,
      mismatches: verification.mismatches.length,
      fixed_markers: verification.fixed.length,
      alerts_checked: verification.alertsChecked,
      unscored: verification.unscored,
    });
  } catch (err) {
    verification = { ok: false, error: String(err.message || err) };
    trace.event('verify', { ok: false, error: verification.error });
  }

  const durationSec = ((Date.now() - startedAt) / 1000).toFixed(1);
  const finalStatus = stop || 'done';
  const scoredCount = results.filter((r) => r.status === 'scored').length;
  trace.event('run_end', {
    status: finalStatus, duration_sec: Number(durationSec),
    programs_new: fresh.length, programs_scored: scoredCount,
    alerts: alerts.length, llm_calls: scored.llmCalls,
    tokens_used_today: loadState(rootDir).tokens_used_today,
  });
  trace.writeStatus({
    status: finalStatus === 'done' ? 'done' : finalStatus === 'KILLED' ? 'killed' : 'auto_killed',
    last_step: 'run_end', sources_ok: sourcesOk, sources_failed: sourcesFailed,
    programs_new: fresh.length, programs_scored: scoredCount,
    alerts_sent: 0, llm_calls: scored.llmCalls,
    tokens_used_today: loadState(rootDir).tokens_used_today,
    next_run_at: null, kill_armed: true,
  });
  const summary = [
    `# Bounty Scout — sweep ${trace.runId} (${todayWib()}, ${isoWib()})`,
    ``,
    `Mode: ${mode} | Sumber: ${sourceNames.join(', ')}.`,
    ...SOURCES.map((s) => sourceLine(s.name, perSource[s.name] ?? null, perSource[s.name]?.fresh ?? 0)),
    `Program baru: ${fresh.length} | Dinilai: ${scoredCount} | ` +
      `Dilewati (pre-filter): ${results.filter((r) => r.status === 'skipped_prefilter').length} | ` +
      `Tidak dinilai: ${results.filter((r) => r.status === 'unscored').length} | ` +
      `Sudah dinilai sebelumnya: ${results.filter((r) => r.status === 'already_scored').length} | ` +
      `Alert (>=8): ${alerts.length}.`,
    `LLM calls: ${scored.llmCalls} | Token hari ini: ${loadState(rootDir).tokens_used_today} | ` +
      `Durasi: ${durationSec} dtk.`,
    `Digest: ${path.relative(rootDir, digestFile)}`,
    `Sumber gagal: ${sourcesFailed.length ? sourcesFailed.map((s) => `${s.source} (${s.reason})`).join(', ') : 'tidak ada'}.`,
    verification && verification.error
      ? `Verifikasi: GAGAL dijalankan (${verification.error}).`
      : `Verifikasi (recompute deterministik, tanpa LLM): ${verification.ok ? 'OK' : 'MISMATCH'} — ` +
        `${verification.rowsChecked} baris dicek (recompute penuh: ${verification.full}, legacy: ${verification.legacy}), ` +
        `${verification.mismatches.length} mismatch, marker diperbaiki: ${verification.fixed.length}, ` +
        `alert >=8 dicek: ${verification.alertsChecked}, UNSCORED: ${verification.unscored}.`,
    `Catatan: blind spot Superteam — /api/listings tidak selalu memuat semua listing live (lihat AGENT.md); cakupan tidak diklaim penuh.`,
    `Status: ${finalStatus}.`,
    ``,
  ].join('\n');
  trace.writeSummary(summary);
  dedupe.close();

  return {
    runId: trace.runId,
    status: finalStatus,
    mode,
    perSource,
    programsNew: fresh.length,
    results,
    llmCalls: scored.llmCalls,
    tokensUsedToday: loadState(rootDir).tokens_used_today,
    digestFile,
    sourcesFailed,
    verification,
    durationSec: Number(durationSec),
  };
}

// CLI: node src/index.js sweep [--fixture] [--mock] [--db <path>]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (cmd !== 'sweep') {
    console.error('usage: node src/index.js sweep [--fixture] [--mock] [--db <path>]');
    process.exit(2);
  }
  const mock = args.includes('--mock');
  const useFixture = mock || args.includes('--fixture');
  const dbIdx = args.indexOf('--db');
  const dbPath = dbIdx !== -1 ? args[dbIdx + 1] : null;
  runSweep({ useFixture, mock, dbPath })
    .then((r) => {
      console.log(`run ${r.runId} (${r.mode}): ${r.programsNew} baru, ` +
        `${r.results.filter((x) => x.status === 'scored').length} dinilai, ` +
        `${r.llmCalls} LLM calls, ${r.tokensUsedToday} token hari ini, status ${r.status}`);
      console.log(`digest: ${path.relative(repoRoot, r.digestFile)}`);
      process.exit(r.status === 'done' ? 0 : 1);
    })
    .catch((err) => {
      console.error('sweep failed:', err.message);
      process.exit(1);
    });
}
