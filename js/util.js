import { ICONS } from './icons.js';

// ── Safe HTML ────────────────────────────────────────────────────────────────
// Every interpolated value is escaped unless it is itself the result of html``/raw().
class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
export const raw = (s) => new Raw(String(s));
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };
export const esc = (v) => String(v ?? '').replace(/[&<>"'`]/g, (c) => ESC[c]);
function part(v) {
  if (v == null || v === false || v === true) return '';
  if (v instanceof Raw) return v.s;
  if (Array.isArray(v)) return v.map(part).join('');
  return esc(v);
}
export function html(strings, ...vals) {
  let out = strings[0];
  for (let i = 0; i < vals.length; i++) out += part(vals[i]) + strings[i + 1];
  return new Raw(out);
}
export const mount = (el, view) => { el.innerHTML = part(view); };

// ── DOM ──────────────────────────────────────────────────────────────────────
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const icon = (name, cls = '') =>
  raw(`<svg class="ic ${esc(cls)}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`);

// ── Formatting ───────────────────────────────────────────────────────────────
export const num = (v) => (Number.isFinite(+v) ? +v : 0);
export const round2 = (v) => Math.round(num(v) * 100) / 100;
let currency = 'AED';
export const setCurrency = (c) => { currency = c || 'AED'; };
export const money = (v, withCur = true) => {
  const s = num(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return withCur ? `${currency} ${s}` : s;
};
// v3.24 · one date rule for the whole system, whatever time zone the computer is set to.
//  · a plain date ("2026-11-20": entry dates, expense dates, due dates) is a calendar day: it is shown and edited exactly
//    as stored, never read through a time zone (new Date("2026-11-20") is midnight UTC, which a computer set behind UTC
//    showed as 19 Nov, and edit forms then saved as 19 Nov);
//  · a moment (a timestamp such as a payment's paid_at, stored in UTC) is shown and typed in Dubai time (UTC+4 all year,
//    no daylight saving), the business's own clock, like the database (private.day / private.today);
//  · a Date object made in the browser for calendar maths (the first of the month, today + 3 days) keeps its own fields.
const DXB_MS = 4 * 3600000;
const PLAIN = /^\d{4}-\d{2}-\d{2}$/;
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const pad = (n) => String(n).padStart(2, '0');
export const isPlainDate = (v) => typeof v === 'string' && PLAIN.test(v);
// Calendar fields of a value (see the rule above), or null.
export function dateParts(v) {
  if (v == null || v === '') return null;
  if (isPlainDate(v)) { const [y, m, d] = v.split('-').map(Number); return { y, m, d, h: 0, mi: 0 }; }
  if (v instanceof Date) return isNaN(v) ? null : { y: v.getFullYear(), m: v.getMonth() + 1, d: v.getDate(), h: v.getHours(), mi: v.getMinutes() };
  const t = new Date(v); if (isNaN(t)) return null;
  const x = new Date(t.getTime() + DXB_MS);
  return { y: x.getUTCFullYear(), m: x.getUTCMonth() + 1, d: x.getUTCDate(), h: x.getUTCHours(), mi: x.getUTCMinutes() };
}
// A moment for comparisons: a plain date is the start of that day in Dubai.
export const toDate = (v) => (v ? new Date(isPlainDate(v) ? `${v}T00:00:00+04:00` : v) : null);
export const fmtDate = (v) => {
  const p = dateParts(v); if (!p) return '—';
  return `${pad(p.d)} ${MON[p.m - 1]} ${p.y}`;
};
export const fmtDateTime = (v) => {
  const p = dateParts(v); if (!p) return '—';
  return `${pad(p.d)} ${MON[p.m - 1]} ${p.y}, ${pad(p.h)}:${pad(p.mi)}`;
};
// Value for <input type="datetime-local">, in Dubai time
export const localInput = (v) => {
  const p = dateParts(v); if (!p) return '';
  return `${p.y}-${pad(p.m)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
};
// What a datetime-local box holds (Dubai time) back to a moment (ISO, UTC)
export const fromLocalInput = (s) => {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?/.exec(String(s));
  const d = m ? new Date(`${m[1]}T${m[2]}${m[3] || ':00'}+04:00`) : new Date(s);
  return isNaN(d) ? null : d.toISOString();
};
export const dateInput = (v) => {
  const p = dateParts(v); if (!p) return '';
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
};
// Today in Dubai
export const todayISO = () => dateInput(new Date().toISOString());
// Calendar day of a date or timestamp: a plain date is kept as it is; a timestamp becomes its day in Dubai.
export const dayOf = (v) => (v ? dateInput(v) : '');
// Whole days from today (Dubai) to a date: 0 = today, negative = past.
export const daysUntil = (v) => {
  const d = dateInput(v); if (!d) return null;
  return Math.round((Date.parse(d) - Date.parse(todayISO())) / 86400000);
};
export const plate = (v) => (v ? `${v.plate_code ? v.plate_code + ' ' : ''}${v.plate_number}` : '—');
export const carName = (v) => (v ? `${v.make} ${v.model}` : '—');

// ── Misc ─────────────────────────────────────────────────────────────────────
// Money in the base currency. Cancelled payments and vouchers that are not posted count as nothing.
export const payBase = (p) => (!p || p.status === 'cancelled' ? 0 : num(p.amount_base ?? p.amount));
export const vchBase = (v) => (!v || (v.status && v.status !== 'posted') ? 0 : num(v.amount_base ?? v.amount));
export const debounce = (fn, ms = 200) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const uuid = () => crypto.randomUUID();
export const byId = (rows) => Object.fromEntries((rows || []).map((r) => [r.id, r]));
export const sum = (rows, f) => round2((rows || []).reduce((a, r) => a + num(typeof f === 'function' ? f(r) : r[f]), 0));
export const groupBy = (rows, f) => (rows || []).reduce((m, r) => { const k = f(r); (m[k] ||= []).push(r); return m; }, {});
export const matches = (row, q, keys) => !q || keys.some((k) => String(typeof k === 'function' ? k(row) : row[k] ?? '').toLowerCase().includes(q));
export const csv = (rows, cols) => {
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;           // block spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.map((c) => cell(c.label)).join(','), ...rows.map((r) => cols.map((c) => cell(c.csv ? c.csv(r) : r[c.key])).join(','))].join('\n');
};
export const download = (name, text, type = 'text/csv') => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + text], { type }));
  a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
};
