// Reports: monthly P&L-style summary and per-car performance. Everything exports to CSV.
import { html, icon, money, sum, num, plate, carName, todayISO, round2, groupBy, payBase, dateInput, fmtDate } from '../util.js';
import { t } from '../i18n.js';
import { table, plateTag, wireActions, openModal } from '../ui.js';
import { lookups } from '../schema.js';
import { S } from '../store.js';
import { printDoc, exportCsv } from './doc.js';

const monthKey = (d) => dateInput(d).slice(0, 7); // a timestamp's month in Dubai, a plain date's own month (v3.24)
const monthLabel = (k) => new Date(`${k}-01T00:00:00`).toLocaleString('en-US', { month: 'short', year: 'numeric' });

// v3.27: revenue counts rentals whose car went out (active, overdue or returned); a booking the car has not left for yet
// is not revenue. Each rental's amount is split into the part the customer paid and the part still owed; the owed part of
// a car that is still out past its return time is "Overdue", any other owed part is "Unpaid". Paid + Unpaid + Overdue = Revenue.
const counted = (r) => r.status !== 'cancelled' && r.status !== 'booked';
const isOverdue = (r) => r.status === 'active' && new Date(r.end_at) < new Date();
function split(r) {
  const amount = num(r.subtotal);
  const b = S.data.rental_balances.find((x) => x.rental_id === r.id) || {};
  const paid = round2(Math.min(amount, Math.max(0, num(b.paid))));
  const owed = round2(amount - paid);
  return { amount, paid, unpaid: isOverdue(r) ? 0 : owed, overdue: isOverdue(r) ? owed : 0 };
}
const splitSum = (rs) => {
  const parts = (rs || []).map(split);
  return { revenue: round2(sum(parts, 'amount')), paid: round2(sum(parts, 'paid')), unpaid: round2(sum(parts, 'unpaid')), overdue: round2(sum(parts, 'overdue')) };
};

function monthly() {
  const keys = []; const d = new Date(); d.setDate(1);
  for (let i = 5; i >= 0; i--) { const x = new Date(d.getFullYear(), d.getMonth() - i, 1); keys.push(monthKey(x)); }
  const rentals = groupBy(S.data.rentals.filter(counted), (r) => monthKey(r.start_at));
  const pays = groupBy(S.data.payments, (p) => monthKey(p.paid_at));
  const exps = groupBy(S.data.expenses, (e) => monthKey(e.spent_on));
  const maint = groupBy(S.data.maintenance, (m) => monthKey(m.opened_on));
  return keys.map((k) => {
    const { revenue, paid, unpaid, overdue } = splitSum(rentals[k]);
    const collected = sum(pays[k], (p) => (['payment', 'advance'].includes(p.kind) ? payBase(p) : p.kind === 'refund' ? -payBase(p) : 0));
    const costs = round2(sum(exps[k], 'amount') + sum(maint[k], 'cost'));
    return { k, count: (rentals[k] || []).length, revenue, paid, unpaid, overdue, collected, costs, net: round2(revenue - costs) };
  });
}

