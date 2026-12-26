// Rentals: the heart of the system. Booking → hand-over → return, with live pricing, payments and a printable contract.
import { html, icon, $, matches, money, fmtDateTime, fmtDate, plate, carName, todayISO, num, round2, raw, localInput } from '../util.js';
import { t } from '../i18n.js';
import { table, actBtn, wireActions, formModal, openModal, closeModal, toast, badge, plateTag, readForm, confirmBox } from '../ui.js';
import { lookups, carLabel, nameOf, RESOURCES } from '../schema.js';
import { priceRental, overlaps, listPrice, pickTariff, FUEL, tollRate, finesInvoiceTotals, fineCharged, PRICED_TOLLS } from '../rules.js';
import { customerEntries, lastBalance } from '../ledger.js';
import { S, reload } from '../store.js';
import { printDoc, exportCsv } from './doc.js';
import { finesOfCar, legsOfCar, whoOf } from './fines-tolls.js';
import { flagsFor, warnCell } from './checks.js';
import { markOk, notifyChecks } from '../checks.js';
import { deleteInvoice } from './money.js';

// "Needs a look" (v3.22): an admin or the super admin marks a rental's number checks OK, so the red glow goes away.
// Nothing on the agreement changes. The check comes back by itself if the agreement's numbers change later.
const canClearFlags = () => S.isAdmin;
async function clearFlags(rentals) {
  const keys = [...new Set(rentals.flatMap((r) => (flagsFor('rentals').get(r.id) || []).map((i) => i.key)))];
  if (!keys.length) return false;
  let where = 'shared';
  for (const k of keys) { if ((await markOk(k, true)) !== 'shared') where = 'device'; }
  toast(where === 'shared' ? t('Marked OK. The red reminder is gone.') : t('Saved on this device only (install the v3.4 SQL to share it with the team)'));
  return true;
}

const priorKm = (id) => S.data.vehicle_replacements.filter((x) => x.rental_id === id)
  .reduce((a, x) => a + Math.max(0, num(x.old_odometer_in) - num(x.old_odometer_out ?? x.old_odometer_in)), 0);
const branchRef = (key, label) => ({ key, label, type: 'ref', ref: 'branches', refLabel: (b) => b.name, refFilter: (b) => b.active !== false });
const isOverdue = (r) => r.status === 'active' && new Date(r.end_at) < new Date();
const tone = (r) => (isOverdue(r) ? 'overdue' : r.status);
const state = { q: '', filter: 'open' };
// A car whose rental price is not decided yet is saved with a daily rate of 0.
const noPrice = (car) => !(num(car?.daily_rate) > 0);
const near = (a, b) => Math.abs(num(a) - num(b)) < 0.005;
const vatTag = (incl) => t(incl === false ? '+ VAT' : 'incl. VAT');
// The car's price in the car list, and the group's tariff card price when that is what a booking will take.
function carPriceLabel(v) {
  const own = noPrice(v) ? t('Price not set') : `${money(v.daily_rate)} ${vatTag(v.price_includes_vat)}`;
  const card = pickTariff(S.data.tariff_cards, v, null, new Date().toISOString());
  const differs = card && (!near(card.daily_rate, v.daily_rate) || (card.price_includes_vat !== false) !== (v.price_includes_vat !== false));
  return `${carLabel(v)} · ${own}${differs ? ` · ${t('Tariff card')} ${card.name}: ${money(card.daily_rate)} ${vatTag(card.price_includes_vat)}` : ''}`;
}
// New-customer fields in the New rental form are prefixed so they do not clash with the rental's own fields.
const NC = 'nc_';
const unprefix = (v) => Object.fromEntries(Object.entries(v).filter(([k]) => k.startsWith(NC)).map(([k, x]) => [k.slice(NC.length), x]));

const FILTERS = {
  flagged: (r) => flagsFor('rentals').has(r.id),
  open: (r) => ['booked', 'active'].includes(r.status), booked: (r) => r.status === 'booked', active: (r) => r.status === 'active',
  overdue: isOverdue, unpaid: (r) => owes(r) || holdsDeposit(r), returned: (r) => r.status === 'returned', cancelled: (r) => r.status === 'cancelled', all: () => true,
};

function carIsFree(vehicleId, startAt, endAt, exceptId) {
  return !S.data.rentals.some((r) => r.id !== exceptId && r.vehicle_id === vehicleId && ['booked', 'active'].includes(r.status) && overlaps(r.start_at, r.end_at, startAt, endAt));
}

// Kilometers start (odometer_out) and end (odometer_in) of an agreement.
const fmtKm = (n) => (n == null || n === '' ? '—' : `${(+n).toLocaleString()} km`);
const kmDriven = (r) => (r.odometer_out != null && r.odometer_out !== '' && r.odometer_in != null && r.odometer_in !== '' ? num(r.odometer_in) - num(r.odometer_out) : null);
function kmProblem(v) {
  if (v.odometer_out != null && v.odometer_out < 0) return t('Kilometers cannot be below 0.');
  if (v.odometer_in != null && v.odometer_in < 0) return t('Kilometers cannot be below 0.');
  if (v.odometer_in != null && v.odometer_out == null) return t('Enter the kilometers start before the kilometers end.');
  if (kmDriven(v) != null && kmDriven(v) < 0) return `${t('Kilometers end cannot be lower than kilometers start')} (${fmtKm(v.odometer_out)}).`;
  return '';
}
function kmLine(v, car) {
  const bad = kmProblem(v);
  if (bad) return html`<div class="wide warn">${icon('triangle-alert')} ${bad}</div>`;
  const d = kmDriven(v);
  const low = car && v.odometer_out != null && num(car.odometer) > num(v.odometer_out)
    ? html`<div class="wide warn">${icon('triangle-alert')} ${t('Kilometers start is lower than the car\'s odometer')} (${fmtKm(car.odometer)})</div>` : '';
  return html`${d != null ? html`<div><span>${t('Km driven')}</span><b>${fmtKm(d)}</b></div>` : ''}${low}`;
}

// ── Salik / Darb price per crossing on an agreement ──
const TOLL_FROM = { agreement: 'agreement price', customer: 'customer price', car: 'car price', company: 'company price' };
const tollWords = (k, tr) => (tr.rate != null ? `${money(tr.rate)} ${t('per crossing')} (${t(TOLL_FROM[tr.from])})` : `${t('real toll')} + ${money(S.settings?.salik_fee)} ${t('admin fee')}`);
export const tollPricesOf = (r, car, cust) => Object.fromEntries(PRICED_TOLLS.map((k) => [k, tollRate(k, { rental: r, customer: cust, vehicle: car, settings: S.settings })]));
function tollLines(r, car, cust) {
  if (!car) return '';
  const p = tollPricesOf(r, car, cust);
  return html`<div class="wide"><span>${icon('route')} ${t('salik')}: ${tollWords('salik', p.salik)} · ${t('darb')}: ${tollWords('darb', p.darb)}</span></div>`;
}

