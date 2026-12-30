// Accounting: chart of accounts, journal entries, general ledger, financial statements, VAT return, fixed assets
// and accounting setup. Posting, approval and period rules live in the database functions (demo: js/gl.js).
import { html, raw, icon, money, fmtDate, fmtDateTime, num, round2, todayISO, plate, $ } from '../util.js';
import { t } from '../i18n.js';
import { actBtn, wireActions, openModal, closeModal, confirmBox, toast, table, empty, badge, dmyInput, parseDmy, wireDmy } from '../ui.js';
import { RESOURCES, acctLabel, lookups, nextSubCode } from '../schema.js';
import { recordsView } from './records.js';
import { tabbedPage, listTab } from './setup.js';
import { printDoc, exportCsv } from './doc.js';
import { openFiles, askReason } from './money.js';
import { S, reload } from '../store.js';
import { checksTab, checksCount } from './checks.js';
import { correctionIds } from '../corrections.js';
import { mergeLedgers, withSubs } from '../ledger.js';

// v3.24: correction pairs (js/corrections.js), worked out once per load of the journal entries
let corrCache = { src: null, ids: new Set() };
const corrections = () => { if (corrCache.src !== S.data.journals) corrCache = { src: S.data.journals, ids: correctionIds(S.data.journals) }; return corrCache.ids; };

const acctById = (id) => S.data.accounts.find((a) => a.id === id);
const who = (id) => S.data.profiles?.find((p) => p.id === id)?.full_name || (id === S.me?.id ? S.me.full_name : '');
const postableAccts = () => S.data.accounts.filter((a) => a.postable && a.active !== false).sort((a, b) => a.code.localeCompare(b.code));
const mm = (d) => String(d || '').slice(0, 7);
// First day of the financial year that contains date d.
export function fyStart(d = todayISO()) {
  const m = Math.min(Math.max(num(S.settings?.fiscal_year_start) || 1, 1), 12);
  const [y, mo] = d.split('-').map(Number);
  return `${mo >= m ? y : y - 1}-${String(m).padStart(2, '0')}-01`;
}
const SOURCE = { manual: 'Manual entry', rental: 'Rental agreement', invoice: 'Invoice', payment: 'Customer payment', bill: 'Supplier bill', expense: 'Expense',
  voucher: 'Voucher', allocation: 'Advance used', fine: 'Employee fine', depreciation: 'Depreciation', disposal: 'Asset disposal' };
const fail = (e) => toast(e.message || String(e), 'err');

// ── Journal entries ─────────────────────────────────────────────────────────
RESOURCES.journals = {
  title: 'Journal entries', icon: 'scroll', singular: 'journal entry', noCreate: true, noDelete: true, canEditRow: () => false, fields: [],
  search: ['ref', 'reference', 'description', 'source_ref'],
  filters: { key: 'status', values: ['draft', 'pending', 'posted', 'reversed'] },
  extraFilters: { key: 'source_type', label: 'Made from', values: Object.keys(SOURCE) },
  columns: [
    { label: 'Reference', cell: (r) => html`<b class="mono">${r.ref}</b>${r.reference ? html`<small class="muted block">${r.reference}</small>` : ''}`, key: 'ref' },
    { label: 'Date', cell: (r) => fmtDate(r.entry_date), key: 'entry_date' },
    { label: 'Description', cell: (r) => html`${r.description}<small class="muted block">${t(SOURCE[r.source_type])}${r.source_ref ? ` · ${r.source_ref}` : ''}</small>`, key: 'description' },
    { label: 'Amount', cell: (r) => html`<b>${money(r.total)}</b>`, cls: 'num', key: 'total' },
    { label: 'Status', cell: (r) => html`${r.deleted_at ? badge('cancelled', t('Deleted')) : badge(r.status)}${r.reversal_of ? html`<small class="muted block">${t('Reversal')}</small>` : ''}`, key: 'status',
      csv: (r) => (r.deleted_at ? 'deleted' : r.status) },
  ],
};

// v3.16: a posted manual entry (not a reversal) can be edited by an admin or the super admin (public.edit_journal).
const isAdmin = () => S.isAdmin;
const canEditPosted = (j) => j.source_type === 'manual' && j.status === 'posted' && !j.reversal_of && !j.deleted_at && isAdmin();
// v3.20: Edit and Delete on every journal entry.
//  · manual draft: edit, delete · waiting for approval: back to draft then edit (public.journal_to_draft), delete
//  · posted manual: edit (v3.16), delete by an admin or the super admin (public.delete_posted_journal: reversed on its own
//    date, both marked deleted and hidden from the list) · already reversed manual: delete (only hides it)
//  · made by the system from a document: Edit and Delete open that document, because its entry follows it
const mine = (j) => [j.created_by, j.submitted_by].includes(S.me?.id);
const canEditDraft = (j) => j.source_type === 'manual' && j.status === 'draft' && S.can('journals', 'write');
const canEditPending = (j) => j.source_type === 'manual' && j.status === 'pending' && (['admin', 'accountant'].includes(S.me?.role) || (S.me?.role === 'manager' && mine(j)));
const canDelDraft = (j) => j.source_type === 'manual' && ['draft', 'pending'].includes(j.status)
  && (['admin', 'accountant'].includes(S.me?.role) || (S.me?.role === 'manager' && j.created_by === S.me?.id));
const canDelPosted = (j) => j.source_type === 'manual' && ['posted', 'reversed'].includes(j.status) && !j.reversal_of && !j.deleted_at && isAdmin();
// where the document behind a system entry is edited or deleted
const DOC_PAGE = { rental: 'rentals', invoice: 'invoices', payment: 'payments', bill: 'bills', expense: 'expenses', voucher: 'vouchers',
  allocation: 'payments', fine: 'fines', depreciation: 'accounting?tab=assets', disposal: 'accounting?tab=assets' };
const DOC_TABLE = { rental: 'rentals', invoice: 'invoices', payment: 'payments', bill: 'bills', expense: 'expenses', voucher: 'vouchers',
  allocation: 'allocations', fine: 'fines', depreciation: 'assets', disposal: 'assets' };
// the documents that can hold files (attachments.entity)
const FILE_TABLE = { invoice: 'invoices', payment: 'payments', bill: 'bills', expense: 'expenses', voucher: 'vouchers', disposal: 'assets' };
// v3.30: for the super admin also a reversal the system made and an entry it already reversed (a correction pair):
// Edit and Delete open the document they belong to.
const isDocEntry = (j) => j.source_type !== 'manual' && !j.deleted_at && DOC_PAGE[j.source_type]
  && (isAdmin() || (!j.reversal_of && j.status === 'posted'));
// v3.30: the super admin can delete a reversal made with the Reverse button: it is deleted together with the entry it
// reverses (public.delete_posted_journal on that entry), so both are hidden; they add up to zero, so no total changes.
const revOrigin = (j) => (j.reversal_of ? S.data.journals.find((y) => y.id === j.reversal_of) : null);
const canDelReversal = (j) => isAdmin() && j.source_type === 'manual' && !!j.reversal_of && j.status === 'posted' && !j.deleted_at
  && revOrigin(j)?.source_type === 'manual' && revOrigin(j)?.status === 'reversed' && !revOrigin(j)?.deleted_at && !revOrigin(j)?.reversal_of;
// Duplicate: every entry for the super admin (also a reversal or a deleted entry, e.g. to bring it back); others as before
const canDupJ = (j) => S.can('journals', 'write') && (isAdmin() || (!j.deleted_at && !j.reversal_of));
function docLink(j) {
  const page = DOC_PAGE[j.source_type];
  if (j.source_type === 'rental') return `#/rentals?open=${encodeURIComponent(j.source_id)}`;
  if (['depreciation', 'disposal'].includes(j.source_type)) {
    const a = j.source_type === 'disposal' && S.data.assets?.find((x) => x.id === j.source_id);
    return `#/${page}${a ? `&q=${encodeURIComponent(a.code)}` : ''}`;
  }
  const ref = j.source_type === 'allocation' ? String(j.source_ref || '').split(' ')[0] : j.source_type === 'expense' ? '' : j.source_ref;
  return `#/${page}${ref ? `?q=${encodeURIComponent(ref)}` : ''}`;
}
function toDoc(j, what) {
  closeModal();
  toast(j.source_type === 'depreciation' ? `${j.ref}: ${t('depreciation follows the fixed assets: change the asset, then run depreciation for that month again (only the difference is posted).')}`
    : `${j.ref} ${t('follows')} ${j.source_ref || t(SOURCE[j.source_type])}: ${t(what)}`);
  location.hash = docLink(j);
}
// the Edit and Delete buttons of one entry (row: small icon buttons in the list; else full buttons in the entry window)
function editDeleteButtons(j, row = true) {
  const b = (act, ic, label, cls = '') => (row ? actBtn(act, j.id, ic, label, cls) : html`<button class="btn ${cls === 'danger' ? 'ghost danger' : 'ghost'}" data-act="${act}" data-id="${j.id}">${icon(ic)} ${t(label)}</button>`);
  if (j.deleted_at) return '';
  if (isDocEntry(j)) {
    if (!S.can(DOC_TABLE[j.source_type], 'write') && !S.can(DOC_TABLE[j.source_type], 'remove')) return '';
    return html`${b('jdocedit', 'pencil', 'Edit')}${b('jdocdel', 'trash-2', 'Delete', 'danger')}`;
  }
  const edit = canEditDraft(j) ? b('jedit', 'pencil', 'Edit') : canEditPending(j) ? b('jeditpend', 'pencil', 'Edit') : canEditPosted(j) ? b('jeditp', 'pencil', 'Edit') : '';
  const del = canDelDraft(j) ? b('jdel', 'trash-2', 'Delete', 'danger') : canDelPosted(j) ? b('jdelp', 'trash-2', 'Delete', 'danger')
    : canDelReversal(j) ? b('jdelrev', 'trash-2', 'Delete', 'danger') : '';
  return html`${edit}${del}`;
}

async function journalLines(id) { return (await S.backend.listBy('journal_lines', 'journal_id', id)).sort((a, b) => a.line_no - b.line_no); }

const partyOptions = () => [
  ...S.data.customers.map((c) => [`customer:${c.id}`, `${t('Customer')} · ${c.code ? c.code + ' ' : ''}${c.full_name}`]),
  ...S.data.suppliers.map((s) => [`supplier:${s.id}`, `${t('Supplier')} · ${s.code} ${s.name}`]),
  ...S.data.employees.map((e) => [`employee:${e.id}`, `${t('Employee')} · ${e.code} ${e.full_name}`]),
];
const partyOf = (l) => (l.customer_id ? `customer:${l.customer_id}` : l.supplier_id ? `supplier:${l.supplier_id}` : l.employee_id ? `employee:${l.employee_id}` : '');
const partyName = (l) => (l.customer_id ? [...S.data.customers, ...(S.data.removed_customers || [])].find((c) => c.id === l.customer_id)?.full_name : l.supplier_id ? S.data.suppliers.find((s) => s.id === l.supplier_id)?.name
  : l.employee_id ? S.data.employees.find((e) => e.id === l.employee_id)?.full_name : '') || '';

