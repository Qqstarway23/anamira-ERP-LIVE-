// Invoices (to customers), supplier bills and payment / receipt vouchers, each printable.
import { html, icon, money, fmtDate, fmtDateTime, plate, num, round2, payBase, vchBase, todayISO } from '../util.js';
import { t } from '../i18n.js';
import { actBtn, confirmBox, toast, openModal, closeModal, formModal, table, empty, badge } from '../ui.js';
import { lookups, nameOf, RESOURCES, acctLabel, isExpensePaidFrom, nextSubCode } from '../schema.js';
import { fineCharged, PRICED_TOLLS } from '../rules.js';
import { recordsView } from './records.js';
import { printDoc, amountInWords } from './doc.js';
import { S, reload } from '../store.js';

const cur = () => S.settings?.currency || 'AED';

// "Salik 3 · Darb 1 · Traffic 1": how many of each kind a list holds.
const kindCounts = (list) => { const n = {}; list.forEach((f) => { n[f.kind] = (n[f.kind] || 0) + 1; }); return Object.keys(n).sort().map((k) => `${t(k)} ${n[k]}`).join(' · '); };
// Charged Salik and Darb not invoiced yet: how many and what the customers pay (VAT included).
export function tollsWaiting() {
  const list = S.data.fines.filter((f) => f.status === 'charged' && !f.invoice_id && f.customer_id && PRICED_TOLLS.includes(f.kind));
  return { n: list.length, total: round2(list.reduce((a, f) => a + fineCharged(f, S.settings?.vat_rate), 0)) };
}

export function printInvoice(inv) {
  const x = lookups(S.data); const c = x.customers[inv.customer_id]; const r = x.rentals[inv.rental_id];
  const fines = S.data.fines.filter((f) => f.invoice_id === inv.id).sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at));
  const total = round2(num(inv.amount) + num(inv.vat));
  printDoc(inv.kind === 'fines' ? 'Tax invoice · Fines & tolls' : 'Tax invoice · فاتورة ضريبية', inv.ref, html`
    ${inv.status === 'void' ? html`<p class="void-stamp">VOID</p>` : ''}
    <div class="cols"><section><h3>Bill to</h3><p><b>${c?.full_name}</b> <span class="mono">${c?.code}</span></p><p>${c?.phone}</p>
      ${c?.trn ? html`<p>TRN ${c.trn}</p>` : ''}${c?.address ? html`<p>${c.address}</p>` : ''}</section>
      <section><h3>Details</h3><p>Date ${fmtDate(inv.issued_on)}${inv.due_on ? ` · Due ${fmtDate(inv.due_on)}` : ''}</p>
      ${r ? html`<p>Agreement <b class="mono">${r.ref}</b> · ${plate(x.vehicles[r.vehicle_id])}</p>` : ''}<p>${inv.description}</p></section></div>
    ${fines.length ? html`<table><tr><th>Date</th><th>Kind</th><th>Reference</th><th>Plate</th><th>Location</th><th class="num">Toll / fine</th><th class="num">Admin fee</th><th class="num">Price per crossing</th></tr>
      ${fines.map((f) => html`<tr><td>${fmtDateTime(f.occurred_at)}</td><td>${t(f.kind)}</td><td>${f.reference}</td><td>${f.plate_code} ${f.plate_number}</td><td>${f.location}</td>
        <td class="num">${money(f.amount, false)}</td><td class="num">${money(f.admin_fee, false)}</td><td class="num">${f.charge_rate != null ? money(f.charge_rate, false) : ''}</td></tr>`)}</table>
      <p class="small">${kindCounts(fines)}</p>` : ''}
    <table class="totals"><tr><th>Amount before VAT</th><td class="num">${money(inv.amount)}</td></tr><tr><th>VAT${num(inv.vat) ? ` ${num(inv.vat_rate ?? S.settings?.vat_rate)}%` : ''}</th><td class="num">${money(inv.vat)}</td></tr>
      <tr><th>Total</th><td class="num"><b>${money(total)}</b></td></tr></table>
    <p class="words">${amountInWords(total, cur())}</p>
    ${inv.kind === 'fines' ? html`<p class="terms">Government fines and tolls are passed on at cost. VAT applies to the admin fee only.${fines.some((f) => f.charge_rate != null) ? ' Salik and Darb are charged at the agreed price per crossing: the part above the toll is the admin fee (VAT included in the price when the agreement\'s price includes VAT).' : ''}</p>` : ''}
    <div class="sign"><div>Received by</div><div>For ${S.settings?.company_name}</div></div>`, { date: inv.issued_on });
}


// ── Supporting documents (PDF or image) on any money document ──
// also: [[entity, id], …] more records whose files are listed too (v3.43: a journal entry and the document it was made from);
// a new file is attached to the first one.
export async function openFiles(entity, id, title, also = []) {
  const canAdd = S.can('attachments', 'write'); const canDel = S.can('attachments', 'remove');
  const w = openModal({ title: `${t('Documents')} · ${title}`, body: html`<div data-files><p class="muted">${t('Loading…')}</p></div>
    ${canAdd ? html`<label class="btn ghost file-btn">${icon('upload')} ${t('Attach a file')}<input type="file" accept="application/pdf,image/jpeg,image/png,image/webp" hidden data-up></label>
      <p class="muted small">${t('PDF, JPG, PNG or WEBP, up to 10 MB.')}</p>` : ''}` });
  const box = w.querySelector('[data-files]');
  const draw = async () => {
    const rows = (await Promise.all([[entity, id], ...also].map(async ([en, eid]) => (await S.backend.listBy('attachments', 'entity_id', eid)).filter((a) => a.entity === en)))).flat();
    box.innerHTML = (rows.length ? table(rows, [
      { label: 'File', cell: (a) => html`<b>${a.file_name || a.path.split('/').pop()}</b>` },
      { label: 'Added', cell: (a) => fmtDateTime(a.created_at) },
      { label: 'Size', cell: (a) => `${Math.max(1, Math.round(a.size / 1024))} KB`, cls: 'num' },
    ], { actions: (a) => html`${actBtn('open', a.id, 'eye', 'Open')}${canDel ? actBtn('rm', a.id, 'trash-2', 'Delete', 'danger') : ''}` }) : empty('No documents attached yet', 'file-text')).toString();
    box.onclick = async (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const att = rows.find((x) => x.id === b.dataset.id);
      try {
        if (b.dataset.act === 'open') {
          let url = await S.backend.docUrl(att.path);
          if (url.startsWith('data:')) { // demo: turn the stored data link into a file the browser can show
            const [meta, b64] = url.split(','); const bin = atob(b64); const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            url = URL.createObjectURL(new Blob([bytes], { type: meta.slice(5).split(';')[0] }));
          }
          window.open(url, '_blank', 'noopener');
        }
        if (b.dataset.act === 'rm' && await confirmBox(`${t('Delete')} ${att.file_name}?`, { okText: t('Yes, delete'), danger: true })) {
          await S.backend.removeDoc(att); toast(t('Deleted')); openFiles(entity, id, title, also);
        }
      } catch (ex) { toast(ex.message, 'err'); }
    };
  };
  w.querySelector('[data-up]')?.addEventListener('change', async (e) => {
    const f = e.target.files?.[0]; if (!f) return;
    try { await S.backend.uploadDoc(f, entity, id); toast(t('Saved')); await draw(); } catch (ex) { toast(ex.message, 'err'); }
    e.target.value = '';
  });
  draw().catch((ex) => { box.textContent = ex.message; });
}

