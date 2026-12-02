/**
 * overlay.test.ts — the injected picker script is a string, so it is checked
 * as a string: the contract frame names it must speak, the interaction hooks
 * it must expose — the pick-mode gate, the note card, the fab's right-click and
 * hover fan-out — and never evaluated here (no jsdom): the browser pass is the
 * manual verify skill.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_BROKER_PORT, overlayScript } from "./overlay.ts";

const script = () => overlayScript({ sessionId: "sess-1" });

describe("overlayScript", () => {
  it("speaks the broker wire contract", () => {
    const out = script();
    assert.ok(out.includes("type: 'hello'"));
    assert.ok(out.includes("type: 'targets.list'"));
    assert.ok(out.includes("'targets.result'"));
    assert.ok(out.includes("type: 'annotation.submit'"));
    assert.ok(out.includes("frame.result.handoff_id"));
    assert.ok(out.includes("'delivered ' + handoff"));
    assert.ok(out.includes("namespace: 'local'"));
  });

  it("has no pick mode toggle", () => {
    const out = script();
    assert.equal(out.includes("pick: ON"), false);
    assert.equal(out.includes("pick: OFF"), false);
    assert.equal(out.includes("picking"), false);
  });

  it("starts in browsing mode and enters pick mode from the fab", () => {
    const out = script();
    assert.ok(out.includes("var pickMode = false;"), "the page loads in browsing mode");
    assert.ok(out.includes("function setPickMode(on)"));
    assert.ok(out.includes("document.body.style.cursor = pickMode ? 'crosshair' : '';"));
    const fabClick = /fab\.onclick = function \(\) \{\n([\s\S]*?)\n  \};/.exec(out);
    assert.ok(fabClick, "the fab keeps a click handler");
    assert.ok(fabClick[1]!.includes("setPickMode(!pickMode)"), "a fab click toggles pick mode");
    assert.equal(/setOpen/.test(fabClick[1]!), false, "a fab click no longer opens the panel");
    assert.ok(out.includes("if (fab.dataset.dragged)"), "a drag never enters pick mode");
  });

  it("gates hover previews and entry clicks on pick mode", () => {
    const out = script();
    const hover = /document\.addEventListener\('pointerover', function \(event\) \{\n    if \(!pickMode\) return;[\s\S]*?refreshHover\(event\.target\);/.exec(out);
    assert.ok(hover, "hover previews only run in pick mode");
    const click = /document\.addEventListener\('click', function \(event\) \{\n    if \(!pickMode\) return;[\s\S]*?pickEntry\(entry\);/.exec(out);
    assert.ok(click, "entry clicks only pick in pick mode");
    assert.ok(out.includes("if (!pickMode || !hovered) return;"), "the selection hint is pick-mode only");
  });

  it("floats the mode hint chip while picking and drops it on exit", () => {
    const out = script();
    assert.ok(out.includes("modeHint.id = 'xfs-modehint';"));
    assert.ok(out.includes("pick mode \\u2014 click messages to pick, Esc to exit"));
    assert.ok(out.includes("modeHint.classList.toggle('on', pickMode);"));
    assert.ok(out.includes("'#xfs-modehint{position:fixed;top:16px;left:50%"));
  });

  it("previews on hover and outlines picked entries", () => {
    const out = script();
    assert.ok(out.includes(".xfs-hover{outline:1px dashed #94a3b8"));
    assert.ok(out.includes(".xfs-picked{outline:2px solid #4f8cff"));
    assert.ok(out.includes("'[id^=\"' + ENTRY_PREFIX + '\"]'"));
    assert.ok(out.includes("xfs-hover"));
  });

  it("wears the web-picker palette and defaults the fab to the top-right", () => {
    const out = script();
    assert.ok(out.includes("--wp-accent:#4f8cff"));
    assert.ok(out.includes("--wp-radius:12px"));
    assert.ok(out.includes("--wp-mono:ui-monospace"));
    assert.ok(out.includes("#xfs-fab{position:fixed;top:24px;right:24px"));
    assert.equal(out.includes("#7c3aed"), false, "the purple fab is gone");
  });

  it("keeps the header to title, count and close; target select lives in the send footer", () => {
    const out = script();
    const head = /var panel = document\.createElement\('div'\);[\s\S]*?<div id="xfs-plist">/.exec(out);
    assert.ok(head, "panel markup should be built inline");
    const header = /<div class="xfs-ph" id="xfs-phead">([\s\S]*?)<div id="xfs-plist">/.exec(out);
    assert.ok(header, "panel header should exist");
    assert.ok(header[1]!.includes("<b>session picks</b>"));
    assert.ok(header[1]!.includes('id="xfs-pcount"'));
    assert.ok(header[1]!.includes('id="xfs-pclose"'));
    assert.equal(header[1]!.includes("<select"), false, "no target select in the header");
    assert.equal(header[1]!.includes("clear"), false, "no clear in the header");
    assert.ok(out.includes('<div class="xfs-trow"><span class="xfs-lbl">target</span>'));
    assert.ok(out.includes('<select id="xfs-targets">'));
    assert.ok(out.includes('<button id="xfs-clear">clear</button>'));
    assert.ok(out.includes("instruction (optional)"));
    assert.equal(out.includes('type="search"'), false, "no filter input");
  });

  it("gives every pick its own note textarea written back into the pick", () => {
    const out = script();
    assert.ok(out.includes("note for this message"));
    assert.ok(out.includes("noteBox.className = 'xfs-pnote'"));
    assert.ok(out.includes("picks[i].note = String(box.value || '').trim()"));
    assert.ok(out.includes("note: pick.note || ''"), "the note rides the pick payload");
    assert.ok(out.includes("composePrompt(instruction.value, picks)"), "the global note stays the send-time instruction");
  });

  it("jumps to the picked entry and flashes it", () => {
    const out = script();
    assert.ok(out.includes("function jumpTo(msgId)"));
    assert.ok(out.includes("document.getElementById(ENTRY_PREFIX + msgId)"));
    assert.ok(out.includes("scrollIntoView({ behavior: 'smooth', block: 'center' })"));
    assert.ok(out.includes(".xfs-flash{outline:2px solid #f59e0b"));
    assert.ok(out.includes("target.closest('.xfs-psel')"));
    assert.ok(out.includes("unpick(msgId)"), "each card keeps its own remove");
  });

  it("uses the selection as the excerpt when one is inside the entry", () => {
    const out = script();
    assert.ok(out.includes("sel.anchorNode"));
    assert.ok(out.includes("EXCERPT_MAX = 200"));
    assert.ok(out.includes("xfs-sel-hint"));
  });

  it("toggles picks per msgId instead of only clearing", () => {
    const out = script();
    assert.ok(out.includes("pick.msgId !== msgId"));
    assert.ok(out.includes("pick.msgId === msgId"));
  });

  it("closes the note card, then the panel, then pick mode on Escape", () => {
    const out = script();
    const esc = /if \(event\.key === 'Escape'\) \{([\s\S]*?)\n    \}/.exec(out);
    assert.ok(esc, "Escape is handled");
    const body = esc[1]!;
    assert.ok(body.indexOf("if (noteId)") >= 0, "the note card closes first");
    assert.ok(body.indexOf("if (noteId)") < body.indexOf("if (open)"), "the panel closes second");
    assert.ok(body.indexOf("if (open)") < body.indexOf("if (pickMode)"), "pick mode is the last resort");
    assert.ok(body.includes("setOpen(false)"));
    assert.ok(body.includes("setPickMode(false)"));
  });
  it("closes the panel on Escape and never alerts", () => {
    const out = script();
    assert.ok(out.includes("event.key === 'Escape'"));
    assert.equal(out.includes("alert("), false);
  });

  it("reports an unreachable broker in the status line", () => {
    const out = script();
    assert.ok(out.includes("broker not reachable (is it running?)"));
    assert.ok(out.includes("status = 'sending\\u2026'"));
    assert.ok(out.includes("send.disabled"));
  });

  it("talks to the loopback broker port", () => {
    assert.ok(script().includes(`'ws://127.0.0.1:' + brokerPort + '/ws'`));
    assert.ok(script().includes(`var brokerPort = ${DEFAULT_BROKER_PORT};`));
    assert.ok(overlayScript({ sessionId: "s", brokerPort: 5000 }).includes("var brokerPort = 5000;"));
  });

  it("escapes the sessionId into a JS literal", () => {
    const out = overlayScript({ sessionId: 'a"b</script>' });
    assert.ok(out.includes('var sessionId = "a\\"b\\u003c/script>";'));
    assert.equal(out.split("</script>").length, 2);
  });

  it("opens the panel from the fab's right-click and hover fan-out", () => {
    const out = script();
    assert.ok(out.includes("window.addEventListener('contextmenu', function (event) {"));
    assert.ok(out.includes("if (event.target !== fab && !fab.contains(event.target)) return;"));
    assert.ok(out.includes("setOpen(!open)"), "right-click toggles the panel");
    assert.ok(out.includes("fab.addEventListener('pointerenter', function () { showFanOut(true); });"));
    assert.ok(out.includes("fanOut.id = 'xfs-fanout';"));
    assert.ok(out.includes('\'<button id="xfs-row-panel" type="button">panel</button>\''));
    assert.ok(out.includes('picks <span id="xfs-fanpicks">0</span>'));
    assert.ok(out.includes("function overFanRegion(x, y)"));
    assert.ok(out.includes("showFanOut(false)"), "the fan-out dismisses when the pointer leaves");
    assert.ok(out.includes("fanPicks.textContent = String(picks.length);"), "the picks row reports the count");
    assert.ok(out.includes("setOpen(true)"), "either row opens the panel");
  });

  it("opens a note card on a second click of a picked entry", () => {
    const out = script();
    assert.ok(out.includes("function pickEntry(entry)"));
    assert.ok(out.includes("if (isPicked(entry)) { openNoteCard(msgIdOf(entry)); return; }"));
    assert.ok(out.includes("function openNoteCard(msgId)"));
    assert.ok(out.includes("noteCard.id = 'xfs-note';"));
    assert.ok(out.includes('id="xfs-note-text"'));
    assert.ok(out.includes("noteText.value = pick.note || '';"), "the card shows the pick's note");
    assert.ok(out.includes("pick.note = String(noteText.value || '').trim();"), "the card writes back into the pick");
    assert.ok(out.includes("noteRemove.onclick = function () {"));
    assert.ok(out.includes("if (msgId) unpick(msgId);"), "remove unpicks");
    assert.ok(out.includes("noteClose.onclick = function () { closeNoteCard(); };"));
    assert.ok(out.includes("function placeNoteCard(entry)"), "the card anchors near its entry");
    assert.ok(out.includes("if (noteId && !pickByMsgId(noteId)) closeNoteCard();"), "one card at a time, dropped with its pick");
  });
});