// Line editor: account, memo, party, branch, debit, credit. Totals and the difference update as you type.
// mode: 'draft' (change a draft, or a new entry when j is null), 'posted' (v3.16: an admin changes a posted manual entry:
// it is reversed and the changed entry is posted with a new number), 'copy' (v3.16: a new entry with the lines of j).
// The car and VAT base of each line are not shown but are kept, so an edit or a copy does not lose them.
export async function openJournalEditor(j = null, mode = 'draft') {
  const lines = j ? await journalLines(j.id) : [{}, {}];
  const posted = mode === 'posted'; const copy = mode === 'copy';
  const accts = postableAccts(); const parties = partyOptions(); const branches = S.data.branches;
  const opt = (list, v) => list.map(([k, l]) => html`<option value="${k}" ${String(v ?? '') === k ? 'selected' : ''}>${l}</option>`);
  const row = (l = {}) => html`<tr data-line data-vehicle="${l.vehicle_id || ''}" data-tax="${num(l.tax_base) || ''}">
    <td><select name="account" required aria-label="${t('Account')}"><option value="">—</option>${opt(accts.map((a) => [a.id, acctLabel(a)]), l.account_id)}</select></td>
    <td><input name="memo" maxlength="200" value="${l.memo || ''}" aria-label="${t('Memo')}"></td>
    <td><select name="party" aria-label="${t('Party')}"><option value="">—</option>${opt(parties, partyOf(l))}</select></td>
    <td><select name="branch" aria-label="${t('Branch')}"><option value="">—</option>${opt(branches.map((b) => [b.id, b.code]), l.branch_id)}</select></td>
    <td class="num"><input type="number" name="debit" min="0" step="0.01" inputmode="decimal" value="${num(l.debit) || ''}" aria-label="${t('Debit')}"></td>
    <td class="num"><input type="number" name="credit" min="0" step="0.01" inputmode="decimal" value="${num(l.credit) || ''}" aria-label="${t('Credit')}"></td>
    <td><button type="button" class="icon-btn danger" data-rm title="${t('Remove line')}" aria-label="${t('Remove line')}">${icon('x')}</button></td></tr>`;
  const canPost = S.can('journals', 'post');
  const lim = num(S.settings?.approval_limit);
  const w = openModal({
    title: copy ? `${t('Duplicate')} · ${j.ref}` : posted ? `${t('Edit posted entry')} · ${j.ref}` : j ? `${t('Edit')} · ${j.ref}` : `${t('New')} · ${t('Journal entry')}`, wide: true,
    body: html`<form class="form" data-je novalidate>
      <div class="grid-form">
        <div class="fld"><label for="je-date">${t('Date')}<b class="req">*</b></label>${dmyInput('je-date', 'entry_date', (!copy && j?.entry_date) || todayISO(), raw(' required'))}</div>
        <div class="fld"><label for="je-ref">${t('Reference')}</label><input id="je-ref" name="reference" maxlength="60" value="${j?.reference || ''}"></div>
        <div class="fld span"><label for="je-desc">${t('Description')}<b class="req">*</b></label><input id="je-desc" name="description" maxlength="300" required value="${j?.description || ''}"></div>
      </div>
      <div class="table-wrap"><table class="tbl je-lines"><thead><tr><th>${t('Account')}</th><th>${t('Memo')}</th><th>${t('Customer / supplier / employee')}</th><th>${t('Branch')}</th>
        <th class="num">${t('Debit')}</th><th class="num">${t('Credit')}</th><th></th></tr></thead>
        <tbody data-lines>${lines.map(row)}</tbody>
        <tfoot><tr><td colspan="4"><button type="button" class="btn sm ghost" data-add>${icon('plus')} ${t('Add line')}</button></td>
          <td class="num"><b data-dr>0.00</b></td><td class="num"><b data-cr>0.00</b></td><td></td></tr>
          <tr><td colspan="4" class="muted small">${t('Debits must equal credits.')}</td><td colspan="2" class="num" data-diff></td><td></td></tr></tfoot></table></div>
      ${posted ? html`<div class="grid-form"><div class="fld span"><label for="je-why">${t('Reason for the change')}<b class="req">*</b></label>
          <input id="je-why" name="reason" maxlength="300" required placeholder="${t('For example: amount typed wrong, should be 205')}"></div></div>
        <p class="muted small">${icon('info')} ${t('Saving reverses')} <b class="mono">${j.ref}</b> ${t('and posts the changed entry with a new number. Both stay in the ledger and the activity log, and debits still equal credits.')}</p>`
      : html`<p class="muted small">${icon('info')} ${canPost ? (lim > 0 ? `${t('Entries above')} ${money(lim)} ${t('go to an admin or manager for approval, unless you are an admin.')}` : t('Approvals are off: entries post straight away.')) : t('Your entry goes to an admin or manager for approval.')}</p>`}
      ${copy ? html`<p class="muted small">${icon('copy')} ${t('A copy of')} <b class="mono">${j.ref}</b>. ${t('Check the date and amounts, then save it as a new entry.')}</p>` : ''}
      <div class="form-error" hidden></div>
      <div class="form-actions"><button type="button" class="btn ghost" data-close>${t('Cancel')}</button>
        ${posted ? html`<button type="submit" class="btn primary" value="edit">${icon('check')} ${t('Save changes')}</button>` : html`
        <button type="submit" class="btn ghost" value="save">${icon('pen-line')} ${t('Save draft')}</button>
        ${canPost ? html`<button type="submit" class="btn primary" value="post">${icon('check')} ${t('Post')}</button>`
          : html`<button type="submit" class="btn primary" value="submit">${icon('play')} ${t('Send for approval')}</button>`}`}</div></form>`,
  });
  const form = $('form', w); const body = $('[data-lines]', w); wireDmy(form);
  const totals = () => {
    let dr = 0; let cr = 0;
    body.querySelectorAll('[data-line]').forEach((tr) => { dr += num(tr.querySelector('[name=debit]').value); cr += num(tr.querySelector('[name=credit]').value); });
    dr = round2(dr); cr = round2(cr);
    $('[data-dr]', w).textContent = money(dr, false); $('[data-cr]', w).textContent = money(cr, false);
    const d = round2(dr - cr); const el = $('[data-diff]', w);
    el.innerHTML = d === 0 ? html`<span class="pos">${icon('circle-check')} ${t('Balanced')}</span>`.toString() : html`<span class="neg">${t('Difference')} ${money(Math.abs(d), false)}</span>`.toString();
  };
  form.addEventListener('input', (e) => {
    // typing a debit clears the credit on the same line and the other way round
    const n = e.target.name; if (n === 'debit' || n === 'credit') { if (num(e.target.value)) e.target.closest('tr').querySelector(`[name=${n === 'debit' ? 'credit' : 'debit'}]`).value = ''; totals(); }
  });
  form.addEventListener('click', (e) => {
    if (e.target.closest('[data-add]')) { body.insertAdjacentHTML('beforeend', row().toString()); }
    if (e.target.closest('[data-rm]') && body.children.length > 2) { e.target.closest('tr').remove(); totals(); }
  });
  totals();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const action = e.submitter?.value || 'save'; const err = $('.form-error', form);
    if (!form.checkValidity()) { form.reportValidity(); return; }
    const out = [...body.querySelectorAll('[data-line]')].map((tr) => {
      const [pt, pid] = (tr.querySelector('[name=party]').value || ':').split(':');
      return { account_id: tr.querySelector('[name=account]').value, memo: tr.querySelector('[name=memo]').value.trim(), branch_id: tr.querySelector('[name=branch]').value || null,
        vehicle_id: tr.dataset.vehicle || null, tax_base: round2(tr.dataset.tax || 0),
        customer_id: pt === 'customer' ? pid : null, supplier_id: pt === 'supplier' ? pid : null, employee_id: pt === 'employee' ? pid : null,
        debit: round2(tr.querySelector('[name=debit]').value), credit: round2(tr.querySelector('[name=credit]').value) };
    }).filter((l) => l.account_id || l.debit || l.credit);
    form.querySelectorAll('button[type=submit]').forEach((b) => { b.disabled = true; }); err.hidden = true;
    try {
      const p = { id: (!copy && !posted && j?.id) || null, entry_date: parseDmy(form.elements.entry_date.value), reference: form.elements.reference.value.trim(),
        description: form.elements.description.value.trim(), action, lines: out };
      if (posted) {
        const r = await S.backend.rpc('edit_journal', { p_id: j.id, p, p_reason: form.elements.reason.value.trim() });
        closeModal(); await reload('journals');
        toast(`${j.ref} → ${r.ref} · ${t('posted')}`);
        return;
      }
      const r = await S.backend.rpc('save_journal', { p });
      closeModal(); await reload('journals');
      toast(r.status === 'pending' ? `${r.ref} · ${t('sent for approval')}` : `${r.ref} · ${t(r.status)}`);
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
    finally { form.querySelectorAll('button[type=submit]').forEach((b) => { b.disabled = false; }); }
  });
}

