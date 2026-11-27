'use strict';
// Unit tests for src/guard.js — no network, no LLM key needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Guard } from '../src/guard.js';

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'bs-guard-'));
}

test('no KILL file, fresh budgets -> may continue', () => {
  const g = new Guard(tmpdir());
  assert.equal(g.check(0), null);
});

test('KILL file present -> KILLED', () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'KILL'), 'stop\n');
  const g = new Guard(dir);
  assert.equal(g.check(0), 'KILLED');
});

test('token cap at 80% of daily limit -> AUTO_KILLED', () => {
  const g = new Guard(tmpdir());
  assert.equal(g.check(160_000), 'AUTO_KILLED:daily-token-cap-80pct');
  assert.equal(g.check(159_999), null);
});

test('3 failed sources -> AUTO_KILLED', () => {
  const g = new Guard(tmpdir());
  g.noteSourceFailed();
  g.noteSourceFailed();
  assert.equal(g.check(0), null);
  g.noteSourceFailed();
  assert.equal(g.check(0), 'AUTO_KILLED:3-sources-failed');
});

test('3 consecutive LLM errors -> AUTO_KILLED; a success resets the count', () => {
  const g = new Guard(tmpdir());
  g.noteLlmError();
  g.noteLlmError();
  g.noteLlmSuccess();
  g.noteLlmError();
  assert.equal(g.check(0), null);
  g.noteLlmError();
  g.noteLlmError();
  assert.equal(g.check(0), 'AUTO_KILLED:3-consecutive-llm-errors');
});

test('sweep over 10 minutes -> AUTO_KILLED', () => {
  const g = new Guard(tmpdir());
  g.startedAt = Date.now() - 11 * 60_000;
  assert.equal(g.check(0), 'AUTO_KILLED:sweep-over-10-minutes');
});