// ── New / edit rental ────────────────────────────────────────────────────────
const canSetActive = (row) => row?.status === 'booked' && S.isAdmin && S.can('rentals', 'write');
function rentalForm(row, prefill = {}) {
  const isNew = !row;
  const now = new Date(); now.setMinutes(0, 0, 0); now.setHours(now.getHours() + 1);
  const home = S.me?.branch_id || S.data.branches.find((b) => b.active !== false)?.id || null;
  const r = row || { start_at: now.toISOString(), end_at: new Date(now.getTime() + 3 * 86400000).toISOString(), vat_rate: S.settings?.rental_vat_rate ?? 0, deposit: S.settings?.default_deposit ?? 1000, fuel_out: 'full', status: 'booked', extras: 0, discount: 0,
    branch_out_id: home, branch_in_id: home, km_per_day: 0, extra_km_rate: 0, price_includes_vat: S.settings?.prices_include_vat !== false, ...prefill };
  if (isNew && r.odometer_out == null && r.vehicle_id) r.odometer_out = S.data.vehicles.find((c) => c.id === r.vehicle_id)?.odometer ?? null;
  // A new booking can also register a new customer in the same form (same fields as Customers → Add).
  const canNewCust = isNew && S.can('customers', 'write');
  const custMode = canNewCust ? [{ key: 'cust_mode', label: 'Customer', type: 'select', req: true, def: 'existing',
    options: [['existing', t('Existing customer')], ['new', t('New customer')]] }] : [];
  const newCust = (v) => v.cust_mode === 'new';
  const custFields = canNewCust ? RESOURCES.customers.fields.filter((f) => !['blacklisted', 'notes'].includes(f.key))
    .map((f) => ({ ...f, key: NC + f.key, show: (v) => newCust(v) && (!f.show || f.show(unprefix(v))) })) : [];
  let fields = [
    ...custMode,
    { key: 'customer_id', label: canNewCust ? 'Existing customer' : 'Customer', type: 'ref', ref: 'customers', req: true, refLabel: (c) => `${c.full_name}${c.phone ? ' · ' + c.phone : ''}${c.blacklisted ? ' ⛔' : ''}`, refFilter: (c) => !c.blacklisted,
      ...(canNewCust ? { show: (v) => !newCust(v) } : {}) },
    ...custFields,
    { key: 'start_at', label: 'Start', type: 'datetime', req: true }, { key: 'end_at', label: 'End', type: 'datetime', req: true },
    { key: 'vehicle_id', label: 'Car', type: 'ref', ref: 'vehicles', req: true, refLabel: (v) => carPriceLabel(v), refFilter: (v) => v.status !== 'retired' },
    { key: 'daily_rate', label: 'Daily rate', type: 'money', req: true }, { key: 'extras', label: 'Extras', type: 'money' },
    { key: 'price_includes_vat', label: 'Price includes VAT', type: 'checkbox' },
    { key: 'discount', label: 'Discount', type: 'money' }, { key: 'vat_rate', label: 'VAT %', type: 'number', max: 100 },
    { key: 'deposit', label: 'Deposit', type: 'money' }, { key: 'fuel_out', label: 'Fuel out', type: 'select', req: true, options: FUEL },
    { key: 'salik_rate', label: 'Salik price per crossing', type: 'money', blank: true, max: 1000, help: 'Only for a special price on this agreement. Empty = the customer\'s price, else the car\'s, else the company\'s.' },
    { key: 'darb_rate', label: 'Darb price per crossing', type: 'money', blank: true, max: 1000 },
    { key: 'odometer_out', label: 'Kilometers start', type: 'int', max: 9999999, help: 'Odometer when the car goes out. Filled in from the car.' },
    { key: 'odometer_in', label: 'Kilometers end', type: 'int', max: 9999999, help: 'Odometer when the car comes back. Leave empty until then.' },
    { key: 'km_per_day', label: 'Km allowed per day', type: 'int', max: 10000, help: '0 = unlimited.' }, { key: 'extra_km_rate', label: 'Extra km rate', type: 'money' },
    branchRef('branch_out_id', 'Pick-up branch'), branchRef('branch_in_id', 'Return branch'),
    { key: 'driver_name', label: 'Additional driver', max: 120 }, { key: 'driver_license', label: 'Driver licence no.', max: 40 }, { key: 'driver_phone', label: 'Driver phone', type: 'tel', max: 30 },
    ...(isNew ? [{ key: 'status', label: 'Status', type: 'select', req: true, options: ['booked', 'active'], help: 'Choose active if the customer takes the car right now.' }] : []),
    // v3.23: an admin or the super admin can set a booking to active by hand in Edit (the car is already with the customer).
    ...(canSetActive(row) ? [{ key: 'status', label: 'Status', type: 'select', req: true, options: [['booked', t('Booked')], ['active', t('Active')]], help: 'Active = the car is with the customer. The rental days count from the Start above.' }] : []),
    { key: 'notes', label: 'Notes', type: 'textarea', span: true },
  ];
  // Once the car is out, customer and car are fixed (the database enforces this too).
  if (row?.status === 'active') fields = fields.filter((f) => !['customer_id', 'vehicle_id'].includes(f.key));
  const w = formModal({
    title: isNew ? t('New rental') : `${t('Edit')} · ${row.ref}`, fields, row: r, data: S.data,
    extra: html`<div class="quote" data-quote></div><div class="avail" data-avail></div>`,
    submitText: isNew ? t('Save') : t('Save'),
    onSubmit: async (vals) => {
      vals.tariff_card_id = card?.id || null;
      const car = S.data.vehicles.find((c) => c.id === (vals.vehicle_id || row?.vehicle_id));
      // Check the car before anything is saved (a new customer included), with a plain message.
      if (!car) throw new Error(t('Pick a car for this rental.'));
      if (['booked', 'active'].includes(vals.status || row?.status) && !carIsFree(car.id, vals.start_at, vals.end_at, row?.id)) {
        throw new Error(`${plate(car)}: ${t('This car is already booked for these dates. Pick another car or change the dates.')}`);
      }
      if (car && noPrice(car) && !(num(vals.daily_rate) > 0)) throw new Error(t('This car has no rental price yet. Type the daily rate for this booking.'));
      const kmErr = kmProblem(vals);
      if (kmErr) throw new Error(kmErr);
      if (isNew && newCust(vals)) {
        // Create (or, after a failed save, update) the customer first, then book the car for them.
        const cust = RESOURCES.customers.fromForm(unprefix(Object.fromEntries(Object.entries(vals).filter(([k]) => k.startsWith(NC)))));
        createdCust = createdCust ? await S.backend.update('customers', createdCust.id, cust) : await S.backend.insert('customers', cust);
        vals.customer_id = createdCust.id;
      }
      for (const k of Object.keys(vals)) if (k === 'cust_mode' || k.startsWith(NC)) delete vals[k];
      if (isNew) await S.backend.insert('rentals', vals);
      else {
        if (!(canSetActive(row) && vals.status === 'active')) delete vals.status;
        if (vals.status === 'active') {
          if (car.status === 'maintenance') throw new Error(`${plate(car)}: ${t('This car is in maintenance.')}`);
          if (S.data.rentals.some((o) => o.id !== row.id && o.vehicle_id === car.id && o.status === 'active')) throw new Error(`${plate(car)}: ${t('This car is still out on another rental.')}`);
        }
        await S.backend.update('rentals', row.id, vals);
      }
      toast(t('Saved')); await reload('rentals', ...(createdCust ? ['customers'] : []));
    },
  });
  let createdCust = null;
  const form = $('form', w);
  // An agreement that is already saved keeps its agreed price when its dates change; a new one follows the price list
  // until the daily rate is typed by hand. Picking another car always starts again from that car's price list.
  let rateTouched = !isNew;
  let kmTouched = !isNew;
  let card = row?.tariff_card_id ? S.data.tariff_cards.find((c) => c.id === row.tariff_card_id) : null;
  const custOf = (v) => (newCust(v) ? null : v.customer_id || row?.customer_id);
  const listFor = (v) => listPrice(S.data.tariff_cards, S.data.vehicles.find((c) => c.id === (v.vehicle_id || row?.vehicle_id)), custOf(v), v.start_at, v.end_at);
  // Tariff: the customer's own card for the car's group, else the group's standard card, else the car's own rates.
  const applyTariff = (v, { terms = true } = {}) => {
    const lp = listFor(v); if (!lp) return;
    card = lp.card;
    form.elements.daily_rate.value = lp.rate;
    // the agreement takes the price's VAT basis: the tariff card's, else the car's
    form.elements.price_includes_vat.checked = lp.incl;
    if (terms && form.elements.km_per_day) { form.elements.km_per_day.value = card ? card.km_per_day : 0; form.elements.extra_km_rate.value = card ? card.extra_km_rate : 0; }
  };
  if (isNew && prefill.vehicle_id) applyTariff(readForm(form, fields));
  const refresh = (ev) => {
    // v3.9: a car given to the customer right now starts its clock now (the booked length is kept).
    if (isNew && ev?.target.name === 'status' && ev.target.value === 'active' && !startTouched) {
      const cur = readForm(form, fields); const len = Math.max(3600000, new Date(cur.end_at) - new Date(cur.start_at) || 3 * 86400000);
      const nowM = new Date(); nowM.setSeconds(0, 0);
      form.elements.start_at.value = localInput(nowM.toISOString()); form.elements.end_at.value = localInput(new Date(nowM.getTime() + len).toISOString());
    }
    let v = readForm(form, fields);
    const car = S.data.vehicles.find((c) => c.id === (v.vehicle_id || row?.vehicle_id));
    if (ev?.target.name === 'vehicle_id') {
      rateTouched = false;
      // A new car brings its own odometer reading as the start, unless the start was typed by hand.
      if (!kmTouched && car && form.elements.odometer_out) { form.elements.odometer_out.value = car.odometer ?? ''; v = readForm(form, fields); }
    }
    if (ev && ['vehicle_id', 'start_at', 'end_at', 'customer_id', 'cust_mode'].includes(ev.target.name) && !rateTouched && car) { applyTariff(v); v = readForm(form, fields); }
    const lp = car ? listFor(v) : null;
    // A price that differs from the price list is allowed (a deal with the customer), but it is shown in red.
    const handRate = lp && lp.rate > 0 && (!near(v.daily_rate, lp.rate) || (num(v.vat_rate) > 0 && v.price_includes_vat !== lp.incl));
    const p = priceRental({ ...r, ...v });
    const cust = newCust(v) ? null : S.data.customers.find((c) => c.id === (v.customer_id || row?.customer_id));
    const owed = cust ? lastBalance(customerEntries(cust.id, S.data)) : 0;
    const over = cust && cust.account_type === 'credit' && num(cust.credit_limit) > 0 && owed + p.total - (row ? num(row.total) : 0) > num(cust.credit_limit);
    $('[data-quote]', w).innerHTML = html`
      <div><span>${t('Days')}</span><b>${p.days}</b></div>${num(v.vat_rate ?? r.vat_rate) ? html`<div><span>${t('Before VAT')}</span><b>${money(p.subtotal)}</b></div>
      <div><span>${t('VAT')} ${num(v.vat_rate ?? r.vat_rate)}%</span><b>${money(p.vat)}</b></div>` : html`<div><span>${t('VAT')}</span><b>${t('No VAT')}</b></div>`}<div class="big"><span>${t('Total')}</span><b>${money(p.total)}</b></div>
      <div class="wide"><span>${icon('receipt')} ${t(!num(v.vat_rate ?? r.vat_rate) ? 'Rental without VAT' : v.price_includes_vat ? 'The price includes VAT' : 'VAT is added on top of the price')}</span></div>
      ${lp && lp.rate > 0 ? html`<div class="wide"><span>${icon('tag')} ${t('Price list')}: ${lp.card ? html`${t('Tariff card')} ${lp.card.name}${lp.card.customer_id ? ` · ${t('Corporate')}` : ''}` : t('Car price')}</span><b>${money(lp.rate)} ${t(lp.incl ? 'incl. VAT' : '+ VAT')}</b></div>` : ''}
      ${handRate ? html`<div class="wide warn">${icon('triangle-alert')} ${t('Price changed by hand')}: ${money(v.daily_rate)} ${t(v.price_includes_vat ? 'incl. VAT' : '+ VAT')} · ${t('Price list')} ${money(lp.rate)} ${t(lp.incl ? 'incl. VAT' : '+ VAT')} <button type="button" class="btn sm ghost" data-listprice>${t('Use list price')}</button></div>` : ''}
      ${cust && owed > 0.009 ? html`<div class="wide"><span>${t('Customer already owes')}</span><b class="neg">${money(owed)}</b></div>` : ''}
      ${over ? html`<div class="wide warn">${icon('triangle-alert')} ${t('Over credit limit')} (${money(cust.credit_limit)})</div>` : ''}
      ${kmLine(v, car)}
      ${tollLines({ ...r, ...v, customer_id: cust?.id }, car, cust)}
      ${car && noPrice(car) && !(num(v.daily_rate) > 0) ? html`<div class="wide warn">${icon('triangle-alert')} ${t('This car has no rental price yet. Type the daily rate for this booking.')}</div>` : ''}`.toString();
    // Show which cars are free for the chosen dates
    const free = v.start_at && v.end_at ? S.data.vehicles.filter((c) => c.status !== 'retired' && carIsFree(c.id, v.start_at, v.end_at, row?.id)) : [];
    const sel = form.elements.vehicle_id;
    // Grey out the cars that are taken, but never the one already chosen: it stays picked and gets the red note below.
    if (sel) for (const o of sel.options) if (o.value) o.disabled = o.value !== sel.value && !free.some((c) => c.id === o.value);
    if (sel) sel.classList.toggle('bad', !!car && !free.some((c) => c.id === car.id));
    // the empty Salik / Darb boxes show the price that applies without them
    for (const k of PRICED_TOLLS) {
      const el = form.elements[`${k}_rate`]; if (!el) continue;
      const tr = tollRate(k, { customer: cust, vehicle: car, settings: S.settings });
      el.placeholder = tr.rate != null ? `${num(tr.rate).toFixed(2)} · ${t(TOLL_FROM[tr.from])}` : t('Real toll + admin fee');
    }
    $('[data-avail]', w).innerHTML = html`${icon('car')} ${free.length} ${t('Available')} ${car && !free.some((c) => c.id === car.id) ? html`<b class="neg">· ${plate(car)} ${t('booked')}</b>` : ''}`.toString();
  };
  let startTouched = false;
  form.addEventListener('input', (e) => { if (e.target.name === 'start_at') startTouched = true; if (['daily_rate', 'price_includes_vat'].includes(e.target.name)) rateTouched = true; if (e.target.name === 'odometer_out') kmTouched = true; refresh(e); });
  w.addEventListener('click', (e) => { if (!e.target.closest('[data-listprice]')) return; rateTouched = false; applyTariff(readForm(form, fields), { terms: false }); refresh(); });
  refresh();
}

// ── Hand-over / return / payment ─────────────────────────────────────────────
// v3.9: the rental clock starts when the car is handed over. The start moves to the handover time and the
// return keeps the booked length (both can be changed), so the customer pays from the moment they get the car.
async function handOver(r) {
  const car = S.data.vehicles.find((v) => v.id === r.vehicle_id);
  const now = new Date(); now.setSeconds(0, 0);
  const length = Math.max(3600000, new Date(r.end_at) - new Date(r.start_at));
  const fields = [
    { key: 'start_at', label: 'Handed over at', type: 'datetime', req: true, help: 'The rental days are counted from this moment.' },
    { key: 'end_at', label: 'Return due', type: 'datetime', req: true, help: 'Keeps the booked length. Change it if the customer asks for other days.' },
    { key: 'odometer_out', label: 'Odometer out', type: 'int', req: true }, { key: 'fuel_out', label: 'Fuel out', type: 'select', req: true, options: FUEL },
  ];
  const w = formModal({
    title: `${t('Hand over car')} · ${r.ref}`, wide: false, fields,
    row: { start_at: now.toISOString(), end_at: new Date(now.getTime() + length).toISOString(),
      odometer_out: Math.max(num(r.odometer_out), num(car?.odometer)) || r.odometer_out || car?.odometer, fuel_out: r.fuel_out },
    extra: html`<div class="quote" data-quote></div>`,
    submitText: t('Hand over car'),
    onSubmit: async (v) => {
      if (!(new Date(v.end_at) > new Date(v.start_at))) throw new Error(t('Return due must be after the handover.'));
      if (!carIsFree(r.vehicle_id, v.start_at, v.end_at, r.id)) throw new Error(`${plate(car)}: ${t('This car is already booked for part of those dates.')}`);
      await S.backend.update('rentals', r.id, { ...v, status: 'active' }); toast(t('Saved')); await reload('rentals');
    },
  });
  const form = $('form', w); let endTouched = false;
  const refresh = (e) => {
    if (e?.target.name === 'end_at') endTouched = true;
    if (e?.target.name === 'start_at' && !endTouched) {
      const st = new Date(readForm(form, fields).start_at);
      if (!isNaN(st)) form.elements.end_at.value = localInput(new Date(st.getTime() + length).toISOString());
    }
    const v = readForm(form, fields); const p = priceRental({ ...r, ...v });
    $('[data-quote]', w).innerHTML = html`<div><span>${t('Booked')}</span><b>${fmtDateTime(r.start_at)} → ${fmtDateTime(r.end_at)} · ${r.days} ${t('Days')} · ${money(r.total)}</b></div>
      <div><span>${t('Days')}</span><b>${p.days}</b></div><div class="${fx.fines || fx.other ? '' : 'big'}"><span>${t('Total')}</span><b>${money(p.total)}</b></div>
      ${fx.fines ? html`<div><span>${t('Fines')} · ${FINES_DESC}</span><b>${money(fx.fines)}</b></div>` : ''}
      ${fx.other ? html`<div><span>${t('Invoiced')}</span><b>${money(fx.other)}</b></div>` : ''}
      ${fx.fines || fx.other ? html`<div class="big"><span>${t('Total with fines')}</span><b>${money(round2(p.total + fx.fines + fx.other))}</b></div>` : ''}`.toString();
  };
  const fx = finesOf(r);
  form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
}
// Fines and tolls that the database invoices by itself when the car comes back (see private.invoice_pending_fines).
// Same totals as private.fines_invoice() (VAT once for the whole invoice), with Salik, Darb and the rest shown apart.
function finesToInvoice(r) {
  const none = { total: 0, parts: [] };
  if (S.settings?.invoice_fines_on_close === false) return none;
  const since = S.settings?.fines_invoice_from ? new Date(`${S.settings.fines_invoice_from}T00:00:00+04:00`) : new Date(0);
  const list = S.data.fines.filter((f) => f.rental_id === r.id && f.status === 'charged' && !f.invoice_id && f.customer_id && new Date(f.occurred_at) >= since);
  if (!list.length) return none;
  const rate = num(S.settings?.vat_rate);
  const parts = [['salik', 'salik'], ['darb', 'darb'], ['other', 'Fines & parking']].map(([k, label]) => {
    const g = list.filter((f) => (k === 'other' ? !PRICED_TOLLS.includes(f.kind) : f.kind === k));
    return { label, n: g.length, total: finesInvoiceTotals(g, rate).total };
  }).filter((x) => x.n);
  return { total: finesInvoiceTotals(list, rate).total, parts };
}
const balanceOf = (r) => S.data.rental_balances.find((b) => b.rental_id === r.id) || {};
// A returned rental is settled when nothing is owed and no deposit is still held.
export const owes = (r) => r.status === 'returned' && num(balanceOf(r).balance) > 0.009;
const holdsDeposit = (r) => r.status === 'returned' && num(balanceOf(r).deposit_held) > 0.009;