const journalBody = (j, lines) => {
  const x = lookups(S.data);
  const rev = j.reversal_of ? S.data.journals.find((y) => y.id === j.reversal_of) : null; const by = j.reversed_by ? S.data.journals.find((y) => y.id === j.reversed_by) : null;
  const from = j.edited_from ? S.data.journals.find((y) => y.id === j.edited_from) : null; const next = S.data.journals.find((y) => y.edited_from === j.id);
  return html`<div class="cols"><section><p><b>${fmtDate(j.entry_date)}</b> · ${badge(j.status)} · ${t(SOURCE[j.source_type])}${j.source_ref ? ` ${j.source_ref}` : ''}</p>
      <p>${j.description}</p>${j.reference ? html`<p class="muted">${t('Reference')}: ${j.reference}</p>` : ''}
      ${rev ? html`<p>${t('Reverses')} <b class="mono">${rev.ref}</b>${j.reversal_reason ? ` · ${j.reversal_reason}` : ''}</p>` : ''}${by ? html`<p>${t('Reversed by')} <b class="mono">${by.ref}</b></p>` : ''}
      ${j.deleted_at ? html`<p class="neg">${icon('trash-2')} ${t('Deleted')} ${who(j.deleted_by)} · ${fmtDateTime(j.deleted_at)}${j.delete_reason ? ` · ${j.delete_reason}` : ''}</p>` : ''}
      ${from ? html`<p>${t('Edited version of')} <b class="mono">${from.ref}</b>${j.edit_reason ? ` · ${j.edit_reason}` : ''}</p>` : ''}${next ? html`<p>${t('Replaced by the edited entry')} <b class="mono">${next.ref}</b></p>` : ''}</section>
    <section class="small muted"><p>${t('Made by')} ${who(j.created_by) || '—'} · ${fmtDateTime(j.created_at)}</p>
      ${j.submitted_at ? html`<p>${t('Sent for approval')} ${who(j.submitted_by)} · ${fmtDateTime(j.submitted_at)}</p>` : ''}
      ${j.approved_at ? html`<p>${t('Approved by')} ${who(j.approved_by)} · ${fmtDateTime(j.approved_at)}</p>` : ''}
      ${j.posted_at ? html`<p>${t('Posted')} ${who(j.posted_by)} · ${fmtDateTime(j.posted_at)}</p>` : ''}</section></div>
    <table class="tbl"><thead><tr><th>${t('Account')}</th><th>${t('Memo')}</th><th>${t('Details')}</th><th class="num">${t('Debit')}</th><th class="num">${t('Credit')}</th></tr></thead><tbody>
      ${lines.map((l) => html`<tr><td>${acctLabel(acctById(l.account_id))}</td><td>${l.memo}</td>
        <td class="small">${[partyName(l), S.data.branches.find((b) => b.id === l.branch_id)?.code, l.vehicle_id ? plate(x.vehicles[l.vehicle_id]) : '', num(l.tax_base) ? `${t('VAT on')} ${money(l.tax_base, false)}` : ''].filter(Boolean).join(' · ')}</td>
        <td class="num">${num(l.debit) ? money(l.debit, false) : ''}</td><td class="num">${num(l.credit) ? money(l.credit, false) : ''}</td></tr>`)}</tbody>
      <tfoot><tr><th colspan="3">${t('Total')}</th><th class="num">${money(lines.reduce((s, l) => s + num(l.debit), 0), false)}</th><th class="num">${money(lines.reduce((s, l) => s + num(l.credit), 0), false)}</th></tr></tfoot></table>`;
};

export async function openJournal(id) {
  const j = S.data.journals.find((x) => x.id === id); if (!j) return;
  const lines = await journalLines(id);
  const me = S.me?.id;
  const manual = j.source_type === 'manual';
  const btn = (act, ic, label, cls = 'ghost') => html`<button class="btn ${cls}" data-act="${act}" data-id="${id}">${icon(ic)} ${t(label)}</button>`;
  const w = openModal({
    title: `${t('Journal entry')} · ${j.ref}`, wide: true,
    body: html`${journalBody(j, lines)}<div class="form-actions">
      ${btn('jprint', 'printer', 'Print')}${btn('jfiles', 'file-text', 'Documents')}
      ${editDeleteButtons(j, false)}
      ${j.status === 'pending' && S.can('journals', 'approve') && ![j.created_by, j.submitted_by].includes(me) ? html`${btn('jreject', 'undo-2', 'Send back to draft')}${btn('japprove', 'circle-check', 'Approve and post', 'primary')}` : ''}
      ${j.status === 'pending' && [j.created_by, j.submitted_by].includes(me) ? html`<span class="muted small">${t('Waiting for someone else to approve.')}</span>` : ''}
      ${manual && j.status === 'posted' && !j.reversal_of && S.can('journals', 'post') ? btn('jreverse', 'undo-2', 'Reverse', 'ghost danger') : ''}
      ${canDupJ(j) ? btn('jdup', 'copy', 'Duplicate') : ''}
      ${!manual && (j.status === 'posted' || (isAdmin() && !j.deleted_at)) ? html`<span class="muted small">${icon('info')} ${t('Made by the system: Edit and Delete open its document; change, void or delete the document there and the entry follows.')}</span>` : ''}</div>`,
  });
  wireActions(w, journalActions());
}

function journalActions() {
  const find = (id) => S.data.journals.find((x) => x.id === id);
  return {
    jprint: async (id) => { const j = find(id); printDoc(`Journal voucher · قيد يومية`, j.ref, html`${j.status !== 'posted' ? html`<p class="void-stamp">${j.status.toUpperCase()}</p>` : ''}${journalBody(j, await journalLines(id))}
      <div class="sign three"><div>Prepared by<br><small>${who(j.created_by)}</small></div><div>Approved by<br><small>${who(j.approved_by)}</small></div><div>Posted by<br><small>${who(j.posted_by)}</small></div></div>`, { date: j.entry_date }); },
    // v3.43: an entry made from a document shows (and adds to) the files of that document, plus any attached to the entry
    jfiles: (id) => {
      const j = find(id); const src = FILE_TABLE[j.source_type];
      if (src && S.data[src].some((r) => r.id === j.source_id)) openFiles(src, j.source_id, `${j.ref} · ${j.source_ref || t(SOURCE[j.source_type])}`, [['journals', id]]);
      else openFiles('journals', id, j.ref);
    },
    jedit: (id) => { closeModal(); openJournalEditor(find(id)); },
    jeditp: (id) => { closeModal(); openJournalEditor(find(id), 'posted'); },
    jdup: (id) => { closeModal(); openJournalEditor(find(id), 'copy'); },
    jdel: async (id) => {
      if (!(await confirmBox(`${t('Delete')} ${find(id).ref}?`, { okText: t('Yes, delete'), danger: true }))) return;
      try { await S.backend.rpc('delete_journal', { p_id: id }); toast(t('Deleted')); closeModal(); await reload('journals'); } catch (e) { fail(e); }
    },
    // v3.20: an entry waiting for approval goes back to draft, then opens in the editor
    jeditpend: async (id) => {
      if (!(await confirmBox(`${find(id).ref}: ${t('it goes back to draft so you can change it, and must be sent for approval again.')}`, { okText: t('Edit') }))) return;
      try { await S.backend.rpc('journal_to_draft', { p_id: id }); closeModal(); await reload('journals'); openJournalEditor(find(id)); } catch (e) { fail(e); }
    },
    // v3.20: delete a posted manual entry (admin / super admin): reversed on its own date, then hidden
    jdelp: (id) => {
      const j = find(id);
      askReason(`${t('Delete')} · ${j.ref}`, t('Yes, delete'), async (reason) => {
        const r = await S.backend.rpc('delete_posted_journal', { p_id: id, p_reason: reason });
        closeModal(); await reload('journals');
        toast(r.reversal ? `${j.ref} ${t('deleted')} · ${t('reversed by')} ${r.reversal}` : `${j.ref} ${t('deleted')}`);
      }, { label: j.status === 'posted' ? 'Reason for deleting (the entry is reversed on its own date, so it no longer counts anywhere)' : 'Reason for deleting' });
    },
    // v3.30: super admin deletes a Reverse-button reversal together with the entry it reverses
    jdelrev: (id) => {
      const j = find(id); const o = revOrigin(j);
      askReason(`${t('Delete')} · ${j.ref}`, t('Yes, delete'), async (reason) => {
        await S.backend.rpc('delete_posted_journal', { p_id: o.id, p_reason: reason });
        closeModal(); await reload('journals');
        toast(`${o.ref} + ${j.ref} ${t('deleted')}`);
      }, { label: `${t('A reversal is deleted together with the entry it reverses')} (${o.ref}). ${t('Both are hidden; they add up to zero, so no total changes. To bring')} ${o.ref} ${t('back into the books, use Duplicate on it.')} ${t('Reason for deleting')}` });
    },
    // v3.20: entries made from a document follow it: open the document to change or delete it there
    jdocedit: (id) => toDoc(find(id), 'change it there and the entry is corrected by itself.'),
    jdocdel: (id) => toDoc(find(id), 'delete, void or cancel it there and the entry is reversed by itself.'),
    japprove: async (id) => { try { await S.backend.rpc('approve_journal', { p_id: id, p_approve: true, p_note: '' }); toast(`${find(id).ref} · ${t('posted')}`); closeModal(); await reload('journals'); } catch (e) { fail(e); } },
    jreject: (id) => askReason(`${t('Send back to draft')} · ${find(id).ref}`, t('Send back'), async (note) => {
      await S.backend.rpc('approve_journal', { p_id: id, p_approve: false, p_note: note }); toast(t('Saved')); await reload('journals');
    }, { required: false, label: 'Note' }),
    jreverse: (id) => askReason(`${t('Reverse')} · ${find(id).ref}`, t('Reverse'), async (reason) => {
      await S.backend.rpc('reverse_journal', { p_id: id, p_date: null, p_reason: reason }); toast(t('Saved')); await reload('journals');
    }),
  };
}

const journalsTab = (el) => {
  const v = recordsView('journals', {
    headerExtra: () => (S.can('journals', 'write') ? html`<button class="btn primary" data-act="jnew">${icon('plus')} ${t('New journal entry')}</button>` : ''),
    presets: { pending: { label: 'Waiting for approval', alert: true, fn: (j) => j.status === 'pending' }, manual: { label: 'Manual entries', fn: (j) => j.source_type === 'manual' && !j.deleted_at },
      deleted: { label: 'Deleted', fn: (j) => !!j.deleted_at, hideEmpty: true },
      corrections: { label: 'Show corrections', fn: (j) => corrections().has(j.id), hideEmpty: true } },
    // v3.20: deleted entries (and their reversals) are hidden unless the Deleted chip is on.
    // v3.24: so is every other correction pair (an entry and the reversal that cancels it, made because its document or
    // the entry was edited or deleted) unless the Show corrections chip is on. Reverse-button reversals stay in the list.
    // v3.30 fix: a deleted entry and its reversal are a correction pair too; under the Deleted chip they show (before,
    // the chip counted them but the list stayed empty).
    hideRow: (j, st) => (!!j.deleted_at && !['deleted', 'corrections'].includes(st.preset))
      || (corrections().has(j.id) && st.preset !== 'corrections' && !(st.preset === 'deleted' && j.deleted_at)),
    beforeTable: () => html`<p class="muted small">${icon('info')} ${t('Rentals (when the car comes back), invoices, payments, bills, expenses, vouchers, staff fines and depreciation post here by themselves. Posted entries are never changed in place: a correction or a delete is a reversal, so the history stays.')}
      ${isAdmin() ? t('As an admin you can edit or delete a posted manual entry: an edit reverses it and posts the changed entry with a new number; a delete reverses it on its own date and hides both.') : ''}
      ${t('Edit and Delete on an entry made from a document open that document.')}
      ${t('An entry and the reversal that cancels it because it or its document was edited or deleted add up to zero: they are hidden here, in the General ledger and in their exports. Show corrections lists them.')}</p>`,
    rowActions: (j) => html`${actBtn('jview', j.id, 'eye', 'Open')}${actBtn('jfiles', j.id, 'file-text', 'Documents')}${editDeleteButtons(j)}${canDupJ(j) ? actBtn('jdup', j.id, 'copy', 'Duplicate') : ''}`,
  });
  v.wire(el, { jnew: () => openJournalEditor(), jview: (id) => openJournal(id), ...journalActions() });
  v.render(el); return () => v.render(el);
};

