// Accounting engine for demo mode. It mirrors supabase/migrations/20261130000001_accounting.sql, which is the
// authority on the live system: same chart of accounts, posting accounts, posting rules, checks and reports.
import { uuid, round2, num, dateInput } from './util.js';
import { correctionIds } from './corrections.js';

const r2 = (v) => round2(v);
const day = (v) => (v ? dateInput(v) : ''); // plain date as is, timestamp in Dubai (v3.24)
const monthOf = (d) => `${String(d).slice(0, 7)}-01`;
const monthLabel = (d) => new Date(`${monthOf(d)}T12:00:00`).toLocaleString('en-US', { month: 'short', year: 'numeric' });
export const todayDxb = () => dateInput(new Date().toISOString());

// code, name, Arabic name, type, subtype, parent code (null = heading)
export const COA = [
  ['1000', 'Assets', 'الأصول', 'asset', 'other', null], ['2000', 'Liabilities', 'الخصوم', 'liability', 'other', null],
  ['3000', 'Equity', 'حقوق الملكية', 'equity', 'other', null], ['4000', 'Income', 'الإيرادات', 'income', 'other', null],
  ['5000', 'Expenses', 'المصروفات', 'expense', 'other', null],
  ['1010', 'Cash on hand', 'النقد في الصندوق', 'asset', 'cash', '1000'], ['1020', 'Bank account', 'الحساب البنكي', 'asset', 'bank', '1000'],
  ['1030', 'Card settlements (clearing)', 'تسويات البطاقات', 'asset', 'bank', '1000'],
  ['1100', 'Accounts receivable · customers', 'ذمم العملاء المدينة', 'asset', 'receivable', '1000'],
  ['1150', 'Employee receivables', 'ذمم الموظفين', 'asset', 'current_asset', '1000'], ['1160', 'Other receivables', 'ذمم مدينة أخرى', 'asset', 'current_asset', '1000'],
  ['1200', 'VAT recoverable (input)', 'ضريبة المدخلات القابلة للاسترداد', 'asset', 'vat_input', '1000'],
  ['1300', 'Prepaid expenses', 'مصروفات مدفوعة مقدمًا', 'asset', 'current_asset', '1000'],
  ['1500', 'Vehicles', 'المركبات', 'asset', 'fixed_asset', '1000'], ['1510', 'Furniture & equipment', 'الأثاث والمعدات', 'asset', 'fixed_asset', '1000'],
  ['1520', 'Computers & IT', 'أجهزة الحاسوب', 'asset', 'fixed_asset', '1000'], ['1530', 'Leasehold improvements', 'تحسينات المباني المستأجرة', 'asset', 'fixed_asset', '1000'],
  ['1590', 'Accumulated depreciation', 'مجمع الإهلاك', 'asset', 'accumulated_depreciation', '1000'],
  ['2100', 'Accounts payable · suppliers', 'ذمم الموردين الدائنة', 'liability', 'payable', '2000'],
  ['2150', 'Accrued expenses', 'مصروفات مستحقة', 'liability', 'current_liability', '2000'],
  ['2200', 'VAT payable (output)', 'ضريبة المخرجات المستحقة', 'liability', 'vat_output', '2000'],
  ['2300', 'Customer advances', 'دفعات مقدمة من العملاء', 'liability', 'current_liability', '2000'],
  ['2310', 'Security deposits held', 'تأمينات مستلمة', 'liability', 'current_liability', '2000'],
  ['2400', 'Loans', 'القروض', 'liability', 'long_term_liability', '2000'], ['2500', 'Salaries payable', 'رواتب مستحقة', 'liability', 'current_liability', '2000'],
  ['3100', "Owner's capital", 'رأس المال', 'equity', 'equity', '3000'], ['3200', "Owner's drawings", 'مسحوبات المالك', 'equity', 'equity', '3000'],
  ['3800', 'Opening balance equity', 'أرصدة افتتاحية', 'equity', 'equity', '3000'], ['3900', 'Retained earnings', 'الأرباح المحتجزة', 'equity', 'retained_earnings', '3000'],
  ['4100', 'Rental income', 'إيرادات التأجير', 'income', 'income', '4000'], ['4200', 'Fines & tolls recharged', 'مخالفات ورسوم معاد تحميلها', 'income', 'income', '4000'],
  ['4300', 'Damage recovery', 'تعويضات الأضرار', 'income', 'income', '4000'], ['4400', 'Fuel & other charges', 'رسوم الوقود وغيرها', 'income', 'income', '4000'],
  ['4900', 'Other income', 'إيرادات أخرى', 'income', 'other_income', '4000'], ['4950', 'Gain on asset disposal', 'أرباح بيع الأصول', 'income', 'other_income', '4000'],
  ['5100', 'Repairs & maintenance', 'الإصلاح والصيانة', 'expense', 'expense', '5000'], ['5200', 'Fuel', 'الوقود', 'expense', 'expense', '5000'],
  ['5300', 'Salaries & wages', 'الرواتب والأجور', 'expense', 'expense', '5000'], ['5400', 'Rent', 'الإيجار', 'expense', 'expense', '5000'],
  ['5450', 'Utilities', 'المرافق', 'expense', 'expense', '5000'], ['5500', 'Insurance', 'التأمين', 'expense', 'expense', '5000'],
  ['5600', 'Registration & licensing', 'التسجيل والتراخيص', 'expense', 'expense', '5000'], ['5650', 'Vehicle leasing', 'استئجار المركبات', 'expense', 'expense', '5000'],
  ['5700', 'Fines & tolls', 'المخالفات والرسوم', 'expense', 'expense', '5000'], ['5750', 'Marketing', 'التسويق', 'expense', 'expense', '5000'],
  ['5800', 'Office & administration', 'مصروفات إدارية', 'expense', 'expense', '5000'], ['5850', 'Depreciation', 'الإهلاك', 'expense', 'expense', '5000'],
  ['5900', 'Other expenses', 'مصروفات أخرى', 'expense', 'expense', '5000'], ['5950', 'Loss on asset disposal', 'خسائر بيع الأصول', 'expense', 'expense', '5000'],
];
export const MAPPINGS = [
  ['cash_cash', 'Cash payments and receipts', '1010'], ['cash_bank', 'Bank transfers', '1020'], ['cash_cheque', 'Cheques', '1020'], ['cash_card', 'Card payments', '1030'],
  ['ar', 'Customer receivables', '1100'], ['cust_advances', 'Customer advances', '2300'], ['deposits_held', 'Security deposits', '2310'],
  ['ap', 'Supplier payables', '2100'], ['emp_receivable', 'Employee receivables', '1150'], ['vat_output', 'VAT on sales (output)', '2200'],
  ['vat_input', 'VAT on purchases (input)', '1200'], ['loans', 'Loans', '2400'],
  ['inc_rental', 'Rental agreements', '4100'], ['inc_invoice_rental', 'Invoices · rental', '4100'], ['inc_invoice_fines', 'Invoices · fines & tolls', '4200'],
  ['inc_invoice_damage', 'Invoices · damage', '4300'], ['inc_invoice_fuel', 'Invoices · fuel', '4400'], ['inc_invoice_other', 'Invoices · other', '4900'],
  ['vr_other', 'Receipt vouchers · other income', '4900'],
  ['bill_maintenance', 'Bills · maintenance', '5100'], ['bill_parts', 'Bills · parts', '5100'], ['bill_tyres', 'Bills · tyres', '5100'],
  ['bill_insurance', 'Bills · insurance', '5500'], ['bill_registration', 'Bills · registration', '5600'], ['bill_leasing', 'Bills · leasing', '5650'],
  ['bill_fuel', 'Bills · fuel', '5200'], ['bill_rent', 'Bills · rent', '5400'], ['bill_utilities', 'Bills · utilities', '5450'],
  ['bill_marketing', 'Bills · marketing', '5750'], ['bill_office', 'Bills · office', '5800'], ['bill_other', 'Bills · other', '5900'],
  ['exp_fuel', 'Expenses · fuel', '5200'], ['exp_salary', 'Expenses · salary', '5300'], ['exp_rent', 'Expenses · rent', '5400'],
  ['exp_utilities', 'Expenses · utilities', '5450'], ['exp_insurance', 'Expenses · insurance', '5500'], ['exp_registration', 'Expenses · registration', '5600'],
  ['exp_marketing', 'Expenses · marketing', '5750'], ['exp_office', 'Expenses · office', '5800'], ['exp_other', 'Expenses · other', '5900'],
  ['vp_salary', 'Payment vouchers · salary', '5300'], ['vp_reimbursement', 'Payment vouchers · reimbursement', '5900'],
  ['vp_expense', 'Payment vouchers · expense', '5900'], ['vp_other', 'Payment vouchers · other', '5900'],
  ['asset_purchase', 'Payment vouchers · asset purchase', '1510'], ['fines_staff', 'Fines charged to employees (recovers fines cost)', '5700'],
  ['fa_vehicle', 'Fixed assets · vehicles', '1500'], ['fa_furniture', 'Fixed assets · furniture', '1510'], ['fa_equipment', 'Fixed assets · equipment', '1510'],
  ['fa_computer', 'Fixed assets · computers', '1520'], ['fa_leasehold', 'Fixed assets · leasehold', '1530'], ['fa_other', 'Fixed assets · other', '1510'],
  ['acc_dep', 'Accumulated depreciation', '1590'], ['dep_expense', 'Depreciation expense', '5850'],
  ['asset_disposal', 'Asset sale amounts due', '1160'], ['gain_disposal', 'Gain on disposal', '4950'], ['loss_disposal', 'Loss on disposal', '5950'],
];
export const SUBTYPES = {
  asset: ['cash', 'bank', 'receivable', 'current_asset', 'vat_input', 'fixed_asset', 'accumulated_depreciation', 'other'],
  liability: ['payable', 'current_liability', 'vat_output', 'long_term_liability', 'other'],
  equity: ['equity', 'retained_earnings', 'other'], income: ['income', 'other_income', 'other'], expense: ['expense', 'other'],
};
// A sub-type that fits the classification, else 'other' (fits every classification).
export const fitSubtype = (type, subtype) => ((SUBTYPES[type] || []).includes(subtype) ? subtype : 'other');
// v3.47 (private.is_expense_paid_from): an expense is paid from cash, a bank, or an owner's current account (equity)
const isPaidFrom = (a) => !!a && (['cash', 'bank'].includes(a.subtype) || (a.type === 'equity' && a.subtype === 'equity' && a.postable));
export const CATEGORY_CODES = ['1000', '2000', '3000', '4000', '5000'];
export const cashFlowSection = (subtype) => (['cash', 'bank'].includes(subtype) ? 'cash'
  : ['fixed_asset', 'accumulated_depreciation'].includes(subtype) ? 'investing'
    : ['equity', 'retained_earnings', 'long_term_liability'].includes(subtype) ? 'financing' : 'operating');

