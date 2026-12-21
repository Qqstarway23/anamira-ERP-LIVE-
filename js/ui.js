// Small UI kit: toasts, modals, forms, tables, badges. Everything renders through html`` (auto-escaped).
import { html, raw, mount, $, $$, icon, esc, money, fmtDate, fmtDateTime, localInput, fromLocalInput, dateInput, num } from './util.js';
import { t } from './i18n.js';

// ── Toasts ───────────────────────────────────────────────────────────────────
export function toast(msg, kind = 'ok') {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast toast-${kind}`;
  el.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  mount(el, html`${icon(kind === 'err' ? 'triangle-alert' : 'circle-check')}<span>${msg}</span>`);
  box.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 300); }, kind === 'err' ? 6000 : 3000);
}

// ── Modal ────────────────────────────────────────────────────────────────────
let lastFocus = null;
export function openModal({ title, body, wide = false, onMount }) {
  closeModal();
  lastFocus = document.activeElement;
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap';
  wrap.id = 'modal';
  mount(wrap, html`<div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <header><h2 id="modal-title">${title}</h2><button class="icon-btn" data-close aria-label="${t('Close')}">${icon('x')}</button></header>
    <div class="modal-body">${body}</div></div>`);
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeModal(); });
  wrap.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeModal(); });
  document.body.append(wrap);
  document.body.classList.add('no-scroll');
  onMount?.(wrap);
  setTimeout(() => $('input:not([type=hidden]),select,textarea,button.btn', wrap.querySelector('.modal-body'))?.focus(), 30);
  return wrap;
}
export function closeModal() {
  $('#modal')?.remove();
  document.body.classList.remove('no-scroll');
  lastFocus?.focus?.();
}
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#modal')) closeModal(); });

export function confirmBox(message, { okText = t('Confirm'), danger = false } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; closeModal(); resolve(v); } };
    const w = openModal({
      title: t('Are you sure?'),
      body: html`<p class="muted">${message}</p><div class="form-actions">
        <button class="btn ghost" data-no>${t('Cancel')}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-yes>${okText}</button></div>`,
    });
    w.addEventListener('click', (e) => { if (e.target.closest('[data-yes]')) finish(true); else if (e.target.closest('[data-no],[data-close]')) finish(false); });
    new MutationObserver((_, obs) => { if (!document.body.contains(w)) { obs.disconnect(); finish(false); } }).observe(document.body, { childList: true });
  });
}

// ── Forms ────────────────────────────────────────────────────────────────────
// v3.16: pickers you can type in (ctx.search or f.search) and dates typed and shown as DD-MM-YYYY (ctx.dmy or f.dmy).
// v3.24: every date box of a form is DD-MM-YYYY unless a field or form says dmy: false. The browser's own date box
// follows the computer's language (MM/DD/YYYY on a US computer), so 11-10 was saved as 10 November instead of 11 October.
const combo = (f, ctx) => ((f.search ?? ctx.search) ? raw(' data-combo') : '');
// "2026-12-14" ⇄ "14-12-2026". parseDmy accepts 1 or 2 digit day and month, and - / . or space between them.
export const toDmy = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; };
export function parseDmy(s) {
  const m = /^\s*(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{4})\s*$/.exec(String(s || '')); if (!m) return null;
  const d = +m[1]; const mo = +m[2]; const y = +m[3];
  if (y < 2000 || y > 2099) return null; // v3.24: years such as 0026, 12026 or 22026 were saved by typing slips
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
export const dmyInput = (id, key, iso, req = '') => html`<div class="dmy"><input type="text" id="${id}" name="${key}" value="${toDmy(iso)}" placeholder="DD-MM-YYYY" inputmode="numeric"
    maxlength="10" autocomplete="off" data-dmy${req}><button type="button" class="icon-btn" data-dmy-pick title="${t('Pick a date')}" aria-label="${t('Pick a date')}">${icon('calendar')}</button>
  <input type="date" class="dmy-native" tabindex="-1" aria-hidden="true" value="${iso}"></div>`;

// Wire the DD-MM-YYYY boxes of a form: check what is typed, and let the calendar button fill the box.
export function wireDmy(root) {
  root.querySelectorAll('input[data-dmy]').forEach((inp) => {
    if (inp.dataset.dmyReady) return; inp.dataset.dmyReady = '1';
    const box = inp.closest('.dmy'); const nat = box.querySelector('.dmy-native');
    const check = () => {
      const v = inp.value.trim();
      inp.setCustomValidity(!v || parseDmy(v) ? '' : t('Type the date as DD-MM-YYYY, for example 14-12-2026 (year 2000 to 2099).'));
    };
    inp.addEventListener('input', check);
    inp.addEventListener('blur', () => { const iso = parseDmy(inp.value); if (iso) inp.value = toDmy(iso); check(); });
    box.querySelector('[data-dmy-pick]').addEventListener('click', () => {
      if (inp.disabled) return;
      nat.value = parseDmy(inp.value) || '';
      try { nat.showPicker(); } catch { nat.focus(); nat.click(); }
    });
    nat.addEventListener('change', () => {
      if (!nat.value) return;
      inp.value = toDmy(nat.value); check();
      inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true }));
    });
    check();
  });
}

// A select you can type in: the select stays in the page (it keeps its id, name, value and change events, so the
// code around it does not change); a text box over it filters the options as you type (every word must match, in
// any order). Click the box, or press ↓, for the whole list. v3.34: every select in the app gets one automatically
// (see autoCombos below); add data-nocombo to a select to keep the plain browser dropdown.
const selectValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
const selectIndex = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
let comboSeq = 0;
export function comboSelect(sel) {
  if (sel.dataset.comboReady || sel.multiple || sel.size > 1 || sel.hasAttribute('data-nocombo')) return null;
  sel.dataset.comboReady = '1';
  const hadFocus = document.activeElement === sel;
  const wrap = document.createElement('div'); wrap.className = 'combo';
  const inp = document.createElement('input');
  inp.type = 'text'; inp.autocomplete = 'off'; inp.spellcheck = false;
  inp.setAttribute('role', 'combobox'); inp.setAttribute('aria-autocomplete', 'list'); inp.setAttribute('aria-expanded', 'false');
  inp.id = `${sel.id || 'combo'}-q${++comboSeq}`;
  // a <label for="…"> that pointed at the select now points at the box; a label around the select finds it by itself
  if (sel.id) document.querySelectorAll(`label[for="${CSS.escape(sel.id)}"]`).forEach((l) => { l.htmlFor = inp.id; });
  const aria = sel.getAttribute('aria-label'); if (aria) inp.setAttribute('aria-label', aria);
  if (sel.title) inp.title = sel.title;
  sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  if (sel.required) { inp.required = true; sel.required = false; }
  const list = document.createElement('ul'); list.className = 'combo-list'; list.setAttribute('role', 'listbox'); list.id = `${inp.id}-opts`; list.hidden = true;
  inp.setAttribute('aria-controls', list.id);
  sel.before(wrap); wrap.append(inp, list, sel);
  let items = []; let at = -1;
  // the "nothing picked" option: a filter's "All customers" is shown and can be picked; a form's "—" is not
  const blank = () => [...sel.options].find((o) => o.value === '');
  const blankText = () => { const b = blank(); const s = b ? b.textContent.trim() : ''; return s && s !== '—' && s !== '-' ? s : ''; };
  const label = () => { const o = sel.options[selectIndex.get.call(sel)]; return o && o.value !== '' ? o.textContent.trim() : ''; };
  const show = () => {
    inp.value = label();
    inp.placeholder = blankText() || t('Type to search…');
    inp.className = `combo-input ${sel.className}`.trim();
  };
  const place = () => {
    // fixed, so a table or modal that scrolls does not cut the list off
    const r = inp.getBoundingClientRect(); const below = window.innerHeight - r.bottom; const h = Math.min(list.scrollHeight || 240, 240);
    list.style.left = `${Math.round(r.left)}px`; list.style.minWidth = `${Math.round(r.width)}px`;
    list.style.maxWidth = `${Math.max(Math.round(r.width), Math.min(420, window.innerWidth - r.left - 8))}px`;
    if (below < h + 8 && r.top > below) { list.style.top = ''; list.style.bottom = `${Math.round(window.innerHeight - r.top + 4)}px`; }
    else { list.style.bottom = ''; list.style.top = `${Math.round(r.bottom + 4)}px`; }
  };
  const onScroll = (e) => { if (!list.contains(e.target)) place(); };
  const close = () => {
    list.hidden = true; inp.setAttribute('aria-expanded', 'false'); at = -1;
    window.removeEventListener('scroll', onScroll, true); window.removeEventListener('resize', place);
  };
  const draw = (q) => {
    const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
    items = [...sel.options].filter((o) => !o.disabled && !o.hidden && (o.value !== '' ? words.every((w) => o.textContent.toLowerCase().includes(w)) : !words.length && blankText()));
    items = items.slice(0, 300);
    if (at >= items.length) at = items.length - 1;
    const cur = sel.value;
    list.innerHTML = items.length ? items.map((o, i) => `<li role="option" id="${esc(list.id)}-${i}" data-i="${i}" class="${i === at ? 'on' : ''}${o.value === cur ? ' sel' : ''}${o.value === '' ? ' all' : ''}" aria-selected="${o.value === cur}">${esc(o.textContent.trim())}</li>`).join('')
      : `<li class="none">${esc(t('No match'))}</li>`;
    if (list.hidden) { window.addEventListener('scroll', onScroll, true); window.addEventListener('resize', place); }
    list.hidden = false; inp.setAttribute('aria-expanded', 'true'); place();
    if (at >= 0) { inp.setAttribute('aria-activedescendant', `${list.id}-${at}`); list.children[at]?.scrollIntoView({ block: 'nearest' }); } else inp.removeAttribute('aria-activedescendant');
  };
  const pick = (o) => {
    const v = o ? o.value : '';
    const changed = sel.value !== v; sel.value = v; show(); close();
    if (changed) { sel.dispatchEvent(new Event('input', { bubbles: true })); sel.dispatchEvent(new Event('change', { bubbles: true })); }
  };
  const query = () => (inp.value === label() ? '' : inp.value);
  inp.addEventListener('focus', () => inp.select());
  inp.addEventListener('click', () => { if (list.hidden) draw(''); else close(); });
  // the box's own typing events stay here: the page listens to the select, not to this box
  inp.addEventListener('input', (e) => { e.stopPropagation(); at = 0; draw(inp.value); });
  inp.addEventListener('change', (e) => e.stopPropagation());
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (list.hidden) draw(query());
      at = Math.max(0, Math.min(items.length - 1, at + (e.key === 'ArrowDown' ? 1 : -1))); draw(query());
    } else if (e.key === 'Enter' && !list.hidden) {
      e.preventDefault(); if (items[at] || items.length === 1) pick(items[at] || items[0]);
    } else if (e.key === 'Escape' && !list.hidden) { e.stopPropagation(); e.preventDefault(); show(); close(); }
    else if (e.key === 'Tab' && !list.hidden && query().trim()) { if (items[at] || items.length === 1) pick(items[at] || items[0]); }
  });
  // mousedown, not click: picking must happen before the box loses focus
  list.addEventListener('mousedown', (e) => { e.preventDefault(); const li = e.target.closest('li[data-i]'); if (li) pick(items[+li.dataset.i]); });
  inp.addEventListener('blur', () => {
    const typed = inp.value.trim();
    if (!typed) { if (sel.value !== '' && blank()) pick(null); else { show(); close(); } return; }
    if (typed !== label()) {
      const words = typed.toLowerCase().split(/\s+/);
      const hits = [...sel.options].filter((o) => o.value !== '' && !o.disabled && !o.hidden && words.every((w) => o.textContent.toLowerCase().includes(w)));
      if (hits.length === 1) { pick(hits[0]); return; }
      show();
    }
    close();
  });
  // the page can still set the select by code, rebuild its options, hide it or disable it: the box follows
  Object.defineProperty(sel, 'value', { configurable: true, get() { return selectValue.get.call(this); }, set(v) { selectValue.set.call(this, v); show(); } });
  Object.defineProperty(sel, 'selectedIndex', { configurable: true, get() { return selectIndex.get.call(this); }, set(v) { selectIndex.set.call(this, v); show(); } });
  sel.focus = (opts) => inp.focus(opts);
  sel.addEventListener('change', show);
  const sync = () => {
    inp.disabled = sel.disabled; wrap.hidden = sel.hidden || sel.style.display === 'none';
    if (document.activeElement !== inp) show();
  };
  new MutationObserver(sync).observe(sel, { attributes: true, attributeFilter: ['disabled', 'hidden', 'style', 'class'], childList: true, subtree: true, characterData: true });
  sync(); show();
  if (hadFocus) inp.focus();
  return inp;
}
export const wireCombos = (root) => root.querySelectorAll('select').forEach(comboSelect);
// Every select that appears anywhere in the app, now or later, becomes one you can type in.
function autoCombos() {
  wireCombos(document);
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.tagName === 'SELECT') comboSelect(n); else if (n.querySelector) n.querySelectorAll('select').forEach(comboSelect);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
}
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', autoCombos); else autoCombos();
}

// Field: { key, label, type, options, req, min, max, step, span, help, ref, refLabel, refFilter, def, show, blank, placeholder }
export function field(f, value, ctx = {}) {
  const id = `f-${f.key}`;
  const v = value ?? (typeof f.def === 'function' ? f.def() : f.def) ?? '';
  const req = f.req ? raw(' required') : '';
  const label = html`<label for="${id}">${t(f.label)}${f.req ? html`<b class="req">*</b>` : ''}</label>`;
  let input;
  switch (f.type) {
    case 'textarea': input = html`<textarea id="${id}" name="${f.key}" rows="3"${req} maxlength="2000">${v}</textarea>`; break;
    case 'select': {
      // options: array of values or [value, label] pairs, or a function of the form data returning one
      const opts = (typeof f.options === 'function' ? f.options(ctx.data || {}, ctx.row || {}) : f.options).map((o) => (Array.isArray(o) ? o : [o, t(o)]));
      input = html`<select id="${id}" name="${f.key}"${req}${combo(f, ctx)}>${f.req ? '' : html`<option value="">—</option>`}
        ${opts.map(([o, l]) => html`<option value="${o}" ${String(v) === String(o) ? raw('selected') : ''}>${l}</option>`)}</select>`;
      break;
    }
    case 'ref': {
      const rows = (ctx.data?.[f.ref] || []).filter((r) => !f.refFilter || f.refFilter(r, ctx.row || {}) || r.id === v);
      input = html`<select id="${id}" name="${f.key}"${req}${combo(f, ctx)}><option value="">—</option>
        ${rows.map((r) => html`<option value="${r.id}" ${r.id === v ? raw('selected') : ''}>${f.refLabel(r)}</option>`)}</select>`;
      break;
    }
    case 'checkbox':
      return html`<div class="fld check ${f.span ? 'span' : ''}" ${f.show ? raw(`data-show-for="${esc(f.key)}"`) : ''}><label><input type="checkbox" id="${id}" name="${f.key}" ${v ? raw('checked') : ''}> ${t(f.label)}</label></div>`;
    case 'datetime': input = html`<input type="datetime-local" id="${id}" name="${f.key}" value="${localInput(v)}"${req}>`; break;
    case 'date':
      input = (f.dmy ?? ctx.dmy ?? true) ? dmyInput(id, f.key, dateInput(v), req)
        : html`<input type="date" id="${id}" name="${f.key}" value="${dateInput(v)}"${req}>`;
      break;
    case 'money': case 'number': case 'int':
      input = html`<input type="number" inputmode="decimal" id="${id}" name="${f.key}" value="${v}" min="${f.min ?? 0}" ${f.max != null ? raw(`max="${esc(f.max)}"`) : ''} step="${f.step ?? (f.type === 'int' ? 1 : '0.01')}"${req} ${f.placeholder ? raw(`placeholder="${esc(typeof f.placeholder === 'function' ? f.placeholder(ctx.row || {}) : f.placeholder)}"`) : ''}>`;
      break;
    default: {
      // f.list: suggestions (array, or function of the form data) shown as a datalist; the field stays free text.
      const list = typeof f.list === 'function' ? f.list(ctx.data || {}, ctx.row || {}) : f.list;
      input = html`<input type="${f.type || 'text'}" id="${id}" name="${f.key}" value="${v}" maxlength="${f.max ?? 200}"${req} ${f.pattern ? raw(`pattern="${esc(f.pattern)}"`) : ''} ${list ? raw(`list="dl-${esc(f.key)}"`) : ''}${f.placeholder ? raw(` placeholder="${esc(t(typeof f.placeholder === 'function' ? f.placeholder(ctx.row || {}) : f.placeholder))}"`) : ''} autocomplete="off">${list ? html`<datalist id="dl-${f.key}">${[...new Set(list)].map((o) => html`<option value="${o}"></option>`)}</datalist>` : ''}`;
    }
  }
  return html`<div class="fld ${f.span ? 'span' : ''}" ${f.show ? raw(`data-show-for="${esc(f.key)}"`) : ''}>${label}${input}${f.help ? html`<small class="muted">${t(f.help)}</small>` : ''}</div>`;
}

export function readForm(form, fields) {
  const fd = new FormData(form);
  const out = {};
  for (const f of fields) {
    if (!form.elements[f.key]) continue;
    // A select's chosen option can be greyed out (e.g. a car booked for the dates): FormData then drops it,
    // so read the select itself; a select hidden by show() is disabled as a whole and still reads as empty.
    const el = form.elements[f.key];
    const raw = el instanceof HTMLSelectElement ? (el.disabled ? null : el.value) : fd.get(f.key);
    switch (f.type) {
      case 'checkbox': out[f.key] = form.elements[f.key].checked; break;
      // f.blank: an empty box means "not set" (null), not 0 (Salik / Darb prices)
      case 'money': case 'number': out[f.key] = raw === '' || raw == null ? (f.req || f.blank ? null : 0) : Math.round(num(raw) * 100) / 100; break;
      case 'int': out[f.key] = raw === '' || raw == null ? null : Math.trunc(num(raw)); break;
      case 'datetime': out[f.key] = fromLocalInput(raw); break; // typed in Dubai time (v3.24)
      case 'date': out[f.key] = (el.hasAttribute?.('data-dmy') ? parseDmy(raw) : raw) || null; break;
      case 'ref': case 'select': out[f.key] = raw || null; break;
      default: out[f.key] = String(raw ?? '').trim();
    }
  }
  return out;
}

export function formModal({ title, fields, row = {}, data, onSubmit, submitText = t('Save'), wide = true, extra = '', onMount, search = false, dmy = false }) {
  const w = openModal({
    title, wide,
    body: html`<form class="form" novalidate>
      <div class="grid-form">${fields.map((f) => field(f, row[f.key], { data, row, search, dmy }))}</div>
      ${extra}
      <div class="form-error" hidden></div>
      <div class="form-actions"><button type="button" class="btn ghost" data-close>${t('Cancel')}</button>
      <button type="submit" class="btn primary">${icon('check')} ${submitText}</button></div></form>`,
    onMount,
  });
  const form = $('form', w);
  wireDmy(form); wireCombos(form);
  // Fields with show(values) appear only when it returns true; hidden ones are disabled so they are neither validated nor saved.
  const conditional = fields.filter((f) => f.show);
  const syncShow = () => {
    if (!conditional.length) return;
    const vals = { ...row, ...readForm(form, fields) };
    for (const f of conditional) {
      const box = form.querySelector(`[data-show-for="${f.key}"]`); if (!box) continue;
      const vis = !!f.show(vals);
      box.hidden = !vis; box.querySelectorAll('input,select,textarea').forEach((el) => { el.disabled = !vis; });
    }
  };
  form.addEventListener('change', syncShow); syncShow();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    if (!form.checkValidity()) { form.reportValidity(); return; }
    const btn = $('button[type=submit]', form);
    btn.disabled = true; err.hidden = true;
    try { await onSubmit(readForm(form, fields), form); closeModal(); }
    catch (ex) { err.textContent = ex.message || String(ex); err.hidden = false; }
    finally { btn.disabled = false; }
  });
  return w;
}

// ── Display helpers ──────────────────────────────────────────────────────────
const TONE = {
  available: 'green', active: 'blue', rented: 'blue', booked: 'amber', returned: 'gray', cancelled: 'gray', maintenance: 'orange',
  retired: 'gray', open: 'orange', done: 'green', new: 'amber', charged: 'blue', company: 'violet', unmatched: 'red', paid: 'green',
  disputed: 'red', payment: 'green', refund: 'red', deposit: 'violet', deposit_return: 'gray', overdue: 'red',
  admin: 'violet', manager: 'blue', agent: 'green', accountant: 'amber', staff: 'orange',
  nrm: 'violet', custody: 'violet', closed: 'gray', employee: 'violet', void: 'gray', repaired: 'green', cash: 'gray', credit: 'blue',
  checkout: 'blue', checkin: 'green', minor: 'amber', major: 'red', receipt: 'green', handed_over: 'blue', opened: 'amber', closed_ok: 'green',
  extended: 'blue', cut_short: 'amber', vehicle_replaced: 'violet', driver_replaced: 'violet', edited: 'gray',
  draft: 'gray', pending: 'amber', posted: 'green', reversed: 'gray', unpaid: 'orange', part_paid: 'amber', disposed: 'gray', advance: 'blue',
};
export const badge = (s, label) => html`<span class="badge ${TONE[s] || 'gray'}">${label ?? t(s)}</span>`;
export const plateTag = (v) => (v ? html`<span class="plate"><i>${v.plate_code || '·'}</i>${v.plate_number}</span>` : '—');
export const empty = (text = 'Nothing here yet', ic = 'sparkles') => html`<div class="empty">${icon(ic)}<p>${t(text)}</p></div>`;
export const fmt = { money, date: fmtDate, datetime: fmtDateTime };

// Table: cols = [{ label, cell: row => view, cls, sort: row => value }]
export function table(rows, cols, { actions, rowAttr, empty: emptyText } = {}) {
  if (!rows.length) return empty(emptyText);
  return html`<div class="table-wrap"><table class="tbl"><thead><tr>
    ${cols.map((c) => html`<th class="${c.cls || ''}">${t(c.label)}</th>`)}${actions ? html`<th class="act"></th>` : ''}</tr></thead>
    <tbody>${rows.map((r) => html`<tr ${rowAttr ? rowAttr(r) : ''}>
      ${cols.map((c) => html`<td class="${c.cls || ''}" data-label="${t(c.label)}">${c.cell(r)}</td>`)}
      ${actions ? html`<td class="act">${actions(r)}</td>` : ''}</tr>`)}</tbody></table></div>`;
}

export const actBtn = (action, id, ic, label, cls = '') =>
  html`<button class="icon-btn ${cls}" data-act="${action}" data-id="${id}" title="${t(label)}" aria-label="${t(label)}">${icon(ic)}</button>`;

export function wireActions(root, handlers) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !root.contains(b)) return;
    const h = handlers[b.dataset.act];
    if (h) { e.preventDefault(); h(b.dataset.id, b); }
  });
}
export { $$ };