// v3.28: what a car's Cost is made of. Cost = every expense and every garage (maintenance) job entered against the car, from any
// date. The list is what the Cost cell opens, so a loss on a car can be read item by item. Revenue is not touched.
function costItems(vehicleId) {
  const sup = (id) => S.data.suppliers?.find((x) => x.id === id)?.name || '';
  const exps = S.data.expenses.filter((e) => e.vehicle_id === vehicleId).map((e) => ({
    date: e.spent_on, source: 'Expense', type: t(e.category), what: e.description || '',
    from: [sup(e.supplier_id), e.invoice_no ? `${t('Invoice no.')} ${e.invoice_no}` : ''].filter(Boolean).join(' · '), amount: num(e.amount) }));
  const jobs = S.data.maintenance.filter((m) => m.vehicle_id === vehicleId && num(m.cost) > 0).map((m) => ({
    date: m.opened_on, source: 'Maintenance', type: t(m.kind), what: m.description || '', from: m.vendor || '', amount: num(m.cost) }));
  return [...exps, ...jobs].sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
function costByType(items) {
  return Object.entries(groupBy(items, (i) => `${t(i.source)} · ${i.type}`))
    .map(([k, rs]) => ({ k, n: rs.length, amount: round2(sum(rs, 'amount')) })).sort((a, b) => b.amount - a.amount);
}
function openCost(v) {
  const items = costItems(v.id); const total = round2(sum(items, 'amount'));
  const car = perCar().find((r) => r.v.id === v.id);
  openModal({
    title: html`${t('Cost')} · ${plate(v)} ${carName(v)}`, wide: true,
    body: html`<p class="muted small">${t('Cost')} = ${t('Expenses')} + ${t('Maintenance')} entered for this car, all dates.
        ${t('Profit / loss')} = ${t('Revenue')} − ${t('Cost')}. It is not money a customer owes: that is the ${t('Unpaid')} column.</p>
      ${car ? html`<div class="kpis sm"><div class="kpi"><span>${t('Revenue')}</span><b>${money(car.revenue)}</b></div><div class="kpi"><span>${t('Cost')}</span><b>${money(car.cost)}</b></div>
        <div class="kpi"><span>${t('Profit / loss')}</span><b class="${car.net < 0 ? 'neg' : 'pos'}">${money(car.net)}</b></div><div class="kpi"><span>${t('Unpaid')}</span><b>${money(car.unpaid)}</b></div></div>` : ''}
      ${items.length ? html`<h3>${t('By type')}</h3>${table(costByType(items), [
        { label: 'Type', cell: (r) => r.k }, { label: 'Items', cell: (r) => r.n, cls: 'num' }, { label: 'Amount', cell: (r) => money(r.amount), cls: 'num' }])}
      <h3>${t('Every item')}</h3>${table(items, [
        { label: 'Date', cell: (r) => fmtDate(r.date) }, { label: 'From', cell: (r) => t(r.source) }, { label: 'Type', cell: (r) => r.type },
        { label: 'Description', cell: (r) => r.what || '—' }, { label: 'Supplier', cell: (r) => r.from || '—' },
        { label: 'Amount', cell: (r) => money(r.amount), cls: 'num' }])}
      <p style="text-align:end"><b>${t('Total')}: ${money(total)}</b></p>
      <div class="form-actions"><button class="btn ghost" data-cost-csv>${icon('download')} CSV</button><button class="btn primary" data-close>${t('Close')}</button></div>`
      : html`<p class="muted">${t('No costs entered for this car.')}</p>`}`,
    onMount: (w) => w.querySelector('[data-cost-csv]')?.addEventListener('click', () => exportCsv(`cost-${plate(v)}-${todayISO()}.csv`, `Cost · ${plate(v)} ${carName(v)}`, items, [
      { label: 'Date', key: 'date' }, { label: 'From', key: 'source' }, { label: 'Type', key: 'type' }, { label: 'Description', key: 'what' },
      { label: 'Supplier', key: 'from' }, { label: 'Amount', key: 'amount' }])),
  });
}

function perCar() {
  const since = new Date(Date.now() - 90 * 86400000);
  return S.data.vehicles.map((v) => {
    const rs = S.data.rentals.filter((r) => r.vehicle_id === v.id && counted(r));
    const recent = rs.filter((r) => new Date(r.end_at) > since);
    const daysOut = recent.reduce((a, r) => a + Math.max(0, (Math.min(Date.now(), new Date(r.returned_at || r.end_at)) - Math.max(since, new Date(r.start_at))) / 86400000), 0);
    const cost = sum(S.data.maintenance.filter((m) => m.vehicle_id === v.id), 'cost') + sum(S.data.expenses.filter((e) => e.vehicle_id === v.id), 'amount');
    const { revenue, paid, unpaid, overdue } = splitSum(rs);
    return { v, rentals: rs.length, revenue, paid, unpaid: round2(unpaid + overdue), cost: round2(cost), util: Math.min(100, Math.round((daysOut / 90) * 100)), net: round2(revenue - cost) };
  }).sort((a, b) => b.revenue - a.revenue);
}

export function render(root) {
  const m = monthly(); const cars = perCar();
  const max = Math.max(1, ...m.map((r) => Math.max(r.revenue, r.costs)));
  const showCosts = S.can('expenses', 'read');
  const splitCols = [{ label: 'Paid', cell: (r) => money(r.paid), cls: 'num' },
    { label: 'Unpaid', cell: (r) => (r.unpaid ? html`<b class="neg">${money(r.unpaid)}</b>` : money(0)), cls: 'num' },
    { label: 'Overdue', cell: (r) => (r.overdue ? html`<b class="neg">${money(r.overdue)}</b>` : money(0)), cls: 'num' }];
  root.innerHTML = html`
    <div class="page-head"><div><h1>${icon('chart-column')} ${t('Reports')}</h1><p class="muted">${t('Monthly summary')} · ${t('Revenue by car')}</p></div>
      <div class="head-actions"><button class="btn ghost" data-act="print">${icon('printer')} ${t('Print')}</button><button class="btn ghost" data-act="csv-month">${icon('download')} ${t('Monthly summary')}</button>
      <button class="btn ghost" data-act="csv-car">${icon('download')} ${t('Revenue by car')}</button></div></div>
    <section class="card"><header><h2>${t('Monthly summary')}</h2><div class="legend"><i class="active"></i>${t('Revenue')} ${showCosts ? html`<i class="overdue"></i>${t('Expenses')}` : ''}</div></header>
      <div class="bars">${m.map((r) => html`<div class="bar-col"><div class="bar-pair">
        <i class="rev" style="height:${((r.revenue / max) * 100).toFixed(1)}%" title="${money(r.revenue)}"></i>
        ${showCosts ? html`<i class="cost" style="height:${((r.costs / max) * 100).toFixed(1)}%" title="${money(r.costs)}"></i>` : ''}</div>
        <span>${monthLabel(r.k)}</span></div>`)}</div>
      ${table(m.slice().reverse(), [
        { label: 'Month', cell: (r) => monthLabel(r.k) }, { label: 'Rentals count', cell: (r) => r.count, cls: 'num' },
        { label: 'Revenue', cell: (r) => money(r.revenue), cls: 'num' }, ...splitCols,
        { label: 'Collected', cell: (r) => money(r.collected), cls: 'num' },
        ...(showCosts ? [{ label: 'Expenses', cell: (r) => money(r.costs), cls: 'num' }, { label: 'Net', cell: (r) => html`<b class="${r.net < 0 ? 'neg' : 'pos'}">${money(r.net)}</b>`, cls: 'num' }] : []),
      ])}
      <p class="muted small">${t('Revenue')} = amount (excl. ${t('VAT')}) of rentals whose car went out in the month; bookings not handed over yet are not counted.
        ${t('Revenue')} = ${t('Paid')} + ${t('Unpaid')} + ${t('Overdue')}: ${t('Paid')} is what the customer has paid towards it, ${t('Overdue')} is still owed on a car that is out past its return time, ${t('Unpaid')} is any other amount still owed.
        ${t('Collected')} = money received in the month (payments and advances, less refunds; deposits not counted).${showCosts ? ` ${t('Expenses')} = ${t('Expenses')} + ${t('Maintenance')}.` : ''}</p></section>
    <section class="card"><header><h2>${t('Revenue by car')}</h2><span class="muted small">${t('Utilisation')}: 90d</span></header>
      ${table(cars, [
        { label: 'Car', cell: (r) => html`${plateTag(r.v)} <small class="muted">${carName(r.v)}</small>` },
        { label: 'Rentals count', cell: (r) => r.rentals, cls: 'num' }, { label: 'Revenue', cell: (r) => money(r.revenue), cls: 'num' },
        { label: 'Paid', cell: (r) => money(r.paid), cls: 'num' }, { label: 'Unpaid', cell: (r) => (r.unpaid ? html`<b class="neg">${money(r.unpaid)}</b>` : money(0)), cls: 'num' },
        { label: 'Cost', cell: (r) => (showCosts && r.cost ? html`<button class="link" data-act="cost" data-id="${r.v.id}" title="${t('See what this cost is made of')}">${money(r.cost)}</button>` : money(r.cost)), cls: 'num' },
        { label: 'Profit / loss', cell: (r) => html`<b class="${r.net < 0 ? 'neg' : 'pos'}">${money(r.net)}</b>`, cls: 'num' },
        { label: 'Utilisation', cell: (r) => html`<div class="meter sm"><i style="width:${r.util}%"></i></div><small>${r.util}%</small>` },
      ])}
      <p class="muted small">${t('Cost')} = ${t('Expenses')} + ${t('Maintenance')} entered for the car, all dates (press an amount to see each item).
        ${t('Profit / loss')} = ${t('Revenue')} − ${t('Cost')}: red means the car has cost more than it has earned so far. It is not money a customer owes; that is ${t('Unpaid')}.</p></section>`.toString();
}

export function mountReports(root) {
  wireActions(root, {
    cost: (id) => { const v = S.data.vehicles.find((x) => x.id === id); if (v) openCost(v); },
    print: () => {
      const showCosts = S.can('expenses', 'read');
      printDoc('Management report · Monthly summary & revenue by car', '', html`<h3>Monthly summary</h3>${table(monthly().reverse(), [
        { label: 'Month', cell: (r) => monthLabel(r.k) }, { label: 'Rentals', cell: (r) => r.count, cls: 'num' },
        { label: 'Revenue', cell: (r) => money(r.revenue), cls: 'num' }, { label: 'Paid', cell: (r) => money(r.paid), cls: 'num' },
        { label: 'Unpaid', cell: (r) => money(r.unpaid), cls: 'num' }, { label: 'Overdue', cell: (r) => money(r.overdue), cls: 'num' },
        { label: 'Collected', cell: (r) => money(r.collected), cls: 'num' },
        ...(showCosts ? [{ label: 'Costs', cell: (r) => money(r.costs), cls: 'num' }, { label: 'Net', cell: (r) => money(r.net), cls: 'num' }] : [])])}
        <h3>Revenue by car</h3>${table(perCar(), [
        { label: 'Car', cell: (r) => `${plate(r.v)} ${carName(r.v)}` }, { label: 'Rentals', cell: (r) => r.rentals, cls: 'num' },
        { label: 'Revenue', cell: (r) => money(r.revenue), cls: 'num' }, { label: 'Paid', cell: (r) => money(r.paid), cls: 'num' },
        { label: 'Unpaid', cell: (r) => money(r.unpaid), cls: 'num' }, { label: 'Cost', cell: (r) => money(r.cost), cls: 'num' },
        { label: 'Profit / loss', cell: (r) => money(r.net), cls: 'num' }, { label: 'Utilisation 90d', cell: (r) => `${r.util}%`, cls: 'num' }])}`);
    },
    'csv-month': () => exportCsv(`monthly-${todayISO()}.csv`, 'Monthly summary', monthly(), [
      { label: 'Month', key: 'k' }, { label: 'Rentals', key: 'count' }, { label: 'Revenue', key: 'revenue' }, { label: 'Paid', key: 'paid' },
      { label: 'Unpaid', key: 'unpaid' }, { label: 'Overdue', key: 'overdue' }, { label: 'Collected', key: 'collected' },
      { label: 'Costs', key: 'costs' }, { label: 'Net', key: 'net' }]),
    'csv-car': () => exportCsv(`cars-${todayISO()}.csv`, 'Revenue by car', perCar(), [
      { label: 'Plate', csv: (r) => plate(r.v) }, { label: 'Car', csv: (r) => carName(r.v) }, { label: 'Rentals', key: 'rentals' },
      { label: 'Revenue', key: 'revenue' }, { label: 'Paid', key: 'paid' }, { label: 'Unpaid', key: 'unpaid' }, { label: 'Cost', key: 'cost' }, { label: 'Profit / loss', key: 'net' }, { label: 'Utilisation 90d %', key: 'util' }]),
  });
  render(root); return () => render(root);
}
