// "Rental history" (v3.28): one searchable list of every rental, from the ERP and from the old rental sheet
// (past rentals). Find any rental by customer name, phone, ID, rental number, plate or car model, by car, and by dates.
// Dates pick the rentals that touch that period: with one date only, it answers "who had the car on that day".
// Read only: nothing here changes a rental. Print and CSV give the list as filtered.
import { html, icon, money, fmtDateTime, fmtDate, plate, carName, dayOf, num, todayISO } from '../util.js';
import { t } from '../i18n.js';
import { table, badge, plateTag } from '../ui.js';
import { S } from '../store.js';
import { lookups } from '../schema.js';
import { printDoc, exportCsv } from './doc.js';

const DAY = 86400000;
const st = { q: '', car: '', cust: '', from: '', to: '', src: 'all' };

// Every rental as one row: ERP agreements (also cancelled ones) and past rentals from the old sheet (exported for tests).
export function historyRows(data = S.data) {
  const x = lookups(data);
  const fines = data.fines || [];
  const finesOf = (key, id) => fines.filter((f) => f[key] === id);
  const rows = [];
  for (const r of data.rentals || []) {
    const to = r.returned_at || r.end_at;
    const f = finesOf('rental_id', r.id);
    rows.push({ id: r.id, kind: 'erp', ref: r.ref, customer_id: r.customer_id, vehicle_id: r.vehicle_id, from: r.start_at, to,
      status: r.status, total: num(r.total), days: r.days, note: '', fines: f.length, finesAmount: f.reduce((a, y) => a + num(y.amount), 0),
      cust: x.customers[r.customer_id], car: x.vehicles[r.vehicle_id] });
  }
  for (const p of data.past_rentals || []) {
    const f = finesOf('past_rental_id', p.id);
    rows.push({ id: p.id, kind: 'past', ref: p.ref, customer_id: p.customer_id, vehicle_id: p.vehicle_id, from: p.from_at, to: p.to_at,
      status: 'past', total: null, days: Math.max(1, Math.ceil((new Date(p.to_at) - new Date(p.from_at)) / DAY)), note: p.note || '',
      fines: f.length, finesAmount: f.reduce((a, y) => a + num(y.amount), 0), cust: x.customers[p.customer_id], car: x.vehicles[p.vehicle_id] });
  }
  return rows.sort((a, b) => new Date(b.from) - new Date(a.from));
}

// Words are matched one by one, in any order: "maryam sonata" finds Maryam's rentals of the Sonata.
const hay = (r) => [r.ref, r.cust?.full_name, r.cust?.phone, r.cust?.id_number, r.cust?.code, r.cust?.email,
  r.car && plate(r.car), r.car && `${r.car.plate_code || ''}${r.car.plate_number || ''}`, r.car && carName(r.car), r.car?.year, r.note]
  .filter(Boolean).join(' ').toLowerCase();

export function filterHistory(rows, f = st) {
  const words = String(f.q || '').toLowerCase().split(/\s+/).filter(Boolean);
  // One date given: that day only. Both: the whole period. A rental counts when any part of it falls in the period.
  const a = f.from || f.to; const b = f.to || f.from;
  return rows.filter((r) => (f.src === 'all' || r.kind === f.src)
    && (!f.car || r.vehicle_id === f.car)
    && (!f.cust || r.customer_id === f.cust)
    && (!a || (dayOf(r.from) <= b && dayOf(r.to) >= a))
    && (!words.length || ((h) => words.every((w) => h.includes(w)))(hay(r))));
}

const SRC = { all: 'All', erp: 'ERP rentals', past: 'Before the ERP (old sheet)' };
const carOptions = () => [...S.data.vehicles].sort((a, b) => plate(a).localeCompare(plate(b)));
const custOptions = () => S.data.customers.filter((c) => !c.deleted_at).sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));

function monthRange(offset) {
  const [y, m] = todayISO().split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + offset, 1));
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return [d.toISOString().slice(0, 10), end.toISOString().slice(0, 10)];
}

