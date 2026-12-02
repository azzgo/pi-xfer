import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const CHROME_DEVTOOLS_SERVER = "chrome-devtools";
export const BROWSER_URL_FLAG = "--browser-url";
export const USER_DATA_DIR_FLAGS = ["--userDataDir", "--user-data-dir"] as const;
export const CHANNEL_FLAG = "--channel";
export const CDP_ENDPOINT_ENV = "XFER_CDP_ENDPOINT";
export const DEVTOOLS_ACTIVE_PORT_FILE = "DevToolsActivePort";
export const DEFAULT_PROFILE_DIR = "chrome-profile";

export interface McpServerEntry {
  command?: unknown;
  args?: unknown;
}

export interface ResolveEndpointOptions {
  
  mcpConfigPath?: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
  existsSync?: (target: string) => boolean;
  readFileSync?: (target: string, encoding: "utf-8") => string;
  readdirSync?: (target: string) => string[];
}

export interface ResolvedBrowserEndpoint {
  
  endpoint: string;
  source: "mcp-config" | "env" | "devtools-active-port";
  serverName?: string;
  configPath?: string;
}

function isHttpEndpoint(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseBrowserUrlArg(args: unknown): string | undefined {
  if (!Array.isArray(args)) return undefined;
  const list = args.filter((arg): arg is string => typeof arg === "string");
  for (let i = 0; i < list.length; i++) {
    const arg = list[i]!;
    if (arg === BROWSER_URL_FLAG) {
      const value = list[i + 1];
      if (value !== undefined) return value;
      continue;
    }
    if (arg.startsWith(`${BROWSER_URL_FLAG}=`)) return arg.slice(BROWSER_URL_FLAG.length + 1);
  }
  return undefined;
}

export function findChromeDevtoolsServer(
  config: unknown,
): { name: string; entry: McpServerEntry } | undefined {
  const servers = (config as { mcpServers?: unknown } | undefined)?.mcpServers;
  if (typeof servers !== "object" || servers === null) return undefined;
  const entries = Object.entries(servers as Record<string, unknown>).filter(
    (pair): pair is [string, McpServerEntry] => typeof pair[1] === "object" && pair[1] !== null,
  );
  const exact = entries.find(([name]) => name === CHROME_DEVTOOLS_SERVER);
  if (exact) return { name: exact[0], entry: exact[1] };
  const prefixed = entries.find(([name]) => name.startsWith(CHROME_DEVTOOLS_SERVER));
  return prefixed ? { name: prefixed[0], entry: prefixed[1] } : undefined;
}

export function mcpConfigPath(options: ResolveEndpointOptions = {}): string {
  if (options.mcpConfigPath) return path.resolve(options.cwd ?? process.cwd(), options.mcpConfigPath);
  return path.join(options.cwd ?? process.cwd(), ".pi", "mcp.json");
}

function parseStringArg(args: unknown, flags: readonly string[]): string | undefined {
  if (!Array.isArray(args)) return undefined;
  const list = args.filter((arg): arg is string => typeof arg === "string");
  for (let i = 0; i < list.length; i++) {
    const arg = list[i]!;
    for (const flag of flags) {
      if (arg === flag) {
        const value = list[i + 1];
        if (value !== undefined) return value;
        break;
      }
      if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

export function parseUserDataDirArg(args: unknown): string | undefined {
  return parseStringArg(args, USER_DATA_DIR_FLAGS);
}

function parseChannelArg(args: unknown): string | undefined {
  return parseStringArg(args, [CHANNEL_FLAG]);
}

interface DiscoveryContext {
  home: string;
  exists: (target: string) => boolean;
  readFile: (target: string, encoding: "utf-8") => string;
  readDir: (target: string) => string[];
  entry: McpServerEntry;
  configPath: string;
  serverName: string;
}

function mcpProfileDir(context: DiscoveryContext): { dir: string; probed: string[] } {
  const explicit = parseUserDataDirArg(context.entry.args);
  if (explicit !== undefined) return { dir: explicit, probed: [explicit] };

  const cacheDir = path.join(context.home, ".cache", "chrome-devtools-mcp");
  const channel = parseChannelArg(context.entry.args);
  if (channel === undefined || channel === "" || channel === "stable") {
    const dir = path.join(cacheDir, DEFAULT_PROFILE_DIR);
    return { dir, probed: [dir] };
  }

  const wanted = `${DEFAULT_PROFILE_DIR}-${channel}`;
  let entries: string[] = [];
  try {
    entries = context.readDir(cacheDir);
  } catch {
    entries = [];
  }
  if (!entries.includes(wanted)) {
    const probed = path.join(cacheDir, wanted);
    throw new Error(
      `chrome-devtools MCP profile for ${CHANNEL_FLAG} ${channel} not found — probed ${probed}` +
        (entries.length > 0
          ? ` (existing: ${entries.join(", ")})`
          : ` (${cacheDir} does not exist)`),
    );
  }
  const dir = path.join(cacheDir, wanted);
  return { dir, probed: [dir] };
}

function endpointFromDevToolsActivePort(context: DiscoveryContext): ResolvedBrowserEndpoint {
  const { dir, probed } = mcpProfileDir(context);
  const portFile = path.join(dir, DEVTOOLS_ACTIVE_PORT_FILE);
  if (!context.exists(portFile)) {
    throw new Error(
      "chrome-devtools MCP has not started a browser yet — ask your agent to make any " +
        "chrome-devtools MCP tool call first (the browser is launched lazily), or set " +
        `${BROWSER_URL_FLAG} on the server / ${CDP_ENDPOINT_ENV}\n` +
        `   probed: ${probed.join(", ")}`,
    );
  }

  const portLine = context.readFile(portFile, "utf-8").split(/\r?\n/, 1)[0]!.trim();
  const port = Number(portLine);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(
      `chrome-devtools MCP wrote an unusable ${DEVTOOLS_ACTIVE_PORT_FILE} at ${portFile}: ` +
        `expected a port on the first line, got ${JSON.stringify(portLine)}`,
    );
  }
  return {
    endpoint: `http://127.0.0.1:${port}`,
    source: "devtools-active-port",
    serverName: context.serverName,
    configPath: context.configPath,
  };
}

export function resolveMcpBrowserEndpoint(options: ResolveEndpointOptions = {}): ResolvedBrowserEndpoint {
  const env = options.env ?? process.env;
  const exists = options.existsSync ?? ((target: string) => fs.existsSync(target));
  const readFile = options.readFileSync ?? ((target: string, encoding: "utf-8") => fs.readFileSync(target, encoding));
  const readDir = options.readdirSync ?? ((target: string) => fs.readdirSync(target));
  const home = options.homedir ?? os.homedir();
  const configPath = mcpConfigPath(options);
  const configPresent = exists(configPath);

  let configNote = `   config looked for: ${configPath}`;
  let found: { name: string; entry: McpServerEntry } | undefined;
  if (configPresent) {
    let parsed: unknown;
    let parseError: Error | undefined;
    try {
      parsed = JSON.parse(readFile(configPath, "utf-8"));
    } catch (error) {
      parseError = error instanceof Error ? error : new Error(String(error));
    }
    if (parseError) {
      configNote = `   config ${configPath} could not be parsed: ${parseError.message}`;
    } else {
      found = findChromeDevtoolsServer(parsed);
      if (!found) {
        configNote = `   config ${configPath} has no "chrome-devtools" server entry`;
      }
    }
  } else {
    configNote = `   config not found: ${configPath}`;
  }

  if (found) {
    const browserUrl = parseBrowserUrlArg(found.entry.args);
    if (browserUrl !== undefined) {
      if (isHttpEndpoint(browserUrl)) {
        return { endpoint: browserUrl, source: "mcp-config", serverName: found.name, configPath };
      }
      configNote =
        `   config ${configPath} server "${found.name}" has a ${BROWSER_URL_FLAG} ` +
        `that is not an http(s) URL: ${browserUrl}`;
    } else {
      configNote =
        `   config ${configPath} server "${found.name}" passes no ${BROWSER_URL_FLAG}; ` +
        "looking for its Chrome profile's DevToolsActivePort instead";
    }
  }

  const fromEnv = env[CDP_ENDPOINT_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim() !== "") {
    const endpoint = fromEnv.trim();
    if (!isHttpEndpoint(endpoint)) {
      throw new Error(
        `${CDP_ENDPOINT_ENV} is not an http(s) URL: ${endpoint} (expected something like http://127.0.0.1:9222)\n${configNote}`,
      );
    }
    return { endpoint, source: "env", configPath: configPresent ? configPath : undefined };
  }

  if (found) {
    try {
      return endpointFromDevToolsActivePort({
        home,
        exists,
        readFile,
        readDir,
        entry: found.entry,
        configPath,
        serverName: found.name,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`${message}\n${configNote}`);
    }
  }

  throw new Error(
    "chrome-devtools MCP not configured with a --browser-url this command can use — either add " +
      `${BROWSER_URL_FLAG} to the server args in .pi/mcp.json or set ${CDP_ENDPOINT_ENV}, then retry; ` +
      "also make sure the MCP server is running (it owns the browser).\n" +
      configNote +
      "\n" +
      '   Shape: { "mcpServers": { "chrome-devtools": { "command": "npx", "args": ' +
      '["-y", "chrome-devtools-mcp@latest", "--browser-url", "http://127.0.0.1:9222"] } } }\n' +
      "   This command reads that config; it does not speak the MCP protocol.",
  );
}