// Return & settle: one screen records the return, shows the final bill, takes the payment and gives back the deposit.
// For a car that is already back (returned from a check card, or paid later) the same screen opens without the return part.
function returnCar(r) {
  const settleOnly = r.status === 'returned';
  const canPay = S.can('payments', 'write');
  const bal = balanceOf(r);
  const held = Math.max(0, num(bal.deposit_held));
  const fines = settleOnly ? { total: 0, parts: [] } : finesToInvoice(r);
  const METHODS = ['cash', 'card', 'bank', 'cheque'];
  const returnFields = settleOnly ? [] : [
    { key: 'returned_at', label: 'Return car', type: 'datetime', req: true }, { key: 'odometer_in', label: 'Kilometers end', type: 'int', req: true, min: r.odometer_out ?? 0, help: r.odometer_out != null ? `${t('Kilometers start')}: ${fmtKm(r.odometer_out)}` : '' },
    { key: 'fuel_in', label: 'Fuel in', type: 'select', req: true, options: FUEL }, { key: 'extras', label: 'Extras', type: 'money', help: 'Fuel, damage, cleaning…' },
    { ...branchRef('branch_in_id', 'Return branch'), span: true },
  ];
  const payFields = !canPay ? [] : [
    { key: 'pay_amount', label: 'Payment received now', type: 'money', help: 'Leave 0 if the customer pays later.' },
    { key: 'pay_method', label: 'Paid by', type: 'select', req: true, options: METHODS },
    ...(held > 0 ? [
      { key: 'use_deposit', label: 'Take what is owed from the deposit', type: 'checkbox', span: true },
      { key: 'dep_amount', label: 'Deposit to give back', type: 'money', max: held, help: `${t('Deposit held')}: ${money(held)}` },
      { key: 'dep_method', label: 'Deposit given back by', type: 'select', req: true, options: METHODS },
    ] : []),
  ];
  const fields = [...returnFields, ...payFields];
  const touched = new Set();
  const w = formModal({
    title: `${t(settleOnly ? 'Settle up' : canPay ? 'Return & settle' : 'Return car')} · ${r.ref}`, fields, wide: false, data: S.data,
    row: { returned_at: new Date().toISOString(), odometer_in: r.odometer_in ?? r.odometer_out, fuel_in: 'full', extras: r.extras, branch_in_id: r.branch_in_id,
      pay_method: 'cash', dep_method: 'cash', use_deposit: true },
    extra: html`${settleOnly ? '' : html`<p class="muted small">${icon('info')} ${t('For a check card with damages, photos and signatures use Check-out / check-in.')} <a href="#/checkcard?car=${r.vehicle_id}">${t('Open')}</a></p>`}
      ${canPay ? '' : html`<p class="muted small">${icon('info')} ${t('Someone with access to Payments takes the payment afterwards.')}</p>`}
      ${settleOnly ? '' : html`<div class="checks-banner warn-glow" role="status" data-late hidden></div>`}
      <div class="quote" data-quote></div>`,
    submitText: t(settleOnly ? 'Save payment' : canPay ? 'Return & settle' : 'Return car'),
    onSubmit: async (v) => {
      const s = calc(v);
      if (canPay && held > 0 && s.cover + num(v.dep_amount) > held + 0.009) throw new Error(t('The deposit given back is more than the deposit held.'));
      // Steps run one by one; after a failure the same button retries only the steps not done yet.
      if (!settleOnly && !done.has('return')) {
        const { pay_amount, pay_method, use_deposit, dep_amount, dep_method, ...ret } = v;
        await S.backend.update('rentals', r.id, { ...ret, status: 'returned' }); done.add('return');
      }
      const base = { rental_id: r.id, customer_id: r.customer_id, paid_at: new Date().toISOString() };
      const steps = !canPay ? [] : [
        ['cover-pay', s.cover, { kind: 'payment', method: v.dep_method, note: t('Taken from the deposit') }],
        ['cover-dep', s.cover, { kind: 'deposit_return', method: v.dep_method, note: t('Used to pay the balance') }],
        ['pay', num(v.pay_amount), { kind: 'payment', method: v.pay_method, note: '' }],
        ['dep', num(v.dep_amount), { kind: 'deposit_return', method: v.dep_method, note: '' }],
      ];
      try {
        for (const [key, amount, rec] of steps) {
          if (amount > 0 && !done.has(key)) { await S.backend.insert('payments', { ...base, ...rec, amount: round2(amount) }); done.add(key); }
        }
      } catch (ex) {
        if (done.has('return')) { await reload('rentals'); throw new Error(`${t('The car is marked as returned, but the payment was not saved')}: ${ex.message || ex}. ${t('Press the button again to retry the payment.')}`); }
        throw ex;
      }
      toast(t('Saved')); await reload('rentals');
    },
  });
  const done = new Set();
  const fx = finesOf(r, bal);
  const form = $('form', w);
  // Bill after the return: rental total (recalculated from the return details) + open invoices + fines invoiced at return − paid.
  const calc = (v) => {
    const total = settleOnly ? num(r.total) : priceRental({ ...r, ...v, status: 'returned' }, { priorKm: priorKm(r.id), withKm: true }).total;
    const due = round2(total + num(bal.invoiced) + fines.total - num(bal.paid));
    const cover = canPay && held > 0 && v.use_deposit ? round2(Math.min(held, Math.max(0, due))) : 0;
    return { total, due, cover };
  };
  ['pay_amount', 'dep_amount'].forEach((k) => form.elements[k]?.addEventListener('input', () => touched.add(k)));
  const refresh = () => {
    const v = readForm(form, fields); const s = calc(v);
    // Fill in the amounts until the user types their own.
    if (canPay && !touched.has('pay_amount')) form.elements.pay_amount.value = Math.max(0, round2(s.due - s.cover)).toFixed(2);
    if (canPay && held > 0 && !touched.has('dep_amount')) form.elements.dep_amount.value = Math.max(0, round2(held - s.cover)).toFixed(2);
    const v2 = readForm(form, fields);
    const after = round2(s.due - s.cover - num(v2.pay_amount));
    const net = round2(num(v2.pay_amount) - num(v2.dep_amount));
    const p = settleOnly ? null : priceRental({ ...r, ...v, status: 'returned' }, { priorKm: priorKm(r.id), withKm: true });
    if (!settleOnly) {
      // v3.15: a car checked in later than it came back is charged extra days. Say so, with a one-tap fix.
      const late = $('[data-late]', w);
      const booked = priceRental({ ...r, returned_at: null }, { priorKm: priorKm(r.id), withKm: false }).days;
      const extra = p.days - booked;
      late.hidden = !(extra > 0);
      if (extra > 0) {
        late.innerHTML = html`${icon('triangle-alert')}<div><b>${t('Returned after the planned end')} (${fmtDateTime(r.end_at)})</b>
          <small>+${extra} ${t('day(s) charged')}. ${t('If the car came back earlier, put the real return time.')}</small>
          <button type="button" class="btn sm ghost" data-useend>${icon('calendar')} ${t('Use planned end')}</button></div>`.toString();
      }
    }
    $('[data-quote]', w).innerHTML = html`${p ? html`<div><span>${t('Days')}</span><b>${p.days}</b></div>` : ''}
      ${settleOnly ? '' : kmLine({ odometer_out: r.odometer_out, odometer_in: v.odometer_in })}
      ${p?.extra_km_charge ? html`<div><span>${t('Extra km')}</span><b>${money(p.extra_km_charge)}</b></div>` : ''}
      <div><span>${t('Total')}</span><b>${money(s.total)}</b></div>${fx.fines ? html`<div><span>${t('Fines')} · ${FINES_DESC}</span><b>${money(fx.fines)}</b></div>` : ''}
      ${fx.other ? html`<div><span>${t('Invoiced')}</span><b>${money(fx.other)}</b></div>` : ''}
      ${fines.total ? html`<div><span>${t('Fines & Salik')} · ${t('invoiced on return')}</span><b>${money(fines.total)}</b></div>
        ${fines.parts.length > 1 || fines.parts[0]?.label !== 'Fines & parking' ? fines.parts.map((x) => html`<div class="sub"><span>${t(x.label)} (${x.n})</span><b>${money(x.total)}</b></div>`) : ''}` : ''}
      ${fx.fines || fines.total ? html`<div><span>${t('Total with fines')}</span><b>${money(round2(s.total + num(bal.invoiced) + fines.total))}</b></div>` : ''}
      <div><span>${t('Paid')}</span><b>${money(bal.paid)}</b></div>
      ${held ? html`<div><span>${t('Deposit held')}</span><b>${money(held)}</b></div>` : ''}
      <div class="big"><span>${t('Balance')}</span><b class="${s.due > 0 ? 'neg' : ''}">${money(s.due)}</b></div>
      ${canPay ? html`<div class="wide settle"><span>${net >= 0 ? t('Customer pays you') : t('You give the customer')}</span><b>${money(Math.abs(net))}</b></div>
      <div class="wide"><span>${t('Still owed after this')}</span><b class="${after > 0.009 ? 'neg' : 'pos'}">${money(after)}</b></div>` : ''}`.toString();
  };
  if (!settleOnly) w.addEventListener('click', (e) => { if (e.target.closest('[data-late] [data-useend]')) { form.elements.returned_at.value = localInput(r.end_at); refresh(); } });
  form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
}

// ── Agreement changes: extend / cut short, replace car, replace driver, cancel ──
function changeEnd(r) {
  formModal({
    title: `${t('Extend or cut short')} · ${r.ref}`, wide: false, row: { end_at: r.end_at },
    fields: [{ key: 'end_at', label: 'New end', type: 'datetime', req: true }],
    extra: html`<p class="muted small">${t('Current end')}: ${fmtDateTime(r.end_at)}. ${t('The price is recalculated from the new dates.')}</p>`,
    onSubmit: async (v) => {
      if (S.data.rentals.some((o) => o.id !== r.id && o.vehicle_id === r.vehicle_id && ['booked', 'active'].includes(o.status) && overlaps(o.start_at, o.end_at, r.start_at, v.end_at))) {
        throw new Error(t('This car is already booked for part of those dates.'));
      }
      await S.backend.update('rentals', r.id, { end_at: v.end_at }); toast(t('Saved')); await reload('rentals');
    },
  });
}
function replaceVehicle(r) {
  const x = lookups(S.data); const old = x.vehicles[r.vehicle_id];
  formModal({
    title: `${t('Replace vehicle')} · ${r.ref}`, data: S.data,
    row: { p_at: new Date().toISOString(), p_old_odometer: r.odometer_out, p_old_fuel: 'full', p_new_fuel: 'full' },
    fields: [
      { key: 'p_vehicle', label: 'New car', type: 'ref', ref: 'vehicles', req: true, refLabel: (v) => `${carLabel(v)} · ${money(v.daily_rate)}`, refFilter: (v) => v.status === 'available' && v.id !== r.vehicle_id },
      { key: 'p_at', label: 'When', type: 'datetime', req: true },
      { key: 'p_old_odometer', label: `${t('Odometer in')} · ${plate(old)}`, type: 'int', req: true, min: r.odometer_out ?? 0 },
      { key: 'p_old_fuel', label: `${t('Fuel in')} · ${plate(old)}`, type: 'select', req: true, options: FUEL },
      { key: 'p_new_odometer', label: 'Odometer out (new car)', type: 'int', help: 'Empty = the car\'s current odometer.' },
      { key: 'p_new_fuel', label: 'Fuel out (new car)', type: 'select', req: true, options: FUEL },
      { key: 'p_reason', label: 'Reason', max: 300, span: true, list: ['Breakdown', 'Accident', 'Customer request', 'Upgrade', 'Service due'] },
    ],
    extra: html`<p class="muted small">${icon('info')} ${t('The agreement keeps its number and price. Fines are matched to the right car for each part of the rental, and km on both cars count toward the allowance.')}</p>`,
    submitText: t('Replace vehicle'),
    onSubmit: async (v) => { await S.backend.rpc('replace_vehicle', { p_rental: r.id, ...v, p_new_odometer: v.p_new_odometer ?? null, p_reason: v.p_reason || '' }); toast(t('Saved')); await reload('rentals'); },
  });
}
function replaceDriver(r) {
  formModal({
    title: `${t('Replace driver')} · ${r.ref}`, wide: false, row: r,
    fields: [{ key: 'driver_name', label: 'Additional driver', max: 120 }, { key: 'driver_license', label: 'Driver licence no.', max: 40 }, { key: 'driver_phone', label: 'Driver phone', type: 'tel', max: 30 }],
    onSubmit: async (v) => { await S.backend.update('rentals', r.id, v); toast(t('Saved')); await reload('rentals'); },
  });
}
function cancelBooking(r) {
  formModal({
    title: `${t('Cancel booking')} · ${r.ref}`, wide: false, row: {},
    fields: [{ key: 'cancel_reason', label: 'Reason', req: true, max: 300, list: ['Customer cancelled', 'No show', 'Flight cancelled', 'Car not available', 'Duplicate booking'] }],
    submitText: t('Cancel booking'),
    onSubmit: async (v) => { await S.backend.update('rentals', r.id, { status: 'cancelled', cancel_reason: v.cancel_reason }); toast(t('Saved')); await reload('rentals'); },
  });
}

// v3.14: "Fines · salik-darb-parking" at Take payment. The fines are invoiced on the agreement and paid in the same
// step (public.take_fines_payment): the recorded fines picked from Fines & Salik with their own prices, plus an amount
// typed for charges not recorded. They then show as fines on the agreement, its printout and its total.
export const FINES_DESC = 'salik-darb-parking';
// Fines of the agreement still to invoice (charged to it, not invoiced yet), as the return would invoice them.
const finesOpen = (r, fines = S.data.fines) => fines.filter((f) => f.rental_id === r.id && f.status === 'charged' && !f.invoice_id && f.customer_id)
  .sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at));
