'use strict';
// Bounty Scout — profile loader (profile.yaml, blueprint §1).
// The agent reads the profile every sweep; judges may edit it to test
// whether the agent really follows it. Missing sections fall back to the
// blueprint defaults so a partial edit never crashes a sweep.

import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';

export function loadProfile(rootDir) {
  const file = path.join(rootDir, 'profile.yaml');
  const raw = fs.readFileSync(file, 'utf8');
  const doc = YAML.parse(raw) || {};
  return {
    version: doc.version ?? 1,
    owner: doc.owner ?? '',
    niche: {
      name: doc.niche?.name ?? 'Web business logic — IDOR / auth / access control',
      window: doc.niche?.window ?? '',
      description: doc.niche?.description ?? '',
      keywords_positive: doc.niche?.keywords_positive ?? [],
      keywords_negative: doc.niche?.keywords_negative ?? [],
    },
    platforms_preferred: doc.platforms_preferred ?? [],
    hard_filters: doc.hard_filters ?? { skip_if_any: [] },
    rewards: {
      min_reward_alert_usd: doc.rewards?.min_reward_alert_usd ?? 100,
      min_reward_digest_usd: doc.rewards?.min_reward_digest_usd ?? 50,
    },
    scoring: {
      llm_weight: doc.scoring?.llm_weight ?? 1.0,
      keyword_bonus: doc.scoring?.keyword_bonus ?? 1,
      web_scope_bonus: doc.scoring?.web_scope_bonus ?? 1,
      smart_contract_penalty: doc.scoring?.smart_contract_penalty ?? 2,
      max_score: doc.scoring?.max_score ?? 10,
      min_score: doc.scoring?.min_score ?? 0,
    },
    thresholds: {
      instant_alert: doc.thresholds?.instant_alert ?? 8,
      daily_digest: doc.thresholds?.daily_digest ?? 5,
      silent_archive: doc.thresholds?.silent_archive ?? 5,
      confidence_gate: doc.thresholds?.confidence_gate ?? 0.6,
    },
    alerts: {
      max_instant_alerts_per_sweep: doc.alerts?.max_instant_alerts_per_sweep ?? 5,
      digest_time_wib: doc.alerts?.digest_time_wib ?? '08:00',
      telegram_enabled: doc.alerts?.telegram_enabled ?? false,
    },
    budgets: {
      max_llm_calls_per_sweep: doc.budgets?.max_llm_calls_per_sweep ?? 10,
      max_sweep_minutes: doc.budgets?.max_sweep_minutes ?? 10,
      max_sources_failed_before_abort: doc.budgets?.max_sources_failed_before_abort ?? 3,
      daily_token_cap_fraction: doc.budgets?.daily_token_cap_fraction ?? 0.8,
    },
  };
}
