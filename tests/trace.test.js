'use strict';
// Unit tests for src/trace.js — no network, no LLM key needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Trace, runId, isoWib, todayWib } from '../src/trace.js';

test('runId is YYYYMMDD-HHmmss (WIB)', () => {
  assert.match(runId(), /^\d{8}-\d{6}$/);
});

test('isoWib carries the +07:00 offset', () => {
  assert.match(isoWib(), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+07:00$/);
});

test('todayWib is a YYYY-MM-DD date', () => {
  assert.match(todayWib(), /^\d{4}-\d{2}-\d{2}$/);
});

test('events append as JSONL with rising seq; status + summary written', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-trace-'));
  const t = new Trace(dir, '20261128-013000');
  t.event('run_start', { sources: ['superteam'] });
  t.event('program_scored', { score: 8, confidence: 0.9, reasons: ['web scope'] },
    { id: 'x', source: 'superteam', title: 'Demo' });
  const lines = fs.readFileSync(path.join(dir, 'traces', '20261128-013000.jsonl'), 'utf8')
    .trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].seq, 1);
  assert.equal(lines[1].seq, 2);
  assert.equal(lines[1].type, 'program_scored');
  assert.equal(lines[1].data.score, 8);
  assert.equal(lines[1].program.title, 'Demo');
  assert.equal(lines[0].run_id, '20261128-013000');

  const status = t.writeStatus({ status: 'running', last_step: 'score' });
  assert.equal(status.run_id, '20261128-013000');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'status.json'), 'utf8')).status, 'running');

  const summary = t.writeSummary('# run 20261128-013000\nOK\n');
  assert.equal(fs.readFileSync(summary, 'utf8'), '# run 20261128-013000\nOK\n');
});
