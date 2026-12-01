
var __xferImportMetaUrl = require("node:url").pathToFileURL(__filename).href;

var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/session-viewer/cli.ts
var cli_exports = {};
__export(cli_exports, {
  CliUsageError: () => CliUsageError,
  MENU_LIMIT: () => MENU_LIMIT,
  USAGE: () => USAGE,
  agentDir: () => agentDir,
  formatMenu: () => formatMenu,
  listRecentSessions: () => listRecentSessions,
  parseArgs: () => parseArgs,
  parseSelection: () => parseSelection,
  runCli: () => runCli,
  sessionsDir: () => sessionsDir
});
module.exports = __toCommonJS(cli_exports);
var fs3 = __toESM(require("node:fs"), 1);
var os4 = __toESM(require("node:os"), 1);
var path6 = __toESM(require("node:path"), 1);
var import_promises2 = require("node:readline/promises");

// src/core/utils.ts
var path3 = __toESM(require("node:path"), 1);

// src/core/constants.ts
var os2 = __toESM(require("node:os"), 1);
var path2 = __toESM(require("node:path"), 1);

// src/mesh/mesh-guard.ts
var os = __toESM(require("node:os"), 1);
var path = __toESM(require("node:path"), 1);
var TEST_CONTEXT_ENV = "NODE_TEST_CONTEXT";
function inTestContext(env = process.env) {
  return Boolean(env[TEST_CONTEXT_ENV]);
}
function resolveMeshConfigPath(realPath, env = process.env) {
  if (!inTestContext(env)) return realPath;
  const override = env.XFER_MESH_CONFIG;
  if (override) return override;
  return path.join(os.tmpdir(), `pi-xfer-test-${process.pid}-no-mesh.config.json`);
}

// src/core/constants.ts
var XFER_DIR = path2.join(os2.homedir(), ".pi", "xfer");
var MESH_CONFIG_PATH = resolveMeshConfigPath(path2.join(XFER_DIR, "mesh.config.json"));
var MESH_CACHE_DIR = path2.join(XFER_DIR, "cache");
var MAX_FRAME_BYTES = 1024 * 1024;

// src/core/utils.ts
function isEntryPoint(names) {
  const invoked = process.argv[1];
  if (!invoked) return false;
  return names.includes(path3.basename(invoked));
}

