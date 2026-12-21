// Number checks on screen: a glowing reminder next to each number that looks doubled or does not add up,
// a summary banner (dashboard, accounting) and the full list (Accounting → Number checks).
import { html, icon, money, fmtDate, todayISO } from '../util.js';
import { t } from '../i18n.js';
import { openModal, closeModal, toast, empty, wireActions, badge } from '../ui.js';
import { issues, flagsFor, markOk, okKeys, notifyChecks, summaryText, AREA, KIND } from '../checks.js';
import { exportCsv } from './doc.js';
import { S } from '../store.js';

let lastList = [];
// The little glowing chip shown next to a number. Click opens the details.
export function flagChip(list) {
  if (!list?.length) return '';
  const k = list[0].kind;
  return html`<button type="button" class="flag warn-glow" data-check="${list.map((i) => i.key).join('|')}" title="${list.map((i) => i.msg).join('\n')}"
    aria-label="${t('Please check')}: ${list.map((i) => i.msg).join(' ')}">${icon(KIND[k].icon)}${list.length > 1 ? list.length : t(KIND[k].label)}</button>`;
}
// Wrap a money cell: the number glows red and gets the chip.
export const warnCell = (cell, list) => (list?.length ? html`<span class="num-warn">${cell}</span>${flagChip(list)}` : cell);

const canMark = () => !S.viewOnly && ['admin', 'manager', 'accountant'].includes(S.role);
function details(keys) {
  const all = issues({ includeOk: true }); const list = keys.map((k) => all.find((i) => i.key === k)).filter(Boolean);
  if (!list.length) return;
  const ok = okKeys();
  openModal({
    title: t('Please check these numbers'),
    body: html`<p class="muted small">${t('A gentle reminder: nothing was changed. These numbers look entered twice or do not add up. If they are right, mark them OK and the reminder goes quiet until the numbers change.')}</p>
      <ul class="check-list">${list.map((i) => item(i, ok))}</ul>
      <div class="form-actions"><a class="btn ghost" href="#/accounting?tab=checks" data-close>${icon('list')} ${t('All number checks')}</a><button type="button" class="btn primary" data-close>${t('Close')}</button></div>`,
    onMount: (w) => wireMark(w, () => { closeModal(); notifyChecks(); }),
  });
}
const item = (i, ok) => html`<li class="${ok[i.key] ? 'is-ok' : ''}"><b>${icon(KIND[i.kind].icon)} ${t(KIND[i.kind].label)}</b> ·
  <a href="${i.href}" class="mono">${i.ref}</a> <small class="muted">${t(AREA[i.table].label)}${i.date ? ` · ${fmtDate(i.date)}` : ''}${i.amount != null ? ` · ${money(i.amount)}` : ''}</small>
  ${i.sev === 'wrong' ? badge('overdue', t('Wrong')) : badge('pending', t('Check'))}
  <p>${i.msg}</p>
  ${canMark() ? (ok[i.key] ? html`<p class="small muted">${t('Marked OK')}${ok[i.key].by ? ` · ${ok[i.key].by}` : ''} · <button type="button" class="link" data-unok="${i.key}">${t('Undo')}</button></p>`
    : html`<p><button type="button" class="btn sm ghost" data-ok="${i.key}">${icon('check')} ${t('This is correct, mark OK')}</button></p>`) : ''}</li>`;
function wireMark(root, after) {
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-ok],[data-unok]'); if (!b) return;
    e.preventDefault(); b.disabled = true;
    const where = await markOk(b.dataset.ok || b.dataset.unok, !!b.dataset.ok);
    toast(where === 'shared' ? t('Saved') : t('Saved on this device only (install the v3.4 SQL to share it with the team)'));
    after?.();
  });
}
// One click handler for every chip on the page.
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-check]'); if (!b) return;
  e.preventDefault(); e.stopPropagation(); details(b.dataset.check.split('|'));
}, true);

