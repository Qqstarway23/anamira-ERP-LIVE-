// Business rules shared by the rental form preview and demo mode.
// The live database enforces the same rules in private.rentals_before() — the database is the authority.
import { round2, num, dayOf } from './util.js';

export const RENTAL_FLOW = { booked: ['active', 'cancelled'], active: ['returned'], returned: [], cancelled: [] };
export const FUEL = ['empty', '1/4', '1/2', '3/4', 'full'];
export const TOLL_KINDS = ['salik', 'darb', 'mall_parking'];

export function billedDays(startAt, endAt, returnedAt) {
  const start = new Date(startAt).getTime();
  const end = Math.max(new Date(endAt).getTime(), returnedAt ? new Date(returnedAt).getTime() : 0);
  if (!isFinite(start) || !isFinite(end) || end <= start) return 1;
  return Math.max(1, Math.ceil((end - start) / 86400000 - 0.0417)); // 1 hour grace
}

// Km over the allowance, charged when the car comes back. priorKm = km driven on cars replaced during the agreement.
export function extraKmCharge(r, days, priorKm = 0) {
  if (!(num(r.km_per_day) > 0) || !(num(r.extra_km_rate) > 0) || r.odometer_in == null || r.odometer_in === '' || r.odometer_out == null) return 0;
  const driven = num(r.odometer_in) - num(r.odometer_out) + num(priorKm);
  return round2(Math.max(0, driven - num(r.km_per_day) * days) * num(r.extra_km_rate));
}

// gross = days × daily rate + extras + extra km − discount, all on the agreement's VAT basis.
// VAT on top: subtotal = gross, total = gross + VAT. Price includes VAT: total = gross, VAT = gross × r / (100 + r).
export function priceRental(r, { priorKm = 0, withKm = r.status === 'returned' } = {}) {
  // v3.9: days typed by the super admin (rentals.days_charged) win over the days counted from the dates.
  const days = num(r.days_charged) > 0 ? Math.trunc(num(r.days_charged)) : billedDays(r.start_at, r.end_at, r.returned_at);
  const km = withKm ? extraKmCharge(r, days, priorKm) : 0;
  const gross = round2(days * num(r.daily_rate) + num(r.extras) + km - num(r.discount));
  const { amount: subtotal, vat } = splitVat(gross, r.price_includes_vat ? 'inclusive' : 'exclusive', r.vat_rate);
  return { days, extra_km_charge: km, subtotal, vat, total: round2(subtotal + vat) };
}