// src/session-viewer/generate.ts
var import_node_child_process = require("node:child_process");
var fs = __toESM(require("node:fs"), 1);
var import_promises = require("node:fs/promises");
var path4 = __toESM(require("node:path"), 1);
var import_node_url = require("node:url");
var import_node_util = require("node:util");
var import_meta = {};
var PI_PACKAGE = "@earendil-works/pi-coding-agent";
var EXPORT_MODULE = "dist/core/export-html/index.js";
var DEFAULT_THEME = "light";
var SESSION_ID_TOKEN = "__XFS_SESSION_ID__";
var THEME_TWEAK = `<style>
:root { --toolPendingBg: #f8f4ec; --toolSuccessBg: #eef5ef; --toolErrorBg: #faf0ef; }
</style>`;
var MERMAID_PATCH = `<script type="module">
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  mermaid.initialize({ startOnLoad: false, theme: 'neutral' });
  const renderAll = async () => {
    for (const code of document.querySelectorAll('pre code[class*="mermaid"]')) {
      const host = document.createElement('div');
      try {
        const { svg } = await mermaid.render('mmd-' + Math.random().toString(36).slice(2), code.textContent);
        host.innerHTML = svg;
      } catch (error) {
        host.textContent = 'mermaid render failed: ' + error.message;
        host.style.color = '#b91c1c';
      }
      const pre = code.closest('pre');
      if (pre) pre.replaceWith(host);
    }
  };
  let tries = 0;
  const timer = setInterval(() => {
    renderAll();
    if (++tries > 10 || !document.querySelector('pre code[class*="mermaid"]')) clearInterval(timer);
  }, 500);
</script>
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.css">`;
var PICKER_PATCH = `<script>
(function () {
  const sessionId = __XFS_SESSION_ID__;
  const picks = [];
  const fab = document.createElement('div');
  fab.textContent = '0';
  fab.title = 'xfer pick (drag to move)';
  fab.style.cssText = 'position:fixed;bottom:24px;left:24px;z-index:99999;width:44px;height:44px;border-radius:50%;background:#7c3aed;color:#fff;font:600 15px system-ui;display:flex;align-items:center;justify-content:center;cursor:grab;box-shadow:0 4px 14px rgba(0,0,0,.25);user-select:none;touch-action:none';
  const panel = document.createElement('div');
  panel.style.cssText = 'position:fixed;z-index:99998;width:340px;max-height:300px;background:#ffffff;border:1px solid #e2e8f0;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.18);font:13px system-ui;color:#0f172a;display:none;flex-direction:column;overflow:hidden';
  const head = document.createElement('div');
  head.style.cssText = 'display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #e2e8f0;font-weight:600';
  const toggle = document.createElement('button');
  toggle.textContent = 'pick: OFF';
  toggle.style.cssText = 'padding:4px 10px;border:1px solid #94a3b8;background:#ffffff;color:#0f172a;border-radius:6px;cursor:pointer;font-weight:600';
  const clear = document.createElement('button');
  clear.textContent = 'clear';
  clear.style.cssText = 'padding:4px 10px;border:1px solid #94a3b8;background:#ffffff;color:#0f172a;border-radius:6px;cursor:pointer';
  const spacer = document.createElement('span');
  spacer.style.cssText = 'flex:1';
  const close = document.createElement('span');
  close.textContent = '✕';
  close.style.cssText = 'cursor:pointer;color:#64748b;padding:0 4px';
  const list = document.createElement('div');
  list.style.cssText = 'flex:1;overflow:auto;padding:6px 12px;font-size:12px;color:#475569';
  const note = document.createElement('input');
  note.placeholder = 'note (optional)';
  note.style.cssText = 'margin:8px 12px 0;padding:8px;border:1px solid #cbd5e1;border-radius:8px;font:13px system-ui';
  const send = document.createElement('button');
  send.textContent = 'SEND';
  send.style.cssText = 'margin:8px 12px;padding:8px;background:#7c3aed;color:#fff;border:0;border-radius:8px;cursor:pointer;font-weight:600';
  head.append(toggle, clear, spacer, close);
  panel.append(head, list, note, send);
  document.body.append(fab, panel);

  let open = false;
  const place = () => {
    const box = fab.getBoundingClientRect();
    panel.style.left = Math.min(box.left, innerWidth - 356) + 'px';
    panel.style.bottom = (innerHeight - box.top + 10) + 'px';
    panel.style.top = 'auto';
  };
  fab.onclick = () => {
    if (fab.dataset.dragged) { fab.dataset.dragged = ''; return; }
    open = !open;
    panel.style.display = open ? 'flex' : 'none';
    if (open) place();
  };
  close.onclick = () => { open = false; panel.style.display = 'none'; };

  fab.onpointerdown = (event) => {
    const startX = event.clientX, startY = event.clientY, start = fab.getBoundingClientRect();
    const move = (next) => {
      const dx = next.clientX - startX, dy = next.clientY - startY;
      if (Math.abs(dx) + Math.abs(dy) > 4) fab.dataset.dragged = '1';
      fab.style.left = Math.max(4, Math.min(innerWidth - 48, start.left + dx)) + 'px';
      fab.style.top = Math.max(4, Math.min(innerHeight - 48, start.top + dy)) + 'px';
      fab.style.bottom = 'auto';
    };
    const up = () => {
      document.removeEventListener('pointermove', move);
      document.removeEventListener('pointerup', up);
      if (open) place();
    };
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', up);
  };

  let picking = false;
  toggle.onclick = () => {
    picking = !picking;
    toggle.textContent = 'pick: ' + (picking ? 'ON' : 'OFF');
    toggle.style.background = picking ? '#fef3c7' : '#ffffff';
    toggle.style.borderColor = picking ? '#d97706' : '#94a3b8';
  };
  clear.onclick = () => {
    picks.length = 0;
    for (const el of document.querySelectorAll('[data-xfer-picked]')) {
      el.style.outline = '';
      delete el.dataset.xferPicked;
    }
    render();
  };
  send.onclick = () => {
    const payload = { type: 'xfer-session-view-submit', sessionId: sessionId, note: note.value, picks: picks.slice() };
    console.log('xfer session-view submit (stub)', JSON.stringify(payload));
    window.postMessage(payload, '*');
  };

  document.addEventListener('click', (event) => {
    if (!picking) return;
    const el = event.target.closest('[id^="entry-"]');
    if (!el) return;
    event.preventDefault();
    event.stopPropagation();
    const msgId = el.id.slice('entry-'.length);
    const selection = getSelection();
    const excerpt = selection && !selection.isCollapsed && el.contains(selection.anchorNode)
      ? selection.toString().slice(0, 200)
      : (el.textContent || '').trim().slice(0, 200);
    if (!picks.some((pick) => pick.msgId === msgId && pick.excerpt === excerpt)) {
      picks.push({ sessionId: sessionId, msgId: msgId, excerpt: excerpt });
      el.style.outline = '2px solid #d97706';
      el.dataset.xferPicked = msgId + '|' + excerpt;
    }
    render();
  }, true);

  function render() {
    fab.textContent = String(picks.length);
    fab.style.background = picks.length ? '#d97706' : '#7c3aed';
    if (!picks.length) {
      list.innerHTML = '<div style="color:#94a3b8;padding:8px 0">turn pick ON, then click messages</div>';
      return;
    }
    list.innerHTML = picks.map((pick, index) => {
      const preview = pick.excerpt.slice(0, 80).replace(/</g, '&lt;');
      return '<div style="padding:4px 0;border-bottom:1px solid #f1f5f9"><b>#' + (index + 1) + ' ' + pick.msgId + '</b>'
        + '<div style="color:#94a3b8;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + preview + '</div></div>';
    }).join('');
  }
  render();
})();
</script>`;
function sessionIdFromJsonl(source) {
  for (const line of source.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed);
      if (row.type === "session" && typeof row.id === "string" && row.id) return row.id;
    } catch {
      continue;
    }
  }
  return "";
}
function injectPatches(html, sessionId) {
  const picker = PICKER_PATCH.replace(SESSION_ID_TOKEN, JSON.stringify(sessionId));
  const withPicker = injectAt(html, "</body>", picker, false);
  return injectAt(withPicker, "</head>", `${THEME_TWEAK}
${MERMAID_PATCH}`, true);
}
function injectAt(html, marker, block, prependFallback) {
  const index = html.indexOf(marker);
  if (index === -1) return prependFallback ? `${block}
${html}` : `${html}
${block}`;
  return `${html.slice(0, index)}${block}
${html.slice(index)}`;
}
function packageRootOf(moduleFile) {
  let dir = path4.dirname(moduleFile);
  for (let depth = 0; depth < 8; depth += 1) {
    if (fs.existsSync(path4.join(dir, "package.json"))) return dir;
    const parent = path4.dirname(dir);
    if (parent === dir) return void 0;
    dir = parent;
  }
  return void 0;
}
function piExportModulePath() {
  try {
    const root = packageRootOf((0, import_node_url.fileURLToPath)(import_meta.resolve(PI_PACKAGE)));
    const candidate = root ? path4.join(root, EXPORT_MODULE) : void 0;
    if (candidate && fs.existsSync(candidate)) return candidate;
  } catch {
  }
  return modulePathFromNodeModules();
}
function modulePathFromNodeModules() {
  let dir = path4.dirname((0, import_node_url.fileURLToPath)(__xferImportMetaUrl));
  for (; ; ) {
    const candidate = path4.join(dir, "node_modules", PI_PACKAGE, EXPORT_MODULE);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path4.dirname(dir);
    if (parent === dir) return void 0;
    dir = parent;
  }
}
async function resolveExporter() {
  const modulePath = piExportModulePath();
  if (!modulePath) return void 0;
  try {
    const module2 = await import((0, import_node_url.pathToFileURL)(modulePath).href);
    if (typeof module2.exportFromFile !== "function") return void 0;
    return module2.exportFromFile;
  } catch {
    return void 0;
  }
}
async function exportViaCli(sessionFile, outputPath) {
  await (0, import_node_util.promisify)(import_node_child_process.execFile)("pi", ["--export", sessionFile, outputPath]);
}
async function generateSnapshot(opts, deps = {}) {
  const themeName = opts.themeName ?? DEFAULT_THEME;
  const source = await (0, import_promises.readFile)(opts.sessionFile, "utf8");
  const exporter = await (deps.resolveExporter ?? resolveExporter)();
  const cliExport = deps.exportViaCli ?? exportViaCli;
  let rendered = false;
  if (exporter) {
    try {
      await exporter(opts.sessionFile, { outputPath: opts.outputPath, themeName });
      rendered = true;
    } catch {
      rendered = false;
    }
  }
  if (!rendered) await cliExport(opts.sessionFile, opts.outputPath);
  const html = await (0, import_promises.readFile)(opts.outputPath, "utf8");
  await (0, import_promises.writeFile)(opts.outputPath, injectPatches(html, sessionIdFromJsonl(source)), "utf8");
  return { outputPath: opts.outputPath };
}