// ── Chart of accounts with balances ─────────────────────────────────────────
const DEFAULT_SUBTYPE = { asset: 'current_asset', liability: 'current_liability', equity: 'equity', income: 'income', expense: 'expense' };
const chartTab = (el) => {
  const v = recordsView('accounts', {
    beforeTable: () => html`<p class="muted small">${icon('info')} ${t('Any account can be a Main Account: add Sub-Accounts under it with the + button. A main account shows the total of its sub-accounts, in the statements too. The classification (asset, liability, equity, income or expense) is set on the main account and its sub-accounts follow it.')}
      ${t('An account with entries cannot be deleted: make it inactive instead.')} ${t('Balances are up to today; click one to open its ledger.')}</p>`,
    rowActions: (a) => (S.can('accounts', 'write') && a.active !== false ? actBtn('subacct', a.id, 'plus', 'Add sub-account') : ''),
    // v3.30 super admin Open / Duplicate: a copy gets the next free code under the same main account
    superTools: {
      hideFields: ['parent_id', 'name_ar', 'type', 'subtype'],
      copy: (v, a) => { const p = acctById(a.parent_id); return { ...v, code: p ? nextSubCode(p, S.data.accounts) : '', name: `${a.name} (${t('copy')})` }; },
      openExtra: (a) => (a.postable ? html`<p><a class="btn sm ghost" href="#/accounting?tab=ledger&account=${a.id}" data-close>${icon('list')} ${t('Open its ledger')}</a></p>` : ''),
    },
  });
  v.wire(el, {
    subacct: (id) => {
      const p = acctById(id); if (!p) return;
      v.openForm(null, { parent_id: p.id, type: p.type, subtype: p.subtype === 'other' ? DEFAULT_SUBTYPE[p.type] : p.subtype,
        code: nextSubCode(p, S.data.accounts), postable: true, active: true });
    },
  });
  const draw = () => v.render(el);
  S.data.gl_balance ||= {};
  S.backend.rpc('gl_balances', { p_from: null, p_to: null, p_branch: null }).then((rows) => {
    const map = {}; const byId = Object.fromEntries(S.data.accounts.map((a) => [a.id, a]));
    for (const r of rows) {
      const sign = ['asset', 'expense'].includes(r.type) ? 1 : -1;
      // headings show the total of the accounts under them
      for (let a = byId[r.account_id]; a; a = byId[a.parent_id]) map[a.id] = round2((map[a.id] || 0) + sign * num(r.closing));
    }
    S.data.gl_balance = map; draw();
  }).catch(fail);
  draw(); return draw;
};

// ── General ledger ──────────────────────────────────────────────────────────
const ledgerTab = (el, params) => {
  const st = { account: params?.get('account') || '', party: '', from: fyStart(), to: todayISO(), branch: '', corr: false, subs: true };
  let rows = null; let later = []; let earlier = false; let runNo = 0;
  // v3.44: a main account shows its own entries and those of its sub-accounts (like the statements), unless unticked.
  const hasSubs = (id) => S.data.accounts.some((a) => a.parent_id === id);
  const accts = () => S.data.accounts.filter((a) => !a.is_category && ((a.postable && a.active !== false) || hasSubs(a.id) || a.id === st.account)).sort((a, b) => a.code.localeCompare(b.code));
  const picked = () => (!st.account ? [null] : st.subs ? withSubs(st.account, S.data.accounts) : [st.account]);
  const multi = () => picked().length > 1;
  const nextDay = (d) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const fetchAll = async (args) => mergeLedgers(await Promise.all(picked().map((a) => S.backend.rpc('gl_ledger', { ...args, p_account: a }))));
  // Vouchers of this supplier / employee / account that are not in the ledger because nobody posted or approved them yet
  const waiting = () => {
    const ids = picked(); const [pt, pid] = st.party ? st.party.split(':') : [];
    const mapped = (k) => S.data.gl_mappings.find((m) => m.key === k)?.account_id;
    return S.data.vouchers.filter((v) => ['draft', 'pending'].includes(v.status)
      && (!st.party || (pt === 'supplier' && v.supplier_id === pid) || (pt === 'employee' && v.employee_id === pid))
      && (!st.account || ids.includes(v.cash_account_id || mapped(`cash_${v.method}`)) || ids.includes(v.account_id || (v.party_type === 'supplier' ? S.data.suppliers.find((s) => s.id === v.supplier_id)?.payable_account_id || mapped('ap') : ''))));
  };
  const run = async () => {
    const no = ++runNo;
    later = []; earlier = false;
    if (!st.account && !st.party) { rows = null; draw(); return; }
    const [pt, pid] = st.party ? st.party.split(':') : [null, null];
    const args = { p_from: st.from || null, p_to: st.to || null, p_branch: st.branch || null, p_party_type: pt, p_party: pid };
    // v3.24: correction pairs are left out unless Show corrections is ticked (the database before the v3.24 SQL shows them all)
    let got;
    try { got = await fetchAll(st.corr ? { ...args, p_corrections: true } : args); }
    catch (e) {
      if (st.corr) { try { got = await fetchAll(args); } catch (e2) { fail(e2); got = []; } } else { fail(e); got = []; }
    }
    if (no !== runNo) return;   // another account or date was picked meanwhile
    rows = got; draw();
    // v3.44: say so when there are entries outside the dates, instead of only "No entries in this period"
    try {
      const real = (l) => l.filter((r) => !r.is_opening);
      const after = st.to ? real(await fetchAll({ ...args, p_from: nextDay(st.to), p_to: null })) : [];
      const before = st.from && !real(got).length ? real(await fetchAll({ ...args, p_from: null, p_to: null })).some((r) => r.entry_date < st.from) : false;
      if (no !== runNo) return;
      later = after; earlier = before;
      if (after.length || before) draw();
    } catch (e) { console.warn('ledger dates', e); }
  };
  const title = () => [acctLabel(acctById(st.account)), partyOptions().find(([k]) => k === st.party)?.[1]].filter(Boolean).join(' · ');
  const cols = () => [
    { label: 'Date', cell: (r) => (r.is_opening ? '' : fmtDate(r.entry_date)), csv: (r) => r.entry_date },
    { label: 'Entry', cell: (r) => (r.journal_id ? html`<a href="#" data-act="jview" data-id="${r.journal_id}" class="mono">${r.ref}</a>` : ''), csv: (r) => r.ref },
    { label: 'Description', cell: (r) => html`${r.is_opening ? html`<b>${t('Opening balance')}</b>` : r.description}${r.memo ? html`<small class="muted block">${r.memo}</small>` : ''}`, csv: (r) => (r.is_opening ? 'Opening balance' : `${r.description}${r.memo ? ` · ${r.memo}` : ''}`) },
    ...(st.account && !multi() ? [] : [{ label: 'Account', cell: (r) => (r.account_id ? acctLabel(acctById(r.account_id)) : ''), csv: (r) => (r.account_id ? acctLabel(acctById(r.account_id)) : '') }]),
    { label: 'Debit', cell: (r) => (num(r.debit) ? money(r.debit, false) : ''), cls: 'num', csv: (r) => r.debit },
    { label: 'Credit', cell: (r) => (num(r.credit) ? money(r.credit, false) : ''), cls: 'num', csv: (r) => r.credit },
    { label: 'Balance', cell: (r) => html`<b>${money(r.balance, false)}</b>`, cls: 'num', csv: (r) => r.balance },
  ];
  const notes = () => {
    if (rows == null) return '';
    const w = waiting(); const uniq = [...new Map(later.map((r) => [r.journal_id, r])).values()];
    const [pt, pid] = st.party ? st.party.split(':') : [];
    return html`
      ${uniq.length ? html`<p class="small neg">${icon('triangle-alert')} ${t('Dated after the "To" date, so not in this list')} (${uniq.length}): ${uniq.slice(0, 5).map((r) => `${r.ref} (${fmtDate(r.entry_date)})`).join(', ')}${uniq.length > 5 ? ' …' : ''}. <button type="button" class="btn sm ghost" data-act="lafter">${t('Show them')}</button></p>` : ''}
      ${earlier ? html`<p class="small">${icon('info')} ${t('There are entries before the "From" date.')} <button type="button" class="btn sm ghost" data-act="lbefore">${t('Show them')}</button></p>` : ''}
      ${w.length ? html`<p class="small neg">${icon('triangle-alert')} ${t('Not in the ledger yet, still a draft or waiting for approval')}: ${w.slice(0, 5).map((v) => `${v.ref} · ${money(v.amount_base ?? v.amount)} (${t(v.status)})`).join(', ')}${w.length > 5 ? ' …' : ''}. <a href="#/vouchers">${t('Open vouchers')}</a></p>` : ''}
      ${pt === 'supplier' && !st.account ? html`<p class="muted small">${icon('info')} ${t('This lists every line that names the supplier, also the cost side of a bill. For what is owed to them, open the')} <a href="#/accounts?tab=suppliers&open=${pid}">${t('Statement of account')}</a>.</p>` : ''}`;
  };
  const draw = () => {
    el.innerHTML = html`<div class="toolbar wrap">
      <label class="mini-select">${t('Account')}<select data-k="account"><option value="">—</option>${accts().map((a) => html`<option value="${a.id}" ${st.account === a.id ? 'selected' : ''}>${acctLabel(a)}</option>`)}</select></label>
      ${st.account && hasSubs(st.account) ? html`<label class="mini-select"><input type="checkbox" data-k="subs" ${st.subs ? 'checked' : ''}> ${t('With sub-accounts')}</label>` : ''}
      <label class="mini-select">${t('Customer / supplier / employee')}<select data-k="party"><option value="">—</option>${partyOptions().map(([k, l]) => html`<option value="${k}" ${st.party === k ? 'selected' : ''}>${l}</option>`)}</select></label>
      <label class="mini-select">${t('Branch')}<select data-k="branch"><option value="">${t('All')}</option>${S.data.branches.map((b) => html`<option value="${b.id}" ${st.branch === b.id ? 'selected' : ''}>${b.code}</option>`)}</select></label>
      <label class="mini-select">${t('From')}<input type="date" data-k="from" value="${st.from}"></label><label class="mini-select">${t('To')}<input type="date" data-k="to" value="${st.to}"></label>
      <label class="mini-select" title="${t('An entry and the reversal that cancels it because it or its document was edited or deleted. They add up to zero.')}"><input type="checkbox" data-k="corr" ${st.corr ? 'checked' : ''}> ${t('Show corrections')}</label>
      ${rows?.length ? html`<button class="btn ghost" data-act="lprint">${icon('printer')} ${t('Print')}</button><button class="btn ghost" data-act="lcsv">${icon('download')} ${t('Export CSV')}</button>` : ''}</div>
      ${rows == null ? empty('Pick an account, or a customer, supplier or employee', 'search') : table(rows, cols(), { empty: 'No entries in this period', actions: isAdmin() ? ledgerActions : null })}
      ${notes()}`.toString();
  };
  // v3.30: the super admin gets Open, Edit, Delete and Duplicate of each line's entry, as in Journal entries
  const ledgerActions = (r) => { const j = r.journal_id && S.data.journals.find((x) => x.id === r.journal_id); if (!j) return '';
    return html`${actBtn('jview', j.id, 'eye', 'Open')}${actBtn('jfiles', j.id, 'file-text', 'Documents')}${editDeleteButtons(j)}${canDupJ(j) ? actBtn('jdup', j.id, 'copy', 'Duplicate') : ''}`; };
  el.addEventListener('change', (e) => { const k = e.target.dataset.k; if (k) { st[k] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; run(); } });
  const corrNote = () => (st.corr ? 'corrections shown' : 'corrections hidden');
  wireActions(el, {
    ...journalActions(),
    jview: (id) => openJournal(id),
    lafter: () => { st.to = later.reduce((m, r) => (r.entry_date > m ? r.entry_date : m), st.to); run(); },
    lbefore: () => { st.from = ''; run(); },
    lprint: () => printDoc('General ledger · دفتر الأستاذ', '', html`<p><b>${title()}</b> · ${fmtDate(st.from)} – ${fmtDate(st.to)} · ${t(corrNote())}</p>${table(rows, cols().map((c) => ({ ...c, cell: (r) => (c.label === 'Entry' ? r.ref : c.cell(r)) })))}`, { landscape: true }),
    lcsv: () => exportCsv(`ledger-${todayISO()}.csv`, `General ledger · ${title()}`, rows, cols().map((c) => ({ label: t(c.label), csv: c.csv })), { period: `${fmtDate(st.from)} – ${fmtDate(st.to)} · ${corrNote()}` }),
  });
  // after a change to the entries (an edit or a delete from here), run the ledger again
  let seen = S.data.journals;
  run(); return () => { if (S.data.journals !== seen) { seen = S.data.journals; if (rows) run(); } };
};

