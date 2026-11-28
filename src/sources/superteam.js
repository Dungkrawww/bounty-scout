'use strict';
// Bounty Scout — source: Superteam Earn listings.
// GET https://superteam.fun/api/listings?take=50 (JSON array).
// Filter: status OPEN + deadline in the future + winners not announced.
// Dedupe key: slug (stored namespaced as `superteam:<slug>`).
// No auth. Fetch uses a browser User-Agent.
// Blind spot (blueprint §2.1, AGENT.md): listings live on the site do not
// always appear in /api/listings — never claim full Superteam coverage.
// Listing URL pattern verified live 29 Nov 2026:
//   https://superteam.fun/earn/listing/<slug>/  (HTTP 200 after redirect).

import { BROWSER_UA } from '../llm.js';

export const LISTINGS_URL = 'https://superteam.fun/api/listings?take=50';
export const SOURCE = 'superteam';
export const FETCH_TIMEOUT_MS = 10_000;

export function listingUrl(slug) {
  return `https://superteam.fun/earn/listing/${slug}/`;
}

// Parse the listings JSON. Items missing a slug or a title are counted as
// malformed and skipped (the sweep continues with the rest).
export function parseListings(json) {
  if (!Array.isArray(json)) throw new Error('Superteam listings is not a JSON array');
  const items = [];
  let malformed = 0;
  for (const item of json) {
    if (!item || typeof item !== 'object' || !item.slug || !item.title) {
      malformed += 1;
      continue;
    }
    items.push(item);
  }
  return { items, malformed };
}

export function isOpen(item) {
  if (item.status !== 'OPEN') return false;
  if (item.isWinnersAnnounced) return false;
  return true;
}

// Past deadline -> not a candidate. No deadline stated, or an unparseable
// one, is kept (deadline null): the scorer's pre-filter only rejects
// deadlines it can parse as past, so nothing is silently dropped here.
export function deadlineFuture(item) {
  if (!item.deadline) return true;
  const d = new Date(item.deadline);
  if (Number.isNaN(d.getTime())) return true;
  return d.getTime() > Date.now();
}

// Normalize one open listing into the common program shape used by the
// scorer. `text` is the only text the LLM ever sees for this source.
export function normalize(item) {
  const sponsor = item.sponsor && typeof item.sponsor === 'object' ? item.sponsor.name : null;
  const reward =
    item.rewardAmount === null || item.rewardAmount === undefined
      ? null
      : `${item.rewardAmount} ${item.token || ''}`.trim();
  return {
    id: `superteam:${item.slug}`,
    slug: item.slug,
    source: SOURCE,
    title: item.title,
    link: listingUrl(item.slug),
    platform: sponsor,
    reward,
    deadline: item.deadline || null,
    publishedAt: null, // the API carries no created/published date
    text: `${item.title} — ${sponsor || 'Superteam'} — ${reward || 'no reward stated'} — ${item.type || 'bounty'}`.slice(0, 400),
  };
}

export async function fetchListingsJson({ fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const res = await fetchImpl(LISTINGS_URL, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`Superteam listings HTTP ${res.status}`);
  }
  return res.json();
}

// Pure helper used by the fixture path (tests + --fixture): same
// parse/filter/normalize as fetchPrograms, without the network call.
export function programsFromJson(json) {
  const { items, malformed } = parseListings(json);
  const open = items.filter((i) => isOpen(i) && deadlineFuture(i));
  return {
    programs: open.map(normalize),
    fetched: items.length,
    open: open.length,
    malformed,
  };
}

// Full source step: fetch -> parse -> keep only open, future-deadline
// listings -> normalize. Returns { programs, fetched, open, malformed }.
export async function fetchPrograms(opts = {}) {
  const json = await fetchListingsJson(opts);
  return programsFromJson(json);
}
