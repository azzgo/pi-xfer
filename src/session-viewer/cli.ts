import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createInterface } from "node:readline/promises";
import { isEntryPoint } from "../core/utils.ts";
import { generateSnapshot, type GenerateOptions } from "./generate.ts";
import { sweepOldSnapshots, tempSnapshotPath } from "./temp.ts";

export const MENU_LIMIT = 10;

export const USAGE = [
  "usage: session-view [<session.jsonl>] [-o <out.html>] [--theme <name>]",
  "",
  "  <session.jsonl>  session file to render; omit it to pick from a menu",
  "                   (interactive terminal only, 10 most recent sessions)",
  "  -o, --out        output html path (default: a temp file)",
  "  --theme          pi theme name (default: light)",
].join("\n");

export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

export interface CliArgs {
  sessionFile?: string;
  outputPath?: string;
  themeName?: string;
  help: boolean;
}

export function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index]!;
    if (token === "-h" || token === "--help") {
      args.help = true;
      continue;
    }
    if (token === "-o" || token === "--out") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) throw new CliUsageError(`${token} needs a path`);
      args.outputPath = value;
      index += 1;
      continue;
    }
    if (token === "--theme") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) throw new CliUsageError("--theme needs a name");
      args.themeName = value;
      index += 1;
      continue;
    }
    if (token.startsWith("-")) throw new CliUsageError(`unknown option: ${token}`);
    if (args.sessionFile !== undefined) throw new CliUsageError(`unexpected extra argument: ${token}`);
    args.sessionFile = token;
  }
  return args;
}

export function agentDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.PI_AGENT_DIR;
  return override !== undefined && override !== "" ? override : path.join(os.homedir(), ".pi", "agent");
}

export function sessionsDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(agentDir(env), "sessions");
}

function collectSessionFiles(dir: string, found: string[]): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSessionFiles(full, found);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) found.push(full);
  }
  return found;
}

export function listRecentSessions(dir: string, limit = MENU_LIMIT): string[] {
  const stamped = collectSessionFiles(dir, []).flatMap((file) => {
    try {
      return [{ file, mtime: fs.statSync(file).mtimeMs }];
    } catch {
      return [];
    }
  });
  return stamped
    .sort((a, b) => b.mtime - a.mtime)
    .slice(0, limit)
    .map((entry) => entry.file);
}

export function formatMenu(sessions: readonly string[]): string {
  return sessions.map((file, index) => `  ${index + 1}) ${file}`).join("\n");
}

export function parseSelection(answer: string, count: number): number {
  const trimmed = answer.trim();
  if (!/^\d+$/.test(trimmed)) throw new CliUsageError(`not a menu number: ${answer}`);
  const index = Number.parseInt(trimmed, 10) - 1;
  if (index < 0 || index >= count) throw new CliUsageError(`out of range: ${answer}`);
  return index;
}

export interface CliDeps {
  generateSnapshot: (opts: GenerateOptions) => Promise<{ outputPath: string }>;
  tempSnapshotPath: () => string;
  sweepOldSnapshots: () => Promise<void> | string[];
  listSessions: (dir: string, limit?: number) => string[];
  sessionsDir: () => string;
  isTty: () => boolean;
  prompt: (question: string) => Promise<string>;
  stdout: (line: string) => void;
  stderr: (line: string) => void;
}

async function askLine(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

function defaultDeps(): CliDeps {
  return {
    generateSnapshot,
    tempSnapshotPath,
    sweepOldSnapshots,
    listSessions: listRecentSessions,
    sessionsDir: () => sessionsDir(),
    isTty: () => Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY),
    prompt: askLine,
    stdout: (line) => process.stdout.write(`${line}\n`),
    stderr: (line) => process.stderr.write(`${line}\n`),
  };
}

async function pickSession(deps: CliDeps): Promise<string | undefined> {
  const dir = deps.sessionsDir();
  const sessions = deps.listSessions(dir, MENU_LIMIT);
  if (sessions.length === 0) {
    deps.stderr(`no session files (*.jsonl) under ${dir}`);
    return undefined;
  }
  deps.stdout(formatMenu(sessions));
  const answer = await deps.prompt(`select 1-${sessions.length} (blank cancels): `);
  if (answer.trim() === "") {
    deps.stderr("cancelled");
    return undefined;
  }
  return sessions[parseSelection(answer, sessions.length)];
}

export async function runCli(argv: readonly string[], overrides: Partial<CliDeps> = {}): Promise<number> {
  const deps = { ...defaultDeps(), ...overrides };
  let args: CliArgs;
  try {
    args = parseArgs(argv);
  } catch (error) {
    deps.stderr(`${(error as Error).message}\n\n${USAGE}`);
    return 1;
  }
  if (args.help) {
    deps.stdout(USAGE);
    return 0;
  }

  let sessionFile = args.sessionFile;
  if (sessionFile === undefined) {
    if (!deps.isTty()) {
      deps.stderr(`no session file given and no terminal to pick one from\n\n${USAGE}`);
      return 1;
    }
    try {
      sessionFile = await pickSession(deps);
    } catch (error) {
      deps.stderr((error as Error).message);
      return 1;
    }
    if (sessionFile === undefined) return 1;
  }
  if (!fs.existsSync(sessionFile)) {
    deps.stderr(`no such session file: ${sessionFile}`);
    return 1;
  }

  try {
    await Promise.resolve(deps.sweepOldSnapshots()).catch(() => {});
    const outputPath = args.outputPath ?? deps.tempSnapshotPath();
    const result = await deps.generateSnapshot({ sessionFile, outputPath, themeName: args.themeName });
    deps.stdout(`wrote ${result.outputPath}`);
    return 0;
  } catch (error) {
    deps.stderr(`session-view failed: ${(error as Error).message}`);
    return 1;
  }
}

if (isEntryPoint(["cli.ts", "session-viewer.cjs"])) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