// Ask for a reason (cancel, reject, reverse…) and run the action with it.
export function askReason(title, okText, run, { required = true, label = 'Reason' } = {}) {
  formModal({ title, wide: false, submitText: okText, fields: [{ key: 'reason', label, type: 'textarea', req: required }],
    onSubmit: async (v) => { await run(v.reason || ''); } });
}

// ── Allocations: which invoices a customer payment settles, which bills a supplier payment settles ──
export function openAllocations(kind, doc) {
  const pay = kind === 'payment';
  const docs = pay
    ? S.data.invoices.filter((i) => i.status === 'open' && i.customer_id === doc.customer_id && !i.rental_id)
    : S.data.bills.filter((b) => b.status === 'open' && b.supplier_id === doc.supplier_id);
  const bal = (id) => (pay ? S.data.invoice_balances.find((x) => x.invoice_id === id) : S.data.bill_balances.find((x) => x.bill_id === id));
  const mine = S.data.allocations.filter((a) => (pay ? a.payment_id === doc.id : a.voucher_id === doc.id));
  const used = round2(mine.reduce((s, a) => s + num(a.amount), 0));
  const avail = round2(num(doc.amount_base ?? doc.amount) - used);
  const ref = (a) => (pay ? S.data.invoices.find((i) => i.id === a.invoice_id)?.ref : S.data.bills.find((b) => b.id === a.bill_id)?.ref);
  const open = docs.filter((d) => num(bal(d.id)?.outstanding) > 0 && !mine.some((a) => (pay ? a.invoice_id : a.bill_id) === d.id));
  const canWrite = S.can('allocations', 'write');
  const w = openModal({
    title: `${t('Allocate')} · ${doc.ref}`, wide: true,
    body: html`<p>${t('Amount')} <b>${money(doc.amount_base ?? doc.amount)}</b> · ${t('Allocated')} <b>${money(used)}</b> · ${t('Left to allocate')} <b class="${avail > 0 ? 'pos' : ''}">${money(avail)}</b></p>
      ${mine.length ? html`<h3>${t('Allocated to')}</h3>${table(mine, [
        { label: pay ? 'Invoice' : 'Bill', cell: (a) => html`<b class="mono">${ref(a)}</b>` }, { label: 'Date', cell: (a) => fmtDate(a.allocated_on) },
        { label: 'Amount', cell: (a) => money(a.amount), cls: 'num' }], { actions: canWrite ? (a) => actBtn('unalloc', a.id, 'x', 'Remove', 'danger') : null })}` : ''}
      ${canWrite && avail > 0 ? (open.length ? html`<h3>${pay ? t('Open invoices of this customer') : t('Open bills of this supplier')}</h3>
        <form data-alloc class="form"><div class="table-wrap"><table class="tbl"><thead><tr><th>${t('Reference')}</th><th>${t('Date')}</th><th class="num">${t('Outstanding')}</th><th class="num">${t('Allocate')}</th></tr></thead><tbody>
        ${open.map((d) => html`<tr><td><b class="mono">${d.ref}</b><small class="muted block">${d.description || d.bill_no || ''}</small></td><td>${fmtDate(d.issued_on || d.bill_date)}</td>
          <td class="num">${money(bal(d.id)?.outstanding)}</td><td class="num"><input type="number" step="0.01" min="0" max="${bal(d.id)?.outstanding}" name="${d.id}" value="" inputmode="decimal" aria-label="${t('Allocate')} ${d.ref}"></td></tr>`)}
        </tbody></table></div><div class="form-actions"><button type="button" class="btn ghost" data-fill>${t('Fill oldest first')}</button><button class="btn primary" type="submit">${icon('check')} ${t('Save')}</button></div></form>`
        : html`<p class="muted">${pay ? t('This customer has no other open invoices. Invoices linked to an agreement are settled through the agreement.') : t('This supplier has no open bills.')}</p>`) : ''}`,
  });
  w.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act=unalloc]');
    if (b) { try { await S.backend.remove('allocations', b.dataset.id); toast(t('Saved')); await reload('allocations', pay ? 'payments' : 'vouchers'); openAllocations(kind, S.data[pay ? 'payments' : 'vouchers'].find((x) => x.id === doc.id)); } catch (ex) { toast(ex.message, 'err'); } }
    if (e.target.closest('[data-fill]')) {
      let left = avail;
      [...open].sort((x, y) => String(x.issued_on || x.bill_date).localeCompare(String(y.issued_on || y.bill_date))).forEach((d) => {
        const amt = Math.min(left, num(bal(d.id)?.outstanding)); w.querySelector(`input[name="${d.id}"]`).value = amt > 0 ? amt.toFixed(2) : ''; left = round2(left - Math.max(amt, 0));
      });
    }
  });
  w.querySelector('[data-alloc]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const lines = open.map((d) => [d.id, round2(e.target.elements[d.id].value)]).filter(([, v]) => v > 0);
    if (round2(lines.reduce((s, [, v]) => s + v, 0)) > avail) { toast(t('That is more than is left to allocate'), 'err'); return; }
    try {
      for (const [id, amount] of lines) await S.backend.insert('allocations', pay ? { payment_id: doc.id, invoice_id: id, amount } : { voucher_id: doc.id, bill_id: id, amount });
      toast(t('Saved')); closeModal(); await reload('allocations');
    } catch (ex) { toast(ex.message, 'err'); await reload('allocations'); }
  });
}

// ── Customer payments and the official receipt ──
export function printReceipt(p) {
  const x = lookups(S.data); const c = x.customers[p.customer_id]; const r = x.rentals[p.rental_id];
  const al = S.data.allocations.filter((a) => a.payment_id === p.id);
  const amount = payBase(p) || num(p.amount_base ?? p.amount);
  const title = { payment: 'Receipt · إيصال استلام', advance: 'Advance receipt · إيصال دفعة مقدمة', deposit: 'Deposit receipt · إيصال تأمين', refund: 'Refund · استرداد', deposit_return: 'Deposit return · رد التأمين' }[p.kind] || 'Receipt';
  printDoc(title, p.ref, html`${p.status === 'cancelled' ? html`<p class="void-stamp">CANCELLED</p>` : ''}
    <table><tr><th>${['refund', 'deposit_return'].includes(p.kind) ? 'Paid to' : 'Received from'}</th><td colspan="3"><b>${c?.full_name}</b> <span class="mono">${c?.code || ''}</span></td></tr>
      <tr><th>Amount</th><td><b>${money(amount)}</b>${p.currency && p.currency !== cur() ? html` (${p.currency} ${money(p.amount, false)} @ ${p.fx_rate})` : ''}</td><th>Date</th><td>${fmtDateTime(p.paid_at)}</td></tr>
      <tr><th>Method</th><td>${t(p.method)}</td><th>Reference</th><td>${p.reference || '—'}</td></tr>
      ${r ? html`<tr><th>Agreement</th><td colspan="3"><b class="mono">${r.ref}</b> · ${plate(x.vehicles[r.vehicle_id])}</td></tr>` : ''}
      ${al.length ? html`<tr><th>Settles</th><td colspan="3">${al.map((a) => `${S.data.invoices.find((i) => i.id === a.invoice_id)?.ref} (${money(a.amount)})`).join(', ')}</td></tr>` : ''}
      ${p.note ? html`<tr><th>Notes</th><td colspan="3">${p.note}</td></tr>` : ''}</table>
    <p class="words">${amountInWords(amount, cur())}</p>
    <div class="sign"><div>Customer</div><div>For ${S.settings?.company_name}</div></div>`, { date: p.paid_at });
}

