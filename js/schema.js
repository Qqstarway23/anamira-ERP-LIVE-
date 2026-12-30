// One definition per business object: its form fields and its list columns. The generic list view
// (views/records.js) turns these into search, table, CSV export, create/edit/delete — the same way everywhere.
// Optional hooks: toForm(row) → form values, fromForm(values, row) → row to save, editFields(row), filters, extraFilters,
// pickFilters [{key, label, value(row, x) → id, name(id, x) → text or ''}] (v3.40): dropdown filters whose choices come from the records.
import { html, round2 } from './util.js';
import { plate, carName, fmtDate, fmtDateTime, money, daysUntil, byId, num } from './util.js';
import { badge, plateTag } from './ui.js';
import { t } from './i18n.js';
import { ACRISS, describeSipp, FUEL, VAT_TREATMENTS, VAT_LABEL, splitVat, fineCharged } from './rules.js';
import { S } from './store.js';
import { customerEntries, supplierEntries, employeeEntries, lastBalance } from './ledger.js';

// v3.32: year and colour too, so cars of the same model (e.g. the Nissan Sentras) can be told apart in every car picker
const carLabel = (v) => [plate(v), [carName(v), v.year].filter(Boolean).join(' '), v.color].filter(Boolean).join(' · ');
// v3.21: an operational car (company car, not rented out): "Hyundai Kona 2024 · J 55"
export const opCarLabel = (o) => (o ? [[o.make, o.model, o.year].filter(Boolean).join(' '), o.plate, o.color].filter(Boolean).join(' · ') : '');
const expiry = (d, days = 30) => {
  if (!d) return '—';
  const n = daysUntil(d);
  const cls = n < 0 ? 'red' : n <= days ? 'amber' : '';
  return html`<span class="exp ${cls}">${fmtDate(d)}</span>`;
};
export const masters = (data, kind, parent) => (data.masters || [])
  .filter((m) => m.kind === kind && m.active !== false && (parent == null || !m.parent || m.parent.toLowerCase() === String(parent).toLowerCase()))
  .sort((a, b) => a.sort - b.sort || a.value.localeCompare(b.value)).map((m) => m.value);
const nameOf = (rows, id, f = (r) => r.name) => { const r = (rows || []).find((x) => x.id === id); return r ? f(r) : ''; };
const active = (r) => r.active !== false;
const yesNo = (v) => (v === false ? badge('retired', t('Inactive')) : badge('available', t('Active')));

export const PAYMENT_METHODS = ['cash', 'card', 'bank', 'cheque'];
// Accounting pickers
export const acctLabel = (a) => (a ? `${a.code} · ${a.name}` : '');
const postable = (a) => a.active !== false && a.postable;
export const isCashAcct = (a) => postable(a) && ['cash', 'bank'].includes(a.subtype);
// v3.47: an expense can also be paid by an owner: it is credited to the owner's current account (equity)
export const isExpensePaidFrom = (a) => isCashAcct(a) || (postable(a) && a.type === 'equity' && a.subtype === 'equity');
// v3.40: the account an expense was paid from. Left empty on the form, it is the posting account of its method
// (same rule as private.gl_cash_acct).
const paidFromId = (r, x) => r.cash_account_id || (x.data.gl_mappings || []).find((m) => m.key === `cash_${r.method || 'cash'}`)?.account_id || '';
const acctName = (id, x) => acctLabel(x.data.accounts?.find((a) => a.id === id));
// Who entered a record. Only admins and managers may read other people's names (profiles_read).
const personName = (id, x) => { const p = (x.data.profiles || []).find((y) => y.id === id) || (S.me?.id === id ? S.me : null); return p ? p.full_name || p.email || '' : ''; };
const enteredBy = (r, x) => (r.created_by ? personName(r.created_by, x) || t('Another user') : '—');
const isCostAcct = (a) => postable(a) && (a.type === 'expense' || a.subtype === 'fixed_asset');

// ── VAT (v3.2) ──
const companyInclusive = () => S.settings?.prices_include_vat !== false;
// A car or tariff price: does it include VAT?
const priceVatField = { key: 'price_includes_vat', label: 'Price includes VAT', type: 'checkbox', def: companyInclusive };
export const vatBasis = (inclusive) => html`<small class="muted block">${t(inclusive === false ? '+ VAT' : 'incl. VAT')}</small>`;
// Salik / Darb price per crossing: the company price (Settings) as the hint of an empty box, and a short note under a car's price.
const companyToll = (k) => (S.settings?.[`${k}_rate`] != null ? `${t('Company price')}: ${num(S.settings[`${k}_rate`]).toFixed(2)}` : t('Real toll + admin fee'));
export const tollNote = (r) => (r.salik_rate != null || r.darb_rate != null
  ? html`<small class="muted block">${[r.salik_rate != null ? `${t('salik')} ${num(r.salik_rate).toFixed(2)}` : '', r.darb_rate != null ? `${t('darb')} ${num(r.darb_rate).toFixed(2)}` : ''].filter(Boolean).join(' · ')}</small>` : '');
const SHORT = { inclusive: 'incl. VAT', exclusive: '+ VAT', none: 'No VAT', manual: '' };
// Invoices, bills, expenses: how the amount relates to VAT. The database splits it (private.doc_vat_split).
const docVatFields = (def, min = 0) => [
  { key: 'vat_treatment', label: 'VAT', type: 'select', req: true, def, options: VAT_TREATMENTS.map((k) => [k, t(VAT_LABEL[k])]) },
  { key: 'entered_amount', label: 'Amount', type: 'money', req: true, min,
    help: '"Price includes VAT": the amount as charged, VAT is taken out of it. "VAT added on top" / "Amount and VAT typed separately": the amount before VAT.' },
  { key: 'vat', label: 'VAT', type: 'money', show: (v) => v.vat_treatment === 'manual' },
];
const docToForm = (r) => ({ ...r, vat_treatment: r.vat_treatment || 'manual', entered_amount: r.entered_amount ?? r.amount });
const docFromForm = (v) => {
  const out = { ...v };
  if (out.vat_treatment === 'manual') out.amount = out.entered_amount; else delete out.vat;
  return out;
};
// Live preview of amount before VAT, VAT and total under the form (records.js calls onFormMount).
export function vatPreview(w, row) {
  const form = w.querySelector('form'); if (!form) return;
  const box = document.createElement('div'); box.className = 'quote'; form.querySelector('.grid-form').after(box);
  const draw = () => {
    const tr = form.elements.vat_treatment?.value || 'manual'; const p = num(form.elements.entered_amount?.value);
    const rate = num(row?.vat_rate ?? S.settings?.vat_rate ?? 5);
    const s = tr === 'manual' ? { amount: round2(p), vat: round2(num(form.elements.vat?.value)) } : splitVat(p, tr, rate);
    box.innerHTML = html`<div><span>${t('Before VAT')}</span><b>${money(s.amount)}</b></div><div><span>${t('VAT')}${tr === 'manual' ? '' : ` ${tr === 'none' ? 0 : rate}%`}</span><b>${money(s.vat)}</b></div>
      <div class="big"><span>${t('Total')}</span><b>${money(round2(s.amount + s.vat))}</b></div>`.toString();
  };
  form.addEventListener('input', draw); form.addEventListener('change', draw); draw();
}
const docTotal = (r) => html`<b>${money(+r.amount + +r.vat)}</b>${+r.vat || r.vat_treatment === 'none' ? html`<small class="muted block">${+r.vat ? `${t('VAT')} ${money(r.vat)}` : ''}${SHORT[r.vat_treatment] ? ` · ${t(SHORT[r.vat_treatment])}` : ''}</small>` : ''}`;
const currencyOpts = (data) => (data.currencies || []).filter((c) => c.active !== false).map((c) => [c.code, `${c.code} · ${c.name}`]);
const fxFields = [
  { key: 'currency', label: 'Currency', type: 'select', req: true, def: () => 'AED', options: (d) => currencyOpts(d) },
  { key: 'fx_rate', label: 'Exchange rate', type: 'number', step: '0.000001', min: 0, help: 'Leave 1 to use the rate in the currency list.', def: 1, show: (v) => v.currency && v.currency !== 'AED' },
];
const hasPayable = () => S.data.suppliers.some((s) => 'payable_account_id' in s);
const cashField = (label) => ({ key: 'cash_account_id', label, type: 'ref', ref: 'accounts', refLabel: acctLabel, refFilter: isCashAcct, help: 'Leave empty to use the account set for the method.' });
const fxNote = (r) => (r.currency && r.currency !== 'AED' ? html`<small class="muted block">${r.currency} ${money(r.amount, false)} @ ${r.fx_rate}</small>` : '');
export const VOUCHER_PURPOSES = ['bill', 'advance', 'salary', 'recovery', 'reimbursement', 'refund', 'expense', 'rent', 'loan', 'asset', 'income', 'deposit', 'other'];
export const ACCOUNT_TYPES = ['asset', 'liability', 'equity', 'income', 'expense'];
export const ACCOUNT_SUBTYPES = { asset: ['cash', 'bank', 'receivable', 'current_asset', 'vat_input', 'fixed_asset', 'accumulated_depreciation', 'other'],
  liability: ['payable', 'current_liability', 'vat_output', 'long_term_liability', 'other'], equity: ['equity', 'retained_earnings', 'other'],
  income: ['income', 'other_income', 'other'], expense: ['expense', 'other'] };
export const ASSET_CATEGORIES = ['vehicle', 'furniture', 'equipment', 'computer', 'leasehold', 'other'];
const payStatus = (st) => (st ? badge(st === 'paid' ? 'paid' : st === 'part_paid' ? 'booked' : st === 'void' ? 'void' : 'open', t(st)) : '');
export const FINE_KINDS = ['salik', 'darb', 'mall_parking', 'traffic', 'parking', 'other'];
export const FINE_STATUS = ['new', 'charged', 'company', 'employee', 'unmatched', 'paid', 'disputed'];
export const MASTER_KINDS = ['make', 'model', 'engine', 'color', 'service_type', 'defect_type', 'checklist'];

