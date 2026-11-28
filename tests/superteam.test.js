'use strict';
// Unit tests for src/sources/superteam.js — fixture only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseListings, normalize, isOpen, deadlineFuture, listingUrl, programsFromJson,
} from '../src/sources/superteam.js';

const fixture = JSON.parse(fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/superteam-2026-11-28.json'),
  'utf8',
));

test('fixture parses: 10 items, 0 malformed, all OPEN with future deadlines', () => {
  const { items, malformed } = parseListings(fixture);
  assert.equal(items.length, 10);
  assert.equal(malformed, 0);
  assert.ok(items.every((i) => isOpen(i)));
  assert.ok(items.every((i) => deadlineFuture(i)));
});

test('programsFromJson: 10 programs, dedupe key namespaced by slug', () => {
  const { programs, fetched, open, malformed } = programsFromJson(fixture);
  assert.equal(fetched, 10);
  assert.equal(open, 10);
  assert.equal(malformed, 0);
  assert.equal(programs.length, 10);
  assert.ok(programs.every((p) => p.id.startsWith('superteam:')));
  assert.ok(programs.every((p) => p.source === 'superteam'));
  assert.ok(programs.every((p) => p.text.length <= 400));
});

test('normalize: Raenest — reward, verified listing URL, sponsor as platform', () => {
  const { programs } = programsFromJson(fixture);
  const p = programs.find((x) => x.slug === 'the-raenest-global-bounty-writing-video-and-animation');
  assert.equal(p.id, 'superteam:the-raenest-global-bounty-writing-video-and-animation');
  assert.equal(p.title, 'The Raenest Global Bounty - Writing, Video & Animation Bounty');
  assert.equal(p.reward, '13000 USDC');
  assert.equal(p.platform, 'Raenest');
  assert.equal(p.link, 'https://superteam.fun/earn/listing/the-raenest-global-bounty-writing-video-and-animation/');
  assert.equal(p.deadline, '2026-12-13T22:59:59.000Z');
  assert.equal(p.publishedAt, null);
});

test('listingUrl pattern', () => {
  assert.equal(
    listingUrl('some-slug'),
    'https://superteam.fun/earn/listing/some-slug/',
  );
});

test('filter: non-OPEN, past deadline, winners-announced are dropped', () => {
  const past = { slug: 'a', title: 'A', status: 'OPEN', deadline: '2020-01-01T00:00:00.000Z' };
  const closed = { slug: 'b', title: 'B', status: 'CLOSED', deadline: '2030-01-01T00:00:00.000Z' };
  const announced = {
    slug: 'c', title: 'C', status: 'OPEN', deadline: '2030-01-01T00:00:00.000Z', isWinnersAnnounced: true,
  };
  const live = { slug: 'd', title: 'D', status: 'OPEN', deadline: '2030-01-01T00:00:00.000Z' };
  assert.equal(isOpen(past), true); // isOpen does not check the deadline
  assert.equal(deadlineFuture(past), false);
  assert.equal(isOpen(closed), false);
  assert.equal(isOpen(announced), false);
  assert.equal(isOpen(live), true);
  assert.equal(deadlineFuture(live), true);
  const { programs } = programsFromJson([past, closed, announced, live]);
  assert.deepEqual(programs.map((p) => p.slug), ['d']);
});

test('deadline missing/unparseable is kept (scorer decides), not dropped', () => {
  assert.equal(deadlineFuture({ slug: 'x', title: 'X', status: 'OPEN' }), true);
  assert.equal(deadlineFuture({ slug: 'x', title: 'X', status: 'OPEN', deadline: 'not-a-date' }), true);
  const { programs } = programsFromJson([{ slug: 'x', title: 'X', status: 'OPEN' }]);
  assert.equal(programs.length, 1);
  assert.equal(programs[0].deadline, null);
  assert.equal(programs[0].reward, null); // no rewardAmount -> UNPRICED
});

test('malformed items (no slug / no title) counted, non-array throws', () => {
  const { items, malformed } = parseListings([
    { title: 'No slug' },
    { slug: 'no-title' },
    { slug: 'ok', title: 'OK', status: 'OPEN', deadline: '2030-01-01T00:00:00.000Z' },
  ]);
  assert.equal(malformed, 2);
  assert.equal(items.length, 1);
  assert.throws(() => parseListings({ not: 'an array' }), /not a JSON array/);
});
