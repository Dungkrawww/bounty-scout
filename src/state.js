'use strict';
// Bounty Scout — daily token state (state.json, gitignored).
// One JSON object: { date: 'YYYY-MM-DD', tokens_used_today, llm_calls_today }.
// Rolls over automatically when the date changes (WIB).
// The guard stops scoring at 80% of the Groq free-tier daily limit.

import fs from 'node:fs';
import path from 'node:path';
import { todayWib } from './trace.js';

export function statePath(rootDir) {
  return path.join(rootDir, 'state.json');
}

export function loadState(rootDir) {
  const today = todayWib();
  try {
    const raw = JSON.parse(fs.readFileSync(statePath(rootDir), 'utf8'));
    if (raw && raw.date === today) {
      return {
        date: today,
        tokens_used_today: Number(raw.tokens_used_today) || 0,
        llm_calls_today: Number(raw.llm_calls_today) || 0,
      };
    }
  } catch {
    // Missing or corrupt state starts fresh — never crash a sweep over it.
  }
  return { date: today, tokens_used_today: 0, llm_calls_today: 0 };
}

export function saveState(rootDir, state) {
  fs.writeFileSync(statePath(rootDir), JSON.stringify(state, null, 2) + '\n');
  return state;
}

export function addUsage(rootDir, usage) {
  const state = loadState(rootDir);
  state.tokens_used_today += Number(usage?.total_tokens) || 0;
  state.llm_calls_today += 1;
  return saveState(rootDir, state);
}