// Service is due when the odometer passes the interval since the last service, or the service date is near.
export function serviceDue(v, settings, alertDays = 30) {
  if (!v || v.status === 'retired') return false;
  const interval = num(v.service_interval_km ?? settings?.service_interval_km);
  const kmDue = interval > 0 && v.last_service_km != null && num(v.odometer) >= num(v.last_service_km) + interval - 500;
  const d = daysUntil(v.next_service_date);
  return kmDue || (d != null && d <= Math.min(alertDays, 14));
}

export const RESOURCES = {
  vehicles: {
    title: 'Fleet', icon: 'car', singular: 'car', search: ['plate_number', 'plate_code', 'make', 'model', 'color', 'vin', 'sipp_code'],
    filters: { key: 'status', values: ['available', 'rented', 'nrm', 'custody', 'maintenance', 'retired'] },
    fields: [
      { key: 'plate_code', label: 'Plate code', max: 4 }, { key: 'plate_number', label: 'Plate number', req: true, max: 10 },
      { key: 'emirate', label: 'Emirate', type: 'select', req: true, def: 'Dubai', options: ['Dubai', 'Abu Dhabi', 'Sharjah', 'Ajman', 'Umm Al Quwain', 'Ras Al Khaimah', 'Fujairah'] },
      { key: 'make', label: 'Make', req: true, max: 40, list: (d) => masters(d, 'make') },
      { key: 'model', label: 'Model', req: true, max: 60, list: (d) => masters(d, 'model') },
      { key: 'year', label: 'Year', type: 'int', min: 1990, max: 2100, def: () => new Date().getFullYear() },
      { key: 'category', label: 'Category', type: 'select', req: true, def: 'sedan', options: ['economy', 'sedan', 'suv', 'sports', 'luxury', 'van'] },
      { key: 'color', label: 'Color', max: 30, list: (d) => masters(d, 'color') },
      { key: 'vin', label: 'Chassis no. (VIN)', max: 30 },
      { key: 'engine_capacity', label: 'Engine capacity', max: 20, list: (d) => masters(d, 'engine') },
      { key: 'transmission', label: 'Transmission', type: 'select', req: true, def: 'automatic', options: ['automatic', 'manual'] },
      { key: 'fuel_type', label: 'Fuel type', type: 'select', req: true, def: 'petrol', options: ['petrol', 'diesel', 'hybrid', 'electric'] },
      ...ACRISS.map((a, i) => ({ key: `sipp_${i}`, label: `SIPP · ${a.label}`, type: 'select', options: Object.entries(a.options).map(([k, v]) => [k, `${k} · ${v}`]) })),
      { key: 'branch_id', label: 'Branch', type: 'ref', ref: 'branches', refLabel: (b) => b.name, refFilter: active },
      { key: 'tariff_group_id', label: 'Tariff group', type: 'ref', ref: 'tariff_groups', refLabel: (g) => g.name, refFilter: active },
      { key: 'daily_rate', label: 'Daily rate', type: 'money', help: 'Leave empty if the price is not decided yet.' }, { key: 'weekly_rate', label: 'Weekly rate', type: 'money' },
      { key: 'monthly_rate', label: 'Monthly rate', type: 'money' }, priceVatField,
      { key: 'salik_rate', label: 'Salik price per crossing', type: 'money', blank: true, max: 1000, placeholder: () => companyToll('salik'),
        help: 'What the customer pays for each Salik crossing in this car, on the same VAT basis as the car price. Empty = the company price (Settings). A customer or an agreement can have its own price.' },
      { key: 'darb_rate', label: 'Darb price per crossing', type: 'money', blank: true, max: 1000, placeholder: () => companyToll('darb'),
        help: 'Same for Darb (Abu Dhabi tolls).' },
      { key: 'odometer', label: 'Odometer', type: 'int', def: 0 },
      { key: 'insurance_expiry', label: 'Insurance expiry', type: 'date' }, { key: 'registration_expiry', label: 'Registration expiry', type: 'date' },
      { key: 'service_interval_km', label: 'Service every (km)', type: 'int', max: 100000, help: 'Empty = the default from Settings.' },
      { key: 'last_service_km', label: 'Last service at (km)', type: 'int' }, { key: 'next_service_date', label: 'Next service date', type: 'date' },
      { key: 'status', label: 'Status', type: 'select', req: true, def: 'available', options: ['available', 'maintenance'],
        help: 'Pick Maintenance to take the car off the road (it cannot be rented until set back to Available). Rented, staff use and custody are set automatically; a garage job also sets Maintenance. To remove a car for good, use De-fleet.' },
      { key: 'notes', label: 'Notes', type: 'textarea', span: true },
    ],
    toForm: (r) => ({ ...r, ...Object.fromEntries([0, 1, 2, 3].map((i) => [`sipp_${i}`, (r.sipp_code || '')[i] || ''])) }),
    fromForm: (v) => {
      const parts = [0, 1, 2, 3].map((i) => v[`sipp_${i}`] || '');
      const out = { ...v }; [0, 1, 2, 3].forEach((i) => delete out[`sipp_${i}`]);
      if (parts.some(Boolean) && !parts.every(Boolean)) throw new Error('Pick all four SIPP letters, or none.');
      out.sipp_code = parts.join('');
      return out;
    },
    columns: [
      { label: 'Plate', cell: (r) => plateTag(r), csv: plate },
      { label: 'Car', cell: (r) => html`<b>${carName(r)}</b><small class="muted block">${r.year || ''} · ${t(r.category)}${r.sipp_code ? html` · <span class="mono" title="${describeSipp(r.sipp_code)}">${r.sipp_code}</span>` : ''}</small>`, csv: carName },
      { label: 'Branch', cell: (r, x) => nameOf(x.data.branches, r.branch_id) || '—', csv: (r, x) => nameOf(x.data.branches, r.branch_id) },
      { label: 'Daily rate', cell: (r) => html`${+r.daily_rate > 0 ? html`${money(r.daily_rate)}${vatBasis(r.price_includes_vat)}` : html`<span class="muted">${t('Price not set')}</span>`}${tollNote(r)}`, cls: 'num', key: 'daily_rate' },
      { label: 'Odometer', cell: (r, x) => html`${(+r.odometer || 0).toLocaleString()} km${serviceDue(r, x.settings) ? html`<small class="block">${badge('maintenance', t('Service due'))}</small>` : ''}`, cls: 'num', key: 'odometer' },
      { label: 'Insurance expiry', cell: (r) => expiry(r.insurance_expiry), key: 'insurance_expiry' },
      { label: 'Registration expiry', cell: (r) => expiry(r.registration_expiry), key: 'registration_expiry' },
      { label: 'Status', cell: (r) => badge(r.status), key: 'status' },
    ],
    // When editing, keep the automatic statuses selectable so the form does not silently change them.
    editFields: (row) => RESOURCES.vehicles.fields.map((f) => (f.key === 'status' && !['available', 'maintenance'].includes(row.status)
      ? { ...f, options: [row.status] } : f)),
  },

  customers: {
    title: 'Customers', icon: 'users', singular: 'customer',
    search: ['code', 'full_name', 'phone', 'email', 'id_number', 'passport_number', 'license_number', 'trn', 'nationality', 'contact_person'],
    filters: { key: 'account_type', values: ['cash', 'credit'] },
    fields: [
      { key: 'full_name', label: 'Full name', req: true, max: 120 },
      { key: 'code', label: 'Customer code', max: 20, help: 'Leave empty to number it automatically.' },
      { key: 'kind', label: 'Type', type: 'select', req: true, def: 'individual', options: ['individual', 'company'] },
      { key: 'account_type', label: 'Account', type: 'select', req: true, def: 'cash', options: [['cash', 'Walk-in (cash)'], ['credit', 'Corporate (credit)']] },
      { key: 'credit_limit', label: 'Credit limit', type: 'money', show: (v) => v.account_type === 'credit' },
      { key: 'contact_person', label: 'Contact person', max: 120, show: (v) => v.kind === 'company' },
      { key: 'trn', label: 'TRN', max: 20, show: (v) => v.kind === 'company' },
      { key: 'phone', label: 'Phone', type: 'tel', max: 30 }, { key: 'email', label: 'Email', type: 'email', max: 120 },
      { key: 'nationality', label: 'Nationality', max: 40 }, { key: 'date_of_birth', label: 'Date of birth', type: 'date' },
      { key: 'id_number', label: 'Emirates ID / ID no.', max: 40 }, { key: 'id_expiry', label: 'ID expiry', type: 'date' },
      { key: 'passport_number', label: 'Passport no.', max: 40 }, { key: 'passport_expiry', label: 'Passport expiry', type: 'date' },
      { key: 'license_number', label: 'Licence no.', max: 40 }, { key: 'license_expiry', label: 'Licence expiry', type: 'date' },
      { key: 'address', label: 'Address', max: 200, span: true },
      { key: 'salik_rate', label: 'Salik price per crossing (this customer)', type: 'money', blank: true, max: 1000,
        help: 'Only if this customer has a special price: it is used instead of the car price on every car. Empty = the car price.' },
      { key: 'darb_rate', label: 'Darb price per crossing (this customer)', type: 'money', blank: true, max: 1000 },
      { key: 'blacklisted', label: 'Blacklisted', type: 'checkbox', span: true },
      { key: 'notes', label: 'Notes', type: 'textarea', span: true },
    ],
    fromForm: (v) => { const out = { ...v }; if (!out.code) delete out.code; return out; },
    columns: [
      { label: 'Code', cell: (r) => html`<span class="mono">${r.code || '—'}</span>`, key: 'code' },
      { label: 'Customer', cell: (r) => html`<b>${r.full_name}</b> ${r.blacklisted ? badge('disputed', t('Blacklisted')) : ''}<small class="muted block">${t(r.kind)}${r.nationality ? ' · ' + r.nationality : ''}</small>`, csv: (r) => r.full_name },
      { label: 'Phone', cell: (r) => r.phone || '—', key: 'phone' },
      { label: 'ID / Passport no.', cell: (r) => html`${r.id_number || '—'}<small class="muted block">${r.passport_number || ''}</small>`, csv: (r) => [r.id_number, r.passport_number].filter(Boolean).join(' / ') },
      { label: 'Licence expiry', cell: (r) => expiry(r.license_expiry), key: 'license_expiry' },
      { label: 'Account', cell: (r) => html`${badge(r.account_type || 'cash', t(r.account_type === 'credit' ? 'Credit' : 'Cash'))}${r.account_type === 'credit' && +r.credit_limit ? html`<small class="muted block">${t('Limit')} ${money(r.credit_limit)}</small>` : ''}`, key: 'account_type' },
      { label: 'Balance', cell: (r, x) => { const b = x.custBalance?.(r.id) ?? 0; return html`<b class="${b > 0.009 ? 'neg' : b < -0.009 ? 'pos' : ''}">${money(b)}</b>`; }, cls: 'num', csv: (r, x) => x.custBalance?.(r.id) },
    ],
  },

  payments: {
    title: 'Payments', icon: 'wallet', singular: 'payment', permEdit: 'edit',
    search: ['ref', 'note', (r, x) => x.customers[r.customer_id]?.full_name, (r, x) => x.rentals[r.rental_id]?.ref],
    filters: { key: 'kind', values: ['payment', 'advance', 'deposit', 'refund', 'deposit_return'] },
    extraFilters: { key: 'status', label: 'Status', values: ['posted', 'cancelled'] },
    canEditRow: (r) => r.status !== 'cancelled',
    fields: [
      { key: 'rental_id', label: 'Rental', type: 'ref', ref: 'rentals', refLabel: (r) => `${r.ref} · ${t(r.status)}`, refFilter: (r) => r.status !== 'cancelled' },
      { key: 'customer_id', label: 'Customer', type: 'ref', ref: 'customers', req: true, refLabel: (c) => `${c.code ? c.code + ' · ' : ''}${c.full_name}`, help: 'Filled from the rental when one is picked.' },
      { key: 'kind', label: 'Kind', type: 'select', req: true, def: 'payment', options: [['payment', t('payment')], ['advance', `${t('advance')} · ${t('money before an invoice')}`], ['deposit', t('deposit')], ['refund', t('refund')], ['deposit_return', t('deposit_return')]] },
      { key: 'method', label: 'Method', type: 'select', req: true, def: 'cash', options: PAYMENT_METHODS },
      { key: 'amount', label: 'Amount', type: 'money', req: true, min: 0.01 },
      ...fxFields,
      { key: 'paid_at', label: 'Date', type: 'datetime', req: true, def: () => new Date().toISOString() },
      cashField('Received into / paid from'),
      { key: 'reference', label: 'Cheque / transfer / card ref.', max: 60 },
      { key: 'note', label: 'Notes', type: 'textarea', span: true },
    ],
    columns: [
      { label: 'Reference', cell: (r) => html`<b class="mono">${r.ref}</b>`, key: 'ref' },
      { label: 'Date', cell: (r) => fmtDateTime(r.paid_at), key: 'paid_at' },
      { label: 'Customer', cell: (r, x) => x.customers[r.customer_id]?.full_name || '—', csv: (r, x) => x.customers[r.customer_id]?.full_name },
      { label: 'Rental', cell: (r, x) => (r.rental_id ? html`<a href="#/rentals?open=${r.rental_id}" class="mono">${x.rentals[r.rental_id]?.ref || ''}</a>` : '—'), csv: (r, x) => x.rentals[r.rental_id]?.ref },
      { label: 'Kind', cell: (r) => badge(r.kind), key: 'kind' },
      { label: 'Method', cell: (r) => t(r.method), key: 'method' },
      { label: 'Amount', cell: (r) => html`<b class="${['refund', 'deposit_return'].includes(r.kind) ? 'neg' : ''} ${r.status === 'cancelled' ? 'strike' : ''}">${money(r.amount_base ?? r.amount)}</b>${fxNote(r)}`, cls: 'num', csv: (r) => r.amount_base ?? r.amount },
      { label: 'Status', cell: (r) => (r.status === 'cancelled' ? html`${badge('cancelled')}<small class="muted block">${r.cancel_reason}</small>` : badge('posted', t('posted'))), key: 'status' },
    ],
  },

  fines: {
    title: 'Fines & tolls', icon: 'siren', singular: 'fine',
    search: ['reference', 'plate_number', 'location', 'source', 'description', (r, x) => x.customers[r.customer_id]?.full_name, (r, x) => nameOf(x.data.employees, r.employee_id, (e) => e.full_name)],
    filters: { key: 'status', values: FINE_STATUS },
    extraFilters: { key: 'kind', values: FINE_KINDS },
    fields: [
      { key: 'kind', label: 'Kind', type: 'select', req: true, def: 'salik', options: FINE_KINDS },
      { key: 'source', label: 'Authority', max: 60 },
      { key: 'reference', label: 'Reference', max: 60 },
      { key: 'plate_code', label: 'Plate code', max: 4 }, { key: 'plate_number', label: 'Plate number', req: true, max: 10 },
      { key: 'occurred_at', label: 'Occurred', type: 'datetime', req: true }, { key: 'location', label: 'Location', max: 120 },
      { key: 'description', label: 'Description', max: 300 }, { key: 'black_points', label: 'Black points', type: 'int', max: 24, def: 0 },
      { key: 'amount', label: 'Amount', type: 'money', req: true }, { key: 'admin_fee', label: 'Admin fee', type: 'money', help: 'Set by the price per crossing or Settings when matched. A fee typed here stays as typed, with VAT added on top.' },
      { key: 'status', label: 'Status', type: 'select', req: true, def: 'new', options: FINE_STATUS },
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', refLabel: (e) => `${e.code} · ${e.full_name}`, show: (v) => v.status === 'employee' },
    ],
    columns: [
      { label: 'Occurred', cell: (r) => fmtDateTime(r.occurred_at), key: 'occurred_at' },
      { label: 'Kind', cell: (r) => html`<b>${t(r.kind)}</b>${r.source ? html` <small class="muted">${r.source}</small>` : ''}<small class="muted block mono">${r.reference}</small>${r.description || r.location ? html`<small class="muted block">${[r.description, r.location].filter(Boolean).join(' · ')}</small>` : ''}`, csv: (r) => [r.kind, r.source, r.reference, r.description, r.location].filter(Boolean).join(' | ') },
      { label: 'Plate', cell: (r) => plateTag(r), csv: plate },
      { label: 'Charged to', cell: (r, x) => (r.customer_id ? html`${x.customers[r.customer_id]?.full_name}<small class="muted block mono">${fineRentalRef(r, x)}</small>`
        : r.employee_id ? html`${nameOf(x.data.employees, r.employee_id, (e) => e.full_name)}<small class="muted block">${t('Staff use')}</small>` : '—'),
      csv: (r, x) => x.customers[r.customer_id]?.full_name || nameOf(x.data.employees, r.employee_id, (e) => e.full_name) },
      { label: 'Amount', cell: (r) => html`${money(r.amount)}${+r.admin_fee ? html`<small class="muted block">+ ${money(r.admin_fee)}</small>` : ''}${r.charge_rate != null ? html`<small class="muted block">${t(r.kind)} ${money(r.charge_rate)} ${t('per crossing')}</small>` : ''}${r.status === 'charged' ? html`<small class="block"><b>${money(fineCharged(r, S.settings?.vat_rate))}</b> ${t('incl. VAT')}</small>` : ''}`, cls: 'num', key: 'amount', csv: (r) => r.amount },
      { label: 'Admin fee', cell: () => '', csvOnly: true, csv: (r) => num(r.admin_fee) },
      { label: 'Price per crossing', cell: () => '', csvOnly: true, csv: (r) => (r.charge_rate != null ? num(r.charge_rate) : '') },
      { label: 'Charged incl. VAT', cell: () => '', csvOnly: true, csv: (r) => (r.status === 'charged' ? fineCharged(r, S.settings?.vat_rate) : '') },
      { label: 'Status', cell: (r, x) => html`${badge(r.status)}${r.invoice_id ? html`<small class="muted block mono">${nameOf(x.data.invoices, r.invoice_id, (i) => i.ref)}</small>` : ''}${r.reconciled_at ? html`<small class="muted block">${t('Reconciled')}</small>` : ''}`, key: 'status' },
    ],
  },

  maintenance: {
    title: 'Garage & maintenance', icon: 'wrench', singular: 'job',
    search: ['description', 'vendor', 'job_type', (r, x) => plate(x.vehicles[r.vehicle_id]), (r, x) => carName(x.vehicles[r.vehicle_id]), (r, x) => nameOf(x.data.suppliers, r.supplier_id)],
    filters: { key: 'status', values: ['open', 'done'] },
    extraFilters: { key: 'kind', values: ['service', 'repair', 'tyres', 'accident', 'inspection', 'other'] },
    fields: [
      { key: 'vehicle_id', label: 'Car', type: 'ref', ref: 'vehicles', req: true, refLabel: carLabel, refFilter: (v) => v.status !== 'retired' },
      { key: 'kind', label: 'Kind', type: 'select', req: true, def: 'service', options: ['service', 'repair', 'tyres', 'accident', 'inspection', 'other'] },
      { key: 'job_type', label: 'Service / defect type', max: 80, list: (d) => [...masters(d, 'service_type'), ...masters(d, 'defect_type')] },
      { key: 'description', label: 'Description', max: 300, span: true },
      { key: 'supplier_id', label: 'Garage', type: 'ref', ref: 'suppliers', refLabel: (s) => s.name, refFilter: active },
      { key: 'vendor', label: 'Vendor (free text)', max: 80 },
      { key: 'employee_id', label: 'Driver who took it', type: 'ref', ref: 'employees', refLabel: (e) => e.full_name, refFilter: active },
      { key: 'cost', label: 'Cost', type: 'money' }, { key: 'odometer', label: 'Odometer', type: 'int' },
      { key: 'opened_on', label: 'Opened', type: 'date', req: true, def: () => new Date().toISOString() },
      { key: 'expected_on', label: 'Expected back', type: 'date' },
      { key: 'status', label: 'Status', type: 'select', req: true, def: 'open', options: ['open', 'done'] },
    ],
    columns: [
      { label: 'Opened', cell: (r) => html`${fmtDate(r.opened_on)}${r.closed_on ? html`<small class="muted block">→ ${fmtDate(r.closed_on)}</small>` : r.expected_on ? html`<small class="muted block">${t('Expected back')} ${fmtDate(r.expected_on)}</small>` : ''}`, key: 'opened_on' },
      { label: 'Car', cell: (r, x) => html`${plateTag(x.vehicles[r.vehicle_id])} <small class="muted">${carName(x.vehicles[r.vehicle_id])}</small>`, csv: (r, x) => carLabel(x.vehicles[r.vehicle_id]) },
      { label: 'Kind', cell: (r) => html`<b>${t(r.kind)}</b>${r.job_type ? html` <small class="muted">${r.job_type}</small>` : ''}<small class="muted block">${r.description}</small>`, key: 'kind' },
      { label: 'Garage', cell: (r, x) => nameOf(x.data.suppliers, r.supplier_id) || r.vendor || '—', csv: (r, x) => nameOf(x.data.suppliers, r.supplier_id) || r.vendor },
      { label: 'Cost', cell: (r) => money(r.cost), cls: 'num', key: 'cost' },
      { label: 'Status', cell: (r) => badge(r.status), key: 'status' },
    ],
  },

  expenses: {
    // v3.16: no category in the form. The expense account says what the money was spent on, and the database fills in
    // the category from it (20261214000001_expenses_journal_edit.sql). Every picker can be typed in, dates are DD-MM-YYYY.
    title: 'Expenses', icon: 'receipt', singular: 'expense', formOpts: { search: true, dmy: true },
    search: ['description', 'category', 'invoice_no', (r, x) => nameOf(x.data.suppliers, r.supplier_id), (r, x) => acctLabel(x.data.accounts?.find((a) => a.id === r.account_id)),
      (r, x) => (r.vehicle_id ? carLabel(x.vehicles[r.vehicle_id]) : r.operational_car_id ? opCarLabel(x.data.operational_cars?.find((o) => o.id === r.operational_car_id)) : r.car_text || ''),
      (r, x) => personName(r.created_by, x), (r, x) => acctName(paidFromId(r, x), x)],
    pickFilters: [{ key: 'by', label: 'Entered by', value: (r) => r.created_by || '', name: personName },
      { key: 'from', label: 'Paid from', value: paidFromId, name: acctName }],
    filters: { key: 'category', values: ['fuel', 'salary', 'rent', 'utilities', 'insurance', 'registration', 'marketing', 'office', 'other'] },
    fields: [
      { key: 'spent_on', label: 'Date', type: 'date', req: true, def: () => new Date().toISOString() },
      { key: 'supplier_id', label: 'Supplier', type: 'ref', ref: 'suppliers', refLabel: (s) => `${s.code} · ${s.name}`, refFilter: active },
      { key: 'invoice_no', label: 'Invoice no.', max: 60, help: 'The number on the supplier\'s invoice or receipt.' },
      { key: 'account_id', label: 'Expense account', type: 'ref', ref: 'accounts', req: true, refLabel: acctLabel, refFilter: isCostAcct, help: 'What the money was spent on, for example 5200 · Fuel.' },
      { key: 'description', label: 'Description', max: 300, span: true },
      ...docVatFields(() => (companyInclusive() ? 'inclusive' : 'exclusive'), 0.01),
      { key: 'method', label: 'Method', type: 'select', req: true, def: 'cash', options: PAYMENT_METHODS },
      { key: 'vehicle_id', label: 'Car', type: 'ref', ref: 'vehicles', refLabel: carLabel, help: 'Type the plate, make or model to find the car.' },
      // v3.16: admin and super admin only (expensesPage drops it for others; the database checks it too)
      { key: 'car_text', label: 'Car not in the list (typed by hand)', max: 80, show: (v) => !v.vehicle_id, placeholder: 'e.g. Nissan Patrol · Dubai A 12345' },
      // v3.21: a company car that is not rented out (expensesPage turns the car fields into Rental car / Operational car / New car)
      { key: 'operational_car_id', label: 'Operational car', type: 'ref', ref: 'operational_cars', refLabel: opCarLabel, refFilter: active,
        show: (v) => !v.vehicle_id, help: 'Company cars that are not rented out, for example the Hyundai Kona or the KIA K8.' },
      { ...cashField('Paid from'), refFilter: isExpensePaidFrom,
        help: "Cash, bank or an owner's current account (for example Current Account Okto). Leave empty to use the account set for the method." },
    ],
    // An expense saved before v3.16 may have no account: it keeps posting to the account of its category until one is picked.
    editFields: (row) => RESOURCES.expenses.fields.map((f) => (f.key === 'account_id' && !row.account_id
      ? { ...f, req: false, help: `${t('Empty: posts to the account for its category')} (${t(row.category)}).` } : f)),
    toForm: docToForm, fromForm: docFromForm, onFormMount: vatPreview,
    columns: [
      { label: 'Date', cell: (r) => fmtDate(r.spent_on), key: 'spent_on' },
      { label: 'Expense', cell: (r, x) => { const a = x.data.accounts?.find((y) => y.id === r.account_id);
        return html`<b>${a ? a.name : t(r.category)}</b><small class="muted block">${r.description}</small>`; },
      csv: (r, x) => { const a = x.data.accounts?.find((y) => y.id === r.account_id); return a ? acctLabel(a) : r.category; } },
      { label: 'Supplier', cell: (r, x) => html`${nameOf(x.data.suppliers, r.supplier_id) || '—'}${r.invoice_no ? html`<small class="muted block mono">${r.invoice_no}</small>` : ''}`,
        csv: (r, x) => nameOf(x.data.suppliers, r.supplier_id) },
      { label: 'Invoice no.', csvOnly: true, csv: (r) => r.invoice_no },
      { label: 'Category', csvOnly: true, csv: (r) => r.category },
      { label: 'Car', cell: (r, x) => { const o = r.operational_car_id && x.data.operational_cars?.find((y) => y.id === r.operational_car_id);
        return r.vehicle_id ? plateTag(x.vehicles[r.vehicle_id]) : o ? html`${opCarLabel(o)}<small class="muted block">${t('operational car')}</small>`
          : r.car_text ? html`${r.car_text}<small class="muted block">${t('typed by hand')}</small>` : '—'; },
        csv: (r, x) => (r.vehicle_id ? plate(x.vehicles[r.vehicle_id]) : r.operational_car_id ? opCarLabel(x.data.operational_cars?.find((o) => o.id === r.operational_car_id)) : r.car_text || '') },
      { label: 'Method', cell: (r) => t(r.method), key: 'method' },
      { label: 'Paid from', cell: (r, x) => acctName(paidFromId(r, x), x) || '—', csv: (r, x) => acctName(paidFromId(r, x), x) },
      { label: 'Entered by', cell: enteredBy, csv: (r, x) => (r.created_by ? enteredBy(r, x) : '') },
      { label: 'Amount', cell: docTotal, cls: 'num', csv: (r) => +r.amount + +r.vat },
    ],
  },

  // v3.21: company cars that are not rented out. Never part of the fleet, rentals or dashboards; picked on expenses.
  operational_cars: {
    title: 'Operational cars', icon: 'car', singular: 'operational car', search: ['make', 'model', 'plate', 'color', 'notes', (r) => String(r.year || '')],
    fields: [
      { key: 'make', label: 'Make', req: true, max: 40, placeholder: 'e.g. Hyundai' },
      { key: 'model', label: 'Model', req: true, max: 40, placeholder: 'e.g. Kona' },
      { key: 'year', label: 'Year', type: 'int', min: 1980, max: 2100 },
      { key: 'plate', label: 'Plate', max: 30, placeholder: 'e.g. Dubai J 12345' },
      { key: 'color', label: 'Colour', max: 30 },
      { key: 'active', label: 'Active', type: 'checkbox', def: true },
      { key: 'notes', label: 'Notes', max: 300, span: true },
    ],
    columns: [
      { label: 'Car', cell: (r) => html`<b>${[r.make, r.model, r.year].filter(Boolean).join(' ')}</b>${r.notes ? html`<small class="muted block">${r.notes}</small>` : ''}`, csv: (r) => [r.make, r.model, r.year].filter(Boolean).join(' ') },
      { label: 'Plate', cell: (r) => (r.plate ? html`<span class="mono">${r.plate}</span>` : '—'), key: 'plate' },
      { label: 'Colour', cell: (r) => r.color || '—', key: 'color' },
      { label: 'Expenses', cell: (r, x) => x.data.expenses.filter((e) => e.operational_car_id === r.id).length, cls: 'num',
        csv: (r, x) => x.data.expenses.filter((e) => e.operational_car_id === r.id).length },
      { label: 'Spent', cell: (r, x) => money(x.data.expenses.filter((e) => e.operational_car_id === r.id).reduce((a, e) => a + num(e.amount) + num(e.vat), 0)), cls: 'num',
        csv: (r, x) => x.data.expenses.filter((e) => e.operational_car_id === r.id).reduce((a, e) => a + num(e.amount) + num(e.vat), 0) },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },

  // ── Setup ──────────────────────────────────────────────────────────────────
  branches: {
    title: 'Branches', icon: 'map-pin', singular: 'branch', search: ['code', 'name', 'address', 'phone'],
    fields: [
      { key: 'code', label: 'Code', req: true, max: 12 }, { key: 'name', label: 'Name', req: true, max: 80 },
      { key: 'phone', label: 'Phone', type: 'tel', max: 30 }, { key: 'address', label: 'Address', max: 200 },
      { key: 'active', label: 'Active', type: 'checkbox', def: true },
    ],
    columns: [
      { label: 'Code', cell: (r) => html`<b class="mono">${r.code}</b>`, key: 'code' }, { label: 'Name', cell: (r) => r.name, key: 'name' },
      { label: 'Address', cell: (r) => r.address || '—', key: 'address' }, { label: 'Phone', cell: (r) => r.phone || '—', key: 'phone' },
      { label: 'Cars here', cell: (r, x) => x.data.vehicles.filter((v) => v.branch_id === r.id && v.status !== 'retired').length, cls: 'num' },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },
  departments: {
    title: 'Departments', icon: 'building', singular: 'department', search: ['name'],
    fields: [{ key: 'name', label: 'Name', req: true, max: 80 }, { key: 'active', label: 'Active', type: 'checkbox', def: true }],
    columns: [
      { label: 'Name', cell: (r) => html`<b>${r.name}</b>`, key: 'name' },
      { label: 'Employees', cell: (r, x) => x.data.employees.filter((e) => e.department_id === r.id).length, cls: 'num' },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },
  masters: {
    title: 'Masters', icon: 'list', singular: 'value', search: ['value', 'parent', 'kind'],
    filters: { key: 'kind', values: MASTER_KINDS },
    fields: [
      { key: 'kind', label: 'List', type: 'select', req: true, def: 'make', options: MASTER_KINDS },
      { key: 'value', label: 'Value', req: true, max: 80 },
      { key: 'parent', label: 'Make', max: 80, list: (d) => masters(d, 'make'), show: (v) => v.kind === 'model', help: 'Which make this model belongs to.' },
      { key: 'sort', label: 'Order', type: 'int', def: 0 },
      { key: 'active', label: 'Active', type: 'checkbox', def: true },
    ],
    fromForm: (v) => ({ ...v, parent: v.kind === 'model' ? (v.parent || '') : '' }),
    columns: [
      { label: 'List', cell: (r) => badge('booked', t(r.kind)), key: 'kind' },
      { label: 'Value', cell: (r) => html`<b>${r.value}</b>${r.parent ? html` <small class="muted">${r.parent}</small>` : ''}`, key: 'value' },
      { label: 'Order', cell: (r) => r.sort, cls: 'num', key: 'sort' },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },

  // ── Accounts ───────────────────────────────────────────────────────────────
  suppliers: {
    title: 'Suppliers', icon: 'truck', singular: 'supplier', search: ['code', 'name', 'contact_person', 'phone', 'email', 'trn'],
    filters: { key: 'category', values: ['garage', 'parts', 'tyres', 'insurance', 'leasing', 'fuel', 'registration', 'other'] },
    fields: [
      { key: 'name', label: 'Name', req: true, max: 120 }, { key: 'code', label: 'Supplier code', max: 20, help: 'Leave empty to number it automatically.' },
      { key: 'category', label: 'Category', type: 'select', req: true, def: 'garage', options: ['garage', 'parts', 'tyres', 'insurance', 'leasing', 'fuel', 'registration', 'other'] },
      { key: 'contact_person', label: 'Contact person', max: 120 }, { key: 'phone', label: 'Phone', type: 'tel', max: 30 },
      { key: 'email', label: 'Email', type: 'email', max: 120 }, { key: 'trn', label: 'TRN', max: 20 },
      { key: 'address', label: 'Address', max: 200 }, { key: 'active', label: 'Active', type: 'checkbox', def: true },
      // v3.48: shown once the database has the column (20261230000005_supplier_payable_account.sql)
      { key: 'payable_account_id', label: 'Payable account', type: 'ref', ref: 'accounts', refLabel: acctLabel, refFilter: (x) => postable(x) && x.type === 'liability' && x.subtype !== 'vat_output', show: hasPayable,
        help: 'Leave empty to use the usual supplier payables account. A change moves the bills and payments already entered too.' },
      { key: 'notes', label: 'Notes', type: 'textarea', span: true },
    ],
    fromForm: (v) => { const out = { ...v }; if (!out.code) delete out.code; if (!hasPayable()) delete out.payable_account_id; return out; },
    columns: [
      { label: 'Code', cell: (r) => html`<span class="mono">${r.code}</span>`, key: 'code' },
      { label: 'Name', cell: (r) => html`<b>${r.name}</b><small class="muted block">${t(r.category)}${r.contact_person ? ' · ' + r.contact_person : ''}</small>`, key: 'name' },
      { label: 'Phone', cell: (r) => r.phone || '—', key: 'phone' },
      { label: 'Payable', cell: (r, x) => (x.supBalance ? money(x.supBalance(r.id)) : '—'), cls: 'num', csv: (r, x) => x.supBalance?.(r.id) },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },
  employees: {
    title: 'Employees', icon: 'id-card', singular: 'employee',
    search: ['code', 'full_name', 'designation', 'phone', 'email', 'emirates_id', 'passport_number', 'license_number', (r, x) => nameOf(x.data.departments, r.department_id)],
    fields: [
      { key: 'full_name', label: 'Full name', req: true, max: 120 }, { key: 'code', label: 'Employee code', max: 20, help: 'Leave empty to number it automatically.' },
      { key: 'designation', label: 'Designation', max: 80 },
      { key: 'department_id', label: 'Department', type: 'ref', ref: 'departments', refLabel: (d) => d.name, refFilter: active },
      { key: 'branch_id', label: 'Branch', type: 'ref', ref: 'branches', refLabel: (b) => b.name, refFilter: active },
      { key: 'phone', label: 'Phone', type: 'tel', max: 30 }, { key: 'email', label: 'Email', type: 'email', max: 120 },
      { key: 'emirates_id', label: 'Emirates ID', max: 40 }, { key: 'passport_number', label: 'Passport no.', max: 40 },
      { key: 'license_number', label: 'Licence no.', max: 40 }, { key: 'license_expiry', label: 'Licence expiry', type: 'date' },
      { key: 'joined_on', label: 'Joined on', type: 'date' }, { key: 'active', label: 'Active', type: 'checkbox', def: true },
      { key: 'notes', label: 'Notes', type: 'textarea', span: true },
    ],
    fromForm: (v) => { const out = { ...v }; if (!out.code) delete out.code; return out; },
    columns: [
      { label: 'Code', cell: (r) => html`<span class="mono">${r.code}</span>`, key: 'code' },
      { label: 'Employee', cell: (r, x) => html`<b>${r.full_name}</b><small class="muted block">${[r.designation, nameOf(x.data.departments, r.department_id)].filter(Boolean).join(' · ')}</small>`, csv: (r) => r.full_name },
      { label: 'Phone', cell: (r) => r.phone || '—', key: 'phone' },
      { label: 'Licence expiry', cell: (r) => expiry(r.license_expiry), key: 'license_expiry' },
      { label: 'Balance', cell: (r, x) => (x.empBalance ? money(x.empBalance(r.id)) : '—'), cls: 'num', csv: (r, x) => x.empBalance?.(r.id) },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },

  // ── Tariffs ────────────────────────────────────────────────────────────────
  tariff_groups: {
    title: 'Tariff groups', icon: 'layers', singular: 'group', search: ['name', 'description'],
    fields: [{ key: 'name', label: 'Name', req: true, max: 80 }, { key: 'description', label: 'Description', max: 300, span: true },
      { key: 'active', label: 'Active', type: 'checkbox', def: true }],
    columns: [
      { label: 'Name', cell: (r) => html`<b>${r.name}</b><small class="muted block">${r.description}</small>`, key: 'name' },
      { label: 'Cars', cell: (r, x) => x.data.vehicles.filter((v) => v.tariff_group_id === r.id && v.status !== 'retired').length, cls: 'num' },
      { label: 'Tariff cards', cell: (r, x) => x.data.tariff_cards.filter((c) => c.tariff_group_id === r.id).length, cls: 'num' },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },
  tariff_cards: {
    title: 'Tariff cards', icon: 'tag', singular: 'card', search: ['name', 'notes', (r, x) => nameOf(x.data.tariff_groups, r.tariff_group_id), (r, x) => x.customers[r.customer_id]?.full_name],
    fields: [
      { key: 'name', label: 'Name', req: true, max: 80 },
      { key: 'tariff_group_id', label: 'Tariff group', type: 'ref', ref: 'tariff_groups', req: true, refLabel: (g) => g.name, refFilter: active },
      { key: 'customer_id', label: 'Allocated to customer', type: 'ref', ref: 'customers', refLabel: (c) => `${c.code} · ${c.full_name}`, help: 'Leave empty for the standard (walk-in) price of the group.' },
      { key: 'valid_from', label: 'Valid from', type: 'date', req: true, def: () => new Date().toISOString() }, { key: 'valid_to', label: 'Valid to', type: 'date' },
      { key: 'daily_rate', label: 'Daily rate', type: 'money', help: 'Leave empty if the price is not decided yet.' }, { key: 'weekly_rate', label: 'Weekly rate', type: 'money' },
      { key: 'monthly_rate', label: 'Monthly rate', type: 'money' }, priceVatField,
      { key: 'km_per_day', label: 'Km allowed per day', type: 'int', max: 10000, def: 0, help: '0 = unlimited.' },
      { key: 'extra_km_rate', label: 'Extra km rate', type: 'money' },
      { key: 'active', label: 'Active', type: 'checkbox', def: true }, { key: 'notes', label: 'Notes', type: 'textarea', span: true },
    ],
    columns: [
      { label: 'Name', cell: (r, x) => html`<b>${r.name}</b><small class="muted block">${nameOf(x.data.tariff_groups, r.tariff_group_id)}</small>`, key: 'name' },
      { label: 'Allocated to', cell: (r, x) => (r.customer_id ? html`${badge('credit', t('Corporate'))} ${x.customers[r.customer_id]?.full_name}` : badge('cash', t('Standard'))), csv: (r, x) => x.customers[r.customer_id]?.full_name || 'standard' },
      { label: 'Valid', cell: (r) => html`${fmtDate(r.valid_from)} → ${r.valid_to ? fmtDate(r.valid_to) : '∞'}`, csv: (r) => `${r.valid_from} - ${r.valid_to || ''}` },
      { label: 'Daily rate', cell: (r) => html`<b>${money(r.daily_rate)}</b><small class="muted block">${+r.weekly_rate ? `${money(r.weekly_rate)}/wk` : ''} ${+r.monthly_rate ? `${money(r.monthly_rate)}/mo` : ''}</small>${vatBasis(r.price_includes_vat)}`, cls: 'num', key: 'daily_rate' },
      { label: 'Km', cell: (r) => (+r.km_per_day ? html`${r.km_per_day}/d<small class="muted block">+${money(r.extra_km_rate)}/km</small>` : t('Unlimited')), csv: (r) => r.km_per_day },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active === false ? 'inactive' : 'active') },
    ],
  },

  // ── Movements ──────────────────────────────────────────────────────────────
  movements: {
    title: 'Staff & custody movements', icon: 'route', singular: 'movement',
    search: ['ref', 'purpose', 'notes', (r, x) => plate(x.vehicles[r.vehicle_id]), (r, x) => nameOf(x.data.employees, r.employee_id, (e) => e.full_name)],
    filters: { key: 'status', values: ['open', 'closed'] },
    extraFilters: { key: 'kind', values: ['nrm', 'custody'] },
    fields: [
      { key: 'kind', label: 'Type', type: 'select', req: true, def: 'nrm', options: [['nrm', 'Staff use (NRM)'], ['custody', 'Custody']] },
      { key: 'vehicle_id', label: 'Car', type: 'ref', ref: 'vehicles', req: true, refLabel: carLabel, refFilter: (v) => v.status === 'available' },
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', req: true, refLabel: (e) => `${e.code} · ${e.full_name}`, refFilter: active },
      { key: 'purpose', label: 'Purpose', max: 300, span: true },
      { key: 'out_at', label: 'Out', type: 'datetime', req: true, def: () => new Date().toISOString() },
      { key: 'expected_in_at', label: 'Expected back', type: 'datetime' },
      { key: 'odometer_out', label: 'Odometer out', type: 'int', help: 'Empty = the car\'s current odometer.' },
      { key: 'fuel_out', label: 'Fuel out', type: 'select', req: true, def: 'full', options: FUEL },
      { key: 'from_branch_id', label: 'From branch', type: 'ref', ref: 'branches', refLabel: (b) => b.name, refFilter: active },
      { key: 'to_branch_id', label: 'To branch', type: 'ref', ref: 'branches', refLabel: (b) => b.name, refFilter: active },
      { key: 'notes', label: 'Notes', type: 'textarea', span: true },
    ],
    editFields: () => RESOURCES.movements.fields.filter((f) => !['kind', 'vehicle_id', 'odometer_out', 'fuel_out', 'out_at'].includes(f.key)),
    columns: [
      { label: 'Reference', cell: (r) => html`<b class="mono">${r.ref}</b><small class="muted block">${t(r.kind === 'nrm' ? 'Staff use (NRM)' : 'Custody')}</small>`, key: 'ref' },
      { label: 'Car', cell: (r, x) => html`${plateTag(x.vehicles[r.vehicle_id])}<small class="muted block">${carName(x.vehicles[r.vehicle_id])}</small>`, csv: (r, x) => carLabel(x.vehicles[r.vehicle_id]) },
      { label: 'Employee', cell: (r, x) => html`<b>${nameOf(x.data.employees, r.employee_id, (e) => e.full_name)}</b><small class="muted block">${r.purpose}</small>`, csv: (r, x) => nameOf(x.data.employees, r.employee_id, (e) => e.full_name) },
      { label: 'Out', cell: (r) => html`${fmtDateTime(r.out_at)}<small class="muted block">${r.in_at ? `→ ${fmtDateTime(r.in_at)}` : r.expected_in_at ? `${t('Expected back')} ${fmtDateTime(r.expected_in_at)}` : ''}</small>`, key: 'out_at' },
      { label: 'Km', cell: (r) => (r.odometer_in != null ? `${(r.odometer_in - r.odometer_out).toLocaleString()} km` : html`<small class="muted">${(+r.odometer_out || 0).toLocaleString()} →</small>`), cls: 'num', csv: (r) => (r.odometer_in != null ? r.odometer_in - r.odometer_out : '') },
      { label: 'Status', cell: (r) => badge(r.status === 'open' && r.expected_in_at && new Date(r.expected_in_at) < new Date() ? 'overdue' : r.status, r.status === 'open' && r.expected_in_at && new Date(r.expected_in_at) < new Date() ? t('Overdue') : null), key: 'status' },
    ],
  },

  // ── Vouchers ───────────────────────────────────────────────────────────────
  invoices: {
    title: 'Invoices', icon: 'file-text', singular: 'invoice', canEditRow: (r) => r.status === 'open',
    search: ['ref', 'description', (r, x) => x.customers[r.customer_id]?.full_name, (r, x) => x.customers[r.customer_id]?.code, (r, x) => x.rentals[r.rental_id]?.ref],
    filters: { key: 'status', values: ['open', 'void'] },
    extraFilters: { key: 'kind', values: ['fines', 'damage', 'fuel', 'rental', 'other'] },
    fields: [
      { key: 'customer_id', label: 'Customer', type: 'ref', ref: 'customers', req: true, refLabel: (c) => `${c.code} · ${c.full_name}` },
      { key: 'rental_id', label: 'Rental', type: 'ref', ref: 'rentals', refLabel: (r) => `${r.ref} · ${t(r.status)}`, refFilter: (r) => r.status !== 'cancelled', help: 'Optional. The invoice is then added to that agreement\'s balance.' },
      { key: 'kind', label: 'Kind', type: 'select', req: true, def: 'other', options: ['fines', 'damage', 'fuel', 'rental', 'other'] },
      { key: 'issued_on', label: 'Date', type: 'date', req: true, def: () => new Date().toISOString() }, { key: 'due_on', label: 'Due on', type: 'date' },
      { key: 'description', label: 'Description', max: 300, span: true },
      ...docVatFields(() => (companyInclusive() ? 'inclusive' : 'exclusive')),
    ],
    toForm: docToForm, fromForm: docFromForm, onFormMount: vatPreview,
    columns: [
      { label: 'Reference', cell: (r) => html`<b class="mono">${r.ref}</b>`, key: 'ref' },
      { label: 'Date', cell: (r) => html`${fmtDate(r.issued_on)}${r.due_on ? html`<small class="muted block">${t('Due on')} ${fmtDate(r.due_on)}</small>` : ''}`, key: 'issued_on' },
      { label: 'Customer', cell: (r, x) => html`${x.customers[r.customer_id]?.full_name || '—'}${r.rental_id ? html`<small class="block"><a class="mono" href="#/rentals?open=${r.rental_id}">${x.rentals[r.rental_id]?.ref}</a></small>` : ''}`, csv: (r, x) => x.customers[r.customer_id]?.full_name },
      { label: 'Kind', cell: (r) => html`<b>${t(r.kind)}</b><small class="muted block">${r.description}</small>`, key: 'kind' },
      { label: 'Total', cell: docTotal, cls: 'num', csv: (r) => +r.amount + +r.vat },
      { label: 'Status', cell: (r) => badge(r.status), key: 'status' },
    ],
  },
  bills: {
    title: 'Supplier bills', icon: 'scroll', singular: 'bill',
    search: ['ref', 'bill_no', 'description', (r, x) => nameOf(x.data.suppliers, r.supplier_id)],
    filters: { key: 'status', values: ['open', 'void'] },
    extraFilters: { key: 'category', values: ['maintenance', 'parts', 'tyres', 'insurance', 'registration', 'leasing', 'fuel', 'rent', 'utilities', 'marketing', 'office', 'other'] },
    fields: [
      { key: 'supplier_id', label: 'Supplier', type: 'ref', ref: 'suppliers', req: true, refLabel: (s) => `${s.code} · ${s.name}`, refFilter: active },
      { key: 'bill_no', label: 'Supplier invoice no.', max: 40 },
      { key: 'bill_date', label: 'Date', type: 'date', req: true, def: () => new Date().toISOString() }, { key: 'due_date', label: 'Due on', type: 'date' },
      { key: 'category', label: 'Category', type: 'select', req: true, def: 'maintenance', options: ['maintenance', 'parts', 'tyres', 'insurance', 'registration', 'leasing', 'fuel', 'rent', 'utilities', 'marketing', 'office', 'other'] },
      { key: 'description', label: 'Description', max: 300, span: true },
      ...docVatFields('exclusive'),
      { key: 'vehicle_id', label: 'Car', type: 'ref', ref: 'vehicles', refLabel: carLabel },
      { key: 'maintenance_id', label: 'Garage job', type: 'ref', ref: 'maintenance', refLabel: (m) => `${fmtDate(m.opened_on)} · ${t(m.kind)} · ${m.description}`.slice(0, 80) },
      { key: 'account_id', label: 'Expense account', type: 'ref', ref: 'accounts', refLabel: acctLabel, refFilter: isCostAcct, help: 'Leave empty to use the account for the category.' },
    ],
    editFields: () => [...RESOURCES.bills.fields, { key: 'status', label: 'Status', type: 'select', req: true, options: ['open', 'void'] }],
    toForm: docToForm, fromForm: docFromForm, onFormMount: vatPreview,
    columns: [
      { label: 'Reference', cell: (r) => html`<b class="mono">${r.ref}</b><small class="muted block">${r.bill_no}</small>`, key: 'ref' },
      { label: 'Date', cell: (r) => html`${fmtDate(r.bill_date)}${r.due_date ? html`<small class="muted block">${t('Due on')} ${fmtDate(r.due_date)}</small>` : ''}`, key: 'bill_date' },
      { label: 'Supplier', cell: (r, x) => html`<b>${nameOf(x.data.suppliers, r.supplier_id)}</b><small class="muted block">${t(r.category)} · ${r.description}</small>`, csv: (r, x) => nameOf(x.data.suppliers, r.supplier_id) },
      { label: 'Car', cell: (r, x) => (r.vehicle_id ? plateTag(x.vehicles[r.vehicle_id]) : '—'), csv: (r, x) => plate(x.vehicles[r.vehicle_id]) },
      { label: 'Total', cell: docTotal, cls: 'num', csv: (r) => +r.amount + +r.vat },
      { label: 'Paid', cell: (r, x) => { const b = (x.data.bill_balances || []).find((y) => y.bill_id === r.id); return b ? html`${payStatus(b.pay_status)}${b.outstanding > 0 ? html`<small class="muted block">${t('Outstanding')} ${money(b.outstanding)}</small>` : ''}` : badge(r.status); },
        csv: (r, x) => (x.data.bill_balances || []).find((y) => y.bill_id === r.id)?.outstanding },
    ],
  },
  vouchers: {
    title: 'Payment & receipt vouchers', icon: 'banknote', singular: 'voucher',
    search: ['ref', 'party_name', 'note', 'cheque_no', (r, x) => nameOf(x.data.suppliers, r.supplier_id), (r, x) => nameOf(x.data.employees, r.employee_id, (e) => e.full_name)],
    filters: { key: 'status', values: ['draft', 'pending', 'posted', 'cancelled'] },
    extraFilters: { key: 'direction', label: 'Voucher', values: ['payment', 'receipt'] },
    canEditRow: (r) => r.status !== 'cancelled',
    // After it is posted or sent for approval only the note and cheque number can change; v3.43: an admin can change it all.
    editFields: (r) => (r.status === 'draft' || S.isAdmin ? RESOURCES.vouchers.fields.filter((f) => f.key !== 'status') : RESOURCES.vouchers.fields.filter((f) => ['cheque_no', 'note'].includes(f.key))),
    fromForm: (v, row) => { const o = { ...v }; if (row || o.status !== 'draft') delete o.status; return o; },
    fields: [
      { key: 'direction', label: 'Voucher', type: 'select', req: true, def: 'payment', options: [['payment', 'Payment voucher (money out)'], ['receipt', 'Receipt voucher (money in)']] },
      { key: 'party_type', label: 'Paid to / received from', type: 'select', req: true, def: 'supplier', options: [['supplier', 'Supplier'], ['employee', 'Employee'], ['other', 'Other']] },
      { key: 'supplier_id', label: 'Supplier', type: 'ref', ref: 'suppliers', req: true, refLabel: (s) => `${s.code} · ${s.name}`, show: (v) => v.party_type === 'supplier' },
      { key: 'employee_id', label: 'Employee', type: 'ref', ref: 'employees', req: true, refLabel: (e) => `${e.code} · ${e.full_name}`, show: (v) => v.party_type === 'employee' },
      { key: 'party_name', label: 'Name', req: true, max: 120, show: (v) => v.party_type === 'other' },
      { key: 'purpose', label: 'Purpose', type: 'select', req: true, def: 'bill', options: VOUCHER_PURPOSES },
      { key: 'method', label: 'Method', type: 'select', req: true, def: 'bank', options: PAYMENT_METHODS },
      { key: 'cheque_no', label: 'Cheque / transfer no.', max: 40 },
      { key: 'amount', label: 'Amount', type: 'money', req: true, min: 0.01 },
      ...fxFields,
      { key: 'paid_on', label: 'Date', type: 'date', req: true, def: () => new Date().toISOString() },
      cashField('Paid from / received into'),
      { key: 'account_id', label: 'Account (other side)', type: 'ref', ref: 'accounts', refLabel: acctLabel, refFilter: (a) => postable(a) && !['cash', 'bank'].includes(a.subtype), help: 'Leave empty to use the posting account for the purpose.' },
      { key: 'status', label: 'Save as', type: 'select', req: true, def: 'post', options: [['post', 'Post now (or send for approval)'], ['draft', 'Draft']] },
      { key: 'note', label: 'Notes', type: 'textarea', span: true },
    ],
    columns: [
      { label: 'Reference', cell: (r) => html`<b class="mono">${r.ref}</b>`, key: 'ref' },
      { label: 'Date', cell: (r) => fmtDate(r.paid_on), key: 'paid_on' },
      { label: 'Party', cell: (r, x) => html`<b>${r.party_type === 'supplier' ? nameOf(x.data.suppliers, r.supplier_id) : r.party_type === 'employee' ? nameOf(x.data.employees, r.employee_id, (e) => e.full_name) : r.party_name}</b><small class="muted block">${t(r.party_type)} · ${t(r.purpose)}</small>`,
        csv: (r, x) => (r.party_type === 'supplier' ? nameOf(x.data.suppliers, r.supplier_id) : r.party_type === 'employee' ? nameOf(x.data.employees, r.employee_id, (e) => e.full_name) : r.party_name) },
      { label: 'Method', cell: (r) => html`${t(r.method)}${r.cheque_no ? html`<small class="muted block">${r.cheque_no}</small>` : ''}`, key: 'method' },
      { label: 'Amount', cell: (r) => html`<b class="${r.direction === 'payment' ? 'neg' : 'pos'} ${r.status === 'cancelled' ? 'strike' : ''}">${r.direction === 'payment' ? '−' : '+'} ${money(r.amount_base ?? r.amount)}</b>${fxNote(r)}`, cls: 'num', csv: (r) => r.amount_base ?? r.amount },
      { label: 'Status', cell: (r) => html`${badge(r.status || 'posted')}${r.status === 'cancelled' ? html`<small class="muted block">${r.cancel_reason}</small>` : ''}`, key: 'status' },
    ],
  },

  // ── Accounting ─────────────────────────────────────────────────────────────
  accounts: {
    title: 'Chart of accounts', icon: 'layers', singular: 'account',
    search: ['code', 'name', 'name_ar', 'bank_name', 'account_number', (r, x) => mainOf(r, x.data.accounts)?.name || ''],
    filters: { key: 'type', values: ACCOUNT_TYPES },
    // v3.18: the list follows the account tree: each main account with its sub-accounts right under it
    order: (rows, data) => treeOrder(rows, data.accounts),
    fields: [
      { key: 'parent_id', label: 'Main account (parent)', type: 'ref', ref: 'accounts', refLabel: acctLabel, span: true,
        refFilter: (a, row) => a.active !== false && a.id !== row.id && !isUnder(a, row.id, S.data.accounts),
        help: 'Leave empty to make this a Main Account. Pick a main account to make this a Sub-Account under it: its balance then counts in the main account.' },
      { key: 'code', label: 'Code', req: true, max: 12, pattern: '[0-9A-Za-z.\\-]{1,12}' },
      { key: 'name', label: 'Name', req: true, max: 120 }, { key: 'name_ar', label: 'Arabic name', max: 120 },
      { key: 'type', label: 'Classification', type: 'select', req: true, def: 'expense', options: ACCOUNT_TYPES, show: (v) => !v.parent_id,
        help: 'How the account is treated in the trial balance, balance sheet and income statement. A sub-account takes the classification of its main account.' },
      { key: 'subtype', label: 'Sub-type', type: 'select', req: true, def: 'expense', options: [...new Set(Object.values(ACCOUNT_SUBTYPES).flat())], help: 'Cash and bank accounts feed the cash flow; receivable, payable and VAT accounts are used by the system.' },
      { key: 'postable', label: 'Transactions can be posted to this account', type: 'checkbox', def: true },
      { key: 'is_category', label: 'Classification heading (statements list the accounts under it directly)', type: 'checkbox', def: false, show: (v) => !v.parent_id && !v.postable },
      { key: 'active', label: 'Active', type: 'checkbox', def: true },
      { key: 'bank_name', label: 'Bank name', max: 80, show: (v) => v.subtype === 'bank' }, { key: 'account_number', label: 'Account no. / IBAN', max: 40, show: (v) => v.subtype === 'bank' },
      { key: 'description', label: 'Description', type: 'textarea', span: true },
    ],
    // A sub-account takes the classification of its main account (the database does the same).
    fromForm: (v) => {
      const par = v.parent_id && S.data.accounts.find((a) => a.id === v.parent_id);
      const out = { ...v, is_category: !!(v.is_category && !v.parent_id && !v.postable) };
      if (par) {
        out.type = par.type;
        if (!(ACCOUNT_SUBTYPES[par.type] || []).includes(out.subtype)) out.subtype = (ACCOUNT_SUBTYPES[par.type] || []).includes(par.subtype) ? par.subtype : 'other';
      }
      return out;
    },
    columns: [
      { label: 'Code', cell: (r) => html`<b class="mono">${r.code}</b>`, key: 'code' },
      { label: 'Account', cell: (r, x) => { const main = hasSubs(r, x.data.accounts);
        return html`<span class="${main || !r.postable ? 'strong' : ''}" style="padding-inline-start:${(depthOf(r, x.data.accounts)) * 14}px">${r.name}</span>${main ? html` <span class="badge gray">${t(r.is_category ? 'Classification heading' : 'Main Account')}</span>` : ''}${r.name_ar ? html`<small class="muted block" dir="rtl">${r.name_ar}</small>` : ''}`; }, key: 'name' },
      { label: 'Main Account', cell: (r, x) => { const p = mainOf(r, x.data.accounts); return p ? html`<span class="muted">${p.code} · ${p.name}</span>` : ''; },
        csv: (r, x) => acctLabel(mainOf(r, x.data.accounts)) },
      { label: 'Classification', cell: (r) => html`${t(r.type)}<small class="muted block">${t(r.subtype)}${r.postable ? '' : ` · ${t('Heading')}`}</small>`, key: 'type' },
      { label: 'Balance', cell: (r, x) => { const b = x.data.gl_balance?.[r.id]; return b == null ? '' : r.postable ? html`<a href="#/accounting?tab=ledger&account=${r.id}">${money(b)}</a>` : money(b); }, cls: 'num', csv: (r, x) => x.data.gl_balance?.[r.id] },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active ? 'active' : 'inactive') },
    ],
  },
  currencies: {
    title: 'Currencies', icon: 'coins', singular: 'currency', search: ['code', 'name'],
    fields: [
      { key: 'code', label: 'Code', req: true, max: 3, pattern: '[A-Z]{3}', help: 'Three capital letters, e.g. USD.' },
      { key: 'name', label: 'Name', req: true, max: 60 },
      { key: 'rate', label: 'Rate to the base currency', type: 'number', step: '0.000001', min: 0.000001, req: true, help: 'How much one unit is worth in the base currency.' },
      { key: 'active', label: 'Active', type: 'checkbox', def: true },
    ],
    editFields: () => RESOURCES.currencies.fields.filter((f) => f.key !== 'code'),
    columns: [
      { label: 'Code', cell: (r) => html`<b class="mono">${r.code}</b>`, key: 'code' }, { label: 'Name', cell: (r) => r.name, key: 'name' },
      { label: 'Rate', cell: (r) => num(r.rate).toFixed(6).replace(/0+$/, '').replace(/\.$/, ''), cls: 'num', key: 'rate' },
      { label: 'Status', cell: (r) => yesNo(r.active), csv: (r) => (r.active ? 'active' : 'inactive') },
    ],
  },
  gl_mappings: {
    title: 'Posting accounts', icon: 'link-2', singular: 'posting account', noCreate: true, search: ['label', 'key', (r, x) => acctLabel(x.data.accounts.find((a) => a.id === r.account_id))],
    fields: [{ key: 'account_id', label: 'Account', type: 'ref', ref: 'accounts', req: true, refLabel: acctLabel, refFilter: postable }],
    columns: [
      { label: 'Used for', cell: (r) => html`<b>${t(r.label)}</b><small class="muted block mono">${r.key}</small>`, key: 'label' },
      { label: 'Account', cell: (r, x) => acctLabel(x.data.accounts.find((a) => a.id === r.account_id)), csv: (r, x) => acctLabel(x.data.accounts.find((a) => a.id === r.account_id)) },
    ],
  },
  assets: {
    title: 'Fixed assets', icon: 'building', singular: 'asset', search: ['code', 'name', 'notes', (r, x) => plate(x.vehicles[r.vehicle_id])],
    filters: { key: 'status', values: ['active', 'disposed'] },
    extraFilters: { key: 'category', label: 'Category', values: ASSET_CATEGORIES },
    // v3.30: the super admin can also edit a disposed asset, but only the fields that do not change its numbers
    // (the database refuses cost, residual value, useful life and asset account changes on a disposed asset).
    canEditRow: (r) => r.status !== 'disposed' || S.isAdmin,
    editFields: (r) => (r?.status === 'disposed' ? RESOURCES.assets.fields.filter((f) => ['code', 'name', 'vehicle_id', 'branch_id', 'supplier_id', 'notes'].includes(f.key)) : RESOURCES.assets.fields),
    fields: [
      { key: 'code', label: 'Code', max: 20, help: 'Leave empty for the next number.' }, { key: 'name', label: 'Name', req: true, max: 120 },
      { key: 'category', label: 'Category', type: 'select', req: true, def: 'vehicle', options: ASSET_CATEGORIES },
      { key: 'vehicle_id', label: 'Car', type: 'ref', ref: 'vehicles', refLabel: carLabel, show: (v) => v.category === 'vehicle' },
      { key: 'branch_id', label: 'Branch', type: 'ref', ref: 'branches', refLabel: (b) => `${b.code} · ${b.name}` },
      { key: 'asset_account_id', label: 'Asset account', type: 'ref', ref: 'accounts', refLabel: acctLabel, refFilter: (a) => postable(a) && a.subtype === 'fixed_asset', help: 'Leave empty to use the account for the category.' },
      { key: 'supplier_id', label: 'Supplier', type: 'ref', ref: 'suppliers', refLabel: (s) => `${s.code} · ${s.name}` },
      { key: 'purchase_date', label: 'Purchase date', type: 'date', req: true, def: () => new Date().toISOString() },
      { key: 'cost', label: 'Cost', type: 'money', req: true, min: 0.01 }, { key: 'residual', label: 'Residual value', type: 'money', help: 'What it will still be worth at the end of its life.' },
      { key: 'life_months', label: 'Useful life (months)', type: 'int', req: true, def: 60, min: 1, max: 600 },
      { key: 'depreciation_start', label: 'Depreciation starts', type: 'date', help: 'Leave empty to start the month after purchase.' },
      { key: 'accumulated_opening', label: 'Depreciation already taken', type: 'money', help: 'Only for assets bought before you started using the system.' },
      { key: 'notes', label: 'Notes', type: 'textarea', span: true, max: 500 },
    ],
    columns: [
      { label: 'Code', cell: (r) => html`<b class="mono">${r.code}</b>`, key: 'code' },
      { label: 'Asset', cell: (r, x) => html`<b>${r.name}</b><small class="muted block">${t(r.category)}${r.vehicle_id ? ` · ${plate(x.vehicles[r.vehicle_id])}` : ''}</small>`, key: 'name' },
      { label: 'Purchased', cell: (r) => fmtDate(r.purchase_date), key: 'purchase_date' },
      { label: 'Cost', cell: (r) => money(r.cost), cls: 'num', key: 'cost' },
      { label: 'Depreciated', cell: (r, x) => money((x.data.asset_balances || []).find((b) => b.asset_id === r.id)?.depreciated ?? r.accumulated_opening), cls: 'num', csv: (r, x) => (x.data.asset_balances || []).find((b) => b.asset_id === r.id)?.depreciated },
      { label: 'Book value', cell: (r, x) => html`<b>${money((x.data.asset_balances || []).find((b) => b.asset_id === r.id)?.book_value ?? r.cost)}</b>`, cls: 'num', csv: (r, x) => (x.data.asset_balances || []).find((b) => b.asset_id === r.id)?.book_value },
      { label: 'Status', cell: (r) => html`${badge(r.status === 'active' ? 'available' : 'retired', t(r.status))}${r.disposed_on ? html`<small class="muted block">${fmtDate(r.disposed_on)} · ${money(r.disposal_amount)}</small>` : ''}`, key: 'status' },
    ],
  },
};
const depthOf = (a, all) => { let n = 0; for (let p = a.parent_id; p && n < 8; n++) p = (all || []).find((x) => x.id === p)?.parent_id; return n; };
// v3.18 account tree helpers
const mainOf = (a, all) => (a?.parent_id ? (all || []).find((x) => x.id === a.parent_id) : null);
const hasSubs = (a, all) => (all || []).some((x) => x.parent_id === a.id);
// is account a somewhere under account id (at any depth)?
const isUnder = (a, id, all) => { if (!id) return false; for (let p = a.parent_id, n = 0; p && n < 25; n++) { if (p === id) return true; p = (all || []).find((x) => x.id === p)?.parent_id; } return false; };
// Rows in tree order: each account followed by its sub-accounts (by code); rows whose main account is not in the list stay in code order.
export function treeOrder(rows, all) {
  const inList = new Set(rows.map((r) => r.id)); const kids = new Map(); const tops = [];
  for (const r of rows) { const k = r.parent_id && inList.has(r.parent_id) ? r.parent_id : null; if (k) { if (!kids.has(k)) kids.set(k, []); kids.get(k).push(r); } else tops.push(r); }
  const byCode = (a, b) => String(a.code).localeCompare(String(b.code), undefined, { numeric: true });
  const out = []; const seen = new Set();
  const walk = (r) => { if (seen.has(r.id)) return; seen.add(r.id); out.push(r); (kids.get(r.id) || []).sort(byCode).forEach(walk); };
  tops.sort(byCode).forEach(walk);
  return out.length === rows.length ? out : rows;
}
// The next free code for a new sub-account of main account p: p+1, p+2 … when p is a round number, else p.01, p.02 …
export function nextSubCode(p, all) {
  const used = new Set((all || []).map((a) => String(a.code).toUpperCase()));
  if (/^\d+$/.test(p.code) && /0$/.test(p.code)) for (let i = 1; i < 10; i++) { const c = String(Number(p.code) + i); if (c.length === p.code.length && !used.has(c)) return c; }
  for (let i = 1; i < 100; i++) { const c = `${p.code}.${String(i).padStart(2, '0')}`; if (c.length <= 12 && !used.has(c.toUpperCase())) return c; }
  return '';
}

const memo = (fn) => { const m = new Map(); return (id) => { if (!m.has(id)) m.set(id, fn(id)); return m.get(id); }; };
export const lookups = (data) => ({
  data, settings: data.settings,
  vehicles: byId(data.vehicles), customers: byId([...(data.customers || []), ...(data.removed_customers || [])]), rentals: byId(data.rentals), pastRentals: byId(data.past_rentals || []),
  balances: byId((data.rental_balances || []).map((b) => ({ ...b, id: b.rental_id }))),
  custBalance: memo((id) => lastBalance(customerEntries(id, data))),
  supBalance: memo((id) => lastBalance(supplierEntries(id, data))),
  empBalance: memo((id) => lastBalance(employeeEntries(id, data))),
});
export { carLabel, nameOf };
// The agreement a fine is charged on: an ERP rental, or a rental from before the ERP (past rentals import).
export const fineRentalRef = (f, x) => x.rentals[f.rental_id]?.ref || (f.past_rental_id ? `${x.pastRentals?.[f.past_rental_id]?.ref || ''} (${t('before the ERP')})`.trim() : '');