// ── VAT (mirrors private.doc_vat_split and private.vat_check_rows in 20261201000001_vat_inclusive.sql) ──
export const VAT_TREATMENTS = ['inclusive', 'exclusive', 'none', 'manual'];
export const VAT_LABEL = { inclusive: 'Price includes VAT', exclusive: 'VAT added on top', none: 'No VAT', manual: 'Amount and VAT typed separately' };
// Split an entered amount: returns the amount before VAT and the VAT.
export function splitVat(entered, treatment, rate) {
  const p = round2(num(entered)); const r = num(rate);
  if (treatment === 'none') return { amount: p, vat: 0 };
  if (treatment === 'inclusive') { const vat = round2(p * r / (100 + r)); return { amount: round2(p - vat), vat }; }
  return { amount: p, vat: round2(p * r / 100) };
}
// Invoices, bills, expenses: fill amount, VAT and taxable part from the entered amount and the treatment.
export function applyDocVat(table, next, prev, companyRate) {
  next.vat_treatment ||= 'manual';
  if (next.vat_rate == null || next.vat_rate === '') next.vat_rate = num(companyRate);
  next.vat_rate = num(next.vat_rate);
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  if (prev && next.vat_treatment !== 'manual' && (!same(next.amount, prev.amount) || !same(next.vat, prev.vat))
      && same(next.entered_amount, prev.entered_amount) && same(next.vat_treatment, prev.vat_treatment) && same(next.vat_rate, prev.vat_rate)) next.vat_treatment = 'manual';
  if (next.vat_treatment === 'manual') { next.vat = round2(num(next.vat)); next.amount = round2(num(next.amount)); next.entered_amount = next.amount; }
  else {
    const p = next.entered_amount ?? (prev ? prev.entered_amount : null) ?? next.amount;
    if (p == null || p === '') throw new Error('Enter the amount');
    next.entered_amount = round2(num(p));
    Object.assign(next, splitVat(next.entered_amount, next.vat_treatment, next.vat_rate));
  }
  if (table === 'invoices') {
    const t = num(next.taxable_amount);
    next.taxable_amount = num(next.vat) === 0 ? 0 : next.vat_treatment !== 'manual' || next.kind !== 'fines' || t <= 0 || t > num(next.amount) ? num(next.amount) : t;
  }
  return next;
}
// The VAT check: every rental, open invoice, open bill and expense with its VAT treatment and any issue.
// v3.17: rentalRate = settings.rental_vat_rate. While it is 0 (rentals are non-VAT) an agreement without VAT is not asked about.
export function vatCheckRows(d, companyRate = 5, rentalRate = 0) {
  const near = (a, b) => Math.abs(round2(a) - round2(b)) <= 0.01;
  const inside = (gross, r) => round2(gross * r / (100 + r));
  const out = [];
  for (const x of d.rentals.filter((k) => k.status !== 'cancelled')) {
    const rate = num(x.vat_rate); const fixRate = rate === 0 ? num(companyRate) : rate;
    const gross = x.price_includes_vat ? num(x.total) : num(x.subtotal);
    const want = x.price_includes_vat ? inside(gross, rate) : round2(gross * rate / 100);
    const v = d.vehicles.find((y) => y.id === x.vehicle_id); const c = d.tariff_cards?.find((y) => y.id === x.tariff_card_id);
    const listed = (src) => src && src.price_includes_vat && [num(src.daily_rate), round2(num(src.weekly_rate) / 7), round2(num(src.monthly_rate) / 30)].includes(num(x.daily_rate));
    const onTop = rate > 0 && !x.price_includes_vat && num(x.daily_rate) > 0 && (listed(v) || listed(c));
    const row = { source: 'rental', id: x.id, ref: x.ref, doc_date: dayOf(x.start_at), party: d.customers.find((y) => y.id === x.customer_id)?.full_name || '',
      status: x.status, treatment: rate === 0 || (num(x.vat) === 0 && num(x.subtotal) > 0) ? 'none' : x.price_includes_vat ? 'inclusive' : 'exclusive',
      vat_rate: rate, net: num(x.subtotal), vat: num(x.vat), total: num(x.total), issue: null, severity: null, message: null, fix_mode: null, new_net: null, new_vat: null, new_total: null };
    if (!near(num(x.vat), want) || !near(num(x.total), num(x.subtotal) + num(x.vat))) Object.assign(row, { issue: 'vat_mismatch', severity: 'error', message: `VAT ${num(x.vat).toFixed(2)} does not match the agreement (should be ${want.toFixed(2)})` });
    else if (onTop) Object.assign(row, { issue: 'vat_on_top_of_inclusive', severity: 'error', message: `The daily rate ${num(x.daily_rate).toFixed(2)} is a VAT-inclusive price, but ${rate}% VAT was added on top: the customer is charged ${num(x.total).toFixed(2)} instead of ${num(x.subtotal).toFixed(2)}` });
    else if (rate === 0 && num(x.subtotal) > 0 && num(rentalRate) > 0) Object.assign(row, { issue: 'no_vat', severity: 'check', message: `No VAT on this agreement. If the price included VAT, the total ${num(x.total).toFixed(2)} holds ${inside(gross, fixRate).toFixed(2)} VAT` });
    if (['vat_on_top_of_inclusive', 'no_vat'].includes(row.issue)) Object.assign(row, { fix_mode: 'inclusive', new_vat: inside(gross, fixRate), new_net: round2(gross - inside(gross, fixRate)), new_total: gross });
    out.push(row);
  }
  const docs = [
    ...(d.invoices || []).filter((i) => i.status === 'open').map((i) => ({ source: 'invoice', x: i, ref: i.ref, date: i.issued_on, party: d.customers.find((y) => y.id === i.customer_id)?.full_name || '', status: i.status, taxable: num(i.taxable_amount ?? i.amount), kind: i.kind })),
    ...(d.bills || []).filter((b) => b.status === 'open').map((b) => ({ source: 'bill', x: b, ref: `${b.ref}${b.bill_no ? ` / ${b.bill_no}` : ''}`, date: b.bill_date, party: d.suppliers?.find((y) => y.id === b.supplier_id)?.name || '', status: b.status, taxable: num(b.amount), kind: b.category })),
    ...(d.expenses || []).map((e) => ({ source: 'expense', x: e, ref: `EXP ${e.category}`, date: e.spent_on, party: e.description || '', status: 'posted', taxable: num(e.amount), kind: e.category })),
  ];
  for (const k of docs) {
    const x = k.x; const amt = num(x.amount); const vat = num(x.vat); const r0 = num(x.vat_rate) || num(companyRate); const tr = x.vat_treatment || 'manual';
    const row = { source: k.source, id: x.id, ref: k.ref, doc_date: k.date, party: k.party, status: k.status, treatment: tr, vat_rate: num(x.vat_rate), net: amt, vat, total: round2(amt + vat),
      issue: null, severity: null, message: null, fix_mode: null, new_net: null, new_vat: null, new_total: null };
    if (tr === 'manual' && vat > 0 && k.kind !== 'fines' && near(vat, inside(amt, r0)) && !near(vat, amt * r0 / 100)) {
      Object.assign(row, { issue: 'vat_counted_twice', severity: 'error', message: `VAT ${vat.toFixed(2)} is the VAT inside ${amt.toFixed(2)}, but ${amt.toFixed(2)} is still entered as the amount before VAT: the total ${round2(amt + vat).toFixed(2)} counts the VAT twice (should be ${amt.toFixed(2)})`,
        fix_mode: 'inclusive', new_net: round2(amt - vat), new_vat: vat, new_total: amt });
    } else if (tr === 'manual' && vat > 0 && !near(vat, k.taxable * r0 / 100)) {
      Object.assign(row, { issue: 'vat_not_standard', severity: 'check', message: `VAT ${vat.toFixed(2)} is not ${r0}% of ${k.taxable.toFixed(2)} (that would be ${round2(k.taxable * r0 / 100).toFixed(2)})` });
    } else if (k.source === 'invoice' && ['damage', 'fuel', 'rental', 'other'].includes(k.kind) && vat === 0 && amt > 0 && tr === 'manual') {
      Object.assign(row, { issue: 'no_vat', severity: 'check', message: `No VAT on this ${k.kind} invoice. If the amount included VAT, ${inside(amt, r0).toFixed(2)} of it is VAT`,
        fix_mode: 'inclusive', new_net: round2(amt - inside(amt, r0)), new_vat: inside(amt, r0), new_total: amt });
    }
    out.push(row);
  }
  return out;
}