// v3.32 · Duplicate on every Money page (everyone who may add one): the copy opens as a New form, dated today, with the
// numbers that must be unique (supplier invoice no., cheque / transfer no., fine reference) left empty, so nothing is
// entered twice by mistake. The reference (PAY-, INV-, BILL-, PV-…) is new, given on Save as for any new record.
const nowISO = () => new Date().toISOString();
export const MONEY_DUP = {
  payments: { copy: (v) => ({ ...v, paid_at: nowISO(), reference: '' }) },
  invoices: { copy: (v) => ({ ...v, issued_on: todayISO(), due_on: '' }) },
  fines: { copy: (v) => ({ ...v, occurred_at: nowISO(), reference: '', status: 'new' }) },
  bills: { copy: (v) => ({ ...v, bill_date: todayISO(), due_date: '', bill_no: '' }) },
  vouchers: { copy: (v) => ({ ...v, paid_on: todayISO(), cheque_no: '', status: 'post' }) },
  // an old expense saved before accounts were picked gets the account its category posts to
  expenses: { copy: (v, r) => ({ ...v, spent_on: todayISO(), invoice_no: '', ...(r.operational_car_id ? { car_mode: 'op' } : {}),
    account_id: v.account_id || (S.data.gl_mappings || []).find((m) => m.key === `exp_${r.category}`)?.account_id || '' }) },
};

export function paymentsPage(root) {
  const v = recordsView('payments', {
    duplicate: MONEY_DUP.payments,
    beforeTable: (list) => {
      const s = (k) => list.filter((p) => p.kind === k).reduce((a, p) => a + payBase(p), 0);
      const adv = S.data.payments.filter((p) => p.kind === 'advance' && p.status !== 'cancelled')
        .reduce((a, p) => a + num(p.amount_base) - S.data.allocations.filter((x) => x.payment_id === p.id).reduce((q, x) => q + num(x.amount), 0), 0);
      return html`<div class="kpis sm"><div class="kpi"><span>${t('Received')}</span><b class="pos">${money(s('payment') + s('advance'))}</b></div>
        <div class="kpi"><span>${t('Deposits held')}</span><b>${money(s('deposit') - s('deposit_return'))}</b></div>
        <div class="kpi"><span>${t('Refunds')}</span><b class="neg">${money(s('refund'))}</b></div>
        <div class="kpi"><span>${t('Advances not used yet')}</span><b>${money(adv)}</b></div>
        ${(() => { const w = tollsWaiting(); return w.n ? html`<a class="kpi clickable" href="#/invoices"><span>${t('Salik & Darb not invoiced')}</span><b>${money(w.total)}</b><em>${w.n} ${t('crossings')} · ${t('incl. VAT')}</em></a>` : ''; })()}</div>`;
    },
    rowActions: (p) => html`${actBtn('receipt', p.id, 'printer', 'Print receipt')}${actBtn('files', p.id, 'file-text', 'Documents')}
      ${p.status !== 'cancelled' && ['payment', 'advance'].includes(p.kind) && !p.rental_id && S.can('allocations', 'write') ? actBtn('alloc', p.id, 'link-2', 'Allocate to invoices') : ''}
      ${p.status !== 'cancelled' && S.can('payments', 'cancel') ? actBtn('cancel', p.id, 'ban', 'Cancel', 'danger') : ''}
      ${S.isAdmin ? actBtn('paydel', p.id, 'trash-2', 'Delete payment (admin)', 'danger') : ''}`,
  });
  const find = (id) => S.data.payments.find((p) => p.id === id);
  v.wire(root, {
    receipt: (id) => printReceipt(find(id)),
    files: (id) => openFiles('payments', id, find(id).ref),
    alloc: (id) => openAllocations('payment', find(id)),
    paydel: (id) => askReason(`${t('Delete payment')} ${find(id).ref} · ${money(find(id).amount_base ?? find(id).amount)}`, t('Delete for good'), async (reason) => {
      const out = await S.backend.rpc('delete_payment', { p_id: id, p_reason: reason }); toast(`${out.ref} ${t('deleted')}`); await reload('payments');
    }),
    cancel: (id) => askReason(`${t('Cancel')} ${find(id).ref}`, t('Cancel payment'), async (reason) => {
      await S.backend.rpc('cancel_payment', { p_id: id, p_reason: reason }); toast(t('Saved')); await reload('payments');
    }),
  });
  const draw = () => v.render(root); draw(); return draw;
}

