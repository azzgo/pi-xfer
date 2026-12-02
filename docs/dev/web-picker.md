# Xfer Web Picker userscript — install, verify, troubleshoot
[简体中文](web-picker.zh.md)

`web-picker.user.js` is a Tampermonkey userscript that gives the xfer broker a
page side:

- **Pick / note core** — hover-pick elements, batch notes, per-item delete
  (the old CDP-injected flow, rewritten for the broker).
- **Shift group (v1.5)** — ⇧Enter / ⇧click aggregates elements into a pending
  group (amber dashed marks); Enter opens one shared note for the whole group.
  Members land in the handoff as linked records (optional `group` id field).
- **Send flow** — a prompt (optional — leaving it empty sends a default that
  responds to each pick's note, or explains the element's rendering) plus the
  picked annotations, delivered as an xfer handoff into a local pi session
  (`annotation.submit` → `ack`). ⌘/Ctrl+Enter in the prompt textarea sends.
- **Copy handoff prompt (v1.10)** — the send button is a split button group
  (发送 → + ▾). The ▾ dropdown opens on hover (~120 ms) as well as on click, so
  the two extra actions are visible before the first click; clicking ▾ while it
  is already hover-open pins it instead of closing it. Its
  **复制 handoff prompt** asks the broker to render the exact handoff document
  a submit would deliver (`annotation.compose` → `ack{prompt}` — render only,
  nothing is written or delivered) and copies it to the clipboard. Non-pi
  coding agents that have bash but no xfer can then receive the same handoff:
  paste the prompt and they can call
  `node daemon/broker-main.ts page-tool <target> <op>` for follow-up page
  queries themselves.
- **Page tools (v1.6 + v1.12 write ops)** — agent tool calls arrive as
  `page.request{tool:{op, params}}` frames and run against this page:
  `page.info` · `dom.query` · `dom.html` · `console.logs` · `network.log` ·
  `framework.inspect` · `page.wait` (fixed read ops — no free-form eval, no
  human modal), plus gated write ops `dom.click` · `dom.setValue` (see
  auto-link/authorization below). The result goes back as
  `page.response{ok:true, text:<JSON>}`. Console and network captures are
  always-on ring buffers (200 entries), so the agent sees pre-request
  history too. The v1.2 ask modal was removed.
- **Auto-link (v1.12, whitelist since F1)** — auto-connect is an explicit
  per-origin whitelist: the settings checkbox 「本域名自动连接 broker」 or the
  GM menu sets `wp.autoLink.<origin> === true` in GM storage; only whitelisted
  origins reconnect silently across reloads (HMR full refresh, broker
  restart) with exponential backoff (1s/4s/16s→60s). A manual connect serves
  the current page load only and no longer authorizes anything; a manual
  disconnect only pauses auto-link for the current page load. A companion per-origin checkbox
  「允许 agent 操作本页」 (`wp.writeOps.<origin>`) enables the write ops —
  `dom.click` (pointer/mouse sequence + native click), `dom.setValue`
  (native setter + input/change so React controlled inputs update) and the
  read `page.wait`. Write ops without authorization answer
  `page.response{ok:false, error:"denied_op: ..."}`.
- **Source & build** — since v1.12 the userscript is built from
  `web-picker.src/` (esbuild, `npm run build` in this directory); the built
  `web-picker.user.js` is committed so the raw-URL install flow is unchanged.
  Protocol constants come from the shared `wire.ts` (also imported by
  `broker-main.ts`), so the two ends cannot drift. The hello tab id is
  persisted per page (`pi.wp.tabId` in sessionStorage) so the broker routes
  follow-up `page.request`s back to the SAME tab across reloads. Routing is
  always explicit (ADR-0022): page-tool requires `--tab <tabId>` (HTTP body
  `tabId`), misses answer `missing_tab` (no tabId given) /
  `tab_unreachable` (page closed) — the previous latest-tab guess and the
  broadcast fallback are gone. Agents stop and ask the human on
  `tab_unreachable`; only connection-layer `timeout`s are retryable.