const inRange = (card, at) => {
  const d = new Date(at); if (isNaN(d)) return true;
  const day = d.toISOString().slice(0, 10);
  return (!card.valid_from || card.valid_from <= day) && (!card.valid_to || card.valid_to >= day);
};
// The tariff card that applies: the customer's allocated card for the car's group, else the group's standard card.
export function pickTariff(cards, vehicle, customerId, at) {
  if (!vehicle?.tariff_group_id) return null;
  const ok = (cards || []).filter((c) => c.active !== false && c.tariff_group_id === vehicle.tariff_group_id && inRange(c, at));
  return ok.find((c) => customerId && c.customer_id === customerId) || ok.find((c) => !c.customer_id) || null;
}

// Best daily rate for a period, using weekly/monthly prices when they are cheaper. A tariff card wins over the car's own prices.
export function suggestDailyRate(vehicle, startAt, endAt, card = null) {
  const src = card || vehicle;
  if (!src) return 0;
  const d = billedDays(startAt, endAt);
  const opts = [num(src.daily_rate)];
  if (d >= 7 && num(src.weekly_rate) > 0) opts.push(num(src.weekly_rate) / 7);
  if (d >= 28 && num(src.monthly_rate) > 0) opts.push(num(src.monthly_rate) / 30);
  return round2(Math.min(...opts.filter((x) => x > 0)) || 0);
}

