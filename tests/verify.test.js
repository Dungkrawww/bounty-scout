'use strict';
// Unit tests for src/verify.js — temp SQLite + temp digest files, no
// network, no LLM. Plus a mock-sweep determinism test (two fresh temp
// roots, same fixtures -> identical digest apart from the run id).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Dedupe } from '../src/dedupe.js';
import { parseDigestAlerts, verifyDigest } from '../src/verify.js';
import { runSweep } from '../src/index.js';
import { todayWib } from '../src/trace.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const profile = {
  niche: {
    keywords_positive: ['web application', 'API', 'IDOR', 'authentication bypass', 'authorization'],
    keywords_negative: ['smart contract', 'solidity'],
  },
  scoring: { keyword_bonus: 1, web_scope_bonus: 1, smart_contract_penalty: 2, max_score: 10, min_score: 0 },
  thresholds: { instant_alert: 8, daily_digest: 5, confidence_gate: 0.6 },
};

const TEXT_WEB = 'Web App Bounty. Scope: web application and API, IDOR, authentication bypass.';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-verify-'));
  return { dir, db: new Dedupe(path.join(dir, 'seen.db')) };
}

function digestText(alertsSection, headerAlerts = 0) {
  return [
    '# Bounty Scout — Digest 2026-11-29',
    'Sweep: 20261129-000000 | Sumber OK 3/3',
    `Program baru: 1 | Alert instan: ${headerAlerts} | Perlu review: 0`,
    'LLM calls: 1 | Token hari ini: 100',
    '',
    '## 🚨 Alert instan (skor >= 8)',
    alertsSection,
    '',
    '## 📋 Digest (skor 5-7)',
    '- (tidak ada)',
    '',
    '## 👀 Perlu review manusia (NEEDS_REVIEW / UNVERIFIED)',
    '- (tidak ada)',
    '',
  ].join('\n');
}

function writeDigest(dir, text) {
  fs.mkdirSync(path.join(dir, 'digest'), { recursive: true });
  const file = path.join(dir, 'digest', '2026-11-29.md');
  fs.writeFileSync(file, text);
  return file;
}

// llm 6 + keyword(2+ hits) +1 + web +1 = 8, capped to 7 (UNPRICED).
function seedWebProgram(db, over = {}) {
  const prog = {
    id: 'p1', source: 'bugbounty.fyi', title: 'Web App Bounty',
    link: 'https://example.test/x', text: TEXT_WEB, reward: null, ...over,
  };
  db.markSeen(prog);
  db.saveScored(prog.id, {
    score: 7, llm_score: 6, confidence: 0.8, reasons: ['web scope'], flags: ['unpriced'],
    decision: 'daily_digest', provider: 'groq', model: 'openai/gpt-oss-120b', tokens: 100,
    ...(over.scored || {}),
  });
  return prog;
}

test('parseDigestAlerts: entries + marker detection', () => {
  const text = digestText(
    '- [Alpha](https://example.test/a) — 9/10 (confidence 0.91) — Platform — $1,000\n' +
    '  Verifikasi: BELUM dilakukan (belum ada verifikasi manual ke halaman program aslinya).\n' +
    '- Beta — 8/10 (confidence 0.7)',
    2,
  );
  const parsed = parseDigestAlerts(text);
  assert.equal(parsed.runId, '20261129-000000');
  assert.equal(parsed.headerAlerts, 2);
  assert.equal(parsed.alerts.length, 2);
  assert.equal(parsed.alerts[0].title, 'Alpha');
  assert.equal(parsed.alerts[0].link, 'https://example.test/a');
  assert.equal(parsed.alerts[0].score, 9);
  assert.equal(parsed.alerts[0].hasMarker, true);
  assert.equal(parsed.alerts[1].title, 'Beta');
  assert.equal(parsed.alerts[1].hasMarker, false);
});

test('verifyDigest: full recompute passes for a correctly stored score', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  seedWebProgram(db);
  const file = writeDigest(dir, digestText('- (tidak ada)'));
  const r = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(r.ok, true);
  assert.equal(r.rowsChecked, 1);
  assert.equal(r.full, 1);
  assert.equal(r.legacy, 0);
  assert.equal(r.mismatches.length, 0);
  assert.equal(r.unscored, 0);
});

test('verifyDigest: tampered stored score is caught', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  seedWebProgram(db);
  db.db.prepare('UPDATE scored SET score = 9 WHERE id = ?').run('p1');
  const file = writeDigest(dir, digestText('- (tidak ada)'));
  const r = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(r.ok, false);
  assert.equal(r.mismatches.length, 1);
  assert.equal(r.mismatches[0].kind, 'score_mismatch');
  assert.equal(r.mismatches[0].recomputed.score, 7);
});

test('verifyDigest: legacy row (no llm_score/text) — decision check only', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.markSeen({ id: 'old', source: 'superteam', title: 'Old Program', link: 'https://example.test/o' });
  db.saveScored('old', {
    score: 3, confidence: 0.7, reasons: [], flags: [], decision: 'silent_archive',
    provider: 'groq', model: 'm', tokens: 10,
  });
  const file = writeDigest(dir, digestText('- (tidak ada)'));
  const ok = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(ok.ok, true);
  assert.equal(ok.legacy, 1);
  // Tamper the decision only: legacy check catches it.
  db.db.prepare("UPDATE scored SET decision = 'instant_alert' WHERE id = ?").run('old');
  const bad = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(bad.ok, false);
  assert.equal(bad.mismatches[0].kind, 'legacy_mismatch');
});