export function seedAccounting(at) {
  const accounts = []; const byCode = {};
  for (const [code, name, name_ar, type, subtype, parent] of COA) {
    const a = { id: uuid(), code, name, name_ar, type, subtype, parent_id: parent ? byCode[parent].id : null, postable: !!parent, is_category: !parent, active: true,
      bank_name: '', account_number: '', description: '', created_at: at };
    byCode[code] = a; accounts.push(a);
  }
  const gl_mappings = MAPPINGS.map(([key, label, code], i) => ({ key, label, account_id: byCode[code].id, sort: i + 1 }));
  const currencies = [{ code: 'AED', name: 'UAE dirham', rate: 1, active: true }, { code: 'USD', name: 'US dollar', rate: 3.6725, active: true }];
  return { accounts, gl_mappings, currencies, fiscal_periods: [], journals: [], journal_lines: [], allocations: [], assets: [], attachments: [] };
}

// ctx: { role(), me(), hasRole(...roles) }
export function createGL(db, ctx) {
  const err = (m) => { throw new Error(m); };
  const acc = (id) => db.accounts.find((a) => a.id === id);
  const accCode = (code) => db.accounts.find((a) => a.code === code);
  const base = () => db.settings?.currency || 'AED';
  const linesOf = (jid) => db.journal_lines.filter((l) => l.journal_id === jid);
  const live = (type, id) => db.journals.find((j) => j.source_type === type && j.source_id === String(id) && j.status === 'posted' && !j.reversal_of);

  const periodOpen = (d) => !db.fiscal_periods.some((f) => f.month === monthOf(d) && f.status === 'closed');
  const checkPeriod = (d) => {
    if (!d) err('The entry needs a date');
    if (!periodOpen(d)) err(`The accounting period ${monthLabel(d)} is closed. Use a date in an open period, or ask an admin to reopen ${monthLabel(d)}.`);
  };
  const gl = (key) => db.gl_mappings.find((m) => m.key === key)?.account_id || err(`Posting account "${key}" is not set (Accounting setup → Posting accounts)`);
  const cashAcct = (id, method) => {
    if (id) { if (!['cash', 'bank'].includes(acc(id)?.subtype)) err('The paid-from / received-into account must be a cash or bank account'); return id; }
    return gl(`cash_${method || 'cash'}`);
  };
  const jl = (a, dr, cr, memo = '', d = {}) => {
    const net = r2(num(dr) - num(cr));
    return { account_id: a, debit: Math.max(net, 0), credit: Math.max(-net, 0), memo: String(memo || '').slice(0, 200), branch_id: d.b || null,
      vehicle_id: d.v || null, customer_id: d.cu || null, supplier_id: d.s || null, employee_id: d.e || null, asset_id: d.fa || null, tax_base: r2(d.t || 0) };
  };
  const norm = (lines, dims = true) => JSON.stringify(lines.filter((l) => r2(l.debit) > 0 || r2(l.credit) > 0)
    .map((l) => [l.account_id, r2(l.debit), r2(l.credit), dims ? l.branch_id : null, dims ? l.vehicle_id : null, l.customer_id, l.supplier_id, l.employee_id, l.asset_id, r2(l.tax_base)])
    .map((x) => JSON.stringify(x)).sort());

  function newJournal(h) {
    const j = { id: uuid(), ref: `JV-${db.seq.journal++}`, entry_date: h.entry_date, reference: String(h.reference || '').slice(0, 60),
      description: String(h.description || '').slice(0, 300), source_type: h.source_type || 'manual', source_id: h.source_id ?? null,
      source_ref: String(h.source_ref || '').slice(0, 60), status: 'draft', total: 0, reversal_of: h.reversal_of || null, reversed_by: null,
      reversal_reason: h.reversal_reason || '', created_by: ctx.me(), created_at: new Date().toISOString(), submitted_by: null, submitted_at: null,
      approved_by: null, approved_at: null, posted_by: null, posted_at: null, deleted_at: null, deleted_by: null, delete_reason: '' };
    db.journals.unshift(j); return j;
  }
  function addLines(j, lines) {
    lines.filter((l) => r2(l.debit) > 0 || r2(l.credit) > 0).forEach((l, i) => {
      const a = acc(l.account_id);
      if (!a || !a.active || !a.postable) err('Pick an active account that is not a heading');
      db.journal_lines.push({ ...l, id: uuid(), journal_id: j.id, line_no: i + 1, debit: r2(l.debit), credit: r2(l.credit) });
    });
  }
  // the checks of journals_guard() when an entry is submitted or posted
  function setStatus(j, status) {
    const ok = (j.status === 'draft' && ['pending', 'posted'].includes(status)) || (j.status === 'pending' && ['draft', 'posted'].includes(status));
    if (!ok) err(`Cannot move journal entry ${j.ref} from ${j.status} to ${status}`);
    if (status !== 'draft') {
      const ls = linesOf(j.id); const dr = r2(ls.reduce((s, l) => s + num(l.debit), 0)); const cr = r2(ls.reduce((s, l) => s + num(l.credit), 0));
      if (ls.length < 2) err('A journal entry needs at least two lines');
      if (dr !== cr) err(`Journal entry ${j.ref} is not balanced: debits ${dr.toFixed(2)} and credits ${cr.toFixed(2)} (difference ${(dr - cr).toFixed(2)})`);
      if (dr <= 0) err(`Journal entry ${j.ref} has no amounts`);
      const bad = [...new Set(ls.map((l) => acc(l.account_id)).filter((a) => !a.active || !a.postable).map((a) => a.code))];
      if (bad.length) err(`Accounts ${bad.join(', ')} are inactive or are headings: they cannot be posted to`);
      checkPeriod(j.entry_date);
      j.total = dr;
    }
    if (status === 'posted') { j.posted_at = new Date().toISOString(); j.posted_by = ctx.me(); }
    if (status === 'pending') { j.submitted_at = new Date().toISOString(); j.submitted_by = ctx.me(); }
    if (status === 'draft') { j.submitted_at = null; j.submitted_by = null; }
    j.status = status; j.updated_at = new Date().toISOString();
  }
  function reverse(jid, reason, date) {
    const j = db.journals.find((x) => x.id === jid) || err('Journal entry not found');
    if (j.status !== 'posted') err(`Journal entry ${j.ref} is ${j.status} and cannot be reversed`);
    if (j.reversal_of) err(`${j.ref} is itself a reversal and cannot be reversed`);
    const d = date || (periodOpen(j.entry_date) ? j.entry_date : todayDxb());
    const r = newJournal({ entry_date: d, reference: j.ref, description: `Reversal of ${j.ref}${reason ? `: ${reason}` : ''}`, source_type: j.source_type,
      source_id: j.source_id, source_ref: j.source_ref, reversal_of: j.id, reversal_reason: reason || '' });
    addLines(r, linesOf(j.id).map((l) => ({ ...l, debit: l.credit, credit: l.debit, tax_base: -num(l.tax_base) })));
    setStatus(r, 'posted');
    j.status = 'reversed'; j.reversed_by = r.id;
    return r.id;
  }
  function sync(type, id, date, ref, desc, lines, dims = true) {
    const want = lines.filter((l) => r2(l.debit) > 0 || r2(l.credit) > 0);
    const cur = live(type, id);
    if (cur) {
      if (cur.entry_date === date && norm(linesOf(cur.id), dims) === norm(want, dims)) return cur.id;
      // v3.24: the reason says what changed (the database also names who)
      const dmy = (d) => d.split('-').reverse().join('-');
      const tot = (ls) => r2(ls.reduce((s, l) => s + num(l.debit), 0));
      // a deleted document has no date: only a change needs the "what changed" words
      const what = !want.length ? '' : [cur.entry_date !== date ? `date ${dmy(cur.entry_date)} → ${dmy(date)}` : '', tot(linesOf(cur.id)) !== tot(want) ? `amount ${tot(linesOf(cur.id))} → ${tot(want)}` : ''].filter(Boolean).join(', ');
      reverse(cur.id, want.length ? `Document changed: ${what || 'account, car or other details'}` : 'Document voided, cancelled or deleted');
    }
    if (!want.length) return null;
    const j = newJournal({ entry_date: date, reference: ref, description: desc, source_type: type, source_id: String(id), source_ref: ref });
    addLines(j, want); setStatus(j, 'posted');
    return j.id;
  }

  // ── what each document posts (same rules as private.gl_post_*) ──
  const find = (t, id) => db[t].find((r) => r.id === id);
  const total = (x) => r2(num(x.amount) + num(x.vat));
  const POST = {
    rentals(id) {
      const r = find('rentals', id); let ln = [];
      if (r && r.status === 'returned' && num(r.total) > 0) {
        const d = { b: r.branch_out_id, v: r.vehicle_id };
        ln = [jl(gl('ar'), r.total, 0, `Agreement ${r.ref}`, { ...d, cu: r.customer_id }), jl(gl('inc_rental'), 0, r.subtotal, `Rental ${r.days} d`, d),
          jl(gl('vat_output'), 0, r.vat, `VAT ${r.vat_rate}%`, { ...d, t: r.subtotal })];
      }
      sync('rental', id, day(r?.returned_at || r?.end_at || new Date().toISOString()), r?.ref, `Rental agreement ${r?.ref || ''}`, ln);
    },
    invoices(id) {
      const i = find('invoices', id); let ln = [];
      if (i && i.status === 'open' && total(i) > 0) {
        const r = find('rentals', i.rental_id); const d = { b: r?.branch_out_id, v: r?.vehicle_id };
        ln = [jl(gl('ar'), total(i), 0, `Invoice ${i.ref}`, { ...d, cu: i.customer_id }), jl(gl(`inc_invoice_${i.kind}`), 0, i.amount, i.description, d),
          jl(gl('vat_output'), 0, i.vat, `VAT ${num(i.vat_rate)}%`, { ...d, t: num(i.vat) > 0 ? num(i.taxable_amount ?? i.amount) : 0 })];
      }
      sync('invoice', id, i?.issued_on, i?.ref, `Invoice ${i?.ref || ''} · ${i?.description || ''}`, ln, false);
    },
    payments(id) {
      const p = find('payments', id); let ln = [];
      if (p && p.status !== 'cancelled') {
        const r = find('rentals', p.rental_id); const d = { b: r?.branch_out_id, v: r?.vehicle_id };
        const cash = cashAcct(p.cash_account_id, p.method);
        const other = gl({ payment: 'ar', refund: 'ar', advance: 'cust_advances' }[p.kind] || 'deposits_held');
        const amt = num(p.amount_base);
        ln = ['payment', 'advance', 'deposit'].includes(p.kind)
          ? [jl(cash, amt, 0, `${p.ref} ${p.method}`, d), jl(other, 0, amt, r?.ref || p.kind, { ...d, cu: p.customer_id })]
          : [jl(other, amt, 0, r?.ref || p.kind, { ...d, cu: p.customer_id }), jl(cash, 0, amt, `${p.ref} ${p.method}`, d)];
      }
      sync('payment', id, day(p?.paid_at || new Date().toISOString()), p?.ref, `Customer ${String(p?.kind || '').replace('_', ' ')} ${p?.ref || ''}`, ln, false);
      db.allocations.filter((a) => a.payment_id === id).forEach((a) => POST.allocations(a.id));
    },
    allocations(id) {
      const a = find('allocations', id); let ln = []; const p = a && find('payments', a.payment_id); const i = a && find('invoices', a.invoice_id);
      if (a && p && p.kind === 'advance' && p.status !== 'cancelled') {
        ln = [jl(gl('cust_advances'), a.amount, 0, `Advance ${p.ref}`, { cu: p.customer_id }), jl(gl('ar'), 0, a.amount, `Invoice ${i?.ref}`, { cu: p.customer_id })];
      }
      sync('allocation', id, a?.allocated_on || todayDxb(), `${p?.ref || ''} → ${i?.ref || ''}`, 'Advance used on invoice', ln);
    },
    bills(id) {
      const b = find('bills', id); let ln = [];
      if (b && b.status === 'open' && total(b) > 0) {
        const br = find('vehicles', b.vehicle_id)?.branch_id;
        ln = [jl(b.account_id || gl(`bill_${b.category}`), b.amount, 0, b.description || b.category, { b: br, v: b.vehicle_id, s: b.supplier_id }),
          jl(gl('vat_input'), b.vat, 0, 'VAT', { v: b.vehicle_id, s: b.supplier_id, t: b.amount }),
          jl(supplierAp(b.supplier_id), 0, total(b), `Bill ${b.ref}${b.bill_no ? ` / ${b.bill_no}` : ''}`, { s: b.supplier_id })];
      }
      sync('bill', id, b?.bill_date, b?.ref, `Supplier bill ${b?.ref || ''}`, ln);
    },
    expenses(id) {
      const e = find('expenses', id); let ln = [];
      if (e && total(e) > 0) {
        const d = { b: find('vehicles', e.vehicle_id)?.branch_id, v: e.vehicle_id };
        // v3.16: the expense and VAT lines carry the supplier (none on expenses saved before)
        ln = [jl(e.account_id || gl(`exp_${e.category}`), e.amount, 0, e.description || e.category, { ...d, s: e.supplier_id }), jl(gl('vat_input'), e.vat, 0, 'VAT', { ...d, s: e.supplier_id, t: e.amount }),
          jl(isPaidFrom(acc(e.cash_account_id)) ? e.cash_account_id : cashAcct(e.cash_account_id, e.method), 0, total(e), e.method, d)];
      }
      const sup = e?.supplier_id ? find('suppliers', e.supplier_id)?.name : '';
      // v3.21: an operational car is named in the description only (it is not a fleet car, so no car cost centre)
      const o = e?.operational_car_id ? (db.operational_cars || []).find((x) => x.id === e.operational_car_id) : null;
      const oc = o ? `${[o.make, o.model, o.year].filter(Boolean).join(' ')}${o.plate ? ` · ${o.plate}` : ''}` : '';
      sync('expense', id, e?.spent_on, `EXP ${e?.category || ''}`, `Expense · ${[sup, e?.invoice_no, e?.car_text, oc, e?.description].filter(Boolean).join(' · ')}`.slice(0, 300), ln);
    },
    vouchers(id) {
      const v = find('vouchers', id); let ln = [];
      if (v && v.status === 'posted') {
        const cash = cashAcct(v.cash_account_id, v.method); const other = voucherCounter(v);
        const party = v.party_type === 'supplier' ? find('suppliers', v.supplier_id)?.name : v.party_type === 'employee' ? find('employees', v.employee_id)?.full_name : v.party_name;
        const d = { s: v.supplier_id, e: v.employee_id }; const memo = `${v.purpose} · ${party || ''}`; const cm = `${v.method}${v.cheque_no ? ` ${v.cheque_no}` : ''}`;
        ln = v.direction === 'payment' ? [jl(other, v.amount_base, 0, memo, d), jl(cash, 0, v.amount_base, cm)] : [jl(cash, v.amount_base, 0, cm), jl(other, 0, v.amount_base, memo, d)];
      }
      sync('voucher', id, v?.paid_on, v?.ref, `${v?.direction === 'payment' ? 'Payment' : 'Receipt'} voucher ${v?.ref || ''}`, ln);
    },
    fines(id) {
      const f = find('fines', id); let ln = [];
      if (f && f.status === 'employee' && f.employee_id && num(f.amount) > 0) {
        ln = [jl(gl('emp_receivable'), f.amount, 0, `${f.kind} ${f.reference}`, { v: f.vehicle_id, e: f.employee_id }), jl(gl('fines_staff'), 0, f.amount, `${f.kind} ${f.reference}`, { v: f.vehicle_id })];
      }
      sync('fine', id, day(f?.occurred_at || new Date().toISOString()), f?.reference || f?.kind, `Fine charged to employee · ${f?.kind || ''} ${f?.reference || ''}`, ln);
    },
  };
  // v3.48: the supplier's own payable account, else the usual one (private.supplier_ap)
  const supplierAp = (id) => find('suppliers', id)?.payable_account_id || gl('ap');
  function voucherCounter(v) {
    if (v.account_id) return v.account_id;
    if (v.direction === 'payment') {
      if (v.party_type === 'supplier' && ['bill', 'advance', 'refund', 'other'].includes(v.purpose)) return supplierAp(v.supplier_id);
      if (v.party_type === 'employee' && v.purpose === 'advance') return gl('emp_receivable');
      return gl({ salary: 'vp_salary', rent: 'exp_rent', loan: 'loans', asset: 'asset_purchase', reimbursement: 'vp_reimbursement', deposit: 'deposits_held', expense: 'vp_expense' }[v.purpose] || 'vp_other');
    }
    if (v.party_type === 'supplier') return supplierAp(v.supplier_id);
    if (v.party_type === 'employee' && ['recovery', 'advance', 'refund', 'other'].includes(v.purpose)) return gl('emp_receivable');
    return gl({ loan: 'loans', deposit: 'deposits_held', asset: 'asset_disposal' }[v.purpose] || 'vr_other');
  }
  const syncDoc = (table, id) => POST[table]?.(id);
  function postAll() {
    const before = db.journals.filter((j) => j.status === 'posted' && !j.reversal_of).length;
    const un = (t, id) => !live(t, id);
    db.rentals.filter((r) => r.status === 'returned' && num(r.total) > 0 && un('rental', r.id)).sort((a, b) => String(a.returned_at).localeCompare(String(b.returned_at))).forEach((r) => POST.rentals(r.id));
    db.invoices.filter((i) => i.status === 'open' && un('invoice', i.id)).forEach((i) => POST.invoices(i.id));
    db.payments.filter((p) => p.status !== 'cancelled' && un('payment', p.id)).sort((a, b) => String(a.paid_at).localeCompare(String(b.paid_at))).forEach((p) => POST.payments(p.id));
    db.bills.filter((b) => b.status === 'open' && un('bill', b.id)).forEach((b) => POST.bills(b.id));
    db.expenses.filter((e) => un('expense', e.id)).forEach((e) => POST.expenses(e.id));
    db.vouchers.filter((v) => v.status === 'posted' && un('voucher', v.id)).forEach((v) => POST.vouchers(v.id));
    db.fines.filter((f) => f.status === 'employee' && un('fine', f.id)).forEach((f) => POST.fines(f.id));
    return db.journals.filter((j) => j.status === 'posted' && !j.reversal_of).length - before;
  }

  // ── allocations and document rules (same as the SQL triggers) ──
  const invoiceAllocated = (iid, except) => r2(db.allocations.filter((a) => a.invoice_id === iid && a.id !== except && find('payments', a.payment_id)?.status !== 'cancelled').reduce((s, a) => s + num(a.amount), 0));
  const paymentAllocated = (pid, except) => r2(db.allocations.filter((a) => a.payment_id === pid && a.id !== except).reduce((s, a) => s + num(a.amount), 0));
  const billAllocated = (bid, except) => r2(db.allocations.filter((a) => a.bill_id === bid && a.id !== except && find('vouchers', a.voucher_id)?.status !== 'cancelled').reduce((s, a) => s + num(a.amount), 0));
  const voucherAllocated = (vid, except) => r2(db.allocations.filter((a) => a.voucher_id === vid && a.id !== except).reduce((s, a) => s + num(a.amount), 0));
  function checkAllocation(a) {
    if (!(num(a.amount) > 0)) err('Amount must be more than zero');
    if (a.payment_id) {
      const p = find('payments', a.payment_id); const i = find('invoices', a.invoice_id);
      if (!p || !i) err('Pick the payment and the invoice');
      if (p.status === 'cancelled') err(`Payment ${p.ref} is cancelled`);
      if (!['payment', 'advance'].includes(p.kind)) err('Only a payment or an advance can settle an invoice');
      if (i.status !== 'open') err(`Invoice ${i.ref} is void`);
      if (p.customer_id !== i.customer_id) err(`Payment ${p.ref} and invoice ${i.ref} belong to different customers`);
      const leftDoc = r2(total(i) - invoiceAllocated(i.id, a.id)); const leftPay = r2(num(p.amount_base) - paymentAllocated(p.id, a.id));
      if (num(a.amount) > leftDoc) err(`Invoice ${i.ref} has only ${leftDoc.toFixed(2)} outstanding`);
      if (num(a.amount) > leftPay) err(`Payment ${p.ref} has only ${leftPay.toFixed(2)} left to allocate`);
      if (db.allocations.some((x) => x.id !== a.id && x.payment_id === a.payment_id && x.invoice_id === a.invoice_id)) err('This payment is already allocated to that document: change the existing line instead.');
    } else {
      const v = find('vouchers', a.voucher_id); const b = find('bills', a.bill_id);
      if (!v || !b) err('Pick the voucher and the bill');
      if (v.status === 'cancelled') err(`Voucher ${v.ref} is cancelled`);
      if (v.direction !== 'payment' || v.party_type !== 'supplier') err('Only a payment voucher to a supplier can settle a bill');
      if (b.status !== 'open') err(`Bill ${b.ref} is void`);
      if (v.supplier_id !== b.supplier_id) err(`Voucher ${v.ref} and bill ${b.ref} belong to different suppliers`);
      const leftDoc = r2(total(b) - billAllocated(b.id, a.id)); const leftPay = r2(num(v.amount_base) - voucherAllocated(v.id, a.id));
      if (num(a.amount) > leftDoc) err(`Bill ${b.ref} has only ${leftDoc.toFixed(2)} outstanding`);
      if (num(a.amount) > leftPay) err(`Voucher ${v.ref} has only ${leftPay.toFixed(2)} left to allocate`);
      if (db.allocations.some((x) => x.id !== a.id && x.voucher_id === a.voucher_id && x.bill_id === a.bill_id)) err('This payment is already allocated to that document: change the existing line instead.');
    }
  }
  const fx = (cur, rate, amount) => {
    let f;
    if (!cur || cur === base()) f = 1;
    else if (!rate || num(rate) === 1) f = db.currencies.find((c) => c.code === cur)?.rate || err(`Currency ${cur} is not in the currency list`);
    else f = num(rate);
    return { fx_rate: num(f), amount_base: r2(num(amount) * num(f)) };
  };
  const isExpenseOrAsset = (id) => { const a = acc(id); return a && ['expense', 'asset'].includes(a.type) && !['cash', 'bank', 'receivable', 'vat_input'].includes(a.subtype); };
  const EXP_CATS = ['fuel', 'salary', 'rent', 'utilities', 'insurance', 'registration', 'marketing', 'office', 'other'];
  // before-write rules for documents; prev is null for a new row
  function before(table, next, prev) {
    if (table === 'payments') {
      if (next.kind === 'advance' && next.rental_id) err('An advance is money received before any agreement or invoice: leave the rental empty, or choose "payment"');
      if (prev?.status === 'cancelled') err(`Payment ${prev.ref} is cancelled and cannot be changed`);
      if (!prev) { next.status = 'posted'; next.cancel_reason = ''; next.cancelled_at = null; next.cancelled_by = null; } else { next.status = prev.status; }
      next.currency ||= base(); Object.assign(next, fx(next.currency, next.fx_rate, next.amount));
      if (prev && next.amount_base < paymentAllocated(prev.id)) err(`Payment ${prev.ref} is allocated to invoices for more than the new amount: change the allocations first`);
      if (prev && paymentAllocated(prev.id) > 0 && (next.customer_id !== prev.customer_id || !['payment', 'advance'].includes(next.kind))) err(`Payment ${prev.ref} is allocated to invoices: remove the allocations first`);
    }
    if (table === 'vouchers') {
      if (prev?.status === 'cancelled') err(`Voucher ${prev.ref} is cancelled and cannot be changed`);
      const keys = ['direction', 'party_type', 'supplier_id', 'employee_id', 'party_name', 'purpose', 'method', 'amount', 'paid_on', 'cash_account_id', 'account_id', 'currency', 'fx_rate'];
      if (prev && prev.status !== 'draft' && !ctx.hasRole('admin') && keys.some((k) => String(prev[k] ?? '') !== String(next[k] ?? ''))) err(`Voucher ${prev.ref} is ${prev.status}: only its note and cheque number can change. Cancel it and make a new one.`);
      if (prev) { for (const k of ['status', 'submitted_by', 'submitted_at', 'approved_by', 'approved_at', 'cancel_reason', 'cancelled_at', 'cancelled_by']) next[k] = prev[k]; }
      next.currency ||= base(); Object.assign(next, fx(next.currency, next.fx_rate, next.amount));
      if (next.account_id && ['cash', 'bank'].includes(acc(next.account_id)?.subtype)) err('The account on the voucher is the other side of the cash: pick it in "Paid from / received into"');
      if (!prev) {
        if (next.status !== 'draft') {
          const lim = num(db.settings.approval_limit);
          next.status = next.direction === 'payment' && lim > 0 && next.amount_base > lim && !ctx.hasRole('admin') ? 'pending' : 'posted';
          next.submitted_by = ctx.me(); next.submitted_at = new Date().toISOString();
        }
        next.approved_by = null; next.approved_at = null; next.cancel_reason = ''; next.cancelled_at = null; next.cancelled_by = null;
      } else {
        if (next.amount_base < voucherAllocated(prev.id)) err(`Voucher ${prev.ref} is allocated to bills for more than the new amount: change the allocations first`);
        if ((next.supplier_id !== prev.supplier_id || next.direction !== 'payment') && voucherAllocated(prev.id) > 0) err(`Voucher ${prev.ref} is allocated to bills: remove the allocations first`);
      }
    }
    if (table === 'bills') {
      if (next.account_id && !isExpenseOrAsset(next.account_id)) err('A bill can be booked to an expense or a fixed asset account');
      if (prev) {
        const paid = billAllocated(prev.id);
        if (paid > 0 && next.status === 'void' && prev.status !== 'void') err(`Bill ${prev.ref} has payments (${paid.toFixed(2)}): cancel those vouchers or remove the allocations before voiding it`);
        if (paid > 0 && total(next) < paid) err(`Bill ${prev.ref} has ${paid.toFixed(2)} paid: its total cannot be lower`);
        if (paid > 0 && next.supplier_id !== prev.supplier_id) err(`Bill ${prev.ref} has payments: its supplier cannot change`);
      }
    }
    if (table === 'invoices' && prev) {
      const paid = invoiceAllocated(prev.id);
      if (paid > 0 && next.status === 'void') err(`Invoice ${prev.ref} has payments allocated (${paid.toFixed(2)}): remove the allocations before voiding it`);
      if (paid > 0 && total(next) < paid) err(`Invoice ${prev.ref} has ${paid.toFixed(2)} paid: its total cannot be lower`);
      if (paid > 0 && next.customer_id !== prev.customer_id) err(`Invoice ${prev.ref} has payments allocated: its customer cannot change`);
    }
    if (table === 'expenses') {
      if (next.account_id && !isExpenseOrAsset(next.account_id)) err('An expense can be booked to an expense or a fixed asset account');
      // v3.16 (private.expenses_category): the category follows the account picked
      if (next.account_id && (prev ? next.account_id !== prev.account_id && next.category === prev.category : (next.category || 'other') === 'other')) {
        const m = db.gl_mappings.filter((x) => x.account_id === next.account_id && /^exp_/.test(x.key) && EXP_CATS.includes(x.key.slice(4)))
          .sort((a, b) => (a.key === 'exp_other') - (b.key === 'exp_other') || a.key.localeCompare(b.key))[0];
        next.category = m ? m.key.slice(4) : 'other';
      }
      next.invoice_no = String(next.invoice_no ?? '').trim();
      next.car_text = next.vehicle_id ? '' : String(next.car_text ?? '').trim();
      if (next.car_text.length > 80) err('The car typed by hand can have at most 80 characters');
      if (next.car_text && next.car_text !== (prev?.car_text || '') && !ctx.hasRole('admin')) err('Only an admin or the super admin can type in a car by hand. Pick the car from the list.');
      if (next.invoice_no.length > 60) err('The invoice number can have at most 60 characters');
      if (next.cash_account_id && !isPaidFrom(acc(next.cash_account_id))) err("The paid-from account must be a cash, bank or owner's current account");
    }
    if (table === 'allocations') {
      if (prev) { for (const k of ['payment_id', 'invoice_id', 'voucher_id', 'bill_id']) next[k] = prev[k]; }
      next.allocated_on ||= todayDxb();
      checkAllocation(next);
    }
    if (table === 'accounts') {
      next.code = String(next.code || '').trim().toUpperCase();
      if (!/^[0-9A-Z.-]{1,12}$/.test(next.code)) err('The account code can have up to 12 letters, digits, dots or dashes');
      if (db.accounts.some((a) => a.id !== next.id && a.code === next.code)) err('An account with this code already exists.');
      next.is_category = !!next.is_category;
      // v3.18: a sub-account takes the classification of its main account
      if (next.parent_id) {
        const par = acc(next.parent_id);
        if (!par) err('The main account was not found');
        if (!prev && par.active === false) err(`Main account ${par.code} is inactive: make it active first`);
        if (next.type !== par.type) { next.type = par.type; next.subtype = fitSubtype(par.type, next.subtype); if (next.subtype === 'other') next.subtype = fitSubtype(par.type, par.subtype); }
      }
      const used = (id) => db.journal_lines.some((l) => l.account_id === id);
      if (prev && used(prev.id)) {
        if (next.type !== prev.type) err(`Account ${prev.code} already has entries: its classification cannot change`);
        if (!next.postable) err(`Account ${prev.code} already has entries: it must stay postable`);
      }
      if (!(SUBTYPES[next.type] || []).includes(next.subtype)) err(`Sub-type ${next.subtype} does not fit an ${next.type} account`);
      for (let p = next.parent_id, n = 0; p; p = acc(p)?.parent_id, n++) { if (p === next.id) err('An account cannot be its own main account'); if (n > 20) err('The account tree is too deep'); }
      if (next.is_category && (next.parent_id || next.postable)) err('A classification heading must be at the top level and cannot be posted to');
      // changing a main account's classification carries down to every sub-account (refused when one has entries)
      if (prev && next.type !== prev.type) {
        const subs = []; const walk = (id) => db.accounts.filter((a) => a.parent_id === id).forEach((a) => { subs.push(a); walk(a.id); });
        walk(prev.id);
        const busy = subs.find((a) => used(a.id));
        if (busy) err(`Account ${busy.code} already has entries: its classification cannot change`);
        for (const a of subs) { a.type = next.type; a.subtype = fitSubtype(next.type, a.subtype); }
      }
    }
    if (table === 'gl_mappings') {
      const a = acc(next.account_id);
      if (!a || !a.postable || !a.active) err('Pick an active account that is not a heading');
      if (next.key.startsWith('cash_') !== ['cash', 'bank'].includes(a.subtype)) err(next.key.startsWith('cash_') ? 'Payment methods post to a cash or bank account' : 'Only payment methods post to a cash or bank account');
      if (prev) { next.key = prev.key; next.label = prev.label; next.sort = prev.sort; }
    }
    if (table === 'currencies' && !/^[A-Z]{3}$/.test(next.code || '')) err('A currency code is three capital letters, e.g. USD');
    if (table === 'assets') {
      next.code = String(next.code || '').trim().toUpperCase() || `FA-${db.seq.asset++}`;
      if (db.assets.some((a) => a.id !== next.id && a.code === next.code)) err('This asset code is already used.');
      next.asset_account_id ||= gl(`fa_${next.category}`);
      if (acc(next.asset_account_id)?.subtype !== 'fixed_asset') err('Pick a fixed asset account for the asset');
      if (!(num(next.cost) > 0)) err('Cost must be more than zero');
      if (num(next.residual) + num(next.accumulated_opening) > num(next.cost)) err('Residual value plus depreciation already taken cannot be more than the cost.');
      const ps = new Date(`${next.purchase_date}T12:00:00`);
      next.depreciation_start ||= dateInput(new Date(ps.getFullYear(), ps.getMonth() + 1, 1));
      if (prev) {
        if (prev.status === 'disposed' && ['cost', 'residual', 'life_months', 'asset_account_id'].some((k) => String(prev[k]) !== String(next[k]))) err(`Asset ${prev.code} is disposed and cannot be changed`);
        for (const k of ['status', 'disposed_on', 'disposal_amount']) next[k] = prev[k];
        if (next.asset_account_id !== prev.asset_account_id && db.journal_lines.some((l) => l.asset_id === prev.id)) err(`Asset ${prev.code} has postings: its asset account cannot change`);
      } else { next.status = 'active'; next.disposed_on = null; next.disposal_amount = 0; }
    }
  }

  // ── depreciation and disposal ──
  const depreciated = (aid, exceptKey = null) => {
    const a = find('assets', aid); const accDep = gl('acc_dep');
    return r2(num(a?.accumulated_opening) + db.journal_lines.filter((l) => l.asset_id === aid && l.account_id === accDep).reduce((s, l) => {
      const j = db.journals.find((x) => x.id === l.journal_id);
      return j && ['posted', 'reversed'].includes(j.status) && j.source_type === 'depreciation' && j.source_id !== exceptKey ? s + num(l.credit) - num(l.debit) : s;
    }, 0));
  };
  function depreciate(month) {
    const m = monthOf(month); const d = new Date(`${m}T12:00:00`); const eom = dateInput(new Date(d.getFullYear(), d.getMonth() + 1, 0)); const key = m.slice(0, 7);
    let ln = []; let sum = 0; let n = 0;
    for (const a of [...db.assets].sort((x, y) => x.code.localeCompare(y.code))) {
      if (!(a.depreciation_start <= eom && a.purchase_date <= eom && (a.status === 'active' || a.disposed_on > eom))) continue;
      const amt = Math.min(r2((num(a.cost) - num(a.residual)) / num(a.life_months)), r2(num(a.cost) - num(a.residual) - depreciated(a.id, key)));
      if (amt > 0) {
        const dims = { b: a.branch_id, v: a.vehicle_id, fa: a.id };
        ln = ln.concat([jl(gl('dep_expense'), amt, 0, `${a.code} ${a.name}`, dims), jl(gl('acc_dep'), 0, amt, `${a.code} ${a.name}`, dims)]); sum += amt; n++;
      }
    }
    const jid = sync('depreciation', key, eom, `DEP ${key}`, `Depreciation ${monthLabel(m)}`, ln);
    return { assets: n, amount: r2(sum), journal_id: jid };
  }

  // ── reports (same shape as the SQL functions) ──
  const postedLines = () => {
    const js = new Map(db.journals.filter((j) => ['posted', 'reversed'].includes(j.status)).map((j) => [j.id, j]));
    return db.journal_lines.filter((l) => js.has(l.journal_id)).map((l) => ({ ...l, j: js.get(l.journal_id) }));
  };
  const partyMatch = (l, type, id) => !id || (type === 'customer' && l.customer_id === id) || (type === 'supplier' && l.supplier_id === id) || (type === 'employee' && l.employee_id === id);
  function balances({ p_from, p_to, p_branch } = {}) {
    const mv = {};
    for (const l of postedLines()) {
      if (p_to && l.j.entry_date > p_to) continue;
      if (p_branch && l.branch_id !== p_branch) continue;
      const m = (mv[l.account_id] ||= { opening: 0, debit: 0, credit: 0 });
      if (p_from && l.j.entry_date < p_from) m.opening += num(l.debit) - num(l.credit);
      else { m.debit += num(l.debit); m.credit += num(l.credit); }
    }
    return [...db.accounts].sort((a, b) => a.code.localeCompare(b.code)).map((a) => {
      const m = mv[a.id] || { opening: 0, debit: 0, credit: 0 };
      return { account_id: a.id, code: a.code, name: a.name, name_ar: a.name_ar, type: a.type, subtype: a.subtype, parent_id: a.parent_id, postable: a.postable,
        active: a.active, opening: r2(m.opening), debit: r2(m.debit), credit: r2(m.credit), closing: r2(m.opening + m.debit - m.credit) };
    });
  }
  function ledger({ p_account, p_from, p_to, p_branch, p_party_type, p_party, p_corrections = false } = {}) {
    if (!p_account && !p_party) err('Pick an account or a customer, supplier or employee');
    const pick = (l) => (!p_account || l.account_id === p_account) && (!p_branch || l.branch_id === p_branch) && partyMatch(l, p_party_type, p_party);
    const all = postedLines().filter(pick);
    let bal = p_from ? r2(all.filter((l) => l.j.entry_date < p_from).reduce((s, l) => s + num(l.debit) - num(l.credit), 0)) : 0;
    const out = p_from ? [{ entry_date: p_from, journal_id: null, ref: '', source_type: '', source_ref: '', description: 'Opening balance', memo: '', account_id: p_account, debit: 0, credit: 0, balance: bal, is_opening: true }] : [];
    const hidden = p_corrections ? new Set() : correctionIds(db.journals);
    all.filter((l) => (!p_from || l.j.entry_date >= p_from) && (!p_to || l.j.entry_date <= p_to) && !hidden.has(l.j.id))
      .sort((a, b) => a.j.entry_date.localeCompare(b.j.entry_date) || String(a.j.posted_at).localeCompare(String(b.j.posted_at)) || a.j.ref.localeCompare(b.j.ref) || a.line_no - b.line_no)
      .slice(0, 5000).forEach((l) => {
        bal = r2(bal + num(l.debit) - num(l.credit));
        out.push({ entry_date: l.j.entry_date, journal_id: l.j.id, ref: l.j.ref, source_type: l.j.source_type, source_ref: l.j.source_ref, description: l.j.description,
          memo: l.memo, account_id: l.account_id, debit: l.debit, credit: l.credit, balance: bal, is_opening: false });
      });
    return out;
  }
  function cashFlow({ p_from, p_to } = {}) {
    if (!p_from || !p_to || p_to < p_from) err('Pick a valid period');
    const isCash = (l) => ['cash', 'bank'].includes(acc(l.account_id)?.subtype);
    const lines = postedLines();
    const cashJ = new Set(lines.filter((l) => l.j.entry_date >= p_from && l.j.entry_date <= p_to && isCash(l)).map((l) => l.journal_id));
    const rows = {};
    for (const l of lines) {
      if (!cashJ.has(l.journal_id) || isCash(l)) continue;
      const a = acc(l.account_id); const k = a.id;
      (rows[k] ||= { section: cashFlowSection(a.subtype), account_id: a.id, code: a.code, name: a.name, amount: 0 }).amount += num(l.credit) - num(l.debit);
    }
    const cashSum = (f) => r2(lines.filter((l) => isCash(l) && f(l.j.entry_date)).reduce((s, l) => s + num(l.debit) - num(l.credit), 0));
    return [...Object.values(rows).map((r) => ({ ...r, amount: r2(r.amount) })).filter((r) => r.amount !== 0),
      { section: 'opening_cash', account_id: null, code: '', name: '', amount: cashSum((d) => d < p_from) },
      { section: 'closing_cash', account_id: null, code: '', name: '', amount: cashSum((d) => d <= p_to) }];
  }
  function vatReturn({ p_from, p_to } = {}) {
    if (!p_from || !p_to || p_to < p_from) err('Pick a valid period');
    const ls = postedLines().filter((l) => l.j.entry_date >= p_from && l.j.entry_date <= p_to);
    const st = (l) => acc(l.account_id)?.subtype;
    const s = (f, g) => r2(ls.filter(f).reduce((x, l) => x + g(l), 0));
    const outBase = s((l) => st(l) === 'vat_output', (l) => num(l.tax_base)); const outVat = s((l) => st(l) === 'vat_output', (l) => num(l.credit) - num(l.debit));
    const inBase = s((l) => st(l) === 'vat_input', (l) => num(l.tax_base)); const inVat = s((l) => st(l) === 'vat_input', (l) => num(l.debit) - num(l.credit));
    const withVat = new Set(ls.filter((l) => st(l) === 'vat_output').map((l) => l.journal_id));
    const zero = s((l) => acc(l.account_id)?.type === 'income' && l.j.source_type !== 'disposal' && !withVat.has(l.journal_id), (l) => num(l.credit) - num(l.debit));
    return { from: p_from, to: p_to, emirate: db.settings.company_emirate || 'Dubai', box1_base: outBase, box1_vat: outVat, box4_5_base: zero,
      box9_base: inBase, box9_vat: inVat, box12_due: outVat, box13_recoverable: inVat, box14_net: r2(outVat - inVat) };
  }
  function billBalances() {
    return db.bills.map((b) => {
      const al = db.allocations.filter((a) => a.bill_id === b.id).map((a) => ({ a, v: find('vouchers', a.voucher_id) }));
      const paid = r2(al.filter((x) => x.v?.status === 'posted').reduce((s, x) => s + num(x.a.amount), 0));
      const prog = r2(al.filter((x) => ['draft', 'pending'].includes(x.v?.status)).reduce((s, x) => s + num(x.a.amount), 0));
      const outstanding = b.status === 'void' ? 0 : r2(total(b) - paid - prog);
      return { bill_id: b.id, total: total(b), paid, in_progress: prog, outstanding,
        pay_status: b.status === 'void' ? 'void' : paid >= total(b) ? 'paid' : paid + prog > 0 ? 'part_paid' : 'unpaid' };
    });
  }
  function invoiceBalances(rentalBalances) {
    const rb = Object.fromEntries((rentalBalances || []).map((b) => [b.rental_id, b]));
    return db.invoices.map((i) => {
      const allocated = invoiceAllocated(i.id); const t = total(i);
      let out = r2(t - allocated);
      if (i.rental_id) out = Math.min(out, Math.max(num(rb[i.rental_id]?.balance), 0));
      if (i.status === 'void') out = 0;
      return { invoice_id: i.id, total: t, allocated, outstanding: r2(out),
        pay_status: i.status === 'void' ? 'void' : out <= 0 ? 'paid' : allocated > 0 || (i.rental_id && num(rb[i.rental_id]?.balance) < t) ? 'part_paid' : 'unpaid' };
    });
  }
  const assetBalances = () => db.assets.map((a) => { const d = depreciated(a.id); return { asset_id: a.id, cost: num(a.cost), depreciated: d, book_value: a.status === 'disposed' ? 0 : r2(num(a.cost) - d) }; });

  // ── functions callable from the app (same names, arguments and checks as the SQL) ──
  const need = (...roles) => { if (!ctx.hasRole(...roles)) err('Your role is not allowed to do this.'); };
  const RPC = {
    save_journal({ p }) {
      need('admin', 'manager', 'accountant');
      const act = p.action || 'save';
      if (!['save', 'submit', 'post'].includes(act)) err(`Unknown action ${act}`);
      if (act === 'post' && !ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can post journal entries');
      if (!p.entry_date) err('Enter the journal date');
      if (!Array.isArray(p.lines) || p.lines.length < 2) err('A journal entry needs at least two lines');
      if (p.lines.length > 200) err('A journal entry can have at most 200 lines');
      p.lines.forEach((l, i) => {
        const dr = num(l.debit); const cr = num(l.credit);
        if (dr < 0 || cr < 0) err(`Line ${i + 1}: amounts cannot be negative`);
        if (dr > 0 && cr > 0) err(`Line ${i + 1}: enter either a debit or a credit`);
        if (!dr && !cr) err(`Line ${i + 1}: enter an amount`);
        if (!l.account_id) err(`Line ${i + 1}: pick an account`);
      });
      let j;
      if (p.id) {
        j = db.journals.find((x) => x.id === p.id) || err('Journal entry not found');
        if (j.source_type !== 'manual') err(`${j.ref} was made by the system from a document: change the document instead`);
        if (j.status !== 'draft') err(`Journal entry ${j.ref} is ${j.status}: only drafts can be changed`);
        Object.assign(j, { entry_date: p.entry_date, reference: String(p.reference || '').slice(0, 60), description: String(p.description || '').slice(0, 300) });
        db.journal_lines = db.journal_lines.filter((l) => l.journal_id !== j.id);
      } else j = newJournal({ entry_date: p.entry_date, reference: p.reference, description: p.description });
      addLines(j, p.lines.map((l) => ({ account_id: l.account_id, debit: r2(l.debit), credit: r2(l.credit), memo: String(l.memo || '').slice(0, 200),
        branch_id: l.branch_id || null, vehicle_id: l.vehicle_id || null, customer_id: l.customer_id || null, supplier_id: l.supplier_id || null,
        employee_id: l.employee_id || null, asset_id: null, tax_base: r2(l.tax_base || 0) })));
      j.total = r2(linesOf(j.id).reduce((s, l) => s + num(l.debit), 0));
      if (act !== 'save') {
        const lim = num(db.settings.approval_limit);
        setStatus(j, act === 'post' && (ctx.hasRole('admin') || lim === 0 || j.total <= lim) ? 'posted' : 'pending');
      }
      return { id: j.id, ref: j.ref, status: j.status, total: j.total };
    },
    // v3.20 (20261215000003_journal_edit_delete.sql): a draft or an entry waiting for approval can be deleted
    delete_journal({ p_id }) {
      const j = db.journals.find((x) => x.id === p_id) || err('Journal entry not found');
      if (j.source_type !== 'manual') err(`${j.ref} was made by the system from a document (${j.source_ref}): delete, void or cancel that document and its entry follows`);
      if (!(ctx.hasRole('admin', 'accountant') || (ctx.hasRole('manager') && j.created_by === ctx.me()))) err('Your role is not allowed to do this.');
      if (j.status === 'pending') setStatus(j, 'draft');
      if (j.status !== 'draft') err(`Journal entry ${j.ref} is ${j.status}: only drafts can be deleted`);
      db.journals = db.journals.filter((x) => x.id !== p_id); db.journal_lines = db.journal_lines.filter((l) => l.journal_id !== p_id);
    },
    journal_to_draft({ p_id }) {
      const j = db.journals.find((x) => x.id === p_id) || err('Journal entry not found');
      if (j.source_type !== 'manual') err(`${j.ref} was made by the system from a document: change the document instead`);
      if (j.status === 'draft') return 'draft';
      if (j.status !== 'pending') err(`Journal entry ${j.ref} is ${j.status}: only an entry waiting for approval goes back to draft`);
      if (!(ctx.hasRole('admin', 'accountant') || (ctx.hasRole('manager') && [j.created_by, j.submitted_by].includes(ctx.me())))) err('Your role is not allowed to do this.');
      setStatus(j, 'draft');
      return 'draft';
    },
    // a posted manual entry is reversed on its own date and both are marked deleted; an already reversed one is only marked
    delete_posted_journal({ p_id, p_reason }) {
      if (!ctx.hasRole('admin')) err('Only an admin or the super admin can delete a posted journal entry');
      const why = String(p_reason || '').trim().slice(0, 300); if (!why) err('Give the reason for deleting');
      const j = db.journals.find((x) => x.id === p_id) || err('Journal entry not found');
      if (j.source_type !== 'manual') err(`${j.ref} was made by the system from a document (${j.source_ref}): delete, void or cancel that document and its entry follows`);
      if (j.reversal_of) err(`${j.ref} is the reversal of another entry: delete that entry instead`);
      if (j.deleted_at) err(`Journal entry ${j.ref} is already deleted`);
      if (['draft', 'pending'].includes(j.status)) { RPC.delete_journal({ p_id }); return { ref: j.ref, removed: true }; }
      let rev = j.reversed_by;
      if (j.status === 'posted') {
        if (!periodOpen(j.entry_date)) err(`Journal entry ${j.ref} is dated in a closed month (${monthLabel(j.entry_date)}): an admin must reopen the month first`);
        rev = reverse(j.id, `Deleted: ${why}`.slice(0, 300), j.entry_date);
      }
      const mark = { deleted_at: new Date().toISOString(), deleted_by: ctx.me(), delete_reason: why };
      db.journals.filter((x) => [j.id, rev].includes(x.id) && !x.deleted_at).forEach((x) => Object.assign(x, mark));
      return { ref: j.ref, reversal: db.journals.find((x) => x.id === rev)?.ref, removed: false };
    },
    approve_journal({ p_id, p_approve, p_note }) {
      if (!ctx.hasRole('admin', 'manager')) err('Only an admin or manager can approve');
      const j = db.journals.find((x) => x.id === p_id) || err('Journal entry not found');
      if (j.status !== 'pending') err(`Journal entry ${j.ref} is not waiting for approval`);
      if ([j.created_by, j.submitted_by].includes(ctx.me())) err(`Someone other than the author must approve ${j.ref}`);
      if (p_approve) { setStatus(j, 'posted'); j.approved_by = ctx.me(); j.approved_at = new Date().toISOString(); }
      else { setStatus(j, 'draft'); j.description = `${j.description} [Rejected${p_note ? `: ${p_note}` : ''}]`.slice(0, 300); }
      return j.status;
    },
    // v3.16 (public.edit_journal): an admin changes a posted manual entry. It is reversed and the changed entry is
    // posted as a new one, linked to the old one.
    edit_journal({ p_id, p, p_reason }) {
      if (!ctx.hasRole('admin')) err('Only an admin or the super admin can edit a posted journal entry');
      const why = String(p_reason || '').trim(); if (!why) err('Give the reason for the change');
      const j = db.journals.find((x) => x.id === p_id) || err('Journal entry not found');
      if (j.source_type !== 'manual') err(`${j.ref} was made from a document (${j.source_ref}): change that document and its entry follows`);
      if (j.reversal_of) err(`${j.ref} is a reversal and cannot be edited`);
      if (j.status !== 'posted') err(`Journal entry ${j.ref} is ${j.status}: only posted entries are edited this way`);
      const rev = reverse(j.id, `Edited: ${why}`.slice(0, 300));
      const r = RPC.save_journal({ p: { ...p, id: null, action: 'save' } });
      const n = db.journals.find((x) => x.id === r.id);
      n.edited_from = j.id; n.edit_reason = why.slice(0, 300);
      setStatus(n, 'posted');
      return { id: n.id, ref: n.ref, status: n.status, total: n.total, replaces: j.ref, reversal: db.journals.find((x) => x.id === rev)?.ref };
    },
    reverse_journal({ p_id, p_date, p_reason }) {
      if (!ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can reverse journal entries');
      const j = db.journals.find((x) => x.id === p_id) || err('Journal entry not found');
      if (j.source_type !== 'manual') err(`${j.ref} was made from a document (${j.source_ref}): void, cancel or correct that document and its entry is reversed for you`);
      if (!String(p_reason || '').trim()) err('Give the reason for the reversal');
      return reverse(p_id, p_reason, p_date || null);
    },
    voucher_action({ p_id, p_action, p_note }) {
      const v = find('vouchers', p_id) || err('Voucher not found');
      if (p_action === 'submit') {
        need('admin', 'manager', 'accountant');
        if (v.status !== 'draft') err(`Voucher ${v.ref} is not a draft`);
        const lim = num(db.settings.approval_limit);
        v.status = v.direction === 'payment' && lim > 0 && v.amount_base > lim && !ctx.hasRole('admin') ? 'pending' : 'posted';
        v.submitted_by = ctx.me(); v.submitted_at = new Date().toISOString();
      } else if (['approve', 'reject'].includes(p_action)) {
        if (!ctx.hasRole('admin', 'manager')) err('Only an admin or manager can approve');
        if (v.status !== 'pending') err(`Voucher ${v.ref} is not waiting for approval`);
        if ([v.created_by, v.submitted_by].includes(ctx.me())) err(`Someone other than the person who made ${v.ref} must approve it`);
        if (p_action === 'approve') { v.status = 'posted'; v.approved_by = ctx.me(); v.approved_at = new Date().toISOString(); }
        else { v.status = 'draft'; v.note = `${v.note || ''} [Rejected${p_note ? `: ${p_note}` : ''}]`.trim(); }
      } else if (p_action === 'cancel') {
        if (!ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can cancel a voucher');
        if (v.status === 'cancelled') err(`Voucher ${v.ref} is already cancelled`);
        if (!String(p_note || '').trim()) err('Give the reason for cancelling');
        Object.assign(v, { status: 'cancelled', cancel_reason: String(p_note).slice(0, 300), cancelled_at: new Date().toISOString(), cancelled_by: ctx.me() });
      } else err(`Unknown action ${p_action}`);
      POST.vouchers(v.id);
      return v.status;
    },
    cancel_payment({ p_id, p_reason }) {
      if (!ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can cancel a payment');
      const p = find('payments', p_id) || err('Payment not found');
      if (p.status === 'cancelled') err(`Payment ${p.ref} is already cancelled`);
      if (!String(p_reason || '').trim()) err('Give the reason for cancelling');
      Object.assign(p, { status: 'cancelled', cancel_reason: String(p_reason).slice(0, 300), cancelled_at: new Date().toISOString(), cancelled_by: ctx.me() });
      POST.payments(p.id);
    },
    close_period({ p_month, p_note }) {
      if (!ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can close a period');
      if (!p_month) err('Pick a month');
      const m = monthOf(p_month); const label = monthLabel(m);
      if (m >= monthOf(todayDxb())) err('Only a month that has ended can be closed');
      const inM = (d) => d && monthOf(d) === m;
      const n = db.journals.filter((j) => ['draft', 'pending'].includes(j.status) && inM(j.entry_date)).length;
      if (n) err(`${n} journal entries in ${label} are still draft or waiting for approval: post or delete them first`);
      const nv = db.vouchers.filter((v) => ['draft', 'pending'].includes(v.status) && inM(v.paid_on)).length;
      if (nv) err(`${nv} vouchers in ${label} are still draft or waiting for approval: post or cancel them first`);
      const f = db.fiscal_periods.find((x) => x.month === m);
      const row = { month: m, status: 'closed', closed_by: ctx.me(), closed_at: new Date().toISOString(), note: String(p_note || '').slice(0, 300) };
      if (f) Object.assign(f, row); else db.fiscal_periods.unshift({ reopened_by: null, reopened_at: null, ...row });
    },
    reopen_period({ p_month, p_note }) {
      if (!ctx.hasRole('admin')) err('Only an admin can reopen a closed period');
      if (!String(p_note || '').trim()) err('Give the reason for reopening');
      const f = db.fiscal_periods.find((x) => x.month === monthOf(p_month) && x.status === 'closed') || err(`${monthLabel(p_month)} is not closed`);
      Object.assign(f, { status: 'open', reopened_by: ctx.me(), reopened_at: new Date().toISOString(), note: String(p_note).slice(0, 300) });
    },
    gl_post_existing() { need('admin', 'accountant'); return postAll(); },
    run_depreciation({ p_month }) {
      if (!ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can run depreciation');
      if (!p_month) err('Pick a month');
      if (monthOf(p_month) > monthOf(todayDxb())) err('Depreciation cannot be run for a future month');
      return depreciate(p_month);
    },
    dispose_asset({ p_asset, p_date, p_amount, p_note }) {
      if (!ctx.hasRole('admin', 'accountant')) err('Only an admin or accountant can dispose of an asset');
      const a = find('assets', p_asset) || err('Asset not found');
      if (a.status === 'disposed') err(`Asset ${a.code} is already disposed`);
      if (!p_date || p_date < a.purchase_date) err('Pick a disposal date on or after the purchase date');
      if (num(p_amount) < 0) err('The sale amount cannot be negative');
      const accum = depreciated(a.id); const diff = r2(num(p_amount) + accum - num(a.cost)); const dims = { b: a.branch_id, v: a.vehicle_id, fa: a.id };
      const ln = [jl(gl('acc_dep'), accum, 0, `${a.code} accumulated depreciation`, dims), jl(gl('asset_disposal'), num(p_amount), 0, `${a.code} sale amount due`, dims),
        jl(a.asset_account_id, 0, a.cost, `${a.code} cost`, dims),
        jl(gl(diff >= 0 ? 'gain_disposal' : 'loss_disposal'), Math.max(-diff, 0), Math.max(diff, 0), `${a.code} ${diff >= 0 ? 'gain' : 'loss'} on disposal`, dims)];
      Object.assign(a, { status: 'disposed', disposed_on: p_date, disposal_amount: num(p_amount), notes: `${a.notes || ''} ${p_note || ''}`.trim().slice(0, 500) });
      return sync('disposal', a.id, p_date, a.code, `Disposal of ${a.code} ${a.name}`, ln);
    },
    gl_balances: (a) => { need('admin', 'manager', 'accountant'); return balances(a); },
    gl_ledger: (a) => { need('admin', 'manager', 'accountant'); return ledger(a); },
    gl_cash_flow: (a) => { need('admin', 'manager', 'accountant'); return cashFlow(a); },
    vat_return: (a) => { need('admin', 'manager', 'accountant'); return vatReturn(a); },
  };
  return { RPC, before, syncDoc, postAll, billBalances, invoiceBalances, assetBalances, depreciate, linesOf };
}
