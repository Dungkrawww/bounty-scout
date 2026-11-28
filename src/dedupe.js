'use strict';
// Bounty Scout — dedupe store (seen.db, SQLite via node:sqlite).
// Three tables:
//   seen    — every program ever observed (id = dedupe key, e.g. RSS guid)
//   scored  — programs already scored, WITH the score stored. A program in
//             here is NEVER scored again, whatever the sweep.
//   alerted — programs already alerted (instant alert sent / digest written).
// The DB file lives at the repo root (seen.db, gitignored).

import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export class Dedupe {
  constructor(dbPath) {
    this.dbPath = dbPath;
    const dir = path.dirname(dbPath);
    if (dir) fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS seen (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        title TEXT,
        link TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new'
      );
      CREATE TABLE IF NOT EXISTS scored (
        id TEXT PRIMARY KEY,
        score INTEGER NOT NULL,
        confidence REAL NOT NULL,
        reasons TEXT NOT NULL,
        flags TEXT NOT NULL,
        decision TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        tokens INTEGER NOT NULL DEFAULT 0,
        scored_at TEXT NOT NULL,
        FOREIGN KEY (id) REFERENCES seen(id)
      );
      CREATE TABLE IF NOT EXISTS alerted (
        id TEXT PRIMARY KEY,
        alerted_at TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'digest',
        FOREIGN KEY (id) REFERENCES seen(id)
      );
    `);
  }

  isSeen(id) {
    return this.db.prepare('SELECT 1 FROM seen WHERE id = ?').get(id) !== undefined;
  }

  // Status of a seen row: 'new' (observed, no decision yet),
  // 'skipped_prefilter' (deterministically skipped — no re-decision needed),
  // 'unscored' (scoring was attempted but the LLM failed — retry later).
  // Returns null when the id was never seen.
  getSeenStatus(id) {
    const row = this.db.prepare('SELECT status FROM seen WHERE id = ?').get(id);
    return row ? row.status : null;
  }

  markStatus(id, status) {
    this.db.prepare('UPDATE seen SET status = ? WHERE id = ?').run(status, id);
  }

  markSeen(program, now = new Date().toISOString()) {
    this.db
      .prepare(
        `INSERT INTO seen (id, source, title, link, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at`,
      )
      .run(program.id, program.source, program.title || null, program.link || null, now, now);
  }

  getScored(id) {
    const row = this.db.prepare('SELECT * FROM scored WHERE id = ?').get(id);
    if (!row) return null;
    return {
      ...row,
      reasons: JSON.parse(row.reasons),
      flags: JSON.parse(row.flags),
    };
  }

  // wasScored is the gate: a program with a stored score is never re-scored.
  wasScored(id) {
    return this.getScored(id) !== null;
  }

  saveScored(id, result, now = new Date().toISOString()) {
    this.db
      .prepare(
        `INSERT INTO scored
           (id, score, confidence, reasons, flags, decision, provider, model, tokens, scored_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           score = excluded.score, confidence = excluded.confidence,
           reasons = excluded.reasons, flags = excluded.flags,
           decision = excluded.decision, provider = excluded.provider,
           model = excluded.model, tokens = excluded.tokens,
           scored_at = excluded.scored_at`,
      )
      .run(
        id,
        result.score,
        result.confidence,
        JSON.stringify(result.reasons || []),
        JSON.stringify(result.flags || []),
        result.decision,
        result.provider || null,
        result.model || null,
        result.tokens || 0,
        now,
      );
  }

  isAlerted(id) {
    return this.db.prepare('SELECT 1 FROM alerted WHERE id = ?').get(id) !== undefined;
  }

  markAlerted(id, channel = 'digest', now = new Date().toISOString()) {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO alerted (id, alerted_at, channel) VALUES (?, ?, ?)`,
      )
      .run(id, now, channel);
  }

  close() {
    this.db.close();
  }
}