// Fines invoices of the agreement (open), and the rest of what was invoiced on it.
export function finesOf(r, b = balanceOf(r), invoices = S.data.invoices) {
  const fines = round2(invoices.filter((i) => i.rental_id === r.id && i.kind === 'fines' && i.status !== 'void').reduce((a, i) => a + (i.total != null ? num(i.total) : num(i.amount) + num(i.vat)), 0));
  return { fines, other: Math.max(0, round2(num(b.invoiced) - fines)), all: round2(num(r.total) + num(b.invoiced)) };
}

export function takePayment(r, kind = 'payment') {
  const bal = S.data.rental_balances.find((b) => b.rental_id === r.id);
  const suggested = kind === 'deposit' ? r.deposit : kind === 'deposit_return' ? num(bal?.deposit_held) : Math.max(0, num(bal?.balance));
  const open = finesOpen(r); const rate = num(S.settings?.vat_rate);
  const isFines = (v) => v.kind === 'fines';
  const fields = [
    { key: 'kind', label: 'Kind', type: 'select', req: true, options: ['payment', 'deposit', 'refund', 'deposit_return', ['fines', `${t('Fines')} · ${FINES_DESC}`]] },
    { key: 'method', label: 'Method', type: 'select', req: true, options: ['cash', 'card', 'bank', 'cheque'] },
    { key: 'amount', label: 'Amount', type: 'money', req: true, min: 0.01, show: (v) => !isFines(v) },
    { key: 'fines_desc', label: 'Description', max: 200, req: true, show: isFines, list: [FINES_DESC, 'salik', 'darb', 'parking', 'traffic fine'] },
    { key: 'fines_amount', label: 'Fines amount', type: 'money', show: isFines,
      help: open.length ? 'Only for charges not in the list above (not recorded in Fines & Salik).' : 'Salik, Darb, parking or traffic fines the customer pays now.' },
    { key: 'fines_vat', label: 'This amount includes VAT', type: 'checkbox', span: true, show: isFines },
    { key: 'note', label: 'Notes', type: 'textarea', span: true },
  ];
  const w = formModal({
    title: `${t('Take payment')} · ${r.ref}`, wide: false, fields,
    row: { kind, method: 'card', amount: suggested || '', fines_desc: FINES_DESC, fines_vat: false },
    extra: html`<div data-finesbox hidden>
        ${open.length ? html`<p class="muted small">${icon('receipt')} ${t('Recorded in Fines & Salik for this agreement, not invoiced yet')}:</p>
          <div class="fine-picks">${open.map((f) => html`<label><input type="checkbox" data-fine="${f.id}" checked>
            <span>${t(f.kind)} · ${fmtDateTime(f.occurred_at)}${f.location ? ` · ${f.location}` : ''}</span><b>${money(fineCharged(f, rate))}</b></label>`)}</div>` : ''}
        <p class="muted small">${icon('info')} ${t('The fines are invoiced on this agreement and paid now, so they are added to its total. Recorded fines paid here are not invoiced again on return.')}</p>
        <div class="quote" data-finesquote></div></div>`,
    submitText: t('Save payment'),
    onSubmit: async (v) => {
      if (isFines(v)) {
        const ids = [...w.querySelectorAll('[data-fine]:checked')].map((x) => x.dataset.fine);
        if (!ids.length && !(num(v.fines_amount) > 0)) throw new Error(t('Pick the fines or enter the amount'));
        const out = await S.backend.rpc('take_fines_payment', { p_rental: r.id, p_fines: ids, p_amount: num(v.fines_amount), p_includes_vat: !!v.fines_vat,
          p_description: v.fines_desc || FINES_DESC, p_method: v.method, p_note: v.note || '' });
        toast(`${t('Saved')} · ${t('Fines')} ${money(out?.total)}`); await reload('payments', 'invoices', 'fines', 'rental_balances');
        return;
      }
      await S.backend.insert('payments', { kind: v.kind, method: v.method, amount: v.amount, note: v.note, rental_id: r.id, customer_id: r.customer_id, paid_at: new Date().toISOString() });
      toast(t('Saved')); await reload('payments');
    },
  });
  const form = $('form', w);
  const refresh = () => {
    const v = readForm(form, fields); const box = $('[data-finesbox]', w); box.hidden = !isFines(v);
    if (box.hidden) return;
    const picked = open.filter((f) => w.querySelector(`[data-fine="${f.id}"]`)?.checked);
    const rec = finesInvoiceTotals(picked, rate).total; const typed = num(v.fines_amount);
    const f = finesOf(r); const now = round2(rec + typed);
    $('[data-finesquote]', w).innerHTML = html`${picked.length ? html`<div><span>${t('Recorded fines')} (${picked.length})</span><b>${money(rec)}</b></div>` : ''}
      ${typed ? html`<div><span>${v.fines_desc || FINES_DESC}${v.fines_vat ? ` · ${t('incl. VAT')}` : ''}</span><b>${money(typed)}</b></div>` : ''}
      <div class="big"><span>${t('Customer pays now')}</span><b>${money(now)}</b></div>
      <div><span>${t('Rental total')}</span><b>${money(r.total)}</b></div>
      <div><span>${t('Fines')} · ${FINES_DESC}</span><b>${money(round2(f.fines + now))}</b></div>
      <div class="wide"><span>${t('Total with fines')}</span><b>${money(round2(f.all + now))}</b></div>`.toString();
  };
  form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
}

// ── Detail drawer ────────────────────────────────────────────────────────────
function detail(r) {
  const x = lookups(S.data);
  const c = x.customers[r.customer_id]; const v = x.vehicles[r.vehicle_id]; const b = x.balances[r.id] || {};
  const pays = S.data.payments.filter((p) => p.rental_id === r.id);
  const fines = S.data.fines.filter((f) => f.rental_id === r.id);
  const invs = S.data.invoices.filter((i) => i.rental_id === r.id);
  const reps = S.data.vehicle_replacements.filter((p) => p.rental_id === r.id);
  const events = S.data.rental_events.filter((e) => e.rental_id === r.id).sort((a, b) => new Date(b.at) - new Date(a.at));
  const cards = S.data.inspections.filter((i) => i.rental_id === r.id);
  const w = openModal({
    title: html`${r.ref} ${badge(tone(r), isOverdue(r) ? t('Overdue') : null)}`, wide: true,
    body: html`${(() => { const fl = flagsFor('rentals').get(r.id); return fl ? html`<div class="checks-banner warn-glow" role="status">${icon('triangle-alert')}<div><b>${t('Please check these numbers')}</b>
        ${fl.map((i) => html`<small>${i.msg}</small>`)}</div>
        ${canClearFlags() ? html`<button type="button" class="btn sm ghost" data-act="flagok" data-id="${r.id}">${icon('check')} ${t('Done, mark OK')}</button>` : ''}</div>` : ''; })()}<div class="detail">
      <section><h3>${icon('users')} ${t('Customer')}</h3><p><b>${c?.full_name}</b></p><p class="muted">${c?.phone} · ${c?.id_number}</p>
        <p class="muted">${t('Licence no.')} ${c?.license_number || '—'} · ${fmtDate(c?.license_expiry)}</p></section>
      <section><h3>${icon('car')} ${t('Car')}</h3><p>${plateTag(v)} <b>${carName(v)}</b></p>
        <p class="muted">${t('Kilometers start')}: ${fmtKm(r.odometer_out)} · ${t('Kilometers end')}: ${fmtKm(r.odometer_in)}${kmDriven(r) != null ? html` · <b>${t('Km driven')}: ${fmtKm(kmDriven(r))}</b>` : ''}</p>
        <p class="muted">${t('Fuel out')}: ${t(r.fuel_out)} · ${t('Fuel in')}: ${r.fuel_in ? t(r.fuel_in) : '—'}</p>
        <p class="muted">${nameOf(S.data.branches, r.branch_out_id) || '—'} → ${nameOf(S.data.branches, r.branch_in_id) || '—'}</p>
        ${num(r.km_per_day) ? html`<p class="muted">${r.km_per_day} km/${t('day')} · +${money(r.extra_km_rate)}/km</p>` : ''}
        ${r.driver_name ? html`<p class="muted">${t('Additional driver')}: ${r.driver_name} ${r.driver_license ? `· ${r.driver_license}` : ''}</p>` : ''}
        ${(() => { const tp = tollPricesOf(r, v, c); return html`<p class="muted">${icon('route')} ${t('salik')}: ${tollWords('salik', tp.salik)} · ${t('darb')}: ${tollWords('darb', tp.darb)}</p>`; })()}</section>
      <section><h3>${icon('calendar')} ${t('Days')}</h3><p>${fmtDateTime(r.start_at)} → ${fmtDateTime(r.end_at)}</p>
        ${r.returned_at ? html`<p class="muted">${t('returned')}: ${fmtDateTime(r.returned_at)}</p>` : ''}<p><b>${r.days}</b> × ${money(r.daily_rate)}</p>
        ${r.days_charged ? html`<p class="muted small">${icon('lock')} ${t('Days set by an admin')}</p>` : ''}
        ${S.isAdmin && r.status !== 'cancelled' ? html`<button class="btn sm ghost" data-daysedit>${icon('pencil')} ${t('Edit days (admin)')}</button>` : ''}
        ${S.isAdmin && r.status === 'returned' ? html`<button class="btn sm ghost" data-returnfix>${icon('clock')} ${t('Correct return time (admin)')}</button>` : ''}</section>
      <section class="money-box">${num(r.vat_rate) || num(r.vat) ? html`<div><span>${t('Before VAT')}</span><b>${money(r.subtotal)}</b></div><div><span>${t('VAT')} ${num(r.vat_rate)}% · ${t(r.price_includes_vat ? 'incl. VAT' : '+ VAT')}</span><b>${money(r.vat)}</b></div>` : html`<div><span>${t('VAT')}</span><b>${t('No VAT')}</b></div>`}
        ${num(r.extra_km_charge) ? html`<div><span>${t('Extra km')}</span><b>${money(r.extra_km_charge)}</b></div>` : ''}
        <div><span>${t('Total')}</span><b>${money(r.total)}</b></div>${(() => { const fx = finesOf(r, b); return html`${fx.fines ? html`<div><span>${t('Fines')} · ${FINES_DESC}</span><b>${money(fx.fines)}</b></div>` : ''}
        ${fx.other ? html`<div><span>${t('Invoiced')}</span><b>${money(fx.other)}</b></div>` : ''}
        ${fx.fines || fx.other ? html`<div><span>${t('Total with fines')}</span><b>${money(fx.all)}</b></div>` : ''}`; })()}<div><span>${t('Paid')}</span><b>${money(b.paid)}</b></div>
        <div class="big"><span>${t('Balance')}</span><b class="${num(b.balance) > 0 ? 'neg' : 'pos'}">${money(b.balance)}</b></div>
        <div><span>${t('Deposit')}</span><b>${money(b.deposit_held)}</b></div></section>
    </div>
    ${r.notes ? html`<p class="note">${r.notes}</p>` : ''}
    ${r.status === 'cancelled' && r.cancel_reason ? html`<p class="note">${t('Cancelled')}: ${r.cancel_reason} · ${fmtDateTime(r.cancelled_at)}</p>` : ''}
    ${reps.length ? html`<h3 class="sub">${icon('arrow-left-right')} ${t('Vehicle replacements')}</h3>${table(reps, [
      { label: 'When', cell: (p) => fmtDateTime(p.replaced_at) },
      { label: 'Car', cell: (p) => html`${plateTag(x.vehicles[p.old_vehicle_id])} → ${plateTag(x.vehicles[p.new_vehicle_id])}` },
      { label: 'Km', cell: (p) => `${p.old_odometer_out ?? '—'} → ${p.old_odometer_in}`, cls: 'num' }, { label: 'Reason', cell: (p) => p.reason || '—' }])}` : ''}
    <h3 class="sub">${icon('wallet')} ${t('Payments')}</h3>
    ${table(pays, [
      { label: 'Reference', cell: (p) => html`<span class="mono">${p.ref}</span>` }, { label: 'Date', cell: (p) => fmtDateTime(p.paid_at) },
      { label: 'Kind', cell: (p) => badge(p.kind) }, { label: 'Method', cell: (p) => t(p.method) }, { label: 'Amount', cell: (p) => html`<span class="${p.status === 'cancelled' ? 'strike' : ''}">${money(p.amount_base ?? p.amount)}</span>${p.status === 'cancelled' ? badge('cancelled') : ''}`, cls: 'num' }],
      S.isAdmin ? { actions: (p) => html`${p.status !== 'cancelled' ? html`<button class="icon-btn" data-payedit="${p.id}" title="${t('Edit payment (admin)')}" aria-label="${t('Edit payment (admin)')}">${icon('pencil')}</button>
        <button class="icon-btn danger" data-payrevoke="${p.id}" title="${t('Revoke payment (admin)')}" aria-label="${t('Revoke payment (admin)')}">${icon('ban')}</button>` : ''}
        <button class="icon-btn danger" data-paydel="${p.id}" title="${t('Delete payment (admin)')}" aria-label="${t('Delete payment (admin)')}">${icon('trash-2')}</button>` } : {})}
    ${pays.some((p) => p.status === 'cancelled' && p.cancel_reason) ? html`<p class="muted small">${pays.filter((p) => p.status === 'cancelled' && p.cancel_reason).map((p) => html`<span class="block">${icon('ban')} ${p.ref} ${t('Cancelled')}: ${p.cancel_reason}</span>`)}</p>` : ''}
    ${fines.length || canAddTolls(r) ? html`<h3 class="sub">${icon('siren')} ${t('Fines & Salik')}
      ${canAddTolls(r) ? html`<button class="btn sm ghost" data-addtolls>${icon('plus')} ${t('Add Salik or Darb')}</button>` : ''}
      ${S.isAdmin && fines.length > 1 ? html`<button class="btn sm ghost" data-finesdel>${icon('trash-2')} ${t('Delete Salik or fines (admin)')}</button>` : ''}</h3>` : ''}
    ${fines.length ? html`${table(fines, [
      { label: 'Kind', cell: (f) => t(f.kind) },
      { label: 'Location', cell: (f) => f.location || '—' },
      { label: 'Total', cell: (f) => html`${money(fineTotal(f))}${f.invoice_id ? html`<small class="muted block mono">${nameOf(S.data.invoices, f.invoice_id, (i) => i.ref)}</small>` : ''}`, cls: 'num' }],
      { actions: (f) => html`${canEditToll(f) ? html`<button class="icon-btn" data-tolledit="${f.id}" title="${t('Edit')}" aria-label="${t('Edit')}">${icon('pencil')}</button>` : ''}
        ${canEditToll(f) || S.isAdmin ? html`<button class="icon-btn danger" data-finedel="${f.id}" title="${t('Delete')}" aria-label="${t('Delete')}">${icon('trash-2')}</button>` : ''}` })}
      <p class="muted small">${t('Total')}: <b>${money(fines.reduce((a, f) => a + fineTotal(f), 0))}</b></p>` : ''}
    ${invs.length ? html`<h3 class="sub">${icon('file-text')} ${t('Invoices')}</h3>${table(invs, [
      { label: 'Reference', cell: (i) => html`<span class="mono">${i.ref}</span>` }, { label: 'Date', cell: (i) => fmtDate(i.issued_on) },
      { label: 'Description', cell: (i) => html`${t(i.kind)} <small class="muted">${i.description}</small>` },
      { label: 'Total', cell: (i) => money(num(i.amount) + num(i.vat)), cls: 'num' }, { label: 'Status', cell: (i) => badge(i.status) }],
      S.isAdmin ? { actions: (i) => html`<button class="icon-btn danger" data-invdel="${i.id}" title="${t('Delete invoice (admin)')}" aria-label="${t('Delete invoice (admin)')}">${icon('trash-2')}</button>` } : {})}` : ''}
    ${cards.length ? html`<h3 class="sub">${icon('clipboard-check')} ${t('Check cards')}</h3>${table(cards, [
      { label: 'Reference', cell: (i) => html`<a class="mono" href="#/checkcard">${i.ref}</a>` }, { label: 'When', cell: (i) => fmtDateTime(i.at) },
      { label: 'Check', cell: (i) => badge(i.kind, t(i.kind === 'checkout' ? 'Check-out' : 'Check-in')) },
      { label: 'Damages', cell: (i) => S.data.damages.filter((d) => d.inspection_id === i.id).length, cls: 'num' }])}` : ''}
    ${events.length ? html`<details class="events"><summary>${icon('history')} ${t('Agreement history')} (${events.length})</summary>${table(events, [
      { label: 'When', cell: (e) => fmtDateTime(e.at) }, { label: 'Who', cell: (e) => e.actor_name || '—' },
      { label: 'What', cell: (e) => badge(e.action, t(e.action.replace(/_/g, ' '))) }, { label: 'Details', cell: (e) => html`<small>${e.details}</small>` }])}</details>` : ''}
    <div class="form-actions wrap">${actionButtons(r, true)}</div>`,
  });
  wire(w, true);
  w.addEventListener('click', (e) => {
    const d = e.target.closest('[data-paydel]'); if (d) deletePayment(r, d.dataset.paydel);
    const ed = e.target.closest('[data-payedit]'); if (ed) editPayment(r, ed.dataset.payedit);
    const rv = e.target.closest('[data-payrevoke]'); if (rv) revokePayment(r, rv.dataset.payrevoke);
    if (e.target.closest('[data-daysedit]')) editDays(r);
    if (e.target.closest('[data-returnfix]')) correctReturn(r);
    if (e.target.closest('[data-addtolls]')) addTolls(r);
    const te = e.target.closest('[data-tolledit]'); if (te) addTolls(r, S.data.fines.find((x) => x.id === te.dataset.tolledit));
    const fd = e.target.closest('[data-finedel]'); if (fd) deleteFines(r, [fd.dataset.finedel]);
    if (e.target.closest('[data-finesdel]')) deleteFines(r, []);
    const iv = e.target.closest('[data-invdel]'); if (iv) deleteInvoice(S.data.invoices.find((x) => x.id === iv.dataset.invdel), () => detail(S.data.rentals.find((x) => x.id === r.id) || r));
  });
}