// The price list for one booking: the tariff card (the customer's own card first, else the group's standard card),
// else the car's own rates. rate = suggested daily rate, incl = whether that price includes VAT, card = the card used.
export function listPrice(cards, vehicle, customerId, startAt, endAt) {
  if (!vehicle) return null;
  const card = pickTariff(cards, vehicle, customerId, startAt);
  return { rate: suggestDailyRate(vehicle, startAt, endAt, card), incl: (card ? card.price_includes_vat : vehicle.price_includes_vat) !== false, card };
}

export const overlaps = (aStart, aEnd, bStart, bEnd) =>
  new Date(aStart) < new Date(bEnd) && new Date(bStart) < new Date(aEnd);

export function balanceOf(rental, payments, invoices = []) {
  let paid = 0, deposit = 0, invoiced = 0;
  for (const p of payments) {
    if (p.rental_id !== rental.id || p.status === 'cancelled') continue;
    const a = num(p.amount_base ?? p.amount);
    if (p.kind === 'payment') paid += a;
    else if (p.kind === 'refund') paid -= a;
    else if (p.kind === 'deposit') deposit += a;
    else if (p.kind === 'deposit_return') deposit -= a;
  }
  for (const i of invoices) if (i.rental_id === rental.id && i.status === 'open') invoiced += num(i.amount) + num(i.vat);
  return { rental_id: rental.id, total: num(rental.total), paid: round2(paid), deposit_held: round2(deposit),
    invoiced: round2(invoiced), balance: round2(num(rental.total) + invoiced - paid) };
}

// SIPP / ACRISS vehicle codes: 4 letters (category, type, transmission/drive, fuel/air-con).
export const ACRISS = [
  { label: 'Category', options: { M: 'Mini', N: 'Mini Elite', E: 'Economy', H: 'Economy Elite', C: 'Compact', D: 'Compact Elite', I: 'Intermediate', J: 'Intermediate Elite', S: 'Standard', R: 'Standard Elite', F: 'Fullsize', G: 'Fullsize Elite', P: 'Premium', U: 'Premium Elite', L: 'Luxury', W: 'Luxury Elite', O: 'Oversize', X: 'Special' } },
  { label: 'Type', options: { B: '2-3 door', C: '2/4 door', D: '4-5 door', W: 'Wagon / estate', V: 'Passenger van', L: 'Limousine / sedan', S: 'Sport', T: 'Convertible', F: 'SUV', J: 'Open air all terrain', X: 'Special', P: 'Pick-up regular cab', Q: 'Pick-up extended cab', Z: 'Special offer car', E: 'Coupe', M: 'Monospace', R: 'Recreational vehicle', H: 'Motor home', Y: '2 wheel vehicle', N: 'Roadster', G: 'Crossover', K: 'Commercial van / truck' } },
  { label: 'Transmission / drive', options: { M: 'Manual, unspecified drive', N: 'Manual 4WD', C: 'Manual AWD', A: 'Auto, unspecified drive', B: 'Auto 4WD', D: 'Auto AWD' } },
  { label: 'Fuel / air-con', options: { R: 'Unspecified fuel, air-con', N: 'Unspecified fuel, no air-con', D: 'Diesel, air-con', Q: 'Diesel, no air-con', H: 'Hybrid, air-con', I: 'Hybrid, no air-con', E: 'Electric, air-con', C: 'Electric, no air-con', L: 'LPG/CNG, air-con', S: 'LPG/CNG, no air-con', A: 'Hydrogen, air-con', B: 'Hydrogen, no air-con', M: 'Multi fuel, air-con', F: 'Multi fuel, no air-con', V: 'Petrol, air-con', Z: 'Petrol, no air-con', U: 'Ethanol, air-con', X: 'Ethanol, no air-con' } },
];
export const describeSipp = (code) => (code && /^[A-Z]{4}$/.test(code)
  ? code.split('').map((ch, i) => ACRISS[i].options[ch] || '?').join(' · ') : '');

