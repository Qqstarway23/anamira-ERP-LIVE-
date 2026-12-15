// Number checks: records that look entered twice, and amounts that do not add up (VAT, totals, payments, the books).
// Everything here is read-only: it only points at numbers for a person to look at. A check marked "OK" stays quiet
// until its numbers change (the key holds the ids and amounts it was raised on).
import { num, round2, fmtDate, dayOf as day } from './util.js';
import { vatCheckRows, listPrice } from './rules.js';
import { S, onData } from './store.js';

const near = (a, b) => Math.abs(round2(a) - round2(b)) <= 0.01;
const norm = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const amt = (n) => round2(n).toFixed(2);

export const AREA = {
  rentals: { label: 'Rental agreement', href: (r) => (r.id ? `#/rentals?open=${r.id}` : '#/rentals?flag=1') },
  payments: { label: 'Payment', href: () => '#/payments?flag=1' },
  invoices: { label: 'Invoice', href: () => '#/invoices?flag=1' },
  bills: { label: 'Supplier bill', href: () => '#/bills?flag=1' },
  expenses: { label: 'Expense', href: () => '#/expenses?flag=1' },
  vouchers: { label: 'Voucher', href: () => '#/vouchers?flag=1' },
  journals: { label: 'Journal entry', href: () => '#/accounting?tab=journals&flag=1' },
  books: { label: 'Books', href: () => '#/accounting?tab=statements&r=tb' },
};
export const KIND = {
  duplicate: { label: 'Entered twice?', icon: 'layers' },
  vat: { label: 'VAT does not add up', icon: 'receipt' },
  total: { label: 'Total does not match', icon: 'circle-alert' },
  overpaid: { label: 'Paid more than the total', icon: 'hand-coins' },
  ledger: { label: 'Books do not match', icon: 'scale' },
  price: { label: 'Not the list price', icon: 'tag' },
};

const refOf = {
  rentals: (r) => r.ref, payments: (r) => r.ref, invoices: (r) => r.ref, vouchers: (r) => r.ref, journals: (r) => r.ref,
  bills: (r) => `${r.ref}${r.bill_no ? ` / ${r.bill_no}` : ''}`,
  expenses: (r) => `${r.category} ${fmtDate(r.spent_on)}${r.description ? ` · ${r.description}` : ''}`,
};
const dateOf = { rentals: (r) => day(r.start_at), payments: (r) => day(r.paid_at), invoices: (r) => r.issued_on, bills: (r) => r.bill_date,
  expenses: (r) => r.spent_on, vouchers: (r) => r.paid_on, journals: (r) => r.entry_date };
const totalOf = { rentals: (r) => num(r.total), payments: (r) => num(r.amount_base ?? r.amount), invoices: (r) => num(r.amount) + num(r.vat),
  bills: (r) => num(r.amount) + num(r.vat), expenses: (r) => num(r.amount) + num(r.vat), vouchers: (r) => num(r.amount_base ?? r.amount), journals: (r) => num(r.total) };

