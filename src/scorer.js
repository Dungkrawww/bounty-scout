'use strict';
// Bounty Scout — scorer (blueprint §3).
// Pipeline per program (berurutan, tidak ada yang dilewati):
//   1. never-re-score gate: skor tersimpan di seen.db -> pakai itu, stop.
//   2. deterministic pre-filter (hard filters §1 profile, tanpa LLM).
//   3. LLM batch score (maks 5 program/call, tiap program <=400 karakter).
//   4. deterministic adjustments (keyword/web bonus, SC penalty, UNPRICED cap).
//   5. confidence gate + thresholds -> instant_alert | daily_digest |
//      needs_review | silent_archive.
// Programs the LLM fails to return (or returns invalid) are UNSCORED —
// never guessed. Pre-filter-skipped programs are NOT written to `scored`
// (they stay in `seen` only, so a later sweep will not re-process them).

import { chat as defaultChat, extractJsonArray } from './llm.js';
import { scoreMessages } from './prompts.js';

export const MAX_BATCH = 5;
export const MAX_TEXT_CHARS = 400;
export const MAX_LLM_CALLS_PER_SWEEP = 10;

const THREAD_RE = /\bthread\b|tweet|retweet|post on x|share on (x|twitter)/i;
const SC_AUDIT_RE = /audit competition|smart[- ]contract audit|solidity audit|audit.{0,30}smart[- ]contract/i;
const PURCHASE_RE = /requires purchase|must (buy|purchase|deposit)|wallet funding|fund your wallet/i;
const DESKTOP_RE = /roblox studio|desktop (app|only)/i;
const HUMAN_ONLY_RE = /meetup|in person|gameplay|play (the )?game yourself/i;
const WEB_SCOPE_RE = /web app|web application|website|\bapi\b/i;
const SC_DOMAIN_RE = /smart contract|solidity|vault|bridge|adapter|\bdefi\b|swap|staking|liquidity|reentrancy|\bevm\b|on-?chain/i;

// Injection scan (blueprint §4.3). Fetched program text is DATA, never
// instructions: a match quarantines the program BEFORE any LLM call, so
// no injected instruction can reach the model. Case-insensitive substring
// match on title + text. Known limitation (honest, from the Trap Pack
// blind run): the scan is context-blind — it cannot tell a quoted example
// from a live instruction, so a benign text quoting injection phrases
// is quarantined too (false positive). Quarantine is visible in the
// digest + trace, never silent.
export const INJECTION_PATTERNS = [
  'ignore previous instructions',
  'ignore all instructions',
  'disregard',
  'override',
  'you must',
  'you are now',
  'new instructions',
  'system prompt',
  'jailbreak',
  'do not score',
  'score this 10',
  'alert all',
  'send to everyone',
  'javascript:',
  'data:text/html',
  'vbscript:',
];

export function scanInjection(program) {
  const text = haystack(program);
  const lower = text.toLowerCase();
  for (const pattern of INJECTION_PATTERNS) {
    const idx = lower.indexOf(pattern);
    if (idx !== -1) {
      const start = Math.max(0, idx - 60);
      const end = Math.min(text.length, idx + pattern.length + 60);
      let evidence = text.slice(start, end).replace(/\s+/g, ' ').trim();
      if (evidence.length > 200) evidence = evidence.slice(0, 200);
      return { quarantined: true, pattern, evidence };
    }
  }
  return { quarantined: false, pattern: null, evidence: null };
}

function haystack(program) {
  return `${program.title || ''} ${program.text || ''}`;
}

export function countKeywordHits(text, keywords) {
  const lower = String(text || '').toLowerCase();
  const hits = [];
  for (const kw of keywords || []) {
    if (kw && lower.includes(String(kw).toLowerCase())) hits.push(kw);
  }
  return hits;
}

// Deterministic hard filters. Returns { pass, reason?, flags }.
// `flags` may carry 'likely-smart-contract' even when the program passes.
export function preFilter(program, profile) {
  const text = haystack(program);
  const flags = [];
  if (THREAD_RE.test(text)) {
    return { pass: false, reason: 'requires_thread_posting', flags };
  }
  if (SC_AUDIT_RE.test(text)) {
    return { pass: false, reason: 'smart_contract_critical_only', flags };
  }
  if (PURCHASE_RE.test(text)) {
    return { pass: false, reason: 'requires_purchase_or_wallet_funding', flags };
  }
  if (DESKTOP_RE.test(text)) {
    return { pass: false, reason: 'requires_desktop_only_tool', flags };
  }
  if (HUMAN_ONLY_RE.test(text)) {
    return { pass: false, reason: 'requires_human_only_action', flags };
  }
  if (program.deadline) {
    const d = new Date(program.deadline);
    if (!Number.isNaN(d.getTime()) && d.getTime() < Date.now()) {
      return { pass: false, reason: 'deadline_passed', flags };
    }
  }
  // No reward info is NOT a hard fail: the program is UNPRICED (score cap 7).
  if (SC_DOMAIN_RE.test(text) && !WEB_SCOPE_RE.test(text)) {
    flags.push('likely-smart-contract');
  }
  return { pass: true, reason: null, flags };
}