// v3.21: the car of an expense is a rental car (fleet), an operational car (company car that is not rented out:
// public.operational_cars, never in the fleet or the rental dashboards), or a new operational car added in the same
// form (admin and super admin only, like Setup → Operational cars).
const NC = 'nc_';
export function expenseCarForm() {
  let created = null; // after a failed save the same car is updated, not created twice
  const hasOp = () => (S.data.operational_cars || []).length > 0 || (S.data.expenses || []).some((e) => 'operational_car_id' in e);
  const canNew = () => S.can('operational_cars', 'write');
  return {
    formFields: (fields, row) => {
      if (!row) created = null;
      const admin = S.isAdmin;
      // the hand-typed car needs the expenses.car_text column (v3.16 SQL, second version); without it the field is left out
      const hasText = (S.data.expenses || []).some((e) => 'car_text' in e);
      if (!hasOp()) return fields.filter((x) => x.key !== 'operational_car_id' && (x.key !== 'car_text' || (admin && hasText)));
      // with operational cars, the hand-typed car is only kept on old expenses that have one
      const keepText = admin && hasText && !!row?.car_text;
      const mode = (v) => v.car_mode || 'fleet';
      const modes = [['fleet', t('Rental car (fleet)')], ['op', t('Operational car (not for rent)')], ...(canNew() ? [['new', t('New car (operational, not in the list yet)')]] : [])];
      const newFields = [
        { key: NC + 'make', label: 'Make', req: true, max: 40, placeholder: 'e.g. Hyundai' },
        { key: NC + 'model', label: 'Model', req: true, max: 40, placeholder: 'e.g. Kona' },
        { key: NC + 'year', label: 'Year', type: 'int', min: 1980, max: 2100 },
        { key: NC + 'plate', label: 'Plate', max: 30 },
        { key: NC + 'color', label: 'Colour', max: 30 },
      ].map((f) => ({ ...f, show: (v) => mode(v) === 'new' }));
      return fields.flatMap((f) => {
        if (f.key === 'vehicle_id') {
          return [{ key: 'car_mode', label: 'Car', type: 'select', req: true, def: row?.operational_car_id ? 'op' : 'fleet', options: modes },
            { ...f, label: 'Rental car', show: (v) => mode(v) === 'fleet' }];
        }
        if (f.key === 'car_text') return keepText ? [{ ...f, show: (v) => mode(v) === 'fleet' && !v.vehicle_id }] : [];
        if (f.key === 'operational_car_id') return [{ ...f, show: (v) => mode(v) === 'op' }, ...newFields];
        return [f];
      });
    },
    beforeSave: async (vals) => {
      const out = { ...vals };
      if (out.car_mode === 'new') {
        const make = String(out[NC + 'make'] || '').trim(); const model = String(out[NC + 'model'] || '').trim();
        if (!make || !model) throw new Error(t('Type the make and model of the new car.'));
        const car = { make, model, year: out[NC + 'year'] ?? null, plate: String(out[NC + 'plate'] || '').trim().toUpperCase(), color: String(out[NC + 'color'] || '').trim(), active: true };
        const key = (o) => [o.make, o.model, o.year || 0, o.plate || ''].join('|').toLowerCase();
        const dup = (S.data.operational_cars || []).find((o) => o.id !== created?.id && key(o) === key(car));
        if (dup) throw new Error(`${t('This operational car is already in the list.')} ${t('Pick it under Operational car.')}`);
        created = created ? await S.backend.update('operational_cars', created.id, car) : await S.backend.insert('operational_cars', car);
        await reload('operational_cars');
        out.operational_car_id = created.id;
      }
      if (out.car_mode === 'new' || out.car_mode === 'op') { out.vehicle_id = null; if ('car_text' in out) out.car_text = ''; }
      if (out.car_mode === 'fleet') out.operational_car_id = null;
      if (out.vehicle_id && 'car_text' in out) out.car_text = '';
      for (const k of Object.keys(out)) if (k === 'car_mode' || k.startsWith(NC)) delete out[k];
      return out;
    },
  };
}

// v3.36 · Admin and super admin: one expense shared by several rental cars (e.g. one Salik top-up for the Jetour and the
// Sonata). "+ Add another car" under Rental car opens one more car picker (up to MAX_CARS cars). On Save the amount is
// split equally between the cars (the last car takes the odd fils) and each car gets its own expense with the same date,
// account, supplier, method and paid-from account, so every car's costs and the books stay right. On Edit, the expense
// being edited keeps the first car and the other cars are added as new expenses.
const XC = 'xcar_'; const MAX_CARS = 10;
export function expenseMultiCar() {
  let shown = 0; let extra = [];
  const can = () => S.isAdmin;
  const fleet = (v) => (v.car_mode || 'fleet') === 'fleet';
  return {
    formFields: (fields) => {
      shown = 0; extra = [];
      if (!can()) return fields;
      const at = fields.findIndex((f) => f.key === 'vehicle_id'); if (at < 0) return fields;
      const base = fields[at];
      const more = Array.from({ length: MAX_CARS - 1 }, (_, i) => ({ key: `${XC}${i + 1}`, label: `${t('Rental car')} ${i + 2}`, type: 'ref', ref: 'vehicles',
        refLabel: base.refLabel, show: (v) => fleet(v) && shown > i }));
      return [...fields.slice(0, at + 1), ...more, ...fields.slice(at + 1)];
    },
    onMount: (w) => {
      if (!can()) return;
      const form = w.querySelector('form'); const box = form?.elements.vehicle_id?.closest('.fld'); if (!box) return;
      const last = () => form.querySelector(`[data-show-for="${XC}${MAX_CARS - 1}"]`) || box;
      const bar = document.createElement('div'); bar.className = 'fld span multi-car';
      bar.innerHTML = html`<div class="row-btns"><button type="button" class="btn ghost sm" data-addcar>${icon('plus')} ${t('Add another car')}</button></div>
        <small class="muted" data-carsplit></small>`.toString();
      // the bar sits after the last car picker so new pickers open above it
      last().after(bar);
      const picked = () => [form.elements.vehicle_id, ...Array.from({ length: shown }, (_, i) => form.elements[`${XC}${i + 1}`])].filter((el) => el && !el.disabled && el.value).length;
      const draw = () => {
        const isFleet = (form.elements.car_mode?.value || 'fleet') === 'fleet';
        bar.hidden = !isFleet;
        const btn = bar.querySelector('[data-addcar]'); btn.disabled = shown >= MAX_CARS - 1;
        const n = picked(); const p = num(form.elements.entered_amount?.value);
        bar.querySelector('[data-carsplit]').textContent = isFleet && n > 1
          ? `${t('Split equally between')} ${n} ${t('cars')}: ${money(round2(p / n))} ${t('each')} (${t('each car gets its own expense')}).` : '';
      };
      bar.addEventListener('click', (e) => {
        if (!e.target.closest('[data-addcar]') || shown >= MAX_CARS - 1) return;
        shown += 1; form.dispatchEvent(new Event('change'));   // formModal shows the next picker on change
        form.elements[`${XC}${shown}`]?.focus();
      });
      form.addEventListener('change', draw); form.addEventListener('input', draw); draw();
    },
    // takes the extra cars out of the form values (kept for splitRows)
    beforeSave: (vals) => {
      const out = { ...vals }; extra = [];
      for (const k of Object.keys(out)) if (k.startsWith(XC)) { if (out[k]) extra.push(out[k]); delete out[k]; }
      if (!extra.length) return out;
      if (!out.vehicle_id) throw new Error(t('Pick the first rental car before adding more cars.'));
      const all = [out.vehicle_id, ...extra];
      if (new Set(all).size !== all.length) throw new Error(t('The same car is picked twice.'));
      return out;
    },
    splitRows: (out) => {
      if (!extra.length || !out.vehicle_id) return [out];
      const cars = [out.vehicle_id, ...extra]; const n = cars.length;
      const part = (v, i) => { const each = Math.floor(round2(v) * 100 / n) / 100; return i < n - 1 ? each : round2(round2(v) - each * (n - 1)); };
      const total = round2(num(out.entered_amount) + (out.vat_treatment === 'manual' ? num(out.vat) : 0));
      const note = (i) => `${t('shared by')} ${n} ${t('cars')}, ${i + 1}/${n}, ${t('total')} ${money(total)}`;
      return cars.map((car, i) => {
        const r = { ...out, vehicle_id: car, operational_car_id: null };
        for (const k of ['entered_amount', 'amount', 'vat']) if (r[k] != null) r[k] = part(r[k], i);
        r.description = `${String(out.description || '').trim()}${out.description ? ' · ' : ''}${note(i)}`.slice(0, 300);
        if ('car_text' in r) r.car_text = '';
        return r;
      });
    },
  };
}

