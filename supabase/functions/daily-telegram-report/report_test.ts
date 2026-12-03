import { assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { buildLines, type Facts, formatReport, TELEGRAM_LIMIT } from './report.ts';

const base: Facts = {
  date: '2026-12-04', fleet: [], open_rentals: [], returned_unsettled: [], cash_yesterday: [],
  cash_7d: 0, cash_prev_7d: 0, open_fines: [], open_invoices: [], open_maintenance: [],
};

Deno.test('quiet day says nothing urgent', () => {
  assertStringIncludes(formatReport(base, buildLines(base), 'All calm.'), '• Nothing urgent.');
});

Deno.test('overdue, unpaid, deposit and expiry are flagged, one per line', () => {
  const f: Facts = {
    ...base,
    fleet: [{ plate: 'A 1', make: 'Nissan', model: 'Sentra', status: 'rented', insurance_days_left: 3, registration_days_left: 200 }],
    open_rentals: [{ ref: 'R-1', customer: 'Sam', car: 'Nissan Sentra', status: 'active', overdue: true, days_overdue: 2, balance: '450.00', end_at: '2026-12-02 10:00:00' }],
    returned_unsettled: [{ ref: 'R-2', customer: 'Lee', balance: '1200', deposit_held: '1000' }],
    cash_yesterday: [{ kind: 'payment', method: 'card', count: 1, amount_aed: '2750' }, { kind: 'payment', method: 'cash', count: 1, amount_aed: '1100' }],
  };
  const l = buildLines(f);
  assertEquals(l.action, [
    'R-1 Nissan Sentra (Sam) 2d overdue, owes AED 450',
    '1 returned rental(s) unpaid: AED 1,200',
    '1 deposit(s) to return: AED 1,000',
    'Nissan Sentra A 1 insurance expires in 3d',
  ]);
  assertEquals(l.cash, 'AED 3,850 received (cash 1,100, card 2,750). Deposits in AED 0, out AED 0. Refunds AED 0.');
  assertStringIncludes(formatReport(f, l, 'Chase R-1\nfirst.'), '• 1 returned rental(s) unpaid: AED 1,200\n');
  assertStringIncludes(formatReport(f, l, 'Chase R-1\nfirst.'), 'AI note: Chase R-1 first.');
});

Deno.test('a huge day still fits in one Telegram message', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ ref: `R-${i}`, customer: 'A very long customer name indeed'.repeat(5), car: 'Mercedes-Benz G-Class', status: 'active', overdue: true, days_overdue: 9, balance: 99999, end_at: '2026-11-01' }));
  const f = { ...base, open_rentals: many };
  const text = formatReport(f, buildLines(f), 'n'.repeat(5000));
  assertEquals(text.length <= TELEGRAM_LIMIT, true);
});