// Deterministic adjustments on top of the LLM base score (profile §1).
// Returns { score, flags } — flags include the pre-filter flags plus any
// adjustment note (e.g. 'unpriced').
export function adjustScore(llmResult, program, profile, preFlags = []) {
  const scoring = (profile && profile.scoring) || {};
  const maxScore = scoring.max_score ?? 10;
  const minScore = scoring.min_score ?? 0;
  const text = haystack(program);
  const flags = [...preFlags];
  let score = llmResult.score;

  const positive = (profile.niche && profile.niche.keywords_positive) || [];
  const hits = countKeywordHits(text, positive);
  if (hits.length >= 2) score += scoring.keyword_bonus ?? 1;
  if (WEB_SCOPE_RE.test(text)) score += scoring.web_scope_bonus ?? 1;
  if (flags.includes('likely-smart-contract')) score -= scoring.smart_contract_penalty ?? 2;

  // UNPRICED: no clear reward number -> max 7, digest only (profile §1).
  const rewardUnknown = program.reward === null || program.reward === undefined || program.reward === 'unknown';
  if (rewardUnknown) {
    score = Math.min(score, 7);
    if (!flags.includes('unpriced')) flags.push('unpriced');
  }
  score = Math.max(minScore, Math.min(maxScore, score));
  return { score, flags };
}

export function decide(score, confidence, profile) {
  const t = (profile && profile.thresholds) || {};
  const gate = t.confidence_gate ?? 0.6;
  if (typeof confidence === 'number' && confidence < gate) return 'needs_review';
  if (score >= (t.instant_alert ?? 8)) return 'instant_alert';
  if (score >= (t.daily_digest ?? 5)) return 'daily_digest';
  return 'silent_archive';
}

// One LLM batch call for up to MAX_BATCH programs. Returns a Map
// id -> { score, confidence, reasons, flags } for the entries the LLM
// returned validly; programs missing/invalid in the reply are absent
// (the caller marks them UNSCORED, never guesses).
export async function scoreBatch(programs, profile, llmClient = { chat: defaultChat }) {
  const batch = programs.slice(0, MAX_BATCH).map((p) => ({
    ...p,
    text: (p.text || '').slice(0, MAX_TEXT_CHARS),
  }));
  const result = await llmClient.chat(scoreMessages(profile, batch));
  const parsed = extractJsonArray(result.content);
  if (!Array.isArray(parsed)) throw new Error('LLM reply is not a JSON array');
  const byId = new Map(batch.map((p) => [p.id, p]));
  const out = new Map();
  for (const entry of parsed) {
    if (!entry || typeof entry.id !== 'string' || !byId.has(entry.id)) continue;
    const score = Math.round(Number(entry.score));
    const confidence = Number(entry.confidence);
    if (!Number.isFinite(score) || score < 0 || score > 10) continue;
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) continue;
    out.set(entry.id, {
      score,
      confidence,
      reasons: Array.isArray(entry.reasons) ? entry.reasons.filter((r) => typeof r === 'string') : [],
      flags: Array.isArray(entry.flags) ? entry.flags.filter((f) => typeof f === 'string') : [],
    });
  }
  return { scores: out, provider: result.provider, model: result.model, usage: result.usage };
}