// ── Financial statements ────────────────────────────────────────────────────
// Trial balance: debits must equal credits for the period, and the opening and closing balances must each add up to zero.
export function tbStatus(out) {
  const off = (x) => round2(num(x.debit) - num(x.credit)) || round2(num(x.opening)) || round2(num(x.closing));
  const ok = html`<p class="pos small">${icon('circle-check')} ${t('Debits equal credits.')}</p>`;
  const bad = (x) => html`<p class="neg">${icon('triangle-alert')} ${t('Debits and credits differ!')} ${t('Difference')} ${money(round2(num(x.debit) - num(x.credit)))}${round2(num(x.closing)) ? ` · ${t('Closing balances add up to')} ${money(x.closing)}` : ''}</p>`;
  if (!out.branch) return off(out.tot) ? bad(out.tot) : ok;
  const diff = round2(num(out.tot.debit) - num(out.tot.credit));
  return html`<p class="muted small">${icon('info')} ${t('This branch shows only the lines tagged with it. VAT, supplier payables and payments not linked to an agreement have no branch, so one branch on its own does not have to balance.')}
    ${diff ? html` ${t('Lines of this branch: debits minus credits')} ${money(diff)}.` : ''}</p>
    ${off(out.company) ? html`<p class="neg">${icon('triangle-alert')} ${t('Whole company')}: ${t('Debits and credits differ!')} ${t('Difference')} ${money(round2(out.company.debit - out.company.credit))}</p>`
    : html`<p class="pos small">${icon('circle-check')} ${t('Whole company')}: ${t('Debits equal credits.')}</p>`}`;
}
// v3.18 Sub-account balances consolidated under their main accounts. rows: balance rows of accounts that can be posted to;
// val(row) → { key: number }. Returns lines in tree order: a main account (kind 'main') carries the total of everything
// under it, then its own entries (kind 'own', when it was posted to as well) and its sub-accounts one level deeper.
// Classification headings (1000 Assets …) are left out: the statement's own headings already show them.
// mainOnly: one line per top main account with its total.
export function accountTree(rows, accounts, val, { mainOnly = false } = {}) {
  const byId = Object.fromEntries(accounts.map((a) => [a.id, a]));
  const nodes = new Map(); const tops = [];
  const add = (into, v) => { for (const [k, x] of Object.entries(v)) into[k] = round2(num(into[k]) + num(x)); };
  const node = (a) => {
    if (!nodes.has(a.id)) {
      const n = { acct: a, vals: {}, own: null, kids: [] }; nodes.set(a.id, n);
      const p = byId[a.parent_id];
      if (p && !p.is_category) node(p).kids.push(n); else tops.push(n);
    }
    return nodes.get(a.id);
  };
  for (const b of rows) {
    const a = byId[b.account_id] || { id: b.account_id, code: b.code, name: b.name, parent_id: b.parent_id };
    const v = val(b); const n = node(a); n.own = { ...v };
    for (let x = n.acct, d = 0; x && !x.is_category && d < 25; x = byId[x.parent_id], d++) add(node(x).vals, v);
  }
  const code = (a, b) => String(a.acct.code).localeCompare(String(b.acct.code), undefined, { numeric: true });
  const out = [];
  const walk = (n, depth) => {
    if (mainOnly || !n.kids.length) { out.push({ acct: n.acct, vals: n.vals, kind: n.kids.length ? 'main' : 'leaf', depth }); return; }
    out.push({ acct: n.acct, vals: n.vals, kind: 'main', depth });
    if (n.own) out.push({ acct: n.acct, vals: n.own, kind: 'own', depth: depth + 1 });
    n.kids.sort(code).forEach((k) => walk(k, depth + 1));
  };
  tops.sort(code).forEach((n) => walk(n, 0));
  return out;
}
const treeLabel = (n) => `${n.acct.code} ${n.acct.name}${n.kind === 'own' ? ` · ${t('posted directly')}` : ''}`;
const REPORTS = [['tb', 'Trial balance'], ['pl', 'Profit & loss'], ['bs', 'Balance sheet'], ['cf', 'Cash flow'], ['vat', 'VAT return'], ['soa', 'Statement of account']];
// v3.16 Statement of account: the accounts with entries, grouped under their main account (the heading above them),
// with opening balance, debits, credits and closing balance, a subtotal per main account and a grand total.
// Picking a main account shows only the accounts under it (at any depth).
export function statementOfAccount(rows, accounts, main = '') {
  const byId = Object.fromEntries(accounts.map((a) => [a.id, a]));
  const under = (a, h) => { for (let x = byId[a.parent_id]; x; x = byId[x.parent_id]) if (x.id === h) return true; return false; };
  const used = rows.filter((b) => b.postable && (num(b.opening) || num(b.debit) || num(b.credit)) && (!main || under(b, main)));
  const groups = new Map();
  for (const b of used) {
    const key = b.parent_id && byId[b.parent_id] ? b.parent_id : `type:${b.type}`;
    if (!groups.has(key)) groups.set(key, { key, head: byId[b.parent_id] || null, type: b.type, rows: [] });
    groups.get(key).rows.push(b);
  }
  const sum = (list, k) => round2(list.reduce((a, b) => a + num(b[k]), 0)) || 0;   // || 0: no "-0.00"
  const tot = (list) => ({ opening: sum(list, 'opening'), debit: sum(list, 'debit'), credit: sum(list, 'credit'), closing: sum(list, 'closing') });
  const out = [...groups.values()].sort((a, b) => (a.head?.code || `~${a.type}`).localeCompare(b.head?.code || `~${b.type}`))
    .map((g) => ({ ...g, rows: g.rows.sort((a, b) => a.code.localeCompare(b.code)), total: tot(g.rows) }));
  return { groups: out, total: tot(used) };
}
const statementsTab = (el, params) => {
  const st = { r: params?.get('r') || 'tb', from: fyStart(), to: todayISO(), branch: '', main: '', detail: 'all' };
  let out = null;
  const line = (label, amount, cls = '', indent = 0) => ({ label, amount: amount == null ? null : round2(amount) || 0, cls, indent });
  // the accounts of one statement section, each sub-account under its main account
  const tree = (list, amt, indent = 1) => accountTree(list, S.data.accounts, (b) => ({ amount: amt(b) }), { mainOnly: st.detail === 'main' })
    .map((n) => line(treeLabel(n), n.vals.amount, n.kind === 'main' ? 'grp' : '', indent + n.depth));
  async function build() {
    const R = (a) => S.backend.rpc('gl_balances', a);
    if (st.r === 'tb') {
      const rows = (await R({ p_from: st.from, p_to: st.to, p_branch: st.branch || null })).filter((b) => b.postable && (b.opening || b.debit || b.credit));
      const tot = (k) => round2(rows.reduce((s, b) => s + num(b[k]), 0)) || 0;   // || 0: no "-0.00"
      // A branch shows only the lines tagged with it. VAT, supplier payables and payments not linked to an agreement carry
      // no branch, so one branch on its own need not balance: the whole company must.
      let company = null;
      if (st.branch) {
        const all = await R({ p_from: st.from, p_to: st.to, p_branch: null });
        const t2 = (k) => round2(all.reduce((s, b) => s + num(b[k]), 0));
        company = { debit: t2('debit'), credit: t2('credit'), opening: t2('opening'), closing: t2('closing') };
      }
      const K = ['opening', 'debit', 'credit', 'closing'];
      const lines = accountTree(rows, S.data.accounts, (b) => Object.fromEntries(K.map((k) => [k, num(b[k])])), { mainOnly: st.detail === 'main' })
        .map((n) => ({ code: n.acct.code, name: treeLabel(n).slice(String(n.acct.code).length + 1), depth: n.depth, kind: n.kind, ...Object.fromEntries(K.map((k) => [k, n.vals[k] || 0])) }));
      return { kind: 'tb', rows: lines, branch: !!st.branch, company, tot: { opening: tot('opening'), debit: tot('debit'), credit: tot('credit'), closing: tot('closing') } };
    }
    if (st.r === 'pl') {
      const rows = (await R({ p_from: st.from, p_to: st.to, p_branch: st.branch || null })).filter((b) => b.postable && ['income', 'expense'].includes(b.type));
      const mv = (b) => (b.type === 'income' ? -1 : 1) * round2(num(b.debit) - num(b.credit));
      const grp = (f) => rows.filter(f).filter((b) => mv(b));
      const rev = grp((b) => b.type === 'income' && b.subtype !== 'other_income'); const oth = grp((b) => b.subtype === 'other_income'); const exp = grp((b) => b.type === 'expense');
      const s = (l) => round2(l.reduce((a, b) => a + mv(b), 0));
      const L = [line('Revenue', null, 'head'), ...tree(rev, mv), line('Total revenue', s(rev), 'sub'),
        ...(oth.length ? [line('Other income', null, 'head'), ...tree(oth, mv), line('Total other income', s(oth), 'sub')] : []),
        line('Expenses', null, 'head'), ...tree(exp, mv), line('Total expenses', s(exp), 'sub'),
        line(s(rev) + s(oth) - s(exp) >= 0 ? 'Net profit' : 'Net loss', s(rev) + s(oth) - s(exp), 'total')];
      return { kind: 'lines', lines: L };
    }
    if (st.r === 'bs') {
      const fy = fyStart(st.to);
      const rows = (await R({ p_from: fy, p_to: st.to, p_branch: null })).filter((b) => b.postable);
      const bal = (b) => (b.type === 'asset' ? 1 : -1) * num(b.closing);
      const pick = (f) => rows.filter(f).filter((b) => round2(bal(b)));
      const s = (l) => round2(l.reduce((a, b) => a + bal(b), 0));
      const pnl = rows.filter((b) => ['income', 'expense'].includes(b.type));
      const prior = round2(-pnl.reduce((a, b) => a + num(b.opening), 0)); const current = round2(-pnl.reduce((a, b) => a + num(b.debit) - num(b.credit), 0));
      const cur = pick((b) => b.type === 'asset' && !['fixed_asset', 'accumulated_depreciation'].includes(b.subtype)); const fixed = pick((b) => ['fixed_asset', 'accumulated_depreciation'].includes(b.subtype));
      const curL = pick((b) => b.type === 'liability' && b.subtype !== 'long_term_liability'); const longL = pick((b) => b.subtype === 'long_term_liability');
      const eq = pick((b) => b.type === 'equity');
      const assets = s(cur) + s(fixed); const liab = s(curL) + s(longL); const equity = s(eq) + prior + current;
      const L = [line('Assets', null, 'head'), line('Current assets', null, 'head2'), ...tree(cur, bal),
        line('Fixed assets', null, 'head2'), ...tree(fixed, bal), line('Total assets', assets, 'total'),
        line('Liabilities', null, 'head'), ...tree([...curL, ...longL], bal), line('Total liabilities', liab, 'sub'),
        line('Equity', null, 'head'), ...tree(eq, bal), line('Profit of earlier years (not yet closed)', prior, '', 1), line('Profit this financial year', current, '', 1),
        line('Total equity', equity, 'sub'), line('Total liabilities and equity', liab + equity, 'total')];
      return { kind: 'lines', lines: L, check: round2(assets - liab - equity), asOf: st.to };
    }
    if (st.r === 'cf') {
      const rows = await S.backend.rpc('gl_cash_flow', { p_from: st.from, p_to: st.to });
      const sec = (k) => rows.filter((r) => r.section === k); const s = (l) => round2(l.reduce((a, r) => a + num(r.amount), 0));
      const opening = num(sec('opening_cash')[0]?.amount); const closing = num(sec('closing_cash')[0]?.amount);
      const parts = [['operating', 'Operating activities'], ['investing', 'Investing activities'], ['financing', 'Financing activities']];
      const L = [line('Cash and bank at the start', opening, 'sub'), ...parts.flatMap(([k, label]) => [line(label, null, 'head'),
        ...sec(k).sort((a, b) => a.code.localeCompare(b.code)).map((r) => line(`${r.code} ${r.name}`, r.amount, '', 1)), line(`Net cash from ${label.toLowerCase()}`, s(sec(k)), 'sub')]),
      line('Net change in cash', s(rows.filter((r) => !r.section.endsWith('_cash'))), 'sub'), line('Cash and bank at the end', closing, 'total')];
      return { kind: 'lines', lines: L, check: round2(opening + s(rows.filter((r) => !r.section.endsWith('_cash'))) - closing) };
    }
    if (st.r === 'soa') {
      const rows = await R({ p_from: st.from, p_to: st.to, p_branch: st.branch || null });
      return { kind: 'soa', ...statementOfAccount(rows, S.data.accounts, st.main) };
    }
    const v = await S.backend.rpc('vat_return', { p_from: st.from, p_to: st.to });
    return { kind: 'vat', v };
  }
  const run = async () => { out = null; draw(); try { out = await build(); } catch (e) { fail(e); out = { kind: 'error' }; } draw(); };
  const label = () => t(REPORTS.find(([k]) => k === st.r)[1]);
  const period = () => (st.r === 'bs' ? `${t('As at')} ${fmtDate(st.to)}` : `${fmtDate(st.from)} – ${fmtDate(st.to)}`);
  const tbCols = [{ label: 'Account', cell: (b) => html`<span style="padding-inline-start:${(b.depth || 0) * 18}px">${b.code} ${b.name}</span>`, csv: (b) => `${'  '.repeat(b.depth || 0)}${b.code} ${b.name}`.trimEnd() },
    ...['opening', 'debit', 'credit', 'closing'].map((k) => ({ label: k === 'opening' ? 'Opening' : k === 'closing' ? 'Closing' : k === 'debit' ? 'Debit' : 'Credit', cell: (b) => money(b[k], false), cls: 'num', csv: (b) => b[k] }))];
  const view = () => {
    if (!out) return html`<p class="muted">${t('Loading…')}</p>`;
    if (out.kind === 'error') return '';
    if (out.kind === 'tb') {
      return html`${table(out.rows.length ? [...out.rows, { code: '', name: t('Total'), kind: 'total', ...out.tot }] : [], tbCols,
        { empty: 'No entries in this period', rowAttr: (b) => (b.kind === 'main' ? raw('class="tb-main"') : b.kind === 'total' ? raw('class="tb-total"') : '') })}
        ${st.detail === 'all' && out.rows.some((b) => b.kind === 'main') ? html`<p class="muted small">${icon('info')} ${t('Main accounts in bold show the total of their sub-accounts; the total at the bottom counts each amount once.')}</p>` : ''}
        ${tbStatus(out)}`;
    }
    if (out.kind === 'soa') {
      if (!out.groups.length) return empty('No entries in this period');
      const n = (x) => money(x, false);
      const cells = (x) => html`<td class="num">${n(x.opening)}</td><td class="num">${n(x.debit)}</td><td class="num">${n(x.credit)}</td><td class="num">${n(x.closing)}</td>`;
      return html`<div class="table-wrap"><table class="tbl soa"><thead><tr><th>${t('Account')}</th><th class="num">${t('Opening')}</th><th class="num">${t('Debit')}</th><th class="num">${t('Credit')}</th><th class="num">${t('Closing')}</th></tr></thead><tbody>
        ${out.groups.map((g) => html`<tr class="stmt-head"><td colspan="5">${g.head ? `${g.head.code} ${g.head.name}` : t(g.type)}</td></tr>
          ${g.rows.map((b) => html`<tr><td style="padding-inline-start:30px"><a href="#/accounting?tab=ledger&account=${b.account_id}">${b.code} ${b.name}</a></td>${cells(b)}</tr>`)}
          <tr class="stmt-sub"><td>${t('Total')} ${g.head ? g.head.name : t(g.type)}</td>${cells(g.total)}</tr>`)}
        <tr class="stmt-total"><td>${t('Grand total')}</td>${cells(out.total)}</tr></tbody></table></div>
        <p class="muted small">${icon('info')} ${t('Balances are debits minus credits: a minus sign is a credit balance (income, money owed to others). Click an account to open its ledger.')}</p>`;
    }
    if (out.kind === 'vat') {
      const v = out.v; const b = (n, l, base, vat) => html`<tr><td class="mono">${n}</td><td>${t(l)}</td><td class="num">${base == null ? '' : money(base, false)}</td><td class="num">${vat == null ? '' : money(vat, false)}</td></tr>`;
      return html`<div class="table-wrap"><table class="tbl"><thead><tr><th>${t('Box')}</th><th>${t('Description')}</th><th class="num">${t('Amount')}</th><th class="num">${t('VAT')}</th></tr></thead><tbody>
        ${b('1', `Standard rated supplies in ${v.emirate}`, v.box1_base, v.box1_vat)}${b('4/5', 'Zero-rated and exempt supplies (income without VAT)', v.box4_5_base, null)}
        ${b('8', 'Total sales', round2(v.box1_base + v.box4_5_base), v.box1_vat)}${b('9', 'Standard rated expenses', v.box9_base, v.box9_vat)}
        ${b('12', 'Total VAT due', null, v.box12_due)}${b('13', 'Recoverable VAT', null, v.box13_recoverable)}</tbody>
        <tfoot><tr><th class="mono">14</th><th>${v.box14_net >= 0 ? t('Net VAT payable') : t('Net VAT refundable')}</th><th></th><th class="num">${money(Math.abs(v.box14_net), false)}</th></tr></tfoot></table></div>
        <p class="muted small">${icon('info')} ${t('Figures come from the VAT accounts in the ledger. Check them against your FTA return before filing; reverse charge and other emirates are not split out.')}</p>`;
    }
    return html`<div class="table-wrap"><table class="tbl statement"><tbody>${out.lines.map((l) => html`<tr class="${l.cls}"><td style="padding-inline-start:${12 + l.indent * 18}px">${t(l.label)}</td>
      <td class="num">${l.amount == null ? '' : money(l.amount, false)}</td></tr>`)}</tbody></table></div>
      ${out.check != null ? (out.check === 0 ? html`<p class="pos small">${icon('circle-check')} ${st.r === 'bs' ? t('Assets equal liabilities plus equity.') : t('Matches the cash and bank accounts.')}</p>` : html`<p class="neg">${t('Out of balance by')} ${money(out.check)}</p>`) : ''}`;
  };
  const soaCsv = () => [out.groups.flatMap((g) => [...g.rows.map((b) => ({ main: g.head ? `${g.head.code} ${g.head.name}` : g.type, acct: `${b.code} ${b.name}`, ...b })),
    { main: g.head ? `${g.head.code} ${g.head.name}` : g.type, acct: 'Total', ...g.total }]).concat([{ main: 'Grand total', acct: '', ...out.total }]),
  [{ label: t('Main Account'), csv: (r) => r.main }, { label: t('Account'), csv: (r) => r.acct }, ...['opening', 'debit', 'credit', 'closing'].map((k) => ({ label: t(k[0].toUpperCase() + k.slice(1)), csv: (r) => r[k] }))]];
  const csvRows = () => (out.kind === 'soa' ? soaCsv() : out.kind === 'tb' ? [[...out.rows, { code: '', name: 'Total', ...out.tot }], tbCols.map((c) => ({ label: t(c.label), csv: c.csv }))]
    : out.kind === 'vat' ? [Object.entries(out.v).filter(([k]) => k.startsWith('box')).map(([k, v]) => ({ k, v })), [{ label: 'Box', csv: (r) => r.k }, { label: 'Amount', csv: (r) => r.v }]]
      : [out.lines, [{ label: t('Line'), csv: (l) => `${'  '.repeat(l.indent)}${t(l.label)}` }, { label: t('Amount'), csv: (l) => l.amount ?? '' }]]);
  const draw = () => {
    el.innerHTML = html`<div class="toolbar wrap"><div class="chips">${REPORTS.map(([k, l]) => html`<button class="chip ${st.r === k ? 'on' : ''}" data-act="rep" data-id="${k}">${t(l)}</button>`)}</div></div>
      <div class="toolbar wrap">${st.r !== 'bs' ? html`<label class="mini-select">${t('From')}<input type="date" data-k="from" value="${st.from}"></label>` : ''}
        <label class="mini-select">${st.r === 'bs' ? t('As at') : t('To')}<input type="date" data-k="to" value="${st.to}"></label>
        ${st.r === 'soa' ? html`<label class="mini-select">${t('Main Account')}<select data-k="main"><option value="">${t('All')}</option>${S.data.accounts.filter((a) => S.data.accounts.some((x) => x.parent_id === a.id)).sort((a, b) => a.code.localeCompare(b.code))
          .map((a) => html`<option value="${a.id}" ${st.main === a.id ? 'selected' : ''}>${a.code} ${a.name}</option>`)}</select></label>` : ''}
        ${['tb', 'pl', 'bs'].includes(st.r) ? html`<label class="mini-select">${t('Show')}<select data-k="detail"><option value="all" ${st.detail === 'all' ? 'selected' : ''}>${t('Main accounts and sub-accounts')}</option>
          <option value="main" ${st.detail === 'main' ? 'selected' : ''}>${t('Main accounts only')}</option></select></label>` : ''}
        ${['tb', 'pl', 'soa'].includes(st.r) ? html`<label class="mini-select">${t('Branch')}<select data-k="branch"><option value="">${t('All')}</option>${S.data.branches.map((b) => html`<option value="${b.id}" ${st.branch === b.id ? 'selected' : ''}>${b.code}</option>`)}</select></label>` : ''}
        ${out && out.kind !== 'error' ? html`<button class="btn ghost" data-act="sprint">${icon('printer')} ${t('Print')}</button><button class="btn ghost" data-act="scsv">${icon('download')} ${t('Export CSV')}</button>` : ''}</div>
      <h2>${label()} <small class="muted">${period()}</small></h2>${view()}
      ${st.r === 'pl' && st.branch && out && out.kind !== 'error' ? html`<p class="muted small">${icon('info')} ${t('A branch profit & loss has only income and costs tagged with that branch: costs not linked to a car or an agreement are in the whole-company figures only.')}</p>` : ''}`.toString();
  };
  el.addEventListener('change', (e) => { const k = e.target.dataset.k; if (k) { st[k] = e.target.value; run(); } });
  wireActions(el, {
    rep: (k) => { st.r = k; history.replaceState(null, '', `#/accounting?tab=statements&r=${k}`); run(); },
    sprint: () => printDoc(`${label()}`, '', html`<p><b>${period()}</b>${st.branch ? ` · ${S.data.branches.find((b) => b.id === st.branch)?.name}` : ''}</p>${view()}`, { date: st.to }),
    scsv: () => { const [rows, cols] = csvRows(); exportCsv(`${st.r}-${todayISO()}.csv`, label(), rows, cols, { period: period() }); },
  });
  run(); return () => {};
};