// Who may do what in the app. Mirrors the RLS policies in supabase/migrations/*.sql.
const SETUP = { write: ['admin', 'manager'], remove: ['admin'] };
const MATRIX = {
  vehicles:      { write: ['admin', 'manager'], remove: ['admin'] },
  customers:     { write: ['admin', 'manager', 'agent', 'staff'], remove: ['admin', 'manager'] },
  rentals:       { write: ['admin', 'manager', 'agent', 'staff'], remove: ['admin'] },
  // v3.9: changing, cancelling and deleting a payment is for the super admin only (see superAdminOnly below); v3.39: admins too.
  payments:      { write: ['admin', 'manager', 'agent', 'accountant', 'staff'], edit: [], remove: [], cancel: [] },
  fines:         { write: ['admin', 'manager', 'accountant'], remove: ['admin', 'accountant'] },
  maintenance:   { write: ['admin', 'manager', 'agent', 'staff'], remove: ['admin', 'manager'] },
  expenses:      { read: ['admin', 'manager', 'accountant'], write: ['admin', 'manager', 'accountant'], remove: ['admin', 'accountant'] },
  settings:      { write: ['admin'] },
  profiles:      { read: ['admin', 'manager'], write: ['admin'], remove: ['admin'] },
  activity:      { read: [] },   // the super admin only: see superAdmin() below
  branches: SETUP, departments: SETUP, masters: SETUP, tariff_groups: SETUP, tariff_cards: SETUP, employees: SETUP,
  suppliers:     { write: ['admin', 'manager', 'accountant'], remove: ['admin'] },
  // v3.21: company cars that are not rented out (20261215000004_operational_cars.sql). Only the admin adds or changes them.
  operational_cars: { read: ['admin', 'manager', 'accountant'], write: ['admin'], remove: ['admin'] },
  movements:     { write: ['admin', 'manager', 'agent', 'staff'], remove: ['admin'] },
  inspections:   { write: ['admin', 'manager', 'agent', 'staff'], remove: ['admin'] },   // written through check_out_in()
  damages:       { write: ['admin', 'manager', 'agent', 'staff'], remove: ['admin'] },
  invoices:      { write: ['admin', 'manager', 'accountant'], remove: ['admin', 'accountant'] },
  bills:         { read: ['admin', 'manager', 'accountant'], write: ['admin', 'manager', 'accountant'], remove: ['admin', 'accountant'] },
  vouchers:      { read: ['admin', 'manager', 'accountant'], write: ['admin', 'manager', 'accountant'], remove: ['admin', 'accountant'], approve: ['admin', 'manager'], cancel: ['admin', 'accountant'] },
  // Accounting (v3). Posting, approving, reversing and closing are also checked by the database functions.
  accounts:      { write: ['admin', 'accountant'], remove: ['admin'] },
  journals:      { read: ['admin', 'manager', 'accountant'], write: ['admin', 'manager', 'accountant'], post: ['admin', 'accountant'], approve: ['admin', 'manager'], remove: ['admin', 'accountant'] },
  gl_mappings:   { read: ['admin', 'manager', 'accountant'], write: ['admin', 'accountant'] },
  currencies:    { write: ['admin', 'accountant'], remove: ['admin'] },
  fiscal_periods: { read: ['admin', 'manager', 'agent', 'accountant'], write: ['admin', 'accountant'], reopen: ['admin'] },
  allocations:   { write: ['admin', 'manager', 'accountant'], remove: ['admin', 'manager', 'accountant'] },
  assets:        { read: ['admin', 'manager', 'accountant'], write: ['admin', 'accountant'], remove: ['admin'] },
  attachments:   { write: ['admin', 'manager', 'agent', 'accountant', 'staff'], remove: ['admin', 'accountant'] },
  team_invites:  { read: ['admin'], write: ['admin'], remove: ['admin'] },
  // Not a table: the Reports and Operational reports pages, revenue figures and statements of account.
  reports:       { read: ['admin', 'manager', 'agent', 'accountant'] },
  rental_events: {}, vehicle_replacements: {},
};
export const ROLES = ['admin', 'manager', 'agent', 'accountant', 'staff'];