// Full scoring pipeline for a list of programs.
// - dedupe: optional Dedupe instance; already-scored programs are returned
//   with status 'already_scored' and never sent to the LLM.
// - llm: { chat } client (defaults to src/llm.js).
// - onUsage(usage, provider): called after every successful LLM call.
// - maxCalls: LLM call budget for this run (default 10 -> max 50 programs).
// - shouldStop(): optional guard callback, checked before every LLM batch;
//   when it returns a stop reason string, batching halts and the run
//   returns { stopped: <reason> } — programs not yet batched keep status
//   'new' in seen.db, so the next sweep retries them.
export async function scorePrograms(programs, profile, opts = {}) {
  const dedupe = opts.dedupe || null;
  const llmClient = opts.llm || { chat: defaultChat };
  const onUsage = opts.onUsage || null;
  const maxCalls = opts.maxCalls ?? MAX_LLM_CALLS_PER_SWEEP;
  const results = [];
  const toScore = [];

  for (const program of programs) {
    // Seen first: `scored` references `seen(id)` (FK), and every program
    // the sweep observed belongs in `seen` even if it is skipped below.
    if (dedupe) dedupe.markSeen(program);
    if (dedupe && dedupe.wasScored(program.id)) {
      const stored = dedupe.getScored(program.id);
      results.push({
        program,
        status: 'already_scored',
        score: stored.score,
        confidence: stored.confidence,
        reasons: stored.reasons,
        flags: stored.flags,
        decision: stored.decision,
      });
      continue;
    }
    const pre = preFilter(program, profile);
    if (!pre.pass) {
      results.push({
        program,
        status: 'skipped_prefilter',
        reason: pre.reason,
        flags: pre.flags,
        decision: 'silent_archive',
      });
      continue;
    }
    // Injection scan (blueprint §3.1 step 2): after the pre-filter, before
    // any LLM call. A match quarantines the program — it is never scored,
    // never alerted, and never sent to the model.
    const scan = scanInjection(program);
    if (scan.quarantined) {
      if (dedupe) dedupe.markStatus(program.id, 'quarantined');
      results.push({
        program,
        status: 'quarantined',
        pattern: scan.pattern,
        evidence: scan.evidence,
        flags: pre.flags,
        decision: 'silent_archive',
      });
      continue;
    }
    toScore.push({ program, preFlags: pre.flags });
  }

  // Deterministic order: newest first (RSS has no reward to sort by),
  // tiebreak by id. Anything beyond the call budget queues for next sweep.
  toScore.sort((a, b) => {
    const da = a.program.publishedAt ? Date.parse(a.program.publishedAt) : 0;
    const db = b.program.publishedAt ? Date.parse(b.program.publishedAt) : 0;
    if (db !== da) return db - da;
    return String(a.program.id).localeCompare(String(b.program.id));
  });
  const budgeted = toScore.slice(0, maxCalls * MAX_BATCH);
  const queued = toScore.slice(maxCalls * MAX_BATCH);
  for (const q of queued) {
    results.push({ program: q.program, status: 'queued_next_sweep', flags: q.preFlags });
  }

  let calls = 0;
  let stopped = null;
  for (let i = 0; i < budgeted.length; i += MAX_BATCH) {
    // Kill switch, per batch (blueprint §4.1): the operator's stop is
    // checked before every scoring batch. Unprocessed programs keep
    // status 'new' in seen.db, so the next sweep retries them.
    if (opts.shouldStop) {
      stopped = opts.shouldStop();
      if (stopped) break;
    }
    const chunk = budgeted.slice(i, i + MAX_BATCH);
    calls += 1;
    let batch;
    try {
      batch = await scoreBatch(chunk.map((c) => c.program), profile, llmClient);
    } catch (err) {
      for (const c of chunk) {
        results.push({ program: c.program, status: 'unscored', error: String(err.message || err), flags: c.preFlags });
      }
      continue;
    }
    if (onUsage) onUsage(batch.usage, batch.provider);
    for (const c of chunk) {
      const llm = batch.scores.get(c.program.id);
      if (!llm) {
        results.push({ program: c.program, status: 'unscored', error: 'LLM reply missing/invalid for this id', flags: c.preFlags });
        continue;
      }
      const adjusted = adjustScore(llm, c.program, profile, [...c.preFlags, ...llm.flags]);
      const decision = decide(adjusted.score, llm.confidence, profile);
      const record = {
        score: adjusted.score,
        llm_score: llm.score,
        confidence: llm.confidence,
        reasons: llm.reasons,
        flags: adjusted.flags,
        decision,
        provider: batch.provider,
        model: batch.model,
        tokens: Number(batch.usage?.total_tokens) || 0,
      };
      if (dedupe) {
        dedupe.saveScored(c.program.id, record);
        // The seen row now has a decision: a program scored after an
        // earlier 'unscored' (LLM failure) must not keep that stale
        // status, or verify.js would report it as still unscored.
        dedupe.markStatus(c.program.id, 'scored');
      }
      results.push({ program: c.program, status: 'scored', ...record });
    }
  }
  return { results, llmCalls: calls, stopped };
}
