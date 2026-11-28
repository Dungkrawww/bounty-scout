'use strict';
// Unit tests for src/dedupe.js — temp SQLite file, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Dedupe } from '../src/dedupe.js';

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-dedupe-'));
  return { dir, db: new Dedupe(path.join(dir, 'seen.db')) };
}

const prog = { id: 'bbfyi-event-1', source: 'bugbounty.fyi', title: 'Demo', link: 'https://example.test/x' };

test('markSeen / isSeen; second mark keeps first_seen_at', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(db.isSeen(prog.id), false);
  db.markSeen(prog, '2026-11-29T00:00:00.000Z');
  assert.equal(db.isSeen(prog.id), true);
  db.markSeen(prog, '2026-11-29T01:00:00.000Z');
  const row = db.db.prepare('SELECT first_seen_at, last_seen_at FROM seen WHERE id = ?').get(prog.id);
  assert.equal(row.first_seen_at, '2026-11-29T00:00:00.000Z');
  assert.equal(row.last_seen_at, '2026-11-29T01:00:00.000Z');
});

test('saveScored / getScored round-trip; wasScored gate', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.markSeen(prog);
  assert.equal(db.wasScored(prog.id), false);
  db.saveScored(prog.id, {
    score: 6, confidence: 0.8, reasons: ['web scope'], flags: ['unpriced'],
    decision: 'daily_digest', provider: 'groq', model: 'openai/gpt-oss-120b', tokens: 123,
  });
  assert.equal(db.wasScored(prog.id), true);
  const s = db.getScored(prog.id);
  assert.equal(s.score, 6);
  assert.equal(s.confidence, 0.8);
  assert.deepEqual(s.reasons, ['web scope']);
  assert.deepEqual(s.flags, ['unpriced']);
  assert.equal(s.decision, 'daily_digest');
  assert.equal(s.tokens, 123);
});

test('markSeen stores text + reward; saveScored stores llm_score; getSeen/listScored round-trip', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.markSeen({ ...prog, text: 'Web App Bounty. Scope: web application.', reward: '$500' });
  db.saveScored(prog.id, {
    score: 8, llm_score: 6, confidence: 0.9, reasons: ['r'], flags: [],
    decision: 'instant_alert', provider: 'groq', model: 'm', tokens: 10,
  });
  const seen = db.getSeen(prog.id);
  assert.equal(seen.text, 'Web App Bounty. Scope: web application.');
  assert.equal(seen.reward, '$500');
  assert.equal(db.countByStatus('new'), 1);
  const rows = db.listScored();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].llm_score, 6);
  assert.equal(rows[0].text, 'Web App Bounty. Scope: web application.');
  assert.equal(rows[0].reward, '$500');
});

test('markAlerted / isAlerted', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  db.markSeen(prog);
  assert.equal(db.isAlerted(prog.id), false);
  db.markAlerted(prog.id, 'digest');
  assert.equal(db.isAlerted(prog.id), true);
});

test('getSeenStatus / markStatus: unseen=null, new by default, skip/unscored recorded', (t) => {
  const { dir, db } = tmpDb();
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.equal(db.getSeenStatus(prog.id), null);
  db.markSeen(prog);
  assert.equal(db.getSeenStatus(prog.id), 'new');
  db.markStatus(prog.id, 'unscored');
  assert.equal(db.getSeenStatus(prog.id), 'unscored');
  db.markStatus(prog.id, 'skipped_prefilter');
  assert.equal(db.getSeenStatus(prog.id), 'skipped_prefilter');
  // markSeen again keeps the recorded status (only last_seen_at moves).
  db.markSeen(prog);
  assert.equal(db.getSeenStatus(prog.id), 'skipped_prefilter');
});