// v3.47: "Paid from" on an expense can also add an account that is not in the list yet: type its name. It is saved in
// the chart of accounts under 1020 Bank account, 1010 Cash on hand or 3000 Equity (an owner's current account) and is in
// the list from then on. Only for people who may add accounts (admin, accountant); the database checks it too.
const NA = 'na_'; const PAID_MAIN = { bank: ['asset', '1020'], cash: ['asset', '1010'], equity: ['equity', '3000'] };
// "Okto Current Account" and "Current Account Okto" are the same account
const nameKey = (s) => String(s || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort().join(' ');
export function expensePaidFromForm() {
  let created = null; // after a failed save the same account is updated, not created twice
  return {
    formFields: (fields) => {
      created = null;
      if (!S.can('accounts', 'write')) return fields;
      const isNew = (v) => v.from_mode === 'new';
      return fields.flatMap((f) => (f.key !== 'cash_account_id' ? [f] : [
        { key: 'from_mode', label: 'Paid from', type: 'select', req: true, def: 'existing',
          options: [['existing', t('Account in the list')], ['new', t('New account (type the name)')]] },
        { ...f, label: 'Paid from account', show: (v) => !isNew(v) },
        { key: `${NA}name`, label: 'New account name', req: true, max: 120, placeholder: 'e.g. Emirates NBD', show: isNew },
        { key: `${NA}subtype`, label: 'Account type', type: 'select', req: true, def: 'bank', show: isNew,
          options: [['bank', t('Bank account')], ['cash', t('Cash or petty cash')], ['equity', t("Owner's current account")]] },
      ]));
    },
    beforeSave: async (vals) => {
      const out = { ...vals };
      if (out.from_mode === 'new') {
        const name = String(out[`${NA}name`] || '').trim(); const subtype = PAID_MAIN[out[`${NA}subtype`]] ? out[`${NA}subtype`] : 'bank'; const [type, top] = PAID_MAIN[subtype];
        if (!name) throw new Error(t('Type the name of the new account.'));
        const others = S.data.accounts.filter((a) => a.id !== created?.id);
        const dup = others.find((a) => nameKey(a.name) === nameKey(name));
        if (dup) throw new Error(`${t('An account with this name already exists')}: ${acctLabel(dup)}. ${isExpensePaidFrom(dup) ? t('Pick it under Account in the list.') : t('Use another name, or change it in the chart of accounts.')}`);
        const main = others.find((a) => a.code === top && a.active !== false && a.type === type && (type === 'equity' || a.subtype === subtype));
        const code = nextSubCode(main || { code: top }, others);
        if (!code) throw new Error(t('No free account code: add the account in the chart of accounts.'));
        const acc = { code, name, type, subtype, parent_id: main?.id ?? null, postable: true, active: true };
        created = created ? await S.backend.update('accounts', created.id, acc) : await S.backend.insert('accounts', acc);
        await reload('accounts');
        out.cash_account_id = created.id;
      }
      for (const k of Object.keys(out)) if (k === 'from_mode' || k.startsWith(NA)) delete out[k];
      return out;
    },
  };
}

export function expensesPage(root) {
  // v3.16: a new expense can register a new supplier in the same form, like a supplier bill
  const sf = billSupplierForm({ optional: true });
  const cf = expenseCarForm();
  const mc = expenseMultiCar();
  const pf = expensePaidFromForm();
  const v = recordsView('expenses', {
    duplicate: MONEY_DUP.expenses,
    formFields: (f, row) => { if (!row) sf.reset(); return pf.formFields(mc.formFields(sf.formFields(cf.formFields(f, row), row))); },
    beforeSave: async (vals, row) => pf.beforeSave(await cf.beforeSave(await sf.beforeSave(mc.beforeSave(vals), row), row)),
    onFormMount: (w) => mc.onMount(w),
    splitRows: (out) => mc.splitRows(out),
    headerExtra: () => (S.can('operational_cars', 'write') ? html`<a class="btn ghost" href="#/setup?tab=operational_cars">${icon('car')} ${t('Operational cars')}</a>` : ''),
    rowActions: (e) => actBtn('files', e.id, 'file-text', 'Documents'),
  });
  const title = (e) => [e?.invoice_no, t(e?.category), fmtDate(e?.spent_on)].filter(Boolean).join(' · ');
  v.wire(root, { files: (id) => openFiles('expenses', id, title(S.data.expenses.find((e) => e.id === id))) });
  const draw = () => v.render(root); draw(); return draw;
}

// v3.26 · Super admin only (public.delete_invoice checks it again): delete an invoice made by mistake, from
// Rentals → agreement → Invoices and from Money → Invoices. The database does it all or nothing: payments allocated to it
// stay as they are (on an agreement the money becomes the customer's credit), its Salik / fines rows are kept for a new
// invoice or deleted too (the super admin chooses), its journal entry is reversed, and the history keeps the reason.
export function deleteInvoice(inv, after) {
  if (!inv) return;
  const nRows = S.data.fines.filter((f) => f.invoice_id === inv.id).length;
  const fields = [
    ...(nRows ? [{ key: 'rows', label: `${t('Its Salik / fines rows')} (${nRows})`, type: 'select', req: true, span: 2,
      options: [['', t('Choose…')], ['keep', t('Keep them: they go on a new invoice (charged, not invoiced yet)')], ['delete', t('Delete them too (entered by mistake)')]] }] : []),
    { key: 'reason', label: 'Reason', type: 'textarea', req: true, max: 300, span: 2 },
  ];
  const w = formModal({
    title: html`${icon('trash-2')} ${t('Delete invoice')} · ${inv.ref}`, wide: false, submitText: t('Delete for good'), fields, row: { rows: '', reason: '' },
    extra: html`<div class="quote" data-delplan></div>
      <p class="muted small">${t('Payments are not changed: what was paid on this invoice stays received and, on an agreement, becomes the customer\'s credit (to refund or use the usual way). The invoice\'s journal entry is reversed, so the books stay balanced. The agreement history and the activity log keep the reason.')}</p>`,
    onMount: (m) => { m.querySelector('button[type=submit]')?.classList.replace('primary', 'danger'); },
    onSubmit: async (v) => {
      const out = await S.backend.rpc('delete_invoice', { p_id: inv.id, p_reason: v.reason, p_delete_rows: v.rows === 'delete' });
      toast(`${out.ref} ${t('deleted')}${num(out.credit) > 0 ? ` · ${t('Customer credit')} ${money(out.credit)}` : ''}${out.fines_deleted ? ` · ${out.fines_deleted} ${t('row(s) deleted')}` : ''}${out.fines_kept ? ` · ${out.fines_kept} ${t('row(s) kept for a new invoice')}` : ''}`);
      await reload('invoices', 'fines', 'payments', 'allocations', 'rental_balances', 'rental_events');
      if (after) setTimeout(after, 0);
    },
  });
  (async () => {
    const box = w.querySelector('[data-delplan]');
    try {
      const p = await S.backend.rpc('delete_invoice_preview', { p_id: inv.id });
      box.innerHTML = html`<div class="wide"><span>${p.ref} · ${fmtDate(p.issued_on)} · ${t(p.kind)}${p.status === 'void' ? ` · ${t('void')}` : ''}</span><b>${money(p.total)}</b></div>
        ${p.description ? html`<div class="wide"><span class="muted">${p.description}</span></div>` : ''}
        ${num(p.paid) > 0 ? html`<div class="wide"><span>${t('Paid on this invoice')} (${(p.payments || []).map((x) => x.ref).join(', ')})</span><b>${money(p.paid)}</b></div>` : ''}
        ${p.rental_ref ? html`<div class="wide"><span>${t('Agreement')} ${p.rental_ref} · ${t('Balance')}</span><b>${money(p.balance_before)} → ${money(p.balance_after)}</b></div>` : ''}
        ${num(p.fines_reconciled) ? html`<div class="wide"><span>${icon('triangle-alert')} ${p.fines_reconciled} ${t('of its rows are in a reconciled statement period.')}</span></div>` : ''}
        ${p.period_closed ? html`<div class="wide"><span class="neg">${icon('lock')} ${t('The accounting month of this invoice is closed: reopen it first, or the delete is refused.')}</span></div>` : ''}`.toString();
    } catch (ex) {
      box.innerHTML = html`<div class="wide"><span class="neg">${/delete_invoice_preview|could not find the function|schema cache/i.test(ex?.message || '') ? t('Install the v3.26 SQL first (Delete invoice). Nothing was changed.') : (ex?.message || String(ex))}</span></div>`.toString();
    }
  })();
}

export function invoicesPage(root) {
  const v = recordsView('invoices', {
    duplicate: MONEY_DUP.invoices,
    headerExtra: () => (S.can('invoices', 'write') ? html`<button class="btn ghost" data-act="invfines" title="${t('One invoice per agreement for charged fines and tolls that are not invoiced yet.')}">${icon('file-check')} ${t('Invoice charged fines')}</button>` : ''),
    beforeTable: (list) => {
      const open = list.filter((i) => i.status === 'open');
      const due = open.reduce((a, i) => a + num(S.data.invoice_balances.find((b) => b.invoice_id === i.id)?.outstanding), 0);
      const pend = S.data.fines.filter((f) => f.status === 'charged' && !f.invoice_id && f.customer_id).length;
      return html`<div class="kpis sm"><div class="kpi"><span>${t('Open')}</span><b>${money(open.reduce((a, i) => a + num(i.amount) + num(i.vat), 0))}</b><em>${open.length}</em></div>
        <div class="kpi"><span>${t('Outstanding')}</span><b class="${due > 0 ? 'neg' : ''}">${money(due)}</b></div>
        <button type="button" class="kpi clickable" data-act="pendfines" title="${t('Show the list')}"><span>${t('Charged fines not invoiced')}</span><b>${pend}</b><em>${t('Invoice date limit')}: ${fmtDate(S.settings?.fines_invoice_from)}</em><em class="go">${t('Show the list')} →</em></button>
        ${(() => { const w = tollsWaiting(); return html`<button type="button" class="kpi clickable" data-act="pendfines" title="${t('Show the list')}"><span>${t('Salik & Darb not invoiced')}</span><b>${money(w.total)}</b><em>${w.n} ${t('crossings')} · ${t('incl. VAT')}</em></button>`; })()}</div>`;
    },
    rowActions: (i) => html`${actBtn('print', i.id, 'printer', 'Print')}${actBtn('files', i.id, 'file-text', 'Documents')}
      ${i.status === 'open' && num(S.data.invoice_balances.find((b) => b.invoice_id === i.id)?.outstanding) > 0 && S.can('payments', 'write') ? actBtn('receive', i.id, 'hand-coins', 'Receive payment') : ''}
      ${i.status === 'open' && S.can('invoices', 'write') ? actBtn('void', i.id, 'circle-x', 'Void', 'danger') : ''}`,
  });
  const find = (id) => S.data.invoices.find((i) => i.id === id);
  v.wire(root, {
    print: (id) => printInvoice(find(id)),
    files: (id) => openFiles('invoices', id, find(id).ref),
    receive: (id) => {
      const i = find(id); const out = num(S.data.invoice_balances.find((b) => b.invoice_id === id)?.outstanding);
      recordsView('payments', {
        afterSave: async (p) => {
          if (i.rental_id) return; // agreement invoices are settled through the agreement balance
          try { await S.backend.insert('allocations', { payment_id: p.id, invoice_id: i.id, amount: Math.min(out, num(p.amount_base ?? p.amount)) }); await reload('allocations'); } catch (e) { toast(e.message, 'err'); }
        },
      }).openForm(null, { customer_id: i.customer_id, rental_id: i.rental_id, kind: 'payment', amount: out, note: i.ref });
    },
    void: async (id) => {
      const i = find(id);
      if (!(await confirmBox(`${t('Void')} ${i.ref}? ${i.kind === 'fines' ? t('Its fines become available to invoice again.') : ''}`, { okText: t('Void'), danger: true }))) return;
      try { await S.backend.update('invoices', id, { status: 'void' }); toast(t('Saved')); await reload('invoices'); } catch (e) { toast(e.message, 'err'); }
    },
    invfines: async () => {
      try {
        const n = await S.backend.rpc('invoice_fines'); toast(`${n} ${t('invoices created')}`); await reload('invoices');
        if (!n && pendingFines().length) openPendingFines();   // nothing invoiced: show why (usually the date limit)
      } catch (e) { toast(e.message, 'err'); }
    },
    pendfines: () => openPendingFines(),
    // the super admin's Delete opens the safe delete (reason, what it does, payments kept); others keep the plain delete
    ...(S.isAdmin ? { del: (id) => deleteInvoice(find(id)) } : {}),
  });
  const draw = () => v.render(root); draw(); return draw;
}

// "Charged fines not invoiced": the list behind the tile, with a way to invoice the ones picked.
// "Invoice charged fines" skips fines before the invoice date limit in Settings; picking them here invoices them anyway.
const pendingFines = () => S.data.fines.filter((f) => f.status === 'charged' && !f.invoice_id && f.customer_id)
  .sort((a, b) => String(a.occurred_at).localeCompare(String(b.occurred_at)));
export function openPendingFines() {
  const x = lookups(S.data); const list = pendingFines();
  const since = S.settings?.fines_invoice_from ? new Date(`${S.settings.fines_invoice_from}T00:00:00+04:00`) : null;
  const old = (f) => since && new Date(f.occurred_at) < since;
  const canInv = S.can('invoices', 'write');
  const nOld = list.filter(old).length;
  const w = openModal({
    title: html`${icon('file-check')} ${t('Charged fines not invoiced')} · ${list.length}`, wide: true,
    body: list.length ? html`
      ${nOld ? html`<p class="form-msg">${icon('info')} ${nOld} ${t('of these are before the invoice date limit')} (${fmtDate(S.settings?.fines_invoice_from)}), ${t('so "Invoice charged fines" skips them. Tick them here and press "Invoice selected" to invoice them anyway.')}</p>` : ''}
      ${table(list, [
        ...(canInv ? [{ label: '', cell: (f) => html`<input type="checkbox" data-pick value="${f.id}" checked aria-label="${t('Select')}">` }] : []),
        { label: 'Date', cell: (f) => html`${fmtDateTime(f.occurred_at)}${old(f) ? html`<small class="neg block">${t('Before the date limit')}</small>` : ''}` },
        { label: 'Kind', cell: (f) => t(f.kind) },
        { label: 'Reference', cell: (f) => html`<span class="mono">${f.reference || '—'}</span>` },
        { label: 'Car', cell: (f) => plate(x.vehicles[f.vehicle_id]) || `${f.plate_code || ''} ${f.plate_number || ''}`.trim() },
        { label: 'Customer', cell: (f) => x.customers[f.customer_id]?.full_name || '—' },
        { label: 'Agreement', cell: (f) => (f.rental_id ? html`<a class="mono" href="#/rentals?open=${f.rental_id}">${x.rentals[f.rental_id]?.ref || '—'}</a>` : '—') },
        { label: 'Amount', cell: (f) => money(num(f.amount)), cls: 'num' },
        { label: 'Admin fee', cell: (f) => html`${money(num(f.admin_fee))}${f.charge_rate != null ? html`<small class="muted block">${money(f.charge_rate)} ${t('per crossing')}</small>` : ''}`, cls: 'num' },
        { label: 'Charged incl. VAT', cell: (f) => money(fineCharged(f, S.settings?.vat_rate)), cls: 'num' },
      ], { rowAttr: () => 'class="fine-pick"' })}
      <p class="muted small">${kindCounts(list)}</p>
      <div class="form-actions"><a class="btn ghost" href="#/fines?preset=notinv" data-close>${icon('list')} ${t('Open in Fines & Salik')}</a>
        ${canInv ? html`<button class="btn primary" data-invsel>${icon('file-check')} ${t('Invoice selected')}</button>` : ''}</div>`
      : empty('No charged fines are waiting for an invoice', 'circle-check'),
  });
  w.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-invsel]'); if (!b) return;
    const ids = [...w.querySelectorAll('[data-pick]:checked')].map((c) => c.value);
    if (!ids.length) { toast(t('Pick at least one fine'), 'err'); return; }
    b.disabled = true;
    try {
      const n = await S.backend.rpc('invoice_selected_fines', { p_ids: ids });
      toast(`${n} ${t('invoices created')}`); closeModal(); await reload('invoices', 'fines');
    } catch (ex) { toast(ex.message, 'err'); b.disabled = false; }
  });
}