Wire protocol: **v0, localhost-trust (no token)**. Every frame carries
`{v, type}`; every request gets exactly one reply. The userscript builds all
frames through a single `PROTOCOL` section — the broker mirrors it (frame
shapes below match `mock-broker.mjs`, `.pi/wayfinder/prototypes/`).

| Direction | Frame | Shape |
|-----------|-------|-------|
| page → broker | `annotation.submit` | `{id, page, picks, prompt, target:{namespace:"local", name}}` → `ack{result:{handoff_id, doc, routedTabId?}}`（ADR-0022：broker 从 `hello` 登记的那条连接取 tabId，写进 doc 的 `## Page` 节与每条 page-tool 命令里的 `--tab`，ack 的 `routedTabId` 是同一事实的副本） |
| page → broker | `annotation.compose` | `{id, page, picks, prompt, target?}` → `ack{result:{prompt:<handoff doc>}}`（只渲染，不落盘不投递） |
| page → broker | `annotation.stage` | `{id, pick, page:{tabId, origin, url, title, ts}}` → `ack{result:{id, count}}`（入袋；broker 分配 id，不去重） |
| page → broker | `bag.list` | `{id}` → `ack{result:{items:[StagedMarker]}}`（全量快照，重连重建的唯一来源） |
| page → broker | `bag.submit` | `{id, prompt, target:{name}}` → `ack{result:{handoff_id, doc}}`；渲染为每页一节的 handoff（节头带 tabId/url/title），发送即清袋，失败保袋 |
| page → broker | `bag.unstage` | `{id, entryId}` → `ack{result:{id, count}}`（按 broker 分配的条目 id 删除一条暂存；id 不存在 → `invalid_payload`，抽屉据此重新拉取而不是静默成功） |
| page → broker | `targets.list` | `{id}` |
| broker → page | `page.request` | `{id, handoff_id, from, tool:{op, params?}, timeoutMs}` — ADR-0022：定向到显式 tabId，无广播 |
| page → broker | `page.response` | `{id, ok:true, text}` / `{id, ok:false, error}` |

---

## Record mode (v1.13)

Pick markers capture *where*; Record mode captures *when*. The user reproduces
the problem by hand; the picker records the timeline and scene data as one
submit. No replay step — the human operation IS the evidence (rationale:
ADR 0007).

- **Usage** — fab menu 「开始/停止录制」 or `__PI_WP_API__.record()`
  enters record mode and starts immediately (the banner is the start marker).
  A banner at the bottom shows ● REC · N events with 停止/丢弃 buttons; operate
  the page freely, then 停止 → the record appears as a summary card at the top
  of the note panel (per-event preview, 删除 to discard) and rides the next
  发送 / 复制 handoff prompt. A record is one-shot: it clears after a
  successful send and a new recording replaces an unsent one.
- **Captured events** (listeners attached only while recording): `click`
  (selector + text snippet), `input` (final field value — debounce to 1s
  silence or `change`; `type=password` masked as `***`, no heuristic masking
  of other fields — the panel summary is the review point), SPA route changes
  (500ms href poll — pushState fires nothing), `submit`, bare `Enter`
  (not in textareas). Events carry `seq` + millisecond offset `t`, and a
  `ref` pointing at the matching pick (1-based) when a submitted pick shares
  the selector. Hard cap: 50 events.
- **Wire** — no new frame: `annotation.submit`/`.compose` gain an optional
  `record` field `{id, start, end, url0, url1, events[], console[], net[]}`.
  The broker validates the structural minimum (`parseRecord` in
  `broker-main.ts`) and renders it as the handoff doc's "Operation timeline"
  section (scene slices capped at 40 lines each).
