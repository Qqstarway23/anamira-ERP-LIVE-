import { assertEquals } from 'jsr:@std/assert@1';
import { buildLines, type Facts, param, templateParams } from './report.ts';

const base: Facts = {
  date: '2026-12-04', fleet: [], open_rentals: [], returned_unsettled: [], cash_yesterday: [],
  cash_7d: 0, cash_prev_7d: 0, open_fines: [], open_invoices: [], open_maintenance: [],
};

Deno.test('template values have no line breaks, tabs or long space runs', () => {
  assertEquals(param('a\nb\t\tc      d'), 'a b c d');
  assertEquals(param(''), '-');
  assertEquals(param('x'.repeat(50), 10).length, 10);
});

Deno.test('quiet day says nothing urgent', () => {
  assertEquals(buildLines(base).action, 'Nothing urgent.');
});

Deno.test('overdue, unpaid, deposit and expiry are flagged', () => {
  const f: Facts = {
    ...base,
    fleet: [{ plate: 'A 1', make: 'Nissan', model: 'Sentra', status: 'rented', insurance_days_left: 3, registration_days_left: 200 }],
    open_rentals: [{ ref: 'R-1', customer: 'Sam', car: 'Nissan Sentra', status: 'active', overdue: true, days_overdue: 2, balance: '450.00', end_at: '2026-12-02 10:00:00' }],
    returned_unsettled: [{ ref: 'R-2', customer: 'Lee', balance: '1200', deposit_held: '1000' }],
    cash_yesterday: [{ kind: 'payment', method: 'card', count: 1, amount_aed: '2750' }, { kind: 'payment', method: 'cash', count: 1, amount_aed: '1100' }],
  };
  const l = buildLines(f);
  assertEquals(l.action, 'R-1 Nissan Sentra (Sam) 2d overdue, owes AED 450; 1 returned rental(s) unpaid: AED 1,200; 1 deposit(s) to return: AED 1,000; Nissan Sentra A 1 insurance expires in 3d');
  assertEquals(l.cash, 'AED 3,850 received (cash 1,100, card 2,750). Deposits in AED 0, out AED 0. Refunds AED 0.');
});

Deno.test('whole message stays under the 1,024 character template limit', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ ref: `R-${i}`, customer: 'A very long customer name indeed', car: 'Mercedes-Benz G-Class', status: 'active', overdue: true, days_overdue: 9, balance: 99999, end_at: '2026-11-01' }));
  const params = templateParams({ ...base, open_rentals: many }, buildLines({ ...base, open_rentals: many }), 'n'.repeat(500));
  const fixed = 'Anamira daily report \nNeeds action: \nFleet: \nCash yesterday: \nFines and Salik: \nAI note: '.length;
  assertEquals(fixed + params.join('').length <= 1024, true);
});
