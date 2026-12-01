/**
 * cli.test.ts — the session-viewer CLI's argument parser and picker logic.
 *
 * Everything that touches a terminal, the browser or the renderer is injected
 * through `CliDeps`, so this suite is hermetic: it never prompts, never opens a
 * browser, and never reads the developer's real ~/.pi/agent/sessions (the one
 * path-dependent case builds its own tree under a temp dir).
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  MENU_LIMIT,
  USAGE,
  formatMenu,
  listRecentSessions,
  parseArgs,
  parseSelection,
  runCli,
  sessionsDir,
  type CliDeps,
} from "./cli.ts";

let tmpDir: string;

before(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "xfer-session-cli-test-"));
});

after(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

interface Recorded {
  stdout: string[];
  stderr: string[];
  calls: string[];
  attempted: string[];
}

function harness(options: {
  answers?: string[];
  tty?: boolean;
  sessions?: string[];
  generateError?: Error;
  tempPath?: string;
  outputPath?: string;
  sessionsRoot?: string;
} = {}): { deps: Partial<CliDeps>; recorded: Recorded } {
  const recorded: Recorded = { stdout: [], stderr: [], calls: [], attempted: [] };
  const answers = [...(options.answers ?? [])];
  const deps: Partial<CliDeps> = {
    isTty: () => options.tty ?? true,
    prompt: async (question: string) => {
      recorded.calls.push(`prompt:${question}`);
      return answers.shift() ?? "";
    },
    listSessions: (dir: string, limit?: number) => {
      recorded.calls.push(`list:${dir}:${limit ?? MENU_LIMIT}`);
      return options.sessions ?? [];
    },
    sessionsDir: () => options.sessionsRoot ?? path.join(tmpDir, "agent", "sessions"),
    tempSnapshotPath: () => {
      recorded.calls.push("temp");
      return options.tempPath ?? path.join(tmpDir, "snapshot.html");
    },
    sweepOldSnapshots: async () => {
      recorded.calls.push("sweep");
    },
    generateSnapshot: async (opts) => {
      recorded.calls.push(`generate:${opts.sessionFile}:${opts.outputPath}:${opts.themeName ?? "(default)"}`);
      recorded.attempted.push(opts.sessionFile);
      if (options.generateError) throw options.generateError;
      return { outputPath: options.outputPath ?? opts.outputPath };
    },
    stdout: (line: string) => recorded.stdout.push(line),
    stderr: (line: string) => recorded.stderr.push(line),
  };
  return { deps, recorded };
}

function writeSession(name: string, ageMs = 0): string {
  const file = path.join(tmpDir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  const stamp = new Date(Date.now() - ageMs);
  fs.utimesSync(file, stamp, stamp);
  return file;
}

describe("session-view cli: argument parsing", () => {
  it("parses a session file with output and theme", () => {
    assert.deepEqual(parseArgs(["session.jsonl", "-o", "out.html", "--theme", "dark"]), {
      sessionFile: "session.jsonl",
      outputPath: "out.html",
      themeName: "dark",
      help: false,
    });
  });

  it("defaults to no arguments", () => {
    assert.deepEqual(parseArgs([]), { help: false });
  });

  it("accepts --out as the long form and --help", () => {
    assert.equal(parseArgs(["--out", "x.html"]).outputPath, "x.html");
    assert.equal(parseArgs(["-h"]).help, true);
    assert.equal(parseArgs(["--help"]).help, true);
  });

  it("rejects an option without its value and an unknown flag", () => {
    assert.throws(() => parseArgs(["-o"]), /-o needs a path/);
    assert.throws(() => parseArgs(["--theme"]), /--theme needs a name/);
    assert.throws(() => parseArgs(["--nope"]), /unknown option: --nope/);
  });

  it("rejects a second positional argument", () => {
    assert.throws(() => parseArgs(["a.jsonl", "b.jsonl"]), /unexpected extra argument: b\.jsonl/);
  });
});

describe("session-view cli: session menu", () => {
  it("lists .jsonl files newest first and caps the menu", () => {
    const root = path.join(tmpDir, "menu");
    writeSession("menu/old/deep.jsonl", 60_000);
    writeSession("menu/newer.jsonl", 1_000);
    writeSession("menu/newest.jsonl", 0);
    fs.writeFileSync(path.join(root, "notes.txt"), "");
    const listed = listRecentSessions(root, 2);
    assert.deepEqual(listed, [path.join(root, "newest.jsonl"), path.join(root, "newer.jsonl")]);
  });

  it("returns nothing for a missing directory", () => {
    assert.deepEqual(listRecentSessions(path.join(tmpDir, "absent")), []);
  });

  it("numbers the menu from 1", () => {
    assert.equal(formatMenu(["/a.jsonl", "/b.jsonl"]), "  1) /a.jsonl\n  2) /b.jsonl");
  });

  it("maps a menu answer to an index and rejects junk", () => {
    assert.equal(parseSelection("1", 3), 0);
    assert.equal(parseSelection(" 3 \n", 3), 2);
    assert.throws(() => parseSelection("0", 3), /out of range/);
    assert.throws(() => parseSelection("4", 3), /out of range/);
    assert.throws(() => parseSelection("two", 3), /not a menu number/);
  });

  it("derives the sessions directory from PI_AGENT_DIR", () => {
    assert.equal(sessionsDir({ PI_AGENT_DIR: "/tmp/pi-agent-x" }), path.join("/tmp/pi-agent-x", "sessions"));
  });

  it("falls back to ~/.pi/agent/sessions", () => {
    assert.equal(sessionsDir({}), path.join(os.homedir(), ".pi", "agent", "sessions"));
  });
});

describe("session-view cli: run", () => {
  it("prints usage on --help and exits 0", async () => {
    const { deps, recorded } = harness();
    assert.equal(await runCli(["--help"], deps), 0);
    assert.equal(recorded.stdout[0], USAGE);
  });

  it("refuses without a session file and without a terminal", async () => {
    const { deps, recorded } = harness({ tty: false });
    assert.equal(await runCli([], deps), 1);
    assert.match(recorded.stderr[0]!, /no session file given and no terminal/);
    assert.doesNotMatch(recorded.calls.join(","), /list:|temp|generate:/);
  });

  it("renders an explicit session file to the temp path", async () => {
    const session = writeSession("explicit.jsonl");
    const { deps, recorded } = harness();
    assert.equal(await runCli([session], deps), 0);
    assert.deepEqual(recorded.calls, ["sweep", "temp", `generate:${session}:${path.join(tmpDir, "snapshot.html")}:(default)`]);
    assert.equal(recorded.stdout[0], `wrote ${path.join(tmpDir, "snapshot.html")}`);
  });

  it("honours -o and --theme", async () => {
    const session = writeSession("themed.jsonl");
    const out = path.join(tmpDir, "out.html");
    const { deps, recorded } = harness();
    assert.equal(await runCli([session, "-o", out, "--theme", "light"], deps), 0);
    assert.deepEqual(recorded.calls, ["sweep", `generate:${session}:${out}:light`]);
  });

  it("picks from the menu on a terminal", async () => {
    const root = path.join(tmpDir, "agent", "sessions");
    const sessions = [writeSession("agent/sessions/second.jsonl"), writeSession("agent/sessions/first.jsonl")];
    const { deps, recorded } = harness({ sessions, answers: ["2"], sessionsRoot: root });
    assert.equal(await runCli([], deps), 0);
    assert.equal(recorded.calls[0], `list:${root}:${MENU_LIMIT}`);
    assert.equal(recorded.stdout[0], `  1) ${sessions[0]}\n  2) ${sessions[1]}`);
    assert.equal(recorded.attempted[0], sessions[1]);
  });

  it("cancels on a blank menu answer", async () => {
    const sessions = [writeSession("agent/sessions/only.jsonl")];
    const { deps, recorded } = harness({ sessions, answers: ["  "] });
    assert.equal(await runCli([], deps), 1);
    assert.match(recorded.stderr[0]!, /cancelled/);
    assert.ok(!recorded.calls.some((call) => call.startsWith("generate:")));
  });

  it("reports a bad menu answer", async () => {
    const sessions = [writeSession("agent/sessions/only-two.jsonl")];
    const { deps, recorded } = harness({ sessions, answers: ["9"] });
    assert.equal(await runCli([], deps), 1);
    assert.match(recorded.stderr[0]!, /out of range/);
  });

  it("says so when there are no sessions to pick from", async () => {
    const { deps, recorded } = harness({ sessions: [] });
    assert.equal(await runCli([], deps), 1);
    assert.match(recorded.stderr[0]!, /no session files \(\*\.jsonl\) under/);
  });

  it("refuses a session file that is not on disk", async () => {
    const { deps, recorded } = harness();
    assert.equal(await runCli([path.join(tmpDir, "missing.jsonl")], deps), 1);
    assert.match(recorded.stderr[0]!, /no such session file/);
  });

  it("surfaces a render failure as exit 1", async () => {
    const session = writeSession("broken.jsonl");
    const { deps, recorded } = harness({ generateError: new Error("render exploded") });
    assert.equal(await runCli([session], deps), 1);
    assert.match(recorded.stderr[0]!, /render exploded/);
  });
});