- **SSE / long-poll (v1.13 netRing change)** — netRing used to record only
  *completed* requests, so never-ending responses were invisible. It is now
  pending-first: a record is pushed when the request starts and mutated in
  place on completion (ordering by start time). A fetch whose response is
  `content-type: text/event-stream` stays `pending:true, kind:'sse'`;
  `EventSource` wrappers add a `msgs` counter; long-poll XHR is pushed on
  send and completed on loadend. The timeline shows a brief mark
  (`GET /api/events → pending sse msgs=37`); the agent digs deeper via
  `page-tool network.log '{"urlFilter":…}'` — the pending entry is what
  makes that reverse query possible.
- **SSE content capture (v1.14)** — metadata is no longer all the agent gets:
  fetch responses with `content-type: text/event-stream` are cloned (the page
  keeps the original untouched) and the clone is pumped by a background SSE
  frame parser; `EventSource` wrappers record `message` events plus named
  events (`event: <type>`, via a wrapped `addEventListener`). Storage is
  bounded and SSE-only: per stream the last 50 events, each tail-capped at
  8KB, under a global 1MB budget — when the budget is exceeded the oldest
  stream buffers are evicted, and a stream's buffer dies with its netRing
  record. An evicted stream's record stays visible with
  `sse:{captured:false}` (metadata `msgs`/`chars` survive) so the agent can
  tell “content was dropped” from “no stream”. Reverse-query content with the
  new read op:
  `page-tool network.sse '{"urlFilter":"/api/chat","lastN":3,"eventLast":20,"maxCharsPerEvent":2000}'`
  → `{total, returned, streams:[{stream, url, method, status, pending, msgs,
  chars, captured, events:[{ts, type, id?, data}]}]}` (events are the most
  recent `eventLast`, data tail-sliced to `maxCharsPerEvent` so the reply
  stays inside the broker frame budget). `network.log` entries for SSE carry
  the matching `sse:{stream, msgs, chars, captured}` summary as the index.
- **Surviving full page loads** — record state is mirrored to
  `sessionStorage` (`pi.wp.rec`) after every event and restored on
  reinjection (same precedent as `pi.wp.tabId`); a URL change becomes a
  `nav` event in the same record. Cross-origin navigation deliberately
  breaks the record (sessionStorage is per-origin) — unsupported; needs
  broker-side staging if it ever matters.

---

## Install (Tampermonkey)

**Easiest** — open the raw URL in a browser with Tampermonkey enabled; the
`.user.js` suffix triggers the install prompt automatically:

<https://raw.githubusercontent.com/azzgo/pi-xfer/main/dist/web-picker.user.js>

Manual: open Tampermonkey → Dashboard → **+** (Create a new script), replace
the editor content with the **entire contents of `web-picker.user.js`**, save
(Ctrl/Cmd+S). Then reload any page — a round fab appears near the bottom-right
corner.

> Renamed from "PI Web Picker" (v1.5): name change = new script entry in
> Tampermonkey. Delete the old one after installing; its GM storage (broker
> URL, last target) resets once because storage is scoped per script.

| Shortcut | Action |
|----------|--------|
| ⇧⌥P | show / hide the trigger (collapses to a semi-transparent dot; remembered per domain) |
| ⇧Enter / ⇧click (pick mode) | add / remove the highlighted element to the pending group |
| Enter (with a pending group) | open the group note card → one shared note for all members |
| Enter (no pending group) | pin the highlighted element for a solo note, as before |
| ⌘/Ctrl+Enter (prompt textarea) | send the batch (same as clicking 发送 →) |

The fab's top-left dot is the broker status: grey = off, amber = connecting,
green = connected. Its bottom-right badge is the marker count (picks + record);
it stays visible as a muted `0` with nothing collected.

The fab itself has exactly one action: click it to start picking. The other two
actions live in a hover fan-out above it — **Picks** opens the note panel (that
is the way to reach targets / reverse lookup / network / logs even when you have
no marker to annotate) and **Record** starts/stops recording. The badge is a
read-out, not a second hit target: an icon and a badge sharing one visual
body made the click result a guess. A right-click on the fab is the shortcut to
that same panel: no hover, no second click (the page's own context menu is
suppressed while the pointer is on the fab).

