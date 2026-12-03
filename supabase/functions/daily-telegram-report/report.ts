// Builds the daily report text from the ai_reports views.
// Pure functions only (no network, no database) so they can be tested locally.

export type Num = number | string | null;

export interface Facts {
  date: string; // report day, YYYY-MM-DD in Dubai time
  fleet: { status: string; insurance_days_left: Num; registration_days_left: Num; plate: string; make: string; model: string }[];
  open_rentals: { ref: string; customer: string; car: string; status: string; overdue: boolean; days_overdue: Num; balance: Num; end_at: string }[];
  returned_unsettled: { ref: string; customer: string; balance: Num; deposit_held: Num }[];
  cash_yesterday: { kind: string; method: string; count: Num; amount_aed: Num }[];
  cash_7d: Num;
  cash_prev_7d: Num;
  open_fines: { kind: string; status: string; count: Num; amount_aed: Num }[];
  open_invoices: { past_due: boolean; total: Num }[];
  open_maintenance: { plate: string; car: string; days_open: Num }[];
}

const n = (v: Num) => Number(v ?? 0);
export const aed = (v: Num) => 'AED ' + Math.round(n(v)).toLocaleString('en-US');

export function buildLines(f: Facts) {
  const action: string[] = [];
  const overdue = f.open_rentals.filter((r) => r.overdue);
  for (const r of overdue.slice(0, 10)) {
    action.push(`${r.ref} ${r.car} (${r.customer}) ${n(r.days_overdue)}d overdue, owes ${aed(r.balance)}`);
  }
  if (overdue.length > 10) action.push(`+${overdue.length - 10} more overdue`);

  const dueToday = f.open_rentals.filter((r) => r.status === 'active' && !r.overdue && r.end_at.slice(0, 10) === f.date);
  if (dueToday.length) action.push(`${dueToday.length} car(s) due back today`);

  const owing = f.returned_unsettled.filter((r) => n(r.balance) > 0);
  if (owing.length) action.push(`${owing.length} returned rental(s) unpaid: ${aed(owing.reduce((s, r) => s + n(r.balance), 0))}`);
  const deposits = f.returned_unsettled.filter((r) => n(r.deposit_held) > 0);
  if (deposits.length) action.push(`${deposits.length} deposit(s) to return: ${aed(deposits.reduce((s, r) => s + n(r.deposit_held), 0))}`);

  for (const c of f.fleet) {
    for (const [label, days] of [['insurance', c.insurance_days_left], ['registration', c.registration_days_left]] as const) {
      if (days !== null && days !== undefined && n(days) <= 14) {
        action.push(`${c.make} ${c.model} ${c.plate} ${label} ${n(days) < 0 ? 'EXPIRED' : `expires in ${n(days)}d`}`);
      }
    }
  }
  const pastDue = f.open_invoices.filter((i) => i.past_due);
  if (pastDue.length) action.push(`${pastDue.length} invoice(s) past due: ${aed(pastDue.reduce((s, i) => s + n(i.total), 0))}`);

  const by = (s: string) => f.fleet.filter((c) => c.status === s).length;
  const longShop = f.open_maintenance.filter((m) => n(m.days_open) >= 7);
  const fleet = `${f.fleet.length} cars: ${by('rented')} out, ${by('available')} available, ${by('maintenance')} in workshop` +
    (longShop.length ? ` (${longShop.map((m) => `${m.plate} ${n(m.days_open)}d`).join(', ')})` : '') +
    `. ${f.open_rentals.filter((r) => r.status === 'booked').length} booked ahead.`;

  const sum = (kind: string) => f.cash_yesterday.filter((c) => c.kind === kind).reduce((s, c) => s + n(c.amount_aed), 0);
  const methods = ['cash', 'card', 'bank', 'cheque']
    .map((m) => [m, f.cash_yesterday.filter((c) => c.kind === 'payment' && c.method === m).reduce((s, c) => s + n(c.amount_aed), 0)] as const)
    .filter(([, v]) => v > 0).map(([m, v]) => `${m} ${Math.round(v).toLocaleString('en-US')}`);
  const cash = `${aed(sum('payment'))} received` + (methods.length ? ` (${methods.join(', ')})` : '') +
    `. Deposits in ${aed(sum('deposit'))}, out ${aed(sum('deposit_return'))}. Refunds ${aed(sum('refund'))}.`;

  const fineSum = (st: string) => f.open_fines.filter((x) => x.status === st);
  const cnt = (rows: { count: Num }[]) => rows.reduce((s, r) => s + n(r.count), 0);
  const amt = (rows: { amount_aed: Num }[]) => rows.reduce((s, r) => s + n(r.amount_aed), 0);
  const fines = `${cnt(fineSum('new'))} new (${aed(amt(fineSum('new')))}), ${cnt(fineSum('charged'))} charged not invoiced (${aed(amt(fineSum('charged')))}), ${cnt(fineSum('unmatched'))} unmatched.`;

  return {
    action,
    fleet,
    cash,
    fines,
  };
}

// The prompt for the one-line AI note. Only the summary numbers go to the AI.
export function aiPrompt(f: Facts, lines: ReturnType<typeof buildLines>): string {
  return [
    'You write one line for the owner of a small car rental company in Dubai, at the end of their daily Telegram report.',
    'Point out the single most useful thing to act on or notice today, based only on the data below. If nothing stands out, say so briefly.',
    'Rules: one sentence, at most 160 characters, plain words, no line breaks, no emoji, no greeting. Never invent numbers.',
    '',
    `Report lines: ${JSON.stringify(lines)}`,
    `Cash received last 7 days: ${aed(f.cash_7d)}; the 7 days before: ${aed(f.cash_prev_7d)}.`,
    `Open rentals: ${f.open_rentals.length}; open invoices: ${f.open_invoices.length}; cars in workshop: ${f.open_maintenance.length}.`,
  ].join('\n');
}

// Telegram allows 4,096 characters per message; the report is cut well before that.
export const TELEGRAM_LIMIT = 4096;

export function formatReport(f: Facts, lines: ReturnType<typeof buildLines>, note: string): string {
  const action = lines.action.length ? lines.action.map((a) => `• ${a}`).join('\n') : '• Nothing urgent.';
  const text = [
    `Anamira daily report, ${f.date}`,
    '',
    'Needs action',
    action,
    '',
    `Fleet: ${lines.fleet}`,
    `Cash yesterday: ${lines.cash}`,
    `Fines and Salik: ${lines.fines}`,
    '',
    `AI note: ${note.replace(/\s+/g, ' ').trim() || '-'}`,
  ].join('\n');
  return text.length > TELEGRAM_LIMIT - 96 ? text.slice(0, TELEGRAM_LIMIT - 120) + '\n… (cut, open the ERP for the rest)' : text;
}