// ── VAT check: every transaction's VAT treatment, and the ones where VAT looks wrong ─────────
const TREAT = { inclusive: 'Price includes VAT', exclusive: 'VAT added on top', none: 'No VAT', manual: 'Amount and VAT typed separately' };
const DOC = { rental: 'Rental agreement', invoice: 'Invoice', bill: 'Supplier bill', expense: 'Expense' };
const LINK = { rental: (id) => `#/rentals?open=${id}`, invoice: () => '#/invoices', bill: () => '#/bills', expense: () => '#/expenses' };
const vatCheckTab = (el) => {
  const st = { show: 'issues', source: '' };
  let rows = null;
  const load = async () => { try { rows = await S.backend.rpc('vat_check'); } catch (e) { fail(e); rows = []; } draw(); };
  const list = () => (rows || []).filter((r) => (st.show === 'all' || r.issue) && (!st.source || r.source === st.source));
  const cols = [
    { label: 'Document', cell: (r) => html`<a class="mono" href="${LINK[r.source](r.id)}">${r.ref}</a><small class="muted block">${t(DOC[r.source])} · ${fmtDate(r.doc_date)}</small>`, csv: (r) => `${r.source} ${r.ref}` },
    { label: 'Party', cell: (r) => html`${r.party || '—'}<small class="muted block">${t(r.status)}</small>`, csv: (r) => r.party },
    { label: 'VAT treatment', cell: (r) => html`${badge(r.treatment === 'none' ? 'cancelled' : r.treatment === 'manual' ? 'pending' : 'available', t(TREAT[r.treatment]))}<small class="muted block">${num(r.vat_rate)}%</small>`, csv: (r) => r.treatment },
    { label: 'Before VAT', cell: (r) => money(r.net, false), cls: 'num', csv: (r) => r.net },
    { label: 'VAT', cell: (r) => money(r.vat, false), cls: 'num', csv: (r) => r.vat },
    { label: 'Total', cell: (r) => html`<b>${money(r.total, false)}</b>`, cls: 'num', csv: (r) => r.total },
    { label: 'Check', cell: (r) => (r.issue ? html`${badge(r.severity === 'error' ? 'overdue' : 'pending', t(r.severity === 'error' ? 'Wrong' : 'Check'))}<small class="block">${r.message}</small>
        ${r.fix_mode ? html`<small class="muted block">${t('Fix')}: ${t('price includes VAT')} → ${money(r.new_net, false)} + ${t('VAT')} ${money(r.new_vat, false)} = <b>${money(r.new_total, false)}</b></small>` : ''}`
      : html`${badge('available', t('OK'))}`), csv: (r) => r.message || 'OK' },
  ];
  const draw = () => {
    const all = rows || []; const errors = all.filter((r) => r.severity === 'error').length; const checks = all.filter((r) => r.severity === 'check').length;
    el.innerHTML = html`<p class="muted small">${icon('info')} ${t('Every rental agreement, open invoice, open supplier bill and expense with its VAT treatment. "Wrong" marks VAT that was miscalculated, for example 5% added on top of a car price that already includes VAT. "Check" marks documents to look at, for example an agreement without VAT. Fix applies the correction shown and re-posts the ledger entry.')}</p>
      <div class="kpis sm"><div class="kpi"><span>${t('Documents')}</span><b>${all.length}</b></div><div class="kpi"><span>${t('Wrong')}</span><b class="${errors ? 'neg' : ''}">${errors}</b></div><div class="kpi"><span>${t('Check')}</span><b>${checks}</b></div>
        ${['inclusive', 'exclusive', 'none', 'manual'].map((k) => html`<div class="kpi"><span>${t(TREAT[k])}</span><b>${all.filter((r) => r.treatment === k).length}</b></div>`)}</div>
      <div class="toolbar wrap"><div class="chips">${[['issues', 'Wrong or to check'], ['all', 'All transactions']].map(([k, l]) => html`<button class="chip ${st.show === k ? 'on' : ''}" data-act="vshow" data-id="${k}">${t(l)}</button>`)}</div>
        <label class="mini-select">${t('Kind')}<select data-vsrc><option value="">${t('All')}</option>${Object.entries(DOC).map(([k, l]) => html`<option value="${k}" ${st.source === k ? 'selected' : ''}>${t(l)}</option>`)}</select></label>
        <button class="btn ghost" data-act="vreload">${icon('refresh-cw')} ${t('Refresh')}</button>
        ${rows ? html`<button class="btn ghost" data-act="vcsv">${icon('download')} ${t('Export CSV')}</button>` : ''}</div>
      ${rows ? table(list(), cols, { empty: st.show === 'issues' ? 'No VAT problems found' : 'Nothing here yet',
        actions: S.can('journals', 'post') ? (r) => (r.fix_mode ? actBtn('vfix', `${r.source}:${r.id}`, 'wrench', 'Fix') : '') : null }) : html`<p class="muted">${t('Loading…')}</p>`}`.toString();
  };
  el.addEventListener('change', (e) => { if (e.target.matches('[data-vsrc]')) { st.source = e.target.value; draw(); } });
  wireActions(el, {
    vshow: (k) => { st.show = k; draw(); },
    vreload: load,
    vcsv: () => exportCsv(`vat-check-${todayISO()}.csv`, t('VAT check'), list(), cols.map((c) => ({ label: t(c.label), csv: c.csv }))),
    vfix: async (key) => {
      const [source, id] = key.split(':'); const r = rows.find((x) => x.source === source && x.id === id); if (!r) return;
      const paid = source === 'rental' ? num(S.data.rental_balances.find((b) => b.rental_id === id)?.paid) : 0;
      const msg = `${r.ref}: ${t('total')} ${money(r.total)} → ${money(r.new_total)}, ${t('VAT')} ${money(r.vat)} → ${money(r.new_vat)}.`
        + (paid > r.new_total ? ` ${t('The customer has paid')} ${money(paid)}: ${money(round2(paid - r.new_total))} ${t('becomes a credit to refund or use.')}` : '')
        + (r.status === 'returned' || source !== 'rental' ? ` ${t('The ledger entry is reversed and posted again.')}` : '');
      if (!(await confirmBox(msg, { okText: t('Fix') }))) return;
      try { await S.backend.rpc('vat_fix', { p_source: source, p_id: id }); toast(t('Saved')); await reload({ rental: 'rentals', invoice: 'invoices', bill: 'bills', expense: 'expenses' }[source], 'journals'); await load(); }
      catch (e) { fail(e); }
    },
  });
  draw(); load(); return () => load();
};