**⇧⌥P** hides the trigger: it snaps to the nearest vertical screen edge
(keeping its current y) and collapses to a ~10px semi-transparent dot, and
hovering that dot restores the full control at the edge position. The snap is a
purely visual state: the saved per-tab position keeps belonging to the shown
state, so un-hiding does not restore the pre-hide spot — the trigger reappears
at the current pointer position (+12px offset) when one is known, otherwise at
the edge. The hidden flag is remembered per origin (`wp.fabHidden.<origin>` in
GM storage) while the position stays per-tab (`sessionStorage`). The same
toggle is in the Tampermonkey menu, whose label follows the current state —
`⇧⌥P` is also the recovery path when there is no pointer handy.

On a reload the trigger returns to the saved per-tab position (or, if hidden,
reappears collapsed at the edge). With no saved position (first visit in that
tab) it waits for the first pointer move and appears next to the cursor — kept
`visibility:hidden` until then, and falling
back to the bottom-right corner after ~400 ms so it can never stay invisible.

When the note panel is empty it carries its own two entries (**⌖ Pick elements**
and **● Record actions**) in place of the list. They disappear as soon as the
panel has something in it — with picks on screen, the list *is* the next step,
and a row of mode buttons next to **Bag ▾** in the header only muddled which
row meant what.

While the panel is open every pick's stored `selector` (with the `xpath` as a
fallback) is resolved and outlined in blue, numbered like its panel row — the
amber group marks stay a pick-mode thing. The overlay is read-only (no page DOM
or CSS mutation, no storage): it recomputes rects on scroll / resize in a
rAF-throttled pass, draws only in-viewport items, and silently skips a pick
whose element cannot be resolved (a closed modal, a collapsed section) without
touching its panel row. A selector can of course resolve to a different element
after the page mutates; the overlay only reports what the page currently shows.

> The script only ever talks to `127.0.0.1` (`@connect` header). Nothing is
> sent anywhere until you explicitly connect the broker and click 发送.

## CDP injection (no Tampermonkey)