// Team members (role "staff"): an admin picks a level per area for each person. They never get Reports,
// Accounting or Setup. Mirrors private.staff_areas() and the *_staff_* policies in 20261130000002_team_access.sql.
export const STAFF_AREAS = [
  { id: 'alerts', label: 'Alerts', levels: ['none', 'view'], def: 'view' },
  { id: 'rentals', label: 'Rentals', levels: ['none', 'view', 'edit'], def: 'edit', help: 'Includes the payments, invoices and fines of each agreement.' },
  { id: 'checkcard', label: 'Check-out / check-in', levels: ['none', 'view', 'edit'], def: 'edit' },
  { id: 'fleet', label: 'Fleet', levels: ['none', 'view'], def: 'view' },
  { id: 'movements', label: 'Staff & custody', levels: ['none', 'view', 'edit'], def: 'view' },
  { id: 'customers', label: 'Customers', levels: ['none', 'view', 'edit'], def: 'edit' },
  { id: 'maintenance', label: 'Garage & maintenance', levels: ['none', 'view', 'edit'], def: 'view' },
  { id: 'payments', label: 'Payments', levels: ['none', 'view', 'edit'], def: 'view' },
  { id: 'invoices', label: 'Invoices', levels: ['none', 'view'], def: 'none' },
  { id: 'fines', label: 'Fines & Salik', levels: ['none', 'view'], def: 'none' },
];
export const STAFF_DEFAULT = Object.fromEntries(STAFF_AREAS.map((a) => [a.id, a.def]));
const LEVEL = { none: 0, view: 1, edit: 2 };
export const staffLevel = (access, area) => LEVEL[access?.[area]] || 0;
// Which areas let a team member read / change a table. No entry: the role matrix alone decides.
const STAFF_TABLES = {
  customers: { write: ['customers'] },
  rentals: { write: ['rentals'] },
  payments: { read: ['payments', 'rentals'], write: ['payments'] },
  invoices: { read: ['invoices', 'rentals'] },
  fines: { read: ['fines', 'rentals'] },
  maintenance: { read: ['maintenance'], write: ['maintenance'] },
  movements: { read: ['movements'], write: ['movements'] },
  inspections: { write: ['checkcard'] },
  damages: { write: ['checkcard'] },
  allocations: { read: ['payments', 'rentals'] },
  attachments: { write: ['payments'] },
  vehicles: {},
};

// The activity log is readable by the super admin only (profiles.is_super_admin, set in the Supabase SQL Editor).
// Mirrors private.is_super_admin() in 20261201000002_audit_log.sql.
export const superAdmin = (p) => !!(p && p.active && p.role === 'admin' && p.is_super_admin);
// v3.9 (20261205000001_super_admin_edits.sql): actions only the super admin may take, whatever the role matrix says.
// v3.39 (20261221000006_admin_super_tools.sql): any admin may take them too (private.is_admin_tools()).
export const superAdminOnly = (table, action) => table === 'payments' && ['edit', 'remove', 'cancel'].includes(action);

