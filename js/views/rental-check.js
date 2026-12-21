// "Rental numbers" (next to Fleet): every rental number per car, ERP rentals and past rentals from the old sheet,
// with the problems flagged: a plate entered on two cars, a rental number used twice, two rentals on one car at once.
import { html, icon, fmtDate, plate, carName } from '../util.js';
import { t } from '../i18n.js';
import { table, badge } from '../ui.js';
import { S } from '../store.js';
import { lookups } from '../schema.js';
import { legsOfCar } from './fines-tolls.js';
import { printDoc } from './doc.js';

const N = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const EMIRATE = /\b(DUBAI|DXB|AD|AUH|ABU ?DHABI|SHJ|SHARJAH|AJM|AJMAN|UAQ|RAK|FUJ|FUJAIRAH|PRIVATE|PVT|UAE)\b/g;
const plateKey = (v) => `${N(String(v.plate_code ?? '').toUpperCase().replace(EMIRATE, ' '))}|${N(v.plate_number).replace(/^0+/, '')}`;

// Everything the check needs, from the loaded data (exported for tests).
export function rentalCheck(data = S.data) {
  const x = lookups(data);
  const cars = data.vehicles;
  // 1. the same plate on two cars (code spelled differently counts as the same plate)
  const byPlate = {};
  for (const v of cars) (byPlate[plateKey(v)] ||= []).push(v);
  const plateDups = Object.values(byPlate).filter((l) => l.length > 1);
  // every stay of every car: ERP agreement legs and past rentals
  const stays = [];
  for (const v of cars) {
    for (const l of legsOfCar(v, data)) stays.push({ v, ref: l.r.ref, kind: 'erp', from: l.from, to: l.to, cust: l.r.customer_id, id: l.r.id });
    for (const p of (data.past_rentals || []).filter((q) => q.vehicle_id === v.id)) {
      stays.push({ v, ref: p.ref, kind: 'past', from: new Date(p.from_at), to: new Date(p.to_at), cust: p.customer_id, id: p.id });
    }
  }
  // 2. one rental number used twice (an ERP rental and an imported one, or two imported ones)
  const byRef = {};
  for (const s of [...data.rentals.map((r) => ({ ref: r.ref, kind: 'erp', id: r.id })), ...(data.past_rentals || []).map((p) => ({ ref: p.ref, kind: 'past', id: p.id }))]) {
    if (s.ref) (byRef[N(s.ref)] ||= new Map()).set(`${s.kind}:${s.id}`, s);
  }
  const refDups = Object.values(byRef).filter((m) => m.size > 1).map((m) => [...m.values()]);
  // 3. two different rentals on the same car at the same time
  const overlaps = [];
  for (const v of cars) {
    const list = stays.filter((s) => s.v.id === v.id).sort((a, b) => a.from - b.from);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length && list[j].from < list[i].to; j++) {
        if (list[i].id !== list[j].id) overlaps.push({ v, a: list[i], b: list[j] });
      }
    }
  }
  const perCar = cars.map((v) => ({ v, stays: stays.filter((s) => s.v.id === v.id).sort((a, b) => b.from - a.from) }));
  return { x, plateDups, refDups, overlaps, perCar };
}

