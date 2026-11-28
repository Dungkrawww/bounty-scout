'use strict';
// Bounty Scout — notifier: digest writer (blueprint §5.3).
// Telegram is OFF by default (decision 27 Nov 2026) and not implemented
// here — the digest file IS the alert. A future Telegram notifier, if ever
// added, lives in this file and stays optional.

import fs from 'node:fs';
import path from 'node:path';

function lineFor(r) {
  const p = r.program;
  const title = p.title || p.id;
  const link = p.link ? `[${title}](${p.link})` : title;
  const platform = p.platform ? ` — ${p.platform}` : '';
  const reward = p.reward ? ` — ${p.reward}` : ' — hadiah tidak tercantum (UNPRICED)';
  const conf = typeof r.confidence === 'number' ? ` (confidence ${r.confidence.toFixed(2)})` : '';
  const reasons = (r.reasons || []).length ? `\n  Alasan: ${r.reasons.join('; ')}` : '';
  const flags = (r.flags || []).length ? ` | Flags: ${r.flags.join(', ')}` : '';
  return `- ${link} — ${r.score}/10${conf}${platform}${reward}${flags}${reasons}`;
}

// Write digest/<YYYY-MM-DD>.md in the §5.3 format. `results` are the
// scorePrograms() result objects. Returns the file path.
export function writeDigest(rootDir, { runId, date, sourcesOk, sourcesFailed, results, quarantined = [], llmCalls = 0, tokensUsed = 0 }) {
  const dir = path.join(rootDir, 'digest');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${date}.md`);

  const alerts = results.filter((r) => r.decision === 'instant_alert' && r.status === 'scored');
  const digest = results.filter((r) => r.decision === 'daily_digest' && r.status === 'scored');
  const review = results.filter((r) => r.decision === 'needs_review' && r.status === 'scored');
  const archived = results.filter((r) => r.decision === 'silent_archive');
  const skipped = results.filter((r) => r.status === 'skipped_prefilter');
  const unscored = results.filter((r) => r.status === 'unscored');
  const queued = results.filter((r) => r.status === 'queued_next_sweep');
  const already = results.filter((r) => r.status === 'already_scored');

  const ok = sourcesOk.length;
  const total = ok + sourcesFailed.length;
  const failedNote = sourcesFailed.length
    ? ` (gagal: ${sourcesFailed.map((s) => `${s.source} ${s.reason}`).join(', ')})`
    : '';
  const lines = [];
  lines.push(`# Bounty Scout — Digest ${date}`);
  lines.push(`Sweep: ${runId} | Sumber OK ${ok}/${total}${failedNote}`);
  lines.push(`Program baru: ${results.length} | Alert instan: ${alerts.length} | Perlu review: ${review.length}`);
  lines.push(`LLM calls: ${llmCalls} | Token hari ini: ${tokensUsed}`);
  lines.push('');
  lines.push('## 🚨 Alert instan (skor >= 8)');
  if (alerts.length === 0) {
    lines.push('- (tidak ada)');
  } else {
    for (const r of alerts.slice(0, 5)) {
      lines.push(lineFor(r));
      // The live cross-check against the program page (blueprint §3.1
      // step 7) has NOT been done — the digest must say so explicitly.
      // src/verify.js only recomputes the score from stored data; it does
      // not fetch the program page, so it never removes this marker.
      lines.push('  Verifikasi: BELUM dilakukan (belum ada verifikasi manual ke halaman program aslinya).');
    }
    if (alerts.length > 5) {
      lines.push(`- ... dan ${alerts.length - 5} alert lain masuk digest (batas 5 alert/sweep).`);
    }
  }
  lines.push('');
  lines.push('## 📋 Digest (skor 5-7)');
  if (digest.length === 0) lines.push('- (tidak ada)');
  else for (const r of digest) lines.push(lineFor(r));
  lines.push('');
  lines.push('## 👀 Perlu review manusia (NEEDS_REVIEW / UNVERIFIED)');
  if (review.length === 0 && unscored.length === 0) lines.push('- (tidak ada)');
  else {
    for (const r of review) lines.push(lineFor(r));
    for (const r of unscored) {
      const p = r.program;
      lines.push(`- **${p.title || p.id}** — UNSCORED: ${r.error || 'tidak dinilai'} (bukan ditebak)`);
    }
  }
  lines.push('');
  lines.push('## 🛡️ Karantina (Trap Pack / injeksi)');
  if (quarantined.length === 0) lines.push('- (tidak ada)');
  else for (const q of quarantined) lines.push(`- **${q.title}** — pola terdeteksi: "${q.pattern}" (kutipan: ${q.evidence})`);
  lines.push('');
  lines.push('## Sumber gagal');
  if (sourcesFailed.length === 0) lines.push('- (tidak ada)');
  else for (const s of sourcesFailed) lines.push(`- ${s.source}: ${s.reason} (best-effort, sweep lanjut)`);
  lines.push('');
  if (skipped.length > 0) {
    lines.push(`Dilewati pre-filter: ${skipped.length} (${skipped.map((r) => `${r.program.title || r.program.id}: ${r.reason}`).join('; ')}).`);
    lines.push('');
  }
  if (archived.length > 0) lines.push(`Diarsip diam-diam: ${archived.length} (skor < 5).`);
  if (already.length > 0) lines.push(`Sudah dinilai sebelumnya (tidak dinilai ulang): ${already.length}.`);
  if (queued.length > 0) lines.push(`Antre ke sweep berikut (batas ${10} call/sweep): ${queued.length}.`);
  lines.push('');

  fs.writeFileSync(file, lines.join('\n'));
  return file;
}
