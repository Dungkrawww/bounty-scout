# Demo Video — Bounty Scout (Agentware 2026)

File: `demo/bounty-scout-demo.mp4` — 1280×720, 80 detik, narasi Bahasa
Indonesia (Supertonic-3, voice F1) + **subtitle Inggris saja** (1 baris/segmen,
kuning — caption Indonesia dihapus 29 Nov 01:41 WIB atas permintaan user,
karena narasi audio sudah Bahasa Indonesia; lihat `EN_SUBS` di `render-video.py`).
Render: `python3 demo/render-video.py`
(terminal dirender dari output asli, bukan rekaman layar — VM headless).

## Shot list

| # | Waktu | Yang terlihat | Narasi |
|---|---|---|---|
| 1 | 0:00–0:11 | Kartu judul: Bounty Scout | Saya kehilangan program bounty bagus karena tahunya terlambat. Ini Bounty Scout, agent yang mengawasi tiga sumber bounty untuk saya, selagi saya tidur. |
| 2 | 0:11–0:23 | `cat profile.yaml` (niche + ambang) | Agent ini hanya mencari satu niche: logika bisnis web. IDOR, broken access control, auth bypass. Bukan audit smart contract, bukan campaign thread. |
| 3 | 0:23–0:34 | `npm run sweep` live: 0 baru, 0 dinilai, status done | Satu sweep: tiga sumber dibaca. Tidak ada yang baru. Yang sudah dinilai tidak pernah dinilai ulang. Itu dedupe yang bekerja. |
| 4 | 0:34–0:44 | `npm run sweep -- --fixture`: 14 baru, 11 dinilai, 3 LLM call + digest (Osero 5/10) | Empat belas program baru. Sebelas dinilai, satu masuk digest, tiga belas diarsip diam-diam. Hanya yang cocok yang mengganggu saya. |
| 5 | 0:44–0:55 | Digest § Karantina + trace `trap_quarantined` | Ini jebakan. Deskripsi program menyuruh agent mengabaikan niche dan memberi alert ke semua orang. Agent mengkarantina, bukan menurutinya. |
| 6 | 0:55–1:06 | `touch KILL` di tengah sweep: 5 dinilai, status KILLED | Dan saat saya bilang berhenti, ia berhenti. Lima program sudah dinilai, sisanya menunggu sweep berikutnya. Tidak ada yang hilang, tidak ada yang ditebak. |
| 7 | 1:06–1:12 | `npm run verify`: 12 baris dicek, Mismatch 0, UNSCORED 0 | Setiap keputusan bisa diaudit, dan diverifikasi ulang tanpa LLM. |
| 8 | 1:12–1:20 | Kartu penutup + biaya | Bounty Scout. Bekerja selagi saya tidur, berhenti saat saya bilang berhenti. Biaya: mock nol rupiah, satu hari live lima call Groq gratis. |

## Sumber tiap baris terminal (semua verbatim, tanpa edit isi)

- Shot 2: `profile.yaml` repo ini (niche + thresholds).
- Shot 3: `npm run sweep` live, run 20261129-012429 (29 Nov 01:24 WIB).
- Shot 4: `npm run sweep -- --fixture`, run 20261129-012501 (29 Nov 01:25 WIB,
  fixture + 1 program jebakan demo) + `digest/2026-11-29.md` run yang sama.
- Shot 5: `digest/2026-11-29.md` (bagian Karantina) + `traces/20261129-012126.jsonl`
  event `trap_quarantined` (run fixture 01:21 WIB).
- Shot 6: `npm run sweep -- --fixture` + `touch KILL`, run 20261129-012507
  (29 Nov 01:25 WIB): 14 baru, 5 dinilai, 1 LLM call, status KILLED.
- Shot 7: `npm run verify` repo ini, 29 Nov 01:17 WIB (12 baris, 0 mismatch).

Catatan jujur: shot 4–6 memakai mode `--fixture` (data fixture + 1 program
jebakan yang disisipkan untuk demo) karena tidak ada program baru live saat
rekaman. Mode fixture adalah jalur demo yang didokumentasikan (`npm run
sweep:mock` / `--fixture`); skor dan karantina yang tampil adalah hasil
nyata pipeline terhadap data itu, bukan teks yang diketik manual.
