'use strict';
// Bounty Scout — guard: KILL file + automatic budgets.
// Checked at every loop iteration (before each source fetch, before each
// scoring batch, before writing any alert). Any stop is clean: the caller
// saves state and closes the trace with KILLED / AUTO_KILLED:<reason>.

import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_BUDGETS = {
  maxSweepMinutes: 10,
  dailyTokenCapFraction: 0.8,
  dailyTokenLimit: 200_000, // Groq free tier: 200K tokens/day per model
  maxSourcesFailedBeforeAbort: 3,
  maxConsecutiveLlmErrors: 3,
  maxLlmCallsPerSweep: 10,
};

export class Guard {
  constructor(rootDir, budgets = {}) {
    this.rootDir = rootDir;
    this.killFile = path.join(rootDir, 'KILL');
    this.budgets = { ...DEFAULT_BUDGETS, ...budgets };
    this.startedAt = Date.now();
    this.sourcesFailed = 0;
    this.consecutiveLlmErrors = 0;
    this.llmCalls = 0;
  }

  // Layer 1 kill switch.
  killRequested() {
    return fs.existsSync(this.killFile);
  }

  noteSourceFailed() {
    this.sourcesFailed += 1;
  }

  noteLlmError() {
    this.consecutiveLlmErrors += 1;
  }

  noteLlmSuccess() {
    this.consecutiveLlmErrors = 0;
    this.llmCalls += 1;
  }

  elapsedMinutes() {
    return (Date.now() - this.startedAt) / 60_000;
  }

  // Returns null when the sweep may continue, otherwise a stop reason
  // string: 'KILLED' or 'AUTO_KILLED:<reason>'.
  // tokensUsedToday is the cumulative token count for today (from state.json).
  check(tokensUsedToday = 0) {
    if (this.killRequested()) return 'KILLED';
    if (this.elapsedMinutes() > this.budgets.maxSweepMinutes) {
      return `AUTO_KILLED:sweep-over-${this.budgets.maxSweepMinutes}-minutes`;
    }
    if (tokensUsedToday >= this.budgets.dailyTokenCapFraction * this.budgets.dailyTokenLimit) {
      return 'AUTO_KILLED:daily-token-cap-80pct';
    }
    if (this.sourcesFailed >= this.budgets.maxSourcesFailedBeforeAbort) {
      return `AUTO_KILLED:${this.sourcesFailed}-sources-failed`;
    }
    if (this.consecutiveLlmErrors >= this.budgets.maxConsecutiveLlmErrors) {
      return `AUTO_KILLED:${this.consecutiveLlmErrors}-consecutive-llm-errors`;
    }
    if (this.llmCalls >= this.budgets.maxLlmCallsPerSweep) {
      return 'AUTO_KILLED:llm-call-budget-reached';
    }
    return null;
  }
}