// ── Fixed assets ────────────────────────────────────────────────────────────
const assetsTab = listTab('assets', {
  headerExtra: () => (S.can('journals', 'post') ? html`<button class="btn ghost" data-act="dep">${icon('calendar')} ${t('Run depreciation')}</button>` : ''),
  beforeTable: () => html`<p class="muted small">${icon('info')} ${t('Straight-line depreciation is posted once a month for each active asset (automatically on the 2nd of the month in the live system). Buying the asset is booked through its bill or voucher; disposing of it books the sale and the gain or loss.')}</p>`,
  // v3.30 super admin Open / Duplicate: the copy gets the next asset number (code left empty)
  superTools: { copy: (v, a) => ({ ...v, code: '', name: `${a.name} (${t('copy')})` }) },
  rowActions: (a) => html`${actBtn('sched', a.id, 'calendar-days', 'Schedule')}${actBtn('afiles', a.id, 'file-text', 'Documents')}${a.status === 'active' && S.can('journals', 'post') ? actBtn('dispose', a.id, 'hand-coins', 'Sell or write off', 'danger') : ''}`,
});
function wireAssetActions(el) {
  wireActions(el, {
    dep: () => {
      const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1);
      const w = openModal({ title: t('Run depreciation'), body: html`<form class="form"><div class="grid-form"><div class="fld"><label for="dm">${t('Month')}</label><input type="month" id="dm" name="m" required value="${todayISO().slice(0, 7) > mm(d.toISOString()) ? mm(d.toISOString()) : ''}"></div></div>
        <p class="muted small">${t('Running a month again only posts the difference, so it is safe to repeat.')}</p><div class="form-error" hidden></div>
        <div class="form-actions"><button type="button" class="btn ghost" data-close>${t('Cancel')}</button><button class="btn primary">${icon('play')} ${t('Run')}</button></div></form>` });
      $('form', w).addEventListener('submit', async (e) => {
        e.preventDefault();
        try { const r = await S.backend.rpc('run_depreciation', { p_month: `${e.target.elements.m.value}-01` }); closeModal(); toast(`${r.assets} ${t('assets')} · ${money(r.amount)}`); await reload('assets', 'journals'); }
        catch (ex) { const er = $('.form-error', w); er.textContent = ex.message; er.hidden = false; }
      });
    },
    afiles: (id) => openFiles('assets', id, S.data.assets.find((a) => a.id === id).code),
    sched: (id) => {
      const a = S.data.assets.find((x) => x.id === id); const per = round2((num(a.cost) - num(a.residual)) / num(a.life_months));
      const rows = []; let acc = num(a.accumulated_opening); const d = new Date(`${a.depreciation_start}T12:00:00`);
      for (let i = 0; i < a.life_months && acc < num(a.cost) - num(a.residual) && rows.length < 600; i++, d.setMonth(d.getMonth() + 1)) {
        const amt = Math.min(per, round2(num(a.cost) - num(a.residual) - acc)); acc = round2(acc + amt);
        rows.push({ m: mm(d.toISOString().slice(0, 10)), amt, acc, book: round2(num(a.cost) - acc) });
      }
      openModal({ title: `${t('Schedule')} · ${a.code} ${a.name}`, wide: true, body: html`<p>${t('Cost')} ${money(a.cost)} · ${t('Residual value')} ${money(a.residual)} · ${a.life_months} ${t('months')} · ${money(per)} ${t('a month')}</p>
        ${table(rows, [{ label: 'Month', cell: (r) => r.m }, { label: 'Depreciation', cell: (r) => money(r.amt, false), cls: 'num' }, { label: 'Depreciated', cell: (r) => money(r.acc, false), cls: 'num' }, { label: 'Book value', cell: (r) => money(r.book, false), cls: 'num' }])}` });
    },
    dispose: (id) => {
      const a = S.data.assets.find((x) => x.id === id);
      const w = openModal({ title: `${t('Sell or write off')} · ${a.code}`, body: html`<form class="form"><div class="grid-form">
        <div class="fld"><label for="dd">${t('Date')}</label><input type="date" id="dd" name="d" required value="${todayISO()}"></div>
        <div class="fld"><label for="da">${t('Sale amount')}</label><input type="number" id="da" name="a" min="0" step="0.01" value="0" required><small class="muted">${t('0 for a write-off. The amount is booked as money due until it is received with a receipt voucher.')}</small></div>
        <div class="fld span"><label for="dn">${t('Notes')}</label><input id="dn" name="n" maxlength="200"></div></div><div class="form-error" hidden></div>
        <div class="form-actions"><button type="button" class="btn ghost" data-close>${t('Cancel')}</button><button class="btn danger">${icon('check')} ${t('Dispose')}</button></div></form>` });
      $('form', w).addEventListener('submit', async (e) => {
        e.preventDefault(); const f = e.target.elements;
        try { await S.backend.rpc('dispose_asset', { p_asset: id, p_date: f.d.value, p_amount: round2(f.a.value), p_note: f.n.value }); closeModal(); toast(t('Saved')); await reload('assets', 'journals'); }
        catch (ex) { const er = $('.form-error', w); er.textContent = ex.message; er.hidden = false; }
      });
    },
  });
}