// ── The checks ──────────────────────────────────────────────────────────────
// d: the loaded tables (S.data), settings: company settings. tb: trial balance totals { debit, credit } or null.
export function runChecks(d, settings = {}, tb = null) {
  const out = [];
  const add = (table, row, kind, sev, msg, key, extra = {}) => out.push({
    key, kind, sev, table, id: row?.id || null, ref: row ? refOf[table](row) : extra.ref || '', date: row ? dateOf[table](row) : extra.date || '',
    amount: row ? round2(totalOf[table](row)) : extra.amount ?? null, msg, href: AREA[table].href(row || {}), ...extra,
  });
  const cust = (id) => (d.customers || []).find((c) => c.id === id)?.full_name || '';
  const supp = (id) => (d.suppliers || []).find((s) => s.id === id)?.name || '';

  // 1. Entered twice: the same document typed in again. Each row of a group points at the others.
  const dupes = (table, rows, keyFn, sev, why) => {
    const groups = new Map();
    for (const r of rows) { const k = keyFn(r); if (k == null) continue; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const ids = g.map((r) => r.id).sort().join(',');
      for (const r of g) {
        const others = g.filter((x) => x !== r).map((x) => refOf[table](x)).join(', ');
        add(table, r, 'duplicate', sev, `${why(r)}: ${others}. Please check it was not entered twice.`, `dup:${table}:${ids}:${amt(totalOf[table](r))}`, { group: ids });
      }
    }
  };
  dupes('payments', (d.payments || []).filter((p) => p.status !== 'cancelled'),
    (p) => [p.customer_id, p.rental_id || '', p.kind, p.method, amt(p.amount_base ?? p.amount), day(p.paid_at)].join('|'), 'check',
    (p) => `Same customer${p.rental_id ? ', agreement' : ''}, amount ${amt(p.amount_base ?? p.amount)}, ${p.method} and day as`);
  dupes('invoices', (d.invoices || []).filter((i) => i.status === 'open'),
    (i) => [i.customer_id, i.rental_id || '', i.kind, amt(num(i.amount) + num(i.vat)), i.issued_on].join('|'), 'check',
    (i) => `Same customer${i.rental_id ? ', agreement' : ''}, kind, total ${amt(num(i.amount) + num(i.vat))} and date as`);
  const bills = (d.bills || []).filter((b) => b.status === 'open');
  dupes('bills', bills, (b) => (norm(b.bill_no) ? [b.supplier_id, norm(b.bill_no)].join('|') : null), 'wrong',
    (b) => `Supplier bill number "${b.bill_no}" from ${supp(b.supplier_id)} is also on`);
  dupes('bills', bills.filter((b) => !norm(b.bill_no) || !bills.some((x) => x !== b && x.supplier_id === b.supplier_id && norm(x.bill_no) === norm(b.bill_no))),
    (b) => [b.supplier_id, amt(num(b.amount) + num(b.vat)), b.bill_date].join('|'), 'check',
    (b) => `Same supplier, total ${amt(num(b.amount) + num(b.vat))} and date as`);
  dupes('expenses', d.expenses || [],
    (e) => [e.category, amt(e.amount), amt(e.vat), e.spent_on, e.vehicle_id || '', e.method, norm(e.description), e.supplier_id || '', norm(e.invoice_no || ''), norm(e.car_text || ''), e.operational_car_id || ''].join('|'), 'check',
    (e) => `Same kind, amount ${amt(num(e.amount) + num(e.vat))}, day and description as`);
  dupes('vouchers', (d.vouchers || []).filter((v) => v.status !== 'cancelled'),
    (v) => [v.direction, v.party_type, v.supplier_id || v.employee_id || norm(v.party_name), v.purpose, amt(v.amount_base ?? v.amount), v.paid_on, norm(v.cheque_no)].join('|'), 'check',
    (v) => `Same party, purpose, amount ${amt(v.amount_base ?? v.amount)} and date as`);
  dupes('rentals', (d.rentals || []).filter((r) => r.status !== 'cancelled'),
    (r) => [r.customer_id, r.vehicle_id, day(r.start_at)].join('|'), 'check',
    (r) => `Same customer (${cust(r.customer_id)}), car and start day as`);
  const live = (d.journals || []).filter((j) => j.status === 'posted' && !j.reversal_of && !j.reversed_by);
  dupes('journals', live.filter((j) => j.source_type === 'manual'),
    (j) => [j.entry_date, amt(j.total), norm(j.description)].join('|'), 'check',
    (j) => `Same date, amount ${amt(j.total)} and description as`);
  dupes('journals', live.filter((j) => j.source_type !== 'manual' && j.source_id),
    (j) => [j.source_type, j.source_id].join('|'), 'wrong',
    (j) => `${j.source_ref || j.source_type} is posted to the books more than once, also by`);

  // 1b. Price: a booked or running agreement whose daily rate is not the car's price list (tariff card, else the car's
  //     own daily / weekly / monthly price). A price agreed with the customer is fine: mark it OK.
  const incl = (b) => (b ? 'incl. VAT' : '+ VAT');
  const swapped = new Set((d.vehicle_replacements || []).map((x) => x.rental_id)); // a replacement car keeps the agreed price
  for (const r of (d.rentals || []).filter((x) => ['booked', 'active'].includes(x.status) && !swapped.has(x.id))) {
    const lp = listPrice(d.tariff_cards, (d.vehicles || []).find((v) => v.id === r.vehicle_id), r.customer_id, r.start_at, r.end_at);
    if (!lp || !(lp.rate > 0)) continue;
    // v3.17: on an agreement without VAT the VAT basis does not matter, only the rate
    if (near(num(r.daily_rate), lp.rate) && (!num(r.vat_rate) || (r.price_includes_vat !== false) === lp.incl)) continue;
    add('rentals', r, 'price', 'check', `Daily rate ${amt(r.daily_rate)} ${incl(r.price_includes_vat !== false)}, but the price list says ${amt(lp.rate)} ${incl(lp.incl)} (${lp.card ? `tariff card ${lp.card.name}` : 'car price'}). If it was not agreed with the customer, correct it under Edit.`,
      `price:rentals:${r.id}:${amt(r.daily_rate)}:${r.price_includes_vat !== false}:${amt(lp.rate)}:${lp.incl}`, { field: 'daily_rate' });
  }

  // 2. VAT: miscalculated VAT on agreements, invoices, bills and expenses (same rules as Accounting → VAT check).
  //    "No VAT" notes are left to the VAT check page: they are a question, not a wrong number.
  const vtab = { rental: 'rentals', invoice: 'invoices', bill: 'bills', expense: 'expenses' };
  for (const v of vatCheckRows({ ...d, rentals: d.rentals || [], customers: d.customers || [], vehicles: d.vehicles || [] }, num(settings?.vat_rate) || 5, num(settings?.rental_vat_rate))) {
    if (!v.issue || v.issue === 'no_vat') continue;
    const table = vtab[v.source]; const row = (d[table] || []).find((x) => x.id === v.id); if (!row) continue;
    add(table, row, 'vat', v.severity === 'error' ? 'wrong' : 'check', `${v.message}.`, `vat:${table}:${v.id}:${amt(v.vat)}:${amt(v.total)}`, { field: 'vat' });
  }

  // 3. Totals: amount + VAT must equal the total that is shown and charged.
  for (const r of (d.rentals || []).filter((x) => x.status !== 'cancelled')) {
    if (!near(num(r.total), num(r.subtotal) + num(r.vat)) && !out.some((o) => o.kind === 'vat' && o.id === r.id)) {
      add('rentals', r, 'total', 'wrong', `Total ${amt(r.total)} is not the amount before VAT ${amt(r.subtotal)} + VAT ${amt(r.vat)} = ${amt(num(r.subtotal) + num(r.vat))}.`, `tot:rentals:${r.id}:${amt(r.total)}`);
    }
  }
  for (const [table, bal, idk] of [['invoices', 'invoice_balances', 'invoice_id'], ['bills', 'bill_balances', 'bill_id']]) {
    for (const x of (d[table] || []).filter((y) => y.status === 'open')) {
      const b = (d[bal] || []).find((y) => y[idk] === x.id);
      if (b && b.total != null && !near(num(b.total), num(x.amount) + num(x.vat))) {
        add(table, x, 'total', 'wrong', `Total ${amt(b.total)} is not amount ${amt(x.amount)} + VAT ${amt(x.vat)}.`, `tot:${table}:${x.id}:${amt(b.total)}`);
      }
    }
  }

  // 4. Paid more than the total: customer credits to refund or use, suppliers paid twice.
  for (const r of (d.rentals || []).filter((x) => x.status === 'returned')) {
    const b = (d.rental_balances || []).find((y) => y.rental_id === r.id);
    if (b && num(b.balance) < -0.009) {
      add('rentals', r, 'overpaid', 'check', `Paid ${amt(b.paid)}, but the agreement${num(b.invoiced) ? ' and its invoices come' : ' comes'} to ${amt(num(b.total) + num(b.invoiced))}: ${amt(-num(b.balance))} too much. Refund it, use it on another agreement, or check for a payment entered twice.`,
        `over:rentals:${r.id}:${amt(b.balance)}`, { field: 'balance' });
    }
  }
  for (const x of (d.invoices || []).filter((y) => y.status === 'open')) {
    const b = (d.invoice_balances || []).find((y) => y.invoice_id === x.id);
    if (b && num(b.outstanding) < -0.009) add('invoices', x, 'overpaid', 'check', `Payments add up to ${amt(num(b.total) - num(b.outstanding))} on a total of ${amt(b.total)}: ${amt(-num(b.outstanding))} too much.`, `over:invoices:${x.id}:${amt(b.outstanding)}`);
  }
  for (const x of (d.bills || []).filter((y) => y.status === 'open')) {
    const b = (d.bill_balances || []).find((y) => y.bill_id === x.id);
    if (b && num(b.outstanding) < -0.009) add('bills', x, 'overpaid', 'check', `Vouchers add up to ${amt(num(b.total) - num(b.outstanding))} on a bill of ${amt(b.total)}: ${amt(-num(b.outstanding))} paid too much.`, `over:bills:${x.id}:${amt(b.outstanding)}`);
  }

  // 5. The books: each document's entry must carry the document's total, and the trial balance must balance.
  if ((d.journals || []).length) {
    const SRC = { rental: 'rentals', invoice: 'invoices', payment: 'payments', bill: 'bills', expense: 'expenses', voucher: 'vouchers' };
    const want = {
      rentals: (r) => (r.status === 'returned' && num(r.total) > 0 ? num(r.total) : 0),
      invoices: (i) => (i.status === 'open' ? num(i.amount) + num(i.vat) : 0),
      payments: (p) => (p.status !== 'cancelled' ? num(p.amount_base ?? p.amount) : 0),
      bills: (b) => (b.status === 'open' ? num(b.amount) + num(b.vat) : 0),
      expenses: (e) => num(e.amount) + num(e.vat),
      vouchers: (v) => (v.status === 'posted' ? num(v.amount_base ?? v.amount) : 0),
    };
    const byDoc = new Map();
    for (const j of live) if (SRC[j.source_type]) byDoc.set(`${j.source_type}:${j.source_id}`, [...(byDoc.get(`${j.source_type}:${j.source_id}`) || []), j]);
    for (const [src, table] of Object.entries(SRC)) {
      for (const x of d[table] || []) {
        const js = byDoc.get(`${src}:${x.id}`) || []; const w = round2(want[table](x));
        const booked = round2(js.reduce((s, j) => s + num(j.total), 0));
        if (js.length === 1 && w > 0 && !near(booked, w)) {
          add(table, x, 'ledger', 'wrong', `The books show ${amt(booked)} (${js[0].ref}), but the ${AREA[table].label.toLowerCase()} is ${amt(w)}. Re-save the document, or ask your accountant to correct the entry.`, `led:${table}:${x.id}:${amt(booked)}:${amt(w)}`);
        } else if (!js.length && w > 0) {
          add(table, x, 'ledger', 'check', `${amt(w)} is not in the books yet (no journal entry). Accounting → Accounting setup → "Post documents without an entry" adds it.`, `led:${table}:${x.id}:none:${amt(w)}`);
        } else if (js.length === 1 && w === 0 && booked > 0) {
          add(table, x, 'ledger', 'wrong', `The document is void, cancelled or zero, but ${js[0].ref} still has ${amt(booked)} in the books.`, `led:${table}:${x.id}:${amt(booked)}:0`);
        }
      }
    }
  }
  if (tb && !near(tb.debit, tb.credit)) {
    add('books', null, 'ledger', 'wrong', `Trial balance is off: debits ${amt(tb.debit)}, credits ${amt(tb.credit)}, a difference of ${amt(Math.abs(tb.debit - tb.credit))}.`,
      `tb:${amt(tb.debit)}:${amt(tb.credit)}`, { ref: 'Trial balance', amount: round2(tb.debit - tb.credit) });
  }
  return out;
}