export function mountRentalHistory(root, params) {
  // A link such as #/history?car=… or ?cust=… opens with only that filter.
  if (params && [...params.keys()].length) Object.assign(st, { q: '', car: '', cust: '', from: '', to: '', src: 'all' });
  for (const k of ['q', 'car', 'cust', 'from', 'to']) if (params?.get(k)) st[k] = params.get(k);
  const draw = () => {
    const all = historyRows();
    const rows = filterHistory(all);
    const count = (s) => filterHistory(all, { ...st, src: s }).length;
    const finesTotal = rows.reduce((a, r) => a + r.finesAmount, 0);
    const finesCount = rows.reduce((a, r) => a + r.fines, 0);
    const period = st.from || st.to ? (st.from && st.to && st.from !== st.to ? `${fmtDate(st.from)} → ${fmtDate(st.to)}` : fmtDate(st.from || st.to)) : '';
    const cols = [
      { label: 'Rental number', cell: (r) => html`${r.kind === 'erp' ? html`<a class="mono" href="#/rentals?open=${r.id}">${r.ref || '—'}</a>` : html`<span class="mono">${r.ref || '—'}</span>`}
        <small class="muted block">${r.kind === 'past' ? t('Before the ERP') : t('ERP')}</small>` },
      { label: 'Customer', cell: (r) => html`<b>${r.cust?.full_name || '—'}</b>${r.cust?.phone ? html`<small class="muted block">${r.cust.phone}</small>` : ''}` },
      { label: 'Car', cell: (r) => html`${plateTag(r.car)}<small class="muted block">${r.car ? `${carName(r.car)}${r.car.year ? ` ${r.car.year}` : ''}` : ''}</small>` },
      { label: 'From', cell: (r) => fmtDateTime(r.from) },
      { label: 'To', cell: (r) => html`${fmtDateTime(r.to)}<small class="muted block">${r.days || ''} ${t('Days')}</small>` },
      { label: 'Fines', cls: 'num', cell: (r) => (r.fines ? html`<a href="#/finestolls?car=${r.vehicle_id}"><b class="neg">${r.fines}</b></a><small class="muted block">${money(r.finesAmount)}</small>` : html`<span class="muted">0</span>`) },
      { label: 'Status', cell: (r) => (r.kind === 'past' ? badge('company', t('Old sheet')) : badge(r.status)) },
    ];
    const tbl = table(rows, cols, { empty: t('No rentals match. Clear a filter or try fewer words.') });
    root.innerHTML = html`<div class="page-head"><div><h1>${icon('history')} ${t('Rental history')}</h1>
        <p class="muted">${t('Every rental, from the ERP and from the old rental sheet. Search by name, car or dates.')}</p></div>
      <div class="head-actions"><button class="btn ghost" data-h="csv">${icon('download')} ${t('Export CSV')}</button>
        <button class="btn ghost" data-h="print">${icon('printer')} ${t('Print')}</button>
        <a class="btn ghost" href="#/rentalcheck">${icon('badge-check')} ${t('Rental numbers')}</a></div></div>
      <div class="toolbar wrap">
        <label class="search">${icon('search')}<input type="search" data-q placeholder="${t('Name, phone, plate, car or rental no.')}" aria-label="${t('Search')}" value="${st.q}"></label>
        <label class="mini-select">${t('Car')} <select data-k="car"><option value="">${t('All cars')}</option>${carOptions().map((v) => html`<option value="${v.id}" ${st.car === v.id ? 'selected' : ''}>${plate(v)} · ${carName(v)}${v.year ? ` ${v.year}` : ''}</option>`)}</select></label>
        <label class="mini-select">${t('Customer')} <select data-k="cust"><option value="">${t('All customers')}</option>${custOptions().map((c) => html`<option value="${c.id}" ${st.cust === c.id ? 'selected' : ''}>${c.full_name}${c.phone ? ` · ${c.phone}` : ''}</option>`)}</select></label>
      </div>
      <div class="toolbar wrap">
        <label class="mini-select">${t('From')} <input type="date" data-k="from" value="${st.from}"></label>
        <label class="mini-select">${t('To')} <input type="date" data-k="to" value="${st.to}"></label>
        <div class="chips"><button class="chip" data-h="today">${t('Today')}</button><button class="chip" data-h="month0">${t('This month')}</button>
          <button class="chip" data-h="month-1">${t('Last month')}</button>
          ${st.q || st.car || st.cust || st.from || st.to ? html`<button class="chip alert" data-h="clear">${icon('x')} ${t('Clear filters')}</button>` : ''}</div>
      </div>
      <div class="toolbar"><div class="chips">${Object.keys(SRC).map((s) => html`<button class="chip ${st.src === s ? 'on' : ''}" data-h="src" data-id="${s}">${t(SRC[s])} <i>${count(s)}</i></button>`)}</div></div>
      <p class="muted small">${icon('info')} ${t('One date only shows who had a car on that day (handy for a fine). Two dates show every rental that touches the period.')}
        ${t('Found')}: <b>${rows.length}</b>${finesCount ? html` · ${t('Fines')}: <b class="neg">${finesCount}</b> (${money(finesTotal)})` : ''}</p>
      ${tbl}`.toString();

    const q = root.querySelector('[data-q]');
    q.addEventListener('input', () => { st.q = q.value; const p = q.selectionStart; draw(); const i = root.querySelector('[data-q]'); i.focus(); i.setSelectionRange(p, p); });
    root.querySelectorAll('[data-k]').forEach((el) => el.addEventListener('change', () => { st[el.dataset.k] = el.value; draw(); }));
    root.querySelectorAll('[data-h]').forEach((b) => b.addEventListener('click', () => {
      const h = b.dataset.h;
      if (h === 'src') st.src = b.dataset.id;
      else if (h === 'today') { st.from = todayISO(); st.to = ''; }
      else if (h === 'month0') [st.from, st.to] = monthRange(0);
      else if (h === 'month-1') [st.from, st.to] = monthRange(-1);
      else if (h === 'clear') Object.assign(st, { q: '', car: '', cust: '', from: '', to: '' });
      else if (h === 'print') {
        const what = [st.q && `“${st.q}”`, st.car && plate(S.data.vehicles.find((v) => v.id === st.car)), st.cust && S.data.customers.find((c) => c.id === st.cust)?.full_name, period].filter(Boolean).join(' · ');
        return printDoc(t('Rental history'), what, html`<p>${t('Found')}: ${rows.length}${what ? ` · ${what}` : ''}</p>${tbl}`, { landscape: true });
      } else if (h === 'csv') {
        return exportCsv('rental-history.csv', t('Rental history'), rows, [
          { label: 'Rental number', csv: (r) => r.ref }, { label: 'Source', csv: (r) => (r.kind === 'past' ? 'Before the ERP (old sheet)' : 'ERP') },
          { label: 'Customer', csv: (r) => r.cust?.full_name }, { label: 'Phone', csv: (r) => r.cust?.phone }, { label: 'ID number', csv: (r) => r.cust?.id_number },
          { label: 'Plate', csv: (r) => (r.car ? plate(r.car) : '') }, { label: 'Car', csv: (r) => (r.car ? carName(r.car) : '') },
          { label: 'From', csv: (r) => r.from }, { label: 'To', csv: (r) => r.to }, { label: 'Days', csv: (r) => r.days },
          { label: 'Status', csv: (r) => (r.kind === 'past' ? 'old sheet' : r.status) }, { label: 'Total', csv: (r) => r.total ?? '' },
          { label: 'Fines', csv: (r) => r.fines }, { label: 'Fines amount', csv: (r) => r.finesAmount }, { label: 'Note', csv: (r) => r.note }], { period });
      }
      draw();
    }));
  };
  draw(); return draw;
}