export function can(role, table, action, access) {
  const m = MATRIX[table]; if (!role || !m) return false;
  let ok;
  if (action === 'read') ok = !m.read || m.read.includes(role);
  else if (action === 'edit') ok = (m.edit || m.write || []).includes(role);
  else ok = (m[action] || []).includes(role);
  if (!ok || role !== 'staff') return ok;
  const areas = STAFF_TABLES[table]?.[action === 'read' ? 'read' : 'write'];
  if (!areas) return true;
  const need = action === 'read' ? 1 : 2;
  return areas.some((a) => staffLevel(access, a) >= need);
}
export const ACCESS_TABLES = Object.keys(MATRIX).filter((k) => !['rental_events', 'vehicle_replacements', 'gl_mappings', 'attachments', 'team_invites', 'reports'].includes(k));

// ── Salik and Darb price per crossing (mirrors 20261211000003_toll_prices.sql) ──
export const PRICED_TOLLS = ['salik', 'darb'];
// Round to cents like Postgres round(x, 2): decimal half away from zero, without float noise (2.5 × 5% = 0.125 → 0.13).
export const cents = (v) => { const x = Number(num(v).toFixed(10)); const a = Number(`${Math.round(Number(`${Math.abs(x)}e2`))}e-2`); return x < 0 ? -a : a; };
const rateOf = (row, kind) => (row && row[`${kind}_rate`] != null && row[`${kind}_rate`] !== '' ? num(row[`${kind}_rate`]) : null);
// The price per crossing for a Salik or Darb toll and where it comes from: agreement > customer > car > company.
export function tollRate(kind, { rental, customer, vehicle, settings } = {}) {
  if (!PRICED_TOLLS.includes(kind)) return { rate: null, from: null };
  for (const [from, row] of [['agreement', rental], ['customer', customer], ['car', vehicle], ['company', settings]]) {
    const rate = rateOf(row, kind); if (rate != null) return { rate, from };
  }
  return { rate: null, from: null };
}
// What a fine or toll costs the customer before invoicing: same as private.toll_price().
export function tollPrice(f, { rental, customer, vehicle, settings } = {}) {
  const s = settings || {}; const amount = num(f.amount);
  if (!TOLL_KINDS.includes(f.kind)) return { admin_fee: cents(amount * num(s.fine_fee_pct) / 100), fee_vat: null, charge_rate: null };
  const { rate } = tollRate(f.kind, { rental, customer, vehicle, settings });
  if (rate == null) return { admin_fee: num(s.salik_fee), fee_vat: null, charge_rate: null };
  if (amount <= 0) return { admin_fee: 0, fee_vat: null, charge_rate: rate };
  const g = cents(Math.max(rate - amount, 0));
  const incl = rental?.price_includes_vat ?? vehicle?.price_includes_vat ?? s.prices_include_vat ?? true;
  if (!incl) return { admin_fee: g, fee_vat: null, charge_rate: rate };
  const vr = num(s.vat_rate); const fv = cents(g * vr / (100 + vr));
  return { admin_fee: cents(g - fv), fee_vat: fv, charge_rate: rate };
}
// Totals of one fines invoice: same as private.fines_invoice(). VAT is worked out once for the whole invoice.
export function finesInvoiceTotals(list, vatRate) {
  const r = num(vatRate);
  const cost = cents((list || []).reduce((a, f) => a + num(f.amount), 0));
  const feeTop = cents((list || []).filter((f) => f.fee_vat == null).reduce((a, f) => a + num(f.admin_fee), 0));
  const feeIn = cents((list || []).filter((f) => f.fee_vat != null).reduce((a, f) => a + num(f.admin_fee) + num(f.fee_vat), 0));
  const vx = cents(feeTop * r / 100); const vi = cents(feeIn * r / (100 + r));
  const taxable = cents(feeTop + feeIn - vi); const amount = cents(cost + taxable); const vat = cents(vx + vi);
  return { cost, fee: taxable, taxable, amount, vat, total: cents(amount + vat) };
}
// One fine on its own, VAT included (for lists; an invoice rounds its VAT once for all its fines).
export const fineCharged = (f, vatRate) => cents(num(f.amount) + num(f.admin_fee) + (f.fee_vat != null ? num(f.fee_vat) : cents(num(f.admin_fee) * num(vatRate) / 100)));
