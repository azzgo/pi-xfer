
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
var import_node_fs = require("node:fs");
var import_promises = require("node:fs/promises");
var path4 = __toESM(require("node:path"), 1);
var import_node_url = require("node:url");
var import_node_util = require("node:util");

// src/session-viewer/overlay.ts
var DEFAULT_BROKER_PORT = 4719;
function jsString(value) {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}
function brokerPortOf(port) {
  if (typeof port !== "number" || !Number.isInteger(port) || port <= 0 || port > 65535) return DEFAULT_BROKER_PORT;
  return port;
}
function overlayScript(opts) {
  const sessionId = jsString(opts.sessionId);
  const brokerPort = brokerPortOf(opts.brokerPort);
  return `<script>
(function () {
  'use strict';
  var sessionId = ${sessionId};
  var brokerPort = ${brokerPort};
  var WIRE_VERSION = 0;
  var ENTRY_PREFIX = 'entry-';
  var EXCERPT_MAX = 200;
  var FLASH_MS = 1200;
  var UNREACHABLE = 'broker not reachable (is it running?)';
  var DEFAULT_PROMPT = 'Act on the picked messages of this session snapshot: each pick names its msgId and carries the source excerpt. Follow each note; where a pick has no note, explain or address that message.';

  var picks = [];

  function composePrompt(noteText, currentPicks) {
    var body = (noteText || '').trim();
    if (!currentPicks.length) return body || DEFAULT_PROMPT;
    var appendix = 'Picked from session ' + sessionId + ':' +
      currentPicks.map(function (pick) {
        return '\\n- ' + pick.msgId + ': ' + pick.excerpt.slice(0, 160);
      }).join('');
    return body ? body + '\\n\\n' + appendix : 'Please continue from these picked messages in session ' + sessionId + '.\\n' + appendix;
  }
  var status = '';
  var ws = null;
  var wsState = 'off';
  var targetsId = '';
  var submitId = '';
  var submitTimer = 0;
  var sending = false;
  var connectTimer = 0;
  var open = false;
  var hovered = null;
  var pickMode = false;
  var noteId = '';

  var style = document.createElement('style');
  style.textContent = [
    '#xfs-fab,#xfs-panel{--wp-font:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;--wp-mono:ui-monospace,"SF Mono",Menlo,Consolas,monospace;--wp-ink:#0f172a;--wp-muted:#64748b;--wp-line:#e2e8f0;--wp-soft:#f8fafc;--wp-accent:#4f8cff;--wp-accent-deep:#3b76e8;--wp-green:#22c55e;--wp-amber:#f59e0b;--wp-radius:12px;--wp-shadow:0 1px 2px rgba(15,23,42,.05),0 16px 40px -12px rgba(15,23,42,.25)}',
    '.xfs-hover{outline:1px dashed #94a3b8 !important;outline-offset:2px}',
    '.xfs-picked{outline:2px solid #4f8cff !important;outline-offset:2px}',
    '.xfs-flash{outline:2px solid #f59e0b !important;outline-offset:2px;transition:outline-color .15s ease}',
    '#xfs-sel-hint{position:fixed;z-index:100000;padding:3px 8px;border-radius:6px;background:#0f172a;color:#f8fafc;font:12px var(--wp-font);pointer-events:none;display:none;}',
    '#xfs-fab{position:fixed;top:24px;right:24px;z-index:99999;width:46px;height:46px;border-radius:50%;background:#fff;color:#4f8cff;border:2px solid #4f8cff;box-shadow:0 6px 20px rgba(15,23,42,.18);display:flex;align-items:center;justify-content:center;cursor:grab;user-select:none;touch-action:none;transition:transform .15s ease,box-shadow .15s ease}',
    '#xfs-fab:hover{transform:translateY(-1px);box-shadow:0 10px 26px rgba(15,23,42,.22),0 0 0 3px rgba(79,140,255,.25)}',
    '#xfs-fab .xfs-fabicon{font:600 20px/1 var(--wp-font);pointer-events:none}',
    '#xfs-cnt{position:absolute;bottom:-6px;right:-6px;min-width:20px;height:20px;border-radius:10px;background:#4f8cff;color:#fff;font:700 11px/20px var(--wp-font);text-align:center;padding:0 5px;box-shadow:0 0 0 2px #fff;pointer-events:none;transition:background .2s,color .2s}',
    '#xfs-cnt.xfs-zero{background:#e2e8f0;color:#64748b}',
    '#xfs-modehint{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:100001;padding:6px 12px;border-radius:999px;background:#0f172a;color:#f8fafc;font:600 12px var(--wp-font);box-shadow:0 6px 20px rgba(15,23,42,.25);display:none;pointer-events:none;white-space:nowrap}',
    '#xfs-modehint.on{display:block}',
    '#xfs-fanout{position:fixed;z-index:100000;display:none;flex-direction:column;gap:6px;align-items:flex-end}',
    '#xfs-fanout.on{display:flex}',
    '#xfs-fanout button{background:#fff;color:#334155;border:1px solid var(--wp-line);border-radius:8px;padding:5px 10px;font:600 11px var(--wp-font);cursor:pointer;box-shadow:0 4px 14px rgba(15,23,42,.12);white-space:nowrap}',
    '#xfs-fanout button:hover{border-color:#bfd4ff;color:var(--wp-accent-deep);background:#f4f8ff}',
    '#xfs-note{position:fixed;z-index:99999;width:300px;background:#fff;border:1px solid var(--wp-line);border-radius:var(--wp-radius);box-shadow:var(--wp-shadow);font:12px/1.5 var(--wp-font);color:var(--wp-ink);display:none;flex-direction:column;padding:10px 12px;gap:7px}',
    '#xfs-note .xfs-nhead{display:flex;align-items:center;gap:6px}',
    '#xfs-note .xfs-nmsg{flex:1;min-width:0;font:11px/1.5 var(--wp-mono);color:#475569;background:var(--wp-soft);border:1px solid var(--wp-line);padding:3px 7px;border-radius:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#xfs-note .xfs-nclose{background:transparent;border:0;color:var(--wp-muted);font:600 12px var(--wp-font);cursor:pointer;padding:2px 6px;border-radius:6px}',
    '#xfs-note .xfs-nclose:hover{background:#e8edf3;color:#334155}',
    '#xfs-note .xfs-nprev{color:#94a3b8;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#xfs-note textarea{width:100%;min-height:52px;font:12.5px/1.5 var(--wp-font);padding:6px 9px;border:1px solid var(--wp-line);border-radius:8px;background:#fff;color:var(--wp-ink);outline:none;resize:vertical}',
    '#xfs-note textarea:focus{border-color:var(--wp-accent);box-shadow:0 0 0 3px rgba(79,140,255,.14)}',
    '#xfs-note .xfs-nrow{display:flex;justify-content:flex-end;align-items:center;gap:8px}',
    '#xfs-note .xfs-nremove{background:none;border:0;color:#ef4444;font:600 11px var(--wp-font);padding:3px 8px;border-radius:6px;cursor:pointer}',
    '#xfs-note .xfs-nremove:hover{background:#fef2f2}',
    '#xfs-panel{position:fixed;top:80px;right:24px;z-index:99998;width:348px;max-height:80vh;background:#fff;border:1px solid var(--wp-line);border-radius:var(--wp-radius);box-shadow:var(--wp-shadow);color:var(--wp-ink);font:13px/1.5 var(--wp-font);display:none;flex-direction:column}',
    '#xfs-panel .xfs-ph{display:flex;align-items:center;gap:8px;padding:11px 14px;background:var(--wp-soft);border-bottom:1px solid var(--wp-line);user-select:none;cursor:move;border-radius:var(--wp-radius) var(--wp-radius) 0 0}',
    '#xfs-panel .xfs-ph b{flex:1;font-size:13px;font-weight:600}',
    '#xfs-panel .xfs-ph .xfs-cnt2{color:var(--wp-muted);font-size:11px}',
    '#xfs-panel .xfs-ph button{background:transparent;color:var(--wp-muted);border:0;padding:3px 8px;border-radius:6px;font:600 12px var(--wp-font);cursor:pointer}',
    '#xfs-panel .xfs-ph button:hover{background:#e8edf3;color:#334155}',
    '#xfs-plist{overflow-y:auto;padding:10px;flex:1;font-size:12px;color:#475569}',
    '#xfs-plist .xfs-empty{color:#94a3b8;text-align:center;padding:24px 0;font-size:12px}',
    '#xfs-plist .xfs-item{border:1px solid var(--wp-line);border-radius:10px;padding:9px;margin-bottom:8px;background:#fff;transition:border-color .15s ease,box-shadow .15s ease}',
    '#xfs-plist .xfs-item:hover{border-color:#c9d6ea;box-shadow:0 2px 8px rgba(15,23,42,.06)}',
    '#xfs-plist .xfs-item .xfs-psel{display:flex;align-items:center;gap:6px;cursor:pointer}',
    '#xfs-plist .xfs-item .xfs-msgid{flex:1;min-width:0;font:11px/1.5 var(--wp-mono);color:#475569;background:var(--wp-soft);border:1px solid var(--wp-line);padding:4px 7px;border-radius:6px;word-break:break-all;max-height:44px;overflow:auto}',
    '#xfs-plist .xfs-item .xfs-psel:hover .xfs-msgid{border-color:#bfd4ff;background:#f4f8ff;color:var(--wp-accent-deep)}',
    '#xfs-plist .xfs-item .xfs-jump{color:#94a3b8;font:11px var(--wp-mono);pointer-events:none}',
    '#xfs-plist .xfs-item .xfs-pprev{color:#94a3b8;font-size:11px;margin:4px 0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#xfs-plist .xfs-item textarea{width:100%;min-height:34px;font:12px/1.5 var(--wp-font);padding:5px 8px;border:1px solid var(--wp-line);border-radius:8px;background:#fff;color:var(--wp-ink);outline:none;resize:vertical;transition:border-color .15s ease,box-shadow .15s ease}',
    '#xfs-plist .xfs-item textarea:focus{border-color:var(--wp-accent);box-shadow:0 0 0 3px rgba(79,140,255,.14)}',
    '#xfs-plist .xfs-item .xfs-prow{display:flex;justify-content:space-between;align-items:center;margin-top:6px}',
    '#xfs-plist .xfs-item .xfs-pts{color:#94a3b8;font-size:10px;font-family:var(--wp-mono)}',
    '#xfs-plist .xfs-item .xfs-del{background:none;border:0;color:#ef4444;font:600 11px var(--wp-font);padding:2px 8px;border-radius:6px;cursor:pointer}',
    '#xfs-plist .xfs-item .xfs-del:hover{background:#fef2f2}',
    '#xfs-sendbox{border-top:1px solid var(--wp-line);padding:12px 14px;display:flex;flex-direction:column;gap:7px;background:var(--wp-soft);border-radius:0 0 var(--wp-radius) var(--wp-radius)}',
    '#xfs-sendbox .xfs-lbl{font-size:11px;font-weight:600;color:var(--wp-muted);letter-spacing:.02em}',
    '#xfs-sendbox textarea{width:100%;min-height:44px;font:12.5px/1.5 var(--wp-font);padding:7px 10px;border:1px solid var(--wp-line);border-radius:8px;background:#fff;color:var(--wp-ink);outline:none;resize:vertical;transition:border-color .15s ease,box-shadow .15s ease}',
    '#xfs-sendbox textarea:focus{border-color:var(--wp-accent);box-shadow:0 0 0 3px rgba(79,140,255,.14)}',
    '#xfs-sendbox .xfs-trow{display:flex;gap:6px;align-items:center}',
    '#xfs-sendbox .xfs-trow select{flex:1;min-width:0;border:1px solid var(--wp-line);border-radius:8px;padding:7px 10px;font:12.5px var(--wp-font);background:#fff;color:var(--wp-ink);outline:none}',
    '#xfs-conn{font:700 10px/1 var(--wp-font);color:#cbd5e1}',
    '#xfs-conn.on{color:var(--wp-green)}',
    '#xfs-conn.connecting{color:var(--wp-amber)}',
    '#xfs-connlabel{font:11px var(--wp-font);color:var(--wp-muted)}',
    '#xfs-sendbox .xfs-trow button{background:transparent;border:0;color:var(--wp-muted);padding:4px 8px;border-radius:6px;cursor:pointer;font:600 13px var(--wp-font)}',
    '#xfs-sendbox .xfs-trow button:hover{background:#e8edf3;color:#334155}',
    '#xfs-sendbox .xfs-srow{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:2px}',
    '#xfs-status{flex:1 1 90px;min-width:0;color:var(--wp-muted);font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '#xfs-sendbox button{border:0;border-radius:8px;cursor:pointer;padding:7px 14px;font:600 12px var(--wp-font);transition:background .15s ease,box-shadow .15s ease}',
    '#xfs-clear{background:#f1f5f9;color:var(--wp-muted)}',
    '#xfs-clear:hover{background:#e2e8f0;color:#475569}',
    '#xfs-send{background:var(--wp-accent);color:#fff;box-shadow:0 1px 3px rgba(79,140,255,.45)}',
    '#xfs-send:hover{background:var(--wp-accent-deep)}',
    '#xfs-send:disabled{background:#c4d5f7;box-shadow:none;cursor:not-allowed}'
  ].join('\\n');
  document.head.appendChild(style);

  var fab = document.createElement('div');
  fab.id = 'xfs-fab';
  fab.title = 'session picks (click: pick mode, right-click: panel, drag to move)';
  fab.innerHTML = '<span class="xfs-fabicon">\\u2726</span><span id="xfs-cnt" class="xfs-zero">0</span>';

  var panel = document.createElement('div');
  panel.id = 'xfs-panel';
  panel.innerHTML =
    '<div class="xfs-ph" id="xfs-phead"><b>session picks</b><span class="xfs-cnt2" id="xfs-pcount"></span>' +
      '<button id="xfs-pclose" title="close (esc)">\\u2715</button></div>' +
    '<div id="xfs-plist"></div>' +
    '<div id="xfs-sendbox">' +
      '<div class="xfs-lbl">instruction (optional)</div>' +
      '<textarea id="xfs-instruction" placeholder="what should the target do with these picks? (\\u2318/Ctrl+Enter to send)"></textarea>' +
      '<div class="xfs-trow"><span class="xfs-lbl">target</span>' +
        '<select id="xfs-targets"></select>' +
        '<button id="xfs-refresh" title="connect to broker / refresh targets">\\u27f3</button></div>' +
      '<div class="xfs-trow"><span id="xfs-conn" class="xfs-conn off">\\u25cf</span><span id="xfs-connlabel" class="xfs-connlabel">broker not connected</span></div>' +
      '<div class="xfs-srow"><span id="xfs-status"></span>' +
        '<button id="xfs-clear">clear</button>' +
        '<button id="xfs-send">SEND</button></div>' +
    '</div>';

  var selHint = document.createElement('div');
  selHint.id = 'xfs-sel-hint';
  selHint.textContent = 'selected text becomes the excerpt';

  var fanOut = document.createElement('div');
  fanOut.id = 'xfs-fanout';
  fanOut.innerHTML =
    '<button id="xfs-row-panel" type="button">panel</button>' +
    '<button id="xfs-row-picks" type="button">picks <span id="xfs-fanpicks">0</span></button>';

  var modeHint = document.createElement('div');
  modeHint.id = 'xfs-modehint';
  modeHint.textContent = 'pick mode \\u2014 click messages to pick, Esc to exit';

  var noteCard = document.createElement('div');
  noteCard.id = 'xfs-note';
  noteCard.innerHTML =
    '<div class="xfs-nhead"><span class="xfs-nmsg" id="xfs-note-msg"></span>' +
      '<button class="xfs-nclose" id="xfs-note-close" type="button" title="close (esc)">\\u2715</button></div>' +
    '<div class="xfs-nprev" id="xfs-note-prev"></div>' +
    '<textarea id="xfs-note-text" placeholder="note for this message\\u2026"></textarea>' +
    '<div class="xfs-nrow"><button class="xfs-nremove" id="xfs-note-remove" type="button">remove pick</button></div>';

  document.body.append(fab, fanOut, panel, noteCard, modeHint, selHint);

  var counter = document.getElementById('xfs-cnt');
  var pcount = document.getElementById('xfs-pcount');
  var panelHeader = document.getElementById('xfs-phead');
  var close = document.getElementById('xfs-pclose');
  var list = document.getElementById('xfs-plist');
  var instruction = document.getElementById('xfs-instruction');
  var targets = document.getElementById('xfs-targets');
  var refresh = document.getElementById('xfs-refresh');
  var conn = document.getElementById('xfs-conn');
  var connLabel = document.getElementById('xfs-connlabel');
  var statusLine = document.getElementById('xfs-status');
  var clear = document.getElementById('xfs-clear');
  var send = document.getElementById('xfs-send');
  var fanPicks = document.getElementById('xfs-fanpicks');
  var rowPanel = document.getElementById('xfs-row-panel');
  var rowPicks = document.getElementById('xfs-row-picks');
  var noteMsg = document.getElementById('xfs-note-msg');
  var notePrev = document.getElementById('xfs-note-prev');
  var noteText = document.getElementById('xfs-note-text');
  var noteClose = document.getElementById('xfs-note-close');
  var noteRemove = document.getElementById('xfs-note-remove');

  function entryOf(node) {
    if (!node || typeof node.closest !== 'function') return null;
    return node.closest('[id^="' + ENTRY_PREFIX + '"]');
  }
  function msgIdOf(el) {
    return el.id.slice(ENTRY_PREFIX.length);
  }
  function selectionIn(el) {
    var sel = typeof getSelection === 'function' ? getSelection() : null;
    if (!sel || sel.isCollapsed || !sel.anchorNode) return '';
    if (!el.contains(sel.anchorNode)) return '';
    return sel.toString();
  }
  function activeSelection() {
    var sel = typeof getSelection === 'function' ? getSelection() : null;
    if (!sel || sel.isCollapsed) return null;
    return sel;
  }
  function isPicked(el) {
    var msgId = msgIdOf(el);
    return picks.some(function (pick) { return pick.msgId === msgId; });
  }
  function rectOf(el) {
    var box = el.getBoundingClientRect();
    return {
      x: Math.round(box.left + window.scrollX),
      y: Math.round(box.top + window.scrollY),
      w: Math.round(box.width),
      h: Math.round(box.height)
    };
  }
  function interactiveTarget(target, entry) {
    if (!target || typeof target.closest !== 'function') return false;
    var hit = target.closest('[onclick],a[href],button,summary,input,select,textarea,label,details');
    return Boolean(hit) && entry.contains(hit);
  }

  function syncOutlines() {
    var pickedIds = {};
    for (var i = 0; i < picks.length; i += 1) pickedIds[picks[i].msgId] = true;
    var entries = document.querySelectorAll('[id^="' + ENTRY_PREFIX + '"]');
    for (var j = 0; j < entries.length; j += 1) {
      var el = entries[j];
      if (pickedIds[msgIdOf(el)]) {
        el.classList.add('xfs-picked');
        el.classList.remove('xfs-hover');
      } else {
        el.classList.remove('xfs-picked');
      }
    }
    if (hovered && pickedIds[msgIdOf(hovered)]) hovered.classList.remove('xfs-hover');
  }

  function placeSelHint(selection, entry) {
    if (!selection) { selHint.style.display = 'none'; return; }
    var range = selection.rangeCount > 0 ? selection.getRangeAt(0) : null;
    var box = range ? range.getBoundingClientRect() : entry.getBoundingClientRect();
    selHint.style.display = 'block';
    selHint.style.left = Math.max(4, Math.min(window.innerWidth - 220, box.left)) + 'px';
    selHint.style.top = Math.max(4, box.top - 26) + 'px';
  }

  function refreshHover(target) {
    var entry = entryOf(target);
    if (entry !== hovered) {
      if (hovered) hovered.classList.remove('xfs-hover');
      hovered = entry;
    }
    if (!entry) { selHint.style.display = 'none'; return; }
    var selected = selectionIn(entry);
    if (selected) {
      entry.classList.remove('xfs-hover');
      placeSelHint(activeSelection(), entry);
      return;
    }
    selHint.style.display = 'none';
    if (!isPicked(entry)) entry.classList.add('xfs-hover');
  }

  function togglePick(el) {
    var msgId = msgIdOf(el);
    var remaining = picks.filter(function (pick) { return pick.msgId !== msgId; });
    if (remaining.length === picks.length) {
      var excerpt = (selectionIn(el) || (el.textContent || '').trim()).slice(0, EXCERPT_MAX);
      remaining.push({ sessionId: sessionId, msgId: msgId, excerpt: excerpt, note: '', rect: rectOf(el), ts: Date.now() });
      status = '';
    }
    picks = remaining;
    syncOutlines();
    updateUi();
  }

  function unpick(msgId) {
    picks = picks.filter(function (pick) { return pick.msgId !== msgId; });
    status = '';
    syncOutlines();
    updateUi();
  }

  function pickByMsgId(msgId) {
    for (var i = 0; i < picks.length; i += 1) {
      if (picks[i].msgId === msgId) return picks[i];
    }
    return null;
  }

  function setPickMode(on) {
    pickMode = Boolean(on);
    document.body.style.cursor = pickMode ? 'crosshair' : '';
    modeHint.classList.toggle('on', pickMode);
    if (!pickMode) {
      if (hovered) hovered.classList.remove('xfs-hover');
      hovered = null;
      selHint.style.display = 'none';
      closeNoteCard();
    }
    syncOutlines();
  }

  function inChrome(node) {
    if (!node) return false;
    return node === fab || fab.contains(node) || panel.contains(node) || noteCard.contains(node) ||
      fanOut.contains(node) || selHint.contains(node);
  }

  function placeFanOut() {
    var box = fab.getBoundingClientRect();
    var width = fanOut.offsetWidth || 96;
    var height = fanOut.offsetHeight || 62;
    var left = box.left - width - 8;
    if (left < 4) left = Math.max(4, Math.min(window.innerWidth - width - 4, box.right + 8));
    var top = Math.max(4, Math.min(window.innerHeight - height - 4, box.top + (box.height - height) / 2));
    fanOut.style.left = Math.round(left) + 'px';
    fanOut.style.top = Math.round(top) + 'px';
  }

  function showFanOut(on) {
    fanOut.classList.toggle('on', Boolean(on));
    if (on) placeFanOut();
  }

  function closeNoteCard() {
    noteId = '';
    noteCard.style.display = 'none';
  }

  function placeNoteCard(entry) {
    var box = entry.getBoundingClientRect();
    var width = noteCard.offsetWidth || 300;
    var height = noteCard.offsetHeight || 150;
    var left = box.right + 10;
    if (left + width > window.innerWidth - 8) left = box.left - width - 10;
    var top = Math.min(box.top, window.innerHeight - height - 8);
    noteCard.style.left = Math.round(Math.max(8, left)) + 'px';
    noteCard.style.top = Math.round(Math.max(8, top)) + 'px';
  }

  function openNoteCard(msgId) {
    var pick = pickByMsgId(msgId);
    var entry = document.getElementById(ENTRY_PREFIX + msgId);
    if (!pick || !entry) return;
    noteId = msgId;
    noteMsg.textContent = '#' + msgId;
    notePrev.textContent = pick.excerpt;
    noteText.value = pick.note || '';
    noteCard.style.display = 'flex';
    placeNoteCard(entry);
    setTimeout(function () { try { noteText.focus(); } catch (error) { /* not focusable */ } }, 0);
  }

  function pickEntry(entry) {
    if (isPicked(entry)) { openNoteCard(msgIdOf(entry)); return; }
    closeNoteCard();
    togglePick(entry);
  }

  function jumpTo(msgId) {
    var entry = document.getElementById(ENTRY_PREFIX + msgId);
    if (!entry) { status = 'message not in this snapshot: ' + msgId; updateUi(); return; }
    if (typeof entry.scrollIntoView === 'function') {
      entry.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    entry.classList.add('xfs-flash');
    setTimeout(function () { entry.classList.remove('xfs-flash'); }, FLASH_MS);
  }

  function pickPayload() {
    return picks.map(function (pick) {
      return {
        sessionId: pick.sessionId,
        msgId: pick.msgId,
        excerpt: pick.excerpt,
        note: pick.note || '',
        selector: '#' + ENTRY_PREFIX + pick.msgId,
        xpath: '//*[@id="' + ENTRY_PREFIX + pick.msgId + '"]',
        textPreview: pick.excerpt,
        rect: pick.rect
      };
    });
  }

  function renderList() {
    list.textContent = '';
    pcount.textContent = picks.length ? picks.length + (picks.length === 1 ? ' pick' : ' picks') : '';
    if (!picks.length) {
      var empty = document.createElement('div');
      empty.className = 'xfs-empty';
      empty.textContent = 'click the \\u2726 button for pick mode, then click messages';
      list.appendChild(empty);
      return;
    }
    picks.forEach(function (pick, index) {
      var item = document.createElement('div');
      item.className = 'xfs-item';
      item.setAttribute('data-msgid', pick.msgId);

      var head = document.createElement('div');
      head.className = 'xfs-psel';
      head.title = 'jump to this message';
      var chip = document.createElement('span');
      chip.className = 'xfs-msgid';
      chip.textContent = '#' + (index + 1) + ' ' + pick.msgId;
      var jump = document.createElement('span');
      jump.className = 'xfs-jump';
      jump.textContent = '\\u2197';
      head.append(chip, jump);

      var preview = document.createElement('div');
      preview.className = 'xfs-pprev';
      preview.textContent = pick.excerpt;

      var noteBox = document.createElement('textarea');
      noteBox.className = 'xfs-pnote';
      noteBox.placeholder = 'note for this message\\u2026';
      noteBox.value = pick.note || '';

      var row = document.createElement('div');
      row.className = 'xfs-prow';
      var ts = document.createElement('span');
      ts.className = 'xfs-pts';
      ts.textContent = pick.ts ? new Date(pick.ts).toLocaleTimeString() : '';
      var del = document.createElement('button');
      del.className = 'xfs-del';
      del.textContent = 'remove';
      row.append(ts, del);

      item.append(head, preview, noteBox, row);
      list.appendChild(item);
    });
  }

  list.addEventListener('input', function (event) {
    var box = event.target;
    if (!box || box.tagName !== 'TEXTAREA') return;
    var item = box.closest ? box.closest('.xfs-item') : null;
    if (!item) return;
    var msgId = item.getAttribute('data-msgid');
    for (var i = 0; i < picks.length; i += 1) {
      if (picks[i].msgId !== msgId) continue;
      picks[i].note = String(box.value || '').trim();
      return;
    }
  });

  list.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || typeof target.closest !== 'function') return;
    var item = target.closest('.xfs-item');
    if (!item) return;
    var msgId = item.getAttribute('data-msgid');
    if (target.closest('.xfs-del')) {
      event.preventDefault();
      unpick(msgId);
      return;
    }
    if (target.closest('.xfs-psel')) {
      event.preventDefault();
      jumpTo(msgId);
    }
  });

  noteText.addEventListener('input', function () {
    var pick = noteId ? pickByMsgId(noteId) : null;
    if (!pick) return;
    pick.note = String(noteText.value || '').trim();
  });

  noteClose.onclick = function () { closeNoteCard(); };

  noteRemove.onclick = function () {
    var msgId = noteId;
    closeNoteCard();
    if (msgId) unpick(msgId);
  };

  rowPanel.onclick = function (event) {
    event.stopPropagation();
    showFanOut(false);
    setOpen(true);
  };

  rowPicks.onclick = function (event) {
    event.stopPropagation();
    showFanOut(false);
    setOpen(true);
  };

  function updateUi() {
    counter.textContent = String(picks.length);
    fanPicks.textContent = String(picks.length);
    if (picks.length) counter.classList.remove('xfs-zero');
    else counter.classList.add('xfs-zero');
    if (noteId && !pickByMsgId(noteId)) closeNoteCard();
    send.textContent = sending ? 'sending\\u2026' : 'SEND';
    send.disabled = sending || wsState === 'connecting';
    statusLine.textContent = status;
    if (conn) {
      conn.className = 'xfs-conn ' + (wsState === 'on' ? 'on' : wsState === 'connecting' ? 'connecting' : 'off');
      connLabel.textContent = wsState === 'on'
        ? 'broker connected'
        : wsState === 'connecting'
          ? 'connecting\\u2026'
          : 'broker not connected \\u2014 click \\u27f3 to connect';
    }
    renderList();
  }

  var panelMoved = false;

  function clampToViewport(el, minW, minH) {
    var rect = el.getBoundingClientRect();
    if (!rect.width && !rect.height) return;
    var x = Math.max(4, Math.min(window.innerWidth - Math.max(minW, rect.width) - 4, rect.left));
    var y = Math.max(4, Math.min(window.innerHeight - Math.max(minH, rect.height) - 4, rect.top));
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.style.right = 'auto';
    el.style.bottom = 'auto';
  }

  function place() {
    if (panelMoved) return;
    var box = fab.getBoundingClientRect();
    var width = panel.offsetWidth || 348;
    var height = panel.offsetHeight || 420;
    var left = Math.max(8, Math.min(box.right - width, window.innerWidth - width - 8));
    var top = box.bottom + 10;
    if (top + height > window.innerHeight - 8) top = Math.max(8, box.top - height - 10);
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  function makeDraggable(el, handle, opts) {
    var o = opts || {};
    var drag = null;
    handle.addEventListener('pointerdown', function (event) {
      if (event.button !== 0) return;
      if (event.target.closest && event.target.closest('button, textarea, input, select')) return;
      var rect = el.getBoundingClientRect();
      drag = { sx: event.clientX, sy: event.clientY, ox: rect.left, oy: rect.top, moved: false };
      event.preventDefault();
    });
    window.addEventListener('pointermove', function (event) {
      if (!drag) return;
      if (!drag.moved && Math.abs(event.clientX - drag.sx) + Math.abs(event.clientY - drag.sy) <= 4) return;
      drag.moved = true;
      var x = Math.max(4, Math.min(window.innerWidth - Math.max(o.minW || 48, el.offsetWidth) - 4, drag.ox + event.clientX - drag.sx));
      var y = Math.max(4, Math.min(window.innerHeight - Math.max(o.minH || 28, el.offsetHeight) - 4, drag.oy + event.clientY - drag.sy));
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      el.style.transform = 'none';
    }, true);
    window.addEventListener('pointerup', function () {
      if (!drag) return;
      var moved = drag.moved;
      drag = null;
      if (moved && o.onMoved) o.onMoved();
    }, true);
    window.addEventListener('pointercancel', function () { drag = null; }, true);
  }

  function setOpen(next) {
    open = next;
    panel.style.display = open ? 'flex' : 'none';
    if (!open) return;
    place();
    if (wsState === 'on') requestTargets();
  }

  fab.onclick = function () {
    if (fab.dataset.dragged) { fab.dataset.dragged = ''; return; }
    showFanOut(false);
    setPickMode(!pickMode);
  };

  fab.addEventListener('pointerenter', function () { showFanOut(true); });

  window.addEventListener('contextmenu', function (event) {
    if (!event.target || typeof event.target.closest !== 'function') return;
    if (event.target !== fab && !fab.contains(event.target)) return;
    event.stopPropagation();
    event.preventDefault();
    showFanOut(false);
    setOpen(!open);
  }, true);

  function overFanRegion(x, y) {
    var regions = [fab, fanOut];
    for (var i = 0; i < regions.length; i += 1) {
      var box = regions[i].getBoundingClientRect();
      if (x >= box.left - 8 && x <= box.right + 8 && y >= box.top - 8 && y <= box.bottom + 8) return true;
    }
    return false;
  }

  document.addEventListener('pointermove', function (event) {
    if (!fanOut.classList.contains('on')) return;
    if (overFanRegion(event.clientX, event.clientY)) return;
    showFanOut(false);
  }, true);

  makeDraggable(fab, fab, {
    minW: 50, minH: 50,
    onMoved: function () { fab.dataset.dragged = '1'; if (open) place(); if (fanOut.classList.contains('on')) placeFanOut(); }
  });

  makeDraggable(panel, panelHeader, {
    minW: 348, minH: 120,
    onMoved: function () { panelMoved = true; }
  });

  window.addEventListener('resize', function () {
    clampToViewport(fab, 50, 50);
    if (fanOut.classList.contains('on')) placeFanOut();
    if (noteId) {
      var noteEntry = document.getElementById(ENTRY_PREFIX + noteId);
      if (noteEntry) placeNoteCard(noteEntry);
    }
    if (open && panelMoved) clampToViewport(panel, 348, 120);
    else if (open) place();
  });

  close.onclick = function () { setOpen(false); };
  refresh.onclick = function () {
    if (wsState === 'off') { status = ''; connect(); updateUi(); return; }
    if (wsState === 'on') { requestTargets(); updateUi(); return; }
  };

  clear.onclick = function () {
    picks = [];
    status = '';
    syncOutlines();
    updateUi();
  };

  document.addEventListener('keydown', function (event) {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      if (open && !sending) submit();
      return;
    }
    if (event.key === 'Escape') {
      if (noteId) {
        event.preventDefault();
        closeNoteCard();
        return;
      }
      if (open) {
        event.preventDefault();
        setOpen(false);
        return;
      }
      if (pickMode) {
        event.preventDefault();
        setPickMode(false);
      }
    }
  }, true);

  document.addEventListener('pointerover', function (event) {
    if (!pickMode) return;
    if (inChrome(event.target)) return;
    refreshHover(event.target);
  }, true);

  document.addEventListener('selectionchange', function () {
    if (!pickMode || !hovered) return;
    if (selectionIn(hovered)) { hovered.classList.remove('xfs-hover'); placeSelHint(activeSelection(), hovered); }
    else { selHint.style.display = 'none'; if (!isPicked(hovered)) hovered.classList.add('xfs-hover'); }
  });

  document.addEventListener('click', function (event) {
    if (!pickMode) return;
    if (inChrome(event.target)) return;
    var entry = entryOf(event.target);
    if (!entry) return;
    if (interactiveTarget(event.target, entry)) return;
    event.preventDefault();
    event.stopPropagation();
    pickEntry(entry);
  }, true);

  function connect() {
    if (wsState !== 'off') return;
    wsState = 'connecting';
    status = 'connecting\\u2026';
    updateUi();
    connectTimer = setTimeout(function () {
      if (wsState !== 'connecting') return;
      wsState = 'off';
      status = UNREACHABLE;
      var stuck = ws;
      ws = null;
      try { if (stuck) stuck.close(); } catch (error) { /* already gone */ }
      updateUi();
    }, 3000);
    var sock;
    try {
      sock = new WebSocket('ws://127.0.0.1:' + brokerPort + '/ws');
    } catch (error) {
      wsState = 'off';
      status = UNREACHABLE;
      updateUi();
      return;
    }
    ws = sock;
    sock.onopen = function () {
      try {
        sock.send(JSON.stringify({
          v: WIRE_VERSION,
          type: 'hello',
          client: { ua: 'session-viewer', tab: { id: tabId(), url: location.href, title: document.title } }
        }));
      } catch (error) {
        status = 'cannot send hello: ' + (error && error.message ? error.message : error);
        updateUi();
      }
    };
    sock.onmessage = function (event) {
      var frame;
      try { frame = JSON.parse(event.data); } catch (error) { return; }
      if (!frame || typeof frame.type !== 'string') return;
      if (frame.type === 'welcome') {
        clearTimeout(connectTimer);
        wsState = 'on';
        status = 'connected';
        requestTargets();
        updateUi();
        return;
      }
      if (frame.type === 'targets.result') {
        if (frame.id !== targetsId) return;
        targetsId = '';
        fillTargets(Array.isArray(frame.targets) ? frame.targets : []);
        return;
      }
      if (frame.type === 'ack') {
        if (!submitId || frame.id !== submitId) return;
        clearTimeout(submitTimer);
        submitId = '';
        sending = false;
        var handoff = frame.result && frame.result.handoff_id ? frame.result.handoff_id : '?';
        status = 'delivered ' + handoff;
        picks.length = 0;
        instruction.value = '';
        updateUi();
        setTimeout(function () { setOpen(false); status = ''; updateUi(); }, 900);
        return;
      }
      if (frame.type === 'error') {
        if (frame.id === targetsId) {
          targetsId = '';
          fillTargets([]);
          status = 'targets failed: ' + (frame.message || frame.code || 'error');
          updateUi();
          return;
        }
        if (frame.id === submitId) {
          clearTimeout(submitTimer);
          submitId = '';
          sending = false;
          status = 'error: ' + (frame.message || frame.code || 'unknown');
          updateUi();
          return;
        }
        status = 'error: ' + (frame.message || frame.code || 'unknown');
        updateUi();
      }
    };
    sock.onerror = function () {
      if (ws !== sock) return;
      if (wsState === 'connecting') {
        clearTimeout(connectTimer);
        wsState = 'off';
        status = UNREACHABLE;
        updateUi();
      }
    };
    sock.onclose = function () {
      if (ws !== sock) return;
      var handshaking = wsState === 'connecting';
      clearTimeout(connectTimer);
      ws = null;
      wsState = 'off';
      if (sending) {
        clearTimeout(submitTimer);
        submitId = '';
        sending = false;
      }
      if (handshaking || status === 'connected') status = UNREACHABLE;
      updateUi();
    };
  }

  function tabId() {
    var KEY = 'xfs.tabId';
    try {
      var existing = sessionStorage.getItem(KEY);
      if (existing) return existing;
      var created = 'tab-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
      sessionStorage.setItem(KEY, created);
      return created;
    } catch (error) {
      return 'tab-' + Date.now().toString(36);
    }
  }

  function requestTargets() {
    if (!ws || wsState !== 'on') return;
    targetsId = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    try {
      ws.send(JSON.stringify({ v: WIRE_VERSION, type: 'targets.list', id: targetsId }));
    } catch (error) {
      targetsId = '';
    }
  }

  function fillTargets(rows) {
    var previous = targets.value;
    targets.textContent = '';
    var valid = rows.filter(function (row) { return row && typeof row.name === 'string' && row.name !== ''; });
    if (!valid.length) {
      var none = document.createElement('option');
      none.value = '';
      none.textContent = 'no live session found';
      targets.appendChild(none);
      if (!status || status === 'connected') status = 'broker connected, but no live pi session \\u2014 open one first';
      updateUi();
      return;
    }
    valid.forEach(function (row) {
      var option = document.createElement('option');
      option.value = row.name;
      option.textContent = row.name;
      targets.appendChild(option);
    });
    if (previous) {
      for (var i = 0; i < targets.options.length; i += 1) {
        if (targets.options[i].value === previous) { targets.value = previous; break; }
      }
    }
    if (!targets.value) targets.value = valid[0].name;
    if (!status || status === 'connected') status = 'connected';
    updateUi();
  }

  function submit() {
    if (sending) return;
    if (!picks.length) { status = 'pick at least one message'; updateUi(); return; }
    var target = targets.value;
    if (!target) { status = 'choose a target session'; updateUi(); return; }
    if (wsState !== 'on' || !ws) { connect(); updateUi(); return; }
    if (wsState !== 'on' || !ws) { status = 'connecting\\u2026'; updateUi(); return; }
    sending = true;
    status = 'sending\\u2026';
    updateUi();
    submitId = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    var prompt = composePrompt(instruction.value, picks);
    var frame = {
      v: WIRE_VERSION,
      type: 'annotation.submit',
      id: submitId,
      page: { url: location.href, title: document.title, ts: Date.now() },
      picks: pickPayload(),
      prompt: prompt,
      target: { namespace: 'local', name: target }
    };
    submitTimer = setTimeout(function () {
      if (!submitId) return;
      submitId = '';
      sending = false;
      status = 'no ack from broker (timeout)';
      updateUi();
    }, 10000);
    try {
      ws.send(JSON.stringify(frame));
    } catch (error) {
      clearTimeout(submitTimer);
      submitId = '';
      sending = false;
      status = 'cannot send: ' + (error && error.message ? error.message : error);
      updateUi();
    }
  }

  send.onclick = submit;

  updateUi();
  connect();
})();
</script>`;
}

