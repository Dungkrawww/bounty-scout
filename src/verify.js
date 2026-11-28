'use strict';
// Bounty Scout — deterministic verifier (Day 1 §8).
//
// Recomputes every stored score from seen.db and cross-checks the latest
// digest — with NO LLM call and NO network fetch. Two layers:
//
//   1. Score recompute: for each scored row, rebuild the program (title +
//      text + reward from `seen`, llm_score from `scored`) and re-run the
//      deterministic scorer (adjustScore + decide). Rows scored before §8
//      have no llm_score/text stored — those get a legacy check only
//      (decision consistent with stored score + confidence, score in
//      range, and inside llm_score ±2 bounds when llm_score is known).
//   2. Digest cross-check: every >=8 entry in the digest must match a
//      scored row (same score, decision instant_alert), every scored
//      instant_alert row must appear in the digest, and the header alert
//      count must match the entries. Every >=8 entry must also carry the
//      explicit marker "Verifikasi: BELUM dilakukan" — the live cross-check
//      against the program page has NOT been done, so the digest must say
//      so. A missing marker is patched in place and reported as fixed
//      (not a mismatch).
//
// Exit code (CLI): 0 when everything checks out, 1 when any mismatch is
// found. A patched marker is not a mismatch.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Dedupe } from './dedupe.js';
import { adjustScore, decide } from './scorer.js';
import { loadProfile } from './profile.js';
import { loadEnv } from './sweep.js';
import { todayWib, isoWib } from './trace.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const VERIFICATION_MARKER =
  'Verifikasi: BELUM dilakukan (belum ada verifikasi manual ke halaman program aslinya).';

function sameSet(a, b) {
  const sa = [...new Set(a || [])].sort();
  const sb = [...new Set(b || [])].sort();
  return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
}

// Parse the "Alert instan (skor >= 8)" section of a digest.
// Returns { runId, headerAlerts, alerts: [{title, link, score, lineIndex, hasMarker}] }.
export function parseDigestAlerts(text) {
  const lines = String(text || '').split('\n');
  const runMatch = String(text || '').match(/^Sweep:\s*(\S+)\s*\|/m);
  const headerMatch = String(text || '').match(/Alert instan:\s*(\d+)/);
  const alerts = [];
  let inSection = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^## 🚨 Alert instan/.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && /^## /.test(line)) break;
    if (!inSection) continue;
    const m = line.match(/^- (?:\[(.+?)\]\((.+?)\)|(.+?)) — (\d+)\/10/);
    if (!m) continue;
    const title = (m[1] || m[3] || '').trim();
    const link = m[2] || null;
    const score = Number(m[4]);
    const hasMarker = [lines[i + 1], lines[i + 2]].some(
      (l) => typeof l === 'string' && l.includes('Verifikasi: BELUM dilakukan'),
    );
    alerts.push({ title, link, score, lineIndex: i, hasMarker });
  }
  return {
    runId: runMatch ? runMatch[1] : null,
    headerAlerts: headerMatch ? Number(headerMatch[1]) : null,
    alerts,
  };
}

// Append a `verify` event to an existing run trace (traces/<runId>.jsonl).
// Silent no-op when the trace file does not exist — the printed report is
// the record then.
export function appendVerifyEvent(rootDir, runId, report) {
  const file = path.join(rootDir, 'traces', `${runId}.jsonl`);
  try {
    const existing = fs.readFileSync(file, 'utf8');
    const seq = existing.split('\n').filter((l) => l.trim()).length + 1;
    const line = {
      ts: isoWib(),
      run_id: runId,
      seq,
      type: 'verify',
      data: {
        ok: report.ok,
        rows_checked: report.rowsChecked,
        full_recompute: report.full,
        legacy: report.legacy,
        mismatches: report.mismatches.length,
        fixed_markers: report.fixed.length,
        alerts_checked: report.alertsChecked,
        unscored: report.unscored,
      },
    };
    fs.appendFileSync(file, JSON.stringify(line) + '\n');
  } catch {
    // No trace file for this run — nothing to append to.
  }
}

