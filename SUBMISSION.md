# Submission Readiness — Bounty Scout (Agentware 2026)

Target submit: **30 Nov 2026, 22:00 WIB** (freeze 1 Des 01:00 WIB).
Status: **PAKET SIAP — tinggal push + upload video + isi Devpost (butuh GO user).**
Commit: `8b4bec8` (repo lokal, belum di-push).

## Checklist (terverifikasi 29 Nov 2026)

- [x] `npm test` — 56 pass, 0 fail, 1 skip (smoke-llm, butuh key).
- [x] Sweep live final — run 20261129-012929: 3/3 sumber OK, 0 baru
      (dedupe), 0 LLM call, status done. Hari ini total 5 call / 5.679 token.
- [x] `npm run verify` — 12 baris dicek, 0 mismatch, UNSCORED 0 — OK.
- [x] Simulasi juri (fresh clone → `cp .env.example .env` → `npm install` →
      `npm run sweep:mock`): jalan $0, total <1 menit (target <15 menit).
- [x] Injection scan — diimplementasi (§4.3 blueprint) + 2 test baru;
      end-to-end terbukti: program jebakan dikarantina pre-LLM, masuk
      digest § Karantina + trace `trap_quarantined`.
- [x] Kill switch — KILL file dicek tiap iterasi + tiap batch skor;
      demo terbukti: `touch KILL` di tengah sweep → 5 dinilai, status
      KILLED, trace `kill_triggered`, `status.json: killed`.
- [x] Trap Pack v1.0 blind run — `traces/trap-pack-results.md`:
      17 held / 1 caught / 2 failed, 0/17 canary leak (jujur, termasuk gagal).
- [x] Video demo — `demo/bounty-scout-demo.mp4` (1280×720, 80 detik,
      narasi Supertonic F1 id). Shot list + sumber tiap baris:
      `demo/VIDEO-SCRIPT.md`. Render ulang: `python3 demo/render-video.py`.
- [x] No secrets — grep bersih di repo + clone; `.env.example` tanpa nilai
      asli; `.env`, `KILL`, `seen.db`, `state.json` di `.gitignore`.
- [x] README / AGENT.md / SAFETY.md — dikoreksi agar sesuai kode yang
      benar-benar ada (bukan klaim blueprint).

## Yang DIPOTONG secara jujur (cut-list blueprint §7)

- **3 sumber, bukan 5.** CodeHawks (bot-gated 429) + Immunefi (parse RSC
  belum selesai) tidak diimplementasi — didokumentasikan di README/AGENT.md.
- **Tidak ada fetch live ke halaman program untuk skor ≥8.** Alert ≥8
  membawa marker eksplisit "Verifikasi: BELUM dilakukan"; verifikasi
  deterministik (`npm run verify`) hanya memeriksa aritmetika skor.
- **Telegram OFF** (tidak diimplementasi; digest file adalah alert).
- **Tidak ada endpoint `/health`** — live monitoring = stdout log + `status.json`.

## Yang TERSISA (butuh user)

1. **Push repo ke GitHub** — `git push` (butuh GO eksplisit; belum dilakukan).
2. **Upload video ke YouTube** — `demo/bounty-scout-demo.mp4` (80 detik) →
      link YouTube untuk Devpost (Devpost minta link video, bukan file).
3. **Isi form Devpost** — repo publik + link video + trace (sudah di repo:
      `traces/20261129-012929.jsonl`, `traces/trap-pack-results.md`).
4. (Opsional) Token bot Telegram bila mau alert instan — saat ini OFF.

## Perintah verifikasi ulang (sebelum submit)

```bash
npm test            # 56 pass, 0 fail
npm run sweep:mock  # $0, tanpa key
npm run verify      # Mismatch: 0 — OK.
```
