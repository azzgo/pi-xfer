/**
 * Opens a generated snapshot in the user's browser.
 *
 * Fire-and-forget by design: the opener is unref'd and the promise resolves as
 * soon as the child process is spawned, so a slow (or never-closing) browser
 * process can never hold the caller — a pi command — open.
 */
import { spawn } from "node:child_process";

export interface OpenerChild {
  once(event: "error", listener: (error: Error) => void): unknown;
  once(event: "spawn", listener: () => void): unknown;
  unref(): void;
}

export interface OpenerSpawnOptions {
  detached: boolean;
  stdio: "ignore";
}

export interface OpenDeps {
  spawn?: (command: string, args: string[], options: OpenerSpawnOptions) => OpenerChild;
}

export function openerFor(platform: NodeJS.Platform): { command: string; args: string[] } {
  if (platform === "darwin") return { command: "open", args: [] };
  if (platform === "win32") return { command: "cmd", args: ["/c", "start", ""] };
  return { command: "xdg-open", args: [] };
}

export async function openInBrowser(path: string, deps: OpenDeps = {}): Promise<void> {
  const { command, args } = openerFor(process.platform);
  const launch = deps.spawn ?? (spawn as unknown as NonNullable<OpenDeps["spawn"]>);
  await new Promise<void>((resolve, reject) => {
    const child = launch(command, [...args, path], { detached: true, stdio: "ignore" });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}
