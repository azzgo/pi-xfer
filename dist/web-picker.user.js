// ==UserScript==
// @name         Xfer Web Picker
// @namespace    pi.dotfiles
// @version      1.15.0
// @description  元素拾取 + 备注批注 + broker 连接/send + 复制 handoff prompt + 页面工具只读采集（v1.15.0：fab 只保留一个动作（点击 = 开始拾取），标注面板与录制操作收进悬停扇出——角标不再兼职第二个热区；备注面板空态自带「⌖ 拾取元素」「● 录制操作」入口，有标注后自动消失；暂存袋发送成功后抽屉自动收起；v1.14.1：fab 上的 marker 角标常驻显示——无 marker 时为灰色 0，仍可点开标注面板取目标/反查/网络/日志；v1.14.0：SSE 内容捕获——fetch text/event-stream 经 clone 旁路解析、EventSource 记录 message/命名事件，每流保留最近 50 条、逐条 8KB 尾部截断，SSE 专用 1MB 预算；network.sse op 分页读取事件内容；v1.13：Record 模式记时序事件与现场切片）
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @connect      127.0.0.1
// @run-at       document-idle
// ==/UserScript==

/**
 * Xfer Web Picker — userscript: pick/note core + broker connection + send flow + page tools.
 *
 * Pick/note core (unchanged from v1.0.0): Shadow-DOM overlay UI, fab with drag +
 * pick entry, frozen pick mode with layer switching (and 1-9 batch picks), IME-safe
 * note card, note panel, per-item delete, pick-mode keys (Enter / Esc / [ ] / 1-9
 * for layer + batch, ⇧Enter / ⌫ for the pending group, F for freeze), and
 *
 * Shift group (new in v1.5): ⇧Enter / ⇧click toggles the highlighted element into
 * a pending group (amber dashed marks, in-memory only — DOM refs can't persist);
 * Enter with a pending group opens the group note card → one shared note → every
 * member submits as a regular payloadFor record plus an optional `group` id string
 * linking members (solo picks never carry `group`, so the wire schema stays
 * backward compatible). Panel note edits sync across members of the same group.
 *
 * Draggable chrome + group reset (new in v1.11): the pick toolbar, note card
 * and note panel are drag-repositionable anywhere in the viewport (panel via
 * its header; positions persist per-tab in sessionStorage `pi.wp.barPos` /
 * `pi.wp.panelPos`). The toolbar now takes pointer events: tap 冻结 toggles
 * freeze, tap 退出 leaves pick mode, and a ⌫清空组合 chip appears while a
 * shift-group is pending (the Backspace key works too). Each amber group
 * mark's number badge is clickable and removes that one element from the
 * pending group. The panel's 清空 no longer asks for confirmation —
 * annotations are lightweight by design.
 *
 * Hover-expanded chrome (new in v1.12): the pick toolbar collapses to a PICK
 * pill and unfolds its key hints on hover, so an always-open hint strip no
 * longer covers the elements being annotated. Every hint chip is clickable and
 * does exactly what its key does — [ / ] step a layer, the 1-9 digits jump to
 * that layer, Enter pins, ⇧Enter toggles the pending group, F freezes, Esc
 * exits — so a mouse-only session never needs the keyboard. The fab's hover
 * fan-out rows hold their expanded state too, because collapsing the instant the
 * cursor crosses the edge made the chips impossible to reach. The two holds are
 * deliberately different: the toolbar keeps its hints for BAR_HOLD_MS (10s) —
 * it sits mid-screen with many chips — while the fab and its two rows use
 * FAB_HOLD_MS (3s), a corner trigger with a single obvious target.
 *
 * Broker layer (new in v1.1; protocol v0.1 — NO token, localhost-trust model):
 *   - v1.10: the send button becomes a split button group (发送 → + ▾ more
 *     dropdown). The dropdown's 复制 handoff prompt asks the broker to render
 *     the EXACT handoff doc a submit would deliver (annotation.compose —
 *     broker-only info like the page-tool CLI path and follow-up channel
 *     instructions are baked in) and copies it to the clipboard, so a non-pi
 *     coding agent with bash access can receive the same handoff: paste it,
 *     and it can call `node broker-main.ts page-tool <target> <op>` itself.
 *     The prompt textarea sends with ⌘/Ctrl+Enter.
 *   - v1.9: picks are never deduped/overwritten (each pick is an independent
 *     record); cssPath forces nth-of-type whenever same-tag siblings exist so
 *     same-class table cells no longer collapse into one selector; every send
 *     appends PAGE_QUERY_RULE telling the agent to do all reverse page.request
 *     BEFORE touching code (HMR full reload breaks the userscript↔broker link).
 *   - manual connect only: ws://127.0.0.1:4719/ws by default; broker URL (incl.
 *     the port — relevant since the broker falls back to an ephemeral port when
 *     4719 is squatted by another program, see /xfer broker status) editable in
 *     the settings modal (GM `wp.brokerUrl`); hello on open → welcome → green
 *     status dot on the fab. Reconnect is NEVER automatic. Clicking the panel's
 *     conn pill while off dials the saved/default URL first; only a failed
 *     attempt opens the settings modal.
 *   - send box at the bottom of the note panel: prompt textarea (optional —
 *     empty sends DEFAULT_PROMPT: respond to each pick's note, or explain the
 *     element's rendering) + searchable
 *     target combobox fed by targets.list → targets.result (row = name +
 *     `cwd · status`; type-to-filter, ↑↓/Enter 或点击选择), last-used
 *     target persisted in GM `wp.lastTarget`, ⟳ manual refresh.
 *   - annotation.submit (picks reuse the payloadFor schema verbatim) → ack toasts
 *     the handoff_id, closes the note panel and clears the local batch; error
 *     frames toast code + message and keep the panel open.
 *   - page tools (v1.6): inbound page.request{tool:{op, params}} runs ONE of the
 *     fixed read-only ops (page.info / dom.query / dom.html / console.logs /
 *     network.log / framework.inspect) against this page and replies
 *     page.response{ok:true, text:JSON}. No free-form eval, no human modal.
 *     console.* + fetch/XHR captures are always-on ring buffers (200 entries
 *     each, page-realm best-effort patch) so pre-request history is visible
 *     to the agent. The v1.2 ask modal is REMOVED — agents confirm with the
 *     user in their own session, not on the page.
 *   - frames are built only through PROTOCOL constants + frame() builders — the
 *     wire protocol lives in exactly one place, never written inline.
 *   - page tools v1.14: SSE content capture. fetch responses whose content-type
 *     is text/event-stream are cloned (the page keeps the original untouched)
 *     and the clone is pumped by a background SSE frame parser; EventSource
 *     wrappers record `message` plus named events (via a wrapped
 *     addEventListener). Per stream: last 50 events, each tail-capped at 8KB;
 *     a global SSE-only 1MB budget evicts oldest stream buffers first (an
 *     evicted stream's record stays in netRing with sse.captured=false so the
 *     metadata count survives). The new network.sse op returns event slices
 *     (urlFilter/lastN/eventLast/maxCharsPerEvent) under the frame budget.
 *   - fab badge v1.14.1: the marker count badge on the fab is always shown —
 *     `0` in a dim slate style when the batch is empty and a lighter slate when
 *     it has markers — no alarm red. Clicking it opens the note panel either way,
 *     because targets / reverse lookup / network / logs are useful with no marker
 *     collected.
 *
 * Storage contract — existing keys stay `pi.wp.*`; the two GM connection keys keep
 * the round-trial names (no `pi.` prefix) for continuity:
 *   - pi.wp.picks   sessionStorage  per-tab pick batch (array of payloadFor
 *                                   records; schema below must stay stable)
 *   - pi.wp.fabPos  sessionStorage  fab position {x, y}
 *   - pi.wp.barPos  sessionStorage  pick toolbar position {x, y} (after first drag)
 *   - pi.wp.panelPos sessionStorage  note panel position {x, y} (after first drag)
 *   - pi.wp.debug   GM storage      debug flag (boolean; toggle at runtime via
 *                                   window.__PI_WP_API__.setDebug(true|false))
 *   - wp.brokerUrl  GM storage      broker WS URL override (settings modal)
 *   - wp.lastTarget GM storage      last used local target name (persisted choice)
 *   - wp.frameworkProps GM storage  framework.inspect props/state opt-in (default off;
 *                                   settings modal checkbox / __PI_WP_API__)
 *
 * Install (Tampermonkey):
 *   1. Open the Tampermonkey Dashboard → "+" (Create a new script).
 *   2. Replace the editor content with this entire file and save (Ctrl/Cmd+S).
 *   3. Reload any page: the round fab appears near the bottom-right corner.
 *      click the fab to start / stop picking (panel, record and the trigger
 *      toggle all live in its hover fan-out and the Tampermonkey menu);
 *      ⌫ (or the toolbar chip / a group mark's number badge) clears pending group
 *      members; toolbar / note card / panel are all draggable.
 */

