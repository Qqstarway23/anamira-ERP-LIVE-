// "Import past rentals" on the Fines & Salik page: rentals from before the ERP (the old Google Sheet).
// They are kept only so that fines and Salik from those dates are charged to the right customer:
// no invoice, payment, journal or car status is created. The preview says, for each row, whether
// that rental is already in the ERP (same rental number, or an ERP rental had the car then) or new.
import { html, icon, $, mount, fmtDateTime, download, plate, carName } from '../util.js';
import { t } from '../i18n.js';
import { openModal, closeModal, toast, badge } from '../ui.js';
import { S, reload } from '../store.js';
import { readFile, parseText, parseWhen, splitPlate } from '../importer.js';
import { legsOfCar } from './fines-tolls.js';

export const PR_FIELDS = [
  { key: 'ref', label: 'Rental number' },
  { key: 'customer_name', label: 'Customer name', req: true },
  { key: 'phone', label: 'Phone' },
  { key: 'id_number', label: 'ID / passport number' },
  { key: 'plate', label: 'Plate (code and number together)' },
  { key: 'plate_code', label: 'Plate code' },
  { key: 'plate_number', label: 'Plate number' },
  { key: 'start', label: 'Start date', req: true },
  { key: 'end', label: 'Return date', req: true },
  { key: 'note', label: 'Note' },
];
const RULES = [
  ['ref', /rental[\s._-]*(id|no\b|no\.|num|number|ref|#)|agreement|contract|booking|^ref|reference|^ren\b|رقم العقد/],
  ['phone', /phone|mobile|tel\b|whatsapp|contact|الهاتف|الجوال/],
  ['id_number', /emirates[\s._-]*id|\bid\b|passport|\beid\b|national|الهوية|الجواز/],
  ['plate_code', /plate[\s._-]*(code|letter)|^code$|رمز/],
  ['plate_number', /plate[\s._-]*(no\b|no\.|num|number|#)|رقم اللوحة/],
  ['plate', /plate|لوحة|اللوحة/],
  ['end', /return|\bend\b|\bto\b|drop|check[\s._-]*in|until|date[\s._-]*in|النهاية|العودة|إلى/],
  ['start', /start|from|\bout\b|pick|check[\s._-]*out|date[\s._-]*out|rental date|begin|البداية|من/],
  ['customer_name', /customer|client|renter|hirer|name|العميل|الاسم/],
  ['note', /note|remark|comment|status|ملاحظ/],
];
export const PR_TEMPLATE = 'Rental number,Customer name,Phone,ID number,Plate code,Plate number,Start date,Return date,Note\n'
  + 'REN-0001,Customer Name,0501234567,784-0000-0000000-0,CC,12345,2026-09-26,2026-10-06,\n';

function mapHeader(header) {
  const map = {};
  header.forEach((h, i) => {
    const s = String(h ?? '').toLowerCase().trim(); if (!s) return;
    for (const [key, re] of RULES) { if (map[key] === undefined && re.test(s)) { map[key] = i; break; } }
  });
  return map;
}
export function detectRentals(rows) {
  let best = { headerIndex: 0, map: {}, score: -1 };
  rows.slice(0, 15).forEach((r, i) => {
    const map = mapHeader(r);
    const score = Object.keys(map).length + (map.customer_name !== undefined ? 2 : 0) + (map.start !== undefined ? 2 : 0);
    if (score > best.score) best = { headerIndex: i, map, score };
  });
  return best;
}

// Same order as private.fine_vehicle(): exact plate, then the code without emirate words, then the only car with that number.
const EMIRATE = /\b(DUBAI|DXB|AD|AUH|ABU ?DHABI|SHJ|SHARJAH|AJM|AJMAN|UAQ|RAK|FUJ|FUJAIRAH|PRIVATE|PVT|UAE)\b/g;
const N = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const core = (s) => N(String(s ?? '').toUpperCase().replace(EMIRATE, ' '));
const num = (s) => N(s).replace(/^0+/, '');
export function findCar(code, number, vehicles = S.data.vehicles) {
  const n = num(number); if (!n) return null;
  const same = vehicles.filter((v) => num(v.plate_number) === n);
  return same.find((v) => N(v.plate_code) === N(code)) || same.find((v) => core(v.plate_code) === core(code)) || (same.length === 1 ? same[0] : null);
}

// A bare date (no time) covers the whole day: start 00:00, return 23:59:59 Dubai time.
const hasTime = (v) => (typeof v === 'number' ? v % 1 !== 0 : /\d:\d/.test(String(v ?? '')));
function when(v, endOfDay) {
  const iso = parseWhen(v); if (!iso) return null;
  return endOfDay && !hasTime(v) ? new Date(new Date(iso).getTime() + 86399000).toISOString() : iso;
}

export function toPastRentals(rows, headerIndex, map, data = S.data) {
  const cell = (r, k) => (map[k] === undefined ? '' : r[map[k]] ?? '');
  const seen = new Set();
  return rows.slice(headerIndex + 1).map((r) => {
    let code = String(cell(r, 'plate_code')).trim(); let number = String(cell(r, 'plate_number')).trim();
    if (!number && cell(r, 'plate')) ({ plate_code: code, plate_number: number } = splitPlate(cell(r, 'plate')));
    const row = { ref: String(cell(r, 'ref')).trim(), customer_name: String(cell(r, 'customer_name')).replace(/\s+/g, ' ').trim(),
      phone: String(cell(r, 'phone')).trim(), id_number: String(cell(r, 'id_number')).trim(), plate_code: code, plate_number: number,
      start: when(cell(r, 'start'), false), end: when(cell(r, 'end'), true), note: String(cell(r, 'note')).trim() };
    const car = findCar(code, number, data.vehicles);
    let state = 'new'; let why = '';
    if (!row.customer_name) [state, why] = ['bad', 'No customer name'];
    else if (!row.start || !row.end) [state, why] = ['bad', 'Dates not readable'];
    else if (new Date(row.end) < new Date(row.start)) [state, why] = ['bad', 'Return before start'];
    else if (!car) [state, why] = ['nocar', number ? 'Car not in Fleet' : 'No plate'];
    else if (row.ref && seen.has(row.ref)) [state, why] = ['dup', 'Twice in this file'];
    else if (row.ref && (data.past_rentals || []).some((p) => p.ref === row.ref)) [state, why] = ['dup', 'Already imported'];
    else {
      const a = new Date(row.start); const b = new Date(row.end);
      const leg = legsOfCar(car, data).find((l) => l.from <= b && l.to >= a);
      const sameRef = row.ref && data.rentals.find((x) => x.ref === row.ref);
      if (sameRef) [state, why] = ['erp', `${t('Same number as')} ${sameRef.ref}`];
      else if (leg) [state, why] = ['erp', `${t('ERP rental')} ${leg.r.ref}`];
    }
    if (row.ref) seen.add(row.ref);
    return { ...row, car, state, why };
  }).filter((x) => x.ref || x.customer_name || x.plate_number);
}

const STATE = { new: ['paid', 'New: will be added'], erp: ['company', 'Already in the ERP'], dup: ['company', 'Already imported'], nocar: ['unmatched', 'Car not found'], bad: ['unmatched', 'Will be skipped'] };

// A file of rentals (customer name, start and return dates, no amount): the fines import hands it over to this screen.
export function looksLikeRentals(rows) {
  const m = detectRentals(rows || []).map;
  return m.customer_name !== undefined && m.start !== undefined && m.end !== undefined;
}

export function openPastRentalsImport(initial = null) {
  const st = { rows: null, headerIndex: 0, map: {}, fileName: '' };
  const w = openModal({
    title: t('Import past rentals'), wide: true,
    body: html`<div class="form import">
      <p class="muted small">${icon('info')} For rentals from before the ERP, such as the old Google Sheet (File, Download, CSV or Excel). Each row needs the customer's name, the car's plate and the start and return dates. They are used only to charge fines and Salik from those dates to the right customer: no invoice, payment or accounting entry is made. A customer is found by ID number, phone or exact name, otherwise added. Rentals already in the ERP are skipped.</p>
      <div class="grid-form">
        <div class="fld"><label for="pr-file">${t('File (.xlsx or .csv)')}</label><input type="file" id="pr-file" accept=".xlsx,.csv,.txt,.tsv"></div>
        <div class="fld"><label>&nbsp;</label><button type="button" class="btn ghost" data-template>${icon('download')} ${t('Download a blank template')}</button></div>
        <div class="fld span"><label for="pr-paste">${t('Or paste rows from the sheet (with the header row)')}</label><textarea id="pr-paste" rows="3" maxlength="2000000"></textarea></div>
      </div>
      <div data-preview></div>
      <div class="form-error" hidden></div>
      <div class="form-actions"><button type="button" class="btn ghost" data-close>${t('Cancel')}</button>
        <button type="button" class="btn primary" data-go disabled>${icon('check')} ${t('Import and match fines')}</button></div>
    </div>`,
  });
  const err = $('.form-error', w);
  const showErr = (m) => { err.textContent = m; err.hidden = !m; };
  const list = () => (st.rows ? toPastRentals(st.rows, st.headerIndex, st.map) : []);

  function load(rows, name) {
    showErr('');
    if (!rows?.length) { st.rows = null; showErr(t('No rows found.')); return draw(); }
    const d = detectRentals(rows);
    Object.assign(st, { rows, headerIndex: d.headerIndex, map: d.map, fileName: name });
    draw();
  }
  function draw() {
    const box = $('[data-preview]', w); const go = $('[data-go]', w);
    if (!st.rows) { mount(box, ''); go.disabled = true; return; }
    const cols = (st.rows[st.headerIndex] || []).map((h, i) => [i, String(h || `#${i + 1}`)]);
    const all = list(); const count = (s) => all.filter((x) => x.state === s).length;
    const add = all.filter((x) => x.state === 'new');
    go.disabled = !add.length;
    go.lastChild.textContent = ` ${t('Import and match fines')} (${add.length})`;
    mount(box, html`<h3 class="small">${icon('sliders-horizontal')} ${t('Columns')} <span class="muted">· ${st.fileName}</span></h3>
      <div class="grid-form map-grid">${PR_FIELDS.map((f) => html`<div class="fld"><label for="prmap-${f.key}">${t(f.label)}${f.req ? html`<b class="req">*</b>` : ''}</label>
        <select id="prmap-${f.key}" data-map="${f.key}"><option value="">—</option>${cols.map(([i, h]) => html`<option value="${i}" ${String(st.map[f.key]) === String(i) ? 'selected' : ''}>${h}</option>`)}</select></div>`)}</div>
      <p class="small" data-summary>${badge('paid', `${count('new')} ${t('new')}`)} ${count('erp') ? badge('company', `${count('erp')} ${t('already in the ERP')}`) : ''}
        ${count('dup') ? badge('company', `${count('dup')} ${t('already imported')}`) : ''} ${count('nocar') ? badge('unmatched', `${count('nocar')} ${t('car not found')}`) : ''}
        ${count('bad') ? badge('unmatched', `${count('bad')} ${t('will be skipped')}`) : ''}</p>
      <div class="table-wrap"><table class="tbl"><thead><tr><th>${t('Rental number')}</th><th>${t('Customer')}</th><th>${t('Car')}</th><th>${t('From')}</th><th>${t('To')}</th><th>${t('In the ERP?')}</th></tr></thead>
        <tbody>${all.map((x) => html`<tr data-state="${x.state}">
          <td class="mono">${x.ref || '—'}</td><td>${x.customer_name || '—'}${x.phone ? html`<small class="muted block">${x.phone}</small>` : ''}</td>
          <td>${x.car ? html`<span class="mono">${plate(x.car)}</span><small class="muted block">${carName(x.car)}</small>` : html`<span class="mono">${[x.plate_code, x.plate_number].filter(Boolean).join(' ') || '—'}</span>`}</td>
          <td>${x.start ? fmtDateTime(x.start) : '—'}</td><td>${x.end ? fmtDateTime(x.end) : '—'}</td>
          <td>${badge(STATE[x.state][0], t(STATE[x.state][1]))}${x.why && x.state !== 'new' ? html`<small class="muted block">${t(x.why)}</small>` : ''}</td></tr>`)}</tbody></table></div>`);
  }

  if (initial?.rows) load(initial.rows, initial.name);
  $('#pr-file', w).addEventListener('change', async (e) => {
    const file = e.target.files[0]; if (!file) return;
    try { load(await readFile(file), file.name); } catch (ex) { st.rows = null; draw(); showErr(ex.message); }
  });
  $('#pr-paste', w).addEventListener('input', (e) => load(parseText(e.target.value), t('Pasted rows')));
  w.addEventListener('change', (e) => { const k = e.target.dataset?.map; if (k) { st.map[k] = e.target.value === '' ? undefined : +e.target.value; draw(); } });
  $('[data-template]', w).addEventListener('click', () => download('past-rentals-template.csv', PR_TEMPLATE));
  $('[data-go]', w).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    const rows = list().filter((x) => x.state === 'new').map(({ car, state, why, ...r }) => ({ ...r, plate_code: car.plate_code, plate_number: car.plate_number }));
    if (!rows.length) return;
    btn.disabled = true; showErr('');
    try {
      const r = await S.backend.rpc('import_past_rentals', { rows });
      closeModal(); await reload('past_rentals', 'customers', 'fines');
      toast(`${r.inserted} ${t('past rentals added')} · ${r.customers_created} ${t('new customers')} · ${r.fines_charged} ${t('fines charged to customers')}${r.in_erp ? ` · ${r.in_erp} ${t('already in the ERP')}` : ''}${r.duplicates ? ` · ${r.duplicates} ${t('already imported')}` : ''}`);
    } catch (ex) { showErr(ex.message); btn.disabled = false; }
  });
}
