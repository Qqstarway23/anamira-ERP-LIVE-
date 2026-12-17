// Fines and Tolls: search a car by name or plate, pick it, and see every fine and toll (Salik, Darb, parking)
// it got, with the customer who had the car at that moment: the renter it is charged to, or, for a fine not
// matched yet, the agreement whose rental period covers the fine's date. Lists past and current renters,
// filters by kind, period and customer, and prints the car's statement (or one customer's part) on the letterhead.
import { html, icon, money, fmtDate, fmtDateTime, plate, carName, num, sum } from '../util.js';
import { t } from '../i18n.js';
import { table, plateTag, badge, wireActions } from '../ui.js';
import { lookups, nameOf } from '../schema.js';
import { TOLL_KINDS, fineCharged } from '../rules.js';
import { printDoc, exportCsv } from './doc.js';
import { S } from '../store.js';

const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9؀-ۿ]/g, '');
const plateKey = (o) => norm(`${o?.plate_code || ''}${o?.plate_number || ''}`);
// what the customer pays for the fine: amount + admin fee + VAT on the fee (inside a Salik / Darb price that includes VAT)
const due = (f) => fineCharged(f, S.settings?.vat_rate);
const isToll = (f) => TOLL_KINDS.includes(f.kind);
const empName = (id) => nameOf(S.data.employees, id, (e) => e.full_name);
const rentalEnd = (r) => new Date(r.returned_at || (r.status === 'active' ? Math.max(Date.now(), +new Date(r.end_at)) : r.end_at));

// Words a car can be found by: plate (with and without spaces), make, model, year, colour.
const carWords = (v) => [plate(v), plateKey(v), v.plate_number, v.make, v.model, `${v.make} ${v.model}`, v.year, v.color].map((s) => String(s ?? '').toLowerCase()).join(' ');
export function searchCars(q, vehicles = S.data.vehicles) {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  return vehicles.filter((v) => words.every((w) => carWords(v).includes(w) || plateKey(v).includes(norm(w))));
}

// Every fine of a car: linked to it, or not linked yet but carrying its plate.
export function finesOfCar(v, fines = S.data.fines) {
  const k = plateKey(v);
  return fines.filter((f) => f.vehicle_id === v.id || (!f.vehicle_id && k && plateKey(f) === k));
}

// The times each agreement had this car: its own car, the car it was swapped to, or the car it was swapped from.
export function legsOfCar(v, data = S.data) {
  const legs = [];
  for (const r of data.rentals.filter((r) => ['booked', 'active', 'returned'].includes(r.status))) {
    const reps = (data.vehicle_replacements || []).filter((p) => p.rental_id === r.id).sort((a, b) => new Date(a.replaced_at) - new Date(b.replaced_at));
    if (r.vehicle_id === v.id) {
      const inAt = reps.filter((p) => p.new_vehicle_id === v.id).pop()?.replaced_at;
      legs.push({ r, from: new Date(inAt || r.start_at), to: rentalEnd(r) });
    }
    for (const p of reps.filter((q) => q.old_vehicle_id === v.id)) {
      const before = reps.filter((q) => q.new_vehicle_id === v.id && new Date(q.replaced_at) < new Date(p.replaced_at)).pop();
      legs.push({ r, from: new Date(before?.replaced_at || r.start_at), to: new Date(p.replaced_at) });
    }
  }
  return legs.sort((a, b) => b.from - a.from);
}

// Who a fine belongs to: the customer it is charged to, the employee (staff use), or the agreement that had the car then.
export function whoOf(f, legs) {
  if (f.customer_id) return { cust: f.customer_id, rental: f.rental_id, how: 'charged' };
  if (f.employee_id) return { emp: f.employee_id, how: 'employee' };
  const at = new Date(f.occurred_at);
  const leg = legs.find((l) => l.r.status !== 'booked' && at >= l.from && at < l.to);
  return leg ? { cust: leg.r.customer_id, rental: leg.r.id, how: 'date' } : { how: 'none' };
}

