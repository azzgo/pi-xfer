/**
 * Snapshot temp files: one per `/xfer view session`, named so that a later run
 * can sweep the leftovers without keeping a registry.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const SNAPSHOT_PREFIX = "xfer-session-";
export const SNAPSHOT_SUFFIX = ".html";
export const SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const SNAPSHOT_PATTERN = /^xfer-session-\d{8}-\d{6}-[0-9a-f]{6}\.html$/;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function snapshotStamp(now: Date = new Date()): string {
  const day = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const clock = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${day}-${clock}`;
}

export function tempSnapshotPath(dir: string = os.tmpdir(), now: Date = new Date()): string {
  return path.join(dir, `${SNAPSHOT_PREFIX}${snapshotStamp(now)}-${randomBytes(3).toString("hex")}${SNAPSHOT_SUFFIX}`);
}

export function sweepOldSnapshots(maxAgeMs: number = SNAPSHOT_MAX_AGE_MS, dir: string = os.tmpdir()): string[] {
  const removed: string[] = [];
  const cutoff = Date.now() - maxAgeMs;
  for (const name of fs.readdirSync(dir)) {
    if (!SNAPSHOT_PATTERN.test(name)) continue;
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).mtimeMs >= cutoff) continue;
      fs.rmSync(file, { force: true });
      removed.push(file);
    } catch {
      continue;
    }
  }
  return removed;
}