// v3.35 · Salik or Darb typed by hand on the agreement, for every user: only Kind, Location and Total (what the customer
// pays). public.add_toll / edit_toll store the total as the price (no fee, no VAT, never repriced); an invoice that
// already has the row follows an edit by exactly the difference.
const canAddTolls = (r) => !!S.role && !S.viewOnly && ['active', 'returned'].includes(r.status);
const canEditToll = (f) => !!S.role && !S.viewOnly && !!f.rental_id && PRICED_TOLLS.includes(f.kind);
// What the customer pays for one row: charged rows with their fee and VAT, others at cost.
const fineTotal = (f) => (f.status === 'charged' ? fineCharged(f, S.settings?.vat_rate) : num(f.amount));
function addTolls(r, f = null) {
  const fields = [
    { key: 'kind', label: 'Kind', type: 'select', req: true, options: [['salik', t('salik')], ['darb', t('darb')]] },
    { key: 'location', label: 'Location', max: 120 },
    { key: 'total', label: 'Total', type: 'money', req: true, min: 0.01, span: 2 },
  ];
  formModal({
    title: `${t(f ? 'Edit Salik or Darb' : 'Add Salik or Darb')} · ${r.ref}`, wide: false, fields, data: S.data,
    row: f ? { kind: f.kind, location: f.location || '', total: fineTotal(f) } : { kind: 'salik', location: '', total: '' },
    extra: f?.invoice_id ? html`<p class="muted small">${icon('info')} ${t('This row is on invoice')} ${nameOf(S.data.invoices, f.invoice_id, (i) => i.ref)}: ${t('the invoice changes by the difference.')}</p>` : '',
    submitText: t(f ? 'Save' : 'Add'),
    onSubmit: async (v) => {
      if (!(num(v.total) > 0)) throw new Error(t('Enter the total (more than 0)'));
      const args = { p_kind: v.kind, p_location: v.location || '', p_total: num(v.total) };
      if (f) await S.backend.rpc('edit_toll', { p_id: f.id, ...args });
      else await S.backend.rpc('add_toll', { p_rental: r.id, ...args });
      toast(t('Saved')); await reload('fines', 'invoices', 'allocations', 'rental_balances', 'rental_events');
      // the form closes when this returns: open the agreement again right after
      setTimeout(() => { const fresh = S.data.rentals.find((x) => x.id === r.id); if (fresh) detail(fresh); }, 0);
    },
  });
}

// v3.25 · Super admin only (public.delete_fines checks it again): delete Salik, Darb or fines rows entered by mistake,
// for example the same crossing added several times. The database does it all or nothing: an invoice that had those rows
// comes down by exactly what they added (voided when none are left), a payment already taken stays as it is and the
// difference becomes the customer's credit on the agreement, and the journal entries are reversed and posted again.
function deleteFines(r, picked) {
  const rows = S.data.fines.filter((f) => f.rental_id === r.id && (S.isAdmin || canEditToll(f))).sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at));
  if (!rows.length) return;
  const rate = S.settings?.vat_rate; const inv = (id) => nameOf(S.data.invoices, id, (i) => i.ref);
  const sel = new Set(picked);
  const w = formModal({
    title: html`${icon('trash-2')} ${t('Delete Salik or fines')} · ${r.ref}`, wide: true, submitText: t('Delete for good'),
    fields: [{ key: 'reason', label: 'Reason', type: 'textarea', req: true, max: 300, span: 2 }],
    row: { reason: '' },
    extra: html`<div class="delete-scope">
      <p class="muted small">${icon('info')} ${t('Tick the rows to delete.')}</p>
      <p><button type="button" class="btn sm ghost" data-tickall>${t('Tick all')}</button> <button type="button" class="btn sm ghost" data-ticknone>${t('Untick all')}</button>
        <span class="muted small" data-tickcount></span></p>
      <div class="fine-picks">${rows.map((f) => html`<label><input type="checkbox" data-pick="${f.id}" ${sel.has(f.id) ? 'checked' : ''}>
        <span>${fmtDateTime(f.occurred_at)} · ${t(f.kind)} · ${t('Toll / fine')} ${money(f.amount)}${f.location ? ` · ${f.location}` : ''} · ${t(f.status)}${f.invoice_id ? ` · ${inv(f.invoice_id)}` : ''}</span>
        <b>${f.status === 'charged' ? money(fineCharged(f, rate)) : '—'}</b></label>`)}</div>
      <div class="quote" data-delplan></div>
      <p class="muted small">${t('Payments are not changed. Invoices that had these rows come down by exactly what the rows added; an invoice left without rows is voided. If the customer already paid, the difference stays on the agreement as the customer\'s credit (to refund or use the usual way). The journal entries are reversed and posted again, so the books stay balanced. The activity log keeps a copy with the reason.')}</p></div>`,
    onMount: (m) => { const b = m.querySelector('button[type=submit]'); b?.classList.replace('primary', 'danger'); const sc = m.querySelector('.delete-scope'); const g = m.querySelector('.grid-form'); if (sc && g) g.before(sc); },
    onSubmit: async (v) => {
      const ids = ticked();
      if (!ids.length) throw new Error(t('Tick at least one row to delete'));
      const out = await S.backend.rpc('delete_fines', { p_ids: ids, p_reason: v.reason });
      toast(`${out.deleted} ${t('row(s) deleted')}${num(out.credit) > 0 ? ` · ${t('Customer credit')} ${money(out.credit)}` : ''}`);
      await reload('fines', 'invoices', 'payments', 'allocations', 'rental_balances', 'rental_events');
      setTimeout(() => detail(S.data.rentals.find((x) => x.id === r.id) || r), 0);
    },
  });
  const ticked = () => [...w.querySelectorAll('[data-pick]:checked')].map((x) => x.dataset.pick);
  let seq = 0;
  const refresh = async () => {
    const ids = ticked(); const box = $('[data-delplan]', w); const my = ++seq;
    $('[data-tickcount]', w).textContent = `${ids.length} / ${rows.length} ${t('ticked')}`;
    if (!ids.length) { box.innerHTML = ''; return; }
    try {
      const p = await S.backend.rpc('delete_fines_preview', { p_ids: ids });
      if (my !== seq) return;
      box.innerHTML = html`<div class="wide"><span>${t('Rows to delete')}</span><b>${p.count}</b></div>
        ${(p.invoices || []).map((i) => html`<div class="wide"><span>${i.ref} (${i.deleted} ${t('of')} ${num(i.deleted) + num(i.left)} ${t('rows')})${num(i.paid) > 0 ? ` · ${t('Paid')} ${money(i.paid)}` : ''}</span>
          <b>${money(i.old_total)} → ${i.void ? t('void') : money(i.new_total)}</b></div>
          ${i.period_closed ? html`<div class="wide"><span class="neg">${icon('lock')} ${t('The accounting month of this invoice is closed: reopen it first, or the delete is refused.')}</span></div>` : ''}`)}
        ${num(p.credit) > 0 ? html`<div class="big"><span>${t('Already paid: becomes customer credit')}</span><b>${money(p.credit)}</b></div>` : ''}
        ${num(p.reconciled) ? html`<div class="wide"><span>${icon('triangle-alert')} ${p.reconciled} ${t('of these rows are in a reconciled statement period.')}</span></div>` : ''}
        ${num(p.employee) ? html`<div class="wide"><span>${icon('triangle-alert')} ${p.employee} ${t('of these rows were charged to an employee: their entries are reversed.')}</span></div>` : ''}`.toString();
    } catch (ex) {
      if (my !== seq) return;
      box.innerHTML = html`<div class="wide"><span class="neg">${/delete_fines_preview|could not find the function|schema cache/i.test(ex?.message || '') ? t('Install the v3.25 SQL first (Delete Salik). Nothing was changed.') : (ex?.message || String(ex))}</span></div>`.toString();
    }
  };
  w.addEventListener('change', (e) => { if (e.target.closest('[data-pick]')) refresh(); });
  w.addEventListener('click', (e) => {
    const all = e.target.closest('[data-tickall]'); const none = e.target.closest('[data-ticknone]');
    if (all || none) { w.querySelectorAll('[data-pick]').forEach((x) => { x.checked = !!all; }); refresh(); }
  });
  refresh();
}

