'use strict';
// Unit tests for src/sources/taskbounty.js — fixture only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseTasks, normalize, programsFromJson } from '../src/sources/taskbounty.js';

const fixture = JSON.parse(fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/taskbounty-2026-11-28.json'),
  'utf8',
));

test('fixture: empty feed is parsed as 0 programs, empty=true — NOT an error', () => {
  const { programs, fetched, empty, malformed } = programsFromJson(fixture);
  assert.equal(programs.length, 0);
  assert.equal(fetched, 0);
  assert.equal(empty, true);
  assert.equal(malformed, 0);
  assert.equal(fixture.meta.availability, 'empty');
});

test('parseTasks throws on a non-{data} shape', () => {
  assert.throws(() => parseTasks(null), /not \{data/);
  assert.throws(() => parseTasks({ data: 'nope' }), /not \{data/);
  assert.throws(() => parseTasks([]), /not \{data/);
});

test('normalize: synthetic task — namespaced id, reward, link passthrough', () => {
  const p = normalize({
    id: 42,
    title: 'Fix the login bug',
    description: 'Auth bypass on the reset flow, web app scope.',
    rewardAmount: 500,
    token: 'USDC',
    url: 'https://www.task-bounty.com/tasks/42',
    deadline: '2026-12-20T00:00:00.000Z',
  });
  assert.equal(p.id, 'taskbounty:42');
  assert.equal(p.source, 'taskbounty');
  assert.equal(p.title, 'Fix the login bug');
  assert.equal(p.reward, '500 USDC');
  assert.equal(p.link, 'https://www.task-bounty.com/tasks/42');
  assert.equal(p.platform, 'TaskBounty');
  assert.equal(p.deadline, '2026-12-20T00:00:00.000Z');
  assert.ok(p.text.length <= 400);
  assert.ok(p.text.includes('Auth bypass'));
});

test('normalize: missing reward/link/deadline become null (UNPRICED), not a crash', () => {
  const p = normalize({ id: 'abc', title: 'Do a thing' });
  assert.equal(p.id, 'taskbounty:abc');
  assert.equal(p.reward, null);
  assert.equal(p.link, null);
  assert.equal(p.deadline, null);
});

test('malformed tasks (no id / no title) counted, the rest kept', () => {
  const { items, malformed } = parseTasks({
    data: [
      { title: 'No id' },
      { id: 7 },
      { id: 8, title: 'OK', rewardAmount: 100, token: 'USDC' },
    ],
    meta: {},
  });
  assert.equal(malformed, 2);
  assert.equal(items.length, 1);
  assert.equal(items[0].id, 8);
});

test('programsFromJson: non-empty feed normalizes every task', () => {
  const { programs, fetched, empty } = programsFromJson({
    data: [{ id: 1, title: 'One' }, { id: 2, title: 'Two', name: 'ignored — title wins' }],
    meta: { count: 2 },
  });
  assert.equal(fetched, 2);
  assert.equal(empty, false);
  assert.deepEqual(programs.map((p) => p.id), ['taskbounty:1', 'taskbounty:2']);
  assert.equal(programs[1].title, 'Two');
});