// A new bill can also register a new supplier in the same form (same fields as Setup → Suppliers → New).
const NS = 'ns_';
const supVals = (v) => Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith(NS)).map(([k, x]) => [k.slice(NS.length), x]));
// optional: the supplier may be left empty (expenses), so "Existing supplier" is the default even with no suppliers yet.
export function billSupplierForm({ optional = false } = {}) {
  let created = null; // after a failed save the same supplier is updated, not created twice
  const canNew = () => S.can('suppliers', 'write');
  return {
    formFields: (fields, row) => {
      if (row || !canNew()) return fields;
      const isNew = (v) => v.sup_mode === 'new';
      const supFields = RESOURCES.suppliers.fields.filter((f) => ['name', 'category', 'phone', 'email', 'trn'].includes(f.key))
        .map((f) => ({ ...f, key: NS + f.key, label: { name: 'New supplier name', category: 'Supplier type' }[f.key] || f.label, show: (v) => isNew(v) }));
      const noneYet = !optional && !S.data.suppliers.some((s) => s.active !== false);
      return fields.flatMap((f) => (f.key !== 'supplier_id' ? [f] : [
        { key: 'sup_mode', label: 'Supplier', type: 'select', req: true, def: noneYet ? 'new' : 'existing',
          options: [['existing', t('Existing supplier')], ['new', t('New supplier')]] },
        { ...f, label: 'Existing supplier', show: (v) => !isNew(v) },
        ...supFields,
      ]));
    },
    beforeSave: async (vals, row) => {
      const out = { ...vals };
      if (!row && out.sup_mode === 'new') {
        const name = String(out[NS + 'name'] || '').trim();
        if (!name) throw new Error(t('Type the new supplier\'s name.'));
        const dup = S.data.suppliers.find((s) => s.id !== created?.id && s.name.trim().toLowerCase() === name.toLowerCase());
        if (dup) throw new Error(`${t('A supplier with this name already exists')}: ${dup.code} · ${dup.name}. ${t('Pick it under Existing supplier.')}`);
        const sup = RESOURCES.suppliers.fromForm({ ...supVals(out), name, active: true });
        created = created ? await S.backend.update('suppliers', created.id, sup) : await S.backend.insert('suppliers', sup);
        out.supplier_id = created.id;
        await reload('suppliers');
      }
      for (const k of Object.keys(out)) if (k === 'sup_mode' || k.startsWith(NS)) delete out[k];
      return out;
    },
    reset: () => { created = null; },
  };
}