(() => {
  // web-picker.src/constants.js
  var KEY_PICKS = "pi.wp.picks";
  var KEY_POS = "pi.wp.fabPos";
  var KEY_BAR_POS = "pi.wp.barPos";
  var KEY_PANEL_POS = "pi.wp.panelPos";
  var KEY_REC = "pi.wp.rec";
  var GM_DEBUG = "pi.wp.debug";
  var HOST_FLAG = "data-pi-wp-host";
  var MAX_DEPTH = 8;
  var HOTKEY = { code: "KeyP", alt: true, shift: true };
  var GM_BROKER = "wp.brokerUrl";
  var GM_TARGET = "wp.lastTarget";
  var GM_FPROPS = "wp.frameworkProps";
  var GM_FAB_SIZE = "pi.wp.fabSize";
  var DEFAULT_BROKER_URL = "ws://127.0.0.1:4719";
  var CAPTURE_MAX = 200;
  var RESULT_MAX_CHARS = 5e5;
  var REC_MAX_EVENTS = 50;
  var REC_SLICE_MAX = 60;
  var SSE_BUDGET_CHARS = 1024 * 1024;
  var SSE_MAX_EVENTS = 50;
  var SSE_MSG_MAX_CHARS = 8e3;
  var DEFAULT_STYLE_PROPS = [
    "display",
    "position",
    "color",
    "background-color",
    "font-size",
    "font-weight",
    "font-family",
    "line-height",
    "text-align",
    "overflow",
    "z-index",
    "opacity",
    "visibility",
    "width",
    "height",
    "margin",
    "padding",
    "border",
    "border-radius",
    "flex-direction",
    "gap"
  ];

  // web-picker.src/storage.js
  var gm = {
    get(k, d) {
      try {
        const v = GM_getValue(k);
        return v === void 0 ? d : v;
      } catch (e) {
        return d;
      }
    },
    set(k, v) {
      try {
        GM_setValue(k, v);
      } catch (e) {
      }
    }
  };
  function fabHiddenKey(origin) {
    return "wp.fabHidden." + origin;
  }
  function debugLog(...args) {
    if (gm.get(GM_DEBUG, false) !== true) return;
    console.log("[pi.wp]", ...args);
  }
  function loadBatch() {
    try {
      const s = sessionStorage.getItem(KEY_PICKS);
      const b = s ? JSON.parse(s) : [];
      return Array.isArray(b) ? b : [];
    } catch (e) {
      return [];
    }
  }
  function saveBatch(b) {
    try {
      sessionStorage.setItem(KEY_PICKS, JSON.stringify(b));
    } catch (e) {
    }
  }
  var GM_ENABLED_ORIGINS = "wp.enabledOrigins";
  function isDefaultAllowedHost(hostname) {
    const h = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
    if (h === "localhost" || h.endsWith(".localhost")) return true;
    if (/^127(?:\.\d{1,3}){3}$/.test(h)) return true;
    if (h === "::1" || h === "::") return true;
    if (/^::ffff:127(?:\.\d{1,3}){3}$/.test(h)) return true;
    return h === "0:0:0:0:0:0:0:1";
  }
  function originEnabled() {
    if (isDefaultAllowedHost(location.hostname)) return true;
    const list = gm.get(GM_ENABLED_ORIGINS, []);
    return Array.isArray(list) && list.indexOf(location.origin) >= 0;
  }
  function setOriginEnabled(on) {
    const list = Array.isArray(gm.get(GM_ENABLED_ORIGINS, [])) ? gm.get(GM_ENABLED_ORIGINS, []) : [];
    const i = list.indexOf(location.origin);
    if (on && i < 0) list.push(location.origin);
    if (!on && i >= 0) list.splice(i, 1);
    gm.set(GM_ENABLED_ORIGINS, list);
  }

  // src/core/wire.ts
  var WIRE_VERSION = 0;
  var WIRE = {
    V: WIRE_VERSION,
    KIND_HELLO: "hello",
    KIND_WELCOME: "welcome",
    KIND_ACK: "ack",
    KIND_ERROR: "error",
    KIND_SUBMIT: "annotation.submit",
    KIND_COMPOSE: "annotation.compose",
    KIND_TARGETS_LIST: "targets.list",
    KIND_TARGETS_RESULT: "targets.result",
    KIND_STAGE: "annotation.stage",
    KIND_BAG_LIST: "bag.list",
    KIND_BAG_SUBMIT: "bag.submit",
    KIND_BAG_UNSTAGE: "bag.unstage",
    KIND_PAGE_REQUEST: "page.request",
    KIND_PAGE_RESPONSE: "page.response",
    NS_LOCAL: "local"
  };
  var PAGE_OPS = {
    INFO: "page.info",
    DOM_QUERY: "dom.query",
    DOM_HTML: "dom.html",
    CONSOLE_LOGS: "console.logs",
    NETWORK_LOG: "network.log",
    SSE_LOG: "network.sse",
    FRAMEWORK_INSPECT: "framework.inspect",
    DOM_CLICK: "dom.click",
    DOM_SET_VALUE: "dom.setValue",
    PAGE_WAIT: "page.wait"
  };
  var PAGE_OP_KINDS = {
    [PAGE_OPS.INFO]: "read",
    [PAGE_OPS.DOM_QUERY]: "read",
    [PAGE_OPS.DOM_HTML]: "read",
    [PAGE_OPS.CONSOLE_LOGS]: "read",
    [PAGE_OPS.NETWORK_LOG]: "read",
    [PAGE_OPS.SSE_LOG]: "read",
    [PAGE_OPS.FRAMEWORK_INSPECT]: "read",
    [PAGE_OPS.DOM_CLICK]: "write",
    [PAGE_OPS.DOM_SET_VALUE]: "write",
    [PAGE_OPS.PAGE_WAIT]: "read"
  };

  // web-picker.src/protocol.js
  function frame(type, extra) {
    return Object.assign({ v: WIRE.V, type }, extra);
  }
  function frameHello() {
    return frame(WIRE.KIND_HELLO, {
      client: { ua: "tampermonkey", tab: { id: pageTabId(), url: location.href, title: document.title } }
    });
  }
  function pageTabId() {
    const KEY = "pi.wp.tabId";
    try {
      let id = sessionStorage.getItem(KEY);
      if (!id) {
        id = "tab-" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
        sessionStorage.setItem(KEY, id);
      }
      return id;
    } catch (e) {
      return "tab-" + Date.now().toString(36);
    }
  }
  function frameSubmit(id, prompt, targetName, record) {
    return frame(WIRE.KIND_SUBMIT, {
      id,
      page: { url: location.href, title: document.title },
      picks: loadBatch(),
      prompt,
      ...record ? { record } : {},
      target: { namespace: WIRE.NS_LOCAL, name: targetName }
    });
  }
  function frameCompose(id, prompt, targetName, record) {
    return frame(WIRE.KIND_COMPOSE, {
      id,
      page: { url: location.href, title: document.title },
      picks: loadBatch(),
      prompt,
      ...record ? { record } : {},
      ...targetName ? { target: { namespace: WIRE.NS_LOCAL, name: targetName } } : {}
    });
  }
  function frameTargetsList(id) {
    return frame(WIRE.KIND_TARGETS_LIST, { id });
  }
  function framePageResponse(id, ok, payload) {
    return frame(WIRE.KIND_PAGE_RESPONSE, {
      id,
      ok,
      ...ok ? { text: payload } : { error: payload }
    });
  }
  function frameStage(id, pick) {
    return frame(WIRE.KIND_STAGE, {
      id,
      pick,
      page: { tabId: pageTabId(), origin: location.origin, url: location.href, title: document.title, ts: Date.now() }
    });
  }
  function frameBagList(id) {
    return frame(WIRE.KIND_BAG_LIST, { id });
  }
  function frameBagSubmit(id, prompt, targetName) {
    return frame(WIRE.KIND_BAG_SUBMIT, {
      id,
      prompt,
      target: { namespace: WIRE.NS_LOCAL, name: targetName }
    });
  }
  function frameBagUnstage(id, entryId) {
    return frame(WIRE.KIND_BAG_UNSTAGE, { id, entryId });
  }

  // web-picker.src/json-safe.js
  var JSON_SAFE_CAPS = { maxDepth: 5, maxStr: 1e5, maxArray: 500, maxKeys: 200 };
  function jsonSafe(value) {
    let truncated = false;
    function walk(v, depth) {
      if (v === null || typeof v === "number" || typeof v === "boolean") return v;
      if (v === void 0) return null;
      if (typeof v === "bigint" || typeof v === "symbol") {
        truncated = true;
        return String(v);
      }
      if (typeof v === "function") {
        truncated = true;
        return "ƒ " + (v.name || "anonymous");
      }
      if (typeof v === "string") {
        if (v.length > JSON_SAFE_CAPS.maxStr) {
          truncated = true;
          return v.slice(0, JSON_SAFE_CAPS.maxStr) + "…[truncated]";
        }
        return v;
      }
      if (v instanceof Error) {
        return { name: v.name, message: v.message, stack: walk(v.stack == null ? "" : String(v.stack), depth + 1) };
      }
      if (depth >= JSON_SAFE_CAPS.maxDepth) {
        truncated = true;
        return "[maxDepth]";
      }
      if (Array.isArray(v)) {
        if (v.length > JSON_SAFE_CAPS.maxArray) truncated = true;
        return v.slice(0, JSON_SAFE_CAPS.maxArray).map((x) => walk(x, depth + 1));
      }
      if (typeof v !== "object") {
        truncated = true;
        return String(v);
      }
      const out = {};
      let keys;
      try {
        keys = Object.keys(v);
      } catch (e) {
        truncated = true;
        return "[uninspectable]";
      }
      if (keys.length > JSON_SAFE_CAPS.maxKeys) truncated = true;
      for (const k of keys.slice(0, JSON_SAFE_CAPS.maxKeys)) {
        try {
          out[k] = walk(v[k], depth + 1);
        } catch (e) {
          truncated = true;
          out[k] = "[error]";
        }
      }
      return out;
    }
    let text;
    try {
      text = JSON.stringify(walk(value, 0));
    } catch (e) {
      truncated = true;
      text = '"[unserializable]"';
    }
    return { text: text === void 0 ? "null" : text, truncated };
  }

  // web-picker.src/capture.js
  var consoleRing = [];
  var netRing = [];
  function ringPush(ring, rec) {
    ring.push(rec);
    if (ring.length > CAPTURE_MAX) {
      const removed = ring.splice(0, ring.length - CAPTURE_MAX);
      for (const r of removed) {
        if (r && r.sseStream) sseEvict(r.sseStream);
      }
    }
  }
  var sseStreams = /* @__PURE__ */ new Map();
  var sseSeq = 0;
  var sseBudgetUsed = 0;
  function sseRecord(rec) {
    const st = { id: "s" + ++sseSeq, rec, ring: [], chars: 0 };
    rec.sse = { id: st.id, msgs: 0, chars: 0, captured: true, events: st.ring };
    rec.sseStream = st;
    sseStreams.set(st.id, st);
    return st;
  }
  function ssePush(st, ev) {
    try {
      const full = typeof ev.data === "string" ? ev.data : "";
      const text = full.length > SSE_MSG_MAX_CHARS ? full.slice(-SSE_MSG_MAX_CHARS) : full;
      const entry = { ts: Date.now(), type: ev.type || "message", data: text };
      if (ev.id) entry.id = ev.id;
      st.ring.push(entry);
      if (st.ring.length > SSE_MAX_EVENTS) st.chars -= (st.ring.shift().data || "").length;
      st.chars += text.length;
      st.rec.sse.msgs++;
      st.rec.sse.chars += full.length;
      sseBudgetUsed += text.length;
      while (sseBudgetUsed > SSE_BUDGET_CHARS) {
        const oldest = sseStreams.values().next().value;
        if (!oldest || oldest === st) break;
        sseEvict(oldest);
      }
    } catch (e) {
    }
  }
  function sseEvict(st) {
    try {
      sseStreams.delete(st.id);
      sseBudgetUsed -= st.chars;
      const rec = st.rec;
      if (rec && rec.sse) {
        rec.sse.captured = false;
        rec.sse.events.length = 0;
      }
      if (rec && rec.sseStream === st) rec.sseStream = void 0;
    } catch (e) {
    }
  }
  function sseParseBlock(st, block) {
    let data = [];
    let type = "message";
    let id;
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const eq = line.indexOf(":");
      const field = eq === -1 ? line : line.slice(0, eq);
      const value = eq === -1 ? "" : line.slice(eq + 1).replace(/^ /, "");
      if (field === "data") data.push(value);
      else if (field === "event") type = value;
      else if (field === "id") id = value;
    }
    if (data.length) ssePush(st, { type, id, data: data.join("\n") });
  }
  async function pumpFetchSse(st, stream) {
    const decoder = new TextDecoder();
    let buf = "";
    try {
      const reader = stream.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        buf = buf.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        let idx;
        while ((idx = buf.indexOf("\n\n")) !== -1) {
          sseParseBlock(st, buf.slice(0, idx));
          buf = buf.slice(idx + 2);
        }
      }
      const tail = buf.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
      if (tail.trim()) sseParseBlock(st, tail);
    } catch (e) {
    }
  }
  function maybeCaptureSse(res, rec) {
    try {
      if (rec.kind !== "sse" || !res || !res.body || typeof res.clone !== "function") return;
      const clone = res.clone();
      if (!clone.body) return;
      const st = sseRecord(rec);
      void pumpFetchSse(st, clone.body);
    } catch (e) {
    }
  }
  function captureRealm() {
    try {
      return typeof unsafeWindow !== "undefined" && unsafeWindow ? unsafeWindow : window;
    } catch (e) {
      return window;
    }
  }
  function fmtCaptureArg(v) {
    try {
      if (typeof v === "string") return v;
      if (v instanceof Error) return v.stack || String(v);
      const t2 = jsonSafe(v).text;
      return t2.length > 400 ? t2.slice(0, 400) + "…" : t2;
    } catch (e) {
      return String(v);
    }
  }
  function installCapture() {
    const realm = captureRealm();
    try {
      for (const level of ["debug", "log", "info", "warn", "error"]) {
        const original = realm.console && typeof realm.console[level] === "function" ? realm.console[level] : null;
        if (!original) continue;
        realm.console[level] = function(...args) {
          try {
            const first = typeof args[0] === "string" ? args[0] : "";
            if (!first.startsWith("[pi.wp]")) {
              const rec = { level, text: args.map(fmtCaptureArg).join(" "), ts: Date.now() };
              if (level === "error" && args[0] instanceof Error && args[0].stack) rec.stack = String(args[0].stack).slice(0, 2e3);
              ringPush(consoleRing, rec);
            }
          } catch (e) {
          }
          return original.apply(this === void 0 ? realm.console : this, args);
        };
      }
    } catch (e) {
    }
    try {
      realm.addEventListener("error", (ev) => {
        try {
          const err = ev && ev.error;
          ringPush(consoleRing, {
            level: "error",
            text: ev && ev.message || "window.onerror",
            stack: err && err.stack ? String(err.stack).slice(0, 2e3) : void 0,
            ts: Date.now()
          });
        } catch (e) {
        }
      });
      realm.addEventListener("unhandledrejection", (ev) => {
        try {
          const reason = ev && ev.reason;
          ringPush(consoleRing, {
            level: "error",
            text: "unhandledrejection: " + fmtCaptureArg(reason),
            stack: reason && reason.stack ? String(reason.stack).slice(0, 2e3) : void 0,
            ts: Date.now()
          });
        } catch (e) {
        }
      });
    } catch (e) {
    }
    try {
      const origFetch = realm.fetch;
      if (typeof origFetch === "function") {
        realm.fetch = function(...args) {
          const started = Date.now();
          const req = args[0];
          const url = typeof req === "string" ? req : req && req.url || "";
          const method = args[1] && args[1].method || req && req.method || "GET";
          const rec = { method: String(method), url: String(url).slice(0, 500), ts: started, pending: true };
          ringPush(netRing, rec);
          const done = (res, error) => {
            try {
              if (error) {
                rec.status = 0;
                rec.error = String(error && error.message || error).slice(0, 200);
                rec.pending = false;
              } else {
                rec.status = res && res.status;
                let ct = "";
                try {
                  ct = String(res && res.headers && res.headers.get("content-type") || "");
                } catch (e) {
                }
                if (ct.includes("text/event-stream")) {
                  rec.kind = "sse";
                } else rec.pending = false;
              }
              rec.durationMs = Date.now() - started;
            } catch (e) {
            }
          };
          return origFetch.apply(this, args).then(
            (res) => {
              done(res);
              maybeCaptureSse(res, rec);
              return res;
            },
            (err) => {
              done(null, err);
              throw err;
            }
          );
        };
      }
    } catch (e) {
    }
    try {
      const ES = realm.EventSource;
      if (typeof ES === "function") {
        realm.EventSource = function(url, cfg) {
          const es = new ES(url, cfg);
          try {
            const rec = { method: "GET", url: String(url || "").slice(0, 500), status: "pending", ts: Date.now(), pending: true, kind: "sse", msgs: 0 };
            ringPush(netRing, rec);
            const st = sseRecord(rec);
            es.addEventListener("open", () => {
              rec.status = es.status || 200;
            });
            es.addEventListener("message", (ev) => {
              rec.msgs++;
              ssePush(st, { type: "message", id: ev && ev.lastEventId, data: ev && ev.data });
            });
            es.addEventListener("error", () => {
              if (es.readyState === 2) rec.pending = false;
            });
            const origAEL = es.addEventListener.bind(es);
            const seenNamed = /* @__PURE__ */ new Set();
            es.addEventListener = (type, cb, opts) => {
              if (typeof type === "string" && type !== "message" && type !== "open" && type !== "error" && !seenNamed.has(type)) {
                seenNamed.add(type);
                try {
                  origAEL(type, (ev) => {
                    rec.msgs++;
                    ssePush(st, { type, id: ev && ev.lastEventId, data: ev && ev.data });
                  }, opts);
                } catch (e) {
                }
              }
              return origAEL(type, cb, opts);
            };
          } catch (e) {
          }
          return es;
        };
        realm.EventSource.prototype = ES.prototype;
      }
    } catch (e) {
    }
    try {
      const XHR = realm.XMLHttpRequest;
      if (XHR && XHR.prototype) {
        const origOpen = XHR.prototype.open;
        const origSend = XHR.prototype.send;
        if (typeof origOpen === "function" && typeof origSend === "function") {
          XHR.prototype.open = function(method, url) {
            try {
              this.__wpNet = { method: String(method || "GET"), url: String(url || "").slice(0, 500), started: 0 };
            } catch (e) {
            }
            return origOpen.apply(this, arguments);
          };
          XHR.prototype.send = function() {
            let meta = null;
            try {
              meta = this.__wpNet || null;
            } catch (e) {
            }
            if (!meta) meta = { method: "GET", url: "", started: Date.now() };
            meta.started = Date.now();
            try {
              meta.rec = { method: meta.method, url: meta.url, ts: meta.started, pending: true };
              ringPush(netRing, meta.rec);
              this.addEventListener("loadend", () => {
                try {
                  const rec = meta.rec;
                  if (!rec) return;
                  rec.status = this.status;
                  rec.durationMs = Date.now() - (meta.started || Date.now());
                  rec.pending = false;
                } catch (e) {
                }
              });
            } catch (e) {
            }
            return origSend.apply(this, arguments);
          };
        }
      }
    } catch (e) {
    }
  }

  // web-picker.src/dom-utils.js
  var cssEscape = (s) => window.CSS && CSS.escape ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => "\\" + c);
  function cssPath(el) {
    if (el.id) return "#" + cssEscape(el.id);
    const parts = [];
    let cur = el, depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement && depth < MAX_DEPTH) {
      let sel = cur.nodeName.toLowerCase();
      if (cur.id) {
        parts.unshift("#" + cssEscape(cur.id));
        break;
      }
      const sibs = cur.parentElement ? Array.from(cur.parentElement.children).filter((s) => s.nodeName === cur.nodeName) : [cur];
      const nth = sibs.length > 1 ? ":nth-of-type(" + (sibs.indexOf(cur) + 1) + ")" : "";
      const stable = ["data-testid", "data-test", "data-component", "data-cy", "name"].find((a) => cur.getAttribute && cur.getAttribute(a));
      if (stable) {
        parts.unshift(sel + "[" + stable + '="' + cssEscape(String(cur.getAttribute(stable))) + '"]' + nth);
      } else {
        const cls = Array.from(cur.classList || []).filter((c) => c.length > 1).slice(0, 2);
        if (cls.length) {
          parts.unshift(sel + "." + cls.map(cssEscape).join(".") + nth);
        } else {
          parts.unshift(sel + nth);
        }
      }
      cur = cur.parentElement;
      depth++;
    }
    return parts.join(" > ") || el.nodeName.toLowerCase();
  }
  function xPath(el) {
    if (el.id) return '//*[@id="' + el.id + '"]';
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && cur !== document.documentElement) {
      let i = 1, sib = cur;
      while (sib = sib.previousElementSibling) {
        if (sib.nodeName === cur.nodeName) i++;
      }
      parts.unshift(cur.nodeName.toLowerCase() + "[" + i + "]");
      cur = cur.parentElement;
    }
    return "/" + parts.join("/");
  }
  function nearestScrollable(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      if (/(auto|scroll|overlay)/.test(cs.overflowY)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  function selectorPreview(el) {
    let s = el.tagName.toLowerCase();
    if (el.id) s += "#" + el.id;
    if (el.classList && el.classList.length) s += "." + Array.from(el.classList).slice(0, 2).join(".");
    return s;
  }
  var escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // web-picker.src/page-tools.js
  function writeOpsKey(origin) {
    return "wp.writeOps." + origin;
  }
  function createPageTools(env) {
    const e = env || {};
    const gm2 = e.gm;
    const doc = e.doc || document;
    const debugLog2 = e.debugLog || (() => {
    });
    const rings = { consoleRing: e.consoleRing || consoleRing, netRing: e.netRing || netRing };
    function writeAllowed() {
      return !!(gm2 && gm2.get(writeOpsKey(location.origin), false) === true);
    }
    function findOutside(selector) {
      if (typeof selector !== "string" || !selector) throw new Error("params.selector (CSS) is required");
      const el = doc.querySelector(selector);
      if (!el) return null;
      if (el.closest && el.closest("[" + HOST_FLAG + "]")) {
        throw new Error("refused: target is the picker overlay itself");
      }
      return el;
    }
    function toolPageInfo() {
      return {
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        viewport: { w: window.innerWidth, h: window.innerHeight },
        dpr: window.devicePixelRatio,
        scroll: { x: window.scrollX, y: window.scrollY },
        ua: navigator.userAgent,
        language: navigator.language,
        cookiesEnabled: navigator.cookieEnabled,
        ts: Date.now()
      };
    }
    function elToolInfo(el, styleProps) {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      const style = {};
      for (const p of styleProps) style[p] = cs.getPropertyValue(p);
      const attributes = {};
      for (const a of el.attributes) attributes[a.name] = a.value;
      return {
        selector: cssPath(el),
        xpath: xPath(el),
        tagName: el.tagName.toLowerCase(),
        id: el.id || void 0,
        classes: Array.from(el.classList || []),
        attributes,
        textPreview: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 200),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        visible: !!(r.width || r.height) && cs.visibility !== "hidden" && cs.display !== "none",
        style
      };
    }
    function toolDomQuery(params) {
      const selector = typeof params.selector === "string" ? params.selector : "";
      if (!selector) throw new Error("dom.query: params.selector (CSS) is required");
      const maxCount = Math.min(50, Math.max(1, Number(params.maxCount) || 10));
      const styleProps = Array.isArray(params.styleProps) && params.styleProps.length ? params.styleProps.filter((s) => typeof s === "string").slice(0, 30) : DEFAULT_STYLE_PROPS;
      const all = doc.querySelectorAll(selector);
      const nodes = Array.from(all).slice(0, maxCount);
      return {
        selector,
        matched: all.length,
        returned: nodes.length,
        elements: nodes.map((el) => elToolInfo(el, styleProps))
      };
    }
    function pruneClone(el, depth) {
      const clone = el.cloneNode(false);
      if (depth > 1) {
        for (const child of Array.from(el.childNodes)) {
          try {
            if (child.nodeType === 3) {
              const t2 = (child.textContent || "").trim();
              if (t2) clone.appendChild(doc.createTextNode(t2.slice(0, 80) + " "));
            } else if (child.nodeType === 1) {
              clone.appendChild(pruneClone(child, depth - 1));
            }
          } catch (err) {
          }
        }
      } else if (el.childNodes && el.childNodes.length) {
        clone.appendChild(doc.createTextNode("…"));
      }
      return clone;
    }
    function toolDomHtml(params) {
      const selector = typeof params.selector === "string" ? params.selector : "body";
      const maxLength = Math.min(2e5, Math.max(200, Number(params.maxLength) || 2e4));
      const maxDepth = Math.max(1, Math.min(20, Number(params.maxDepth) || 8));
      const target = doc.querySelector(selector);
      if (!target) throw new Error("dom.html: no element matches " + selector);
      let html;
      try {
        html = pruneClone(target, maxDepth).outerHTML;
      } catch (err) {
        throw new Error("dom.html: serialization failed on " + selector + " (" + (err && err.message ? err.message : String(err)) + ")");
      }
      let truncated = false;
      if (html.length > maxLength) {
        html = html.slice(0, maxLength);
        truncated = true;
      }
      return { selector, maxDepth, length: html.length, truncated, html };
    }
    function toolConsoleLogs(params) {
      const lastN = Math.min(500, Math.max(1, Number(params.lastN) || 50));
      const sinceTs = typeof params.sinceTs === "number" ? params.sinceTs : 0;
      const level = typeof params.level === "string" ? params.level : null;
      const all = rings.consoleRing.filter((en) => en.ts >= sinceTs && (!level || en.level === level));
      return { total: all.length, returned: Math.min(lastN, all.length), entries: all.slice(-lastN) };
    }
    function toolNetworkLog(params) {
      const lastN = Math.min(500, Math.max(1, Number(params.lastN) || 50));
      const filter = typeof params.urlFilter === "string" ? params.urlFilter.toLowerCase() : null;
      const all = rings.netRing.filter((en) => !filter || en.url.toLowerCase().includes(filter));
      return { total: all.length, returned: Math.min(lastN, all.length), entries: all.slice(-lastN) };
    }
    function toolSseLog(params) {
      const urlFilter = typeof params.urlFilter === "string" ? params.urlFilter.toLowerCase() : null;
      const lastN = Math.min(20, Math.max(1, Number(params.lastN) || 5));
      const eventLast = Math.min(SSE_MAX_EVENTS, Math.max(1, Number(params.eventLast) || 10));
      const maxChars = Math.min(SSE_MSG_MAX_CHARS, Math.max(64, Number(params.maxCharsPerEvent) || 2e3));
      const all = rings.netRing.filter((en) => en && en.sse && (!urlFilter || en.url.toLowerCase().includes(urlFilter)));
      const streams = all.slice(-lastN).map((en) => {
        const s = en.sse;
        return {
          stream: s.id,
          url: en.url,
          method: en.method,
          status: en.status,
          pending: en.pending,
          msgs: s.msgs,
          chars: s.chars,
          captured: s.captured,
          events: s.captured ? s.events.slice(-eventLast).map((ev) => ({
            ts: ev.ts,
            type: ev.type,
            ...ev.id !== void 0 ? { id: ev.id } : {},
            data: ev.data.length > maxChars ? ev.data.slice(-maxChars) : ev.data
          })) : []
        };
      });
      return { total: all.length, returned: streams.length, streams };
    }
    function chainTargetEl(el) {
      try {
        const uw = typeof unsafeWindow !== "undefined" ? unsafeWindow : null;
        if (!uw || !uw.document) return el;
        const pageEl = uw.document.querySelector(cssPath(el));
        return pageEl || el;
      } catch (err) {
        return el;
      }
    }
    function reactChain(el, maxDepth, withProps) {
      const chain = [];
      try {
        for (const k of Object.getOwnPropertyNames(el)) {
          if (!k.startsWith("__reactFiber$") && !k.startsWith("__reactInternalInstance$")) continue;
          let f = el[k], guard = 0;
          while (f && guard++ < 200 && chain.length < maxDepth) {
            const t2 = f.type;
            if (t2 && (t2.name || t2.displayName)) {
              const src = f._debugSource;
              const level = { component: t2.displayName || t2.name || "" };
              if (src && src.fileName) {
                level.file = src.fileName;
                level.line = src.lineNumber || 0;
              }
              if (withProps && f.memoizedProps !== void 0) level.props = f.memoizedProps;
              chain.push(level);
            }
            f = f.return;
          }
          if (chain.length) break;
        }
      } catch (err) {
      }
      return chain;
    }
    function vueChain(el, maxDepth, withProps) {
      const chain = [];
      try {
        let vm = el.__vueParentComponent || el.__vue__ || null, guard = 0;
        while (vm && guard++ < 200 && chain.length < maxDepth) {
          const opts = vm.$options || {};
          const name = vm.type && (vm.type.name || vm.type.__name) || opts.name || opts.__name || "";
          if (opts.__file || name) {
            const level = { component: name };
            if (opts.__file) level.file = opts.__file;
            if (withProps && vm.$props !== void 0) level.props = vm.$props;
            chain.push(level);
          }
          vm = vm.$parent || null;
        }
      } catch (err) {
      }
      return chain;
    }
    function toolFrameworkInspect(params) {
      const selector = typeof params.selector === "string" ? params.selector : "";
      if (!selector) throw new Error("framework.inspect: params.selector (CSS) is required");
      const el = doc.querySelector(selector);
      if (!el) throw new Error("framework.inspect: no element matches " + selector);
      const maxDepth = Math.max(1, Math.min(10, Number(params.maxDepth) || 5));
      const withProps = params.props !== void 0 ? !!params.props : gm2 ? gm2.get(GM_FPROPS, false) === true : false;
      const target = chainTargetEl(el);
      let chain = reactChain(target, maxDepth, withProps);
      let framework = chain.length ? "react" : null;
      if (!chain.length) {
        chain = vueChain(target, maxDepth, withProps);
        framework = chain.length ? "vue" : null;
      }
      return { selector, framework, withProps, depth: chain.length, chain };
    }
    function styleOf(el) {
      try {
        return typeof getComputedStyle === "function" ? getComputedStyle(el) : null;
      } catch (err) {
        return null;
      }
    }
    function elVisible(el) {
      const r = el.getBoundingClientRect();
      if (!(r.width || r.height)) return false;
      const cs = styleOf(el);
      return !cs || cs.visibility !== "hidden" && cs.display !== "none";
    }
    const SHADOW_SCAN_LIMIT = 3e3;
    function insideShadow(selector) {
      let visited = 0;
      const walk = (root) => {
        for (const el of root.querySelectorAll("*")) {
          if (++visited > SHADOW_SCAN_LIMIT) return false;
          if (el.shadowRoot && (el.shadowRoot.querySelector(selector) || walk(el.shadowRoot))) return true;
        }
        return false;
      };
      try {
        return walk(doc);
      } catch (err) {
        return false;
      }
    }
    function noMatch(op, selector) {
      const shadow = insideShadow(selector) ? " — a matching node exists inside a shadow root, which page tools cannot reach (ask a human or use the recorded pick instead)" : "";
      throw new Error(op + ": no element matches " + selector + shadow);
    }
    function assertClickable(el, selector) {
      if (el.disabled) throw new Error("dom.click: element is disabled (" + selector + ")");
      if (!elVisible(el)) throw new Error("dom.click: element is not visible (" + selector + ") — wait for it to render (page.wait) or check the page state");
      try {
        if (el.scrollIntoView) el.scrollIntoView({ block: "center", inline: "center" });
      } catch (err) {
      }
      const r = el.getBoundingClientRect();
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const hit = typeof doc.elementFromPoint === "function" ? doc.elementFromPoint(cx, cy) : el;
      if (hit && hit !== el && !(el.contains && el.contains(hit))) {
        const tag = hit.tagName ? hit.tagName.toLowerCase() + (hit.id ? "#" + hit.id : "") : "unknown";
        throw new Error("dom.click: click point (" + Math.round(cx) + "," + Math.round(cy) + ") is blocked by " + tag + " — dismiss or close the overlay first (inspect with dom.query)");
      }
      return { clientX: cx, clientY: cy };
    }
    function toolDomClick(params) {
      const el = findOutside(params.selector);
      if (!el) noMatch("dom.click", params.selector);
      const at = assertClickable(el, params.selector);
      const opts = {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: at.clientX,
        clientY: at.clientY,
        button: 0
      };
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
        const Ctor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
        try {
          el.dispatchEvent(new Ctor(type, opts));
        } catch (err) {
          el.dispatchEvent(new MouseEvent(type, opts));
        }
      }
      el.click();
      const result = { selector: cssPath(el), clicked: true, tagName: el.tagName.toLowerCase(), disabled: false };
      const expect = params.expect && typeof params.expect === "object" ? params.expect : null;
      if (expect && typeof expect.selector === "string" && expect.selector) {
        const wantPresent = expect.present === true;
        const got = !!doc.querySelector(expect.selector);
        result.expect = { selector: expect.selector, present: got };
        if (got !== wantPresent) {
          throw new Error("dom.click: expect failed — " + expect.selector + " is " + (got ? "still present" : "absent") + " after click (the click likely had no effect)");
        }
      }
      return result;
    }
    function toolDomSetValue(params) {
      const el = findOutside(params.selector);
      if (!el) noMatch("dom.setValue", params.selector);
      if (!("value" in el)) throw new Error("dom.setValue: element has no value property (" + el.tagName.toLowerCase() + ")");
      const value = params.value === void 0 || params.value === null ? "" : String(params.value);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
      setter.call(el, value);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { selector: cssPath(el), value, tagName: el.tagName.toLowerCase() };
    }
    function elMatches(selector, state) {
      const el = doc.querySelector(selector);
      if (!el) return false;
      if (state === "attached") return true;
      return elVisible(el) ? state !== "hidden" : state === "hidden";
    }
    async function toolPageWait(params) {
      const selector = typeof params.selector === "string" ? params.selector : "";
      if (!selector) throw new Error("page.wait: params.selector (CSS) is required");
      const state = params.state === "hidden" || params.state === "attached" ? params.state : "visible";
      const timeoutMs = Math.min(3e4, Math.max(0, Number(params.timeoutMs) || 0));
      const pollMs = Math.min(2e3, Math.max(16, Number(params.pollMs) || 100));
      const start = Date.now();
      if (elMatches(selector, state)) return { selector, state, satisfied: true, waitedMs: 0 };
      if (!timeoutMs) {
        throw new Error("page.wait: no element matches " + selector + " yet — retry shortly or pass timeoutMs to poll on the page side");
      }
      while (Date.now() - start < timeoutMs) {
        await new Promise((r) => setTimeout(r, pollMs));
        if (elMatches(selector, state)) return { selector, state, satisfied: true, waitedMs: Date.now() - start };
      }
      return { selector, state, satisfied: false, waitedMs: Date.now() - start };
    }
    const PAGE_TOOLS = {
      [PAGE_OPS.INFO]: toolPageInfo,
      [PAGE_OPS.DOM_QUERY]: toolDomQuery,
      [PAGE_OPS.DOM_HTML]: toolDomHtml,
      [PAGE_OPS.CONSOLE_LOGS]: toolConsoleLogs,
      [PAGE_OPS.NETWORK_LOG]: toolNetworkLog,
      [PAGE_OPS.SSE_LOG]: toolSseLog,
      [PAGE_OPS.FRAMEWORK_INSPECT]: toolFrameworkInspect,
      [PAGE_OPS.DOM_CLICK]: toolDomClick,
      [PAGE_OPS.DOM_SET_VALUE]: toolDomSetValue,
      [PAGE_OPS.PAGE_WAIT]: toolPageWait
    };
    function handlePageToolRequest(f, send) {
      const tool = f.tool && typeof f.tool === "object" && !Array.isArray(f.tool) ? f.tool : null;
      if (!tool || typeof tool.op !== "string") {
        send(f.id, false, "invalid_tool: missing tool.op");
        return;
      }
      const handler = PAGE_TOOLS[tool.op];
      if (!handler) {
        send(f.id, false, "unknown_op: " + tool.op + " (available: " + Object.keys(PAGE_TOOLS).join(", ") + ")");
        return;
      }
      if (PAGE_OP_KINDS[tool.op] === "write" && !writeAllowed()) {
        send(f.id, false, "denied_op: " + tool.op + " requires page-write authorization for " + location.origin + " (enable it in the picker settings modal)");
        return;
      }
      let result;
      const params = tool.params && typeof tool.params === "object" && !Array.isArray(tool.params) ? tool.params : {};
      debugLog2("page-tool op:", tool.op, JSON.stringify(params).slice(0, 200));
      const replyWith = (value) => {
        const text = jsonSafe(value).text;
        if (text.length > RESULT_MAX_CHARS) {
          send(f.id, false, "result_too_large");
          return;
        }
        send(f.id, true, text);
      };
      try {
        result = handler(params);
      } catch (err) {
        send(f.id, false, err && err.message ? String(err.message) : String(err));
        return;
      }
      if (!result || typeof result.then !== "function") {
        replyWith(result);
        return;
      }
      result.then(replyWith, (err) => send(f.id, false, err && err.message ? String(err.message) : String(err)));
    }
    return { PAGE_TOOLS, handlePageToolRequest, writeAllowed };
  }

  // web-picker.src/i18n.js
  var GM_LANG = "pi.wp.lang";
  var STRINGS = {
    "menu.connect": { en: "Connect broker", zh: "连接 broker" },
    "menu.disconnect": { en: "Disconnect broker", zh: "断开 broker" },
    "menu.settings": { en: "Connection settings…", zh: "连接设置…" },
    "menu.revokeAuto": { en: "Disable auto-connect for this domain", zh: "关闭本域名的自动连接" },
    "menu.enableOrigin": { en: "Enable picker on this site", zh: "在本站点启用 picker" },
    "menu.disableOrigin": { en: "Disable picker on this site", zh: "在本站点停用 picker" },
    "menu.openPanel": { en: "Open pick panel", zh: "打开标注面板" },
    "menu.startPick": { en: "Start picking", zh: "开始拾取" },
    "menu.toggleRecord": { en: "Start/stop recording", zh: "开始/停止录制" },
    "menu.reinject": { en: "Re-inject trigger", zh: "重新注入 trigger" },
    "menu.lang": { en: "Language → 中文", zh: "语言 → English" },
    "menu.fabSize": { en: "Fab size → large", zh: "悬浮按钮 → 大" },
    "menu.toggleFab.hide": { en: "Hide trigger", zh: "隐藏 trigger" },
    "menu.toggleFab.show": { en: "Show trigger", zh: "显示 trigger" },
    "toast.autoRevoked": { en: "Auto-connect revoked for {origin}", zh: "已撤销 {origin} 的自动连接授权" },
    "toast.reinjected": { en: "Trigger re-injected", zh: "trigger 已重新注入" },
    "toast.reinjectStuck": { en: "Trigger still on the page", zh: "trigger 仍在页面上" },
    "toast.langSwitched": { en: "Language set to English — reload the page to apply", zh: "语言已设为中文 — 刷新页面生效" },
    "toast.fabSize": { en: "Fab size: {size}", zh: "悬浮按钮大小：{size}" },
    "toast.fabHidden": { en: "Trigger hidden — hover the dot or use the menu to restore it", zh: "trigger 已隐藏 — 悬停小圆点或用菜单恢复" },
    "toast.fabShown": { en: "Trigger shown", zh: "trigger 已显示" },
    "toast.originEnabled": { en: "Picker enabled on {origin} — injected", zh: "已在 {origin} 启用 picker — 已注入" },
    "toast.originDisabled": { en: "Picker disabled on {origin} — reload to remove it", zh: "已在 {origin} 停用 picker — 刷新页面后移除" },
    "bar.cycle": { en: "cycle layer", zh: "切层" },
    "bar.prev": { en: "Previous layer", zh: "上一层" },
    "bar.next": { en: "Next layer", zh: "下一层" },
    "bar.jump": { en: "jump", zh: "跳层" },
    "bar.select": { en: "select", zh: "选中" },
    "bar.group": { en: "add/remove group", zh: "加组/移出" },
    "bar.clearGroup": { en: "clear group", zh: "清空组合" },
    "gclear.title": { en: "Clear pending group (or press ⌫)", zh: "清空待处理组合（也可按 ⌫）" },
    "bar.freeze": { en: "freeze", zh: "冻结" },
    "escx.title": { en: "Exit pick mode", zh: "退出拾取模式" },
    "bar.exit": { en: "exit", zh: "退出" },
    "fab.title": { en: "pi xfer — pick, record, hand off", zh: "pi xfer — 拾取、录制、交接" },
    "fab.hint": { en: "Click to start picking · hover for panel / record · right-click for the panel", zh: "点击开始拾取 · 悬停展开面板 / 录制 · 右键打开面板" },
    "fabrow.panel": { en: "Picks", zh: "标注面板" },
    "fabrow.panel.title": { en: "Open the pick panel", zh: "打开标注面板" },
    "fabrow.record": { en: "Record", zh: "录制操作" },
    "fabrow.record.title": { en: "Start/stop recording", zh: "开始/停止录制" },
    "fabrow.badge": { en: "Badge panel", zh: "badge 面板" },
    "cnt.title": { en: "Picked elements / record", zh: "已选元素 / 录制" },
    "panel.pick": { en: "⌖ Pick elements", zh: "⌖ 拾取元素" },
    "panel.pick.title": { en: "Start picking elements", zh: "开始拾取元素" },
    "panel.record": { en: "● Record actions", zh: "● 录制操作" },
    "panel.record.title": { en: "Start/stop recording", zh: "开始/停止录制" },
    "recbadge": { en: "panel", zh: "面板" },
    "recstop": { en: "■ Stop", zh: "■ 停止" },
    "recdiscard": { en: "Discard", zh: "丢弃" },
    "card.placeholder": { en: "Note (optional, Enter to submit)", zh: "备注（可选，留空直接回车提交）" },
    "card.cancel": { en: "Cancel Esc", zh: "取消 Esc" },
    "card.ok": { en: "✓ OK Enter", zh: "✓ 确认 Enter" },
    "card.groupPlaceholder": { en: "Group note (optional, shared by the whole group)", zh: "组备注（可选，整组共用这一条）" },
    "card.groupOk": { en: "✓ Submit {n} Enter", zh: "✓ 提交 {n} 项 Enter" },
    "panel.title": { en: "Picks", zh: "已选备注" },
    "panel.empty": { en: "No elements picked yet", zh: "还没有选中任何元素" },
    "panel.pclose.title": { en: "Close Esc", zh: "关闭 Esc" },
    "count.items": { en: "{n}", zh: "{n} 条" },
    "group.label": { en: "⧉ group {g}", zh: "⧉ 组 {g}" },
    "note.placeholder": { en: "Note… (auto-saves on blur)", zh: "备注…（失焦自动保存）" },
    "btn.delete": { en: "Delete", zh: "删除" },
    "pick.added": { en: "Picked {sel}", zh: "已选中 {sel}" },
    "pick.deleted": { en: "Deleted {sel}", zh: "已删除 {sel}" },
    "pick.cleared": { en: "Cleared {n} picks", zh: "已清空 {n} 条标注" },
    "pick.clearedAll": { en: "Cleared {n} picks + record", zh: "已清空 {n} 条标注及操作记录" },
    "pick.layers": { en: "{n}", zh: "{n}层" },
    "group.added": { en: "Added to group ({n} total)", zh: "已加入组合（共 {n} 项）" },
    "group.removed": { en: "Removed from group ({n} left)", zh: "已移出组合（剩 {n} 项）" },
    "group.cleared": { en: "Pending group cleared ({n} items)", zh: "已清空待处理组合（{n} 项）" },
    "group.tagTitle": { en: "Click to remove from group", zh: "点击移出组合" },
    "group.selected": { en: "Picked {n} · group {gid}", zh: "已选中 {n} 项 · 组 {gid}" },
    "note.saved": { en: "Note saved", zh: "备注已保存" },
    "note.synced": { en: " (synced to {n} in group)", zh: "（已同步组内 {n} 项）" },
    "record.deleted": { en: "Record deleted", zh: "已删除操作记录" },
    "record.summary": { en: "⏺ Record {id} · {n} events", zh: "⏺ 记录 {id} · {n} 事件" },
    "record.started": { en: "Recording started · interact with the page, stop from the banner or menu", zh: "录制开始 · 操作页面，用横幅或菜单停止" },
    "record.discarded": { en: "Recording discarded", zh: "录制已丢弃" },
    "record.done": { en: "Recording done · {n} events · open the panel to send", zh: "录制完成 · {n} 事件 · 打开面板发送" },
    "send.label": { en: "Send to agent (⌘/Ctrl+Enter to send · prompt optional)", zh: "发送到 agent（⌘/Ctrl+Enter 发送 · prompt 可留空）" },
    "prompt.placeholder": { en: "What should the agent do? Leave empty = respond to each pick’s note / explain the element’s rendering", zh: "要让 agent 做什么？留空 = 回应各标注的 note / 解释元素渲染逻辑" },
    "target.label": { en: "Target", zh: "目标" },
    "tinput.placeholder": { en: "broker not connected", zh: "未连接 broker" },
    "trefresh.title": { en: "Refresh target list", zh: "刷新 target 列表" },
    "conn.off": { en: "Not connected · click to connect", zh: "未连接 · 点击连接" },
    "conn.on": { en: "broker connected", zh: "broker 已连接" },
    "conn.connecting": { en: "Connecting…", zh: "连接中…" },
    "conn.blocked": { en: "Blocked by site policy", zh: "被站点策略拦截" },
    "pill.disconnect.title": { en: "Click to disconnect broker", zh: "点击断开 broker" },
    "pill.off.title": { en: "Click to connect broker (opens settings on failure)", zh: "点击连接 broker（失败会打开连接设置）" },
    "pill.blocked.title": { en: "This site's Content Security Policy blocks the local broker (connect-src) — retrying cannot succeed here; copy the handoff prompt instead", zh: "本站 CSP（connect-src）拦截了本地 broker — 重试也不会成功；请改用复制 handoff prompt" },
    "clearbtn": { en: "Clear", zh: "清空" },
    "sendbtn": { en: "Send →", zh: "发送 →" },
    "sendmore.title": { en: "More actions", zh: "更多操作" },
    "copyprompt": { en: "⧉ Copy handoff prompt", zh: "⧉ 复制 handoff prompt" },
    "copyprompt.sub": { en: "broker composes the full handoff doc → clipboard (send to any agent with bash)", zh: "broker 拼好完整 handoff 文档 → 剪贴板（发给任意有 bash 的 agent）" },
    "bag.stageMenu": { en: "↑ Stage to broker", zh: "↑ 暂存到 broker" },
    "bag.stageMenu.sub": { en: "move this page's picks into the cross-page staging bag (clears this page)", zh: "把本页的标注移入跨页暂存袋（本页清空）" },
    "bag.entry": { en: "Bag", zh: "暂存袋" },
    "bag.entry.title": { en: "Cross-page staging bag (requires broker connection)", zh: "跨页暂存袋（需要连接 broker）" },
    "bag.title": { en: "Staging bag", zh: "暂存袋" },
    "bag.countTruncated": { en: "{n} of {total} markers (sending covers all)", zh: "显示 {n} / 共 {total} 条（发送覆盖全部）" },
    "bag.refresh.title": { en: "Reload the bag from the broker", zh: "从 broker 重新拉取暂存袋" },
    "bag.refreshed": { en: "Bag reloaded ({n} markers)", zh: "暂存袋已刷新（{n} 条）" },
    "bag.refreshFailed": { en: "Reload failed: {detail}", zh: "刷新失败: {detail}" },
    "bag.count": { en: "{pages} pages · {n} markers", zh: "{pages} 页 · {n} 条" },
    "bag.empty": { en: "Bag is empty — on any connected page use ▾ → Stage to broker", zh: "暂存袋是空的 — 在已连接的页面用 ▾ → 暂存到 broker" },
    "bag.sendLabel": { en: "Send whole bag (multi-page provenance in one handoff)", zh: "整袋发送（多页 provenance 合成一只 handoff）" },
    "bag.promptPlaceholder": { en: "Note for the agent about this bag…", zh: "关于这批标注的说明…" },
    "bag.targetLabel": { en: "Target", zh: "发送目标" },
    "bag.send": { en: "Send bag", zh: "发送整袋" },
    "bag.delivered": { en: "Bag delivered (handoff {id}) — bag cleared", zh: "整袋已送达（handoff {id}）— 已清空" },
    "bag.emptyCannotSend": { en: "Bag is empty", zh: "暂存袋是空的" },
    "bag.copyHint": { en: "The bag lives on the broker — send it with Send bag; Copy prompt only covers this tab's picks", zh: "袋在 broker 上 — 用「发送整袋」；复制 prompt 只覆盖本页的标注" },
    "bag.noteReadonly": { en: "Bag entries are broker-owned — notes are fixed at staging time", zh: "袋条目由 broker 持有 — 备注以暂存时刻为准" },
    "bag.staged": { en: "Staged to broker ({n} in bag)", zh: "已暂存到 broker（袋内 {n} 条）" },
    "bag.stageFailed": { en: "Stage failed: {detail}", zh: "暂存失败: {detail}" },
    "bag.unstaged": { en: "Removed from the bag", zh: "已从暂存袋删除" },
    "bag.unstageFailed": { en: "Delete failed: {detail}", zh: "删除失败: {detail}" },
    // degraded-state button: deliberately short — the status line already says what
    // gets copied, and the full label overflowed the panel next to a long status.
    "copyprompt.offline": { en: "⧉ Copy", zh: "⧉ 复制" },
    "settings.title": { en: "Connection settings", zh: "连接设置" },
    "settings.burl": { en: "BROKER URL (WS)", zh: "BROKER 地址（WS）" },
    "settings.sprops": { en: "framework.inspect includes component props/state (default off)", zh: "framework.inspect 附带组件 props/state（默认关）" },
    "settings.sauto": { en: "Auto-connect broker on this domain (whitelist; reconnects automatically on reload)", zh: "本域名自动连接 broker（白名单；页面刷新后自动重连）" },
    "settings.swrite": { en: "Allow agent to operate this page (dom.click / dom.setValue, default off)", zh: "允许 agent 操作本页（dom.click / dom.setValue，默认关）" },
    "settings.cancel": { en: "Cancel", zh: "取消" },
    "settings.save": { en: "Save & connect", zh: "保存并连接" },
    "settings.toast.on": { en: "on", zh: "已开启" },
    "settings.toast.off": { en: "off", zh: "已关闭" },
    "settings.toast.revoked": { en: "revoked", zh: "已撤销" },
    "settings.toast.fprops": { en: "framework.inspect props/state {state}", zh: "framework.inspect props/state {state}" },
    "settings.toast.autoLink": { en: "Auto-connect on this page {state}", zh: "本页自动连接 {state}" },
    "settings.toast.write": { en: "Agent page-write permission {state}", zh: "agent 页面操作权限 {state}" },
    "settings.toast.saved": { en: "Saved, connecting…", zh: "已保存，连接中…" },
    "fz.on.title": { en: "Frozen: page interaction blocked, overlays won’t close on click/hover (click to toggle)", zh: "冻结：页面交互已屏蔽，浮层不会因点击/hover 关闭（点击此提示可切换）" },
    "fz.off.title": { en: "Live: hover can trigger the page (open submenus etc.) (click to toggle)", zh: "实时：hover 可触发页面（展开子菜单等）（点击此提示可切换）" },
    "fz.on": { en: "Frozen: page interaction blocked", zh: "冻结：页面交互已屏蔽" },
    "fz.off": { en: "Live: hover can trigger the page", zh: "实时：hover 可触发页面" },
    "combo.noSessions": { en: "(no active local sessions)", zh: "（无活跃 local session）" },
    "combo.none": { en: "no active local sessions", zh: "无活跃 local session" },
    "combo.noMatch": { en: "No matching target", zh: "无匹配目标" },
    "combo.hint": { en: "Type to filter · ↑↓ select · Enter confirm · Esc close", zh: "输入过滤 · ↑↓ 选择 · Enter 确认 · Esc 关闭" },
    "combo.switched": { en: "Target switched: {name}", zh: "目标已切换：{name}" },
    "combo.refreshed": { en: "Target list refreshed ({n})", zh: "目标列表已刷新（{n}）" },
    "combo.noneFound": { en: "No active local sessions found", zh: "没有发现活跃 local session" },
    "send.needContent": { en: "Pick elements, record actions, or write a prompt first", zh: "先标注元素、录制操作、或写 prompt" },
    "send.composing": { en: "Requesting full handoff prompt from broker…", zh: "正在向 broker 请求完整 handoff prompt…" },
    "send.composeFailed": { en: "Failed to compose prompt: {detail}", zh: "拼 prompt 失败: {detail}" },
    "send.clipboard": { en: "Clipboard unavailable (needs GM_setClipboard or https/localhost)", zh: "剪贴板不可用（需 GM_setClipboard 或 https/localhost）" },
    "send.copied": { en: "Handoff prompt copied ({n} chars · paste to any agent)", zh: "handoff prompt 已复制（{n} 字符 · 可粘贴给任意 agent）" },
    "send.copiedOffline": { en: "Handoff prompt composed in this tab and copied ({n} chars · no broker link, so no follow-up channel)", zh: "已在本页内拼好 handoff prompt 并复制（{n} 字符 · 未连 broker，无回查通道）" },
    "send.noTarget": { en: "No target available: run xfer listen in a pi session first", zh: "没有可用目标：先启动 pi session 的 xfer listen" },
    "send.noTargetOffline": { en: "No broker link — copy the handoff prompt instead (send button needs a connected broker)", zh: "未连接 broker — 请改用复制 handoff prompt（发送按钮需要已连接的 broker）" },
    "send.promptOnly.confirm": { en: "No elements picked — send prompt only?", zh: "没有标注任何元素，只发 prompt？" },
    "send.sending": { en: "Sending…", zh: "发送中…" },
    "send.delivered": { en: "Delivered to agent (handoff {id}) · tab {tab}", zh: "已送达 agent（handoff {id}）· tab {tab}" },
    "send.tabCopied": { en: "tabId {tab} copied", zh: "已复制 tabId {tab}" },
    "send.failed": { en: "Send failed: {detail}", zh: "发送失败: {detail}" },
    "send.connecting": { en: "Connecting {url} …", zh: "正在连接 {url} …" },
    "conn.wsFailed": { en: "WebSocket creation failed: {msg}", zh: "WS 创建失败: {msg}" },
    "toast.policyBlocked": { en: "Site policy (CSP connect-src) blocked the local broker connection — retrying cannot succeed on this page; the handoff prompt can still be copied offline", zh: "站点策略（CSP connect-src）拦截了本地 broker 连接 — 本页重试也不会成功；仍可在离线模式复制 handoff prompt" },
    "conn.brokerError": { en: "broker error: {code}", zh: "broker 错误: {code}" },
    "conn.closed": { en: "broker connection closed", zh: "broker 连接已断开" },
    "conn.unreachable": { en: "Cannot reach broker: {url} (edit the address in connection settings)", zh: "broker 连不上: {url}（连接设置里可改地址）" },
    "conn.disconnected": { en: "Disconnected", zh: "已断开" },
    "conn.notConnected": { en: "broker not connected", zh: "broker 未连接" },
    "conn.noResponse": { en: "broker no response", zh: "broker 无响应" },
    "conn.sendFailed": { en: "the page could not send this request (its payload is not serializable)", zh: "页面发不出这条请求（负载无法序列化）" }
  };
  var lang = (function detect() {
    const saved = gm.get(GM_LANG, "");
    if (saved === "en" || saved === "zh") return saved;
    return (typeof navigator !== "undefined" && navigator.language || "").toLowerCase().indexOf("zh") === 0 ? "zh" : "en";
  })();
  function toggleLang() {
    lang = lang === "zh" ? "en" : "zh";
    gm.set(GM_LANG, lang);
    return lang;
  }
  function t(key, vars) {
    const entry = STRINGS[key];
    if (!entry) {
      console.warn("[pi.wp.i18n] missing key:", key);
      return key;
    }
    let s = entry[lang] !== void 0 ? entry[lang] : entry.en;
    if (vars) for (const k in vars) s = s.split("{" + k + "}").join(String(vars[k]));
    return s;
  }

  // web-picker.src/broker-conn.js
  var BACKOFF_STEPS = [1e3, 4e3, 16e3];
  var BACKOFF_CAP = 6e4;
  var DEFAULT_PROMPT = "请逐条回应本页标注：note 写了要求的按 note 处理；没写 note 的，请解释该元素的渲染逻辑（组件与样式来源）。";
  function autoLinkKey(origin) {
    return "wp.autoLink." + origin;
  }
  function policyBlockedKey(origin) {
    return "wp.policyBlocked." + origin;
  }
  function createBrokerConn(deps) {
    const gm2 = deps.gm;
    const debugLog2 = deps.debugLog || (() => {
    });
    const toast = deps.toast || (() => {
    });
    const onPageRequest = deps.onPageRequest || (() => {
    });
    let ws = null;
    let wsState = "off";
    let policyWarned = false;
    let probing = false;
    let connectSettle = null;
    let connectingUrl = "";
    const pending = /* @__PURE__ */ new Map();
    let silent = false;
    let manualDown = false;
    let backoffTimer = null;
    let backoffStep = 0;
    function autoLinkAllowed() {
      return gm2.get(autoLinkKey(location.origin), false) === true;
    }
    function clearBackoff() {
      if (backoffTimer) {
        clearTimeout(backoffTimer);
        backoffTimer = null;
      }
      backoffStep = 0;
    }
    function scheduleReconnect() {
      if (manualDown || wsState === "blocked" || !autoLinkAllowed() || backoffTimer) return;
      const delay = backoffStep < BACKOFF_STEPS.length ? BACKOFF_STEPS[backoffStep] : BACKOFF_CAP;
      backoffStep++;
      debugLog2("auto-link: reconnect in", delay, "ms");
      backoffTimer = setTimeout(() => {
        backoffTimer = null;
        if (manualDown || wsState !== "off") return;
        silent = true;
        connect();
      }, delay);
    }
    function brokerUrl() {
      return gm2.get(GM_BROKER, DEFAULT_BROKER_URL);
    }
    function sendPayload(obj) {
      if (!ws || ws.readyState !== 1) return "not_connected";
      let text;
      try {
        text = JSON.stringify(obj);
      } catch (e) {
        debugLog2("frame not serializable:", e && e.message ? e.message : e);
        return "serialize_failed";
      }
      try {
        ws.send(text);
        return "";
      } catch (e) {
        return "send_failed";
      }
    }
    function sendFrame(obj) {
      return sendPayload(obj) === "";
    }
    function failResult(code, extra) {
      const message = code === "not_connected" ? t("conn.notConnected") : t("conn.sendFailed");
      return Object.assign({ ok: false, code, message }, extra || {});
    }
    function matchesBroker(ev, url) {
      if (!ev || ev.violatedDirective !== "connect-src") return false;
      const blocked = String(ev.blockedURI || "");
      if (!blocked) return false;
      try {
        const want = new URL(url);
        const got = new URL(blocked);
        if (got.host === want.host) return true;
      } catch (e) {
      }
      return blocked.indexOf("127.0.0.1") >= 0 || blocked.indexOf("localhost") >= 0;
    }
    function onPolicyViolation(ev) {
      if (wsState === "on" || !connectingUrl || !matchesBroker(ev, connectingUrl)) return;
      debugLog2("CSP blocked the broker connection:", ev.violatedDirective, ev.blockedURI);
      settleConnect(false);
      clearBackoff();
      gm2.set(policyBlockedKey(location.origin), true);
      setState("blocked");
      if (!silent && !policyWarned) {
        policyWarned = true;
        toast(t("toast.policyBlocked"));
      }
      silent = false;
    }
    function settleConnect(ok) {
      const settled = connectSettle;
      connectSettle = null;
      if (settled) settled(ok);
    }
    function armPolicyListener() {
      try {
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("securitypolicyviolation", onPolicyViolation, true);
        }
      } catch (e) {
      }
    }
    function disarmPolicyListener() {
      try {
        if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
          document.removeEventListener("securitypolicyviolation", onPolicyViolation, true);
        }
      } catch (e) {
      }
    }
    function setState(s) {
      wsState = s;
      deps.onState(s);
    }
    function connect() {
      clearBackoff();
      manualDown = false;
      if (ws) {
        try {
          ws.close();
        } catch (e) {
        }
        ws = null;
      }
      const url = brokerUrl().replace(/\/+$/, "") + "/ws";
      connectingUrl = url;
      policyWarned = false;
      armPolicyListener();
      setState("connecting");
      let settle;
      const attempt = new Promise((resolve) => {
        settle = resolve;
      });
      connectSettle = settle;
      let sock;
      try {
        sock = new WebSocket(url);
      } catch (e) {
        disarmPolicyListener();
        settleConnect(false);
        setState("off");
        if (!silent) toast(t("conn.wsFailed", { msg: e.message }));
        settle(false);
        if (silent) {
          silent = false;
          scheduleReconnect();
        }
        return attempt;
      }
      ws = sock;
      sock.onopen = () => {
        sendFrame(frameHello());
      };
      sock.onmessage = (ev) => {
        let f;
        try {
          f = JSON.parse(ev.data);
        } catch (e) {
          return;
        }
        if (!f || typeof f.type !== "string") return;
        if (f.type === WIRE.KIND_WELCOME) {
          setState("on");
          gm2.set(policyBlockedKey(location.origin), false);
          clearBackoff();
          const wasSilent = silent;
          silent = false;
          if (!wasSilent) toast(t("conn.on"));
          debugLog2("auto-link: connected", wasSilent ? "(auto)" : "(manual)");
          connectingUrl = "";
          settleConnect(true);
          if (deps.onWelcome) deps.onWelcome();
          return;
        }
        if (f.type === WIRE.KIND_ACK) {
          const p = pending.get(f.id);
          if (p && p.kind === "submit") {
            pending.delete(f.id);
            p.resolve({ ok: true, result: f.result });
          } else if (p && p.kind === "compose") {
            pending.delete(f.id);
            p.resolve({ ok: true, text: f.result && typeof f.result.prompt === "string" ? f.result.prompt : "" });
          } else if (p && p.kind === "stage") {
            pending.delete(f.id);
            p.resolve({ ok: true, result: f.result });
          } else if (p && p.kind === "baglist") {
            pending.delete(f.id);
            p.resolve({ ok: true, result: f.result });
          } else if (p && p.kind === "bagsubmit") {
            pending.delete(f.id);
            p.resolve({ ok: true, result: f.result });
          } else if (p && p.kind === "bagunstage") {
            pending.delete(f.id);
            p.resolve({ ok: true, result: f.result });
          }
          return;
        }
        if (f.type === WIRE.KIND_ERROR) {
          const p = pending.get(f.id);
          if (p) {
            pending.delete(f.id);
            if (p.kind === "targets") p.resolve([]);
            else if (p.kind === "baglist") p.resolve({ ok: false, code: f.code, message: f.message, items: [] });
            else p.resolve({ ok: false, code: f.code, message: f.message });
          } else {
            toast(t("conn.brokerError", { code: f.code || "?" }));
          }
          return;
        }
        if (f.type === WIRE.KIND_TARGETS_RESULT) {
          const p = pending.get(f.id);
          if (p && p.kind === "targets") {
            pending.delete(f.id);
            p.resolve(Array.isArray(f.targets) ? f.targets : []);
          }
          return;
        }
        if (f.type === WIRE.KIND_PAGE_REQUEST) {
          debugLog2("page.request", f.id, f.tool && f.tool.op);
          onPageRequest(f);
          return;
        }
      };
      sock.onclose = () => {
        if (ws !== sock) return;
        ws = null;
        for (const p of pending.values()) p.resolve(p.kind === "submit" ? { ok: false, code: "closed", message: t("conn.closed") } : []);
        pending.clear();
        connectingUrl = "";
        disarmPolicyListener();
        settleConnect(false);
        const wasSilent = silent;
        silent = false;
        if (wsState !== "off") {
          setState("off");
        }
        if (wasSilent) {
          debugLog2("auto-link: attempt failed");
          scheduleReconnect();
        } else if (wsState === "off") {
          if (autoLinkAllowed() && !manualDown) {
            scheduleReconnect();
          } else {
            toast(t("conn.closed"));
          }
        }
      };
      sock.onerror = () => {
        if (ws !== sock || wsState === "off") return;
        if (wsState === "connecting") {
          settleConnect(false);
          setState("off");
        }
        if (!silent) toast(t("conn.unreachable", { url }));
      };
      return attempt;
    }
    function disconnect() {
      manualDown = true;
      clearBackoff();
      silent = false;
      disarmPolicyListener();
      setState("off");
      if (ws) {
        try {
          ws.close();
        } catch (e) {
        }
        ws = null;
      }
      toast(t("conn.disconnected"));
    }
    function maybeAutoConnect() {
      if (!autoLinkAllowed() || manualDown) return false;
      silent = true;
      connect();
      return true;
    }
    function maybeProbePolicyBlocked() {
      if (probing || wsState !== "off" || manualDown) return false;
      if (autoLinkAllowed()) return false;
      if (gm2.get(policyBlockedKey(location.origin), false) === true) {
        setState("blocked");
        return true;
      }
      probing = true;
      silent = true;
      connect();
      return true;
    }
    function revokeAutoLink() {
      gm2.set(autoLinkKey(location.origin), false);
    }
    const PAGE_QUERY_RULE = "\n\n[页面查询规则] 反向查询本页（page.request：dom.query / dom.html / console.logs / framework.inspect / page.wait 等）随时可用：若本域已在设置勾选「本域名自动连接 broker」（白名单），页面刷新后连接会自动恢复；未在白名单时刷新后不会自动重连，page.request 可能返回 no_tabs/timeout，请提示用户手动重连或勾选白名单。重连/重试期间等几秒再试，上限 3 次。完成修改后请主动反向查询验证：dom.query 复查目标元素的最终状态，console.logs 检查是否引入新报错。若错误信息表明页面写操作已授权，可用 dom.click / dom.setValue 做交互式验证（如点击按钮、填写表单后复查状态）；返回 denied_op 则不要重试写操作。";
    function submitToAgent(prompt, targetName, record) {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve({ ok: false, code: "not_connected", message: t("conn.notConnected") });
          return;
        }
        const id = "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "submit", resolve });
        const promptText = (prompt && prompt.trim() ? prompt.trim() : DEFAULT_PROMPT) + PAGE_QUERY_RULE;
        const failed = sendPayload(frameSubmit(id, promptText, targetName, record));
        if (failed) {
          pending.delete(id);
          resolve(failResult(failed));
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve({ ok: false, code: "timeout", message: t("conn.noResponse") });
          }
        }, 1e4);
      });
    }
    function requestCompose(prompt, targetName, record) {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve({ ok: false, code: "not_connected", message: t("conn.notConnected") });
          return;
        }
        const id = "c" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "compose", resolve });
        const promptText = (prompt && prompt.trim() ? prompt.trim() : DEFAULT_PROMPT) + PAGE_QUERY_RULE;
        const failed = sendPayload(frameCompose(id, promptText, targetName, record));
        if (failed) {
          pending.delete(id);
          resolve(failResult(failed));
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve({ ok: false, code: "timeout", message: t("conn.noResponse") });
          }
        }, 1e4);
      });
    }
    function requestTargets() {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve([]);
          return;
        }
        const id = "t" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "targets", resolve });
        if (sendPayload(frameTargetsList(id))) {
          pending.delete(id);
          resolve([]);
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve([]);
          }
        }, 5e3);
      });
    }
    function stagePick(pick) {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve({ ok: false, code: "not_connected", message: t("conn.notConnected") });
          return;
        }
        const id = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "stage", resolve });
        const failed = sendPayload(frameStage(id, pick));
        if (failed) {
          pending.delete(id);
          resolve(failResult(failed));
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve({ ok: false, code: "timeout", message: t("conn.noResponse") });
          }
        }, 1e4);
      });
    }
    function requestBagList() {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve({ ok: false, code: "not_connected", items: [] });
          return;
        }
        const id = "b" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "baglist", resolve });
        const failed = sendPayload(frameBagList(id));
        if (failed) {
          pending.delete(id);
          resolve(failResult(failed, { items: [] }));
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve({ ok: false, code: "timeout", items: [] });
          }
        }, 1e4);
      });
    }
    function submitBag(prompt, targetName) {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve({ ok: false, code: "not_connected", message: t("conn.notConnected") });
          return;
        }
        const id = "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "bagsubmit", resolve });
        const promptText = (prompt && prompt.trim() ? prompt.trim() : DEFAULT_PROMPT) + PAGE_QUERY_RULE;
        const failed = sendPayload(frameBagSubmit(id, promptText, targetName));
        if (failed) {
          pending.delete(id);
          resolve(failResult(failed));
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve({ ok: false, code: "timeout", message: t("conn.noResponse") });
          }
        }, 1e4);
      });
    }
    function unstageMarker(entryId) {
      return new Promise((resolve) => {
        if (wsState !== "on") {
          resolve({ ok: false, code: "not_connected", message: t("conn.notConnected") });
          return;
        }
        const id = "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
        pending.set(id, { kind: "bagunstage", resolve });
        const failed = sendPayload(frameBagUnstage(id, entryId));
        if (failed) {
          pending.delete(id);
          resolve(failResult(failed));
          return;
        }
        setTimeout(() => {
          if (pending.has(id)) {
            pending.delete(id);
            resolve({ ok: false, code: "timeout", message: t("conn.noResponse") });
          }
        }, 1e4);
      });
    }
    return {
      brokerUrl,
      connect,
      disconnect,
      sendFrame,
      getState: () => wsState,
      autoLinkAllowed,
      revokeAutoLink,
      maybeAutoConnect,
      maybeProbePolicyBlocked,
      submitToAgent,
      requestCompose,
      requestTargets,
      stagePick,
      requestBagList,
      submitBag,
      unstageMarker
    };
  }

  // web-picker.src/tt.js
  var POLICY_NAME = "pi-xfer";
  var cached;
  var enforced = false;
  var detachedBroken = false;
  function ttPolicy() {
    if (cached !== void 0) return cached;
    cached = null;
    try {
      const tt = window.trustedTypes;
      if (tt && typeof tt.createPolicy === "function") {
        cached = tt.createPolicy(POLICY_NAME, { createHTML: (s) => s });
      }
    } catch (e) {
      cached = null;
    }
    return cached;
  }
  function parseDetached(markup) {
    try {
      return new DOMParser().parseFromString(markup, "text/html");
    } catch (e) {
    }
    const doc = document.implementation.createHTMLDocument("pi-xfer");
    doc.body.innerHTML = markup;
    return doc;
  }
  var SVG_NS = "http://www.w3.org/2000/svg";
  var VOID_TAGS = /* @__PURE__ */ new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
  var RAW_TAGS = /* @__PURE__ */ new Set(["style", "script"]);
  var NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", copy: "©", reg: "®", hellip: "…", mdash: "—", ndash: "–", laquo: "«", raquo: "»" };
  function decodeEntities(s) {
    if (s.indexOf("&") === -1) return s;
    return s.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, body) => {
      if (body[0] === "#") {
        const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? NAMED_ENTITIES[body] : m;
    });
  }
  function miniParse(markup) {
    const frag = document.createDocumentFragment();
    const stack = [{ tag: null, el: frag, ns: null }];
    const top = () => stack[stack.length - 1];
    let i = 0;
    const len = markup.length;
    const addText = (raw) => {
      if (raw) top().el.appendChild(document.createTextNode(decodeEntities(raw)));
    };
    while (i < len) {
      const lt = markup.indexOf("<", i);
      if (lt === -1) {
        addText(markup.slice(i));
        break;
      }
      addText(markup.slice(i, lt));
      if (markup.startsWith("<!--", lt)) {
        const end = markup.indexOf("-->", lt + 4);
        i = end === -1 ? len : end + 3;
        continue;
      }
      if (markup.startsWith("</", lt)) {
        const gt2 = markup.indexOf(">", lt + 2);
        const name = markup.slice(lt + 2, gt2 === -1 ? len : gt2).trim().toLowerCase();
        for (let k = stack.length - 1; k > 0; k--) {
          if (stack[k].tag === name) {
            stack.length = k;
            break;
          }
        }
        i = gt2 === -1 ? len : gt2 + 1;
        continue;
      }
      const nameMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(markup.slice(lt + 1));
      if (!nameMatch) {
        addText("<");
        i = lt + 1;
        continue;
      }
      const tag = nameMatch[1].toLowerCase();
      let j = lt + 1 + nameMatch[1].length;
      const attrs = [];
      let gt = -1;
      let selfClose = false;
      while (j < len) {
        while (j < len && /\s/.test(markup[j])) j++;
        if (markup[j] === ">") {
          gt = j;
          break;
        }
        if (markup[j] === "/" && markup[j + 1] === ">") {
          gt = j + 1;
          selfClose = true;
          break;
        }
        const nameMatch2 = /^[^\s=/>]+/.exec(markup.slice(j));
        if (!nameMatch2) {
          j++;
          continue;
        }
        const attrName = nameMatch2[0];
        j += attrName.length;
        let value = "";
        while (j < len && /\s/.test(markup[j])) j++;
        if (markup[j] === "=") {
          j++;
          while (j < len && /\s/.test(markup[j])) j++;
          const q = markup[j];
          if (q === '"' || q === "'") {
            const end = markup.indexOf(q, j + 1);
            value = markup.slice(j + 1, end === -1 ? len : end);
            j = end === -1 ? len : end + 1;
          } else {
            const vm = /^[^\s>]+/.exec(markup.slice(j));
            value = vm ? vm[0] : "";
            j += value.length;
          }
        }
        attrs.push([attrName, value]);
      }
      i = gt === -1 ? len : gt + 1;
      const parent = top();
      const ns = parent.ns || (tag === "svg" ? SVG_NS : null);
      const el = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
      for (const [n, v] of attrs) el.setAttribute(n, decodeEntities(v));
      parent.el.appendChild(el);
      if (RAW_TAGS.has(tag)) {
        const lower = markup.toLowerCase();
        const close = lower.indexOf("</" + tag, i);
        const raw = markup.slice(i, close === -1 ? len : close);
        if (raw) el.appendChild(document.createTextNode(raw));
        const closeGt = markup.indexOf(">", i + raw.length);
        i = closeGt === -1 ? len : closeGt + 1;
        continue;
      }
      if (!selfClose && !VOID_TAGS.has(tag)) {
        stack.push({ tag, el, ns });
      }
    }
    return frag;
  }
  function setHTML(target, html) {
    if (!target) return;
    const markup = html == null ? "" : String(html);
    if (!enforced) {
      try {
        target.innerHTML = markup;
        return;
      } catch (e) {
        enforced = true;
      }
    }
    try {
      const policy = ttPolicy();
      if (policy) {
        target.innerHTML = policy.createHTML(markup);
        return;
      }
    } catch (e) {
    }
    if (!detachedBroken && typeof DOMParser === "function") {
      try {
        const doc = parseDetached(markup);
        let node = doc.body.firstChild;
        while (node) {
          target.appendChild(node);
          node = doc.body.firstChild;
        }
        return;
      } catch (e) {
        detachedBroken = true;
      }
    }
    try {
      if (typeof document !== "undefined" && document.createElement) {
        const frag = miniParse(markup);
        let node = frag.firstChild;
        while (node) {
          target.appendChild(node);
          node = frag.firstChild;
        }
        return;
      }
    } catch (e) {
    }
    try {
      target.textContent = markup;
    } catch (e2) {
    }
  }
  function clearHTML(target) {
    if (!target) return;
    try {
      target.innerHTML = "";
    } catch (e) {
      target.textContent = "";
    }
  }

  // web-picker.src/ui/shadow.js
  function buildUI() {
    const host = document.createElement("div");
    host.setAttribute(HOST_FLAG, "");
    Object.assign(host.style, { position: "fixed", inset: "0", zIndex: "2147483647", pointerEvents: "none" });
    function injectHost() {
      if (host.isConnected || !document.documentElement) return;
      document.documentElement.appendChild(host);
    }
    injectHost();
    if (!host.isConnected) {
      document.addEventListener("DOMContentLoaded", injectHost, { once: true });
    } else {
      new MutationObserver(() => {
        if (!host.isConnected) injectHost();
      }).observe(document.documentElement, { childList: true });
    }
    const root = host.attachShadow({ mode: "open" });
    setHTML(root, `
    <style>
      :host {
        --wp-font: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif;
        --wp-mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
        --wp-ink: #0f172a;
        --wp-muted: #64748b;
        --wp-line: #e2e8f0;
        --wp-soft: #f8fafc;
        --wp-accent: #4f8cff;
        --wp-accent-deep: #3b76e8;
        --wp-green: #22c55e;
        --wp-amber: #f59e0b;
        --wp-dark: #0f1522;
        --wp-radius: 12px;
        --wp-shadow: 0 1px 2px rgba(15,23,42,.05), 0 16px 40px -12px rgba(15,23,42,.25);
      }
      * { box-sizing: border-box; }
      /* ---- pick-mode chrome ---- */
      #hl { position: fixed; margin: 0; padding: 0; border: 2px solid var(--wp-accent); background: rgba(79,140,255,.12);
        border-radius: 3px; pointer-events: none; transition: all .04s linear; display: none; }
      #hl.pin { border-color: #ff5a5a; background: rgba(255,90,90,.14); }
      /* ---- pending group marks (shift-group) ---- */
      #gwrap { position: fixed; inset: 0; pointer-events: none; display: none; }
      .gmark { position: fixed; margin: 0; border: 2px dashed var(--wp-amber);
        background: rgba(245,158,11,.10); border-radius: 3px; pointer-events: none; }
      .gmark .gi { position: absolute; top: -16px; left: -2px; background: var(--wp-amber);
        color: #fff; font: 700 10px/16px var(--wp-mono); padding: 0 5px;
        border-radius: 4px 4px 4px 0; white-space: nowrap; pointer-events: auto; cursor: pointer; }
      /* ---- picked markers while the note panel is open (read-only, blue) ---- */
      #pmarks { position: fixed; inset: 0; pointer-events: none; display: none; }
      .pmark { position: fixed; margin: 0; border: 2px solid var(--wp-accent);
        background: rgba(79,140,255,.10); border-radius: 3px; pointer-events: none; }
      .pmark .pi { position: absolute; top: -16px; left: -2px; background: var(--wp-accent);
        color: #fff; font: 700 10px/16px var(--wp-mono); padding: 0 5px;
        border-radius: 4px 4px 0 0; white-space: nowrap; pointer-events: none; }
      #badge { position: fixed; top: 0; left: 0; transform: translate(-50%, -150%);
        background: var(--wp-dark); color: #fff; font: 600 11px/1.4 var(--wp-font);
        padding: 4px 9px; border-radius: 6px; white-space: nowrap; pointer-events: none; display: none;
        box-shadow: 0 4px 12px rgba(15,23,42,.35); }
      #badge small { opacity: .6; font-weight: 400; }
      #info { position: fixed; top: 0; left: 0; transform: translate(0, 100%);
        background: rgba(15,21,34,.92); color: #e2e8f0; font: 11px/1.4 var(--wp-mono);
        padding: 5px 9px; border-radius: 6px; max-width: 80vw; overflow: hidden; text-overflow: ellipsis;
        white-space: nowrap; pointer-events: none; display: none;
        box-shadow: 0 4px 12px rgba(15,23,42,.3); backdrop-filter: blur(6px); }
      #info .pv { color: #7dabff; } #info .dim { color: #94a3b8; }
      #bar { position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
        background: rgba(15,21,34,.96); color: #cbd5e1; font: 12px/1 var(--wp-font);
        padding: 9px 16px; border-radius: 999px; display: none; gap: 14px; align-items: center;
        box-shadow: 0 8px 24px rgba(15,23,42,.35); user-select: none; pointer-events: auto;
        cursor: move; backdrop-filter: blur(6px); }
      /* 默认收成 PICK 小胶囊，hover 才摊开快捷键提示；gclear（组合计数点）
         常驻在胶囊旁——有待处理组合时不用 hover 也能看见/清空 */
      #bar #hints { display: inline-flex; gap: 14px; align-items: center; max-width: 0;
        overflow: hidden; white-space: nowrap; opacity: 0; transition: max-width .22s ease, opacity .16s ease, margin-left .22s ease; }
      /* .open 由 JS 在离开时延迟移除，避免鼠标刚移开就收起、来不及点 */
      #bar:hover #hints, #bar:focus-within #hints, #bar.open #hints { max-width: 620px; opacity: 1; margin-left: 10px; }
      #bar #gclear { margin-left: 10px; }
      #bar #gclear kbd { background: #451a03; border-color: #b45309; color: #fde68a; }
      #bar #gn { color: #fde68a; }
      #bar b { color: #fff; letter-spacing: .08em; font-size: 11px; }
      #bar kbd { background: #1e293b; border: 1px solid #334155; border-bottom-width: 2px;
        border-radius: 4px; padding: 1px 5px; font: 10.5px var(--wp-mono); color: #e2e8f0; }
      #bar .muted { color: #94a3b8; display: inline-flex; gap: 3px; align-items: center; }
      /* 每个提示块都是一次点击：和对应快捷键等价，鼠标用户不必碰键盘 */
      #bar .act { cursor: pointer; border-radius: 5px; padding: 1px 3px; margin: -1px -3px; }
      #bar .act:hover { color: #fff; background: rgba(148,163,184,.18); }
      #bar #nums { gap: 1px; }
      #bar #nums b { color: #94a3b8; letter-spacing: 0; font: 600 10px/1 var(--wp-mono);
        padding: 2px 3px; border-radius: 3px; cursor: pointer; }
      #bar #nums b:hover { background: #334155; color: #fff; }
      #bar #fz.on kbd { background: #0c4a6e; border-color: #0369a1; color: #e0f2fe; }
      #bar #gh.on kbd { background: #451a03; border-color: #b45309; color: #fde68a; }
      #recbar { position: fixed; bottom: 16px; left: 50%; transform: translateX(-50%);
        background: rgba(15,21,34,.96); color: #cbd5e1; font: 12px/1 var(--wp-font);
        padding: 9px 16px; border-radius: 999px; display: none; gap: 12px; align-items: center;
        box-shadow: 0 8px 24px rgba(15,23,42,.35); user-select: none; pointer-events: auto;
        border: 1px solid rgba(239,68,68,.4); }
      #recbar .rdot { width: 9px; height: 9px; border-radius: 50%; background: #ef4444;
        animation: wprecblink 1.2s ease-in-out infinite; }
      @keyframes wprecblink { 0%,100% { opacity: 1; } 50% { opacity: .25; } }
      #recbar b { color: #fff; letter-spacing: .08em; font-size: 11px; }
      #recbar #reccount { font: 11px/1 var(--wp-mono); color: #fca5a5; }
      #recbar #recbadge { cursor: pointer; text-decoration: underline; text-underline-offset: 3px; }
      #recbar button { padding: 4px 10px; font-size: 11px; border-radius: 6px; }
      #recbar #recstop { background: #ef4444; color: #fff; }
      #recbar #recstop:hover { background: #dc2626; }
      #recbar #recdiscard { background: #1e293b; color: #94a3b8; }
      #recbar #recdiscard:hover { background: #334155; color: #e2e8f0; }
      /* ---- fab（核心按钮 + 悬停扇出）---- */
      /* 核心按钮只有一个动作：开始拾取。面板 / 录制收在悬停扇出的两行里——
         之前角标与图标是两个热区但只有一个视觉主体，点击结果全靠猜。 */
      #fabstack { position: fixed; width: 36px; height: 36px; z-index: 2147483647; pointer-events: auto;
        display: flex; flex-direction: column-reverse; align-items: flex-end; }
      #fabstack.large { width: 46px; height: 46px; }
      #fabrows { position: absolute; bottom: calc(100% + 6px); right: 0; display: flex; flex-direction: column-reverse;
        align-items: flex-end; gap: 6px; }
      #fabrows .frow { display: flex; align-items: center; gap: 8px; opacity: 0; transform: translateY(6px) scale(.92);
        transform-origin: bottom right; transition: opacity .16s ease, transform .18s cubic-bezier(.2,.9,.3,1.2);
        pointer-events: none; }
      /* .open 由 JS 延迟移除，和工具栏的提示展开同一套悬停语义 */
      #fabstack:hover #fabrows .frow, #fabstack.open #fabrows .frow { opacity: 1; transform: none; pointer-events: auto; }
      #fabrows .flab { background: rgba(15,21,34,.96); color: #e2e8f0; font: 600 11.5px var(--wp-font);
        padding: 5px 9px; border-radius: 7px; white-space: nowrap; box-shadow: 0 4px 12px rgba(10,14,25,.4); }
      #fabrows .fbtn { width: 34px; height: 34px; border-radius: 11px; padding: 0; cursor: pointer;
        background: linear-gradient(160deg, #1b2230, #12161f); border: 1px solid rgba(255,255,255,.12);
        color: #fff; display: flex; align-items: center; justify-content: center;
        box-shadow: 0 6px 16px rgba(10,14,25,.4); }
      #fabrows .fbtn:hover { background: rgba(79,140,255,.32); }
      #fabrows .fbtn svg { width: 16px; height: 16px; }
      #fab { position: relative; width: 36px; height: 36px; border-radius: 11px;
        border: 1px solid rgba(255,255,255,.12); background: linear-gradient(160deg, #1b2230, #12161f);
        color: #fff; padding: 0; outline: none; cursor: grab;
        box-shadow: 0 10px 26px rgba(10,14,25,.45), inset 0 1px 0 rgba(255,255,255,.09);
        user-select: none; pointer-events: auto; z-index: 2147483647; transition: transform .15s ease, box-shadow .15s ease; }
      #fab:hover { transform: translateY(-2px);
        box-shadow: 0 14px 30px rgba(10,14,25,.55), 0 0 0 3px rgba(79,140,255,.30), inset 0 1px 0 rgba(255,255,255,.1); }
      #fab:active { cursor: grabbing; transform: scale(.96); }
      #fab svg { width: 20px; height: 20px; position: absolute; inset: 50% auto auto 50%;
        transform: translate(-50%, -50%); transition: transform .2s ease; pointer-events: none; }
      #fab:hover svg { transform: translate(-50%, -50%) rotate(45deg) scale(1.08); }
      #fab.large { width: 46px; height: 46px; border-radius: 14px; }
      #fab.large svg { width: 20px; height: 20px; }
      #fab.large #dot { top: -4px; left: -4px; width: 12px; height: 12px; border-radius: 6px; }
      /* 隐藏态：贴边缩成半透明小圆点，hover 还原整个 36px 控件，不重排 */
      #fabstack.hidden #fab { transform: scale(.28); opacity: .5; border-radius: 50%; }
      #fabstack.hidden #fab:hover { transform: translateY(-2px); opacity: 1; border-radius: 11px; }
      #fabstack.hidden #cnt, #fabstack.hidden #dot { display: none; }
      #fabstack.pickmode, #fabstack.guest { display: none; }
      /* 角标只报数，不再是第二个可点热区 */
      #cnt { position: absolute; bottom: -6px; right: -6px; min-width: 20px; height: 20px; border-radius: 10px;
        background: #475569; color: #f1f5f9; font: 700 11px/20px var(--wp-font); text-align: center; padding: 0 5px;
        box-shadow: 0 0 0 2px #161a21; pointer-events: none; transition: background .2s, color .2s; }
      #cnt.zero { background: #232a36; color: #7c8aa0; }
      #dot { position: absolute; top: -3px; left: -3px; width: 9px; height: 9px; border-radius: 5px;
        background: #94a3b8; box-shadow: 0 0 0 2px #161a21; transition: background .2s; }
      #dot.connecting { background: var(--wp-amber); }
      #dot.on { background: var(--wp-green); box-shadow: 0 0 0 2px #161a21, 0 0 8px rgba(34,197,94,.8); }
      #card, #panel, #settings {
        background: #fff; border: 1px solid var(--wp-line); border-radius: var(--wp-radius);
        box-shadow: var(--wp-shadow); color: var(--wp-ink);
        font: 13px/1.5 var(--wp-font); z-index: 2147483647; pointer-events: auto;
      }
      #card { position: fixed; width: 300px; padding: 14px; display: none; cursor: move; }
      #card .sel { font: 11px/1.5 var(--wp-mono); color: #475569; background: var(--wp-soft);
        border: 1px solid var(--wp-line); padding: 6px 8px; border-radius: 8px;
        word-break: break-all; white-space: pre-wrap; margin-bottom: 10px; max-height: 70px; overflow: auto; }
      #card .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 10px; }
      /* ---- shared form controls ---- */
      textarea, input, select {
        width: 100%; border: 1px solid var(--wp-line); border-radius: 8px; padding: 7px 10px;
        font: 12.5px/1.5 var(--wp-font); background: #fff; color: var(--wp-ink);
        outline: none; transition: border-color .15s ease, box-shadow .15s ease;
      }
      textarea { resize: vertical; min-height: 44px; }
      textarea:focus, input:focus {
        border-color: var(--wp-accent); box-shadow: 0 0 0 3px rgba(79,140,255,.14);
      }
      input { font-family: var(--wp-mono); font-size: 12px; }
      input:disabled { background: var(--wp-soft); color: var(--wp-muted); cursor: not-allowed; }
      /* ---- target combobox（可搜索下拉，取代原生 <select>）---- */
      #tcombo { position: relative; flex: 1; min-width: 0; }
      #tdrop { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 10;
        background: #fff; border: 1px solid var(--wp-line); border-radius: 10px;
        box-shadow: var(--wp-shadow); padding: 4px; max-height: 224px; overflow-y: auto; display: none; }
      #tdrop.open { display: block; }
      #tdrop::-webkit-scrollbar { width: 8px; }
      #tdrop::-webkit-scrollbar-thumb { background: #dde4ec; border-radius: 4px; }
      #tdrop .titem { padding: 6px 9px; border-radius: 7px; cursor: pointer; }
      #tdrop .titem.hl { background: #eaf1ff; }
      #tdrop .tname { font: 600 12px/1.45 var(--wp-mono); color: var(--wp-ink); word-break: break-all; }
      #tdrop .tname b, #tdrop .tsub b { color: var(--wp-accent-deep); }
      #tdrop .tsub { font: 10.5px/1.45 var(--wp-mono); color: var(--wp-muted);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      #tdrop .tick { color: var(--wp-green); font-weight: 700; }
      #tdrop .tempty { padding: 12px 8px; text-align: center; color: #94a3b8; font-size: 12px; }
      #tdrop .thint { margin-top: 3px; padding: 5px 9px 2px; border-top: 1px solid var(--wp-line);
        color: #94a3b8; font-size: 10px; }
      button { font: 600 12px var(--wp-font); border: none; border-radius: 8px; cursor: pointer;
        padding: 7px 14px; transition: background .15s ease, box-shadow .15s ease, transform .05s ease; }
      button:active { transform: translateY(1px); }
      button.primary { background: var(--wp-accent); color: #fff; box-shadow: 0 1px 3px rgba(79,140,255,.45); }
      button.primary:hover { background: var(--wp-accent-deep); }
      button.primary:disabled { background: #c4d5f7; box-shadow: none; cursor: not-allowed; transform: none; }
      button.ghost { background: #f1f5f9; color: var(--wp-muted); }
      button.ghost:hover { background: #e2e8f0; color: #475569; }
      button.icon { padding: 7px 9px; font-size: 13px; line-height: 1; }
      button.icon:disabled { opacity: .45; cursor: not-allowed; transform: none; }
      /* ---- panel ---- */
      /* 不设 overflow:hidden —— sendbox 里的 target 下拉需要向上溢出面板显示 */
      #panel { position: fixed; top: 60px; right: 16px; width: 348px; max-height: 80vh;
        display: none; flex-direction: column; }
      #panel .ph { display: flex; align-items: center; gap: 8px; padding: 11px 14px;
        background: var(--wp-soft); border-bottom: 1px solid var(--wp-line); user-select: none;
        cursor: move; border-radius: var(--wp-radius) var(--wp-radius) 0 0; }
      #panel .ph b { flex: 1; font-size: 13px; font-weight: 600; }
      #panel .ph .cnt2 { color: var(--wp-muted); font-size: 11px; }
      #panel .ph button { background: transparent; color: var(--wp-muted); padding: 3px 8px; border-radius: 6px; }
      #panel .ph button:hover { background: #e8edf3; color: #334155; }
      #plist { overflow-y: auto; padding: 10px; flex: 1; }
      #plist::-webkit-scrollbar { width: 8px; }
      #plist::-webkit-scrollbar-thumb { background: #dde4ec; border-radius: 4px; }
      #plist::-webkit-scrollbar-thumb:hover { background: #cbd5e1; }
      #plist .empty { color: #94a3b8; text-align: center; padding: 28px 0; font-size: 12px; }
      /* 空态自带的入口：面板空着的时候，「去采点东西」就是下一步 */
      #plist .emptycta { text-align: center; padding: 24px 12px 22px; }
      #plist .emptycta .lead { color: #94a3b8; font-size: 12px; margin-bottom: 14px; }
      #plist .emptycta .row { display: flex; gap: 8px; justify-content: center; }
      #plist .emptycta button { display: inline-flex; align-items: center; gap: 6px; padding: 8px 13px; }
      #plist .emptycta button.pick { background: #f4f8ff; color: var(--wp-accent-deep); border: 1px solid #bfd4ff; }
      #plist .emptycta button.pick:hover { background: #eaf1ff; }
      #plist .emptycta button.rec { background: #fff7f7; color: #b91c1c; border: 1px solid #fecaca; }
      #plist .emptycta button.rec:hover { background: #fef2f2; }
      #plist .item { border: 1px solid var(--wp-line); border-radius: 10px; padding: 9px; margin-bottom: 8px;
        background: #fff; transition: border-color .15s ease, box-shadow .15s ease; }
      #plist .item:hover { border-color: #c9d6ea; box-shadow: 0 2px 8px rgba(15,23,42,.06); }
      #plist .item .psel { font: 11px/1.5 var(--wp-mono); color: #475569; background: var(--wp-soft);
        border: 1px solid var(--wp-line); padding: 4px 7px; border-radius: 6px;
        word-break: break-all; max-height: 44px; overflow: auto; }
      #plist .item .psrc { color: #059669; font: 10px/1.5 var(--wp-mono); margin-top: 4px; word-break: break-all; }
      #plist .item .pgroup { display: inline-block; margin-top: 4px; padding: 1px 7px;
        background: #fffbeb; border: 1px solid #fde68a; border-radius: 999px;
        color: #b45309; font: 600 10px/1.6 var(--wp-mono); }
      /* ---- record summary card（v1.13）---- */
      #plist .item.recitem { border-color: #fecaca; background: #fffafa; }
      #plist .item.recitem .psel { color: #b91c1c; }
      #plist .item .rsevs { max-height: 132px; overflow-y: auto; margin: 6px 0 2px;
        border: 1px solid var(--wp-line); border-radius: 6px; padding: 4px 6px; background: #fff; }
      #plist .item .rsev { font: 10.5px/1.7 var(--wp-mono); color: #475569;
        word-break: break-all; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      #plist .item .rsev b { color: #b91c1c; font-weight: 600; }
      #plist .item .rst { color: #94a3b8; }
      #plist .item .pprev { color: #94a3b8; font-size: 11px; margin: 4px 0; overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap; }
      #plist .item textarea { min-height: 34px; font-size: 12px; padding: 5px 8px; }
      #plist .item .prow { display: flex; justify-content: space-between; align-items: center; margin-top: 6px; }
      #plist .item .pts { color: #94a3b8; font-size: 10px; font-family: var(--wp-mono); }
      #plist .item .del { background: none; color: #ef4444; font-size: 11px; padding: 2px 8px; border-radius: 6px; }
      #plist .item .del:hover { background: #fef2f2; }
      /* ---- send box ---- */
      #sendbox { border-top: 1px solid var(--wp-line); padding: 12px 14px; display: flex;
        flex-direction: column; gap: 7px; background: var(--wp-soft); border-radius: 0 0 var(--wp-radius) var(--wp-radius); }
      #sendbox .lbl { font-size: 11px; font-weight: 600; color: var(--wp-muted); letter-spacing: .02em; }
      #sendbox textarea { background: #fff; }
      #sendbox .trow { display: flex; gap: 6px; align-items: center; }
      /* wrap + min-width:0 keeps every state inside the panel: the status label
         truncates first, the action buttons wrap to a second line if needed */
      #sendbox .srow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-top: 2px; }
      /* ---- split send button group（发送 + ▾ 更多下拉）---- */
      #sendgroup { position: relative; display: flex; flex: none; }
      #sendgroup #sendbtn { border-radius: 8px 0 0 8px; }
      #sendgroup #sendmore { border-radius: 0 8px 8px 0; padding: 7px 8px; font-size: 10px;
        border-left: 1px solid rgba(255,255,255,.30); }
      #sendmenu { position: absolute; right: 0; bottom: calc(100% + 6px); z-index: 20;
        background: #fff; border: 1px solid var(--wp-line); border-radius: 10px;
        box-shadow: var(--wp-shadow); padding: 4px; min-width: 230px; display: none; }
      #sendmenu.open { display: block; }
      #sendmenu .mitem { padding: 7px 10px; border-radius: 7px; cursor: pointer;
        font: 600 12px/1.5 var(--wp-font); color: var(--wp-ink); }
      #sendmenu .mitem:hover { background: #eaf1ff; }
      #sendmenu .msub { font: 400 10px/1.5 var(--wp-font); color: var(--wp-muted); margin-top: 1px; }
      /* no broker link → copy-prompt takes the send button's place */
      #sendoffline { flex: 0 1 auto; min-width: 0; }
      #sendoffline[hidden] { display: none; }
      #connstate { display: flex; align-items: center; gap: 7px; font-size: 11px; font-weight: 500;
        color: var(--wp-muted); flex: 1 1 90px; min-width: 0; cursor: pointer; user-select: none;
        white-space: nowrap; }
      #connstate .dot { flex: none; width: 9px; height: 9px; border-radius: 50%;
        background: #94a3b8; transition: background .2s ease, box-shadow .2s ease; }
      #conntext { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
      #connstate.connecting .dot { background: var(--wp-amber); }
      /* CSP-blocked: not "broker down" — retrying cannot succeed on this page */
      #dot.blocked { background: #ef4444; }
      #connstate.blocked .dot { background: #ef4444; box-shadow: 0 0 0 3px rgba(239,68,68,.16); }
      #connstate.blocked { color: #b91c1c; }
      #connstate.on { color: #15803d; }
      #connstate.on .dot { background: var(--wp-green); box-shadow: 0 0 0 3px rgba(34,197,94,.18); }
      #connstate:hover { text-decoration: underline; text-underline-offset: 3px; }
      /* ---- settings modal ---- */
      #settings { position: fixed; width: 312px; padding: 16px; display: none; top: 20vh; right: 20px; }
      #settings b { font-size: 13px; display: block; margin-bottom: 2px; }
      #settings .lbl { font-size: 11px; font-weight: 600; color: var(--wp-muted); margin: 12px 0 4px;
        letter-spacing: .02em; }
      #settings .row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
      #settings .chk { margin-top: 12px; font-size: 12px; color: var(--wp-muted); display: flex;
        gap: 7px; align-items: center; cursor: pointer; user-select: none; }
      #settings input[type="checkbox"] { width: auto; margin: 0; }
      /* ---- toast ---- */
      #toast { position: fixed; bottom: 84px; left: 50%; transform: translateX(-50%);
        background: rgba(15,21,34,.95); color: #f1f5f9; font: 12.5px var(--wp-font);
        padding: 9px 18px; border-radius: 999px; opacity: 0; transition: opacity .2s ease, transform .2s ease;
        transform: translateX(-50%) translateY(6px); pointer-events: none; max-width: 80vw; white-space: nowrap;
        overflow: hidden; text-overflow: ellipsis; z-index: 2147483647;
        box-shadow: 0 8px 24px rgba(15,23,42,.35); backdrop-filter: blur(6px); }
      #toast.show { opacity: 1; transform: translateX(-50%) translateY(0); }
    </style>
    <div id="hl"></div>
    <div id="gwrap"></div>
    <div id="pmarks"></div>
    <div id="badge"></div>
    <div id="info"></div>
    <div id="bar"><b>PICK</b>
      <span class="muted act" id="gclear" style="display:none" data-act="cleargroup" title="${t("gclear.title")}"><kbd>⌫</kbd><b id="gn">0</b></span>
      <span id="hints">
        <span class="muted act" data-act="step:-1" title="${t("bar.prev")}"><kbd>[</kbd></span>
        <span class="muted act" data-act="step:1" title="${t("bar.next")}"><kbd>]</kbd></span>
        <span class="muted" id="nums" title="${t("bar.jump")}"><b data-act="jump:1">1</b><b data-act="jump:2">2</b><b data-act="jump:3">3</b><b data-act="jump:4">4</b><b data-act="jump:5">5</b><b data-act="jump:6">6</b><b data-act="jump:7">7</b><b data-act="jump:8">8</b><b data-act="jump:9">9</b></span>
        <span class="muted act" data-act="pin" title="${t("bar.select")}"><kbd>Enter</kbd>${t("bar.select")}</span>
        <span class="muted act" id="gh" data-act="group" title="${t("bar.group")}"><kbd>⇧Enter</kbd>${t("bar.group")}</span>
        <span class="muted act" id="fz" data-act="freeze" title="${t("bar.freeze")}"><kbd>F</kbd>${t("bar.freeze")}</span>
        <span class="muted act" id="escx" data-act="exit" title="${t("escx.title")}"><kbd>Esc</kbd>${t("bar.exit")}</span>
      </span>
    </div>
    <div id="recbar">
      <span class="rdot"></span><b>REC</b>
      <span id="reccount">0 events</span>
      <span id="recbadge" title="${t("recbadge.title")}">${t("recbadge")}</span>
      <button id="recstop">${t("recstop")}</button>
      <button id="recdiscard">${t("recdiscard")}</button>
    </div>
    <div id="card">
      <div class="sel" id="sel"></div>
      <textarea id="txt" placeholder="${t("card.placeholder")}"></textarea>
      <div class="row">
        <button class="ghost" id="cancel">${t("card.cancel")}</button>
        <button class="primary" id="ok">${t("card.ok")}</button>
      </div>
    </div>
    <div id="panel">
      <div class="ph" id="ph"><b>${t("panel.title")}</b><span class="cnt2" id="pcount"></span><button id="bagentry" class="ghost" style="display:none;font-size:11px" title="${t("bag.entry.title")}">${t("bag.entry")} ▾</button><button id="pclose" title="${t("panel.pclose.title")}">✕</button></div>
      <div id="plist"></div>
      <div id="sendbox">
        <div class="lbl">${t("send.label")}</div>
        <textarea id="prompt" placeholder="${t("prompt.placeholder")}"></textarea>
        <div class="trow">
          <span class="lbl">${t("target.label")}</span>
          <div id="tcombo">
            <input id="tinput" placeholder="${t("tinput.placeholder")}" autocomplete="off" spellcheck="false" />
            <div id="tdrop"></div>
          </div>
          <button class="ghost icon" id="trefresh" title="${t("trefresh.title")}">⟳</button>
        </div>
        <div class="srow">
          <span id="connstate"><span class="dot"></span><span id="conntext">${t("conn.off")}</span></span>
          <button class="ghost" id="clearbtn">${t("clearbtn")}</button>
          <button class="primary" id="sendoffline" hidden>${t("copyprompt.offline")}</button>
          <div id="sendgroup">
            <button class="primary" id="sendbtn">${t("sendbtn")}</button>
            <button class="primary more" id="sendmore" title="${t("sendmore.title")}">▾</button>
            <div id="sendmenu">
              <div class="mitem" id="stagetobroker">${t("bag.stageMenu")}<div class="msub">${t("bag.stageMenu.sub")}</div></div>
              <div class="mitem" id="copyprompt">${t("copyprompt")}<div class="msub">${t("copyprompt.sub")}</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <div id="fabstack">
      <div id="fabrows">
        <div class="frow">
          <span class="flab">${t("fabrow.panel")}</span>
          <button class="fbtn" id="frow-panel" title="${t("fabrow.panel.title")}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18"/></svg>
          </button>
        </div>
        <div class="frow">
          <span class="flab">${t("fabrow.record")}</span>
          <button class="fbtn" id="frow-record" title="${t("fabrow.record.title")}">
            <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="12" r="6"/></svg>
          </button>
        </div>
        <div class="frow">
          <span class="flab">${t("fabrow.badge")}</span>
          <button class="fbtn" id="frow-badge" title="${t("fabrow.badge")}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 4h16v12H8l-4 4z"/></svg>
          </button>
        </div>
      </div>
      <button id="fab" title="${t("fab.hint")}">
        <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round">
          <circle cx="12" cy="12" r="7"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/>
        </svg>
        <span id="dot"></span>
        <span id="cnt" class="zero" title="${t("cnt.title")}">0</span>
      </button>
    </div>
    <div id="toast"></div>
    <div id="settings">
      <b>${t("settings.title")}</b>
      <div class="lbl">${t("settings.burl")}</div>
      <input id="sburl" placeholder="ws://127.0.0.1:4719" />
      <label class="chk"><input type="checkbox" id="sprops" /> ${t("settings.sprops")}</label>
      <label class="chk"><input type="checkbox" id="sauto" /> ${t("settings.sauto")}</label>
      <label class="chk"><input type="checkbox" id="swrite" /> ${t("settings.swrite")}</label>
      <div class="row">
        <button class="ghost" id="scancel">${t("settings.cancel")}</button>
        <button class="primary" id="ssave">${t("settings.save")}</button>
      </div>
    </div>
  `);
    const $ = (id) => root.getElementById(id);
    const elHL = $("hl"), elGWrap = $("gwrap"), elPMarks = $("pmarks"), elBadge = $("badge"), elInfo = $("info"), elBar = $("bar"), elGH = $("gh"), elGCLEAR = $("gclear"), elEscX = $("escx"), elFab = $("fab"), elFabStack = $("fabstack"), elFabRowPanel = $("frow-panel"), elFabRowRecord = $("frow-record"), elFabRowBadge = $("frow-badge"), elCnt = $("cnt"), elDot = $("dot"), elCard = $("card"), elSel = $("sel"), elRecBar = $("recbar"), elRecCount = $("reccount"), elRecBadge = $("recbadge"), elRecStop = $("recstop"), elRecDiscard = $("recdiscard"), elTxt = $("txt"), elOk = $("ok"), elCancel = $("cancel"), elToast = $("toast"), elPanel = $("panel"), elPH = $("ph"), elPlist = $("plist"), elPcount = $("pcount"), elPclose = $("pclose"), elBagEntry = $("bagentry"), elPrompt = $("prompt"), elTCombo = $("tcombo"), elTInput = $("tinput"), elTDrop = $("tdrop"), elTRefresh = $("trefresh"), elSend = $("sendbtn"), elClear = $("clearbtn"), elSendGroup = $("sendgroup"), elSendMore = $("sendmore"), elSendMenu = $("sendmenu"), elCopyPrompt = $("copyprompt"), elStage = $("stagetobroker"), elConn = $("connstate"), elConnText = $("conntext"), elSettings = $("settings"), elSendOffline = $("sendoffline"), elSUrl = $("sburl"), elSSave = $("ssave"), elSCancel = $("scancel"), elSProps = $("sprops"), elSAuto = $("sauto"), elSWrite = $("swrite");
    if (gm.get(GM_FAB_SIZE, "small") === "large") {
      elFab.classList.add("large");
      elFabStack.classList.add("large");
    }
    let pos = { x: window.innerWidth - 68, y: window.innerHeight - 96 };
    try {
      const saved = sessionStorage.getItem(KEY_POS);
      const p = saved && JSON.parse(saved);
      if (p && typeof p.x === "number" && typeof p.y === "number") pos = p;
    } catch (e) {
    }
    applyFabPos();
    function clampFabPos() {
      pos.x = Math.max(4, Math.min(window.innerWidth - 50, pos.x));
      pos.y = Math.max(4, Math.min(window.innerHeight - 50, pos.y));
    }
    function applyFabPos() {
      clampFabPos();
      elFabStack.style.left = pos.x + "px";
      elFabStack.style.top = pos.y + "px";
    }
    function placeFabAtPointer(x, y) {
      pos = { x: x + 12, y: y + 12 };
      applyFabPos();
    }
    function snapFabToEdge() {
      const margin = 6;
      const center = pos.x + 18;
      pos.x = center <= window.innerWidth / 2 ? margin : window.innerWidth - 42;
      applyFabPos();
    }
    window.addEventListener("resize", () => {
      applyFabPos();
      if (elFabStack.classList.contains("hidden")) return;
      try {
        sessionStorage.setItem(KEY_POS, JSON.stringify(pos));
      } catch (err) {
      }
    }, true);
    function toast(msg) {
      elToast.textContent = msg;
      elToast.classList.add("show");
      clearTimeout(toast._t);
      toast._t = setTimeout(() => elToast.classList.remove("show"), 2200);
    }
    const els = {
      elHL,
      elGWrap,
      elPMarks,
      elBadge,
      elInfo,
      elBar,
      elGH,
      elGCLEAR,
      elEscX,
      elRecBar,
      elRecCount,
      elRecBadge,
      elRecStop,
      elRecDiscard,
      elFab,
      elFabStack,
      elFabRowPanel,
      elFabRowRecord,
      elFabRowBadge,
      elCnt,
      elDot,
      elCard,
      elSel,
      elTxt,
      elOk,
      elCancel,
      elToast,
      elPanel,
      elPH,
      elPlist,
      elPcount,
      elPclose,
      elBagEntry,
      elPrompt,
      elTCombo,
      elTInput,
      elTDrop,
      elTRefresh,
      elSend,
      elClear,
      elSendGroup,
      elSendMore,
      elSendMenu,
      elCopyPrompt,
      elStage,
      elConn,
      elConnText,
      elSettings,
      elSUrl,
      elSSave,
      elSCancel,
      elSProps,
      elSAuto,
      elSWrite,
      elSendOffline
    };
    function reinjectTrigger() {
      if (host.isConnected) return true;
      document.documentElement.appendChild(host);
      document.documentElement.appendChild(host);
      applyFabPos();
      return host.isConnected;
    }
    function observeHostRemoval() {
      if (!document.documentElement) return;
      new MutationObserver(() => {
        if (!host.isConnected) reinjectTrigger();
      }).observe(document.documentElement, { childList: true });
    }
    if (document.documentElement) observeHostRemoval();
    else document.addEventListener("DOMContentLoaded", observeHostRemoval, { once: true });
    return { host, root, $, els, toast, clampFabPos, placeFabAtPointer, snapFabToEdge, reinjectTrigger, get pos() {
      return pos;
    } };
  }

  // web-picker.src/ui/panel.js
  function initPanel(ctx) {
    const { els, toast } = ctx;
    const { elCnt, elPanel, elPlist, elPcount, elPclose, elPMarks } = els;
    let panelOpen = false;
    function refreshCount() {
      const n = loadBatch().length + (ctx.getRecord && ctx.getRecord() ? 1 : 0);
      elCnt.textContent = n;
      elCnt.classList.toggle("zero", n === 0);
      if (panelOpen) renderPanel();
    }
    ctx.refreshCount = refreshCount;
    ctx.getPanelOpen = () => panelOpen;
    function addPick(rec) {
      const b = loadBatch();
      b.push(rec);
      saveBatch(b);
      toast(t("pick.added", { sel: rec.selector }));
      refreshCount();
    }
    ctx.addPick = addPick;
    function clearBatch() {
      saveBatch([]);
      refreshCount();
    }
    ctx.clearBatch = clearBatch;
    function renderEmptyState() {
      clearHTML(elPlist);
      const box = document.createElement("div");
      box.className = "emptycta";
      const lead = document.createElement("div");
      lead.className = "lead";
      lead.textContent = t("panel.empty");
      const row = document.createElement("div");
      row.className = "row";
      const pick = document.createElement("button");
      pick.className = "pick";
      pick.textContent = t("panel.pick");
      pick.title = t("panel.pick.title");
      pick.addEventListener("click", () => ctx.setActive(true));
      const rec = document.createElement("button");
      rec.className = "rec";
      const recording = ctx.recState && ctx.recState.active;
      rec.textContent = recording ? t("recstop") : t("panel.record");
      rec.title = t("panel.record.title");
      rec.addEventListener("click", () => {
        ctx.toggleRecord();
        if (ctx.recState.active) ctx.closePanel();
      });
      row.append(pick, rec);
      box.append(lead, row);
      elPlist.appendChild(box);
    }
    function renderPanel() {
      const b = loadBatch();
      const recHtml = ctx.renderRecordSummary ? ctx.renderRecordSummary() : "";
      elPcount.textContent = b.length || recHtml ? t("count.items", { n: b.length + (recHtml ? 1 : 0) }) : "";
      if (!b.length && !recHtml) {
        renderEmptyState();
        renderPickMarks();
        return;
      }
      setHTML(elPlist, recHtml + b.map(
        (r, i) => '<div class="item" data-i="' + i + '"><div class="psel">' + escapeHtml(r.selector) + "</div>" + (r.group ? `<div class="pgroup">${t("group.label", { g: escapeHtml(r.group) })}</div>` : "") + (r.source && r.source.file ? '<div class="psrc">⌘ ' + escapeHtml(r.source.component + " · " + r.source.file + ":" + r.source.line) + "</div>" : "") + (r.textPreview ? '<div class="pprev">' + escapeHtml(r.textPreview) + "</div>" : "") + `<textarea placeholder="${t("note.placeholder")}">` + escapeHtml(r.note || "") + '</textarea><div class="prow"><span class="pts">' + new Date(r.ts).toLocaleTimeString() + `</span><button class="del">${t("btn.delete")}</button></div></div>`
      ).join(""));
      renderPickMarks();
    }
    ctx.renderPanel = renderPanel;
    let markRaf = 0;
    function resolvePick(rec) {
      let best = null;
      try {
        const hits = document.querySelectorAll(rec.selector);
        const rect = rec.rect;
        for (const el of hits) {
          if (!rect) return el;
          const r = el.getBoundingClientRect();
          if (!r.width && !r.height) continue;
          const score = Math.abs(r.left - rect.x) + Math.abs(r.top - rect.y) + Math.abs(r.width - rect.w) + Math.abs(r.height - rect.h);
          if (!best || score < best.score) best = { el, score };
        }
      } catch (e) {
      }
      if (best) return best.el;
      if (!rec.xpath) return null;
      try {
        const found = document.evaluate(rec.xpath, document, null, 9, null);
        return found && found.singleNodeValue ? found.singleNodeValue : null;
      } catch (e) {
        return null;
      }
    }
    function renderPickMarks() {
      clearHTML(elPMarks);
      if (!panelOpen) {
        elPMarks.style.display = "none";
        return;
      }
      let drawn = false;
      loadBatch().forEach((rec, i) => {
        const el = resolvePick(rec);
        if (!el) return;
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return;
        if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return;
        const m = document.createElement("div");
        m.className = "pmark";
        Object.assign(m.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
        const tag = document.createElement("span");
        tag.className = "pi";
        tag.textContent = String(i + 1);
        m.appendChild(tag);
        elPMarks.appendChild(m);
        drawn = true;
      });
      elPMarks.style.display = drawn ? "block" : "none";
    }
    ctx.renderPickMarks = renderPickMarks;
    function schedulePickMarks() {
      if (!panelOpen || markRaf) return;
      markRaf = requestAnimationFrame(() => {
        markRaf = 0;
        renderPickMarks();
      });
    }
    window.addEventListener("scroll", schedulePickMarks, { passive: true, capture: true });
    window.addEventListener("resize", schedulePickMarks, { passive: true, capture: true });
    function openPanel() {
      if (ctx.getBagOpen && ctx.getBagOpen() && ctx.closeBag) ctx.closeBag();
      panelOpen = true;
      renderPanel();
      elPanel.style.display = "flex";
      ctx.panelDrag.clamp();
      if (ctx.conn.getState() === "on") ctx.refreshTargets();
      else ctx.renderTargetCombo();
      if (ctx.conn.getState() === "on") ctx.refreshTargets();
      else ctx.renderTargetCombo();
      if (ctx.setFabGuest) ctx.setFabGuest(true);
    }
    function closePanel() {
      panelOpen = false;
      if (markRaf) {
        cancelAnimationFrame(markRaf);
        markRaf = 0;
      }
      ctx.closeDrop();
      ctx.closeSendMenu();
      elPanel.style.display = "none";
      if (ctx.setFabGuest) ctx.setFabGuest(false);
      renderPickMarks();
    }
    ctx.closePanel = closePanel;
    function togglePanel() {
      if (panelOpen) closePanel();
      else openPanel();
    }
    ctx.togglePanel = togglePanel;
    elPclose.addEventListener("click", closePanel);
    elPlist.addEventListener("change", (e) => {
      const t2 = e.target;
      if (!t2 || t2.tagName !== "TEXTAREA") return;
      const item = t2.closest(".item");
      if (!item) return;
      const b = loadBatch();
      const i = +item.getAttribute("data-i");
      if (!b[i]) return;
      b[i].note = t2.value.trim();
      let synced = 0;
      if (b[i].group) {
        for (let j = 0; j < b.length; j++) {
          if (j === i || b[j].group !== b[i].group) continue;
          b[j].note = b[i].note;
          synced++;
          const ta = elPlist.querySelector('.item[data-i="' + j + '"] textarea');
          if (ta) ta.value = b[i].note;
        }
      }
      saveBatch(b);
      toast(t2("note.saved") + (synced ? t2("note.synced", { n: synced }) : ""));
    });
    elPlist.addEventListener("click", (e) => {
      const recDel = e.target && e.target.closest ? e.target.closest("[data-rec-del]") : null;
      if (recDel) {
        if (ctx.clearRecord) ctx.clearRecord();
        renderPanel();
        toast(t("record.deleted"));
        return;
      }
      const del = e.target && e.target.closest ? e.target.closest(".del") : null;
      if (!del) return;
      const item = del.closest(".item");
      if (!item) return;
      const b = loadBatch();
      const i = +item.getAttribute("data-i");
      if (!b[i]) return;
      const sel = b[i].selector;
      b.splice(i, 1);
      saveBatch(b);
      refreshCount();
      renderPanel();
      toast(t("pick.deleted", { sel }));
    });
  }

  // web-picker.src/framework.js
  function reactSource(el) {
    const keys = Object.getOwnPropertyNames(el);
    for (const k of keys) {
      if (!k.startsWith("__reactFiber$") && !k.startsWith("__reactInternalInstance$")) continue;
      let f = el[k], guard = 0;
      while (f && guard++ < 200) {
        const t2 = f.type;
        const src = f._debugSource;
        if (t2 && (t2.name || t2.displayName) && src && src.fileName) {
          return { framework: "react", component: t2.displayName || t2.name || "", file: src.fileName, line: src.lineNumber || 0, column: src.columnNumber || 0 };
        }
        f = f.return;
      }
    }
    return null;
  }
  function vueSource(el) {
    let vm = el.__vueParentComponent || el.__vue__ || null;
    let guard = 0;
    while (vm && guard++ < 200) {
      const opts = vm.$options || {};
      if (opts.__file) {
        const name = vm.type && (vm.type.name || vm.type.__name) || opts.name || opts.__name || "";
        return { framework: "vue", component: name, file: opts.__file, line: 0, column: 0 };
      }
      vm = vm.$parent || null;
    }
    return null;
  }
  function sourceInfo(el) {
    const direct = reactSource(el) || vueSource(el);
    if (direct) return direct;
    try {
      const uw = typeof unsafeWindow !== "undefined" ? unsafeWindow : null;
      if (!uw || !uw.document) return null;
      const sel = cssPath(el);
      const pageEl = uw.document.querySelector(sel);
      if (!pageEl || pageEl === el) return null;
      return reactSource(pageEl) || vueSource(pageEl);
    } catch (e) {
      return null;
    }
  }

  // web-picker.src/ui/pick.js
  function initPick(ctx) {
    const { host, root, els, toast } = ctx;
    const { elHL, elGWrap, elBadge, elInfo, elBar, elGH, elGCLEAR, elCard, elSel, elTxt, elOk } = els;
    let pickMode = false;
    let stack = [];
    let idx = 0;
    let pinned = null;
    let frozen = true;
    let groupEls = [];
    let groupCard = false;
    ctx.pickState = {
      get pickMode() {
        return pickMode;
      },
      get pinned() {
        return pinned;
      },
      get groupCard() {
        return groupCard;
      },
      get groupCount() {
        return groupEls.length;
      },
      get frozen() {
        return frozen;
      },
      set frozen(v) {
        frozen = !!v;
      },
      get stack() {
        return stack;
      },
      set idx(v) {
        idx = v;
      },
      get idx() {
        return idx;
      },
      currentEl
    };
    function stackAt(clientX, clientY) {
      const prev = host.style.pointerEvents;
      host.style.pointerEvents = "none";
      const all = document.elementsFromPoint(clientX, clientY) || [];
      host.style.pointerEvents = prev;
      return all.filter((el) => {
        if (!el || el.nodeType !== 1) return false;
        if (el.getAttribute && el.getAttribute(HOST_FLAG) !== null) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none") return false;
        return true;
      });
    }
    function currentEl() {
      return stack[idx] || null;
    }
    ctx.currentEl = currentEl;
    function applyHighlight(el, pin2) {
      if (!el) {
        elHL.style.display = "none";
        elBadge.style.display = "none";
        elInfo.style.display = "none";
        return;
      }
      const r = el.getBoundingClientRect();
      Object.assign(elHL.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px", display: "block" });
      elHL.classList.toggle("pin", !!pin2);
      elBadge.style.display = "block";
      elBadge.style.left = r.left + r.width / 2 + "px";
      elBadge.style.top = r.top + "px";
      setHTML(elBadge, idx + 1 + `<small>/${t("pick.layers", { n: stack.length })} · ` + Math.round(r.width) + "×" + Math.round(r.height) + "</small>");
      elInfo.style.display = "block";
      elInfo.style.left = r.left + "px";
      elInfo.style.top = r.top + "px";
      setHTML(elInfo, '<span class="pv">' + escapeHtml(selectorPreview(el)) + '</span> <span class="dim">' + Math.round(r.width) + "×" + Math.round(r.height) + " · " + escapeHtml(cssPath(el)) + "</span>");
    }
    function refresh() {
      applyHighlight(currentEl(), !!pinned);
    }
    ctx.refresh = refresh;
    function setActive(on) {
      pickMode = on;
      host.style.pointerEvents = "none";
      elBar.style.display = on ? "flex" : "none";
      if (on) ctx.barDrag.clamp();
      els.elFabStack.classList.toggle("pickmode", on);
      document.body.style.cursor = on ? "crosshair" : "";
      if (on) {
        frozen = true;
        ctx.closePanel();
        renderGroupMarks();
      } else {
        pinned = null;
        frozen = false;
        closeGroupCard();
        elCard.style.display = "none";
        elHL.style.display = "none";
        elBadge.style.display = "none";
        elInfo.style.display = "none";
        renderGroupMarks();
        if (ctx.collapseBar) ctx.collapseBar();
      }
      ctx.updateFreezeUI();
      ctx.refreshCount();
    }
    ctx.setActive = setActive;
    function isOurUI(e) {
      const path = e.composedPath ? e.composedPath() : [];
      return path.indexOf(root) >= 0;
    }
    ctx.isOurUI = isOurUI;
    function isFabTarget(e) {
      const path = e.composedPath ? e.composedPath() : [];
      return path.indexOf(els.elFab) >= 0;
    }
    ctx.isFabTarget = isFabTarget;
    function moveCapture(e) {
      if (!pickMode) return;
      if (frozen) {
        e.stopPropagation();
        e.preventDefault();
      }
      if (pinned || groupCard || isOurUI(e)) return;
      stack = stackAt(e.clientX, e.clientY);
      idx = 0;
      refresh();
    }
    function hoverCapture(e) {
      if (!pickMode || !frozen) return;
      e.stopPropagation();
      e.preventDefault();
    }
    function clickCapture(e) {
      if (isOurUI(e)) return;
      if (!pickMode) return;
      const btn0 = e.button === void 0 || e.button === 0;
      if (e.type === "pointerdown" || e.type === "mousedown") {
        e.stopPropagation();
        e.preventDefault();
        if (!btn0 || groupCard) return;
        if (!pinned) {
          if (e.shiftKey) groupAt(e.clientX, e.clientY);
          else pinAt(e.clientX, e.clientY);
        }
        return;
      }
      e.stopPropagation();
      e.preventDefault();
    }
    function wheelCapture(e) {
      if (!pickMode || pinned || isOurUI(e)) return;
      const sc = nearestScrollable(e.target);
      if (sc && sc.scrollHeight > sc.clientHeight) return;
      e.preventDefault();
      window.scrollBy(0, e.deltaY);
    }
    window.addEventListener("mousemove", moveCapture, true);
    window.addEventListener("mouseover", hoverCapture, true);
    window.addEventListener("mouseout", hoverCapture, true);
    window.addEventListener("mouseenter", hoverCapture, true);
    window.addEventListener("mouseleave", hoverCapture, true);
    window.addEventListener("pointermove", hoverCapture, true);
    window.addEventListener("pointerover", hoverCapture, true);
    window.addEventListener("pointerout", hoverCapture, true);
    window.addEventListener("pointerenter", hoverCapture, true);
    window.addEventListener("pointerleave", hoverCapture, true);
    window.addEventListener("pointerdown", clickCapture, true);
    window.addEventListener("mousedown", clickCapture, true);
    window.addEventListener("mouseup", clickCapture, true);
    window.addEventListener("click", clickCapture, true);
    window.addEventListener("contextmenu", clickCapture, true);
    window.addEventListener("wheel", wheelCapture, { capture: true, passive: false });
    for (const t2 of ["pointerdown", "mousedown", "pointerup", "mouseup", "click", "contextmenu"]) {
      host.addEventListener(t2, (e) => e.stopPropagation(), false);
    }
    function shiftLayer(delta) {
      if (!stack.length) return;
      idx = Math.max(0, Math.min(stack.length - 1, idx + delta));
      refresh();
    }
    ctx.shiftLayer = shiftLayer;
    function jumpLayer(n) {
      if (!stack.length || !(n >= 1)) return;
      idx = Math.min(stack.length - 1, n - 1);
      refresh();
    }
    ctx.jumpLayer = jumpLayer;
    function pin() {
      const el = currentEl();
      if (!el) return;
      pinned = el;
      applyHighlight(el, true);
      const sel = cssPath(el);
      const r = el.getBoundingClientRect();
      let left = r.right + 10;
      if (left + 300 > window.innerWidth) left = Math.max(8, r.left - 310);
      let top = r.top;
      if (top + 240 > window.innerHeight) top = Math.max(8, window.innerHeight - 250);
      Object.assign(elCard.style, { display: "block", left: left + "px", top: top + "px" });
      elSel.textContent = sel;
      elTxt.value = "";
      setTimeout(() => elTxt.focus(), 0);
    }
    ctx.pin = pin;
    function unpin() {
      pinned = null;
      elCard.style.display = "none";
      refresh();
    }
    ctx.unpin = unpin;
    function pinAt(x, y) {
      const st = stackAt(x, y);
      if (!st.length) return;
      stack = st;
      idx = 0;
      pin();
    }
    function toggleGroup(el) {
      if (!el) return;
      const i = groupEls.indexOf(el);
      if (i >= 0) {
        groupEls.splice(i, 1);
        toast(t("group.removed", { n: groupEls.length }));
      } else {
        groupEls.push(el);
        toast(t("group.added", { n: groupEls.length }));
      }
      renderGroupMarks();
      updateGroupUI();
    }
    function clearPendingGroup() {
      if (!groupEls.length) return;
      const n = groupEls.length;
      groupEls = [];
      if (groupCard) closeGroupCard();
      renderGroupMarks();
      updateGroupUI();
      toast(t("group.cleared", { n }));
    }
    ctx.clearPendingGroup = clearPendingGroup;
    function groupAt(x, y) {
      const st = stackAt(x, y);
      if (!st.length) return;
      stack = st;
      idx = 0;
      toggleGroup(st[0]);
    }
    function renderGroupMarks() {
      clearHTML(elGWrap);
      if (!pickMode || !groupEls.length) {
        elGWrap.style.display = "none";
        return;
      }
      elGWrap.style.display = "block";
      groupEls.forEach((el, i) => {
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return;
        const m = document.createElement("div");
        m.className = "gmark";
        Object.assign(m.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
        const tag = document.createElement("span");
        tag.className = "gi";
        tag.textContent = String(i + 1);
        tag.setAttribute("data-gi", String(i));
        tag.title = t("group.tagTitle");
        m.appendChild(tag);
        elGWrap.appendChild(m);
      });
    }
    ctx.renderGroupMarks = renderGroupMarks;
    elGWrap.addEventListener("click", (e) => {
      const tag = e.target && e.target.closest ? e.target.closest(".gi") : null;
      if (!tag) return;
      const i = +tag.getAttribute("data-gi");
      if (!(i >= 0) || !groupEls[i]) return;
      groupEls.splice(i, 1);
      renderGroupMarks();
      updateGroupUI();
      toast(t("group.removed", { n: groupEls.length }));
    });
    ctx.toggleGroup = toggleGroup;
    function updateGroupUI() {
      const n = groupEls.length;
      elGH.classList.toggle("on", n > 0);
      elGCLEAR.style.display = n ? "inline-flex" : "none";
      const gn = root.getElementById("gn");
      if (gn) gn.textContent = String(n);
    }
    ctx.updateGroupUI = updateGroupUI;
    function openGroupCard() {
      if (!groupEls.length || pinned) return;
      groupCard = true;
      const r = groupEls[0].getBoundingClientRect();
      let left = r.right + 10;
      if (left + 300 > window.innerWidth) left = Math.max(8, r.left - 310);
      let top = r.top;
      if (top + 240 > window.innerHeight) top = Math.max(8, window.innerHeight - 250);
      elSel.textContent = groupEls.map((el) => cssPath(el)).join("\n");
      elTxt.value = "";
      elTxt.placeholder = t("card.groupPlaceholder");
      elOk.textContent = t("card.groupOk", { n: groupEls.length });
      Object.assign(elCard.style, { display: "block", left: left + "px", top: top + "px" });
      setTimeout(() => elTxt.focus(), 0);
    }
    ctx.openGroupCard = openGroupCard;
    function closeGroupCard() {
      if (!groupCard) return;
      groupCard = false;
      elCard.style.display = "none";
      elTxt.placeholder = t("card.placeholder");
      elOk.textContent = t("card.ok");
    }
    ctx.closeGroupCard = closeGroupCard;
    function submitGroup() {
      if (!groupCard || !groupEls.length) return;
      const note = elTxt.value.trim();
      const gid = "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const b = loadBatch();
      groupEls.forEach((el) => b.push(Object.assign(payloadFor(el, note), { group: gid })));
      saveBatch(b);
      ctx.refreshCount();
      const n = groupEls.length;
      groupEls = [];
      renderGroupMarks();
      updateGroupUI();
      closeGroupCard();
      toast(t("group.selected", { n, gid }));
    }
    ctx.submitGroup = submitGroup;
    function payloadFor(el, note) {
      const r = el.getBoundingClientRect();
      const attributes = {};
      try {
        for (const a of Array.from(el.attributes).slice(0, 20)) {
          attributes[a.name] = (a.value || "").slice(0, 120);
        }
      } catch (e) {
      }
      return {
        selector: cssPath(el),
        xpath: xPath(el),
        tagName: el.tagName.toLowerCase(),
        id: el.id || void 0,
        classes: Array.from(el.classList || []),
        attributes,
        textPreview: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80),
        rect: { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) },
        note: note || "",
        ts: Date.now(),
        url: location.href,
        source: sourceInfo(el)
      };
    }
    ctx.payloadFor = payloadFor;
    function submit() {
      if (!pinned) return;
      ctx.addPick(payloadFor(pinned, elTxt.value.trim()));
      unpin();
    }
    ctx.submit = submit;
    elOk.addEventListener("click", () => {
      if (groupCard) submitGroup();
      else submit();
    });
    els.elCancel.addEventListener("click", () => {
      if (groupCard) closeGroupCard();
      else unpin();
    });
    window.addEventListener("scroll", () => {
      if (pickMode) {
        refresh();
        renderGroupMarks();
      }
    }, true);
    window.addEventListener("resize", () => {
      if (pickMode) {
        refresh();
        renderGroupMarks();
      }
    }, true);
  }

  // web-picker.src/ui/combo.js
  function initCombo(ctx) {
    const { els, toast } = ctx;
    const { elTCombo, elTInput, elTDrop, elTRefresh } = els;
    const conn = ctx.conn;
    let targets = [];
    let comboSel = "";
    let comboFilter = "";
    let comboHl = 0;
    let comboOpen = false;
    ctx.getComboSel = () => comboSel;
    ctx.getTargets = () => targets.slice();
    function comboList() {
      const q = comboFilter.trim().toLowerCase();
      if (!q) return targets.slice();
      return targets.filter((t2) => ((t2.name || "") + " " + (t2.cwd || "") + " " + (t2.status || "")).toLowerCase().includes(q));
    }
    function markMatch(text, q) {
      const s = String(text == null ? "" : text);
      const i = q ? s.toLowerCase().indexOf(q.toLowerCase()) : -1;
      if (i < 0) return escapeHtml(s);
      return escapeHtml(s.slice(0, i)) + "<b>" + escapeHtml(s.slice(i, i + q.length)) + "</b>" + escapeHtml(s.slice(i + q.length));
    }
    function renderDrop() {
      if (!targets.length) {
        setHTML(elTDrop, `<div class="tempty">${t("combo.noSessions")}</div>`);
        return;
      }
      const list = comboList();
      if (!list.length) {
        setHTML(elTDrop, `<div class="tempty">${t("combo.noMatch")}</div>`);
        return;
      }
      if (comboHl >= list.length) comboHl = list.length - 1;
      if (comboHl < 0) comboHl = 0;
      const q = comboFilter.trim();
      setHTML(elTDrop, list.map((t2, i) => {
        const sub = (t2.cwd || "?") + (t2.status ? " · " + t2.status : "");
        return '<div class="titem' + (i === comboHl ? " hl" : "") + '" data-name="' + escapeHtml(t2.name) + '"><div class="tname">' + (q ? markMatch(t2.name, q) : escapeHtml(t2.name)) + (t2.name === comboSel ? ' <span class="tick">✓</span>' : "") + '</div><div class="tsub">' + (q ? markMatch(sub, q) : escapeHtml(sub)) + "</div></div>";
      }).join("") + `<div class="thint">${t("combo.hint")}</div>`);
      const hl = elTDrop.querySelector(".titem.hl");
      if (hl) {
        if (hl.offsetTop < elTDrop.scrollTop) elTDrop.scrollTop = hl.offsetTop;
        else if (hl.offsetTop + hl.offsetHeight > elTDrop.scrollTop + elTDrop.clientHeight)
          elTDrop.scrollTop = hl.offsetTop + hl.offsetHeight - elTDrop.clientHeight;
      }
    }
    function openDrop(selectAll) {
      if (elTInput.disabled || comboOpen) return;
      comboOpen = true;
      comboFilter = "";
      comboHl = Math.max(0, targets.findIndex((t2) => t2.name === comboSel));
      elTDrop.classList.add("open");
      renderDrop();
      if (selectAll) setTimeout(() => elTInput.select(), 0);
    }
    function closeDrop() {
      if (!comboOpen) return;
      comboOpen = false;
      elTDrop.classList.remove("open");
      elTInput.value = comboSel;
    }
    ctx.closeDrop = closeDrop;
    ctx.comboOpen = () => comboOpen;
    function pickTarget(name) {
      if (!name) return;
      comboSel = name;
      gm.set(GM_TARGET, name);
      closeDrop();
      elTInput.blur();
      toast(t("combo.switched", { name }));
    }
    function renderTargetCombo() {
      const last = gm.get(GM_TARGET, "");
      comboSel = "";
      elTInput.disabled = true;
      elTInput.value = "";
      elTInput.placeholder = conn.getState() !== "on" ? t("tinput.placeholder") : t("combo.none");
      closeDrop();
      if (conn.getState() !== "on" || !targets.length) return;
      elTInput.disabled = false;
      comboSel = targets.some((t2) => t2.name === last) ? last : targets[0].name;
      if (comboOpen) renderDrop();
      else elTInput.value = comboSel;
    }
    ctx.renderTargetCombo = renderTargetCombo;
    async function refreshTargets() {
      targets = await conn.requestTargets();
      renderTargetCombo();
    }
    ctx.refreshTargets = refreshTargets;
    elTInput.addEventListener("focus", () => openDrop(true));
    elTInput.addEventListener("input", () => {
      if (!comboOpen) openDrop(false);
      comboFilter = elTInput.value;
      comboHl = 0;
      renderDrop();
    });
    elTInput.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (!comboOpen) {
        if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter") {
          e.preventDefault();
          openDrop(true);
        }
        return;
      }
      const list = comboList();
      if (e.key === "ArrowDown") {
        e.preventDefault();
        comboHl = Math.min(list.length - 1, comboHl + 1);
        renderDrop();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        comboHl = Math.max(0, comboHl - 1);
        renderDrop();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (list[comboHl]) pickTarget(list[comboHl].name);
      }
    });
    elTDrop.addEventListener("mousemove", (e) => {
      const it = e.target && e.target.closest ? e.target.closest(".titem") : null;
      if (!it) return;
      const items = elTDrop.querySelectorAll(".titem");
      const i = Array.prototype.indexOf.call(items, it);
      if (i < 0 || i === comboHl) return;
      if (items[comboHl]) items[comboHl].classList.remove("hl");
      it.classList.add("hl");
      comboHl = i;
    });
    elTDrop.addEventListener("click", (e) => {
      const it = e.target && e.target.closest ? e.target.closest(".titem") : null;
      if (it) pickTarget(it.getAttribute("data-name") || "");
    });
    window.addEventListener("pointerdown", (e) => {
      if (!comboOpen) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(elTCombo) >= 0) return;
      closeDrop();
    }, true);
    elTRefresh.addEventListener("click", () => {
      if (conn.getState() !== "on") {
        ctx.openSettings();
        return;
      }
      refreshTargets().then(() => toast(targets.length ? t("combo.refreshed", { n: targets.length }) : t("combo.noneFound")));
    });
  }

  // web-picker.src/offline-doc.js
  function pickSection(pick, index) {
    const lines = [
      "### " + (index + 1) + ". " + (pick.selector || "(no selector)"),
      "",
      "- xpath: " + (pick.xpath || ""),
      "- text: " + (pick.textPreview || "")
    ];
    if (pick.attributes && Object.keys(pick.attributes).length) {
      const attrs = Object.keys(pick.attributes).slice(0, 20).map((k) => pick.attributes[k] ? k + '="' + pick.attributes[k] + '"' : k);
      if (attrs.length) lines.push("- attrs: " + attrs.join(" "));
    }
    const r = pick.rect || {};
    lines.push("- rect: x=" + (r.x || 0) + " y=" + (r.y || 0) + " w=" + (r.w || 0) + " h=" + (r.h || 0));
    lines.push("- note: " + (pick.note || ""));
    if (pick.group) lines.push("- group: " + pick.group);
    if (pick.source && pick.source.file) lines.push("- source: " + pick.source.file + ":" + pick.source.line);
    lines.push("");
    return lines;
  }
  var RECORD_SCENE_MAX = 40;
  function recordEventLine(ev) {
    const parts = ["+`" + ev.t + "ms`", "`" + ev.kind + "`"];
    if (ev.sel) parts.push("`" + ev.sel + "`");
    if (ev.kind === "input" && ev.value !== void 0) parts.push("value=`" + ev.value + "`");
    if (ev.kind === "key" && ev.key) parts.push("key=`" + ev.key + "`");
    if (ev.kind === "nav" && ev.to) parts.push("→ " + ev.to);
    if (ev.text) parts.push('— "' + ev.text + '"');
    if (ev.ref) parts.push("(pick #" + ev.ref + ")");
    return "- " + parts.join(" ");
  }
  function recordSection(rec) {
    const lines = [
      "## Operation timeline",
      "",
      "- record: " + rec.id,
      "- span: " + rec.start + (rec.end ? " → " + rec.end : "") + " (" + new Date(rec.start).toISOString() + (rec.end ? " → " + new Date(rec.end).toISOString() : "") + ")",
      "- url: " + (rec.url1 && rec.url1 !== rec.url0 ? rec.url0 + " → " + rec.url1 : rec.url0 || ""),
      "",
      "The user reproduced the problem by hand while the picker recorded. Events are ordered (`seq`) with millisecond offsets (`t`); `input` values are final field values (passwords masked).",
      ""
    ];
    for (const ev of rec.events || []) lines.push(recordEventLine(ev));
    lines.push("");
    if (rec.net && rec.net.length) {
      lines.push("### Network (window slice)", "");
      for (const n of rec.net.slice(-RECORD_SCENE_MAX)) {
        const status = n.pending ? "pending" : String(n.status === void 0 ? "?" : n.status);
        const sse = n.kind === "sse" ? " sse" + (n.msgs !== void 0 ? " msgs=" + n.msgs : "") : "";
        const dur = n.durationMs !== void 0 ? " " + n.durationMs + "ms" : "";
        lines.push("- " + (n.method || "?") + " " + (n.url || "?") + " → " + status + sse + dur + (n.error ? ' error="' + n.error + '"' : ""));
      }
      lines.push("");
    }
    if (rec.console && rec.console.length) {
      lines.push("### Console (window slice)", "");
      for (const c of rec.console.slice(-RECORD_SCENE_MAX)) {
        lines.push("- [" + (c.level || "log") + "] " + (c.text || ""));
      }
      lines.push("");
    }
    return lines;
  }
  function renderOfflineHandoffDoc({ prompt, page, picks, record, target }) {
    const ts = page && page.ts || Date.now();
    const lines = [
      "# Web annotation handoff",
      "",
      "## Request",
      "",
      prompt || "",
      "",
      "## Page",
      "",
      "- url: " + (page && page.url || ""),
      "- title: " + (page && page.title || ""),
      "- ts: " + ts + " (" + new Date(ts).toISOString() + ")",
      ""
    ];
    if (target) lines.push("- expected receiver: " + target);
    if (target) lines.push("");
    lines.push("## Annotations", "");
    const list = Array.isArray(picks) ? picks : [];
    if (!list.length) lines.push("_No elements were picked on this page._", "");
    list.forEach((pick, i) => {
      lines.push(...pickSection(pick || {}, i));
    });
    if (record) lines.push(...recordSection(record));
    lines.push(
      "## Offline composition",
      "",
      "This document was assembled inside the browser tab by the pi-xfer web-picker userscript: the local broker was not reachable, so **there is no way to query this page later** (no reverse channel, no live browser link). Everything you need is above — the picks, the recorded operation timeline, and its console/network slices. Treat this document as the complete record of what the user saw and did.",
      "",
      "---",
      "",
      "from: web-picker (browser userscript — composed offline in the tab, no broker link; save this file and open it in an agent session)",
      "handoff_id: local-" + ts
    );
    return lines.join("\n") + "\n";
  }

  // web-picker.src/ui/send.js
  function copyText(text) {
    try {
      GM_setClipboard(text, "text");
      return true;
    } catch (e) {
    }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).catch(() => {
        });
        return true;
      }
    } catch (e) {
    }
    return false;
  }
  function initSend(ctx) {
    const { els, toast } = ctx;
    const { elPrompt, elSend, elClear, elSendGroup, elSendMore, elSendMenu, elCopyPrompt, elStage, elConn, elConnText, elSendOffline } = els;
    const conn = ctx.conn;
    function composeOffline() {
      const prompt = elPrompt.value.trim() || DEFAULT_PROMPT;
      const target = ctx.getComboSel() || gm.get(GM_TARGET, "") || "";
      const record = ctx.getRecord ? ctx.getRecord() : null;
      const text = renderOfflineHandoffDoc({
        prompt,
        page: { url: location.href, title: document.title, ts: Date.now() },
        picks: loadBatch(),
        record,
        target
      });
      if (!copyText(text)) {
        toast(t("send.clipboard"));
        return;
      }
      toast(t("send.copiedOffline", { n: text.length }));
      clearLikeSend(record);
    }
    async function copyHandoffPrompt() {
      ctx.closeSendMenu();
      const prompt = elPrompt.value.trim();
      const target = ctx.getComboSel();
      const hasPicks = loadBatch().length > 0;
      const record = ctx.getRecord ? ctx.getRecord() : null;
      if (!prompt && !hasPicks && !record) {
        toast(t("send.needContent"));
        return;
      }
      if (conn.getState() !== "on") {
        composeOffline();
        return;
      }
      toast(t("send.composing"));
      const res = await conn.requestCompose(prompt, target, record);
      if (!res.ok) {
        toast(t("send.composeFailed", { detail: res.code + (res.message ? " — " + res.message : "") }));
        return;
      }
      if (!copyText(res.text)) {
        toast(t("send.clipboard"));
        return;
      }
      toast(t("send.copied", { n: res.text.length }));
      clearLikeSend(record);
    }
    function clearLikeSend(record) {
      elPrompt.value = "";
      ctx.clearBatch();
      if (record && ctx.clearRecord) ctx.clearRecord();
      ctx.closePanel();
    }
    async function doSend() {
      const prompt = elPrompt.value.trim();
      const target = ctx.getComboSel();
      if (!target) {
        toast(conn.getState() !== "on" ? t("send.noTargetOffline") : t("send.noTarget"));
        return;
      }
      const hasPicks = loadBatch().length > 0;
      const record = ctx.getRecord ? ctx.getRecord() : null;
      if (!prompt && !hasPicks && !record) {
        toast(t("send.needContent"));
        return;
      }
      if (!hasPicks && !record && !confirm(t("send.promptOnly.confirm"))) return;
      elSend.disabled = true;
      elSend.textContent = t("send.sending");
      const res = await conn.submitToAgent(prompt, target, record);
      elSend.disabled = false;
      elSend.textContent = t("sendbtn");
      if (res.ok) {
        gm.set(GM_TARGET, target);
        const routedTabId = res.result && typeof res.result.routedTabId === "string" ? res.result.routedTabId : "";
        toast(t("send.delivered", {
          id: res.result && res.result.handoff_id ? res.result.handoff_id : "?",
          tab: routedTabId || "?"
        }));
        elPrompt.value = "";
        ctx.clearBatch();
        if (record && ctx.clearRecord) ctx.clearRecord();
        ctx.closePanel();
      } else {
        toast(t("send.failed", { detail: res.code + (res.message ? " — " + res.message : "") }));
      }
    }
    elSend.addEventListener("click", doSend);
    elPrompt.addEventListener("keydown", (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        doSend();
      }
    });
    let sendMenuOpen = false;
    let sendMenuByHover = false;
    let sendMenuTimer = 0;
    const SEND_MENU_HOVER_OPEN_MS = 120;
    const SEND_MENU_HOVER_CLOSE_MS = 220;
    function openSendMenu(byHover) {
      clearTimeout(sendMenuTimer);
      sendMenuTimer = 0;
      sendMenuByHover = !!byHover;
      if (sendMenuOpen) return;
      sendMenuOpen = true;
      elSendMenu.classList.add("open");
    }
    function closeSendMenu() {
      clearTimeout(sendMenuTimer);
      sendMenuTimer = 0;
      sendMenuByHover = false;
      if (!sendMenuOpen) return;
      sendMenuOpen = false;
      elSendMenu.classList.remove("open");
    }
    ctx.closeSendMenu = closeSendMenu;
    ctx.sendMenuOpen = () => sendMenuOpen;
    elSendGroup.addEventListener("mouseenter", () => {
      clearTimeout(sendMenuTimer);
      sendMenuTimer = setTimeout(() => openSendMenu(true), SEND_MENU_HOVER_OPEN_MS);
    });
    elSendGroup.addEventListener("mouseleave", () => {
      clearTimeout(sendMenuTimer);
      sendMenuTimer = setTimeout(closeSendMenu, SEND_MENU_HOVER_CLOSE_MS);
    });
    elSendMore.addEventListener("click", () => {
      if (sendMenuOpen && !sendMenuByHover) {
        closeSendMenu();
        return;
      }
      openSendMenu(false);
    });
    elCopyPrompt.addEventListener("click", copyHandoffPrompt);
    if (elSendOffline) elSendOffline.addEventListener("click", copyHandoffPrompt);
    ctx.copyHandoffPrompt = copyHandoffPrompt;
    async function stageToBroker() {
      ctx.closeSendMenu();
      if (conn.getState() !== "on") {
        toast(t("bag.stageFailed", { detail: t("conn.notConnected") }));
        return;
      }
      const b = loadBatch();
      if (!b.length) {
        toast(t("send.needContent"));
        return;
      }
      let ok = 0;
      for (const pick of b) {
        const res = await conn.stagePick(pick);
        if (res.ok) ok++;
        else {
          toast(t("bag.stageFailed", { detail: res.code + (res.message ? " — " + res.message : "") }));
          return;
        }
      }
      toast(t("bag.staged", { n: ok }));
      ctx.clearBatch();
      ctx.renderPanel();
    }
    elStage.addEventListener("click", stageToBroker);
    window.addEventListener("pointerdown", (e) => {
      if (!sendMenuOpen) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(elSendGroup) >= 0) return;
      closeSendMenu();
    }, true);
    elClear.addEventListener("click", () => {
      const n = loadBatch().length;
      const hadRec = !!(ctx.getRecord && ctx.getRecord());
      if (!n && !hadRec) return;
      ctx.clearBatch();
      if (hadRec && ctx.clearRecord) ctx.clearRecord();
      ctx.renderPanel();
      toast(hadRec && n ? t("pick.clearedAll", { n }) : n ? t("pick.cleared", { n }) : t("record.deleted"));
    });
    elConn.addEventListener("click", () => {
      if (conn.getState() === "on") {
        conn.disconnect();
        return;
      }
      if (conn.getState() !== "off") return;
      toast(t("send.connecting", { url: conn.brokerUrl() }));
      conn.connect().then((ok) => {
        if (!ok) ctx.openSettings();
      });
    });
    function renderSendAffordance(s) {
      const linked = s === "on";
      const busy = s === "connecting";
      elSendGroup.style.display = linked || busy ? "" : "none";
      elSend.disabled = !linked;
      elStage.style.opacity = linked ? "" : ".45";
      elStage.style.pointerEvents = linked ? "" : "none";
      if (elSendOffline) elSendOffline.hidden = linked || busy;
      if (!linked) closeSendMenu();
      if (ctx.renderBagAffordance) ctx.renderBagAffordance(s);
    }
    ctx.renderSendAffordance = renderSendAffordance;
    ctx.renderConnPill = (s) => {
      elConn.className = s === "on" ? "on" : s === "connecting" ? "connecting" : s === "blocked" ? "blocked" : "";
      elConn.title = s === "on" ? t("pill.disconnect.title") : s === "connecting" ? t("conn.connecting") : s === "blocked" ? t("pill.blocked.title") : t("pill.off.title");
      elConnText.textContent = s === "on" ? t("conn.on") : s === "connecting" ? t("conn.connecting") : s === "blocked" ? t("conn.blocked") : t("conn.off");
      renderSendAffordance(s);
    };
  }

  // web-picker.src/ui/draggable.js
  function makeDraggable(el, handle, opts) {
    const o = opts || {};
    let drag = null;
    function clampPos(x, y) {
      const r = el.getBoundingClientRect();
      return {
        x: Math.max(4, Math.min(window.innerWidth - Math.max(48, r.width) - 4, x)),
        y: Math.max(4, Math.min(window.innerHeight - Math.max(28, r.height) - 4, y))
      };
    }
    function apply(x, y) {
      const p = clampPos(x, y);
      el.style.left = p.x + "px";
      el.style.top = p.y + "px";
      el.style.right = "auto";
      el.style.transform = "none";
    }
    handle.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (e.target.closest && e.target.closest("button, textarea, input, select")) return;
      const r = el.getBoundingClientRect();
      drag = { sx: e.clientX, sy: e.clientY, ox: r.left, oy: r.top, target: e.target, moved: false };
      e.preventDefault();
    });
    window.addEventListener("pointermove", (e) => {
      if (!drag) return;
      if (!drag.moved && Math.abs(e.clientX - drag.sx) + Math.abs(e.clientY - drag.sy) <= 4) return;
      drag.moved = true;
      apply(drag.ox + e.clientX - drag.sx, drag.oy + e.clientY - drag.sy);
    }, true);
    window.addEventListener("pointerup", (e) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      if (!d.moved) {
        if (o.onTap) o.onTap(d.target, e);
        return;
      }
      if (!o.key) return;
      try {
        const r = el.getBoundingClientRect();
        sessionStorage.setItem(o.key, JSON.stringify({ x: r.left, y: r.top }));
      } catch (err) {
      }
    }, true);
    window.addEventListener("pointercancel", () => {
      drag = null;
    }, true);
    if (o.key) {
      try {
        const s = sessionStorage.getItem(o.key);
        if (s) {
          const p = JSON.parse(s);
          if (typeof p.x === "number" && typeof p.y === "number") apply(p.x, p.y);
        }
      } catch (err) {
      }
    }
    return {
      // 视口变小（打开 devtools 等）后把浮层拉回可视区；隐藏中的浮层跳过，
      // 由 setActive/openPanel 显示时补 clamp
      clamp() {
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return;
        const p = clampPos(r.left, r.top);
        if (p.x !== r.left || p.y !== r.top) apply(p.x, p.y);
      }
    };
  }

  // web-picker.src/ui/bag.js
  var PAGE_GROUP_MAX_OPEN = 50;
  function initBag(ctx) {
    const { root, els, toast } = ctx;
    const conn = ctx.conn;
    const drawer = document.createElement("div");
    drawer.id = "bagdrawer";
    buildDrawer(drawer);
    root.appendChild(drawer);
    function buildDrawer(el) {
      const bh = document.createElement("div");
      bh.className = "bh";
      const title = document.createElement("b");
      title.textContent = t("bag.title");
      const count = document.createElement("span");
      count.className = "cnt2";
      count.id = "bagcount";
      const close = document.createElement("button");
      close.id = "bagclose";
      close.textContent = "✕";
      close.title = t("panel.pclose.title");
      bh.append(title, count, close);
      const list = document.createElement("div");
      list.id = "baglist";
      const box = document.createElement("div");
      box.className = "bsendbox";
      const lbl1 = document.createElement("div");
      lbl1.className = "lbl";
      lbl1.textContent = t("bag.sendLabel");
      const prompt = document.createElement("textarea");
      prompt.id = "bagprompt";
      prompt.placeholder = t("bag.promptPlaceholder");
      const row1 = document.createElement("div");
      row1.className = "brow";
      const lbl2 = document.createElement("span");
      lbl2.className = "lbl";
      lbl2.textContent = t("bag.targetLabel");
      const combo = document.createElement("div");
      combo.id = "bagcombo";
      const input = document.createElement("input");
      input.id = "bagtinput";
      input.placeholder = t("tinput.placeholder");
      input.autocomplete = "off";
      input.spellcheck = false;
      const drop = document.createElement("div");
      drop.id = "bagtdrop";
      combo.append(input, drop);
      const reload = document.createElement("button");
      reload.className = "ghost icon";
      reload.id = "bagrefresh";
      reload.textContent = "⟳";
      reload.title = t("bag.refresh.title");
      row1.append(lbl2, combo, reload);
      const row2 = document.createElement("div");
      row2.className = "brow2";
      const send = document.createElement("button");
      send.className = "primary";
      send.id = "bagsend";
      send.textContent = t("bag.send");
      const copy = document.createElement("button");
      copy.className = "ghost";
      copy.id = "bagcopy";
      copy.textContent = t("copyprompt");
      row2.append(send, copy);
      box.append(lbl1, prompt, row1, row2);
      el.append(bh, list, box);
    }
    const elBagPrompt = drawer.querySelector("#bagprompt");
    const elBagSend = drawer.querySelector("#bagsend");
    const elBagCopy = drawer.querySelector("#bagcopy");
    const elBagRefresh = drawer.querySelector("#bagrefresh");
    const elBagCount = drawer.querySelector("#bagcount");
    const elBagList = drawer.querySelector("#baglist");
    const elBagInput = drawer.querySelector("#bagtinput");
    const elBagDrop = drawer.querySelector("#bagtdrop");
    const style = document.createElement("style");
    style.textContent = `
    #bagdrawer { position: fixed; top: 60px; right: 16px; width: 330px; max-height: 80vh;
      display: none; flex-direction: column; background: #fff; border-radius: 12px;
      box-shadow: 0 8px 24px rgba(15,23,42,.35); color: var(--wp-ink); font: 13px/1.5 var(--wp-font);
      z-index: 2147483647; pointer-events: auto; }
    #bagdrawer .bh { display: flex; align-items: center; gap: 8px; padding: 11px 14px;
      background: var(--wp-soft); border-bottom: 1px solid var(--wp-line); cursor: move; user-select: none;
      border-radius: 12px 12px 0 0; }
    #bagdrawer .bh b { flex: 1; font-size: 13px; font-weight: 600; }
    #bagdrawer .cnt2 { color: var(--wp-muted); font-size: 11px; }
    #bagdrawer .bh button { background: transparent; color: var(--wp-muted); border: none; padding: 3px 8px; border-radius: 6px; cursor: pointer; }
    #bagdrawer .bh button:hover { background: #e8edf3; color: #334155; }
    #bagdrawer button#bagrefresh { flex: 0 0 auto; padding: 7px 9px; font-size: 13px; line-height: 1; }
    #bagdrawer button#bagrefresh.spin { animation: bagspin .7s linear infinite; }
    @keyframes bagspin { to { transform: rotate(360deg); } }
    #baglist { overflow-y: auto; padding: 10px; flex: 1; }
    #baglist .bempty { color: #94a3b8; text-align: center; padding: 28px 0; font-size: 12px; }
    #baglist .bpage { border: 1px solid var(--wp-line); border-radius: 10px; margin-bottom: 8px; overflow: hidden; background: #fff; }
    #baglist .bphead { display: flex; align-items: center; gap: 8px; padding: 8px 9px; background: var(--wp-soft); cursor: pointer; }
    #baglist .bphead .pt { flex: 1; min-width: 0; }
    #baglist .bphead .pu { font: 600 11px/1.4 var(--wp-mono); color: var(--wp-ink); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #baglist .bphead .ph2 { font: 10px/1.4 var(--wp-mono); color: var(--wp-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    #baglist .bphead .n { font: 600 10px var(--wp-mono); background: #eaf1ff; color: var(--wp-accent-deep); border-radius: 999px; padding: 1px 8px; }
    #baglist .bphead .arr { color: var(--wp-muted); font-size: 11px; }
    #baglist .bitems { padding: 8px; }
    #baglist .item { border: 1px solid var(--wp-line); border-radius: 8px; padding: 7px; margin-bottom: 7px; background: #fff; }
    #baglist .item .psel { font: 11px/1.5 var(--wp-mono); color: #475569; background: var(--wp-soft);
      border: 1px solid var(--wp-line); padding: 4px 7px; border-radius: 6px; word-break: break-all; max-height: 44px; overflow: auto; }
    #baglist .item .pprev { color: #94a3b8; font-size: 11px; margin: 4px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #baglist .item textarea { width: 100%; border: 1px solid var(--wp-line); border-radius: 6px; padding: 5px 8px;
      font: 12px/1.5 var(--wp-font); min-height: 30px; resize: vertical; outline: none; }
    #baglist .item textarea:focus { border-color: var(--wp-accent); }
    #baglist .item .prow { display: flex; justify-content: space-between; align-items: center; margin-top: 5px; }
    #baglist .item .pts { color: #94a3b8; font-size: 10px; font-family: var(--wp-mono); }
    #baglist .item .del { background: none; color: #ef4444; font-size: 11px; padding: 2px 8px; border-radius: 6px; border: none; cursor: pointer; }
    #baglist .item .del:hover { background: #fef2f2; }
    #bagdrawer .bsendbox { border-top: 1px solid var(--wp-line); padding: 11px 14px; display: flex;
      flex-direction: column; gap: 7px; background: var(--wp-soft); border-radius: 0 0 12px 12px; }
    #bagdrawer .lbl { font-size: 11px; font-weight: 600; color: var(--wp-muted); letter-spacing: .02em; }
    #bagdrawer textarea, #bagdrawer input { width: 100%; border: 1px solid var(--wp-line); border-radius: 8px; padding: 7px 10px;
      font: 12.5px/1.5 var(--wp-font); background: #fff; color: var(--wp-ink); outline: none; box-sizing: border-box; }
    #bagdrawer textarea { resize: vertical; min-height: 40px; }
    #bagdrawer textarea:focus, #bagdrawer input:focus { border-color: var(--wp-accent); box-shadow: 0 0 0 3px rgba(79,140,255,.14); }
    #bagdrawer .brow { display: flex; gap: 6px; align-items: center; }
    #bagdrawer .brow2 { display: flex; gap: 8px; justify-content: flex-end; }
    /* 与右侧面板的「清空 / 发送」同一规格：固定内边距、不拉伸、不换行 */
    #bagdrawer button.ghost { flex: 0 0 auto; background: #f1f5f9; color: var(--wp-muted); border: none; border-radius: 8px;
      padding: 7px 14px; font: 600 12px var(--wp-font); cursor: pointer; white-space: nowrap; }
    #bagdrawer button.ghost:hover { background: #e2e8f0; color: #475569; }
    #bagdrawer button.primary { flex: 0 0 auto; background: var(--wp-accent); color: #fff; border: none; border-radius: 8px;
      padding: 7px 14px; font: 600 12px var(--wp-font); cursor: pointer; white-space: nowrap;
      box-shadow: 0 1px 3px rgba(79,140,255,.45); }
    #bagdrawer button.primary:hover { background: var(--wp-accent-deep); }
    #bagdrawer button.primary:disabled { background: #c4d5f7; box-shadow: none; cursor: not-allowed; }
    #bagcombo { position: relative; flex: 1; min-width: 0; }
    #bagtdrop { position: absolute; left: 0; right: 0; bottom: calc(100% + 6px); z-index: 10;
      background: #fff; border: 1px solid var(--wp-line); border-radius: 10px;
      box-shadow: var(--wp-shadow); padding: 4px; max-height: 224px; overflow-y: auto; display: none; }
    #bagtdrop.open { display: block; }
    #bagtdrop .titem { padding: 6px 9px; border-radius: 7px; cursor: pointer; }
    #bagtdrop .titem.hl { background: #eaf1ff; }
    #bagtdrop .tname { font: 600 12px/1.45 var(--wp-mono); color: var(--wp-ink); word-break: break-all; }
    #bagtdrop .tsub { font: 10.5px/1.45 var(--wp-mono); color: var(--wp-muted);
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #bagtdrop .tempty { padding: 12px 8px; text-align: center; color: #94a3b8; font-size: 12px; }
  `;
    root.appendChild(style);
    let bagOpen = false;
    let items = [];
    const openPages = /* @__PURE__ */ new Set();
    let bagTargetSel = "";
    let bagComboSel = "";
    let bagComboFilter = "";
    let bagComboHl = 0;
    let comboTargets = [];
    ctx.getBagOpen = () => bagOpen;
    function hostOf(url) {
      try {
        return new URL(url).host;
      } catch (e) {
        return url;
      }
    }
    function pageKey(m) {
      return (m.url || "") + "|" + (m.title || "");
    }
    function groupByPage(list) {
      const groups = /* @__PURE__ */ new Map();
      for (const m of list) {
        if (!groups.has(pageKey(m))) groups.set(pageKey(m), []);
        groups.get(pageKey(m)).push(m);
      }
      return groups;
    }
    function render() {
      if (!bagOpen) return;
      const groups = groupByPage(items);
      elBagCount.textContent = bagTruncated ? t("bag.countTruncated", { n: items.length, total: bagTotal }) : t("bag.count", { pages: groups.size, n: items.length });
      if (!items.length) {
        setHTML(elBagList, `<div class="bempty">${t("bag.empty")}</div>`);
        return;
      }
      setHTML(elBagList, [...groups.entries()].map(([key, ms]) => {
        const isOpen = openPages.has(key);
        const first = ms[0];
        return '<div class="bpage" data-pgkey="' + escapeHtml(key) + '"><div class="bphead" data-toggle><div class="pt"><div class="pu">' + escapeHtml(first.title || first.url) + '</div><div class="ph2">' + escapeHtml(hostOf(first.url)) + " · tab " + escapeHtml(first.tabId) + '</div></div><span class="n">' + ms.length + '</span><span class="arr">' + (isOpen ? "▾" : "▸") + "</span></div>" + (isOpen ? '<div class="bitems">' + ms.map(itemHtml).join("") + "</div>" : "") + "</div>";
      }).join(""));
    }
    function itemHtml(m) {
      const p = m.pick || {};
      return '<div class="item" data-id="' + escapeHtml(m.id) + '"><div class="psel">' + escapeHtml(p.selector || "") + "</div>" + (p.textPreview ? '<div class="pprev">' + escapeHtml(p.textPreview) + "</div>" : "") + '<textarea data-note placeholder="' + t("note.placeholder") + '">' + escapeHtml(p.note || "") + '</textarea><div class="prow"><span class="pts">' + (p.ts ? new Date(p.ts).toLocaleTimeString() : "") + '</span><button class="del">' + t("btn.delete") + "</button></div></div>";
    }
    let bagTruncated = false;
    let bagTotal = 0;
    async function refresh() {
      const res = await conn.requestBagList();
      if (res.ok) {
        const r = res.result || {};
        items = Array.isArray(r.items) ? r.items.slice() : [];
        bagTruncated = r.truncated === true;
        bagTotal = typeof r.total === "number" ? r.total : items.length;
        const keys = new Set(items.map(pageKey));
        for (const k of [...openPages]) if (!keys.has(k)) openPages.delete(k);
      }
      render();
      return res;
    }
    ctx.refreshBag = refresh;
    let reloading = false;
    async function reloadBag() {
      if (reloading) return;
      reloading = true;
      elBagRefresh.classList.add("spin");
      try {
        if (ctx.refreshTargets) await ctx.refreshTargets();
        if (bagOpen) renderBagCombo();
        const res = await refresh();
        if (res.ok) toast(t("bag.refreshed", { n: items.length }));
        else toast(t("bag.refreshFailed", { detail: res.code + (res.message ? " — " + res.message : "") }));
      } finally {
        reloading = false;
        elBagRefresh.classList.remove("spin");
      }
    }
    ctx.reloadBag = reloadBag;
    elBagRefresh.addEventListener("click", () => {
      void reloadBag();
    });
    function adoptPanelSlot() {
      const panel = ctx.els.elPanel;
      const panelWasOpen = !!(ctx.getPanelOpen && ctx.getPanelOpen());
      const rect = panelWasOpen && panel ? panel.getBoundingClientRect() : null;
      if (panelWasOpen && ctx.closePanel) ctx.closePanel();
      drawer.style.display = "flex";
      const w = drawer.getBoundingClientRect().width || 330;
      const right = rect && rect.width ? rect.right : window.innerWidth - 16;
      const top = rect && rect.top ? rect.top : 60;
      drawer.style.left = Math.max(4, Math.round(right - w)) + "px";
      drawer.style.top = Math.round(top) + "px";
      drawer.style.right = "auto";
    }
    function openDrawer() {
      if (bagOpen) return;
      bagOpen = true;
      adoptPanelSlot();
      render();
      void refresh();
      if (conn.getState() === "on" && ctx.refreshTargets) {
        void ctx.refreshTargets().then(() => {
          if (bagOpen) renderBagCombo();
        });
      }
      renderBagCombo();
      if (ctx.setFabGuest) ctx.setFabGuest(true);
    }
    function closeDrawer() {
      bagOpen = false;
      drawer.style.display = "none";
      closeBagDrop();
      if (ctx.setFabGuest) ctx.setFabGuest(false);
    }
    ctx.closeBag = closeDrawer;
    function toggleBag() {
      if (bagOpen) closeDrawer();
      else openDrawer();
    }
    ctx.toggleBag = toggleBag;
    ctx.renderBagAffordance = (s) => {
      if (elBagEntry) elBagEntry.style.display = s === "on" ? "" : "none";
      if (s !== "on" && bagOpen) closeDrawer();
      if (s === "on" && bagOpen) void refresh();
    };
    let elBagEntry = null;
    ctx.setBagEntry = (el) => {
      elBagEntry = el;
      elBagEntry.addEventListener("click", toggleBag);
    };
    drawer.querySelector("#bagclose").addEventListener("click", closeDrawer);
    makeDraggable(drawer, drawer.querySelector(".bh"), {});
    elBagList.addEventListener("click", (e) => {
      const del = e.target && e.target.closest ? e.target.closest(".del") : null;
      if (del) {
        const item = del.closest(".item");
        const id = item && item.getAttribute("data-id");
        if (!id) return;
        del.disabled = true;
        void conn.unstageMarker(id).then((res) => {
          del.disabled = false;
          if (!res.ok) {
            toast(t("bag.unstageFailed", { detail: res.code + (res.message ? " — " + res.message : "") }));
            refresh();
            return;
          }
          items = items.filter((m) => m.id !== id);
          render();
          toast(t("bag.unstaged"));
        });
        return;
      }
      const toggle = e.target && e.target.closest ? e.target.closest("[data-toggle]") : null;
      if (toggle) {
        const key = toggle.closest(".bpage").getAttribute("data-pgkey");
        if (openPages.has(key)) openPages.delete(key);
        else {
          openPages.add(key);
          if (openPages.size > PAGE_GROUP_MAX_OPEN) openPages.delete(openPages.values().next().value);
        }
        render();
      }
    });
    elBagList.addEventListener("change", (e) => {
      if (e.target && e.target.matches && e.target.matches("[data-note]")) {
        e.target.disabled = true;
        toast(t("bag.noteReadonly"));
        setTimeout(() => {
          e.target.disabled = false;
        }, 800);
      }
    });
    elBagSend.addEventListener("click", async () => {
      const target = bagComboSel || ctx.getComboSel() || gm.get(GM_TARGET, "");
      if (!target) {
        toast(t("send.noTarget"));
        return;
      }
      if (!items.length) {
        toast(t("bag.emptyCannotSend"));
        return;
      }
      elBagSend.disabled = true;
      elBagSend.textContent = t("send.sending");
      const res = await conn.submitBag(elBagPrompt.value, target);
      elBagSend.disabled = false;
      elBagSend.textContent = t("bag.send");
      if (res.ok) {
        gm.set(GM_TARGET, target);
        elBagPrompt.value = "";
        toast(t("bag.delivered", { id: res.result && res.result.handoff_id ? res.result.handoff_id : "?" }));
        items = [];
        openPages.clear();
        closeDrawer();
      } else {
        toast(t("send.failed", { detail: res.code + (res.message ? " — " + res.message : "") }));
      }
    });
    elBagCopy.addEventListener("click", () => {
      toast(t("bag.copyHint"));
    });
    function bagComboList() {
      const q = bagComboFilter.trim().toLowerCase();
      if (!q) return comboTargets.slice();
      return comboTargets.filter((tg) => ((tg.name || "") + " " + (tg.cwd || "") + " " + (tg.status || "")).toLowerCase().includes(q));
    }
    function renderBagDrop() {
      const list = bagComboList();
      if (bagComboHl >= list.length) bagComboHl = list.length - 1;
      if (bagComboHl < 0) bagComboHl = 0;
      if (!list.length) {
        setHTML(elBagDrop, `<div class="tempty">${t("combo.noSessions")}</div>`);
        return;
      }
      setHTML(elBagDrop, list.map((tg, i) => {
        const sub = (tg.cwd || "?") + (tg.status ? " · " + tg.status : "");
        return '<div class="titem' + (i === bagComboHl ? " hl" : "") + '" data-name="' + escapeHtml(tg.name) + '"><div class="tname">' + escapeHtml(tg.name) + (tg.name === bagComboSel ? ' <span style="color:var(--wp-green)">✓</span>' : "") + '</div><div class="tsub">' + escapeHtml(sub) + "</div></div>";
      }).join(""));
    }
    function closeBagDrop() {
      elBagDrop.classList.remove("open");
    }
    function renderBagCombo() {
      comboTargets = ctx.getTargets ? ctx.getTargets() : [];
      bagComboSel = bagComboSel || ctx.getComboSel() || gm.get(GM_TARGET, "") || "";
      elBagInput.value = bagComboSel;
      renderBagDrop();
    }
    ctx.renderBagCombo = renderBagCombo;
    elBagInput.addEventListener("focus", () => {
      bagComboFilter = "";
      renderBagDrop();
      elBagDrop.classList.add("open");
    });
    elBagInput.addEventListener("input", () => {
      bagComboSel = "";
      bagComboFilter = elBagInput.value;
      bagComboHl = 0;
      renderBagDrop();
      elBagDrop.classList.add("open");
    });
    elBagInput.addEventListener("keydown", (e) => {
      const list = bagComboList();
      if (e.key === "ArrowDown") {
        e.preventDefault();
        bagComboHl = Math.min(bagComboHl + 1, list.length - 1);
        renderBagDrop();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        bagComboHl = Math.max(bagComboHl - 1, 0);
        renderBagDrop();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (list[bagComboHl]) {
          bagComboSel = list[bagComboHl].name;
          elBagInput.value = bagComboSel;
          closeBagDrop();
        }
      } else if (e.key === "Escape") {
        closeBagDrop();
      }
    });
    elBagDrop.addEventListener("click", (e) => {
      const item = e.target && e.target.closest ? e.target.closest(".titem") : null;
      if (!item) return;
      bagComboSel = item.getAttribute("data-name");
      elBagInput.value = bagComboSel;
      closeBagDrop();
    });
    window.addEventListener("pointerdown", (e) => {
      if (!elBagDrop.classList.contains("open")) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(drawer) >= 0) return;
      closeBagDrop();
    }, true);
  }

  // web-picker.src/ui/settings.js
  function initSettings(ctx) {
    const { els, toast } = ctx;
    const { elSettings, elSUrl, elSSave, elSCancel, elSProps, elSAuto, elSWrite } = els;
    const conn = ctx.conn;
    function openSettings() {
      elSUrl.value = conn.brokerUrl();
      elSProps.checked = gm.get(GM_FPROPS, false) === true;
      elSAuto.checked = conn.autoLinkAllowed();
      elSWrite.checked = gm.get(writeOpsKey(location.origin), false) === true;
      elSettings.style.display = "block";
      setTimeout(() => elSUrl.focus(), 0);
    }
    function closeSettings() {
      elSettings.style.display = "none";
    }
    ctx.openSettings = openSettings;
    ctx.closeSettings = closeSettings;
    ctx.settingsOpen = () => elSettings.style.display === "block";
    elSProps.addEventListener("change", () => {
      gm.set(GM_FPROPS, elSProps.checked);
      toast(t("settings.toast.fprops", { state: t(elSProps.checked ? "settings.toast.on" : "settings.toast.off") }));
    });
    elSAuto.addEventListener("change", () => {
      gm.set(autoLinkKey(location.origin), elSAuto.checked);
      toast(t("settings.toast.autoLink", { state: t(elSAuto.checked ? "settings.toast.on" : "settings.toast.revoked") }));
    });
    elSWrite.addEventListener("change", () => {
      gm.set(writeOpsKey(location.origin), elSWrite.checked);
      toast(t("settings.toast.write", { state: t(elSWrite.checked ? "settings.toast.on" : "settings.toast.off") }));
    });
    elSSave.addEventListener("click", () => {
      const url = elSUrl.value.trim() || DEFAULT_BROKER_URL;
      gm.set("wp.brokerUrl", url);
      closeSettings();
      toast(t("settings.toast.saved"));
      conn.connect();
    });
    elSCancel.addEventListener("click", closeSettings);
  }

  // web-picker.src/ui/fab.js
  function initFab(ctx) {
    const { ui, toast } = ctx;
    const { host, els } = ui;
    const { elFab, elFabStack, elFabRowPanel, elFabRowRecord, elFabRowBadge, elBar, elCard, elPanel, elPH } = els;
    const fabKey = fabHiddenKey(location.origin);
    let fabHidden = gm.get(fabKey, false) === true;
    function applyFabHidden() {
      elFabStack.classList.toggle("hidden", fabHidden);
    }
    function snapHidden() {
      if (fabHidden) ui.snapFabToEdge();
    }
    function toggleFab() {
      fabHidden = !fabHidden;
      gm.set(fabKey, fabHidden);
      if (fabHidden) snapHidden();
      else if (ctx.lastPointer) ui.placeFabAtPointer(ctx.lastPointer.x, ctx.lastPointer.y);
      applyFabHidden();
      toast(fabHidden ? t("toast.fabHidden") : t("toast.fabShown"));
      if (ctx.refreshFabMenu) ctx.refreshFabMenu();
    }
    ctx.toggleFab = toggleFab;
    ctx.isFabHidden = () => fabHidden;
    let fabGuest = false;
    function applyFabGuest() {
      elFabStack.classList.toggle("guest", fabGuest && !(ctx.recState && ctx.recState.active));
    }
    ctx.setFabGuest = (on) => {
      fabGuest = on;
      applyFabGuest();
    };
    ctx.refreshFabGuest = applyFabGuest;
    snapHidden();
    let drag = null;
    function fabPointerDown(e) {
      if (!ctx.isFabTarget(e)) return;
      e.stopPropagation();
      e.preventDefault();
      if (e.button !== 0) return;
      drag = { sx: e.clientX, sy: e.clientY, ox: ui.pos.x, oy: ui.pos.y, moved: false };
      try {
        elFab.setPointerCapture(e.pointerId);
      } catch (err) {
      }
    }
    function fabPointerMove(e) {
      ctx.lastPointer = { x: e.clientX, y: e.clientY };
      if (!ctx.isFabTarget(e) && !drag) return;
      e.stopPropagation();
      e.preventDefault();
      if (!drag) return;
      const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
      if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
      ui.pos.x = Math.max(4, Math.min(window.innerWidth - 50, drag.ox + dx));
      ui.pos.y = Math.max(4, Math.min(window.innerHeight - 50, drag.oy + dy));
      elFabStack.style.left = ui.pos.x + "px";
      elFabStack.style.top = ui.pos.y + "px";
    }
    function fabPointerUp(e) {
      if (!drag) return;
      e.stopPropagation();
      e.preventDefault();
      const wasMoved = drag.moved;
      drag = null;
      try {
        sessionStorage.setItem(KEY_POS, JSON.stringify(ui.pos));
      } catch (err) {
      }
      if (!wasMoved) ctx.setActive(true);
    }
    elFabRowPanel.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.togglePanel();
    });
    elFabRowRecord.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.toggleRecord();
    });
    elFabRowBadge.addEventListener("click", (e) => {
      e.stopPropagation();
      ctx.togglePanel();
    });
    window.addEventListener("contextmenu", (e) => {
      if (!ctx.isFabTarget(e)) return;
      e.stopPropagation();
      e.preventDefault();
      drag = null;
      ctx.togglePanel();
    }, true);
    window.addEventListener("pointerdown", fabPointerDown, true);
    window.addEventListener("pointermove", fabPointerMove, true);
    window.addEventListener("pointerup", fabPointerUp, true);
    const FAB_HOLD_MS = 3e3;
    const BAR_HOLD_MS = 1e4;
    function hoverHold(el, openClass, holdMs) {
      let timer = 0;
      const keep = () => {
        clearTimeout(timer);
        el.classList.add(openClass);
      };
      const release = () => {
        clearTimeout(timer);
        timer = setTimeout(() => el.classList.remove(openClass), holdMs);
      };
      const close = () => {
        clearTimeout(timer);
        el.classList.remove(openClass);
      };
      el.addEventListener("pointerenter", keep);
      el.addEventListener("pointerleave", release);
      return { keep, release, close };
    }
    const barHold = hoverHold(elBar, "open", BAR_HOLD_MS);
    hoverHold(elFabStack, "open", FAB_HOLD_MS);
    ctx.collapseBar = barHold.close;
    function runBarAction(target) {
      const hit = target && target.closest ? target.closest("[data-act]") : null;
      if (!hit) return false;
      const [act, arg] = String(hit.getAttribute("data-act")).split(":");
      if (act === "cleargroup") ctx.clearPendingGroup();
      else if (act === "step") ctx.shiftLayer(Number(arg));
      else if (act === "jump") ctx.jumpLayer(Number(arg));
      else if (act === "pin") ctx.pin();
      else if (act === "group") ctx.toggleGroup(ctx.currentEl());
      else if (act === "freeze") ctx.toggleFreeze();
      else if (act === "exit") ctx.setActive(false);
      else return false;
      return true;
    }
    const barDrag = makeDraggable(elBar, elBar, {
      key: KEY_BAR_POS,
      onTap(target) {
        runBarAction(target);
      }
    });
    const cardDrag = makeDraggable(elCard, elCard, {});
    const panelDrag = makeDraggable(elPanel, elPH, { key: KEY_PANEL_POS });
    ctx.barDrag = barDrag;
    ctx.cardDrag = cardDrag;
    ctx.panelDrag = panelDrag;
    window.addEventListener("resize", () => {
      barDrag.clamp();
      panelDrag.clamp();
      cardDrag.clamp();
    }, true);
    void host;
    void toast;
  }

  // web-picker.src/ui/hotkeys.js
  function initHotkeys(ctx) {
    const { root, els, toast } = ctx;
    const { elTxt, elSettings } = els;
    function updateFreezeUI() {
      const fz = root.getElementById("fz");
      if (!fz) return;
      fz.classList.toggle("on", ctx.pickState.frozen);
      fz.title = ctx.pickState.frozen ? t("fz.on.title") : t("fz.off.title");
    }
    ctx.updateFreezeUI = updateFreezeUI;
    function toggleFreeze() {
      ctx.pickState.frozen = !ctx.pickState.frozen;
      updateFreezeUI();
      toast(ctx.pickState.frozen ? t("fz.on") : t("fz.off"));
    }
    ctx.toggleFreeze = toggleFreeze;
    window.addEventListener("keydown", (e) => {
      const isHot = e.code === HOTKEY.code && e.altKey === HOTKEY.alt && e.shiftKey === HOTKEY.shift && !e.ctrlKey && !e.metaKey;
      if (isHot) {
        e.preventDefault();
        e.stopPropagation();
        ctx.toggleFab();
        return;
      }
      if (ctx.pickState.pickMode && !ctx.pickState.pinned && e.code === "KeyF" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        toggleFreeze();
      }
    }, true);
    window.addEventListener("keydown", (e) => {
      const ps = ctx.pickState;
      if (ctx.sendMenuOpen() && e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        ctx.closeSendMenu();
        return;
      }
      if (ctx.comboOpen() && e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        ctx.closeDrop();
        return;
      }
      if (ctx.getPanelOpen() && e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        ctx.closePanel();
        return;
      }
      if (!ps.pickMode) return;
      if (ps.groupCard) {
        if (e.isComposing || e.keyCode === 229) return;
        const firstTarget = e.composedPath && e.composedPath()[0] || e.target;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          if (firstTarget === elTxt) ctx.submitGroup();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          ctx.closeGroupCard();
        }
        return;
      }
      if (ps.pinned) {
        if (e.isComposing || e.keyCode === 229) return;
        const firstTarget = e.composedPath && e.composedPath()[0] || e.target;
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          e.stopPropagation();
          if (firstTarget === elTxt) ctx.submit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          ctx.unpin();
        }
        return;
      }
      if (e.key === "Backspace" && ps.groupCount && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        ctx.clearPendingGroup();
        return;
      }
      if (e.key === "Enter" && e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        ctx.toggleGroup(ps.currentEl());
        return;
      }
      switch (e.key) {
        case "]":
        case "ArrowDown":
          e.preventDefault();
          e.stopPropagation();
          ctx.shiftLayer(1);
          break;
        case "[":
        case "ArrowUp":
          e.preventDefault();
          e.stopPropagation();
          ctx.shiftLayer(-1);
          break;
        case "Enter":
        case " ":
          e.preventDefault();
          e.stopPropagation();
          if (ps.groupCount) ctx.openGroupCard();
          else ctx.pin();
          break;
        case "Escape":
          e.preventDefault();
          e.stopPropagation();
          ctx.setActive(false);
          break;
        default:
          if (/^[1-9]$/.test(e.key)) {
            e.preventDefault();
            e.stopPropagation();
            ps.idx = Math.min(ps.stack.length - 1, +e.key - 1);
            ctx.refresh();
          }
      }
    }, true);
    function overlayActive() {
      return ctx.pickState.pinned != null || ctx.pickState.groupCard || ctx.getPanelOpen() || elSettings.style.display === "block";
    }
    window.addEventListener("focusin", (e) => {
      if (!overlayActive()) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(root) < 0) return;
      e.stopPropagation();
      const t2 = path[0];
      if (!t2 || !t2.dispatchEvent) return;
      try {
        t2.dispatchEvent(new FocusEvent("focusin", {
          bubbles: true,
          composed: false,
          cancelable: false
        }));
      } catch (err) {
      }
    }, true);
    function isolatePress(e) {
      if (!overlayActive()) return;
      const path = e.composedPath ? e.composedPath() : [];
      if (path.indexOf(root) < 0) return;
      e.stopPropagation();
      const t2 = path[0];
      if (!t2 || !t2.dispatchEvent) return;
      const base = {
        bubbles: true,
        composed: false,
        cancelable: true,
        clientX: e.clientX,
        clientY: e.clientY,
        screenX: e.screenX,
        screenY: e.screenY,
        button: e.button,
        buttons: e.buttons,
        detail: e.detail
      };
      try {
        t2.dispatchEvent(new PointerEvent(e.type, Object.assign(base, {
          pointerId: e.pointerId,
          pointerType: e.pointerType,
          isPrimary: e.isPrimary,
          pressure: e.pressure
        })));
      } catch (err) {
        try {
          t2.dispatchEvent(new MouseEvent(e.type, base));
        } catch (err2) {
        }
      }
    }
    ["pointerdown", "mousedown"].forEach((t2) => window.addEventListener(t2, isolatePress, true));
  }

  // web-picker.src/record.js
  var INPUT_DEBOUNCE_MS = 1e3;
  function initRecord(ctx) {
    const { els, toast } = ctx;
    const { elRecBar, elRecCount, elRecStop, elRecDiscard, elRecBadge } = els;
    let status = null;
    let rec = null;
    let inputTimer = null;
    let inputEl = null;
    let urlTimer = null;
    ctx.recState = {
      get active() {
        return status === "rec";
      },
      get eventCount() {
        return status === "rec" && rec ? rec.events.length : 0;
      }
    };
    function save() {
      try {
        sessionStorage.setItem(KEY_REC, JSON.stringify({ status, rec }));
      } catch (e) {
      }
    }
    function load() {
      try {
        const s = sessionStorage.getItem(KEY_REC);
        if (!s) return;
        const v = JSON.parse(s);
        if (v && (v.status === "rec" || v.status === "done") && v.rec && Array.isArray(v.rec.events)) {
          status = v.status;
          rec = v.rec;
        }
      } catch (e) {
      }
    }
    function now() {
      return Date.now();
    }
    function t0() {
      return rec ? rec.start : 0;
    }
    function isOurUiEl(el) {
      try {
        return !!(el && el.closest && el.closest("[" + HOST_FLAG + "]"));
      } catch (e) {
        return false;
      }
    }
    function describe(el) {
      try {
        return {
          sel: cssPath(el),
          text: (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 60) || void 0
        };
      } catch (e) {
        return { sel: el && el.nodeName ? el.nodeName.toLowerCase() : "unknown" };
      }
    }
    function push(kind, extra) {
      if (status !== "rec" || !rec) return;
      if (rec.events.length >= REC_MAX_EVENTS) return;
      rec.events.push(Object.assign({ seq: rec.events.length + 1, t: now() - t0(), kind }, extra || {}));
      save();
      renderRecBar();
    }
    function swallowByPickMode() {
      return !!(ctx.pickState && ctx.pickState.pickMode);
    }
    function onCaptureClick(e) {
      if (status !== "rec" || swallowByPickMode()) return;
      if (isOurUiEl(e.target)) return;
      const d = describe(e.target);
      push("click", d);
    }
    function rawValue(el) {
      try {
        if (el.type === "password") return "***";
        const v = String(el.value ?? "");
        return v.slice(0, 120);
      } catch (e) {
        return "";
      }
    }
    function onCaptureInput(e) {
      if (status !== "rec") return;
      const el = e.target;
      const tag = el && el.tagName;
      if (isOurUiEl(el) || tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return;
      inputEl = el;
      clearTimeout(inputTimer);
      inputTimer = setTimeout(() => {
        commitInput(el);
      }, INPUT_DEBOUNCE_MS);
    }
    function commitInput(el) {
      clearTimeout(inputTimer);
      inputTimer = null;
      inputEl = null;
      if (status !== "rec" || !el || isOurUiEl(el)) return;
      const d = describe(el);
      const prev = rec.events.find((ev) => ev.kind === "input" && ev.sel === d.sel);
      const value = rawValue(el);
      if (prev) {
        prev.value = value;
        prev.t = now() - t0();
      } else push("input", { sel: d.sel, value });
      save();
    }
    function onCaptureChange(e) {
      if (status !== "rec") return;
      const el = e.target;
      if (isOurUiEl(el)) return;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT")) commitInput(el);
    }
    function onCaptureKey(e) {
      if (status !== "rec" || swallowByPickMode()) return;
      if (e.key !== "Enter" || e.isComposing || e.keyCode === 229) return;
      if (isOurUiEl(e.target)) return;
      const el = e.target;
      if (el && el.tagName === "TEXTAREA") return;
      push("key", { sel: describe(el).sel, key: "Enter" });
    }
    function onCaptureSubmit(e) {
      if (status !== "rec") return;
      if (isOurUiEl(e.target)) return;
      push("submit", { sel: describe(e.target).sel });
    }
    function startUrlWatch() {
      stopUrlWatch();
      let last = location.href;
      urlTimer = setInterval(() => {
        if (status !== "rec") return;
        if (location.href !== last) {
          const from = last;
          last = location.href;
          push("nav", { from: from.slice(0, 200), to: location.href.slice(0, 200) });
        }
      }, 500);
    }
    function stopUrlWatch() {
      if (urlTimer) {
        clearInterval(urlTimer);
        urlTimer = null;
      }
    }
    function renderRecBar() {
      if (status !== "rec") {
        elRecBar.style.display = "none";
        return;
      }
      elRecBar.style.display = "flex";
      elRecCount.textContent = rec.events.length + " events";
    }
    function start() {
      if (status === "rec") return;
      if (status === "done") {
        rec = null;
      }
      status = "rec";
      rec = {
        id: "r" + now().toString(36) + Math.random().toString(36).slice(2, 5),
        start: now(),
        end: void 0,
        url0: location.href,
        url1: void 0,
        events: [],
        console: void 0,
        net: void 0
      };
      save();
      renderRecBar();
      if (ctx.refreshFabGuest) ctx.refreshFabGuest();
      toast(t("record.started"));
      startUrlWatch();
      toast(t("record.started"));
    }
    function plainNetEntry(n) {
      const out = Object.assign({}, n);
      delete out.sseStream;
      if (out.sse && Array.isArray(out.sse.events)) {
        out.sse = Object.assign({}, out.sse, { events: out.sse.events.map((ev) => Object.assign({}, ev)) });
      }
      return out;
    }
    function plainConsoleEntry(c) {
      return Object.assign({}, c);
    }
    function stop(discard) {
      if (status !== "rec" || !rec) return;
      stopUrlWatch();
      if (inputEl) commitInput(inputEl);
      clearTimeout(inputTimer);
      inputTimer = null;
      inputEl = null;
      rec.end = now();
      rec.url1 = location.href;
      rec.events = rec.events.slice(0, REC_MAX_EVENTS);
      try {
        const sels = (JSON.parse(sessionStorage.getItem("pi.wp.picks") || "[]") || []).map((p) => p && p.selector);
        for (const ev of rec.events) {
          if (ev.sel) {
            const i = sels.indexOf(ev.sel);
            if (i >= 0) ev.ref = i + 1;
          }
        }
      } catch (e) {
      }
      if (discard) {
        status = null;
        rec = null;
        try {
          sessionStorage.removeItem(KEY_REC);
        } catch (e) {
        }
        toast(t("record.discarded"));
      } else {
        status = "done";
        rec.console = ctx.consoleRing.filter((c) => c.ts >= rec.start).slice(-REC_SLICE_MAX).map(plainConsoleEntry);
        rec.net = ctx.netRing.filter((n) => n.ts >= rec.start).slice(-REC_SLICE_MAX).map(plainNetEntry);
        toast(t("record.done", { n: rec.events.length }));
      }
      save();
      renderRecBar();
      if (ctx.refreshFabGuest) ctx.refreshFabGuest();
      if (ctx.refreshCount) ctx.refreshCount();
    }
    ctx.startRecord = start;
    ctx.stopRecord = stop;
    ctx.toggleRecord = () => {
      if (status === "rec") stop(false);
      else start();
    };
    ctx.getRecord = () => status === "done" ? rec : null;
    ctx.clearRecord = () => {
      if (status !== "done") return;
      status = null;
      rec = null;
      try {
        sessionStorage.removeItem(KEY_REC);
      } catch (e) {
      }
      if (ctx.refreshCount) ctx.refreshCount();
    };
    ctx.renderRecordSummary = () => {
      if (status !== "done" || !rec) return "";
      const ev = rec.events.map(
        (e) => '<div class="rsev"><span class="rst">+' + e.t + "ms</span> <b>" + escapeHtml(e.kind) + "</b> " + escapeHtml(e.sel || e.to || "") + (e.value !== void 0 ? " = " + escapeHtml(e.value) : "") + "</div>"
      ).join("");
      return `<div class="item recitem" data-rec="1"><div class="psel">${t("record.summary", { id: escapeHtml(rec.id), n: rec.events.length })}</div><div class="rsevs">` + ev + '</div><div class="prow"><span class="pts">' + new Date(rec.start).toLocaleTimeString() + " → " + new Date(rec.end).toLocaleTimeString() + `</span><button class="del" data-rec-del="1">${t("btn.delete")}</button></div></div>`;
    };
    elRecStop.addEventListener("click", (e) => {
      e.stopPropagation();
      stop(false);
    });
    elRecDiscard.addEventListener("click", (e) => {
      e.stopPropagation();
      stop(true);
    });
    elRecBadge.addEventListener("click", () => {
      if (ctx.togglePanel) ctx.togglePanel();
    });
    load();
    renderRecBar();
    if (status === "rec") startUrlWatch();
    window.addEventListener("click", onCaptureClick, true);
    window.addEventListener("input", onCaptureInput, true);
    window.addEventListener("change", onCaptureChange, true);
    window.addEventListener("keydown", onCaptureKey, true);
    window.addEventListener("submit", onCaptureSubmit, true);
  }

  // web-picker.src/main.js
  if (!window.__PI_WEBPICKER__) {
    window.__PI_WEBPICKER__ = true;
    try {
      installCapture();
      if (!originEnabled()) {
        try {
          GM_registerMenuCommand(t("menu.enableOrigin"), () => {
            setOriginEnabled(true);
            location.reload();
          });
        } catch (e) {
        }
      } else {
        const ui = buildUI();
        const ctx = { ui, toast: ui.toast, root: ui.root, host: ui.host, els: ui.els };
        const pageTools = createPageTools({ gm, consoleRing, netRing, debugLog });
        ctx.pageTools = pageTools;
        const conn = createBrokerConn({
          gm,
          debugLog,
          toast: ui.toast,
          onState: (s) => {
            ui.els.elDot.className = s === "on" ? "on" : s === "connecting" ? "connecting" : s === "blocked" ? "blocked" : "";
            if (ctx.renderConnPill) ctx.renderConnPill(s);
            if (s !== "on" && ctx.renderTargetCombo) ctx.renderTargetCombo();
          },
          onWelcome: () => {
            if (ctx.refreshTargets) void ctx.refreshTargets();
          },
          onPageRequest: (f) => {
            try {
              pageTools.handlePageToolRequest(f, (id, ok, payload) => {
                conn.sendFrame(framePageResponse(id, ok, payload));
              });
            } catch (err) {
              debugLog("page.request dispatch failed:", err && err.message ? err.message : err);
              conn.sendFrame(framePageResponse(f.id, false, "dispatch_failed: " + (err && err.message ? err.message : String(err))));
            }
          }
        });
        ctx.conn = conn;
        initPanel(ctx);
        initPick(ctx);
        initCombo(ctx);
        initSend(ctx);
        initBag(ctx);
        ctx.setBagEntry(ctx.els.elBagEntry);
        initSettings(ctx);
        initFab(ctx);
        ctx.consoleRing = consoleRing;
        ctx.netRing = netRing;
        initRecord(ctx);
        initHotkeys(ctx);
        ctx.refreshCount();
        ctx.updateGroupUI();
        ctx.renderTargetCombo();
        if (ctx.renderSendAffordance) ctx.renderSendAffordance(conn.getState());
        conn.maybeAutoConnect();
        conn.maybeProbePolicyBlocked();
        debugLog("ready — ⇧Enter group · ⌫ clear group · " + location.host);
        window.__PI_WP_API__ = {
          start: () => {
            ctx.setActive(true);
            return true;
          },
          stop: () => {
            ctx.setActive(false);
            return true;
          },
          panel: ctx.togglePanel,
          record: () => ctx.toggleRecord(),
          recordState: () => ctx.recState,
          getRecord: () => ctx.getRecord(),
          connect: () => conn.connect(),
          disconnect: () => conn.disconnect(),
          settings: ctx.openSettings,
          send: (prompt, target) => conn.submitToAgent(prompt, target),
          copyPrompt: ctx.copyHandoffPrompt,
          targets: ctx.getTargets,
          refreshTargets: () => ctx.refreshTargets(),
          snapshot: () => loadBatch(),
          tools: () => Object.keys(pageTools.PAGE_TOOLS),
          consoleLog: () => consoleRing.slice(),
          netLog: () => netRing.slice(),
          frameworkProps: () => gm.get("wp.frameworkProps", false) === true,
          setFrameworkProps: (on) => {
            gm.set("wp.frameworkProps", !!on);
            ui.els.elSProps.checked = !!on;
            return !!on;
          },
          setDebug: (on) => {
            gm.set(GM_DEBUG, !!on);
            return !!on;
          },
          reinject: ui.reinjectTrigger
        };
        try {
          GM_registerMenuCommand(t("menu.connect"), () => conn.connect());
          GM_registerMenuCommand(t("menu.disconnect"), () => conn.disconnect());
          GM_registerMenuCommand(t("menu.settings"), ctx.openSettings);
          GM_registerMenuCommand(t("menu.disableOrigin"), () => {
            setOriginEnabled(false);
            ui.toast(t("toast.originDisabled", { origin: location.origin }));
          });
          GM_registerMenuCommand(t("menu.revokeAuto"), () => {
            conn.revokeAutoLink();
            ui.toast(t("toast.autoRevoked", { origin: location.origin }));
          });
          GM_registerMenuCommand(t("menu.openPanel"), ctx.togglePanel);
          GM_registerMenuCommand(t("menu.startPick"), () => ctx.setActive(true));
          GM_registerMenuCommand(t("menu.toggleRecord"), () => ctx.toggleRecord());
          let fabMenuItem = null;
          const canReregisterMenu = () => typeof GM_unregisterMenuCommand === "function";
          const refreshFabMenu = () => {
            try {
              if (fabMenuItem !== null) {
                if (!canReregisterMenu()) return;
                GM_unregisterMenuCommand(fabMenuItem);
              }
              fabMenuItem = GM_registerMenuCommand(
                t(ctx.isFabHidden() ? "menu.toggleFab.show" : "menu.toggleFab.hide"),
                () => ctx.toggleFab()
              );
            } catch (e) {
            }
          };
          ctx.refreshFabMenu = refreshFabMenu;
          refreshFabMenu();
          GM_registerMenuCommand(t("menu.reinject"), () => {
            ui.toast(ui.reinjectTrigger() ? t("toast.reinjected") : t("toast.reinjectStuck"));
          });
          GM_registerMenuCommand(t("menu.lang"), () => {
            const lang2 = toggleLang();
            ui.toast(t("toast.langSwitched"));
            debugLog("language set to", lang2);
          });
          GM_registerMenuCommand(t("menu.fabSize"), () => {
            const next = gm.get(GM_FAB_SIZE, "small") === "small" ? "large" : "small";
            gm.set(GM_FAB_SIZE, next);
            ui.els.elFab.classList.toggle("large", next === "large");
            ui.els.elFabStack.classList.toggle("large", next === "large");
            ui.toast(t("toast.fabSize", { size: next }));
          });
        } catch (e) {
        }
      }
    } catch (err) {
      try {
        failSafeNotice(err);
      } catch (e) {
      }
      debugLog("init failed:", err && err.message ? err.message : err);
    }
  }
  function failSafeNotice(err) {
    const msg = String(err && err.message || err || "unknown error");
    const box = document.createElement("div");
    box.setAttribute("data-pi-wp-error", "");
    box.textContent = "pi-xfer web picker failed to start: " + msg;
    Object.assign(box.style, {
      position: "fixed",
      right: "12px",
      bottom: "12px",
      zIndex: "2147483647",
      maxWidth: "380px",
      padding: "10px 12px",
      borderRadius: "8px",
      background: "#1e293b",
      color: "#f8fafc",
      font: "12px/1.5 system-ui, sans-serif"
    });
    (document.body || document.documentElement).appendChild(box);
    setTimeout(() => {
      try {
        box.remove();
      } catch (e) {
      }
    }, 12e3);
  }
})();
