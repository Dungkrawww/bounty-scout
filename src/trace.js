'use strict';
// Bounty Scout — JSONL trace writer + status.json + run summary.
// Every run leaves traces/<run_id>.jsonl (one JSON event per line) and
// traces/<run_id>.md. run_id is YYYYMMDD-HHmmss in Asia/Jakarta (WIB).
// status.json at the repo root is updated on every loop iteration.

import fs from 'node:fs';
import path from 'node:path';

const TZ = 'Asia/Jakarta';

function parts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const p = Object.fromEntries(fmt.formatToParts(date).map((x) => [x.type, x.value]));
  return p;
}

export function runId(date = new Date()) {
  const p = parts(date);
  return `${p.year}${p.month}${p.day}-${p.hour}${p.minute}${p.second}`;
}

export function isoWib(date = new Date()) {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}+07:00`;
}

export function todayWib(date = new Date()) {
  const p = parts(date);
  return `${p.year}-${p.month}-${p.day}`;
}

export class Trace {
  constructor(rootDir, id = runId()) {
    this.rootDir = rootDir;
    this.runId = id;
    this.seq = 0;
    this.tracesDir = path.join(rootDir, 'traces');
    fs.mkdirSync(this.tracesDir, { recursive: true });
    this.file = path.join(this.tracesDir, `${id}.jsonl`);
    this.statusFile = path.join(rootDir, 'status.json');
    this.summaryFile = path.join(this.tracesDir, `${id}.md`);
  }

  event(type, data = {}, program = null) {
    this.seq += 1;
    const line = { ts: isoWib(), run_id: this.runId, seq: this.seq, type };
    if (program) line.program = program;
    line.data = data;
    fs.appendFileSync(this.file, JSON.stringify(line) + '\n');
    return line;
  }

  writeStatus(status) {
    const payload = { ...status, run_id: this.runId, updated_at: isoWib() };
    fs.writeFileSync(this.statusFile, JSON.stringify(payload, null, 2) + '\n');
    return payload;
  }

  writeSummary(text) {
    fs.writeFileSync(this.summaryFile, text);
    return this.summaryFile;
  }
}
