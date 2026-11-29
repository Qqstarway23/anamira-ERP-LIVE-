// Printable documents on the company letterhead: vouchers, invoices, statements, check cards, reports.
// Everything goes through #print and the browser's print dialog, which can also save as PDF.
import { html, $, fmtDate, csv, download } from '../util.js';
import { S } from '../store.js';

// The company letterhead (scanned from the printed letterhead paper). Contacts are the ones printed on that paper.
export const LETTERHEAD = Object.freeze({
  name: 'ANAMIRA CAR RENTAL CO. L.L.C S.O.C',
  nameAr: 'شركة انميرا لتأجير السيارات ذ.م.م ش.ش.و',
  phones: ['+971 55 542 2286', '+971 56 910 5898'],
  email: 'rent@anamira.ae',
  address: 'Dubai-United Arab Emirates',
});

export function letterhead(title, ref = '', date = new Date()) {
  const s = S.settings || {};
  const ids = [s.trn ? `TRN ${s.trn}` : '', s.trade_license ? `Licence ${s.trade_license}` : ''].filter(Boolean).join(' · ');
  return html`<header class="lh-head"><img class="lh-img" src="assets/letterhead.png" alt="${LETTERHEAD.name}" width="1400" height="166"></header>
    <div class="lh-title"><div><h2>${title}</h2>${ids ? html`<p class="lh-ids">${ids}</p>` : ''}</div>
      <div class="r">${ref ? html`<p class="mono">${ref}</p>` : ''}<p>${fmtDate(date)}</p></div></div>`;
}
export function letterheadFooter() {
  return html`<footer class="lh-foot"><i class="lh-bar"></i><p><span><b>Tel</b> ${LETTERHEAD.phones[0]}</span><span><b>WhatsApp</b> ${LETTERHEAD.phones[1]}</span>
    <span><b>Email</b> ${LETTERHEAD.email}</span><span>${LETTERHEAD.address}</span></p></footer>`;
}

// body: html view. opts.landscape for wide reports.
// The letterhead sits in a table header/footer so the browser repeats it on every printed page.
export function printDoc(title, ref, body, { date, landscape = false } = {}) {
  const el = $('#print');
  el.innerHTML = html`<div class="contract ${landscape ? 'landscape' : ''}"><table class="lh-page"><thead><tr><td>${letterhead(title, ref, date)}</td></tr></thead>
    <tfoot><tr><td>${letterheadFooter()}</td></tr></tfoot><tbody><tr><td>${body}</td></tr></tbody></table></div>`.toString();
  // Wait for images (letterhead, photos, QR codes) so they appear on the printout.
  const imgs = [...el.querySelectorAll('img')].filter((i) => !i.complete);
  Promise.race([Promise.all(imgs.map((i) => new Promise((r) => { i.onload = r; i.onerror = r; }))), new Promise((r) => setTimeout(r, 1500))])
    .then(() => window.print());
}

// CSV export with the letterhead as the first lines (a CSV file is plain text, so it carries the company
// name and contacts as text; the logo is on the printed / PDF version).
export function exportCsv(filename, title, rows, cols, { period = '' } = {}) {
  const s = S.settings || {};
  const head = [
    LETTERHEAD.name, LETTERHEAD.nameAr,
    `Tel ${LETTERHEAD.phones.join(' / ')} · ${LETTERHEAD.email} · ${LETTERHEAD.address}`,
    s.trn ? `TRN ${s.trn}` : '',
    '',
    `${title}${period ? ` · ${period}` : ''}`,
    `Generated ${fmtDate(new Date())}${S.me?.full_name ? ` by ${S.me.full_name}` : ''}`,
    '',
  ].filter((l, i, a) => l !== '' || (i > 0 && a[i - 1] !== ''));
  const lines = head.map((l) => (l ? csv([], [{ label: l }]) : '')).join('\n');
  download(filename, `${lines}\n${csv(rows, cols)}`);
}

// Amount in words for vouchers (English, whole units + fils/cents).
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
function words(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
  if (n < 1000) return ONES[Math.floor(n / 100)] + ' hundred' + (n % 100 ? ' and ' + words(n % 100) : '');
  for (const [v, w] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]) {
    if (n >= v) return words(Math.floor(n / v)) + ' ' + w + (n % v ? (n % v < 100 ? ' and ' : ' ') + words(n % v) : '');
  }
  return '';
}
export function amountInWords(v, currency = 'AED') {
  const n = Math.round(Math.abs(+v || 0) * 100); const whole = Math.floor(n / 100); const frac = n % 100;
  const sub = currency === 'AED' ? 'fils' : 'cents';
  const s = `${currency} ${whole ? words(whole) : 'zero'}${frac ? ` and ${words(frac)} ${sub}` : ''} only`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}