// ── Accounting setup: periods, posting accounts, currencies, options ───────
const periodsTab = (el) => {
  const draw = () => {
    const months = []; const d = new Date(); d.setDate(1);
    for (let i = 0; i < 18; i++, d.setMonth(d.getMonth() - 1)) months.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`);
    const fp = (m) => S.data.fiscal_periods.find((f) => f.month === m);
    const lim = num(S.settings?.approval_limit);
    el.innerHTML = html`
      <section class="card"><h3>${icon('sliders-horizontal')} ${t('Options')}</h3>
        <form class="form" data-opts><div class="grid-form">
          <div class="fld"><label for="o-lim">${t('Approval limit')}</label><input type="number" id="o-lim" name="approval_limit" min="0" step="0.01" value="${lim}" ${S.can('settings', 'write') ? '' : 'disabled'}><small class="muted">${t('Vouchers and journal entries above this need an admin or manager to approve. 0 turns approvals off.')}</small></div>
          <div class="fld"><label for="o-fy">${t('Financial year starts in')}</label><select id="o-fy" name="fiscal_year_start" ${S.can('settings', 'write') ? '' : 'disabled'}>${Array.from({ length: 12 }, (_, i) => html`<option value="${i + 1}" ${num(S.settings?.fiscal_year_start || 1) === i + 1 ? 'selected' : ''}>${new Date(2000, i, 1).toLocaleString('en-US', { month: 'long' })}</option>`)}</select></div>
          <div class="fld"><label for="o-em">${t('Emirate for the VAT return')}</label><select id="o-em" name="company_emirate" ${S.can('settings', 'write') ? '' : 'disabled'}>${['Abu Dhabi', 'Dubai', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'].map((x) => html`<option ${(S.settings?.company_emirate || 'Dubai') === x ? 'selected' : ''}>${x}</option>`)}</select></div>
        </div>${S.can('settings', 'write') ? html`<div class="form-actions"><button class="btn primary">${icon('check')} ${t('Save')}</button></div>` : ''}</form>
        ${S.can('journals', 'post') ? html`<p class="muted small">${t('Documents saved before accounting was switched on, or while a posting account was missing, can be posted now. Documents that already have an entry are left alone.')}
          <button class="btn sm ghost" data-act="postall">${icon('refresh-cw')} ${t('Post documents without an entry')}</button></p>` : ''}</section>
      <section class="card"><h3>${icon('lock')} ${t('Accounting periods')}</h3><p class="muted small">${t('A closed month cannot get new entries or changes. Corrections then go into an open month. Only an admin can reopen a month.')}</p>
        ${table(months, [
          { label: 'Month', cell: (m) => html`<b>${new Date(`${m}T12:00:00`).toLocaleString('en-US', { month: 'long', year: 'numeric' })}</b>` },
          { label: 'Status', cell: (m) => (fp(m)?.status === 'closed' ? badge('closed', t('Closed')) : badge('open', t('Open'))) },
          { label: 'Details', cell: (m) => { const f = fp(m); if (!f) return ''; return html`<small class="muted">${f.status === 'closed' ? `${t('Closed by')} ${who(f.closed_by)} · ${fmtDate(f.closed_at)}` : `${t('Reopened by')} ${who(f.reopened_by)} · ${fmtDate(f.reopened_at)}`}${f.note ? ` · ${f.note}` : ''}</small>`; } },
        ], { actions: (m) => (fp(m)?.status === 'closed' ? (S.can('fiscal_periods', 'reopen') ? actBtn('reopen', m, 'undo-2', 'Reopen') : '')
          : (S.can('fiscal_periods', 'write') && m < `${todayISO().slice(0, 7)}-01` ? actBtn('close', m, 'lock', 'Close month') : '')) })}</section>`.toString();
  };
  el.addEventListener('submit', async (e) => {
    if (!e.target.matches('[data-opts]')) return; e.preventDefault(); const f = e.target.elements;
    try { S.settings = await S.backend.saveSettings({ approval_limit: round2(f.approval_limit.value), fiscal_year_start: +f.fiscal_year_start.value, company_emirate: f.company_emirate.value }); toast(t('Saved')); draw(); }
    catch (ex) { fail(ex); }
  });
  wireActions(el, {
    postall: async () => { try { const n = await S.backend.rpc('gl_post_existing'); toast(`${n} ${t('documents posted')}`); await reload('journals'); } catch (e) { fail(e); } },
    close: async (m) => {
      if (!(await confirmBox(`${t('Close')} ${new Date(`${m}T12:00:00`).toLocaleString('en-US', { month: 'long', year: 'numeric' })}? ${t('Nothing dated in that month can be added or changed afterwards.')}`, { okText: t('Close month') }))) return;
      try { await S.backend.rpc('close_period', { p_month: m, p_note: '' }); toast(t('Saved')); await reload('fiscal_periods'); draw(); } catch (e) { fail(e); }
    },
    reopen: (m) => askReason(t('Reopen month'), t('Reopen'), async (r) => { await S.backend.rpc('reopen_period', { p_month: m, p_note: r }); toast(t('Saved')); await reload('fiscal_periods'); draw(); }),
  });
  draw(); return draw;
};

const setupTab = (el) => {
  el.innerHTML = '';
  const tabs = [['periods', 'Periods & options', periodsTab], ['mappings', 'Posting accounts', listTab('gl_mappings', { superTools: {},
    beforeTable: () => html`<p class="muted small">${icon('info')} ${t('Which account each kind of document posts to. Changing one affects new and changed documents only; posted entries stay as they are.')}</p>` })],
  ['currencies', 'Currencies', listTab('currencies', { superTools: { copy: (v) => ({ ...v, code: '' }) } })]];
  let cur = 'periods'; let redraw = null;
  const open = () => {
    el.innerHTML = html`<div class="chips sub-tabs">${tabs.map(([k, l]) => html`<button class="chip ${cur === k ? 'on' : ''}" data-sub="${k}">${t(l)}</button>`)}</div>`.toString();
    const box = document.createElement('div'); el.append(box); redraw = tabs.find(([k]) => k === cur)[2](box);
  };
  el.addEventListener('click', (e) => { const b = e.target.closest('[data-sub]'); if (b) { cur = b.dataset.sub; open(); } });
  open(); return () => redraw?.();
};

export const mountAccounting = tabbedPage([
  { id: 'journals', label: 'Journal entries', icon: 'scroll', mount: journalsTab },
  { id: 'chart', label: 'Chart of accounts', icon: 'layers', mount: chartTab },
  { id: 'ledger', label: 'General ledger', icon: 'list', mount: ledgerTab },
  { id: 'statements', label: 'Financial statements', icon: 'chart-column', mount: statementsTab },
  { id: 'checks', label: 'Number checks', icon: 'triangle-alert', mount: checksTab, count: checksCount },
  { id: 'vat', label: 'VAT check', icon: 'receipt', mount: vatCheckTab },
  { id: 'assets', label: 'Fixed assets', icon: 'building', perm: ['assets', 'read'], mount: (el) => { const r = assetsTab(el); wireAssetActions(el); return r; } },
  { id: 'setup', label: 'Accounting setup', icon: 'settings', mount: setupTab },
], { title: 'Accounting', ic: 'circle-dollar-sign', intro: 'Double-entry books: every document posts a balanced journal entry.' });