// src/session-viewer/temp.ts
var import_node_crypto = require("node:crypto");
var fs2 = __toESM(require("node:fs"), 1);
var os3 = __toESM(require("node:os"), 1);
var path5 = __toESM(require("node:path"), 1);
var SNAPSHOT_PREFIX = "xfer-session-";
var SNAPSHOT_SUFFIX = ".html";
var SNAPSHOT_MAX_AGE_MS = 24 * 60 * 60 * 1e3;
var SNAPSHOT_PATTERN = /^xfer-session-\d{8}-\d{6}-[0-9a-f]{6}\.html$/;
function pad(value) {
  return String(value).padStart(2, "0");
}
function snapshotStamp(now = /* @__PURE__ */ new Date()) {
  const day = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const clock = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `${day}-${clock}`;
}
function tempSnapshotPath(dir = os3.tmpdir(), now = /* @__PURE__ */ new Date()) {
  return path5.join(dir, `${SNAPSHOT_PREFIX}${snapshotStamp(now)}-${(0, import_node_crypto.randomBytes)(3).toString("hex")}${SNAPSHOT_SUFFIX}`);
}
function sweepOldSnapshots(maxAgeMs = SNAPSHOT_MAX_AGE_MS, dir = os3.tmpdir()) {
  const removed = [];
  const cutoff = Date.now() - maxAgeMs;
  for (const name of fs2.readdirSync(dir)) {
    if (!SNAPSHOT_PATTERN.test(name)) continue;
    const file = path5.join(dir, name);
    try {
      if (fs2.statSync(file).mtimeMs >= cutoff) continue;
      fs2.rmSync(file, { force: true });
      removed.push(file);
    } catch {
      continue;
    }
  }
  return removed;
}

