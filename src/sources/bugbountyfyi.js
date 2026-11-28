'use strict';
// Bounty Scout — source: bugbounty.fyi changes RSS.
// GET https://bugbounty.fyi/changes.rss (RSS 2.0, 100 newest items).
// Filter: ONLY <category>program_launched</category>. Dedupe key: <guid>.
// RSS carries no reward amount and no deadline: programs from this source
// are UNPRICED (score capped at 7, digest only — see src/scorer.js).
// Fetch uses a browser User-Agent: the default UA is blocked by Cloudflare.
// No dependencies: the RSS is parsed with targeted regexes + entity decoding.

import { BROWSER_UA } from '../llm.js';

export const RSS_URL = 'https://bugbounty.fyi/changes.rss';
export const SOURCE = 'bugbounty.fyi';
export const FETCH_TIMEOUT_MS = 10_000;

export { BROWSER_UA };

// Minimal XML entity decoding (covers what this feed emits).
export function decodeEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function field(block, tag) {
  const m = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
  return m ? decodeEntities(m[1]).trim() : null;
}

// Parse RSS XML into raw item objects. Items missing a guid or a title are
// counted as malformed and skipped (the sweep continues with the rest).
export function parseRss(xml) {
  const items = [];
  let malformed = 0;
  const blocks = String(xml).match(/<item>([\s\S]*?)<\/item>/g) || [];
  for (const block of blocks) {
    const guid = field(block, 'guid');
    const title = field(block, 'title');
    if (!guid || !title) {
      malformed += 1;
      continue;
    }
    items.push({
      guid,
      title,
      link: field(block, 'link'),
      pubDate: field(block, 'pubDate'),
      category: field(block, 'category'),
      description: field(block, 'description') || '',
    });
  }
  return { items, malformed };
}

// The platform is the word before the colon in the description
// ("Cantina: New public program." -> "Cantina").
export function platformOf(description) {
  const m = String(description || '').match(/^([^:]{1,40}):/);
  return m ? m[1].trim() : null;
}

// Normalize one launched item into the common program shape used by the
// scorer. `text` is the only text the LLM ever sees for this source.
export function normalize(item) {
  const platform = platformOf(item.description);
  const title = item.title.replace(/:\s*New public program\.?\s*$/, '').trim();
  return {
    id: item.guid,
    source: SOURCE,
    title,
    link: item.link,
    platform,
    reward: null, // RSS has no reward -> UNPRICED
    deadline: null, // RSS has no deadline
    publishedAt: item.pubDate,
    text: `${item.title} ${item.description}`.trim().slice(0, 400),
  };
}

export async function fetchRssText({ fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const res = await fetchImpl(RSS_URL, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/rss+xml, application/xml, text/xml' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`bugbounty.fyi RSS HTTP ${res.status}`);
  }
  return res.text();
}

// Pure helper used by the fixture path (tests + --fixture): same
// parse/filter/normalize as fetchPrograms, without the network call.
export function programsFromText(xml) {
  const { items, malformed } = parseRss(xml);
  const launched = items.filter((i) => i.category === 'program_launched');
  return {
    programs: launched.map(normalize),
    fetched: items.length,
    launched: launched.length,
    malformed,
  };
}

// Full source step: fetch -> parse -> keep only program_launched -> normalize.
// Returns { programs, fetched, launched, malformed }.
export async function fetchPrograms(opts = {}) {
  const xml = await fetchRssText(opts);
  return programsFromText(xml);
}