// ── Marked as OK ────────────────────────────────────────────────────────────
// Shared through settings.checks_ok when the v3.4 SQL is installed; otherwise kept on this device.
const LOCAL = 'anamira.checks_ok';
const local = () => { try { return JSON.parse(localStorage.getItem(LOCAL) || '{}') || {}; } catch { return {}; } };
export const okKeys = () => ({ ...local(), ...(S.settings?.checks_ok || {}) });
export async function markOk(key, ok = true) {
  try {
    const r = await S.backend.rpc('set_check_ok', { p_key: key, p_ok: ok });
    S.settings = { ...S.settings, checks_ok: r || {} };
    const l = local(); delete l[key]; try { localStorage.setItem(LOCAL, JSON.stringify(l)); } catch { /* ignore */ }
    return 'shared';
  } catch (e) {
    const l = local(); if (ok) l[key] = { at: new Date().toISOString(), by: S.me?.full_name || '' }; else delete l[key];
    try { localStorage.setItem(LOCAL, JSON.stringify(l)); } catch { /* ignore */ }
    return 'device';
  } finally { bump(); }
}

// ── Cached results for the page being shown ─────────────────────────────────
let cache = null; let tb = null; let tbFor = null; const subs = new Set();
const bump = () => { cache = null; subs.forEach((f) => f()); };
export const onChecks = (fn) => subs.add(fn);
export const notifyChecks = () => bump();
onData(() => { cache = null; refreshTb(); });
const canBooks = () => ['admin', 'manager', 'accountant'].includes(S.role);
async function refreshTb() {
  if (!canBooks() || !S.data.journals?.length || tbFor === S.data.journals) return;
  tbFor = S.data.journals;
  try {
    const rows = await S.backend.rpc('gl_balances', { p_from: null, p_to: null, p_branch: null });
    const next = { debit: round2((rows || []).reduce((s, r) => s + num(r.debit), 0)), credit: round2((rows || []).reduce((s, r) => s + num(r.credit), 0)) };
    if (!tb || tb.debit !== next.debit || tb.credit !== next.credit) { tb = next; bump(); }
  } catch { /* no rights or offline: the trial balance check is skipped */ }
}
// All open issues (not marked OK), newest first.
export function issues({ includeOk = false } = {}) {
  if (tbFor === null) refreshTb();
  if (!cache) {
    const all = runChecks(S.data, S.settings, tb);
    all.sort((a, b) => (a.sev === b.sev ? 0 : a.sev === 'wrong' ? -1 : 1) || String(b.date).localeCompare(String(a.date)));
    cache = all;
  }
  if (includeOk) return cache;
  const ok = okKeys(); return cache.filter((i) => !ok[i.key]);
}
// issues for one table, by row id
export function flagsFor(table) {
  const m = new Map();
  for (const i of issues()) if (i.table === table && i.id) m.set(i.id, [...(m.get(i.id) || []), i]);
  return m;
}
export const summaryText = (list) => {
  const n = (k) => list.filter((i) => i.kind === k).length;
  return Object.keys(KIND).filter(n).map((k) => `${n(k)} × ${KIND[k].label.replace('?', '')}`).join(' · ');
};
