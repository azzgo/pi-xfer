/**
 * temp.test.ts — snapshot naming and the 24h sweep, inside a fresh mkdtemp so
 * the real os.tmpdir() is never scanned or pruned by a test.
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, it } from "node:test";
import { SNAPSHOT_MAX_AGE_MS, snapshotStamp, sweepOldSnapshots, tempSnapshotPath } from "./temp.ts";

const SNAPSHOT_NAME = /^xfer-session-\d{8}-\d{6}-[0-9a-f]{6}\.html$/;
const tmpDirs: string[] = [];

afterEach(() => {
  while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

function workspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-session-view-temp-"));
  tmpDirs.push(dir);
  return dir;
}

function aged(dir: string, name: string, ageMs: number): string {
  const file = path.join(dir, name);
  fs.writeFileSync(file, "<html></html>", "utf8");
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
  return file;
}

describe("tempSnapshotPath", () => {
  it("uses the documented name shape", () => {
    const dir = workspace();
    const file = tempSnapshotPath(dir);
    assert.equal(path.dirname(file), dir);
    assert.match(path.basename(file), SNAPSHOT_NAME);
  });

  it("formats the stamp from the given clock", () => {
    assert.equal(snapshotStamp(new Date(2026, 0, 2, 3, 4, 5)), "20260102-030405");
    const file = tempSnapshotPath("/tmp/x", new Date(2026, 11, 31, 23, 59, 58));
    assert.match(path.basename(file), /^xfer-session-20261231-235958-[0-9a-f]{6}\.html$/);
  });

  it("produces a fresh path each call", () => {
    const dir = workspace();
    const files = new Set(Array.from({ length: 20 }, () => tempSnapshotPath(dir)));
    assert.equal(files.size, 20);
  });
});

describe("sweepOldSnapshots", () => {
  it("deletes only stale snapshots", () => {
    const dir = workspace();
    const stale = aged(dir, "xfer-session-20200101-000000-abcdef.html", SNAPSHOT_MAX_AGE_MS + 60_000);
    const fresh = aged(dir, "xfer-session-20200101-000000-111111.html", 60_000);
    const unrelated = aged(dir, "session.jsonl", SNAPSHOT_MAX_AGE_MS + 60_000);
    const wrongSuffix = aged(dir, "xfer-session-20200101-000000-222222.txt", SNAPSHOT_MAX_AGE_MS + 60_000);

    const removed = sweepOldSnapshots(SNAPSHOT_MAX_AGE_MS, dir);

    assert.deepEqual(removed, [stale]);
    assert.equal(fs.existsSync(stale), false);
    for (const kept of [fresh, unrelated, wrongSuffix]) assert.equal(fs.existsSync(kept), true);
  });

  it("deletes nothing in an empty or fully fresh directory", () => {
    const dir = workspace();
    assert.deepEqual(sweepOldSnapshots(SNAPSHOT_MAX_AGE_MS, dir), []);
    aged(dir, "xfer-session-20200101-000000-abcdef.html", 1_000);
    assert.deepEqual(sweepOldSnapshots(SNAPSHOT_MAX_AGE_MS, dir), []);
    assert.equal(fs.readdirSync(dir).length, 1);
  });

  it("honours a caller-supplied maxAge", () => {
    const dir = workspace();
    const file = aged(dir, "xfer-session-20200101-000000-abcdef.html", 5_000);
    assert.deepEqual(sweepOldSnapshots(60_000, dir), []);
    assert.deepEqual(sweepOldSnapshots(1_000, dir), [file]);
  });
});