// Super admin only (public.delete_payment checks it again): remove a payment entered twice. Its journal entry is reversed.
function deletePayment(r, id) {
  const p = S.data.payments.find((x) => x.id === id); if (!p) return;
  const same = S.data.payments.filter((x) => x.rental_id === r.id && x.id !== id && x.kind === p.kind && num(x.amount) === num(p.amount) && x.status !== 'cancelled').length;
  formModal({
    title: html`${icon('trash-2')} ${t('Delete payment')} · ${p.ref}`, wide: false, submitText: t('Delete for good'),
    fields: [{ key: 'reason', label: 'Reason', type: 'textarea', req: true, max: 300, span: 2 }],
    row: { reason: same ? t('Entered twice') : '' },
    extra: html`<div class="delete-scope"><p><b>${p.ref}</b> · ${t(p.kind)} · ${t(p.method)} · <b>${money(p.amount_base ?? p.amount)}</b> · ${fmtDateTime(p.paid_at)}</p>
      ${same ? html`<p class="muted small">${icon('info')} ${same} ${t('other payment(s) on this agreement have the same kind and amount.')}</p>` : ''}
      <p class="muted small">${t('The payment is removed and its journal entry reversed, so the books stay balanced. The activity log keeps a copy with the reason.')}</p></div>`,
    onMount: (w) => { const b = w.querySelector('button[type=submit]'); b?.classList.replace('primary', 'danger'); const sc = w.querySelector('.delete-scope'); const g = w.querySelector('.grid-form'); if (sc && g) g.before(sc); },
    onSubmit: async (v) => {
      const out = await S.backend.rpc('delete_payment', { p_id: id, p_reason: v.reason });
      toast(`${out.ref} ${t('deleted')}`); await reload('payments');
      setTimeout(() => detail(S.data.rentals.find((x) => x.id === r.id) || r), 0);
    },
  });
}

// ── Super admin corrections (v3.9): the database checks the super admin again and reverses and re-posts the entries ──
const reopen = (r) => setTimeout(() => detail(S.data.rentals.find((x) => x.id === r.id) || r), 0);
const PAY_KINDS = ['payment', 'deposit', 'refund', 'deposit_return'];
const PAY_METHODS = ['cash', 'card', 'bank', 'cheque'];
const reasonField = { key: 'reason', label: 'Reason', type: 'textarea', req: true, max: 300, span: 2, help: 'Kept in the agreement history and the activity log.' };

function editPayment(r, id) {
  const p = S.data.payments.find((x) => x.id === id); if (!p) return;
  const fields = [
    { key: 'kind', label: 'Kind', type: 'select', req: true, options: PAY_KINDS.map((k) => [k, t(k)]) },
    { key: 'method', label: 'Method', type: 'select', req: true, options: PAY_METHODS.map((k) => [k, t(k)]) },
    { key: 'amount', label: 'Amount', type: 'money', req: true, min: 0.01 },
    { key: 'paid_at', label: 'Date', type: 'datetime', req: true },
    { key: 'reference', label: 'Cheque / transfer / card ref.', max: 60 },
    { key: 'note', label: 'Notes', type: 'textarea', span: true },
    reasonField,
  ];
  const w = formModal({
    title: html`${icon('pencil')} ${t('Edit payment')} · ${p.ref}`, wide: false, submitText: t('Save changes'),
    fields, row: { kind: p.kind, method: p.method, amount: p.amount, paid_at: p.paid_at, reference: p.reference || '', note: p.note || '', reason: '' },
    extra: html`<div class="quote" data-quote></div>
      <p class="muted small">${icon('info')} ${t('Admins only. The payment keeps its number; its journal entry is reversed and posted again with the new figures, so the books stay balanced.')}</p>`,
    onSubmit: async (v) => {
      const out = await S.backend.rpc('super_edit_payment', { p_id: id, p_kind: v.kind, p_method: v.method, p_amount: v.amount, p_paid_at: v.paid_at,
        p_reference: v.reference || '', p_note: v.note || '', p_reason: v.reason });
      toast(`${out.ref} ${t('Saved')}`); await reload('payments', 'rentals'); reopen(r);
    },
  });
  const form = $('form', w);
  const bal = S.data.rental_balances.find((b) => b.rental_id === r.id) || {};
  const sign = (k) => (['payment'].includes(k) ? 1 : k === 'refund' ? -1 : 0);
  const refresh = () => {
    const v = readForm(form, fields);
    const after = round2(num(bal.balance) + sign(p.kind) * num(p.amount_base ?? p.amount) - sign(v.kind) * num(v.amount));
    $('[data-quote]', w).innerHTML = html`<div><span>${t('Was')}</span><b>${t(p.kind)} · ${t(p.method)} · ${money(p.amount_base ?? p.amount)}</b></div>
      <div class="big"><span>${t('Balance after this')}</span><b class="${after > 0.009 ? 'neg' : 'pos'}">${money(after)}</b></div>`.toString();
  };
  form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
}

function revokePayment(r, id) {
  const p = S.data.payments.find((x) => x.id === id); if (!p) return;
  formModal({
    title: html`${icon('ban')} ${t('Revoke payment')} · ${p.ref}`, wide: false, submitText: t('Revoke payment'),
    fields: [reasonField], row: { reason: '' },
    extra: html`<div class="delete-scope"><p><b>${p.ref}</b> · ${t(p.kind)} · ${t(p.method)} · <b>${money(p.amount_base ?? p.amount)}</b> · ${fmtDateTime(p.paid_at)}</p>
      <p class="muted small">${t('The payment stays on the agreement, struck through with the reason. It no longer counts in the balance and its journal entry is reversed.')}</p></div>`,
    onMount: (w) => { const b = w.querySelector('button[type=submit]'); b?.classList.replace('primary', 'danger'); const sc = w.querySelector('.delete-scope'); const g = w.querySelector('.grid-form'); if (sc && g) g.before(sc); },
    onSubmit: async (v) => {
      const out = await S.backend.rpc('revoke_payment', { p_id: id, p_reason: v.reason });
      toast(`${out.ref} ${t('revoked')}`); await reload('payments', 'rentals'); reopen(r);
    },
  });
}

function editDays(r) {
  const returned = r.status === 'returned';
  const fields = [
    { key: 'start_at', label: 'Start', type: 'datetime', req: true }, { key: 'end_at', label: 'End', type: 'datetime', req: true },
    ...(returned ? [{ key: 'returned_at', label: 'Returned', type: 'datetime', req: true }] : []),
    { key: 'days_charged', label: 'Days charged', type: 'int', min: 1, max: 3650, help: 'Leave empty to count the days from the dates. Typed days stay until someone changes the dates.' },
    { key: 'daily_rate', label: 'Daily rate', type: 'money', req: true },
    reasonField,
  ];
  const w = formModal({
    title: html`${icon('calendar')} ${t('Edit days')} · ${r.ref}`, wide: false, submitText: t('Save changes'),
    fields, row: { start_at: r.start_at, end_at: r.end_at, returned_at: r.returned_at, days_charged: r.days_charged ?? '', daily_rate: r.daily_rate, reason: '' },
    extra: html`<div class="quote" data-quote></div>
      <p class="muted small">${icon('info')} ${t('Admins only.')} ${returned ? t('The agreement is closed: its income entry is reversed and posted again with the new total.') : t('The new total is used when the car comes back.')}</p>`,
    onSubmit: async (v) => {
      const out = await S.backend.rpc('super_edit_rental', { p_id: r.id, p_start: v.start_at, p_end: v.end_at, p_returned: returned ? v.returned_at : null,
        p_days: v.days_charged ?? null, p_daily_rate: v.daily_rate, p_reason: v.reason });
      toast(`${out.ref}: ${out.days} ${t('Days')} · ${money(out.total)}`); await reload('rentals'); reopen(r);
    },
  });
  const form = $('form', w);
  const refresh = () => {
    const v = readForm(form, fields);
    const p = priceRental({ ...r, ...v, returned_at: returned ? v.returned_at : null }, { priorKm: priorKm(r.id), withKm: returned });
    const fromDates = priceRental({ ...r, ...v, days_charged: null, returned_at: returned ? v.returned_at : null }, { priorKm: priorKm(r.id), withKm: returned }).days;
    $('[data-quote]', w).innerHTML = html`<div><span>${t('Days')}</span><b>${p.days}</b></div>
      ${v.days_charged ? html`<div><span>${t('Days from the dates')}</span><b>${fromDates}</b></div>` : ''}
      ${num(r.vat_rate) ? html`<div><span>${t('Before VAT')}</span><b>${money(p.subtotal)}</b></div><div><span>${t('VAT')} ${num(r.vat_rate)}%</span><b>${money(p.vat)}</b></div>` : html`<div><span>${t('VAT')}</span><b>${t('No VAT')}</b></div>`}
      <div class="big"><span>${t('Total')}</span><b>${money(p.total)}</b></div>
      <div class="wide"><span>${t('Was')}</span><b>${r.days} ${t('Days')} · ${money(r.total)}</b></div>`.toString();
  };
  form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
}

// v3.15: the super admin corrects when a returned car really came back (for example it was checked in a day late).
// The days and the total are counted again from the dates; the income entry is reversed and posted again (super_edit_rental).
function correctReturn(r) {
  const fields = [{ key: 'returned_at', label: 'Returned', type: 'datetime', req: true }, reasonField];
  const w = formModal({
    title: html`${icon('clock')} ${t('Correct return time')} · ${r.ref}`, wide: false, submitText: t('Save changes'),
    fields, row: { returned_at: r.returned_at, reason: '' },
    extra: html`<p class="muted small">${t('Planned end')}: <b>${fmtDateTime(r.end_at)}</b>
        <button type="button" class="btn sm ghost" data-useend>${icon('calendar')} ${t('Use planned end')}</button></p>
      <div class="quote" data-quote></div>
      ${r.days_charged ? html`<p class="muted small">${icon('lock')} ${t('Days typed by an admin are replaced by the days counted from the dates.')}</p>` : ''}
      <p class="muted small">${icon('info')} ${t('Admins only.')} ${t('The agreement is closed: its income entry is reversed and posted again with the new total.')}</p>`,
    onSubmit: async (v) => {
      const out = await S.backend.rpc('super_edit_rental', { p_id: r.id, p_start: r.start_at, p_end: r.end_at, p_returned: v.returned_at,
        p_days: null, p_daily_rate: r.daily_rate, p_reason: `${t('Return time corrected')}: ${v.reason}` });
      toast(`${out.ref}: ${out.days} ${t('Days')} · ${money(out.total)}`); await reload('rentals'); reopen(r);
    },
  });
  const form = $('form', w);
  const refresh = () => {
    const v = readForm(form, fields);
    const p = priceRental({ ...r, days_charged: null, returned_at: v.returned_at }, { priorKm: priorKm(r.id), withKm: true });
    $('[data-quote]', w).innerHTML = html`<div><span>${t('Days')}</span><b>${p.days}</b></div>
      <div class="big"><span>${t('Total')}</span><b>${money(p.total)}</b></div>
      <div class="wide"><span>${t('Was')}</span><b>${r.days} ${t('Days')} · ${money(r.total)}</b></div>`.toString();
  };
  $('[data-useend]', w).addEventListener('click', () => { form.elements.returned_at.value = localInput(r.end_at); refresh(); });
  form.addEventListener('input', refresh); form.addEventListener('change', refresh); refresh();
}

// v3.23: Edit on a returned agreement (super admin). Re-price it (days, daily rate, extras, discount) and end the
// earlier settlement by revoking the payments picked, in one step (public.super_reprice_rental): the revoked payments
// stay struck through, their entries and the old income entry are reversed, the new income entry is posted.
// Then "Settle up" takes the payment at the new price as usual.
const canReprice = (r) => S.isAdmin && r.status === 'returned';
const SETTLE_KINDS = ['payment', 'refund', 'deposit_return'];
// A payment "taken from the deposit" and its deposit return are one step of Return & settle: they go together.
const partnerOf = (p, list) => list.find((q) => q.id !== p.id && q.paid_at === p.paid_at && near(q.amount_base ?? q.amount, p.amount_base ?? p.amount)
  && ((p.kind === 'payment' && q.kind === 'deposit_return') || (p.kind === 'deposit_return' && q.kind === 'payment'))
  && [p.note, q.note].some((n) => /deposit|balance/i.test(n || '')));
