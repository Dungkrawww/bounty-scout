'use strict';
// Bounty Scout — source: TaskBounty open funded tasks.
// GET https://www.task-bounty.com/api/v1/tasks (JSON {data, meta}).
// Dedupe key: task `id` (stored namespaced as `taskbounty:<id>`).
// Empty feed is NORMAL, not an error: the API itself says "There are
// currently no open funded tasks. The feed is live" (blueprint §2.2).
// Domain is task-bounty.com (with hyphen); taskbounty.io 403s and
// www.taskbounty.io does not resolve. No auth. Fetch uses a browser UA.
// The task object shape is not documented anywhere public, so normalize()
// reads fields defensively (id/title/link/reward/deadline each have
// fallbacks) and never crashes on an unexpected shape — unknown fields
// become null and the program is still scored on its title + text.

import { BROWSER_UA } from '../llm.js';

export const TASKS_URL = 'https://www.task-bounty.com/api/v1/tasks';
export const SOURCE = 'taskbounty';
export const FETCH_TIMEOUT_MS = 10_000;

// Parse the tasks JSON. Tasks missing an id or a title are counted as
// malformed and skipped (the sweep continues with the rest).
export function parseTasks(json) {
  if (!json || typeof json !== 'object' || !Array.isArray(json.data)) {
    throw new Error('TaskBounty response is not {data: [...]}');
  }
  const items = [];
  let malformed = 0;
  for (const task of json.data) {
    if (!task || typeof task !== 'object' || task.id === undefined || task.id === null || !(task.title || task.name)) {
      malformed += 1;
      continue;
    }
    items.push(task);
  }
  return { items, malformed, meta: json.meta || null };
}

// Normalize one task into the common program shape used by the scorer.
// `text` is the only text the LLM ever sees for this source.
export function normalize(task) {
  const title = task.title || task.name;
  const rewardAmount = task.rewardAmount ?? task.reward ?? task.bounty ?? task.amount ?? null;
  const token = task.token || task.currency || '';
  const reward =
    rewardAmount === null || rewardAmount === undefined ? null : `${rewardAmount} ${token}`.trim();
  return {
    id: `taskbounty:${task.id}`,
    source: SOURCE,
    title,
    link: task.url || task.link || null,
    platform: 'TaskBounty',
    reward,
    deadline: task.deadline || task.dueDate || null,
    publishedAt: task.createdAt || task.publishedAt || null,
    text: `${title}${task.description ? ` — ${task.description}` : ''}`.slice(0, 400),
  };
}

export async function fetchTasksJson({ fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const res = await fetchImpl(TASKS_URL, {
    headers: { 'User-Agent': BROWSER_UA, Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`TaskBounty tasks HTTP ${res.status}`);
  }
  return res.json();
}

// Pure helper used by the fixture path (tests + --fixture): same
// parse/normalize as fetchPrograms, without the network call.
export function programsFromJson(json) {
  const { items, malformed, meta } = parseTasks(json);
  return {
    programs: items.map(normalize),
    fetched: items.length,
    empty: items.length === 0,
    malformed,
    meta,
  };
}

// Full source step: fetch -> parse -> normalize.
// Returns { programs, fetched, empty, malformed, meta }.
// `empty: true` means the feed is live but has no open tasks — a normal
// outcome, never a source failure (the driver records "0 new tasks").
export async function fetchPrograms(opts = {}) {
  const json = await fetchTasksJson(opts);
  return programsFromJson(json);
}