// src/session-viewer/generate.ts
var import_meta = {};
var PI_PACKAGE = "@earendil-works/pi-coding-agent";
var EXPORT_MODULE = "dist/core/export-html/index.js";
var DEFAULT_THEME = "light";
var THEME_TWEAK = `<style>
:root { --toolPendingBg: #f8f4ec; --toolSuccessBg: #eef5ef; --toolErrorBg: #faf0ef; }
</style>`;
function mermaidRuntime() {
  for (const base of [__xferImportMetaUrl, (0, import_node_url.pathToFileURL)(path4.join(process.cwd(), "dist", "x"))]) {
    const candidate = new URL("./vendor/mermaid.min.js", base);
    try {
      return (0, import_node_fs.readFileSync)((0, import_node_url.fileURLToPath)(candidate), "utf8");
    } catch {
      continue;
    }
  }
  return (0, import_node_fs.readFileSync)(path4.join(path4.dirname((0, import_node_url.fileURLToPath)(__xferImportMetaUrl)), "..", "src", "session-viewer", "vendor", "mermaid.min.js"), "utf8");
}
var MERMAID_PATCH = (runtime) => `<script>${runtime}</script>
<script>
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
function injectPatches(html, sessionId, brokerPort) {
  const picker = overlayScript({ sessionId, brokerPort });
  const withPicker = injectAt(html, "</body>", picker, false);
  const headBlock = hasMermaidFence(html) ? `${THEME_TWEAK}
${MERMAID_PATCH(mermaidRuntime())}` : THEME_TWEAK;
  return injectAt(withPicker, "</head>", headBlock, true);
}
function hasMermaidFence(html) {
  if (/<code[^>]*class="[^"]*mermaid/.test(html)) return true;
  const match = /<script id="session-data"[^>]*>([^<]+)<\/script>/.exec(html);
  if (!match) return false;
  try {
    return Buffer.from(match[1], "base64").toString("utf8").includes("```mermaid");
  } catch {
    return false;
  }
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
  return modulePathFromManagedInstall() ?? modulePathFromNodeModules();
}
function modulePathFromManagedInstall() {
  const root = process.env.PI_MANAGED_INSTALL_ROOT;
  if (!root) return void 0;
  const version = fs.readFileSync(path4.join(root, "current-version"), "utf8").trim();
  const candidate = path4.join(root, "releases", version, "node_modules", PI_PACKAGE, EXPORT_MODULE);
  return fs.existsSync(candidate) ? candidate : void 0;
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
    await Promise.resolve(deps.sweepOldSnapshots()).catch(() => {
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