`/xfer view picker <url>` injects the SAME committed userscript into a tab of
the browser the **chrome-devtools MCP server**
(<https://github.com/ChromeDevTools/chrome-devtools-mcp>) drives — for pages you
would rather not hand to a userscript manager at all:

```bash
/xfer view picker https://example.com/app
```

This command launches no browser and speaks no MCP protocol. It reuses the
browser the MCP server already owns, through that browser's CDP HTTP endpoint,
and it learns the endpoint from the server's own configuration:

- **Requirement** — the chrome-devtools MCP server must be running. It may drive
  a browser someone else started (add `--browser-url` to its args in
  `.pi/mcp.json`) or launch its own — the default mode is supported too.

```json
{ "mcpServers": { "chrome-devtools": { "command": "npx", "args": ["-y", "chrome-devtools-mcp@latest", "--browser-url", "http://127.0.0.1:9222"] } } }
```

- **Endpoint lookup** — the server's `--browser-url` wins; otherwise
  `XFER_CDP_ENDPOINT` is used. With neither, the command reads
  `<userDataDir>/DevToolsActivePort`, the file Chrome writes in the MCP server's
  DEFAULT mode, where the server launches Chrome lazily on its first tool call.
  `<userDataDir>` is the entry's `--userDataDir` (`--user-data-dir`) when
  present, else `$HOME/.cache/chrome-devtools-mcp/chrome-profile` — with a
  `-<channel>` suffix for a non-stable `--channel`, and only when that directory
  actually exists. If the file is not there yet, it refuses and asks for one
  chrome-devtools MCP tool call (or `--browser-url` / `XFER_CDP_ENDPOINT`).
  `--mcp-config <path>` points the command at a different config file. It never
  starts a Chrome of its own.
- **Profile** — whatever browser the MCP server drives. This command never
  creates or seeds a profile, so login state and the debugging port belong to
  the MCP server; switching profiles is a change there, not here.
- **Tab** — the tab already showing the URL is reused; otherwise one is opened
  through the browser's own CDP endpoint. A tab that is already open stays
  open: closing it belongs to whoever owns the browser.
- **Injection** — a GM shim stands in for Tampermonkey (`GM_getValue` /
  `GM_setValue` over `localStorage` under `xfer.gm.*`, plus `GM_addStyle`,
  `GM_setClipboard`, menu commands collected into an array, `unsafeWindow`),
  then the userscript body (`// ==UserScript==` header stripped) runs on every
  navigation of that tab, ending with `window.__xferPickerInjected = true` —
  the flag the command waits for before it reports success.
- **Authorisation** — auto-link is pre-seeded for the target origin only
  (`wp.autoLink.<origin>`); write ops stay OFF, because a command line cannot
  consent to an agent clicking around your page. Tick 「允许 agent 操作本页」 in
  the picker's settings when you want them.
- **Broker** — `/xfer broker start` must already be up; the command refuses
  without it, and seeds `wp.brokerUrl` with this broker's actual port, so an
  ephemeral-port fallback still works.

## Start the broker

```bash
/xfer broker start     # daemon on ws://127.0.0.1:4719/ws — survives session exit
/xfer broker status    # alive? how many tabs are connected
/xfer broker logs      # recent daemon output
/xfer broker stop      # pid ladder (SIGTERM → ~2s → SIGKILL)
```

State lives in `~/.pi/xfer/broker.{pid,json}` + `broker.log`. Starting when one
is already running (pid alive) reports "already running" and exits 0. If the
configured port is held by a *foreign* program (no live broker pid), the daemon
warns and falls back to an ephemeral port — `/xfer broker start` toasts the
actual port, and it is always recorded in `broker.json`.

Until the `/xfer broker` command group is wired you can run the daemon
directly: `node pi/agent/extensions/xfer/daemon/broker-main.ts`. Page-tool calls go
through the same daemon (HTTP `/page-tool` + CLI `page-tool`), so no separate
oracle is needed.

## Verify

1. **Connect** — grey dot → 连接设置… → confirm `ws://127.0.0.1:4719` →
   保存并连接. The dot turns green ("broker 已连接").
2. **Pick** — click the fab, hover elements, press Enter to note a pick; leave
   pick mode (Esc) and open the panel from the fab's hover fan-out to edit / delete notes.
3. **Send** — pick a few elements, write a prompt (or leave it empty: the agent
   gets a default instruction to respond to each pick's note / explain its
   rendering), choose the target session in the dropdown (⟳ refreshes), 发送 →
   the toast shows the `handoff_id` and the target session receives a
   `📨 [Xfer from web-picker]` handoff.
4. **Page-tool round trip** — with the tab connected, from any shell:
   `node pi/agent/extensions/xfer/daemon/broker-main.ts page-tool <session-name> page.info --tab <tabId>`
   → the broker prints the result JSON (`url`, `title`, `viewport`, …). Try
   `dom.query '{"selector":"a","maxCount":3}'` or `console.logs`. The broker log
   shows `[page.request r… ] → tab <id>: …` and `[page.response r…] ok=true`.
   A timeout (default 30s, `--timeout-ms` override) or no connected tabs exits 1
   with the error on stderr.

## The receiving agent's view

The handoff carries a follow-up channel: the broker's `page-tool` CLI queries
the page the handoff came from.

```bash
node dist/broker.cjs page-tool --help   # the op table
node dist/broker.cjs --help             # the broker's two modes
```

Ops: `page.info` · `dom.query` · `dom.html` · `console.logs` · `network.log` ·
`framework.inspect` · `page.wait` (read) · `dom.click` · `dom.setValue`
(write, needs page-write authorization).

Use `page-tool` for that page; don't open a browser for it. `--tab` is
mandatory (ADR-0022) — the tabId is in the doc's `## Page` section.


### Write-op reliability (v1.16)

`dom.click` refuses instead of pretending: disabled or invisible targets error
before dispatch; after `scrollIntoView` the click point is hit-tested via
`elementFromPoint` and an overlaying element (modal, sticky header) is reported
as `blocked by <tag>` instead of receiving a phantom click. `params.expect:
{selector, present?}` adds a single-shot post-click verification — when the
expected node is not in the wanted state the op answers with
`expect failed … the click likely had no effect` rather than `clicked:true`.

`page.wait` gains `state` (`visible` default / `hidden` / `attached`) and
`timeoutMs` + `pollMs` (page-side polling, 30 s / 2 s caps). `timeoutMs` unset
keeps the single-shot semantics; a timed-out wait answers `satisfied:false`
(ok=true, never an error masquerade). While waiting, the response is delayed —
keep `timeoutMs` well under the broker's 30 s page-tool budget.

Known limits, by design (userscript, not CDP): synthetic events are
`isTrusted:false`, so trusted-event-only sites are out of scope; shadow DOM and
cross-iframe targets are unreachable — a `dom.click` selector that misses
reports whether a matching node exists inside a shadow root, so the agent can
escalate to a human instead of retrying.

## Site compatibility (v1.15)

Real sites fight userscripts in two specific ways; both are handled, and the picker
tells you which one you are looking at.

**Trusted Types sites** (YouTube serves `require-trusted-types-for 'script'`).
Every markup write goes through `web-picker.src/tt.js`: a `trustedTypes`
policy is created when the API exists, and plain assignment is the fallback when
it does not. A site that used to swallow the whole userscript now gets the full
UI. If injection ever fails anyway, a small notice is rendered outside the shadow
DOM with the error text — a silent userscript is the hardest failure to report.

**CSP `connect-src` sites** (npmjs.com allows `'self'` only, so
`ws://127.0.0.1:4719` is refused). The refusal is peculiar: the WebSocket
constructs fine, fires `onerror`, and **never** closes. The connection now
listens for `securitypolicyviolation` while a connect is pending and, when the
blocked URL is our broker socket, enters a terminal **blocked** state:

- the status dot and the status row turn red and say so in plain words
  ("blocked by site policy"), which is not the same as "broker not running";
- auto-reconnect stops — retrying cannot succeed on that page — and the toast
  explains why instead of failing silently;
- the **send button is hidden** and a short **⧉ Copy** button takes its place:
  it composes the same document locally in the tab (picks, recorded timeline,
  console/network slices) and copies it, with no broker round-trip.

The verdict is detected **without any click**: on load, an origin that was never
linked gets one silent probe socket. If the policy refuses it, the blocked badge
appears immediately and the verdict is remembered per origin
(`wp.policyBlocked.<origin>`) — later visits on that site open no socket at all.
A successful connect clears the memory. The probe is silent by design: the badge
is the message, and a plain "broker down" failure leaves the page exactly as it
was (no toast, no backoff — that stays reserved for authorized origins).

That offline document deliberately has **no "Follow-up channel" section** — the
reverse query channel needs the broker connection that this page forbids. Save
the copied text and open it in an agent session.

Nothing here tries to bypass a site's policy; the picker adapts to it.

## Troubleshooting

| Symptom | Cause / fix |
|---------|-------------|
| Connect fails, dot stays grey | Broker not running — `/xfer broker start`; or the URL in 连接设置 is wrong. Health check: `curl http://127.0.0.1:<port>/status`（端口以 `/xfer broker status` 为准，fallback 后不是 4719）. |
| Port 4719 occupied by another program | The daemon falls back to an ephemeral port and warns: the start toast / `/xfer broker status` / `broker.json` show the real port — set that URL in 连接设置 (the failure toast links there). For a stable address either free the port or pin a custom one once and for all: `/xfer broker start --port N`（0 = 临时端口）. `pid` alive in broker.pid means it's our own broker → "already running", no fallback — and the pid (not the port) decides, so a live broker is never duplicated no matter what port you pass. |
| Dropdown shows （无活跃 local session） | No listening session: targets come from `~/.pi/xfer/*.sock`. Start a pi session with xfer loaded (its `.sock` appears), then ⟳. Not connected at all → the dropdown shows （未连接 broker） instead. |
| https page won't connect | ws to `127.0.0.1` is loopback-exempt from mixed-content blocking in Chromium, and Tampermonkey's `@connect 127.0.0.1` covers the request — https pages normally work. If a page still refuses, trial on a non-https page or double-check the URL is exactly `ws://127.0.0.1:4719` (not `wss://`, not `http://`). |
| After a broker restart the dot stays grey | Origins linked once reconnect automatically (v1.12 auto-link, exponential backoff). A fresh origin stays manual: click the status row / Tampermonkey menu → 连接, or re-save 连接设置 — one success authorizes the origin. If it never reconnects, auto-link may be revoked: check 连接设置 → 「本域名自动连接 broker」. |
| Fab disappears after SPA navigation / HMR | The page wiped the script's shadow host. v1.8 auto re-attaches it (mutation observer); Tampermonkey menu → **重新注入 trigger** or `__PI_WP_API__.reinject()` forces it back manually. |

> Page-tool handlers are JSON-safe-capped (depth, string and array limits) so
> a single call can never throw against the 1MB broker frame budget.
> `framework.inspect` only attaches component props/state when opted in via
> 连接设置 checkbox or `__PI_WP_API__.setFrameworkProps(true)`. The write ops
> (`dom.click` / `dom.setValue`) additionally refuse targets inside the
> picker's own overlay host, and only run when the origin has page-write
> authorization (连接设置 → 「允许 agent 操作本页」).

---

## Staging bag (cross-page staging)

The note panel sends *this page's* picks. The staging bag is the second,
explicit path: while the broker link is up, ▾ → 「暂存到 broker」 moves the
page's picks into a broker-held bag with full Provenance (tabId, origin, url,
title, time — glossary: **Bag**, **Staged marker**, **Provenance**). Do it on
several pages, then send the whole bag from any of them.