export function billsPage(root) {
  const bal = (id) => S.data.bill_balances.find((x) => x.bill_id === id);
  const sf = billSupplierForm();
  const v = recordsView('bills', {
    duplicate: MONEY_DUP.bills,
    formFields: (f, row) => { if (!row) sf.reset(); return sf.formFields(f, row); },
    beforeSave: sf.beforeSave,
    presets: { unpaid: { label: 'Not fully paid', fn: (b) => b.status === 'open' && num(bal(b.id)?.outstanding) > 0 } },
    beforeTable: (list) => {
      const open = list.filter((b) => b.status === 'open');
      const today = todayISO();
      const owed = open.reduce((a, b) => a + num(bal(b.id)?.outstanding), 0);
      const overdue = open.filter((b) => b.due_date && b.due_date < today && num(bal(b.id)?.outstanding) > 0);
      return html`<div class="kpis sm"><div class="kpi"><span>${t('Billed')}</span><b>${money(open.reduce((a, b) => a + num(b.amount) + num(b.vat), 0))}</b><em>${open.length}</em></div>
        <div class="kpi"><span>${t('Outstanding')}</span><b class="${owed > 0 ? 'neg' : ''}">${money(owed)}</b><em><a href="#/accounts?tab=suppliers">${t('Supplier statements')}</a></em></div>
        <div class="kpi"><span>${t('Past due date')}</span><b class="${overdue.length ? 'neg' : ''}">${overdue.length}</b></div></div>`;
    },
    rowActions: (b) => html`${actBtn('files', b.id, 'file-text', 'Documents')}${S.can('vouchers', 'write') && b.status === 'open' && num(bal(b.id)?.outstanding) > 0 ? actBtn('pay', b.id, 'banknote', 'Pay') : ''}`,
  });
  v.wire(root, {
    files: (id) => openFiles('bills', id, S.data.bills.find((x) => x.id === id).ref),
    // A payment voucher for what is still owed, linked to the bill when it is saved.
    pay: (id) => {
      const b = S.data.bills.find((x) => x.id === id); const out = num(bal(id)?.outstanding);
      recordsView('vouchers', {
        afterSave: async (vc) => {
          try { await S.backend.insert('allocations', { voucher_id: vc.id, bill_id: b.id, amount: Math.min(out, num(vc.amount_base ?? vc.amount)) }); await reload('allocations', 'bills'); }
          catch (e) { toast(e.message, 'err'); }
          if (vc.status === 'pending') toast(t('The voucher is waiting for approval'));
        },
      }).openForm(null, { direction: 'payment', party_type: 'supplier', supplier_id: b.supplier_id, purpose: 'bill', amount: out, note: `${b.ref}${b.bill_no ? ' / ' + b.bill_no : ''}` });
    },
  });
  const draw = () => v.render(root); draw(); return draw;
}

