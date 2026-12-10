// Note panel — batch list rendering, per-item note edit/delete, group note
// sync, batch add/clear, marker badge refresh.
//
// The fab badge is always visible (0 when the batch is empty) — opening the
// panel is how you reach targets / reverse lookup / network / logs, which are
// useful even with no markers collected.

import { loadBatch, saveBatch } from '../storage.js';
import { escapeHtml } from '../dom-utils.js';
import { t } from '../i18n.js';
import { setHTML, clearHTML } from '../tt.js';

export function initPanel(ctx) {
  const { els, toast } = ctx;
  const { elCnt, elPanel, elPlist, elPcount, elPclose, elPMarks } = els;

  let panelOpen = false;

  function refreshCount() {
    const n = loadBatch().length + (ctx.getRecord && ctx.getRecord() ? 1 : 0);
    elCnt.textContent = n;
    elCnt.classList.toggle('zero', n === 0);
    if (panelOpen) renderPanel();
  }
  ctx.refreshCount = refreshCount;
  ctx.getPanelOpen = () => panelOpen;

  // 每次拾取都是独立记录，即使 selector 相同也不覆盖——同一元素重复选、或两个
  // 元素恰好生成同一选择器（历史上出现过）时，各自的 note 都要保留。去重交给了
  // 选择器本身的区分度（cssPath 对同 tag 兄弟强制 nth-of-type）。
  function addPick(rec) {
    const b = loadBatch();
    b.push(rec);
    saveBatch(b);
    toast(t('pick.added', { sel: rec.selector }));
    refreshCount();
  }
  ctx.addPick = addPick;
  function clearBatch() { saveBatch([]); refreshCount(); }
  ctx.clearBatch = clearBatch;

  // 空态自己承载「拾取 / 录制」入口：面板空着的时候，人需要的正是「去采点东西」，
  // 而不是两个和 Bag 挤在表头里的模式按钮。一旦有了标注，入口消失——列表本身就是
  // 下一步该做的事。
  function renderEmptyState() {
    clearHTML(elPlist);
    const box = document.createElement('div');
    box.className = 'emptycta';
    const lead = document.createElement('div');
    lead.className = 'lead';
    lead.textContent = t('panel.empty');
    const row = document.createElement('div');
    row.className = 'row';
    const pick = document.createElement('button');
    pick.className = 'pick';
    pick.textContent = t('panel.pick');
    pick.title = t('panel.pick.title');
    pick.addEventListener('click', () => ctx.setActive(true));   // 拾取模式会自己收起面板
    const rec = document.createElement('button');
    rec.className = 'rec';
    const recording = ctx.recState && ctx.recState.active;
    rec.textContent = recording ? t('recstop') : t('panel.record');
    rec.title = t('panel.record.title');
    rec.addEventListener('click', () => { ctx.toggleRecord(); if (ctx.recState.active) ctx.closePanel(); });
    row.append(pick, rec);
    box.append(lead, row);
    elPlist.appendChild(box);
  }

  function renderPanel() {
    const b = loadBatch();
    const recHtml = ctx.renderRecordSummary ? ctx.renderRecordSummary() : '';
    elPcount.textContent = (b.length || recHtml) ? t('count.items', { n: b.length + (recHtml ? 1 : 0) }) : '';
    if (!b.length && !recHtml) { renderEmptyState(); renderPickMarks(); return; }
    setHTML(elPlist, recHtml + b.map((r, i) =>
      '<div class="item" data-i="' + i + '">' +
        '<div class="psel">' + escapeHtml(r.selector) + '</div>' +
        (r.group ? `<div class="pgroup">${t('group.label', { g: escapeHtml(r.group) })}</div>` : '') +
        (r.source && r.source.file ? '<div class="psrc">⌘ ' + escapeHtml(r.source.component + ' · ' + r.source.file + ':' + r.source.line) + '</div>' : '') +
        (r.textPreview ? '<div class="pprev">' + escapeHtml(r.textPreview) + '</div>' : '') +
        `<textarea placeholder="${t('note.placeholder')}">` + escapeHtml(r.note || '') + '</textarea>' +
        '<div class="prow"><span class="pts">' + new Date(r.ts).toLocaleTimeString() + '</span>' +
        `<button class="del">${t('btn.delete')}</button></div>` +
      '</div>'
    ).join(''));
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
        const score = Math.abs(r.left - rect.x) + Math.abs(r.top - rect.y)
          + Math.abs(r.width - rect.w) + Math.abs(r.height - rect.h);
        if (!best || score < best.score) best = { el, score };
      }
    } catch (e) { /* a cssPath can throw on ragged attribute values */ }
    if (best) return best.el;
    if (!rec.xpath) return null;
    try {
      const found = document.evaluate(rec.xpath, document, null, 9, null);
      return found && found.singleNodeValue ? found.singleNodeValue : null;
    } catch (e) { return null; }
  }
  function renderPickMarks() {
    clearHTML(elPMarks);
    if (!panelOpen) { elPMarks.style.display = 'none'; return; }
    let drawn = false;
    loadBatch().forEach((rec, i) => {
      const el = resolvePick(rec);
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (!r.width && !r.height) return;
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) return;
      const m = document.createElement('div');
      m.className = 'pmark';
      Object.assign(m.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
      const tag = document.createElement('span');
      tag.className = 'pi';
      tag.textContent = String(i + 1);
      m.appendChild(tag);
      elPMarks.appendChild(m);
      drawn = true;
    });
    elPMarks.style.display = drawn ? 'block' : 'none';
  }
  ctx.renderPickMarks = renderPickMarks;
  function schedulePickMarks() {
    if (!panelOpen || markRaf) return;
    markRaf = requestAnimationFrame(() => {
      markRaf = 0;
      renderPickMarks();
    });
  }
  window.addEventListener('scroll', schedulePickMarks, { passive: true, capture: true });
  window.addEventListener('resize', schedulePickMarks, { passive: true, capture: true });

  function openPanel() {
    if (ctx.getBagOpen && ctx.getBagOpen() && ctx.closeBag) ctx.closeBag();  // 一次只留一个浮窗
    panelOpen = true;
    renderPanel();
    elPanel.style.display = 'flex';
    ctx.panelDrag.clamp();
    if (ctx.conn.getState() === 'on') ctx.refreshTargets(); else ctx.renderTargetCombo();
    if (ctx.conn.getState() === 'on') ctx.refreshTargets(); else ctx.renderTargetCombo();
    if (ctx.setFabGuest) ctx.setFabGuest(true);
  }
  function closePanel() {
    panelOpen = false;
    if (markRaf) { cancelAnimationFrame(markRaf); markRaf = 0; }
    ctx.closeDrop(); ctx.closeSendMenu(); elPanel.style.display = 'none';
    if (ctx.setFabGuest) ctx.setFabGuest(false);
    renderPickMarks();
  }
  ctx.closePanel = closePanel;
  function togglePanel() { if (panelOpen) closePanel(); else openPanel(); }
  ctx.togglePanel = togglePanel;
  elPclose.addEventListener('click', closePanel);
  elPlist.addEventListener('change', (e) => {
    const t = e.target;
    if (!t || t.tagName !== 'TEXTAREA') return;
    const item = t.closest('.item');
    if (!item) return;
    const b = loadBatch();
    const i = +item.getAttribute('data-i');
    if (!b[i]) return;
    b[i].note = t.value.trim();
    let synced = 0;
    if (b[i].group) {                    // 组共享一条 note：改任一成员即同步整组
      for (let j = 0; j < b.length; j++) {
        if (j === i || b[j].group !== b[i].group) continue;
        b[j].note = b[i].note;
        synced++;
        const ta = elPlist.querySelector('.item[data-i="' + j + '"] textarea');
        if (ta) ta.value = b[i].note;    // DOM 直改，避免整表重渲染抢焦点
      }
    }
    saveBatch(b);
    toast(t('note.saved') + (synced ? t('note.synced', { n: synced }) : ''));
  });
  elPlist.addEventListener('click', (e) => {
    const recDel = e.target && e.target.closest ? e.target.closest('[data-rec-del]') : null;
    if (recDel) {                                   // record 摘要卡的删除
      if (ctx.clearRecord) ctx.clearRecord();
      renderPanel();
      toast(t('record.deleted'));
      return;
    }
    const del = e.target && e.target.closest ? e.target.closest('.del') : null;
    if (!del) return;
    const item = del.closest('.item');
    if (!item) return;
    const b = loadBatch();
    const i = +item.getAttribute('data-i');
    if (!b[i]) return;
    const sel = b[i].selector;
    b.splice(i, 1);
    saveBatch(b);
    refreshCount();
    renderPanel();
    toast(t('pick.deleted', { sel }));
  });
}
