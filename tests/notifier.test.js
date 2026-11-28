'use strict';
// Unit tests for src/notifier.js — digest file format (§5.3).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeDigest } from '../src/notifier.js';

test('writeDigest renders all §5.3 sections', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-digest-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const results = [
    { program: { id: 'a', title: 'Web Bounty', link: 'https://example.test/a', platform: 'Bugcrowd', reward: '$500' }, status: 'scored', score: 9, confidence: 0.91, reasons: ['web scope', 'IDOR plausible'], flags: [], decision: 'instant_alert' },
    { program: { id: 'b', title: 'API Bounty', link: 'https://example.test/b', platform: 'HackerOne', reward: null }, status: 'scored', score: 6, confidence: 0.8, reasons: ['api scope'], flags: ['unpriced'], decision: 'daily_digest' },
    { program: { id: 'c', title: 'Mystery', link: null }, status: 'scored', score: 8, confidence: 0.4, reasons: [], flags: [], decision: 'needs_review' },
    { program: { id: 'd', title: 'Thread Fest', link: null }, status: 'skipped_prefilter', reason: 'requires_thread_posting', flags: [], decision: 'silent_archive' },
    { program: { id: 'e', title: 'Broken', link: null }, status: 'unscored', error: 'LLM timeout', flags: [] },
  ];
  const file = writeDigest(dir, {
    runId: '20261129-010000', date: '2026-11-29',
    sourcesOk: ['bugbounty.fyi'], sourcesFailed: [],
    results, llmCalls: 1, tokensUsed: 1234,
  });
  assert.equal(file, path.join(dir, 'digest', '2026-11-29.md'));
  const md = fs.readFileSync(file, 'utf8');
  assert.match(md, /^# Bounty Scout — Digest 2026-11-29/m);
  assert.match(md, /Sumber OK 1\/1/);
  assert.match(md, /## 🚨 Alert instan/);
  assert.match(md, /\[Web Bounty\]\(https:\/\/example\.test\/a\) — 9\/10/);
  assert.match(md, /Verifikasi: BELUM dilakukan/);
  assert.match(md, /## 📋 Digest \(skor 5-7\)/);
  assert.match(md, /\[API Bounty\]\(https:\/\/example\.test\/b\) — 6\/10/);
  assert.match(md, /## 👀 Perlu review manusia/);
  assert.match(md, /UNSCORED: LLM timeout/);
  assert.match(md, /Dilewati pre-filter: 1/);
});