test('verifyDigest: alert >=8 matching the DB passes; missing marker is patched', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prog = {
    id: 'p2', source: 'superteam', title: 'Priced Web Bounty',
    link: 'https://example.test/y', text: TEXT_WEB, reward: '$1,000',
  };
  db.markSeen(prog);
  // llm 8 + keyword +1 + web +1 = 10 (priced, no cap).
  db.saveScored(prog.id, {
    score: 10, llm_score: 8, confidence: 0.9, reasons: ['web scope'], flags: [],
    decision: 'instant_alert', provider: 'groq', model: 'm', tokens: 10,
  });
  const entry = '- [Priced Web Bounty](https://example.test/y) — 10/10 (confidence 0.90) — Platform — $1,000';
  const file = writeDigest(dir, digestText(`${entry}\n  Verifikasi: BELUM dilakukan (belum ada verifikasi manual ke halaman program aslinya).`, 1));
  const r = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(r.ok, true);
  assert.equal(r.alertsChecked, 1);
  assert.equal(r.fixed.length, 0);

  // Same entry without the marker: patched in place, still ok.
  const file2 = writeDigest(dir, digestText(entry, 1));
  const r2 = verifyDigest({ rootDir: dir, digestFile: file2, profile, dedupe: db });
  assert.equal(r2.ok, true);
  assert.deepEqual(r2.fixed, ['Priced Web Bounty']);
  assert.ok(fs.readFileSync(file2, 'utf8').includes('Verifikasi: BELUM dilakukan'));
});

test('verifyDigest: digest score mismatch, phantom alert, missing alert, header count', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const prog = {
    id: 'p2', source: 'superteam', title: 'Priced Web Bounty',
    link: 'https://example.test/y', text: TEXT_WEB, reward: '$1,000',
  };
  db.markSeen(prog);
  db.saveScored(prog.id, {
    score: 10, llm_score: 8, confidence: 0.9, reasons: [], flags: [],
    decision: 'instant_alert', provider: 'groq', model: 'm', tokens: 10,
  });

  // Wrong score in the digest.
  let file = writeDigest(dir, digestText(
    '- [Priced Web Bounty](https://example.test/y) — 9/10 (confidence 0.90)\n  Verifikasi: BELUM dilakukan (x).', 1));
  let r = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(r.ok, false);
  assert.ok(r.mismatches.some((m) => m.kind === 'digest_score_mismatch'));

  // Phantom alert: title not in the scored table at all.
  file = writeDigest(dir, digestText(
    '- [Ghost Program](https://example.test/g) — 9/10 (confidence 0.9)\n  Verifikasi: BELUM dilakukan (x).', 1));
  r = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(r.ok, false);
  assert.ok(r.mismatches.some((m) => m.kind === 'digest_alert_not_scored'));
  assert.ok(r.mismatches.some((m) => m.kind === 'alert_missing_from_digest'));

  // Header count disagrees with the entries.
  file = writeDigest(dir, digestText('- (tidak ada)', 2));
  r = verifyDigest({ rootDir: dir, digestFile: file, profile, dedupe: db });
  assert.equal(r.ok, false);
  assert.ok(r.mismatches.some((m) => m.kind === 'digest_header_count_mismatch'));
});

test('verifyDigest: missing digest file is an error, not a pass', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const r = verifyDigest({ rootDir: dir, digestFile: path.join(dir, 'digest', 'nope.md'), profile, dedupe: db });
  assert.equal(r.ok, false);
  assert.match(r.error, /digest not found/);
});

function tmpMockRoot() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-mock-'));
  fs.mkdirSync(path.join(dir, 'tests', 'fixtures'), { recursive: true });
  for (const f of ['bugbountyfyi-2026-11-28.xml', 'superteam-2026-11-28.json', 'taskbounty-2026-11-28.json']) {
    fs.copyFileSync(path.join(repoRoot, 'tests', 'fixtures', f), path.join(dir, 'tests', 'fixtures', f));
  }
  fs.copyFileSync(path.join(repoRoot, 'profile.yaml'), path.join(dir, 'profile.yaml'));
  return dir;
}

test('mock sweep is deterministic: two fresh runs give the same digest (except run id)', async (t) => {
  const a = tmpMockRoot();
  const b = tmpMockRoot();
  t.after(() => {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  });
  const ra = await runSweep({ rootDir: a, mock: true, dbPath: path.join(a, 'seen.db') });
  const rb = await runSweep({ rootDir: b, mock: true, dbPath: path.join(b, 'seen.db') });
  assert.equal(ra.status, 'done');
  assert.equal(rb.status, 'done');
  assert.equal(ra.verification.ok, true);
  assert.equal(rb.verification.ok, true);
  const da = fs.readFileSync(path.join(a, 'digest', `${todayWib()}.md`), 'utf8');
  const dbText = fs.readFileSync(path.join(b, 'digest', `${todayWib()}.md`), 'utf8');
  const norm = (s) => s.replace(/^Sweep: \S+ \|/m, 'Sweep: <runId> |');
  assert.equal(norm(da), norm(dbText));
  // Mock mode never scores: all fresh programs stay UNSCORED, never guessed.
  assert.equal(ra.results.filter((x) => x.status === 'unscored').length, ra.programsNew);
  assert.equal(ra.llmCalls, 0);
});
