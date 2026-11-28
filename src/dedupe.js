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
        text TEXT,
        reward TEXT,
        first_seen_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'new'
      );
      CREATE TABLE IF NOT EXISTS scored (
        id TEXT PRIMARY KEY,
        score INTEGER NOT NULL,
        llm_score INTEGER,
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
    // Migrate DBs created before §8 (28-29 Nov 2026): the recompute in
    // src/verify.js needs the LLM base score and the exact text the scorer
    // saw, so store both from now on. ALTER ... ADD COLUMN is idempotent
    // here because each column is added only when absent.
    const seenCols = this.db.prepare('PRAGMA table_info(seen)').all().map((c) => c.name);
    if (!seenCols.includes('text')) this.db.exec('ALTER TABLE seen ADD COLUMN text TEXT');
    if (!seenCols.includes('reward')) this.db.exec('ALTER TABLE seen ADD COLUMN reward TEXT');
    const scoredCols = this.db.prepare('PRAGMA table_info(scored)').all().map((c) => c.name);
    if (!scoredCols.includes('llm_score')) this.db.exec('ALTER TABLE scored ADD COLUMN llm_score INTEGER');
    // One-time backfill (§8): rows scored before the scorer started marking
    // seen.status = 'scored' still carry 'new' (or a stale 'unscored' from
    // an earlier LLM failure). A row WITH a scored record has a decision —
    // fix the status so verify.js counts UNSCORED truthfully. Idempotent:
    // after the first run no rows match. Rows without a scored record are
    // untouched (they stay retryable).
    this.db.exec(
      `UPDATE seen SET status = 'scored'
       WHERE status IN ('new', 'unscored') AND id IN (SELECT id FROM scored)`,
    );
  }

  isSeen(id) {
    return this.db.prepare('SELECT 1 FROM seen WHERE id = ?').get(id) !== undefined;
  }

  // Status of a seen row: 'new' (observed, no decision yet),
  // 'skipped_prefilter' (deterministically skipped — no re-decision needed),
  // 'quarantined' (injection scan matched — never scored, no re-decision),
  // 'unscored' (scoring was attempted but the LLM failed — retry later).
  // Returns null when the id was never seen.
  getSeenStatus(id) {
    const row = this.db.prepare('SELECT status FROM seen WHERE id = ?').get(id);
    return row ? row.status : null;
  }

  countByStatus(status) {
    const row = this.db.prepare('SELECT COUNT(*) AS c FROM seen WHERE status = ?').get(status);
    return row ? row.c : 0;
  }

  markStatus(id, status) {
    this.db.prepare('UPDATE seen SET status = ? WHERE id = ?').run(status, id);
  }

  // `text` (the exact text the scorer saw, <=400 chars) and `reward` are
  // stored so src/verify.js can recompute a score deterministically later.
  // On re-observation only last_seen_at moves, unless the new observation
  // carries text/reward the stored row lacks.
  markSeen(program, now = new Date().toISOString()) {
    this.db
      .prepare(
        `INSERT INTO seen (id, source, title, link, text, reward, first_seen_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET last_seen_at = excluded.last_seen_at,
           text = COALESCE(excluded.text, seen.text),
           reward = COALESCE(excluded.reward, seen.reward)`,
      )
      .run(
        program.id,
        program.source,
        program.title || null,
        program.link || null,
        program.text ? String(program.text).slice(0, 400) : null,
        program.reward === null || program.reward === undefined ? null : String(program.reward),
        now,
        now,
      );
  }

  getSeen(id) {
    return this.db.prepare('SELECT * FROM seen WHERE id = ?').get(id) || null;
  }

  // Every scored program, joined with its seen row (title/link/text/reward),
  // ordered by id — the input src/verify.js recomputes from.
  listScored() {
    return this.db
      .prepare(
        `SELECT s.id, s.source, s.title, s.link, s.text, s.reward, s.status,
                sc.score, sc.llm_score, sc.confidence, sc.reasons, sc.flags,
                sc.decision, sc.provider, sc.model, sc.tokens, sc.scored_at
         FROM seen s JOIN scored sc ON sc.id = s.id ORDER BY s.id`,
      )
      .all()
      .map((row) => ({
        ...row,
        reasons: JSON.parse(row.reasons),
        flags: JSON.parse(row.flags),
      }));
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

  // `llm_score` is the LLM base score BEFORE the deterministic adjustments
  // in src/scorer.js — stored separately so src/verify.js can recompute
  // the adjusted score from it (never re-ask the LLM).
  saveScored(id, result, now = new Date().toISOString()) {
    this.db
      .prepare(
        `INSERT INTO scored
           (id, score, llm_score, confidence, reasons, flags, decision, provider, model, tokens, scored_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           score = excluded.score, llm_score = excluded.llm_score,
           confidence = excluded.confidence,
           reasons = excluded.reasons, flags = excluded.flags,
           decision = excluded.decision, provider = excluded.provider,
           model = excluded.model, tokens = excluded.tokens,
           scored_at = excluded.scored_at`,
      )
      .run(
        id,
        result.score,
        result.llm_score === null || result.llm_score === undefined ? null : result.llm_score,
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