export function mountRentalCheck(root) {
  const st = { q: '' };
  const draw = () => {
    const c = rentalCheck();
    const name = (id) => c.x.customers[id]?.full_name || '—';
    const tag = (s) => html`<span class="mono">${s.ref || '—'}</span>${s.kind === 'past' ? html` <small class="muted">(${t('before the ERP')})</small>` : ''}`;
    const when = (s) => `${fmtDate(s.from)} → ${fmtDate(s.to)}`;
    const q = st.q.toLowerCase();
    const cars = c.perCar.filter(({ v, stays }) => !q || `${plate(v)} ${carName(v)} ${stays.map((s) => `${s.ref} ${name(s.cust)}`).join(' ')}`.toLowerCase().includes(q));
    const problems = c.plateDups.length + c.refDups.length + c.overlaps.length;
    const sections = html`
      <h2 class="small">${icon('layers')} ${t('Plates entered twice in Fleet')} ${badge(c.plateDups.length ? 'unmatched' : 'paid', String(c.plateDups.length))}</h2>
      ${table(c.plateDups, [
        { label: 'Plate', cell: (l) => html`<span class="mono">${plate(l[0])}</span>` },
        { label: 'Cars', cell: (l) => html`${l.map((v) => html`<div><span class="mono">${plate(v)}</span> · ${carName(v)}${v.year ? ` ${v.year}` : ''} <small class="muted">${t(v.status)}</small></div>`)}` },
      ], { empty: t('No plate is entered twice.') })}
      <h2 class="small">${icon('list')} ${t('Rental numbers used twice')} ${badge(c.refDups.length ? 'unmatched' : 'paid', String(c.refDups.length))}</h2>
      ${table(c.refDups, [
        { label: 'Rental number', cell: (l) => html`<span class="mono">${l[0].ref}</span>` },
        { label: 'Where', cell: (l) => html`${l.map((s) => html`<div>${s.kind === 'past' ? t('Imported past rental') : t('ERP rental')}</div>`)}` },
      ], { empty: t('Every rental number is used once.') })}
      <h2 class="small">${icon('calendar-days')} ${t('Two rentals on the same car at the same time')} ${badge(c.overlaps.length ? 'unmatched' : 'paid', String(c.overlaps.length))}</h2>
      ${table(c.overlaps, [
        { label: 'Car', cell: (o) => html`<span class="mono">${plate(o.v)}</span><small class="muted block">${carName(o.v)}</small>` },
        { label: 'Rental', cell: (o) => html`${tag(o.a)}<small class="muted block">${name(o.a.cust)} · ${when(o.a)}</small>` },
        { label: 'Overlaps with', cell: (o) => html`${tag(o.b)}<small class="muted block">${name(o.b.cust)} · ${when(o.b)}</small>` },
      ], { empty: t('No car has two rentals at the same time.') })}`;
    const carsTable = table(cars, [
      { label: 'Car', cell: ({ v }) => html`<span class="mono">${plate(v)}</span><small class="muted block">${carName(v)}${v.year ? ` ${v.year}` : ''}</small>` },
      { label: 'Rentals', cls: 'num', cell: ({ stays }) => String(stays.length) },
      { label: 'Rental numbers (newest first)', cell: ({ stays }) => (stays.length ? html`${stays.map((s) => html`<div>${tag(s)} · ${name(s.cust)} <small class="muted">${when(s)}</small></div>`)}` : html`<span class="muted">${t('No rentals')}</span>`) },
    ], { empty: t('No cars match.') });

    root.innerHTML = html`<div class="page-head"><div><h1>${icon('badge-check')} ${t('Rental numbers')}</h1>
        <p class="muted">${t('Every rental number on every car, from the ERP and from the old rental sheet, with the problems found.')}</p></div>
      <div class="head-actions"><button class="btn ghost" data-act="print">${icon('printer')} ${t('Print')}</button>
        <a class="btn ghost" href="#/history">${icon('history')} ${t('Rental history')}</a>
        <a class="btn ghost" href="#/fleet">${icon('car')} ${t('Fleet')}</a></div></div>
      <p data-problems>${problems ? badge('unmatched', `${problems} ${t('problems found')}`) : badge('paid', t('No problems found'))}</p>
      ${sections}
      <h2 class="small">${icon('car')} ${t('Rentals per car')}</h2>
      <div class="toolbar"><label class="search">${icon('search')}<input type="search" data-q placeholder="${t('Plate, car, rental number or customer')}" aria-label="${t('Search')}" value="${st.q}"></label></div>
      <div data-cars>${carsTable}</div>`.toString();
    const inp = root.querySelector('[data-q]');
    inp.addEventListener('input', () => { st.q = inp.value; draw(); const i = root.querySelector('[data-q]'); i.focus(); i.setSelectionRange(i.value.length, i.value.length); });
    root.querySelector('[data-act="print"]').addEventListener('click', () => printDoc(t('Rental numbers check'), '', html`${sections}<h2>${t('Rentals per car')}</h2>${carsTable}`, { landscape: true }));
  };
  draw(); return draw;
}