function repriceRental(r) {
  const pays = S.data.payments.filter((p) => p.rental_id === r.id && p.status !== 'cancelled').sort((a, b) => new Date(a.paid_at) - new Date(b.paid_at));
  const settle = pays.filter((p) => SETTLE_KINDS.includes(p.kind));
  const kept = pays.filter((p) => !SETTLE_KINDS.includes(p.kind));
  const allocated = new Set(S.data.allocations?.filter((a) => a.payment_id).map((a) => a.payment_id) || []);
  // Ticked at first: what was paid or given back at or after the return (the settlement).
  const afterReturn = (p) => r.returned_at && new Date(p.paid_at) >= new Date(new Date(r.returned_at).getTime() - 60000);
  const bal = balanceOf(r);
  const fields = [
    { key: 'days_charged', label: 'Days charged', type: 'int', min: 1, max: 3650, help: 'Leave empty to count the days from the dates.' },
    { key: 'daily_rate', label: 'Daily rate', type: 'money', req: true },
    { key: 'extras', label: 'Extras', type: 'money', help: 'Fuel, damage, cleaning…' }, { key: 'discount', label: 'Discount', type: 'money' },
    reasonField,
  ];
  const w = formModal({
    title: html`${icon('pencil')} ${t('Edit price')} · ${r.ref}`, wide: false, submitText: t('Save new price'),
    fields, row: { days_charged: r.days_charged ?? '', daily_rate: r.daily_rate, extras: r.extras, discount: r.discount, reason: '' },
    extra: html`<div class="revoke-box">
        <h3 class="sub">${icon('ban')} ${t('End the earlier settlement')}</h3>
        ${settle.length ? html`<p class="muted small">${t('Tick the payments to revoke. They stay on the agreement struck through with the reason, stop counting, and their journal entries are reversed. A revoked deposit return means the deposit is held again.')}</p>
        <div class="checklist one" data-revoke>${settle.map((p) => html`<label class="check-row"><input type="checkbox" data-rv="${p.id}" ${afterReturn(p) && !allocated.has(p.id) ? 'checked' : ''} ${allocated.has(p.id) ? 'disabled' : ''}>
          <span class="mono">${p.ref}</span> · ${fmtDateTime(p.paid_at)} · ${t(p.kind).replace(/_/g, ' ')} · ${t(p.method)} · <b>${money(p.amount_base ?? p.amount)}</b>${p.note ? html` <small class="muted">${p.note}</small>` : ''}${allocated.has(p.id) ? html` <small class="muted">(${t('allocated to invoices')})</small>` : ''}</label>`)}</div>`
          : html`<p class="muted small">${t('No payments to revoke on this agreement.')}</p>`}
        ${kept.length ? html`<p class="muted small">${icon('lock')} ${t('Kept')}: ${kept.map((p) => `${p.ref} ${t(p.kind).replace(/_/g, ' ')} ${money(p.amount_base ?? p.amount)}`).join(' · ')}</p>` : ''}
      </div>
      <div class="quote" data-quote></div>
      <p class="muted small">${icon('info')} ${t('Admins only.')} ${t('The return time, the car and the customer do not change. The income entry is reversed and posted again with the new total. Then use Settle up to take the payment at the new price.')}</p>`,
    onSubmit: async (v) => {
      const ids = [...w.querySelectorAll('[data-rv]:checked')].map((x) => x.dataset.rv);
      let out;
      try {
        out = await S.backend.rpc('super_reprice_rental', { p_id: r.id, p_days: v.days_charged ?? null, p_daily_rate: v.daily_rate,
          p_extras: v.extras ?? 0, p_discount: v.discount ?? 0, p_revoke: ids, p_reason: v.reason });
      } catch (ex) {
        // Before the v3.23 SQL is installed the function does not exist: nothing was changed.
        if (/super_reprice_rental|could not find the function|schema cache/i.test(ex?.message || '')) throw new Error(t('Install the v3.23 SQL first (Edit price). Nothing was changed.'));
        throw ex;
      }
      toast(`${out.ref}: ${money(out.total)}${out.revoked?.length ? ` · ${out.revoked.length} ${t('payment(s) revoked')}` : ''} · ${t('Balance')} ${money(out.balance)}`);
      await reload('payments', 'rentals'); reopen(r);
    },
  });
  const form = $('form', w);
  const refresh = () => {
    const v = readForm(form, fields);
    const p = priceRental({ ...r, ...v, days_charged: v.days_charged || null }, { priorKm: priorKm(r.id), withKm: true });
    const picked = settle.filter((x) => w.querySelector(`[data-rv="${x.id}"]`)?.checked);
    const amt = (x) => num(x.amount_base ?? x.amount);
    const paid = round2(num(bal.paid) - picked.reduce((a, x) => a + (x.kind === 'payment' ? amt(x) : x.kind === 'refund' ? -amt(x) : 0), 0));
    const held = round2(num(bal.deposit_held) + picked.reduce((a, x) => a + (x.kind === 'deposit_return' ? amt(x) : 0), 0));
    const due = round2(p.total + num(bal.invoiced) - paid);
    $('[data-quote]', w).innerHTML = html`<div><span>${t('Days')}</span><b>${p.days}</b></div>
      ${p.extra_km_charge ? html`<div><span>${t('Extra km')}</span><b>${money(p.extra_km_charge)}</b></div>` : ''}
      <div class="big"><span>${t('New total')}</span><b>${money(p.total)}</b></div>
      <div class="wide"><span>${t('Was')}</span><b>${r.days} ${t('Days')} · ${money(r.total)}</b></div>
      ${num(bal.invoiced) ? html`<div><span>${t('Invoiced')}</span><b>${money(bal.invoiced)}</b></div>` : ''}
      <div><span>${t('Paid after this')}</span><b>${money(paid)}</b></div>
      <div><span>${t('Deposit held after this')}</span><b>${money(held)}</b></div>
      <div class="big"><span>${t('Balance')}</span><b class="${due > 0.009 ? 'neg' : 'pos'}">${money(due)}</b></div>`.toString();
  };
  w.addEventListener('change', (e) => {
    const box = e.target.closest('[data-rv]');
    if (box) { const p = settle.find((x) => x.id === box.dataset.rv); const q = p && partnerOf(p, settle); const qb = q && w.querySelector(`[data-rv="${q.id}"]`); if (qb && !qb.disabled) qb.checked = box.checked; }
    refresh();
  });
  form.addEventListener('input', refresh); refresh();
}

// v3.29: Clear balance (super admin) on a returned agreement whose money taken differs from the system price, e.g. a
// special price agreed by the agent. The price becomes exactly what was paid (public.super_clear_balance), so the
// balance is 0 and the income entry, Reports and the customer statement follow the money really taken.
// Payments are not touched. Refused with VAT, or when money is owed and Salik / fines invoices are open.
const canClearBalance = (r) => S.isAdmin && r.status === 'returned' && Math.abs(num(balanceOf(r).balance)) >= 0.01;
function clearBalance(r) {
  const b = balanceOf(r); const gap = round2(num(b.balance)); const newTotal = round2(num(r.total) - gap);
  const blocked = num(r.vat_rate) ? t('This agreement has VAT: use Edit price instead.')
    : gap > 0 && num(b.invoiced) > 0 ? t('The customer still owes money and this agreement has open invoices (Salik / fines). Settle or delete the invoices first, or use Edit price.') : '';
  const w = formModal({
    title: html`${icon('scale')} ${t('Clear balance')} · ${r.ref}`, wide: false, submitText: t('Clear balance'),
    fields: [{ ...reasonField, help: 'For example: special price agreed by the agent. Kept in the agreement history and the activity log.' }], row: { reason: '' },
    extra: html`<div class="quote">
        <div><span>${t('Total')}</span><b>${money(r.total)}</b></div>
        ${num(b.invoiced) ? html`<div><span>${t('Invoiced')}</span><b>${money(b.invoiced)}</b></div>` : ''}
        <div><span>${t('Paid')}</span><b>${money(b.paid)}</b></div>
        <div class="big"><span>${t('Balance')}</span><b class="${gap > 0 ? 'neg' : 'pos'}">${money(gap)}</b></div>
        <div class="big"><span>${t('New total')}</span><b>${money(newTotal)}</b></div>
        <div class="wide"><span>${t('Rental income')}</span><b>${gap < 0 ? '+' : '−'}${money(Math.abs(gap))}</b></div>
      </div>
      ${blocked ? html`<p class="note">${icon('triangle-alert')} ${blocked}</p>` : ''}
      ${!blocked && gap > 0 ? html`<p class="note">${icon('triangle-alert')} ${t('Only when the agent agreed a lower price. If the customer still has to pay, use Settle up instead: clearing takes the money owed off the agreement and off the income.')}</p>` : ''}
      <p class="muted small">${icon('info')} ${t('Admins only.')} ${gap < 0
        ? t('The customer paid more than the system price, so the price goes up to what was paid.')
        : t('The customer paid less than the system price, so the difference becomes a discount.')}
      ${t('Payments do not change. The income entry is reversed and posted again with the new total, so Reports and the customer statement show the money really taken. The balance becomes 0.')}</p>`,
    onSubmit: async (v) => {
      let out;
      try { out = await S.backend.rpc('super_clear_balance', { p_id: r.id, p_reason: v.reason }); }
      catch (ex) {
        if (/super_clear_balance|could not find the function|schema cache/i.test(ex?.message || '')) throw new Error(t('Install the v3.29 SQL first (Clear balance). Nothing was changed.'));
        throw ex;
      }
      toast(`${out.ref}: ${t('Balance')} ${money(out.balance)} · ${t('Total')} ${money(out.old_total)} → ${money(out.total)}`);
      await reload('rentals', 'rental_balances', 'rental_events'); reopen(r);
    },
  });
  if (blocked) { const btn = w.querySelector('button[type="submit"]'); if (btn) btn.disabled = true; }
}

function actionButtons(r, big = false) {
  const can = S.can('rentals', 'write'); const pay = S.can('payments', 'write');
  const B = (act, ic, label, cls = 'ghost') => (big ? html`<button class="btn ${cls}" data-act="${act}" data-id="${r.id}">${icon(ic)} ${t(label)}</button>` : actBtn(act, r.id, ic, label));
  return html`
    ${can && r.status === 'booked' ? B('handover', 'key-round', 'Hand over car', 'primary') : ''}
    ${can && r.status === 'active' ? B('return', 'undo-2', pay ? 'Return & settle' : 'Return car', 'primary') : ''}
    ${pay && (owes(r) || holdsDeposit(r)) ? B('return', 'hand-coins', 'Settle up', 'primary') : ''}
    ${pay && r.status !== 'cancelled' && (big || !(owes(r) || holdsDeposit(r))) ? B('pay', 'hand-coins', 'Take payment') : ''}
    ${B('print', 'printer', 'Print contract')}
    ${can && ['booked', 'active'].includes(r.status) ? B('edit', 'pencil', 'Edit') : ''}
    ${big && can && ['booked', 'active'].includes(r.status) ? B('endchange', 'calendar-days', 'Extend or cut short') : ''}
    ${big && can && r.status === 'active' ? B('replace', 'arrow-left-right', 'Replace vehicle') : ''}
    ${big && can && ['booked', 'active'].includes(r.status) ? B('driver', 'user-round-check', 'Replace driver') : ''}
    ${big && S.can('inspections', 'write') && ['booked', 'active'].includes(r.status) ? html`<a class="btn ghost" href="#/checkcard?car=${r.vehicle_id}">${icon('clipboard-check')} ${t(r.status === 'booked' ? 'Check-out' : 'Check-in')}</a>` : ''}
    ${can && r.status === 'booked' ? B('cancel', 'ban', 'Cancel booking', 'danger') : ''}
    ${!big && canClearFlags() && flagsFor('rentals').has(r.id) ? B('flagok', 'check', 'Done, mark OK') : ''}
    ${!big ? B('open', 'eye', 'Open') : ''}
    ${canReprice(r) ? B('reprice', 'pencil', big ? 'Edit price (admin)' : 'Edit') : ''}
    ${canClearBalance(r) ? B('clearbal', 'scale', 'Clear balance') : ''}`;
}

// v3.41 · Every Salik, Darb and fine charged to the agreement, for its printout: the recorded rows, invoiced or not yet,
// then fines invoices typed by hand at Take payment (they have no rows). `pending` = the part not invoiced yet, which
// the balance in the database does not hold; VAT is worked out once, as the invoice will do.
const FINE_WORDS = { salik: 'Salik · سالك', darb: 'Darb · درب', mall_parking: 'Mall parking · مواقف المول', parking: 'Parking · مواقف', traffic: 'Traffic fine · مخالفة مرورية' };
function contractFines(r, d) {
  const open = finesOpen(r, d.fines.map((f) => (f.rental_id === r.id && !f.customer_id ? { ...f, customer_id: r.customer_id } : f)));
  const openIds = new Set(open.map((f) => f.id));
  const invs = d.invoices.filter((i) => i.rental_id === r.id && i.kind === 'fines' && i.status !== 'void');
  const invIds = new Set(invs.map((i) => i.id));
  // Paid outside an invoice, disputed, or linked but not charged yet: shown with a word, outside the total.
  const NOTE = { paid: 'paid · مدفوع', disputed: 'disputed · معترض عليه', new: 'not charged yet · لم تُحمّل بعد', unmatched: 'not charged yet · لم تُحمّل بعد' };
  const counted = (f) => openIds.has(f.id) || (f.invoice_id && invIds.has(f.invoice_id));
  const recorded = d.fines.filter((f) => counted(f) || (f.rental_id === r.id && NOTE[f.status]))
    .sort((a, b) => new Date(a.occurred_at) - new Date(b.occurred_at));
  const withRows = new Set(recorded.map((f) => f.invoice_id));
  const rows = [
    ...recorded.map((f) => ({ kind: FINE_WORDS[f.kind] || f.kind, location: f.location || f.description || '—', note: counted(f) ? '' : NOTE[f.status], total: fineCharged(f, S.settings?.vat_rate) })),
    ...invs.filter((i) => !withRows.has(i.id)).map((i) => ({ kind: 'Fines · المخالفات', location: i.description || '—', total: i.total != null ? num(i.total) : round2(num(i.amount) + num(i.vat)) })),
  ];
  return { rows, pending: finesInvoiceTotals(open, num(S.settings?.vat_rate)).total };
}
// Read this agreement's own fines, invoices and balance again just before printing: always up to date, and complete for
// old agreements too (the lists in memory hold only the newest rows). Offline: what is in memory.
async function contractData(r) {
  const get = (t) => S.backend.listBy(t, 'rental_id', r.id).catch(() => S.data[t].filter((x) => x.rental_id === r.id));
  const [fines, invoices, bal] = await Promise.all([get('fines'), get('invoices'), get('rental_balances')]);
  return { fines, invoices, balance: bal[0] || balanceOf(r) };
}
// Charges of this car inside the rental's dates that nobody has linked to an agreement yet (the "Match to rentals" step).
const unlinkedFines = (r) => S.data.vehicles.filter((v) => v.id === r.vehicle_id || S.data.vehicle_replacements.some((p) => p.rental_id === r.id && p.old_vehicle_id === v.id))
  .flatMap((v) => { const legs = legsOfCar(v); return finesOfCar(v).filter((f) => !f.rental_id && ['new', 'unmatched'].includes(f.status) && whoOf(f, legs).rental === r.id); });