export function printVoucher(vc) {
  const party = vc.party_type === 'supplier' ? nameOf(S.data.suppliers, vc.supplier_id) : vc.party_type === 'employee' ? nameOf(S.data.employees, vc.employee_id, (e) => `${e.code} · ${e.full_name}`) : vc.party_name;
  const pay = vc.direction === 'payment';
  const who = (id) => S.data.profiles?.find((p) => p.id === id)?.full_name || '';
  const bills = S.data.allocations.filter((a) => a.voucher_id === vc.id).map((a) => `${S.data.bills.find((b) => b.id === a.bill_id)?.ref} (${money(a.amount)})`);
  printDoc(pay ? 'Payment voucher · سند صرف' : 'Receipt voucher · سند قبض', vc.ref, html`
    ${vc.status === 'cancelled' ? html`<p class="void-stamp">CANCELLED</p>` : ['draft', 'pending'].includes(vc.status) ? html`<p class="void-stamp">${vc.status === 'draft' ? 'DRAFT' : 'NOT APPROVED'}</p>` : ''}
    <table><tr><th>${pay ? 'Paid to' : 'Received from'}</th><td colspan="3"><b>${party}</b> (${t(vc.party_type)})</td></tr>
      <tr><th>Amount</th><td><b>${money(vc.amount_base ?? vc.amount)}</b>${vc.currency && vc.currency !== cur() ? html` (${vc.currency} ${money(vc.amount, false)} @ ${vc.fx_rate})` : ''}</td><th>Date</th><td>${fmtDate(vc.paid_on)}</td></tr>
      <tr><th>Method</th><td>${t(vc.method)}</td><th>Cheque / transfer no.</th><td>${vc.cheque_no || '—'}</td></tr>
      <tr><th>Purpose</th><td colspan="3">${t(vc.purpose)}${vc.note ? ' · ' + vc.note : ''}</td></tr>
      ${bills.length ? html`<tr><th>Bills paid</th><td colspan="3">${bills.join(', ')}</td></tr>` : ''}</table>
    <p class="words">${amountInWords(vc.amount_base ?? vc.amount, cur())}</p>
    <div class="sign three"><div>Prepared by<br><small>${who(vc.created_by)}</small></div><div>Approved by<br><small>${who(vc.approved_by)}</small></div><div>${pay ? 'Received by' : 'Paid by'}</div></div>`, { date: vc.paid_on });
}

export function vouchersPage(root) {
  const v = recordsView('vouchers', {
    duplicate: MONEY_DUP.vouchers,
    // v3.43: an admin may edit a posted voucher (private.vouchers_before)
    formExtra: (p) => (p && p.status !== 'draft' && S.isAdmin ? html`<p class="muted small">${icon('info')} ${t('This voucher keeps its number. If it is posted, the ledger is corrected when you save.')}</p>` : ''),
    presets: { mine: { label: 'Waiting for approval', alert: true, fn: (p) => p.status === 'pending' } },
    beforeTable: (list) => {
      const s = (d) => list.filter((p) => p.direction === d).reduce((a, p) => a + vchBase(p), 0);
      const pend = S.data.vouchers.filter((p) => p.status === 'pending');
      return html`<div class="kpis sm"><div class="kpi"><span>${t('Payments')}</span><b class="neg">${money(s('payment'))}</b></div>
        <div class="kpi"><span>${t('Receipts')}</span><b class="pos">${money(s('receipt'))}</b></div>
        <div class="kpi"><span>${t('Waiting for approval')}</span><b class="${pend.length ? 'neg' : ''}">${pend.length}</b><em>${S.settings?.approval_limit > 0 ? `${t('Above')} ${money(S.settings.approval_limit)}` : t('Approvals are off')}</em></div></div>`;
    },
    rowActions: (p) => html`${actBtn('print', p.id, 'printer', 'Print')}${actBtn('files', p.id, 'file-text', 'Documents')}
      ${p.status === 'draft' && S.can('vouchers', 'write') ? actBtn('submit', p.id, 'play', 'Post or send for approval') : ''}
      ${p.status === 'pending' && S.can('vouchers', 'approve') && ![p.created_by, p.submitted_by].includes(S.me?.id) ? html`${actBtn('approve', p.id, 'circle-check', 'Approve')}${actBtn('reject', p.id, 'undo-2', 'Send back to draft')}` : ''}
      ${p.direction === 'payment' && p.party_type === 'supplier' && p.status !== 'cancelled' && S.can('allocations', 'write') ? actBtn('alloc', p.id, 'link-2', 'Allocate to bills') : ''}
      ${p.status !== 'cancelled' && S.can('vouchers', 'cancel') ? actBtn('cancel', p.id, 'ban', 'Cancel', 'danger') : ''}`,
  });
  const find = (id) => S.data.vouchers.find((p) => p.id === id);
  const act = async (id, action, note = '') => {
    try { const st = await S.backend.rpc('voucher_action', { p_id: id, p_action: action, p_note: note }); toast(`${find(id).ref} · ${t(st)}`); await reload('vouchers'); }
    catch (e) { toast(e.message, 'err'); }
  };
  v.wire(root, {
    print: (id) => printVoucher(find(id)),
    files: (id) => openFiles('vouchers', id, find(id).ref),
    alloc: (id) => openAllocations('voucher', find(id)),
    submit: (id) => act(id, 'submit'),
    approve: async (id) => { if (await confirmBox(`${t('Approve')} ${find(id).ref} · ${money(find(id).amount_base)}?`, { okText: t('Approve') })) act(id, 'approve'); },
    reject: (id) => askReason(`${t('Send back to draft')} · ${find(id).ref}`, t('Send back'), (r) => act(id, 'reject', r), { required: false, label: 'Note' }),
    cancel: (id) => askReason(`${t('Cancel')} ${find(id).ref}`, t('Cancel voucher'), (r) => act(id, 'cancel', r)),
  });
  const draw = () => v.render(root); draw(); return draw;
}