// Run the verification. `dedupe` may be an already-open Dedupe instance
// (the sweep passes its own); otherwise one is opened and closed here.
// `fix` (default true) patches missing "Verifikasi: BELUM dilakukan"
// markers in the digest in place.
export function verifyDigest({ rootDir, dbPath = null, digestFile = null, profile, dedupe = null, fix = true } = {}) {
  const ownDedupe = !dedupe;
  const db = dedupe || new Dedupe(dbPath || path.join(rootDir, 'seen.db'));
  const file = digestFile || path.join(rootDir, 'digest', `${todayWib()}.md`);
  const report = {
    ok: false,
    digestFile: file,
    runId: null,
    headerAlerts: null,
    rowsChecked: 0,
    full: 0,
    legacy: 0,
    alertsChecked: 0,
    unscored: 0,
    mismatches: [],
    fixed: [],
    error: null,
  };
  try {
    let digestText;
    try {
      digestText = fs.readFileSync(file, 'utf8');
    } catch {
      report.error = `digest not found: ${file}`;
      return report;
    }
    const parsed = parseDigestAlerts(digestText);
    report.runId = parsed.runId;
    report.headerAlerts = parsed.headerAlerts;
    report.alertsChecked = parsed.alerts.length;

    // 1. Recompute every scored row.
    const rows = db.listScored();
    report.rowsChecked = rows.length;
    for (const row of rows) {
      const hasFull =
        row.llm_score !== null && row.llm_score !== undefined &&
        row.text !== null && row.text !== undefined;
      if (hasFull) {
        report.full += 1;
        const program = { id: row.id, title: row.title, text: row.text, reward: row.reward };
        const recomputed = adjustScore(
          { score: row.llm_score, confidence: row.confidence },
          program,
          profile,
          row.flags,
        );
        const decision = decide(recomputed.score, row.confidence, profile);
        if (
          recomputed.score !== row.score ||
          decision !== row.decision ||
          !sameSet(recomputed.flags, row.flags)
        ) {
          report.mismatches.push({
            id: row.id,
            title: row.title,
            kind: 'score_mismatch',
            stored: { score: row.score, decision: row.decision, flags: row.flags },
            recomputed: { score: recomputed.score, decision, flags: recomputed.flags },
          });
        }
      } else {
        report.legacy += 1;
        const issues = [];
        if (row.score < 0 || row.score > 10) issues.push(`score ${row.score} out of range 0-10`);
        if (row.confidence < 0 || row.confidence > 1) issues.push(`confidence ${row.confidence} out of range 0-1`);
        const decision = decide(row.score, row.confidence, profile);
        if (decision !== row.decision) issues.push(`decision stored ${row.decision} != recomputed ${decision}`);
        if (row.llm_score !== null && row.llm_score !== undefined) {
          if (row.score < row.llm_score - 2 || row.score > row.llm_score + 2) {
            issues.push(`score ${row.score} outside llm_score ${row.llm_score} ±2 bounds`);
          }
          if (row.flags.includes('unpriced') && row.score > 7) {
            issues.push('unpriced score above cap 7');
          }
        }
        if (issues.length > 0) {
          report.mismatches.push({ id: row.id, title: row.title, kind: 'legacy_mismatch', issues });
        }
      }
    }

    // 2. Digest cross-check.
    const byTitle = new Map(rows.map((r) => [r.title, r]));
    const lines = digestText.split('\n');
    let patched = false;
    for (const alert of parsed.alerts) {
      const row = byTitle.get(alert.title);
      if (!row) {
        report.mismatches.push({ title: alert.title, kind: 'digest_alert_not_scored', score: alert.score });
      } else {
        if (row.score !== alert.score) {
          report.mismatches.push({
            title: alert.title,
            kind: 'digest_score_mismatch',
            digestScore: alert.score,
            storedScore: row.score,
          });
        }
        if (row.decision !== 'instant_alert') {
          report.mismatches.push({
            title: alert.title,
            kind: 'digest_alert_not_instant',
            decision: row.decision,
          });
        }
      }
      if (!alert.hasMarker) {
        lines.splice(alert.lineIndex + 1 + report.fixed.length, 0, `  ${VERIFICATION_MARKER}`);
        report.fixed.push(alert.title);
        patched = true;
      }
    }
    const digestTitles = new Set(parsed.alerts.map((a) => a.title));
    for (const row of rows) {
      if (row.decision === 'instant_alert' && !digestTitles.has(row.title)) {
        report.mismatches.push({
          id: row.id,
          title: row.title,
          kind: 'alert_missing_from_digest',
          score: row.score,
        });
      }
    }
    if (parsed.headerAlerts !== null && parsed.headerAlerts !== parsed.alerts.length) {
      report.mismatches.push({
        kind: 'digest_header_count_mismatch',
        header: parsed.headerAlerts,
        entries: parsed.alerts.length,
      });
    }
    if (patched && fix) fs.writeFileSync(file, lines.join('\n'));

    report.unscored = db.countByStatus('unscored');
    report.ok = report.mismatches.length === 0;
    return report;
  } finally {
    if (ownDedupe) db.close();
  }
}

function printReport(report) {
  const out = [];
  out.push(`Verifikasi digest: ${report.digestFile}`);
  if (report.error) {
    out.push(`  ERROR: ${report.error}`);
    return out.join('\n');
  }
  out.push(`  Baris scored dicek: ${report.rowsChecked} (recompute penuh: ${report.full}, legacy: ${report.legacy})`);
  out.push(`  Alert >=8 di digest: ${report.alertsChecked} (marker diperbaiki: ${report.fixed.length})`);
  out.push(`  UNSCORED di seen.db: ${report.unscored}`);
  if (report.mismatches.length === 0) {
    out.push('  Mismatch: 0 — OK.');
  } else {
    out.push(`  Mismatch: ${report.mismatches.length}`);
    for (const m of report.mismatches) out.push(`    - ${m.kind}: ${m.title || m.id || ''} ${JSON.stringify(m)}`);
  }
  if (report.fixed.length > 0) {
    out.push('  Marker "Verifikasi: BELUM dilakukan" ditambahkan ke:');
    for (const t of report.fixed) out.push(`    - ${t}`);
  }
  return out.join('\n');
}

// CLI: node src/verify.js [--db <path>] [--digest <file>]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dbIdx = args.indexOf('--db');
  const dgIdx = args.indexOf('--digest');
  loadEnv(repoRoot);
  const profile = loadProfile(repoRoot);
  const report = verifyDigest({
    rootDir: repoRoot,
    dbPath: dbIdx !== -1 ? args[dbIdx + 1] : null,
    digestFile: dgIdx !== -1 ? args[dgIdx + 1] : null,
    profile,
  });
  console.log(printReport(report));
  if (report.runId) appendVerifyEvent(repoRoot, report.runId, report);
  process.exit(report.ok ? 0 : 1);
}