async function printAgreement(id) {
  const find = () => S.data.rentals.find((x) => x.id === id);
  const n = unlinkedFines(find()).length;
  if (n && S.can('fines', 'write') && await confirmBox(`${n} ${t('Salik or fines of this car in these dates are not linked to an agreement yet. Match all new fines to their rentals now, so they are charged and printed?')}`)) {
    try { await S.backend.rpc('match_fines'); await reload('fines'); } catch (e) { toast(e.message, 'err'); }
  }
  printContract(find(), await contractData(find()));
}

// ── Printable contract ───────────────────────────────────────────────────────
function printContract(r, d) {
  const x = lookups(S.data); const c = x.customers[r.customer_id]; const v = x.vehicles[r.vehicle_id]; const s = S.settings || {};
  const b = d.balance;
  const fx = finesOf(r, b, d.invoices); const cf = contractFines(r, d);
  const finesTotal = round2(fx.fines + cf.pending); const allTotal = round2(fx.all + cf.pending); const balance = round2(num(b.balance) + cf.pending);
  printDoc('Rental Agreement · عقد إيجار', r.ref, html`
    <div class="cols">
      <section><h3>Hirer · المستأجر</h3><p><b>${c?.full_name}</b></p><p>${c?.phone}</p><p>ID ${c?.id_number} (${fmtDate(c?.id_expiry)})</p>
        <p>Licence ${c?.license_number} (${fmtDate(c?.license_expiry)})</p><p>${c?.nationality}</p></section>
      <section><h3>Vehicle · المركبة</h3><p><b>${carName(v)}</b> ${v?.year || ''}</p><p>Plate ${plate(v)} · ${v?.emirate}</p>
        <p>Km start · عداد البداية ${r.odometer_out != null ? fmtKm(r.odometer_out) : '______'} · Km end · عداد النهاية ${r.odometer_in != null ? fmtKm(r.odometer_in) : '______'}</p>
        ${kmDriven(r) != null ? html`<p>Km driven · المسافة المقطوعة <b>${fmtKm(kmDriven(r))}</b></p>` : ''}<p>Fuel out ${r.fuel_out} · in ${r.fuel_in || '______'}</p>
        <p>Km allowed ${num(r.km_per_day) ? `${r.km_per_day}/day · extra ${money(r.extra_km_rate)}/km` : 'unlimited'}</p></section>
    </div>
    ${r.driver_name ? html`<p><b>Additional driver · سائق إضافي:</b> ${r.driver_name}${r.driver_license ? ` · Licence ${r.driver_license}` : ''}${r.driver_phone ? ` · ${r.driver_phone}` : ''}</p>` : ''}
    <p>Pick-up ${nameOf(S.data.branches, r.branch_out_id) || '—'} · Return ${nameOf(S.data.branches, r.branch_in_id) || '—'}</p>
    <table><tr><th>From</th><td>${fmtDateTime(r.start_at)}</td><th>To</th><td>${fmtDateTime(r.end_at)}</td></tr>
      <tr><th>Days</th><td>${r.days}</td><th>Daily rate</th><td>${money(r.daily_rate)}${!num(r.vat_rate) && !num(r.vat) ? '' : r.price_includes_vat ? ' incl. VAT' : ' + VAT'}</td></tr>
      <tr><th>Extras</th><td>${money(r.extras)}</td><th>Discount</th><td>${money(r.discount)}</td></tr>
      ${num(r.extra_km_charge) ? html`<tr><th>Extra km</th><td colspan="3">${money(r.extra_km_charge)}</td></tr>` : ''}
      ${!num(r.vat_rate) && !num(r.vat) ? html`<tr><th>VAT</th><td colspan="3">No VAT</td></tr>` : html`<tr><th>Amount before VAT</th><td>${money(r.subtotal)}</td><th>VAT ${num(r.vat_rate)}%${r.price_includes_vat ? ' (included)' : ''}</th><td>${money(r.vat)}</td></tr>`}
      <tr><th>Total</th><td colspan="3"><b>${money(r.total)}</b></td></tr>
      ${finesTotal ? html`<tr><th>Salik &amp; fines · سالك والمخالفات</th><td colspan="3">${money(finesTotal)}</td></tr>` : ''}
        ${fx.other ? html`<tr><th>Other invoices</th><td colspan="3">${money(fx.other)}</td></tr>` : ''}
        ${finesTotal || fx.other ? html`<tr><th>Total with fines · الإجمالي مع المخالفات</th><td colspan="3"><b>${money(allTotal)}</b></td></tr>` : ''}
      <tr><th>Paid</th><td>${money(b.paid)}</td><th>Balance</th><td><b>${money(balance)}</b></td></tr>
      <tr><th>Deposit</th><td colspan="3">${money(r.deposit)}</td></tr>
      ${(() => { const tp = tollPricesOf(r, v, c); const w = (k) => (tp[k].rate != null ? `${money(tp[k].rate)} per crossing${(r.price_includes_vat ?? v?.price_includes_vat) === false ? ' + VAT on the fee' : ' incl. VAT'}` : `toll + ${money(s.salik_fee)} admin fee + VAT`);
        return html`<tr><th>Salik · سالك</th><td>${w('salik')}</td><th>Darb · درب</th><td>${w('darb')}</td></tr>`; })()}</table>
    ${cf.rows.length ? html`<h3>Salik, Darb &amp; fines · سالك ودرب والمخالفات</h3>
      <table class="fines"><thead><tr><th>Kind</th><th>Location / details</th><th>Total</th></tr></thead>
        <tbody>${cf.rows.map((f) => html`<tr><td>${f.kind}</td><td>${f.location}${f.note ? ` (${f.note})` : ''}</td><td>${money(f.total)}</td></tr>`)}
        <tr><td colspan="2"><b>${cf.rows.some((f) => f.note) ? 'Total charged' : 'Total'}</b></td><td><b>${money(finesTotal)}</b></td></tr></tbody></table>` : ''}
    <ol class="terms"><li>The hirer is responsible for all traffic fines, Salik and Darb tolls and parking charges during the rental, plus an admin fee. Salik and Darb are charged at the price per crossing above (never less than the toll itself; free crossings are not charged). They are invoiced when the car is returned or when the authority reports them.</li>
      <li>The car must be returned with the same fuel level. Late returns are charged per started day after a 1-hour grace period.</li>
      <li>Only the named hirer may drive the car. Smoking is not permitted.</li><li>The deposit is returned after fines are checked.</li></ol>
    <div class="sign"><div>Hirer signature · توقيع المستأجر</div><div>For ${s.company_name}</div></div>`, { date: new Date() });
}

// ── Page ─────────────────────────────────────────────────────────────────────
function wire(root, inModal = false) {
  const find = (id) => S.data.rentals.find((r) => r.id === id);
  const after = () => { if (inModal) closeModal(); };
  wireActions(root, {
    new: () => rentalForm(null),
    open: (id) => detail(find(id)),
    edit: (id) => { after(); rentalForm(find(id)); },
    reprice: (id) => { after(); repriceRental(find(id)); },
    clearbal: (id) => { after(); clearBalance(find(id)); },
    handover: (id) => { after(); handOver(find(id)); },
    return: (id) => { after(); returnCar(find(id)); },
    pay: (id) => { after(); takePayment(find(id)); },
    print: (id) => printAgreement(id),
    cancel: (id) => { after(); cancelBooking(find(id)); },
    endchange: (id) => { after(); changeEnd(find(id)); },
    replace: (id) => { after(); replaceVehicle(find(id)); },
    driver: (id) => { after(); replaceDriver(find(id)); },
    flagok: async (id) => { if (await clearFlags([find(id)])) { after(); notifyChecks(); } },
    flagallok: async () => {
      const flagged = S.data.rentals.filter(FILTERS.flagged);
      if (!flagged.length || !(await confirmBox(`${t('Mark the number checks of these agreements OK?')} (${flagged.length}) ${t('Nothing on the agreements changes. A check comes back if its numbers change later.')}`, { okText: t('Done, mark all OK') }))) return;
      if (await clearFlags(flagged)) { state.filter = 'open'; render(root); }
    },
    filter: (f) => { state.filter = f; render(root); },
    csv: () => {
      const x = lookups(S.data);
      exportCsv(`rentals-${todayISO()}.csv`, 'Rental agreements', list(), [
        { label: 'Ref', csv: (r) => r.ref }, { label: 'Status', csv: (r) => r.status }, { label: 'Customer', csv: (r) => x.customers[r.customer_id]?.full_name },
        { label: 'Plate', csv: (r) => plate(x.vehicles[r.vehicle_id]) }, { label: 'Car', csv: (r) => carName(x.vehicles[r.vehicle_id]) },
        { label: 'Start', csv: (r) => r.start_at }, { label: 'End', csv: (r) => r.end_at }, { label: 'Days', csv: (r) => r.days },
        { label: 'Total', csv: (r) => r.total }, { label: 'Paid', csv: (r) => x.balances[r.id]?.paid }, { label: 'Balance', csv: (r) => x.balances[r.id]?.balance }]);
    },
  });
}

function list() {
  const x = lookups(S.data); const q = state.q.toLowerCase();
  return S.data.rentals.filter(FILTERS[state.filter]).filter((r) => matches(r, q, ['ref', (r) => x.customers[r.customer_id]?.full_name, (r) => x.customers[r.customer_id]?.phone, (r) => plate(x.vehicles[r.vehicle_id]), (r) => carName(x.vehicles[r.vehicle_id])]));
}

export function render(root) {
  const x = lookups(S.data);
  const rows = list(); const flags = flagsFor('rentals');
  const count = (f) => S.data.rentals.filter(FILTERS[f]).length;
  root.innerHTML = html`
    <div class="page-head"><div><h1>${icon('key-round')} ${t('Rentals')}</h1><p class="muted">${rows.length} / ${S.data.rentals.length}</p></div>
      <div class="head-actions"><a class="btn ghost" href="#/history">${icon('history')} ${t('Rental history')}</a><button class="btn ghost" data-act="csv">${icon('download')} ${t('Export CSV')}</button>
      ${S.can('rentals', 'write') ? html`<button class="btn primary" data-act="new">${icon('plus')} ${t('New rental')}</button>` : ''}</div></div>
    <div class="toolbar"><label class="search">${icon('search')}<input type="search" data-q placeholder="${t('Search…')}" value="${state.q}" aria-label="${t('Search…')}"></label>
      <div class="chips">${['open', 'booked', 'active', 'overdue', 'unpaid', 'returned', 'cancelled', 'all', 'flagged'].filter((f) => f !== 'flagged' || state.filter === f || count(f)).map((f) => html`<button class="chip ${state.filter === f ? 'on' : ''} ${['overdue', 'flagged', 'unpaid'].includes(f) && count(f) ? 'alert' : ''}" data-act="filter" data-id="${f}">${t(f === 'open' ? 'Open' : f === 'all' ? 'All' : f === 'overdue' ? 'Overdue' : f === 'flagged' ? 'Needs a look' : f === 'unpaid' ? 'Returned – unpaid' : f)} <i>${count(f)}</i></button>`)}</div>
      ${state.filter === 'flagged' && canClearFlags() && count('flagged') ? html`<button class="btn ghost" data-act="flagallok">${icon('circle-check')} ${t('Done, mark all OK')}</button>` : ''}</div>
    ${table(rows, [
      { label: 'Reference', cell: (r) => html`<button class="link mono" data-act="open" data-id="${r.id}">${r.ref}</button>` },
      { label: 'Customer', cell: (r) => html`<b>${x.customers[r.customer_id]?.full_name}</b><small class="muted block">${x.customers[r.customer_id]?.phone}</small>` },
      { label: 'Car', cell: (r) => html`${plateTag(x.vehicles[r.vehicle_id])}<small class="muted block">${carName(x.vehicles[r.vehicle_id])}</small>` },
      { label: 'Start', cell: (r) => html`${fmtDateTime(r.start_at)}<small class="muted block">→ ${fmtDateTime(r.end_at)}</small>` },
      { label: 'Total', cell: (r) => html`${warnCell(html`<b>${money(r.total)}</b>`, flags.get(r.id))}<small class="muted block">${r.days} ${t('Days')}</small>`, cls: 'num' },
      { label: 'Balance', cell: (r) => { const b = num(x.balances[r.id]?.balance); return r.status === 'cancelled' ? '—' : html`<b class="${b > 0 ? 'neg' : 'pos'}">${money(b)}</b>`; }, cls: 'num' },
      { label: 'Status', cell: (r) => badge(tone(r), isOverdue(r) ? t('Overdue') : null) },
    ], { actions: (r) => actionButtons(r), rowAttr: (r) => (flags.has(r.id) ? raw('class="row-warn"') : ''), empty: 'Nothing here yet' })}`.toString();
  const input = $('[data-q]', root);
  input.addEventListener('input', () => { state.q = input.value; const p = input.selectionStart; render(root); const i = $('[data-q]', root); i.focus(); i.setSelectionRange(p, p); });
}

export function mountRentals(root, params) {
  if (params.get('flag')) state.filter = 'flagged';
  wire(root);
  render(root);
  if (params.get('new') && S.can('rentals', 'write')) {
    const pre = {}; if (params.get('car')) pre.vehicle_id = params.get('car'); if (params.get('customer')) pre.customer_id = params.get('customer');
    rentalForm(null, pre);
  }
  const open = params.get('open'); if (open && S.data.rentals.some((r) => r.id === open)) detail(S.data.rentals.find((r) => r.id === open));
  return () => render(root);
}
export { rentalForm };