- **Entry & drawer** — the panel header shows 「暂存袋 ▾」 only while
  connected (the bag is broker state; an offline entry would be a lie).
  The drawer lists the bag grouped by page (url+title accordion, each page
  header carrying its tabId) with its own prompt textarea, target combo and
  发送整袋 button. The two floaters never share the screen: opening the bag
  closes the note panel and the drawer takes over its slot, and opening the
  panel closes the drawer. The target row carries a ⟳ — the same spot the note
  panel puts it — that re-reads the bag from the broker (plus the target list):
  another page may have staged something since this snapshot. A successful
  发送整袋 closes the drawer, the same way a successful send closes the note
  panel: the panel is a way to look at things, not a place to sit after the
  handoff is gone.
- **Lifecycle** — one default bag, in memory only (lost on broker restart;
  every entry carries provenance, restaging is cheap). `bag.submit` consumes
  the bag: it clears on success and is kept on failure (retry the submit).
  No dedup: staging the same element twice creates two entries.
- **Doc shape** — `bag.submit` renders one handoff with a `## Page:` section
  per page (url/origin/tabId header, that page's picks inside), plus a
  Routing note telling the agent to take `--tab` per section and to stop and
  ask the human on `tab_unreachable` (skills/xfer has the full rule).
- **Deleting** — each row's 「删除」 sends `bag.unstage` with the broker's entry
  id; the Bag is broker state, so a local-only removal would leave the drawer
  diverged from what `bag.submit` actually sends. Notes stay read-only at
  staging time (broker-owned), and Copy-prompt only ever covers the local
  page's picks, never the bag.