// Summary banner: how many numbers need a look, with a link to the list.
export function checksBanner({ compact = false } = {}) {
  const list = issues(); lastList = list;
  if (!list.length) return '';
  const wrong = list.filter((i) => i.sev === 'wrong').length;
  const books = S.can('journals', 'read');
  return html`<a class="checks-banner warn-glow" href="${books ? '#/accounting?tab=checks' : '#'}" ${books ? '' : html`data-check="${list.map((i) => i.key).join('|')}"`} role="status">${icon('triangle-alert')}
    <div><b>${list.length === 1 ? t('1 number needs a gentle look') : `${list.length} ${t('numbers need a gentle look')}`}</b>${wrong ? ` · ${wrong} ${t('look wrong')}` : ''}
      ${compact ? '' : html`<small>${summaryText(list)}. ${t('Nothing was changed: open the list to check each one.')}</small>`}</div>
    <span class="btn sm ghost">${t('Review')} ${icon('chevron-right')}</span></a>`;
}
export const checksCount = () => issues().length;

// Accounting → Number checks
export function checksTab(el) {
  const st = { kind: '', show: 'open' };
  const draw = () => {
    const ok = okKeys(); const all = issues({ includeOk: true });
    const list = all.filter((i) => (st.show === 'all' || !ok[i.key]) && (!st.kind || i.kind === st.kind));
    const open = all.filter((i) => !ok[i.key]);
    el.innerHTML = html`<p class="muted small">${icon('info')} ${t('Whenever data changes, the system re-checks payments, invoices, supplier bills, expenses, vouchers, rental agreements and journal entries for records entered twice, VAT that is not 5% of the amount, totals that do not add up, payments above the total, documents whose ledger entry has a different amount, and a trial balance that does not balance. The same reminders glow next to the numbers in each list.')}</p>
      ${checksBanner({ compact: true }) || html`<p class="pos">${icon('circle-check')} ${t('All numbers add up. No duplicates found.')}</p>`}
      <div class="kpis sm">${Object.entries(KIND).map(([k, v]) => { const n = open.filter((i) => i.kind === k).length; return html`<div class="kpi"><span>${icon(v.icon)} ${t(v.label)}</span><b class="${n ? 'neg' : ''}">${n}</b></div>`; })}</div>
      <div class="toolbar wrap"><div class="chips">${[['open', 'Needs a look'], ['all', 'Include marked OK']].map(([k, l]) => html`<button class="chip ${st.show === k ? 'on' : ''}" data-act="cshow" data-id="${k}">${t(l)}</button>`)}</div>
        <label class="mini-select">${t('Kind')}<select data-ckind><option value="">${t('All')}</option>${Object.entries(KIND).map(([k, v]) => html`<option value="${k}" ${st.kind === k ? 'selected' : ''}>${t(v.label)}</option>`)}</select></label>
        ${list.length ? html`<button class="btn ghost" data-act="ccsv">${icon('download')} ${t('Export CSV')}</button>` : ''}</div>
      ${list.length ? html`<ul class="check-list">${list.map((i) => item(i, ok))}</ul>` : empty('Nothing to check', 'circle-check')}`.toString();
    lastList = list;
  };
  el.addEventListener('change', (e) => { if (e.target.matches('[data-ckind]')) { st.kind = e.target.value; draw(); } });
  wireActions(el, {
    cshow: (k) => { st.show = k; draw(); },
    ccsv: () => exportCsv(`number-checks-${todayISO()}.csv`, t('Number checks'), lastList, [
      { label: t('Kind'), csv: (i) => KIND[i.kind].label }, { label: t('Document'), csv: (i) => `${AREA[i.table].label} ${i.ref}` }, { label: t('Date'), csv: (i) => i.date },
      { label: t('Amount'), csv: (i) => i.amount }, { label: t('Check'), csv: (i) => (i.sev === 'wrong' ? 'Wrong' : 'Check') }, { label: t('Details'), csv: (i) => i.msg }]),
  });
  wireMark(el, () => {});
  draw(); return draw;
}

// Glowing count on a nav link and tabs.
export function navDots() {
  const n = issues().length;
  document.querySelectorAll('#nav a[data-id="accounting"], #nav a[data-id="dashboard"]').forEach((a) => {
    let d = a.querySelector('.nav-dot');
    if (!n) { d?.remove(); return; }
    if (!d) { d = document.createElement('span'); d.className = 'nav-dot warn-glow'; a.append(d); }
    d.textContent = n; d.title = `${n} ${t('numbers need a gentle look')}`;
  });
}
export { flagsFor };
