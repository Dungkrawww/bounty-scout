'use strict';
// Unit tests for src/sources/bugbountyfyi.js — fixture only, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRss, normalize, decodeEntities, platformOf } from '../src/sources/bugbountyfyi.js';

const fixture = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/bugbountyfyi-2026-11-28.xml'),
  'utf8',
);

test('fixture parses: 100 items, 3 program_launched', () => {
  const { items, malformed } = parseRss(fixture);
  assert.equal(items.length, 100);
  assert.equal(malformed, 0);
  const launched = items.filter((i) => i.category === 'program_launched');
  assert.equal(launched.length, 3);
  assert.deepEqual(
    launched.map((i) => i.guid),
    ['bbfyi-event-110888', 'bbfyi-event-110844', 'bbfyi-event-108063'],
  );
});

test('normalize: title stripped, platform from description, reward null (UNPRICED)', () => {
  const { items } = parseRss(fixture);
  const p = normalize(items.find((i) => i.guid === 'bbfyi-event-110888'));
  assert.equal(p.id, 'bbfyi-event-110888');
  assert.equal(p.source, 'bugbounty.fyi');
  assert.equal(p.title, 'Plasma One');
  assert.equal(p.platform, 'Cantina');
  assert.equal(p.link, 'https://bugbounty.fyi/programs/plasma-one');
  assert.equal(p.reward, null);
  assert.equal(p.deadline, null);
  assert.ok(p.text.length <= 400);
});

test('platformOf + decodeEntities', () => {
  assert.equal(platformOf('Immunefi: New public program.'), 'Immunefi');
  assert.equal(platformOf('no colon here'), null);
  assert.equal(decodeEntities('a &amp; b &#65; &#x42; &lt;x&gt;'), 'a & b A B <x>');
});

test('malformed items (no guid / no title) are counted, not crashed on', () => {
  const { items, malformed } = parseRss(
    '<rss><channel><item><title>No guid</title></item><item><guid>g1</guid></item><item><guid>g2</guid><title>OK</title><category>program_launched</category></item></channel></rss>',
  );
  assert.equal(malformed, 2);
  assert.equal(items.length, 1);
  assert.equal(items[0].guid, 'g2');
});