// src/session-viewer/cli.ts
var MENU_LIMIT = 10;
var USAGE = [
  "usage: session-view [<session.jsonl>] [-o <out.html>] [--theme <name>]",
  "",
  "  <session.jsonl>  session file to render; omit it to pick from a menu",
  "                   (interactive terminal only, 10 most recent sessions)",
  "  -o, --out        output html path (default: a temp file)",
  "  --theme          pi theme name (default: light)"
].join("\n");
var CliUsageError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "CliUsageError";
  }
};
function parseArgs(argv) {
  const args = { help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "-h" || token === "--help") {
      args.help = true;
      continue;
    }
    if (token === "-o" || token === "--out") {
      const value = argv[index + 1];
      if (value === void 0 || value.startsWith("-")) throw new CliUsageError(`${token} needs a path`);
      args.outputPath = value;
      index += 1;
      continue;
    }
    if (token === "--theme") {
      const value = argv[index + 1];
      if (value === void 0 || value.startsWith("-")) throw new CliUsageError("--theme needs a name");
      args.themeName = value;
      index += 1;
      continue;
    }
    if (token.startsWith("-")) throw new CliUsageError(`unknown option: ${token}`);
    if (args.sessionFile !== void 0) throw new CliUsageError(`unexpected extra argument: ${token}`);
    args.sessionFile = token;
  }
  return args;
}
function agentDir(env = process.env) {
  const override = env.PI_AGENT_DIR;
  return override !== void 0 && override !== "" ? override : path6.join(os4.homedir(), ".pi", "agent");
}
function sessionsDir(env = process.env) {
  return path6.join(agentDir(env), "sessions");
}
function collectSessionFiles(dir, found) {
  let entries;
  try {
    entries = fs3.readdirSync(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = path6.join(dir, entry.name);
    if (entry.isDirectory()) collectSessionFiles(full, found);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) found.push(full);
  }
  return found;
}
function listRecentSessions(dir, limit = MENU_LIMIT) {
  const stamped = collectSessionFiles(dir, []).flatMap((file) => {
    try {
      return [{ file, mtime: fs3.statSync(file).mtimeMs }];
    } catch {
      return [];
    }
  });
  return stamped.sort((a, b) => b.mtime - a.mtime).slice(0, limit).map((entry) => entry.file);
}
function formatMenu(sessions) {
  return sessions.map((file, index) => `  ${index + 1}) ${file}`).join("\n");
}
function parseSelection(answer, count) {
  const trimmed = answer.trim();
  if (!/^\d+$/.test(trimmed)) throw new CliUsageError(`not a menu number: ${answer}`);
  const index = Number.parseInt(trimmed, 10) - 1;
  if (index < 0 || index >= count) throw new CliUsageError(`out of range: ${answer}`);
  return index;
}
async function askLine(question) {
  const rl = (0, import_promises2.createInterface)({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
function defaultDeps() {
  return {
    generateSnapshot,
    tempSnapshotPath,
    sweepOldSnapshots,
    listSessions: listRecentSessions,
    sessionsDir: () => sessionsDir(),
    isTty: () => Boolean(process.stdin.isTTY) && Boolean(process.stdout.isTTY),
    prompt: askLine,
    stdout: (line) => process.stdout.write(`${line}
`),
    stderr: (line) => process.stderr.write(`${line}
`)
  };
}
async function pickSession(deps) {
  const dir = deps.sessionsDir();
  const sessions = deps.listSessions(dir, MENU_LIMIT);
  if (sessions.length === 0) {
    deps.stderr(`no session files (*.jsonl) under ${dir}`);
    return void 0;
  }
  deps.stdout(formatMenu(sessions));
  const answer = await deps.prompt(`select 1-${sessions.length} (blank cancels): `);
  if (answer.trim() === "") {
    deps.stderr("cancelled");
    return void 0;
  }
  return sessions[parseSelection(answer, sessions.length)];
}
async function runCli(argv, overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  let args;
  try {
    args = parseArgs(argv);
  } catch (error) {
    deps.stderr(`${error.message}

${USAGE}`);
    return 1;
  }
  if (args.help) {
    deps.stdout(USAGE);
    return 0;
  }
  let sessionFile = args.sessionFile;
  if (sessionFile === void 0) {
    if (!deps.isTty()) {
      deps.stderr(`no session file given and no terminal to pick one from

${USAGE}`);
      return 1;
    }
    try {
      sessionFile = await pickSession(deps);
    } catch (error) {
      deps.stderr(error.message);
      return 1;
    }
    if (sessionFile === void 0) return 1;
  }
  if (!fs3.existsSync(sessionFile)) {
    deps.stderr(`no such session file: ${sessionFile}`);
    return 1;
  }
  try {
    await deps.sweepOldSnapshots().catch(() => {
    });
    const outputPath = args.outputPath ?? deps.tempSnapshotPath();
    const result = await deps.generateSnapshot({ sessionFile, outputPath, themeName: args.themeName });
    deps.stdout(`wrote ${result.outputPath}`);
    return 0;
  } catch (error) {
    deps.stderr(`session-view failed: ${error.message}`);
    return 1;
  }
}
if (isEntryPoint(["cli.ts", "session-viewer.cjs"])) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CliUsageError,
  MENU_LIMIT,
  USAGE,
  agentDir,
  formatMenu,
  listRecentSessions,
  parseArgs,
  parseSelection,
  runCli,
  sessionsDir
});