export function mountFinesTolls(root, params) {
  const st = { q: '', car: params?.get('car') || '', kind: '', from: '', to: '', cust: '' };
  let view = null; // what the open car shows, for print and CSV

  const shell = () => {
    root.innerHTML = html`<div class="page-head"><div><h1>${icon('siren')} ${t('Fines and Tolls')}</h1>
        <p class="muted">${t('Type a car name or plate, pick the car, and print its fines and tolls with the customer who had it each time.')}</p></div>
      <div class="head-actions" data-head></div></div>
      <div class="toolbar"><label class="search ft-search">${icon('search')}<input type="search" data-q placeholder="${t('Car name or plate, e.g. Sonata or 12345')}" aria-label="${t('Search')}" autocomplete="off" value="${st.q}"></label></div>
      <div data-body></div>`.toString();
    draw();
  };

  const draw = () => {
    const x = lookups(S.data);
    const v = st.car && x.vehicles[st.car];
    root.querySelector('[data-head]').innerHTML = v ? html`<button class="btn ghost" data-act="back">${icon('undo-2')} ${t('All cars')}</button>
      <button class="btn ghost" data-act="csv">${icon('download')} ${t('Export CSV')}</button>
      <button class="btn primary" data-act="print">${icon('printer')} ${t('Print')}</button>`.toString() : '';
    root.querySelector('[data-body]').innerHTML = (v ? carView(v, x) : results(x)).toString();
  };

  // ── Search results: cars that match, with their fines totals ──
  const results = (x) => {
    view = null;
    const cars = searchCars(st.q).map((v) => {
      const fs = finesOfCar(v);
      const legs = legsOfCar(v);
      const now = legs.find((l) => l.r.status === 'active');
      return { v, fs, n: fs.length, total: sum(fs, due), renters: new Set(legs.map((l) => l.r.customer_id)).size, now };
    }).sort((a, b) => b.total - a.total || plate(a.v).localeCompare(plate(b.v)));
    if (!cars.length) return html`<div class="empty"><p>${t('No car matches')} “${st.q}”.</p></div>`;
    return html`<p class="muted small">${st.q ? `${cars.length} ${t('cars match')}` : t('All cars, most fines first. Type to narrow the list.')}</p>
      <div class="car-grid">${cars.map((c) => html`<article class="car-card ${c.v.status} ft-car" data-act="car" data-id="${c.v.id}" role="button" tabindex="0">
        <header>${plateTag(c.v)}${badge(c.v.status)}</header>
        <h3>${carName(c.v)}${c.v.year ? ` ${c.v.year}` : ''}</h3>
        <p class="small">${icon('siren')} <b>${c.n}</b> ${t('fines & tolls')} · <b>${money(c.total)}</b></p>
        <p class="small muted">${icon('users')} ${c.renters} ${t('customers had this car')}${c.now ? html` · ${t('On rent to')} ${x.customers[c.now.r.customer_id]?.full_name || '—'}` : ''}</p>
        <footer><span class="btn sm ghost">${icon('search')} ${t('Show fines')}</span></footer></article>`)}</div>`;
  };

  // ── One car: renters and fines ──
  const carView = (v, x) => {
    const legs = legsOfCar(v);
    const all = finesOfCar(v).map((f) => ({ f, w: whoOf(f, legs) }));
    const inPeriod = (f) => (!st.from || new Date(f.occurred_at) >= new Date(`${st.from}T00:00:00+04:00`)) && (!st.to || new Date(f.occurred_at) < new Date(new Date(`${st.to}T00:00:00+04:00`).getTime() + 86400000));
    const kindOk = (f) => !st.kind || (st.kind === 'tolls' ? isToll(f) : !isToll(f));
    const scoped = all.filter(({ f }) => inPeriod(f) && kindOk(f));
    const rows = scoped.filter(({ w }) => !st.cust || (st.cust === '-' ? !w.cust : w.cust === st.cust)).sort((a, b) => new Date(b.f.occurred_at) - new Date(a.f.occurred_at));

    // Customers who had the car (newest first), with their fines in the current kind / period.
    const byCust = new Map();
    for (const l of legs) {
      const c = byCust.get(l.r.customer_id) || { id: l.r.customer_id, refs: [], from: l.from, to: l.to, now: false, booked: false };
      c.refs.push(l.r.ref); c.from = l.from < c.from ? l.from : c.from; c.to = l.to > c.to ? l.to : c.to;
      if (l.r.status === 'active') c.now = true; if (l.r.status === 'booked') c.booked = true;
      byCust.set(l.r.customer_id, c);
    }
    for (const { w } of scoped) if (w.cust && !byCust.has(w.cust)) byCust.set(w.cust, { id: w.cust, refs: [x.rentals[w.rental]?.ref].filter(Boolean), from: null, to: null, now: false, booked: false });
    const renters = [...byCust.values()].map((c) => {
      const mine = scoped.filter(({ w }) => w.cust === c.id).map(({ f }) => f);
      return { ...c, refs: [...new Set(c.refs)], n: mine.length, tolls: mine.filter(isToll).length, total: sum(mine, due), open: mine.filter((f) => !f.invoice_id && f.status !== 'paid').length };
    }).sort((a, b) => (b.now - a.now) || ((b.to || 0) - (a.to || 0)));
    const noOne = scoped.filter(({ w }) => !w.cust);

    const cols = [
      { label: 'Occurred', cell: ({ f }) => fmtDateTime(f.occurred_at), csv: ({ f }) => fmtDateTime(f.occurred_at) },
      { label: 'Kind', cell: ({ f }) => html`<b>${t(f.kind)}</b>${f.source ? html` <small class="muted">${f.source}</small>` : ''}<small class="muted block mono">${f.reference || ''}</small>`, csv: ({ f }) => [f.kind, f.source, f.reference].filter(Boolean).join(' | ') },
      { label: 'Details', cell: ({ f }) => html`<small>${[f.description, f.location].filter(Boolean).join(' · ') || '—'}</small>`, csv: ({ f }) => [f.description, f.location].filter(Boolean).join(' | ') },
      { label: 'Customer', cell: ({ w }) => (w.cust ? html`${x.customers[w.cust]?.full_name || '—'}${w.how === 'date' ? html`<small class="neg block">${t('by date, not charged yet')}</small>` : ''}`
        : w.emp ? html`${empName(w.emp)}<small class="muted block">${t('Staff use')}</small>` : html`<span class="muted">${t('No rental at that time')}</span>`),
      csv: ({ w }) => (w.cust ? `${x.customers[w.cust]?.full_name || ''}${w.how === 'date' ? ' (by date, not charged yet)' : ''}` : w.emp ? `${empName(w.emp)} (staff)` : 'No rental at that time') },
      { label: 'Agreement', cell: ({ w }) => html`<span class="mono">${x.rentals[w.rental]?.ref || '—'}</span>`, csv: ({ w }) => x.rentals[w.rental]?.ref || '' },
      { label: 'Amount', cell: ({ f }) => money(f.amount, false), cls: 'num', csv: ({ f }) => num(f.amount) },
      { label: 'Admin fee', cell: ({ f }) => html`${money(f.admin_fee, false)}${f.charge_rate != null ? html`<small class="muted block">${money(f.charge_rate, false)} ${t('per crossing')}</small>` : ''}`, cls: 'num', csv: ({ f }) => num(f.admin_fee) },
      { label: 'Total incl. VAT', cell: ({ f }) => html`<b>${money(due(f), false)}</b>`, cls: 'num', csv: ({ f }) => due(f) },
      { label: 'Status', cell: ({ f }) => html`${badge(f.status)}${f.invoice_id ? html`<small class="muted block mono">${nameOf(S.data.invoices, f.invoice_id, (i) => i.ref)}</small>` : ''}`, csv: ({ f }) => f.status },
    ];
    const period = st.from || st.to ? `${st.from ? fmtDate(st.from) : '…'} → ${st.to ? fmtDate(st.to) : fmtDate(new Date())}` : t('All dates');
    const kindLabel = st.kind === 'tolls' ? t('Tolls only') : st.kind === 'fines' ? t('Fines only') : t('Fines and tolls');
    const custName = st.cust === '-' ? t('No customer') : st.cust ? x.customers[st.cust]?.full_name : '';
    view = { v, rows, cols, renters, period, kindLabel, custName, x };

    const fs = rows.map((r) => r.f);
    const tollsN = fs.filter(isToll).length;
    return html`<div class="card ft-head"><header><div>${plateTag(v)} <b class="ft-name">${carName(v)}${v.year ? ` ${v.year}` : ''}</b> ${badge(v.status)}
        <small class="muted block">${[v.color, v.emirate, t(v.category)].filter(Boolean).join(' · ')}</small></div></header>
      <div class="toolbar">
        <div class="seg">${[['', 'All'], ['fines', 'Fines'], ['tolls', 'Tolls (Salik, Darb, parking)']].map(([k, l]) => html`<button class="${st.kind === k ? 'on' : ''}" data-act="kind" data-id="${k}">${t(l)}</button>`)}</div>
        <label class="mini-select">${t('From')} <input type="date" data-p="from" value="${st.from}"></label>
        <label class="mini-select">${t('To')} <input type="date" data-p="to" value="${st.to}"></label>
        <label class="mini-select">${t('Customer')} <select data-p="cust"><option value="">${t('All customers')}</option>
          ${renters.map((c) => html`<option value="${c.id}" ${st.cust === c.id ? 'selected' : ''}>${x.customers[c.id]?.full_name || '—'}${c.now ? ` (${t('now')})` : ''}</option>`)}
          ${noOne.length ? html`<option value="-" ${st.cust === '-' ? 'selected' : ''}>${t('No customer')}</option>` : ''}</select></label>
        ${st.from || st.to || st.cust || st.kind ? html`<button class="btn sm ghost" data-act="clear">${icon('x')} ${t('Clear')}</button>` : ''}
      </div></div>
      <div class="kpis">
        <div class="kpi"><span>${t('Total incl. VAT')}</span><b>${money(sum(fs, due))}</b><em>${fs.length} ${t('rows')}</em></div>
        <div class="kpi"><span>${t('Fines')}</span><b>${money(sum(fs.filter((f) => !isToll(f)), due))}</b><em>${fs.length - tollsN}</em></div>
        <div class="kpi"><span>${t('Tolls')}</span><b>${money(sum(fs.filter(isToll), due))}</b><em>${tollsN}</em></div>
        <div class="kpi"><span>${t('Not charged to anyone yet')}</span><b>${rows.filter(({ w }) => w.how !== 'charged' && w.how !== 'employee').length}</b><em>${t('Fines & Salik → Match to rentals')}</em></div>
      </div>
      <section class="card"><header><h2>${icon('users')} ${t('Customers who had this car')}</h2></header>
        ${table(renters, [
          { label: 'Customer', cell: (c) => html`<button class="link" data-act="cust" data-id="${c.id}">${x.customers[c.id]?.full_name || '—'}</button>${c.now ? html` <span class="badge blue">${t('On rent now')}</span>` : c.booked ? html` <span class="badge">${t('booked')}</span>` : ''}<small class="muted block">${x.customers[c.id]?.phone || ''}</small>`, csv: (c) => x.customers[c.id]?.full_name },
          { label: 'Agreements', cell: (c) => html`<span class="mono small">${c.refs.join(', ')}</span>`, csv: (c) => c.refs.join(' ') },
          { label: 'Had the car', cell: (c) => (c.from ? `${fmtDate(c.from)} → ${c.now ? t('now') : fmtDate(c.to)}` : '—') },
          { label: 'Fines', cell: (c) => c.n - c.tolls, cls: 'num' },
          { label: 'Tolls', cell: (c) => c.tolls, cls: 'num' },
          { label: 'Total incl. VAT', cell: (c) => html`<b>${money(c.total, false)}</b>`, cls: 'num' },
          { label: 'Not invoiced', cell: (c) => (c.open ? html`<b class="neg">${c.open}</b>` : '0'), cls: 'num' },
        ], { empty: 'Nobody has rented this car yet', actions: (c) => (c.n ? html`<button class="btn sm ghost" data-act="printcust" data-id="${c.id}" title="${t('Print this customer\'s fines on this car')}">${icon('printer')} ${t('Print')}</button>` : '') })}
      </section>
      <section class="card"><header><h2>${icon('siren')} ${kindLabel}${custName ? ` · ${custName}` : ''}</h2><span class="muted small">${period}</span></header>
        ${table(rows, cols, { empty: 'No fines or tolls for this car' })}
        <p class="muted small">${icon('info')} ${t('The customer is the one the fine is charged to. A fine not charged yet shows the agreement that had the car at that date and time; press Match to rentals on Fines & Salik to charge it.')}</p>
      </section>`;
  };

  // ── Print / CSV ──
  const printRows = (rows, cols, x) => {
    const pc = cols.filter((c) => c.label !== 'Status');
    return html`${table(rows, pc)}<p class="r"><b>${t('Total incl. VAT')} ${money(sum(rows.map((r) => r.f), due))}</b></p>`;
  };
  const printCar = (onlyCust) => {
    const { v, cols, period, kindLabel, x } = view;
    const rows = onlyCust ? view.rows.filter(({ w }) => w.cust === onlyCust) : view.rows;
    const groups = new Map();
    for (const r of rows) { const k = r.w.cust || (r.w.emp ? `emp:${r.w.emp}` : '-'); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r); }
    const label = (k) => (k === '-' ? t('No rental at that time') : k.startsWith('emp:') ? `${empName(k.slice(4))} (${t('Staff use')})` : x.customers[k]?.full_name || '—');
    const custHead = (k) => {
      const c = x.customers[k]; if (!c) return '';
      const refs = [...new Set(groups.get(k).map((r) => x.rentals[r.w.rental]?.ref).filter(Boolean))].join(', ');
      return html`<table><tr><th>${t('Customer')}</th><td>${c.code ? `${c.code} · ` : ''}${c.full_name}</td><th>${t('Phone')}</th><td>${c.phone || '—'}</td></tr>
        <tr><th>${t('ID / Passport no.')}</th><td>${[c.id_number, c.passport_number].filter(Boolean).join(' / ') || '—'}</td><th>${t('Agreements')}</th><td>${refs || '—'}</td></tr></table>`;
    };
    const head = html`<table><tr><th>${t('Car')}</th><td>${plate(v)} · ${carName(v)}${v.year ? ` ${v.year}` : ''}</td><th>${t('Showing')}</th><td>${kindLabel}</td></tr>
      <tr><th>${t('Fines & tolls')}</th><td>${rows.length}</td><th>${t('Total incl. VAT')}</th><td><b>${money(sum(rows.map((r) => r.f), due))}</b></td></tr></table>`;
    const body = onlyCust
      ? html`${head}${custHead(onlyCust)}${printRows(rows, cols.filter((c) => c.label !== 'Customer'), x)}
        <p class="terms">${t('These fines and tolls were issued while the car was on rent to the customer under the agreements above. They are payable by the hirer with the admin fee shown.')}</p>
        <div class="sign"><div>${t('Customer signature')}</div><div>${t('Authorised by')}</div></div>`
      : html`${head}${[...groups.keys()].map((k) => html`<h3>${label(k)} · ${groups.get(k).length} · ${money(sum(groups.get(k).map((r) => r.f), due))}</h3>${printRows(groups.get(k), cols.filter((c) => c.label !== 'Customer'), x)}`)}
        <div class="sign"><div>${t('Prepared by')}</div><div>${t('Authorised by')}</div></div>`;
    const who = onlyCust ? ` · ${x.customers[onlyCust]?.full_name || ''}` : '';
    printDoc(`${t('Fines and Tolls')} · ${plate(v)} ${carName(v)}${who}`, period, body, { landscape: true });
  };

  root.addEventListener('input', (e) => {
    if (!e.target.matches('[data-q]')) return;
    st.q = e.target.value; if (st.car) { st.car = ''; history.replaceState(null, '', '#/finestolls'); }
    draw();
  });
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-q]')) { const m = searchCars(st.q); if (m.length === 1) open(m[0].id); }
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.ft-car')) { e.preventDefault(); open(e.target.dataset.id); }
  });
  root.addEventListener('change', (e) => { const k = e.target.dataset.p; if (!k) return; st[k] = e.target.value; if (k === 'from' && st.to && st.to < st.from) st.to = st.from; draw(); });
  const open = (id) => { Object.assign(st, { car: id, cust: '' }); history.replaceState(null, '', `#/finestolls?car=${id}`); draw(); window.scrollTo?.(0, 0); };
  wireActions(root, {
    car: (id) => open(id),
    back: () => { st.car = ''; history.replaceState(null, '', '#/finestolls'); draw(); },
    kind: (k) => { st.kind = k || ''; draw(); },
    cust: (id) => { st.cust = st.cust === id ? '' : id; draw(); },
    clear: () => { Object.assign(st, { kind: '', from: '', to: '', cust: '' }); draw(); },
    print: () => view && printCar(st.cust && st.cust !== '-' ? st.cust : ''),
    printcust: (id) => view && printCar(id),
    csv: () => {
      if (!view) return;
      const { v, rows, cols, period, kindLabel, custName } = view;
      exportCsv(`fines-tolls-${plateKey(v) || v.id}.csv`, `${t('Fines and Tolls')} · ${plate(v)} ${carName(v)} · ${kindLabel}${custName ? ` · ${custName}` : ''}`, rows, cols.map((c) => ({ label: c.label, csv: c.csv })), { period });
    },
  });
  shell();
  return draw;
}
