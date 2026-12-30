// Demo backend: runs entirely in this browser with sample data, so anyone can explore the system
// without an account. It re-implements the database rules so the demo behaves like the real thing.
import { priceRental, RENTAL_FLOW, overlaps, balanceOf, can, superAdmin, superAdminOnly, TOLL_KINDS, STAFF_AREAS, STAFF_DEFAULT, applyDocVat, vatCheckRows, tollPrice, finesInvoiceTotals, PRICED_TOLLS } from './rules.js';
import { uuid, round2, num, dateInput } from './util.js';
import { createGL, seedAccounting, todayDxb, CATEGORY_CODES } from './gl.js';

const KEY = 'anamira.demo.v3';
const DAY = 86400000;

function seed() {
  const now = new Date(); now.setMinutes(0, 0, 0);
  const at = (d, h = 10) => { const x = new Date(now.getTime() + d * DAY); x.setHours(h, 0, 0, 0); return x.toISOString(); };
  const day = (d) => at(d).slice(0, 10);
  const id = (p, i) => `${p}0000000-0000-4000-8000-${String(i).padStart(12, '0')}`;

  const branches = [
    { id: id('b', 1), code: 'MAIN', name: 'Al Quoz (main)', address: 'Al Quoz Industrial 3, Dubai', phone: '+971 4 000 0000', active: true, created_at: at(-300) },
    { id: id('b', 2), code: 'DXB', name: 'Dubai Airport T3', address: 'Terminal 3 arrivals, Dubai', phone: '+971 4 000 0001', active: true, created_at: at(-300) },
  ];
  const departments = [
    { id: id('d', 1), name: 'Operations', active: true, created_at: at(-300) },
    { id: id('d', 2), name: 'Accounts', active: true, created_at: at(-300) },
  ];
  const employees = [
    { id: id('e', 1), code: 'E-101', full_name: 'Rashid Khan', designation: 'Driver', department_id: id('d', 1), branch_id: id('b', 1), phone: '+971 55 100 2001', email: '', emirates_id: '784-1990-1234567-1', passport_number: '', license_number: 'DXB-77120', license_expiry: day(200), joined_on: day(-700), active: true, notes: '', created_at: at(-300) },
    { id: id('e', 2), code: 'E-102', full_name: 'Maria Santos', designation: 'Rental agent', department_id: id('d', 1), branch_id: id('b', 2), phone: '+971 55 100 2002', email: '', emirates_id: '', passport_number: 'P1234567', license_number: '', license_expiry: null, joined_on: day(-400), active: true, notes: '', created_at: at(-300) },
    { id: id('e', 3), code: 'E-103', full_name: 'Abu Saed', designation: 'Accountant', department_id: id('d', 2), branch_id: id('b', 1), phone: '+971 55 100 2003', email: '', emirates_id: '', passport_number: '', license_number: 'DXB-66001', license_expiry: day(25), joined_on: day(-900), active: true, notes: '', created_at: at(-300) },
  ];
  const suppliers = [
    { id: id('5', 1), code: 'S-101', name: 'Al Futtaim Service', category: 'garage', contact_person: 'Service desk', phone: '+971 4 200 0000', email: '', trn: '100200300400003', address: 'Al Quoz', active: true, notes: '', created_at: at(-300) },
    { id: id('5', 2), code: 'S-102', name: 'Tyre Plus', category: 'tyres', contact_person: '', phone: '+971 4 300 0000', email: '', trn: '', address: 'Al Barsha', active: true, notes: '', created_at: at(-300) },
    { id: id('5', 3), code: 'S-103', name: 'Orient Insurance', category: 'insurance', contact_person: 'Fleet team', phone: '+971 4 400 0000', email: '', trn: '', address: '', active: true, notes: '', created_at: at(-300) },
  ];
  const tariff_groups = [
    { id: id('9', 1), name: 'Economy sedans', description: 'Nissan Sentra class', active: true, created_at: at(-300) },
    { id: id('9', 2), name: 'SUVs', description: 'Rogue, Yukon', active: true, created_at: at(-300) },
    { id: id('9', 3), name: 'Sports & luxury', description: 'Corvette, Camaro, Mustang, E-Class', active: true, created_at: at(-300) },
  ];
  const card = (i, name, g, daily, weekly, monthly, km, extra, customer_id = null) => ({ id: id('7', i), name, tariff_group_id: id('9', g), customer_id,
    valid_from: day(-200), valid_to: null, daily_rate: daily, weekly_rate: weekly, monthly_rate: monthly, km_per_day: km, extra_km_rate: extra, active: true, notes: '', created_at: at(-200), price_includes_vat: true });

  const V = (i, code, no, make, model, year, category, daily, weekly, monthly, extra = {}) => ({
    id: `a0000000-0000-4000-8000-00000000000${i}`, plate_code: code, plate_number: no, emirate: 'Dubai', make, model, year, category,
    color: '', daily_rate: daily, weekly_rate: weekly, monthly_rate: monthly, status: 'available', odometer: 12000 + i * 3150,
    insurance_expiry: day(40 + i * 37), registration_expiry: day(60 + i * 29), notes: '', created_at: at(-200),
    branch_id: id('b', i % 3 === 0 ? 2 : 1), tariff_group_id: null, vin: '', engine_capacity: '', transmission: 'automatic', fuel_type: 'petrol',
    sipp_code: '', service_interval_km: null, last_service_km: 12000 + i * 3150 - 4000, next_service_date: null, defleeted_on: null, defleet_reason: '', defleet_price: 0, price_includes_vat: true, ...extra,
  });
  const vehicles = [
    V(1, 'G', '18703', 'Chevrolet', 'Corvette Stingray', 2023, 'sports', 1200, 7200, 26400, { color: 'Red', tariff_group_id: id('9', 3), sipp_code: 'XTAR', engine_capacity: '6.2L V8', salik_rate: 6 }),
    V(2, 'CC', '60743', 'Chevrolet', 'Camaro', 2023, 'sports', 600, 3600, 13200, { color: 'Yellow', tariff_group_id: id('9', 3), sipp_code: 'SSAR' }),
    V(3, 'B', '42894', 'GMC', 'Yukon', 2024, 'suv', 750, 4500, 16500, { color: 'Black', insurance_expiry: day(9), tariff_group_id: id('9', 2), sipp_code: 'FFAR' }),
    V(4, 'CC', '76781', 'Ford', 'Mustang', 2025, 'sports', 650, 3900, 14300, { color: 'Blue', tariff_group_id: id('9', 3), sipp_code: 'STAR' }),
    V(5, 'D', '87201', 'Nissan', 'Rogue', 2024, 'suv', 250, 1500, 5500, { color: 'White', tariff_group_id: id('9', 2), sipp_code: 'IFAR', last_service_km: 17000, salik_rate: 5, darb_rate: 5 }),
    V(6, 'DD', '71278', 'Nissan', 'Sentra', 2024, 'sedan', 170, 1020, 3740, { color: 'Black', registration_expiry: day(5), tariff_group_id: id('9', 1), sipp_code: 'CDAR' }),
    V(7, 'Q', '83931', 'Nissan', 'Sentra', 2025, 'sedan', 180, 1080, 3960, { color: 'Blue', tariff_group_id: id('9', 1), sipp_code: 'CDAR' }),
    V(8, 'DD', '83795', 'Nissan', 'Sentra', 2023, 'sedan', 160, 960, 3520, { color: 'White', tariff_group_id: id('9', 1), sipp_code: 'CDAR' }),
    V(9, 'O', '45189', 'Mercedes-Benz', 'E 320', 2023, 'luxury', 550, 3300, 12100, { color: 'Black', tariff_group_id: id('9', 3), sipp_code: 'PDAR' }),
  ];
  const C = (i, full_name, nationality, extra = {}) => ({
    id: `c0000000-0000-4000-8000-00000000000${i}`, code: `C-${1000 + i}`, full_name, kind: 'individual', account_type: 'cash', credit_limit: 0,
    phone: `+971 50 ${100 + i * 7}${i} 2${i}4${i}`, email: '', nationality, id_number: `784-19${80 + i}-${1000000 + i * 1234}-${i}`, id_expiry: day(300 + i * 20),
    passport_number: `N${700000 + i * 31}`, passport_expiry: day(900), date_of_birth: null, trn: '', contact_person: '',
    license_number: `DXB-${400000 + i * 911}`, license_expiry: day(200 + i * 33), address: 'Dubai', blacklisted: false, notes: '',
    created_at: at(-90 + i), ...extra,
  });
  const customers = [
    C(1, 'Omar Al Mansoori', 'UAE'), C(2, 'Priya Nair', 'India'), C(3, 'James Whitaker', 'UK', { license_expiry: day(12) }),
    C(4, 'Fatima Haddad', 'Jordan'), C(5, 'Sergei Volkov', 'Russia', { blacklisted: true, notes: 'Unpaid fines from 2025' }),
    C(6, 'Bright Logistics LLC', 'UAE', { kind: 'company', account_type: 'credit', credit_limit: 10000, trn: '100345678900003', contact_person: 'Hana (fleet manager)', passport_number: '', id_number: '' }),
  ];
  const tariff_cards = [
    card(1, 'Economy standard', 1, 180, 1050, 3900, 250, 0.5), card(2, 'SUV standard', 2, 300, 1800, 6500, 250, 0.75),
    card(3, 'Sports & luxury standard', 3, 650, 3900, 14000, 200, 2), card(4, 'Bright Logistics · SUV', 2, 220, 1300, 4800, 300, 0.5, customers[5].id),
  ];
  const R = (n, c, v, status, s, e, extra = {}) => {
    const veh = vehicles[v - 1];
    const r = {
      id: uuid(), ref: `R-${1000 + n}`, customer_id: customers[c - 1].id, vehicle_id: veh.id, status, start_at: s, end_at: e,
      returned_at: null, daily_rate: veh.daily_rate, extras: 0, discount: 0, vat_rate: 0, deposit: 1000,
      odometer_out: status === 'booked' ? null : veh.odometer - 400, odometer_in: null, fuel_out: 'full', fuel_in: null,
      notes: '', created_by: 'demo-admin', created_at: s, branch_out_id: veh.branch_id, branch_in_id: veh.branch_id, tariff_card_id: null,
      km_per_day: 0, extra_km_rate: 0, extra_km_charge: 0, driver_name: '', driver_license: '', driver_phone: '', cancel_reason: '', cancelled_at: null, price_includes_vat: true, ...extra,
    };
    return Object.assign(r, priceRental(r));
  };
  const rentals = [
    R(1, 1, 1, 'active', at(-2), at(2)), R(2, 2, 5, 'active', at(-10), at(4), { daily_rate: 214.29 }),
    R(3, 3, 9, 'active', at(-5), at(-1), { notes: 'Customer asked for 1 extra day by phone' }),
    R(4, 4, 7, 'booked', at(0, 15), at(3, 15)), R(5, 6, 3, 'booked', at(3), at(10), { daily_rate: 642.86, discount: 200, km_per_day: 300, extra_km_rate: 0.5, driver_name: 'Hana Saleh', driver_license: 'DXB-551200' }),
    R(6, 1, 4, 'returned', at(-20), at(-15), { returned_at: at(-15), odometer_out: 15000, odometer_in: 15820, fuel_in: '3/4', extras: 150, price_includes_vat: false }),
    R(7, 2, 2, 'returned', at(-35), at(-28), { returned_at: at(-28), odometer_out: 18000, odometer_in: 18950, fuel_in: 'full', daily_rate: 480, price_includes_vat: false }),
    R(8, 4, 6, 'cancelled', at(-6), at(-4), { cancel_reason: 'Flight cancelled', cancelled_at: at(-7) }),
  ];
  for (const r of rentals) Object.assign(r, priceRental(r));
  for (const r of rentals) if (r.status === 'active') vehicles.find((v) => v.id === r.vehicle_id).status = 'rented';
  vehicles[7].status = 'maintenance';
  // Five months of finished rentals so reports have a history.
  const history = [];
  const regulars = [1, 2, 3, 4, 6];
  vehicles.forEach((veh, i) => {
    let d = -150 + i * 2;
    for (let k = 0; d + 8 < -36; k++) {
      const len = 2 + ((i * 7 + k * 3) % 6);
      history.push(R(0, regulars[(i + k) % regulars.length], i + 1, 'returned', at(d), at(d + len), {
        returned_at: at(d + len), odometer_out: 8000 + k * 600, odometer_in: 8000 + k * 600 + len * 140, fuel_in: 'full', extras: (k % 3) * 50 }));
      d += len + 3 + ((i + k) % 5) * 2;
    }
  });
  const recent = [...rentals];
  rentals.push(...history);
  rentals.sort((a, b) => new Date(a.start_at) - new Date(b.start_at)).forEach((r, i) => { r.ref = `R-${1001 + i}`; });
  const P = (r, amount, kind = 'payment', method = 'card', d = 0) => ({
    id: uuid(), ref: `P-${5000 + Math.floor(Math.random() * 900)}`, rental_id: r.id, customer_id: r.customer_id, kind, method,
    amount, paid_at: new Date(new Date(r.start_at).getTime() + d * DAY).toISOString(), note: '', created_by: 'demo-admin', created_at: r.start_at,
  });
  const payments = [
    P(recent[0], 1000, 'deposit'), P(recent[0], 2000), P(recent[1], 1000, 'deposit', 'cash'), P(recent[1], 1500, 'payment', 'cash'),
    P(recent[2], recent[2].total, 'payment', 'bank'), P(recent[5], recent[5].total), P(recent[6], recent[6].total, 'payment', 'bank'),
    P(recent[5], 1000, 'deposit'), P(recent[5], 1000, 'deposit_return', 'card', 5),
    ...history.map((r, i) => P(r, r.total, 'payment', ['card', 'cash', 'bank'][i % 3], (r.days || 1))),
  ];
  payments.sort((a, b) => new Date(a.paid_at) - new Date(b.paid_at));
  payments.forEach((p, i) => { p.ref = `P-${5001 + i}`; });
  const fines = [
    { kind: 'salik', source: 'Salik', reference: 'SLK-889120', plate_code: 'G', plate_number: '18703', occurred_at: at(-1, 8), location: 'Al Maktoum Bridge', amount: 4 },
    { kind: 'salik', source: 'Salik', reference: 'SLK-889433', plate_code: 'D', plate_number: '87201', occurred_at: at(-3, 18), location: 'Al Safa', amount: 4 },
    { kind: 'darb', source: 'Darb (Abu Dhabi)', reference: 'DRB-22014', plate_code: 'D', plate_number: '87201', occurred_at: at(-4, 9), location: 'Sheikh Zayed Bridge', amount: 4 },
    { kind: 'mall_parking', source: 'Salik e-parking', reference: 'MP-50121', plate_code: 'G', plate_number: '18703', occurred_at: at(-1, 20), location: 'Dubai Mall', amount: 20 },
    { kind: 'traffic', source: 'Dubai Police', reference: 'DP-55120', plate_code: 'CC', plate_number: '76781', occurred_at: at(-17, 22), location: 'Sheikh Zayed Rd', amount: 600, black_points: 4, description: 'Speeding' },
    { kind: 'parking', source: 'RTA', reference: 'RTA-77310', plate_code: 'Q', plate_number: '83931', occurred_at: at(-40, 13), location: 'Deira', amount: 150 },
    { kind: 'traffic', source: 'Dubai Police', reference: 'DP-55871', plate_code: 'X', plate_number: '11111', occurred_at: at(-8, 9), location: 'Al Khail Rd', amount: 400 },
  ].map((f) => ({ id: uuid(), admin_fee: 0, status: 'new', vehicle_id: null, rental_id: null, customer_id: null, employee_id: null, invoice_id: null,
    reconciled_at: null, source: '', description: '', black_points: 0, created_at: f.occurred_at, imported_at: null, ...f }));
  const maintenance = [
    { id: uuid(), vehicle_id: vehicles[7].id, kind: 'repair', job_type: 'AC not cooling', description: 'AC compressor replacement', vendor: '', supplier_id: suppliers[0].id, employee_id: employees[0].id, cost: 1850, odometer: vehicles[7].odometer, status: 'open', opened_on: day(-1), expected_on: day(2), closed_on: null, created_at: at(-1) },
    { id: uuid(), vehicle_id: vehicles[0].id, kind: 'service', job_type: 'General service', description: '20,000 km service', vendor: '', supplier_id: suppliers[0].id, employee_id: null, cost: 1200, odometer: 15000, status: 'done', opened_on: day(-25), expected_on: null, closed_on: day(-24), created_at: at(-25) },
    { id: uuid(), vehicle_id: vehicles[5].id, kind: 'tyres', job_type: '', description: '4 new tyres', vendor: '', supplier_id: suppliers[1].id, employee_id: null, cost: 1400, odometer: null, status: 'done', opened_on: day(-50), expected_on: null, closed_on: day(-50), created_at: at(-50) },
  ];
  const expenses = [
    ['fuel', 'Fuel top-ups', 820, 41, -6], ['insurance', 'Fleet insurance instalment', 6200, 0, -12], ['marketing', 'Google Ads', 1500, 75, -9],
    ...[0, 1, 2, 3, 4, 5].flatMap((m) => [['salary', 'Staff salaries', 18500, 0, -18 - m * 30], ['rent', 'Office rent', 9000, 450, -16 - m * 30],
      ['utilities', 'DEWA + internet', 1050 + m * 20, 52, -3 - m * 30]]),
  ].map(([category, description, amount, vat, d]) => ({ id: uuid(), category, description, amount, vat, method: 'bank', spent_on: day(d), vehicle_id: null, created_by: 'demo-admin', created_at: at(d) }));
  // A staff movement under way (NRM) and a finished custody.
  vehicles[5].status = 'nrm';
  const movements = [
    { id: uuid(), ref: 'MV-1002', kind: 'nrm', vehicle_id: vehicles[5].id, employee_id: employees[0].id, from_branch_id: id('b', 1), to_branch_id: id('b', 2), purpose: 'Move car to the airport branch',
      status: 'open', out_at: at(0, 8), expected_in_at: at(0, 18), odometer_out: vehicles[5].odometer, fuel_out: 'full', in_at: null, odometer_in: null, fuel_in: null, notes: '', created_by: 'demo-admin', created_at: at(0, 8) },
    { id: uuid(), ref: 'MV-1001', kind: 'custody', vehicle_id: vehicles[6].id, employee_id: employees[1].id, from_branch_id: id('b', 1), to_branch_id: id('b', 1), purpose: 'Weekend on-call car',
      status: 'closed', out_at: at(-9, 18), expected_in_at: at(-7, 9), odometer_out: vehicles[6].odometer - 300, fuel_out: 'full', in_at: at(-7, 9), odometer_in: vehicles[6].odometer - 120, fuel_in: '3/4', notes: '', created_by: 'demo-admin', created_at: at(-9) },
  ];
  const insp = (r, kind, odo, extra = {}) => ({ id: uuid(), ref: '', kind, context: 'rental', rental_id: r.id, movement_id: null, vehicle_id: r.vehicle_id, at: kind === 'checkout' ? r.start_at : r.returned_at,
    odometer: odo, fuel: 'full', checklist: { 'Spare tyre': true, Toolkit: true, Jack: true, 'First aid kit': true, GPS: false, 'Baby seat': false, Handbook: true },
    photos: [], notes: '', staff_name: 'Maria Santos', customer_signature: '', staff_signature: '', created_by: 'demo-agent', created_at: r.start_at, ...extra });
  const inspections = [insp(recent[0], 'checkout', recent[0].odometer_out), insp(recent[1], 'checkout', recent[1].odometer_out), insp(recent[5], 'checkout', 15000), insp(recent[5], 'checkin', 15820, { fuel: '3/4' })];
  inspections.sort((a, b) => new Date(a.at) - new Date(b.at)).forEach((x, i) => { x.ref = `CC-${1001 + i}`; }); inspections.reverse();
  const damages = [
    { id: uuid(), vehicle_id: vehicles[0].id, inspection_id: inspections.find((x) => x.rental_id === recent[0].id).id, view: 'exterior', x: 22, y: 18, kind: 'scratch', severity: 'minor', note: 'Front bumper, left', photos: [], status: 'open', repaired_on: null, maintenance_id: null, created_by: 'demo-agent', created_at: recent[0].start_at },
    { id: uuid(), vehicle_id: vehicles[0].id, inspection_id: null, view: 'interior', x: 64, y: 40, kind: 'stain', severity: 'minor', note: 'Rear seat', photos: [], status: 'open', repaired_on: null, maintenance_id: null, created_by: 'demo-agent', created_at: at(-30) },
    { id: uuid(), vehicle_id: vehicles[3].id, inspection_id: null, view: 'exterior', x: 70, y: 80, kind: 'dent', severity: 'major', note: 'Rear door', photos: [], status: 'repaired', repaired_on: day(-12), maintenance_id: null, created_by: 'demo-agent', created_at: at(-15) },
  ];
  const bills = [
    { id: uuid(), ref: 'BL-1001', supplier_id: suppliers[0].id, bill_no: 'AFS-9921', bill_date: day(-24), due_date: day(6), category: 'maintenance', description: '20,000 km service G 18703', amount: 1200, vat: 60, vehicle_id: vehicles[0].id, maintenance_id: maintenance[1].id, status: 'open', created_by: 'demo-accountant', created_at: at(-24) },
    { id: uuid(), ref: 'BL-1002', supplier_id: suppliers[1].id, bill_no: 'TP-3310', bill_date: day(-50), due_date: day(-20), category: 'tyres', description: '4 tyres DD 71278', amount: 1400, vat: 70, vehicle_id: vehicles[5].id, maintenance_id: maintenance[2].id, status: 'open', created_by: 'demo-accountant', created_at: at(-50) },
    { id: uuid(), ref: 'BL-1003', supplier_id: suppliers[2].id, bill_no: 'OI-2026-77', bill_date: day(-75), due_date: day(-45), category: 'insurance', description: 'Fleet insurance Q3', amount: 6200, vat: 0, vehicle_id: null, maintenance_id: null, status: 'open', created_by: 'demo-accountant', created_at: at(-75) },
  ];
  const vouchers = [
    { id: uuid(), ref: 'PV-1001', direction: 'payment', party_type: 'supplier', supplier_id: suppliers[1].id, employee_id: null, party_name: '', purpose: 'bill', method: 'bank', amount: 1470, paid_on: day(-30), cheque_no: 'TRF-00812', note: 'Tyres', created_by: 'demo-accountant', created_at: at(-30) },
    { id: uuid(), ref: 'PV-1002', direction: 'payment', party_type: 'supplier', supplier_id: suppliers[2].id, employee_id: null, party_name: '', purpose: 'bill', method: 'cheque', amount: 3000, paid_on: day(-40), cheque_no: 'CHQ-1188', note: '', created_by: 'demo-accountant', created_at: at(-40) },
    { id: uuid(), ref: 'PV-1003', direction: 'payment', party_type: 'employee', supplier_id: null, employee_id: employees[0].id, party_name: '', purpose: 'advance', method: 'cash', amount: 500, paid_on: day(-10), cheque_no: '', note: 'Salary advance', created_by: 'demo-accountant', created_at: at(-10) },
  ];
  const masters = [];
  const M = (kind, value, sort = 0, parent = '') => masters.push({ id: uuid(), kind, value, parent, sort, active: true, created_at: at(-300) });
  ['Spare tyre', 'Toolkit', 'Jack', 'First aid kit', 'Fire extinguisher', 'GPS', 'Baby seat', 'Handbook', 'Registration card (Mulkiya)'].forEach((v, i) => M('checklist', v, i + 1));
  ['Oil and filter change', 'General service', 'Brake service', 'Tyre rotation and alignment', 'AC service', 'Battery check'].forEach((v, i) => M('service_type', v, i + 1));
  ['Accident damage', 'Body scratch or dent', 'Engine fault', 'Electrical fault', 'Puncture', 'Windscreen chip or crack', 'AC not cooling'].forEach((v, i) => M('defect_type', v, i + 1));
  ['1.6L', '2.0L', '2.5L', '3.0L', '3.5L', '5.0L V8', '6.2L V8'].forEach((v, i) => M('engine', v, i + 1));
  ['White', 'Black', 'Silver', 'Grey', 'Red', 'Blue', 'Yellow'].forEach((v, i) => M('color', v, i + 1));
  [...new Set(vehicles.map((v) => v.make))].forEach((v) => M('make', v));
  [...new Set(vehicles.map((v) => `${v.make}|${v.model}`))].forEach((k) => { const [mk, md] = k.split('|'); M('model', md, 0, mk); });
  const rental_events = recent.map((r) => ({ id: 0, rental_id: r.id, at: r.created_at, action: 'opened', details: `${r.status}`, actor: 'demo-admin', actor_name: 'Faisal' }));
  rental_events.push({ id: 0, rental_id: recent[2].id, at: at(-2), action: 'extended', details: 'end_at: earlier → later', actor: 'demo-agent', actor_name: 'Hussein' });
  rental_events.push({ id: 0, rental_id: recent[7].id, at: at(-7), action: 'cancelled', details: 'status: booked → cancelled; cancel_reason: — → Flight cancelled', actor: 'demo-agent', actor_name: 'Hussein' });
  rental_events.forEach((e, i) => { e.id = i + 1; });
  const profiles = [
    { id: 'demo-admin', email: 'faisal@demo.local', full_name: 'Faisal', role: 'admin', active: true, is_super_admin: true, branch_id: id('b', 1), department_id: null, created_at: at(-200) },
    { id: 'demo-manager', email: 'fuad@demo.local', full_name: 'Fuad', role: 'manager', active: true, branch_id: id('b', 1), department_id: id('d', 1), created_at: at(-190) },
    { id: 'demo-agent', email: 'hussein@demo.local', full_name: 'Hussein', role: 'agent', active: true, branch_id: id('b', 2), department_id: id('d', 1), created_at: at(-180) },
    { id: 'demo-accountant', email: 'abu.saed@demo.local', full_name: 'Abu Saed', role: 'accountant', active: true, branch_id: id('b', 1), department_id: id('d', 2), created_at: at(-170) },
    { id: 'demo-staff', email: 'sara@demo.local', full_name: 'Sara', role: 'staff', active: true, access: { ...STAFF_DEFAULT }, branch_id: id('b', 2), department_id: id('d', 1), created_at: at(-60) },
    { id: 'demo-new', email: 'new.hire@demo.local', full_name: 'New hire', role: 'agent', active: false, branch_id: null, department_id: null, created_at: at(-1) },
  ];
  const settings = { id: true, company_name: 'Anamira Car Rental', company_phone: '+971 4 000 0000', company_address: 'Al Quoz, Dubai, UAE', trn: '100000000000003', currency: 'AED', vat_rate: 5, salik_fee: 1, fine_fee_pct: 10,
    company_email: 'info@anamira.example', company_website: '', trade_license: '', default_deposit: 1000, alert_days: 30, service_interval_km: 10000, invoice_fines_on_close: true, fines_invoice_from: day(-60), prices_include_vat: true, salik_rate: null, darb_rate: null, rental_vat_rate: 0 };
  const db = { vehicles, customers, rentals, payments, fines, maintenance, expenses, profiles, settings, activity_log: [], branches, departments, masters, employees, suppliers,
    tariff_groups, tariff_cards, movements, invoices: [], team_invites: [], bills, vouchers, inspections, damages, vehicle_replacements: [], rental_events, photos: {},
    seq: { rental: 1009, payment: 5010, log: 1, event: rental_events.length + 1, customer: 1010, supplier: 104, employee: 104, movement: 1003, invoice: 1001, bill: 1004, voucher: 1004, inspection: 1001 + inspections.length } };
  return db;
}

// Adds the accounting tables to demo data (new or saved before the accounting release), like the migration does.
function upgradeAccounting(db, fresh) {
  // v3.18: the starter headings become classification headings (like the migration)
  for (const a of db.accounts || []) a.is_category ??= !a.parent_id && !a.postable && CATEGORY_CODES.includes(a.code);
  if (db.accounts) return;
  const at = new Date().toISOString();
  Object.assign(db, seedAccounting(at));
  db.seq.journal ??= 1001; db.seq.asset ??= 1001;
  Object.assign(db.settings, { approval_limit: db.settings.approval_limit ?? 10000, fiscal_year_start: db.settings.fiscal_year_start ?? 1, company_emirate: db.settings.company_emirate || 'Dubai' });
  db.payments.forEach((p) => Object.assign(p, { status: p.status || 'posted', currency: p.currency || 'AED', fx_rate: p.fx_rate || 1, amount_base: p.amount_base ?? round2(p.amount),
    cash_account_id: p.cash_account_id ?? null, reference: p.reference ?? '', cancel_reason: p.cancel_reason ?? '', cancelled_at: p.cancelled_at ?? null, cancelled_by: p.cancelled_by ?? null }));
  db.vouchers.forEach((v) => Object.assign(v, { status: v.status || 'posted', currency: v.currency || 'AED', fx_rate: v.fx_rate || 1, amount_base: v.amount_base ?? round2(v.amount),
    cash_account_id: v.cash_account_id ?? null, account_id: v.account_id ?? null, submitted_by: v.submitted_by ?? v.created_by ?? null, submitted_at: v.submitted_at ?? v.created_at ?? null,
    approved_by: null, approved_at: null, cancel_reason: '', cancelled_at: null, cancelled_by: null }));
  db.bills.forEach((b) => { b.account_id ??= null; });
  db.suppliers.forEach((s) => { s.payable_account_id ??= null; });
  db.expenses.forEach((e) => { e.account_id ??= null; e.cash_account_id ??= null; e.supplier_id ??= null; e.invoice_no ??= ''; e.car_text ??= ''; });
  // Old supplier payments for bills: link each to the oldest open bill of that supplier, up to what is still owed.
  const owed = new Map(db.bills.filter((b) => b.status === 'open').map((b) => [b.id, round2(+b.amount + +b.vat)]));
  for (const v of [...db.vouchers].filter((x) => x.direction === 'payment' && x.party_type === 'supplier' && x.purpose === 'bill').sort((a, b) => a.paid_on.localeCompare(b.paid_on))) {
    let left = round2(v.amount_base);
    for (const b of db.bills.filter((x) => x.supplier_id === v.supplier_id && owed.get(x.id) > 0).sort((x, y) => x.bill_date.localeCompare(y.bill_date))) {
      const amt = Math.min(left, owed.get(b.id)); if (amt <= 0) break;
      db.allocations.push({ id: uuid(), payment_id: null, invoice_id: null, voucher_id: v.id, bill_id: b.id, amount: amt, allocated_on: v.paid_on, note: 'Linked automatically', created_by: v.created_by, created_at: at });
      owed.set(b.id, round2(owed.get(b.id) - amt)); left = round2(left - amt);
    }
  }
  if (!fresh) return;
  // Sample opening balances and the fleet as fixed assets, so the statements have something to show.
  const first = [...db.rentals].map((r) => r.start_at).sort()[0] || at;
  const openOn = dateInput(new Date(new Date(first).getTime() - 30 * DAY));
  const code = (c) => db.accounts.find((a) => a.code === c).id;
  let fleet = 0;
  db.vehicles.forEach((v, i) => {
    const cost = round2(+v.daily_rate * 150); fleet += cost;
    db.assets.push({ id: uuid(), code: `FA-${db.seq.asset++}`, name: `${v.make} ${v.model} ${v.plate_code} ${v.plate_number}`.trim(), category: 'vehicle', vehicle_id: v.id, branch_id: v.branch_id || null,
      asset_account_id: code('1500'), purchase_date: openOn, cost, residual: round2(cost * 0.3), life_months: 48, depreciation_start: dateInput(new Date(new Date(`${openOn}T12:00:00`).getFullYear(), new Date(`${openOn}T12:00:00`).getMonth() + 1, 1)),
      accumulated_opening: 0, status: 'active', disposed_on: null, disposal_amount: 0, supplier_id: null, notes: i === 0 ? 'Sample asset' : '', created_by: 'demo-admin', created_at: at });
  });
  const j = { id: uuid(), ref: `JV-${db.seq.journal++}`, entry_date: openOn, reference: 'OPENING', description: 'Opening balances (sample)', source_type: 'manual', source_id: null, source_ref: '',
    status: 'posted', total: round2(fleet + 270000), reversal_of: null, reversed_by: null, reversal_reason: '', created_by: 'demo-admin', created_at: at, submitted_by: null, submitted_at: null,
    approved_by: null, approved_at: null, posted_by: 'demo-admin', posted_at: at };
  db.journals.unshift(j);
  [[code('1020'), 250000, 0, 'Bank balance'], [code('1010'), 20000, 0, 'Cash in safe'], [code('1500'), fleet, 0, 'Fleet at cost'], [code('3100'), 0, round2(fleet + 270000), "Owner's capital"]]
    .forEach(([account_id, debit, credit, memo], i) => db.journal_lines.push({ id: uuid(), journal_id: j.id, line_no: i + 1, account_id, debit, credit, memo, branch_id: null, vehicle_id: null,
      customer_id: null, supplier_id: null, employee_id: null, asset_id: null, tax_base: 0 }));
}

// v3.17: rentals are non-VAT (like 20261215000001_rentals_no_vat.sql): VAT 0 on every agreement, its own amount kept.
function upgradeNoVatRentals(db) {
  if (db.noVatRentals) return false;
  db.settings.rental_vat_rate ??= 0;
  db.rentals.forEach((r) => {
    if (!(+r.vat_rate) && !(+r.vat)) return;
    const gross = r.price_includes_vat ? +r.total : +r.subtotal;
    Object.assign(r, { vat_rate: 0, vat: 0, subtotal: round2(gross), total: round2(gross) });
  });
  db.noVatRentals = true;
  return true;
}

// v3.2: VAT basis on prices and agreements, VAT treatment on invoices, bills and expenses (like 20261201000001_vat_inclusive.sql).
function upgradeVat(db) {
  if (db.vatUpgraded) return false;
  const rate = +db.settings.vat_rate || 0;
  db.settings.prices_include_vat ??= true;
  db.vehicles.forEach((v) => { v.price_includes_vat ??= true; });
  db.tariff_cards.forEach((c) => { c.price_includes_vat ??= true; });
  db.rentals.forEach((r) => { r.price_includes_vat ??= false; });
  const mark = (x, isInvoice) => {
    if (x.vat_treatment) return;
    x.vat_rate ??= rate; x.entered_amount = x.amount;
    const std = Math.abs(+x.vat - round2(+x.amount * rate / 100)) <= 0.01;
    x.vat_treatment = isInvoice ? (x.kind === 'fines' || +x.vat === 0 ? 'manual' : std ? 'exclusive' : 'manual') : (+x.vat === 0 ? 'none' : std ? 'exclusive' : 'manual');
    if (isInvoice) {
      const fee = db.fines.filter((f) => f.invoice_id === x.id).reduce((a, f) => a + +f.admin_fee, 0);
      x.taxable_amount = +x.vat === 0 ? 0 : x.kind === 'fines' ? Math.min(+x.amount, round2(fee)) : +x.amount;
    }
  };
  db.invoices.forEach((x) => mark(x, true)); db.bills.forEach((x) => mark(x)); db.expenses.forEach((x) => mark(x));
  db.vatUpgraded = true;
  return true;
}

// v3.21 (20261215000004_operational_cars.sql): company cars that are not rented out
function upgradeOpCars(db) {
  if (!db.operational_cars) {
    const now = new Date().toISOString();
    db.operational_cars = [['Hyundai', 'Kona'], ['KIA', 'K8']].map(([make, model]) => ({ id: crypto.randomUUID(), make, model, year: null, plate: '', color: '', notes: '', active: true, created_by: null, created_at: now, updated_at: now }));
  }
  (db.expenses || []).forEach((e) => { e.operational_car_id ??= null; });
}

export function createDemoBackend() {
  let db;
  try { db = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { db = null; }
  const fresh = !db || !db.seq || !db.movements;
  if (fresh) db = seed();
  db.past_rentals ||= []; // v3.12
  upgradeOpCars(db);
  let role = db.viewAs || 'admin';
  const glCtx = { me: () => meId(), hasRole: (...r) => r.includes(role) };
  let gl;
  const startGL = (isNew) => {
    const needs = !db.accounts;
    upgradeAccounting(db, isNew);
    gl = createGL(db, glCtx);
    if (needs) {
      const was = role; role = 'admin';
      try {
        gl.postAll();
        if (isNew) { // depreciation for each month that has ended since the fleet was bought
          const m = new Date(`${db.assets[0]?.depreciation_start || todayDxb()}T12:00:00`);
          for (const end = todayDxb().slice(0, 7); dateInput(m).slice(0, 7) < end; m.setMonth(m.getMonth() + 1)) gl.depreciate(dateInput(m));
        }
      } finally { role = was; }
    }
    return needs;
  };
  let listener = () => {};
  const save = () => {
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch {
      // Storage full (usually photos): drop stored photos and try again so the rest of the demo keeps working.
      try { db.photos = {}; localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* blocked */ }
    }
  };
  const meId = () => `demo-${role}`;
  let purging = false;   // set only inside deleteCustomer (v3.7)
  const meName = () => find('profiles', meId())?.full_name || role;
  const deny = () => { throw new Error('Your role is not allowed to do this.'); };
  const need = (table, action) => { if (!canMe(table, action)) deny(); };
  const find = (table, id) => db[table].find((r) => r.id === id);
  // Team members' per-area levels come from their profile, like profiles.access in the database.
  // v3.39: the super admin tools of Operations and Money are open to every admin (mirror private.is_admin_tools()).
  const adminTools = () => !db.viewOnly && (role === 'admin' || superAdmin(find('profiles', meId())));
  function canMe(table, action) {
    if (superAdminOnly(table, action)) return adminTools();
    return can(role, table, action, db.profiles.find((p) => p.id === meId())?.access);
  }
  // Demos saved before v3.1 get the team member and the invite list.
  let upgraded = false;
  if (!db.team_invites) { db.team_invites = []; upgraded = true; }
  // v3.4: demos saved before the super admin existed: the demo admin becomes it.
  if (!db.profiles.some((p) => p.is_super_admin)) { const a = db.profiles.find((p) => p.id === 'demo-admin'); if (a) { a.is_super_admin = true; upgraded = true; } }
  if (!db.profiles.some((p) => p.id === 'demo-staff')) {
    db.profiles.push({ id: 'demo-staff', email: 'sara@demo.local', full_name: 'Sara', role: 'staff', active: true, access: { ...STAFF_DEFAULT }, branch_id: null, department_id: null, created_at: new Date().toISOString() });
    upgraded = true;
  }
  const validAccess = (a) => a && typeof a === 'object' && !Array.isArray(a)
    && Object.entries(a).every(([k, v]) => STAFF_AREAS.find((x) => x.id === k)?.levels.includes(v));
  if (upgradeVat(db)) upgraded = true;
  if (upgradeNoVatRentals(db)) upgraded = true;
  if (startGL(fresh) || fresh || upgraded) save();
  // Every write runs as one transaction, like in the database: on any error the data goes back to how it was.
  // After the write, each changed document is posted to the ledger (the gl_doc_after trigger in the database).
  const GL_DOCS = ['rentals', 'invoices', 'payments', 'bills', 'expenses', 'vouchers', 'fines', 'allocations'];
  const sig = () => Object.fromEntries(GL_DOCS.map((t) => [t, new Map(db[t].map((r) => [r.id, JSON.stringify(r)]))]));
  const restore = (snap) => { const keep = { photos: db.photos, docs: db.docs }; for (const k of Object.keys(db)) delete db[k]; Object.assign(db, JSON.parse(snap), keep); };
  function tx(fn) {
    const snap = JSON.stringify({ ...db, photos: undefined, docs: undefined }); const before = sig();
    const apOf = () => new Map(db.suppliers.map((s) => [s.id, s.payable_account_id || null])); const ap0 = apOf();
    try {
      const out = fn(); const after = sig();
      for (const t of GL_DOCS) for (const id of new Set([...before[t].keys(), ...after[t].keys()])) if (before[t].get(id) !== after[t].get(id)) gl.syncDoc(t, id);
      // v3.48: a supplier's new payable account moves their bills and payments (suppliers_payable_after in the database)
      for (const [sid, a] of apOf()) if (ap0.has(sid) && ap0.get(sid) !== a) for (const t of ['bills', 'vouchers']) db[t].filter((x) => x.supplier_id === sid).forEach((x) => gl.syncDoc(t, x.id));
      save(); return out;
    } catch (e) { restore(snap); throw e; }
  }
  const PK = { gl_mappings: 'key', currencies: 'code', fiscal_periods: 'month' };
  const findPk = (table, id) => db[table].find((r) => r[PK[table] || 'id'] === id);
  const plateOf = (v) => (v ? `${v.plate_code} ${v.plate_number}`.trim() : '');
  // Like private.write_log(): who did it, and the values before and after (signatures become a marker).
  const strip = (r) => { const o = { ...r }; delete o.updated_at; for (const k of ['customer_signature', 'staff_signature']) if (k in o) o[k] = o[k] ? '[signature]' : null; return o; };
  const log = (entity, row, action, extra = '', changes = '', before = null) => {
    let oldData = null; let newData = null;
    if (action === 'insert') newData = strip(row);
    else if (action === 'delete') oldData = strip(row);
    else if (before) {
      const a = strip(before); const b = strip(row); oldData = {}; newData = {};
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) { oldData[k] = a[k] ?? null; newData[k] = b[k] ?? null; }
      if (!Object.keys(newData).length) return;
    }
    const me = db.profiles.find((x) => x.id === meId());
    const label = row.ref || (row.code && (row.full_name || row.name) ? `${row.code} ${row.full_name || row.name}` : '') || row.full_name || row.name
      || (row.plate_number ? `${row.plate_code} ${row.plate_number}` : '') || row.value || row.description || '';
    db.activity_log.unshift({ id: db.seq.log++, at: new Date().toISOString(), actor: meId(), actor_name: meName(), actor_email: me?.email || '', actor_role: role,
      entity, entity_id: row.id, action, summary: (label + extra).slice(0, 200), changes: changes.slice(0, 1500), old_data: oldData, new_data: newData });
    db.activity_log.length = Math.min(db.activity_log.length, 1000);
  };
  const diff = (prev, next) => Object.keys(next).filter((k) => !['updated_at', 'customer_signature', 'staff_signature', 'photos'].includes(k)
    && JSON.stringify(prev[k] ?? null) !== JSON.stringify(next[k] ?? null))
    .map((k) => `${k}: ${String(prev[k] ?? '—').slice(0, 40)} → ${String(next[k] ?? '—').slice(0, 40)}`).join('; ');

  // ── Agreement editing log (mirrors private.rental_events_log) ──
  const EVENT_KEYS = ['status', 'customer_id', 'vehicle_id', 'start_at', 'end_at', 'returned_at', 'daily_rate', 'extras', 'discount', 'vat_rate', 'deposit',
    'odometer_out', 'odometer_in', 'fuel_out', 'fuel_in', 'km_per_day', 'extra_km_rate', 'extra_km_charge', 'driver_name', 'driver_license', 'driver_phone',
    'branch_out_id', 'branch_in_id', 'total', 'notes', 'cancel_reason'];
  const fmtD = (v) => (v ? new Date(v).toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '') : '—');
  function rentalEvent(next, prev) {
    let act; const det = [];
    if (!prev) { act = 'opened'; det.push(`${fmtD(next.start_at)} → ${fmtD(next.end_at)}, ${next.status}`); }
    else {
      for (const k of EVENT_KEYS) {
        if (JSON.stringify(prev[k] ?? null) === JSON.stringify(next[k] ?? null) || (+prev[k] === +next[k] && prev[k] !== '' && next[k] !== '' && prev[k] != null && next[k] != null && !isNaN(+prev[k]))) continue;
        let ov = prev[k]; let nv = next[k];
        if (k === 'vehicle_id') { ov = plateOf(find('vehicles', ov)); nv = plateOf(find('vehicles', nv)); }
        if (k === 'customer_id') { ov = find('customers', ov)?.full_name; nv = find('customers', nv)?.full_name; }
        if (k.startsWith('branch_')) { ov = find('branches', ov)?.name; nv = find('branches', nv)?.name; }
        if (['start_at', 'end_at', 'returned_at'].includes(k)) { ov = ov && fmtD(ov); nv = nv && fmtD(nv); }
        det.push(`${k}: ${String(ov ?? '—').slice(0, 60)} → ${String(nv ?? '—').slice(0, 60)}`);
      }
      if (!det.length) return;
      act = next.status !== prev.status ? ({ active: 'handed_over', returned: 'closed', cancelled: 'cancelled' }[next.status] || 'edited')
        : next.vehicle_id !== prev.vehicle_id ? 'vehicle_replaced'
          : next.driver_name !== prev.driver_name && prev.driver_name ? 'driver_replaced'
            : new Date(next.end_at) > new Date(prev.end_at) ? 'extended' : new Date(next.end_at) < new Date(prev.end_at) ? 'cut_short' : 'edited';
    }
    db.rental_events.unshift({ id: db.seq.event++, rental_id: next.id, at: new Date().toISOString(), action: act, details: det.join('; ').slice(0, 2000), actor: meId(), actor_name: meName() });
  }

  const priorKm = (rentalId) => db.vehicle_replacements.filter((x) => x.rental_id === rentalId)
    .reduce((a, x) => a + Math.max(0, x.old_odometer_in - (x.old_odometer_out ?? x.old_odometer_in)), 0);

  function rentalRules(next, prev, { replacing = false, superEdit = false } = {}) {
    if (prev) {
      if (superEdit) {
        // v3.9 super_edit_rental: only the dates, days charged and daily rate change, also on a returned agreement
        if (prev.status === 'cancelled') throw new Error(`Rental ${prev.ref} is cancelled and cannot be changed`);
      } else if (['returned', 'cancelled'].includes(prev.status)) throw new Error(`Rental ${prev.ref} is closed and cannot be changed`);
      else if (['start_at', 'end_at', 'returned_at'].some((k) => String(next[k] ?? '') !== String(prev[k] ?? ''))) next.days_charged = null;
      if (next.status !== prev.status && !RENTAL_FLOW[prev.status].includes(next.status)) throw new Error(`Cannot move rental from ${prev.status} to ${next.status}`);
      if (prev.status === 'active' && (next.customer_id !== prev.customer_id || (next.vehicle_id !== prev.vehicle_id && !replacing))) {
        throw new Error('Car and customer cannot change once the rental has started. Use Replace vehicle to swap the car.');
      }
      next.cancelled_at = next.status === 'cancelled' ? (prev.cancelled_at || new Date().toISOString()) : null;
    } else if (!['booked', 'active'].includes(next.status)) throw new Error('New rentals start as booked or active');
    if (!prev) next.days_charged = null;
    if (!(new Date(next.end_at) > new Date(next.start_at))) throw new Error('End must be after start');
    const c = find('customers', next.customer_id); const v = find('vehicles', next.vehicle_id);
    if (!c || !v) throw new Error('Pick a customer and a car');
    if (next.price_includes_vat == null) {
      next.price_includes_vat = prev ? prev.price_includes_vat
        : (find('tariff_cards', next.tariff_card_id)?.price_includes_vat ?? v.price_includes_vat ?? db.settings.prices_include_vat ?? true);
    }
    next.price_includes_vat = !!next.price_includes_vat;
    if (c.blacklisted && (!prev || next.status === 'active')) throw new Error(`Customer ${c.full_name} is blacklisted`);
    if (v.status === 'retired') throw new Error(`Car ${v.plate_number} is retired`);
    if (['booked', 'active'].includes(next.status) && db.rentals.some((r) => r.id !== next.id && r.vehicle_id === next.vehicle_id &&
        ['booked', 'active'].includes(r.status) && overlaps(r.start_at, r.end_at, next.start_at, next.end_at))) {
      throw new Error('This car is already booked for part of those dates.');
    }
    if (next.status === 'active' && (!prev || prev.status === 'booked' || replacing)) {
      if (v.status === 'maintenance') throw new Error(`Car ${v.plate_number} is in maintenance`);
      if (['nrm', 'custody'].includes(v.status)) throw new Error(`Car ${v.plate_number} is out on a staff movement. Close the movement first.`);
      if (db.rentals.some((r) => r.id !== next.id && r.vehicle_id === v.id && r.status === 'active')) throw new Error(`Car ${v.plate_number} is still out on another rental`);
      next.odometer_out ??= v.odometer;
    }
    if (next.status === 'returned') {
      next.returned_at ||= new Date().toISOString();
      if (next.odometer_in == null || next.odometer_in === '') throw new Error('Enter the odometer reading on return');
      if (!next.fuel_in) throw new Error('Enter the fuel level on return');
      if (next.odometer_out != null && +next.odometer_in < +next.odometer_out) throw new Error('Odometer in cannot be lower than odometer out');
    }
    const p = priceRental(next, { priorKm: priorKm(next.id), withKm: next.status === 'returned' });
    if (p.subtotal < 0) throw new Error('Discount is larger than the rental amount');
    Object.assign(next, p);
    // side effects on the car
    if (next.status === 'active') v.status = 'rented';
    if (prev?.status === 'active' && next.status === 'returned') {
      if (v.status === 'rented') v.status = 'available';
      v.odometer = Math.max(v.odometer, +next.odometer_in || 0);
      if (next.branch_in_id) v.branch_id = next.branch_in_id;
    }
  }
  function afterRental(next, prev) {
    rentalEvent(next, prev);
    if (prev?.status === 'active' && next.status === 'returned' && db.settings.invoice_fines_on_close !== false) invoicePending(next.id);
  }

  function maintenanceRules(m, prev) {
    const v = find('vehicles', m.vehicle_id); if (!v) throw new Error('Pick a car');
    if (m.status === 'open') {
      if (db.rentals.some((r) => r.vehicle_id === v.id && r.status === 'active')) throw new Error('This car is out on a rental. Return it first.');
      if (['nrm', 'custody'].includes(v.status)) throw new Error('This car is out on a staff movement. Close the movement first.');
      if (v.status === 'available') v.status = 'maintenance';
    } else {
      m.closed_on ||= new Date().toISOString().slice(0, 10);
      if (!db.maintenance.some((x) => x.vehicle_id === v.id && x.status === 'open' && x.id !== m.id) && v.status === 'maintenance') v.status = 'available';
      if (m.kind === 'service' && (!prev || prev.status === 'open')) v.last_service_km = Math.max(+v.last_service_km || 0, +(m.odometer ?? v.odometer));
    }
    if (m.odometer) v.odometer = Math.max(v.odometer, +m.odometer);
  }

  function movementRules(m, prev) {
    const v = find('vehicles', m.vehicle_id); if (!v) throw new Error('Pick a car');
    if (prev) {
      if (prev.status === 'closed') throw new Error(`Movement ${prev.ref} is closed and cannot be changed`);
      if (m.vehicle_id !== prev.vehicle_id || m.kind !== prev.kind) throw new Error('Car and type cannot change once the movement is open');
    } else {
      if (m.status !== 'open') throw new Error('New movements start open');
      if (!m.employee_id) throw new Error('Pick the employee who takes the car');
      if (v.status !== 'available') throw new Error(`Car ${v.plate_number} is not available for a staff movement (it is ${v.status})`);
      m.odometer_out ??= v.odometer; m.from_branch_id ||= v.branch_id || null;
    }
    if (m.status === 'closed') {
      m.in_at ||= new Date().toISOString();
      if (m.odometer_in == null || m.odometer_in === '') throw new Error('Enter the odometer reading on return');
      if (!m.fuel_in) throw new Error('Enter the fuel level on return');
      if (+m.odometer_in < +m.odometer_out) throw new Error(`Odometer in cannot be lower than odometer out (${m.odometer_out})`);
      if (new Date(m.in_at) < new Date(m.out_at)) throw new Error('Return time cannot be before the car went out');
      if (v.status === m.kind) v.status = 'available';
      v.odometer = Math.max(v.odometer, +m.odometer_in); if (m.to_branch_id) v.branch_id = m.to_branch_id;
    } else if (!prev) v.status = m.kind;
  }

  // ── v3.9: the super admin corrects payments and the days of an agreement (mirror 20261205000001_super_admin_edits.sql) ──
  const isSuper = () => superAdmin(find('profiles', meId()));
  const isAdminTools = () => adminTools();
  const dxb = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Dubai', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).replace(',', '');
  const reasonOf = (r) => String(r || '').trim().slice(0, 300);
  const histEvent = (rentalId, details) => { if (rentalId) db.rental_events.unshift({ id: db.seq.event++, rental_id: rentalId, at: new Date().toISOString(), action: 'edited', details: details.slice(0, 2000), actor: meId(), actor_name: meName() }); };
  function superEditPayment({ p_id, p_kind, p_method, p_amount, p_paid_at, p_reference, p_note, p_reason }) {
    if (!isAdminTools()) throw new Error('Only an admin can change a payment');
    const p = find('payments', p_id); if (!p) throw new Error('Payment not found');
    if (p.status === 'cancelled') throw new Error(`Payment ${p.ref} is cancelled and cannot be changed`);
    const why = reasonOf(p_reason); if (why.length < 3) throw new Error('Say why the payment is being changed');
    if (!['payment', 'advance', 'refund', 'deposit', 'deposit_return'].includes(p_kind)) throw new Error('Pick the kind of payment');
    if (!['cash', 'card', 'bank', 'cheque'].includes(p_method)) throw new Error('Pick how it was paid');
    if (!(num(p_amount) > 0)) throw new Error('Amount must be more than zero');
    if (!p_paid_at) throw new Error('Enter the payment date');
    if (String(p_reference || '').length > 60) throw new Error('The reference can be at most 60 characters');
    const amt = round2(num(p_amount)); const chg = [];
    if (p_kind !== p.kind) chg.push(`kind ${p.kind} → ${p_kind}`);
    if (p_method !== p.method) chg.push(`method ${p.method} → ${p_method}`);
    if (amt !== num(p.amount)) chg.push(`amount ${num(p.amount).toFixed(2)} → ${amt.toFixed(2)}`);
    if (new Date(p_paid_at).getTime() !== new Date(p.paid_at).getTime()) chg.push(`date ${dxb(p.paid_at)} → ${dxb(p_paid_at)}`);
    if (String(p_reference || '') !== String(p.reference || '')) chg.push(`reference ${p.reference || '—'} → ${p_reference || '—'}`);
    const what = chg.join(', ') || 'note only';
    const before = { ...p };
    const next = { ...p, kind: p_kind, method: p_method, amount: amt, paid_at: new Date(p_paid_at).toISOString(), reference: String(p_reference || ''),
      cash_account_id: p_method !== p.method ? null : p.cash_account_id,
      note: `${String(p_note || '').trim()} [Changed by super admin: ${what}. ${why}]`.trim().slice(0, 1000) };
    gl.before('payments', next, p);
    Object.assign(p, next);
    histEvent(p.rental_id, `Payment ${p.ref} changed by super admin: ${what}. Reason: ${why}`);
    log('payments', p, 'update', '', diff(before, p), before); save();
    return { ref: p.ref, amount: p.amount_base, old_amount: before.amount_base, kind: p.kind, changes: chg };
  }
  function revokePayment(id, reason) {
    if (!isAdminTools()) throw new Error('Only an admin can revoke a payment');
    const p = find('payments', id); if (!p) throw new Error('Payment not found');
    if (p.status === 'cancelled') throw new Error(`Payment ${p.ref} is already cancelled`);
    const why = reasonOf(reason); if (!why) throw new Error('Give the reason for revoking');
    const before = { ...p };
    Object.assign(p, { status: 'cancelled', cancel_reason: why, cancelled_at: new Date().toISOString(), cancelled_by: meId() });
    histEvent(p.rental_id, `Payment ${p.ref} (${p.kind.replace(/_/g, ' ')} ${num(p.amount_base ?? p.amount).toFixed(2)}) revoked by super admin. Reason: ${why}`);
    log('payments', p, 'update', ' → cancelled', diff(before, p), before); save();
    return { ref: p.ref, amount: p.amount_base, kind: p.kind };
  }
  function superEditRental({ p_id, p_start, p_end, p_returned, p_days, p_daily_rate, p_reason }) {
    if (!isAdminTools()) throw new Error('Only an admin can change the days of an agreement');
    const r = find('rentals', p_id); if (!r) throw new Error('Rental not found');
    if (r.status === 'cancelled') throw new Error(`Rental ${r.ref} is cancelled and cannot be changed`);
    const why = reasonOf(p_reason); if (why.length < 3) throw new Error('Say why the agreement is being changed');
    if (!p_start || !p_end) throw new Error('Enter the start and the end');
    if (!(new Date(p_end) > new Date(p_start))) throw new Error('End must be after start');
    if (r.status === 'returned' && !p_returned) throw new Error('Enter when the car came back');
    if (p_returned && new Date(p_returned) < new Date(p_start)) throw new Error('The return cannot be before the start');
    if (p_days != null && p_days !== '' && (+p_days < 1 || +p_days > 3650)) throw new Error('Days must be between 1 and 3650');
    if (p_daily_rate == null || p_daily_rate === '' || num(p_daily_rate) < 0) throw new Error('Enter the daily rate');
    const before = { ...r };
    const next = { ...r, start_at: new Date(p_start).toISOString(), end_at: new Date(p_end).toISOString(),
      returned_at: r.status === 'returned' ? new Date(p_returned).toISOString() : null,
      days_charged: p_days == null || p_days === '' ? null : Math.trunc(+p_days), daily_rate: round2(num(p_daily_rate)) };
    rentalRules(next, r, { superEdit: true });
    gl.before('rentals', next, r);
    Object.assign(r, next);
    afterRental(r, before);
    histEvent(r.id, `Super admin correction: ${r.days} day(s) × ${num(r.daily_rate).toFixed(2)} = total ${num(r.total).toFixed(2)} (was ${before.days} day(s) × ${num(before.daily_rate).toFixed(2)} = ${num(before.total).toFixed(2)})${r.days_charged ? ' · days typed by hand' : ''}. Reason: ${why}`);
    log('rentals', r, 'update', '', diff(before, r), before); save();
    return { ref: r.ref, days: r.days, old_days: before.days, total: r.total, old_total: before.total };
  }

  // v3.23 super_reprice_rental: revoke the settlement payments picked, then the new price, all in one tx.
  function superRepriceRental({ p_id, p_days, p_daily_rate, p_extras, p_discount, p_revoke, p_reason }) {
    if (!isAdminTools()) throw new Error('Only an admin can re-price an agreement');
    const r = find('rentals', p_id); if (!r) throw new Error('Rental not found');
    if (r.status !== 'returned') throw new Error(`Rental ${r.ref} is not returned: use Edit or Edit days instead`);
    const why = reasonOf(p_reason); if (why.length < 3) throw new Error('Say why the agreement is being re-priced');
    if (p_days != null && p_days !== '' && (+p_days < 1 || +p_days > 3650)) throw new Error('Days must be between 1 and 3650');
    if (p_daily_rate == null || p_daily_rate === '' || num(p_daily_rate) < 0) throw new Error('Enter the daily rate');
    if (num(p_extras) < 0) throw new Error('Extras cannot be below 0');
    if (num(p_discount) < 0) throw new Error('Discount cannot be below 0');
    const refs = [];
    for (const id of p_revoke || []) {
      const p = find('payments', id);
      if (!p || p.rental_id !== p_id) throw new Error(`A payment picked is not on agreement ${r.ref}`);
      if (p.status === 'cancelled') throw new Error(`Payment ${p.ref} is already cancelled`);
      if (!['payment', 'refund', 'deposit_return'].includes(p.kind)) throw new Error(`Payment ${p.ref} is a ${p.kind.replace(/_/g, ' ')} and is not part of the settlement: revoke it on its own if needed`);
      if (db.allocations.some((a) => a.payment_id === p.id)) throw new Error(`Payment ${p.ref} is allocated to invoices: remove the allocations first`);
      revokePayment(p.id, `Agreement re-priced: ${why}`); refs.push(p.ref);
    }
    const before = { ...r };
    const next = { ...r, days_charged: p_days == null || p_days === '' ? null : Math.trunc(+p_days), daily_rate: round2(num(p_daily_rate)),
      extras: round2(num(p_extras)), discount: round2(num(p_discount)) };
    rentalRules(next, r, { superEdit: true });
    gl.before('rentals', next, r);
    Object.assign(r, next);
    afterRental(r, before);
    const f = (n) => num(n).toFixed(2);
    histEvent(r.id, `Re-priced by super admin: ${r.days} day(s) × ${f(r.daily_rate)} + extras ${f(r.extras)} − discount ${f(r.discount)} = total ${f(r.total)} (was ${before.days} day(s) × ${f(before.daily_rate)} + ${f(before.extras)} − ${f(before.discount)} = ${f(before.total)})${r.days_charged ? ' · days typed by hand' : ''}${refs.length ? ` · settlement payments revoked: ${refs.join(', ')}` : ''}. Reason: ${why}`);
    log('rentals', r, 'update', '', diff(before, r), before); save();
    const b = balanceOf(r, db.payments, db.invoices);
    return { ref: r.ref, days: r.days, total: r.total, old_total: before.total, revoked: refs, balance: b.balance, deposit_held: b.deposit_held };
  }

  // v3.29 super_clear_balance: the price becomes exactly what the customer paid (balance 0); payments untouched.
  function superClearBalance({ p_id, p_reason }) {
    if (!isSuper() && find('profiles', meId())?.role !== 'admin') throw new Error('Only an admin or the super admin can clear the balance of an agreement');
    const r = find('rentals', p_id); if (!r) throw new Error('Rental not found');
    if (r.status !== 'returned') throw new Error(`Rental ${r.ref} is not returned: clear the balance after the car is back`);
    const why = reasonOf(p_reason); if (why.length < 3) throw new Error('Say why the balance is being cleared');
    const b = balanceOf(r, db.payments, db.invoices); const gap = round2(num(b.balance));
    if (Math.abs(gap) < 0.01) throw new Error(`Rental ${r.ref} has no balance to clear`);
    if (num(r.vat_rate)) throw new Error(`Rental ${r.ref} has VAT: use Edit price instead`);
    if (gap > 0 && num(b.invoiced) > 0) throw new Error(`Rental ${r.ref} still owes ${gap} and has open invoices of ${b.invoiced} (Salik / fines): settle or delete the invoices first, or use Edit price`);
    const target = round2(num(r.total) - gap);
    if (target < 0) throw new Error(`Rental ${r.ref} would end up below 0`);
    let nd = num(r.discount) + gap; let ne = num(r.extras);
    if (nd < 0) { ne -= nd; nd = 0; }
    const before = { ...r };
    const next = { ...r, extras: round2(ne), discount: round2(nd) };
    rentalRules(next, r, { superEdit: true });
    if (round2(next.total) !== target || next.days !== r.days) throw new Error(`Rental ${r.ref} could not be cleared: use Edit price`);
    gl.before('rentals', next, r);
    Object.assign(r, next);
    afterRental(r, before);
    const f = (n) => num(n).toFixed(2);
    histEvent(r.id, `Balance ${f(gap)} cleared by ${isSuper() ? 'super admin' : 'admin'}: price set to what the customer paid. Total ${f(before.total)} → ${f(r.total)} (extras ${f(before.extras)} → ${f(r.extras)}, discount ${f(before.discount)} → ${f(r.discount)}). Reason: ${why}`);
    log('rentals', r, 'update', '', diff(before, r), before); save();
    return { ref: r.ref, cleared: gap, old_total: before.total, total: r.total, balance: balanceOf(r, db.payments, db.invoices).balance };
  }

  const DEFAULTS = {
    vehicles: { plate_code: '', emirate: 'Dubai', category: 'sedan', color: '', daily_rate: 0, weekly_rate: 0, monthly_rate: 0, status: 'available', odometer: 0, notes: '',
      branch_id: null, tariff_group_id: null, vin: '', engine_capacity: '', transmission: 'automatic', fuel_type: 'petrol', sipp_code: '', service_interval_km: null,
      last_service_km: null, next_service_date: null, defleeted_on: null, defleet_reason: '', defleet_price: 0 },
    customers: { kind: 'individual', account_type: 'cash', credit_limit: 0, phone: '', email: '', nationality: '', id_number: '', passport_number: '', license_number: '', address: '', trn: '', contact_person: '', blacklisted: false, notes: '' },
    rentals: { status: 'booked', extras: 0, discount: 0, vat_rate: 0, deposit: 0, fuel_out: 'full', notes: '', returned_at: null, odometer_in: null, fuel_in: null,
      branch_out_id: null, branch_in_id: null, tariff_card_id: null, km_per_day: 0, extra_km_rate: 0, extra_km_charge: 0, driver_name: '', driver_license: '', driver_phone: '', cancel_reason: '', cancelled_at: null },
    payments: { kind: 'payment', method: 'cash', note: '' },
    fines: { kind: 'salik', source: '', reference: '', plate_code: '', location: '', description: '', black_points: 0, admin_fee: 0, fee_vat: null, charge_rate: null, fee_typed: false, status: 'new', vehicle_id: null, rental_id: null, customer_id: null, employee_id: null, invoice_id: null, reconciled_at: null },
    maintenance: { kind: 'service', job_type: '', description: '', vendor: '', supplier_id: null, employee_id: null, cost: 0, status: 'open', closed_on: null, expected_on: null },
    expenses: { category: 'other', description: '', vat: 0, method: 'cash', vehicle_id: null, supplier_id: null, invoice_no: '', car_text: '', operational_car_id: null },
    operational_cars: { year: null, plate: '', color: '', notes: '', active: true },
    branches: { address: '', phone: '', active: true }, departments: { active: true }, masters: { parent: '', sort: 0, active: true },
    employees: { designation: '', department_id: null, branch_id: null, phone: '', email: '', emirates_id: '', passport_number: '', license_number: '', license_expiry: null, joined_on: null, active: true, notes: '' },
    suppliers: { category: 'other', contact_person: '', phone: '', email: '', trn: '', address: '', active: true, notes: '', payable_account_id: null },
    tariff_groups: { description: '', active: true },
    tariff_cards: { customer_id: null, valid_to: null, weekly_rate: 0, monthly_rate: 0, km_per_day: 0, extra_km_rate: 0, active: true, notes: '' },
    movements: { kind: 'nrm', from_branch_id: null, to_branch_id: null, purpose: '', status: 'open', expected_in_at: null, fuel_out: 'full', in_at: null, odometer_in: null, fuel_in: null, notes: '' },
    invoices: { rental_id: null, kind: 'other', due_on: null, description: '', vat: 0, status: 'open' },
    bills: { bill_no: '', due_date: null, category: 'other', description: '', vat: 0, vehicle_id: null, maintenance_id: null, status: 'open' },
    vouchers: { direction: 'payment', party_type: 'supplier', supplier_id: null, employee_id: null, party_name: '', purpose: 'bill', method: 'bank', cheque_no: '', note: '' },
  };
  const KEEP_EMPTY = ['invoice_no', 'car_text', 'notes', 'description', 'note', 'plate_code', 'reference', 'code', 'address', 'phone', 'email', 'purpose', 'job_type', 'vendor', 'bill_no',
    'cheque_no', 'party_name', 'parent', 'driver_name', 'driver_license', 'driver_phone', 'cancel_reason', 'designation', 'emirates_id', 'passport_number',
    'license_number', 'id_number', 'nationality', 'trn', 'contact_person', 'vin', 'engine_capacity', 'sipp_code', 'color', 'source', 'location', 'defleet_reason'];
  const clean = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, v === '' && !KEEP_EMPTY.includes(k) ? null : v]));
  const nextRef = (prefix, key) => `${prefix}${db.seq[key]++}`;
  const uniq = (table, key, value, idSelf, msg) => {
    if (db[table].some((r) => r.id !== idSelf && String(r[key] || '').toLowerCase() === String(value || '').toLowerCase())) throw new Error(msg);
  };

  function beforeWrite(table, next, prev) {
    if (['invoices', 'bills', 'expenses'].includes(table)) {
      if (prev?.status === 'void' && table === 'invoices') throw new Error(`Invoice ${prev.ref} is void and cannot be changed`);
      applyDocVat(table, next, prev, db.settings.vat_rate);
    }
    if (['vehicles', 'tariff_cards'].includes(table) && next.price_includes_vat == null) next.price_includes_vat = db.settings.prices_include_vat ?? true;
    if (table === 'rentals') rentalRules(next, prev);
    if (table === 'fines') {   // private.fines_price_guard: the price columns are set by the pricing only
      if (!prev) Object.assign(next, { fee_vat: null, charge_rate: null, fee_typed: false });
      else if (+next.admin_fee !== +prev.admin_fee) Object.assign(next, { fee_vat: null, charge_rate: null, fee_typed: true });
      else Object.assign(next, { fee_vat: prev.fee_vat ?? null, charge_rate: prev.charge_rate ?? null, fee_typed: !!prev.fee_typed });
    }
    for (const k of ['salik_rate', 'darb_rate']) if (['rentals', 'customers', 'vehicles'].includes(table) && k in next && next[k] != null && !(+next[k] >= 0 && +next[k] <= 1000)) throw new Error('A Salik or Darb price must be between 0 and 1000');
    if (table === 'maintenance') maintenanceRules(next, prev);
    if (table === 'movements') movementRules(next, prev);
    // v3.7: only delete_customer sets the deleted columns; a deleted customer gets no new documents
    if (table === 'customers' && !purging && ['deleted_at', 'deleted_by', 'delete_reason'].some((k) => (next[k] || null) !== (prev?.[k] || null))) throw new Error('Only an admin can delete a customer account');
    if (['rentals', 'payments', 'invoices'].includes(table) && next.customer_id && next.customer_id !== prev?.customer_id && find('customers', next.customer_id)?.deleted_at) throw new Error('This customer account was deleted by the super admin');
    if (table === 'customers') { if (!prev && !next.code) next.code = nextRef('C-', 'customer'); uniq('customers', 'code', next.code, next.id, 'This code is already used.'); }
    if (table === 'suppliers') { if (!prev && !next.code) next.code = nextRef('S-', 'supplier'); uniq('suppliers', 'code', next.code, next.id, 'This code is already used.'); }
    if (table === 'suppliers' && next.payable_account_id && next.payable_account_id !== prev?.payable_account_id) {
      const a = find('accounts', next.payable_account_id);
      if (!a || a.type !== 'liability' || a.subtype === 'vat_output' || !a.postable || a.active === false) throw new Error('The payable account must be an active liability account that can be posted to');
    }
    if (table === 'employees') { if (!prev && !next.code) next.code = nextRef('E-', 'employee'); uniq('employees', 'code', next.code, next.id, 'This code is already used.'); }
    if (table === 'branches') uniq('branches', 'code', next.code, next.id, 'This code is already used.');
    if (table === 'operational_cars') {   // private.operational_cars_before + operational_cars_uq
      next.make = String(next.make || '').trim(); next.model = String(next.model || '').trim();
      next.plate = String(next.plate || '').trim().toUpperCase(); next.color = String(next.color || '').trim(); next.notes = String(next.notes || '').trim();
      if (!next.make || !next.model) throw new Error('Type the make and model of the new car.');
      const key = (o) => [o.make, o.model, o.year || 0, o.plate || ''].join('|').toLowerCase();
      if (db.operational_cars.some((o) => o.id !== next.id && key(o) === key(next))) throw new Error('This operational car is already in the list.');
      if (prev) next.updated_at = new Date().toISOString();
    }
    if (table === 'expenses' && next.operational_car_id) {   // private.expenses_opcar
      if (next.vehicle_id) throw new Error('Pick either a rental car or an operational car for this expense, not both.');
      next.car_text = '';
    }
    if (table === 'departments' || table === 'tariff_groups') uniq(table, 'name', next.name, next.id, 'This name is already in the list.');
    if (table === 'masters' && db.masters.some((m) => m.id !== next.id && m.kind === next.kind && m.value.toLowerCase() === String(next.value).toLowerCase() && (m.parent || '').toLowerCase() === (next.parent || '').toLowerCase())) throw new Error('This name is already in the list.');
    if (table === 'vehicles') {
      if (next.sipp_code && !/^[A-Z]{4}$/.test(next.sipp_code)) throw new Error('The SIPP code must be four capital letters.');
      if (db.vehicles.some((v) => v.id !== next.id && v.emirate === next.emirate && v.plate_code === next.plate_code && v.plate_number === next.plate_number)) throw new Error('A car with this plate already exists.');
    }
    if (table === 'tariff_cards' && next.valid_to && next.valid_to < next.valid_from) throw new Error('"Valid to" must be on or after "valid from".');
    if (table === 'invoices') {
      if (prev?.status === 'void') throw new Error(`Invoice ${prev.ref} is void and cannot be changed`);
      if (next.rental_id) next.customer_id = find('rentals', next.rental_id)?.customer_id;
      if (!prev) next.ref = nextRef('INV-', 'invoice');
      if (next.status === 'void' && prev?.status !== 'void') db.fines.forEach((f) => { if (f.invoice_id === next.id) f.invoice_id = null; });
    }
    if (table === 'bills' && !prev) next.ref = nextRef('BL-', 'bill');
    if (table === 'vouchers') {
      if (!prev) next.ref = `${next.direction === 'payment' ? 'PV-' : 'RV-'}${db.seq.voucher++}`;
      else if (next.direction !== prev.direction) next.ref = `${next.direction === 'payment' ? 'PV-' : 'RV-'}${prev.ref.slice(3)}`;
      if (next.party_type !== 'supplier') next.supplier_id = null;
      if (next.party_type !== 'employee') next.employee_id = null;
      if ((next.party_type === 'supplier' && !next.supplier_id) || (next.party_type === 'employee' && !next.employee_id) || (next.party_type === 'other' && !String(next.party_name || '').trim())) {
        throw new Error('Pick who the voucher is paid to or received from.');
      }
      if (!(+next.amount > 0)) throw new Error('Amount must be more than zero');
    }
    gl.before(table, next, prev);
    if (table === 'damages') { if (next.status === 'repaired') next.repaired_on ||= new Date().toISOString().slice(0, 10); else { next.repaired_on = null; next.maintenance_id = null; } }
  }

  // ── Fines: match, import, invoice, reconcile (mirror the SQL functions) ──
  function legs(vehicleId) {
    const out = [];
    for (const k of db.rentals.filter((r) => ['active', 'returned'].includes(r.status))) {
      const reps = db.vehicle_replacements.filter((x) => x.rental_id === k.id).sort((a, b) => new Date(a.replaced_at) - new Date(b.replaced_at));
      let from = k.start_at;
      for (const x of reps) { out.push({ rental: k, vehicle_id: x.old_vehicle_id, from, to: x.replaced_at }); from = x.replaced_at; }
      out.push({ rental: k, vehicle_id: k.vehicle_id, from, to: k.returned_at || new Date(Math.max(new Date(k.end_at), Date.now())).toISOString() });
    }
    return out.filter((l) => l.vehicle_id === vehicleId);
  }
  // Same as private.fine_vehicle(): exact plate, then the code without emirate words, then the only car with that number.
  function fineVehicle(code, number) {
    const N = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const core = (p) => N(String(p || '').toUpperCase().replace(/\b(DUBAI|DXB|AD|AUH|ABU ?DHABI|SHJ|SHARJAH|AJM|AJMAN|UAQ|RAK|FUJ|FUJAIRAH|PRIVATE|PVT|UAE)\b/g, ' '));
    const n = N(number).replace(/^0+/, ''); if (!n) return null;
    const same = db.vehicles.filter((v) => N(v.plate_number).replace(/^0+/, '') === n);
    return same.find((v) => N(v.plate_code) === N(code)) || same.find((v) => core(v.plate_code) === core(code)) || (same.length === 1 ? same[0] : null);
  }
  // Same as public.import_past_rentals().
  function importPastRentals(rows) {
    if (!['admin', 'manager', 'accountant'].includes(role)) throw new Error('Only admin, manager or accountant can import past rentals');
    const out = { received: rows.length, inserted: 0, duplicates: 0, invalid: 0, no_car: 0, in_erp: 0, customers_created: 0, fines_charged: 0 };
    const before = db.fines.filter((f) => f.status === 'charged').length;
    const name = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    for (const x of rows) {
      const ref = String(x.ref || '').trim().slice(0, 40); const nm = name(x.customer_name);
      const a = x.start ? new Date(x.start) : null; const b = x.end ? new Date(x.end) : null;
      if (!nm || !a || !b || isNaN(a) || isNaN(b) || b < a) { out.invalid++; continue; }
      const v = fineVehicle(x.plate_code, x.plate_number); if (!v) { out.no_car++; continue; }
      if ((ref && db.past_rentals.some((p) => p.ref === ref)) || db.past_rentals.some((p) => p.vehicle_id === v.id && +new Date(p.from_at) === +a)) { out.duplicates++; continue; }
      if (legs(v.id).some((l) => new Date(l.from) <= b && new Date(l.to) >= a)) { out.in_erp++; continue; }
      const ph = String(x.phone || '').replace(/\D/g, ''); const idn = String(x.id_number || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const live = db.customers.filter((c) => !c.deleted_at);
      let c = (idn.length >= 5 && live.find((k) => String(k.id_number || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === idn))
        || (ph.length >= 7 && live.find((k) => String(k.phone || '').replace(/\D/g, '').slice(-9) === ph.slice(-9)));
      if (!c) { const same = live.filter((k) => name(k.full_name).toLowerCase() === nm.toLowerCase()); if (same.length === 1) c = same[0]; }
      if (!c) {
        c = { ...DEFAULTS.customers, full_name: nm, phone: x.phone || '', id_number: x.id_number || '', notes: `Imported from the old rental sheet${ref ? ` (${ref})` : ''}`, id: uuid(), created_at: new Date().toISOString(), created_by: meId() };
        beforeWrite('customers', c, null); db.customers.unshift(c); log('customers', c, 'insert'); out.customers_created++;
      }
      const p = { id: uuid(), ref, customer_id: c.id, vehicle_id: v.id, from_at: a.toISOString(), to_at: b.toISOString(), note: String(x.note || '').slice(0, 500), created_at: new Date().toISOString(), created_by: meId() };
      db.past_rentals.unshift(p); log('past_rentals', p, 'insert'); out.inserted++;
      for (const f of db.fines) if (f.vehicle_id === v.id && ['company', 'unmatched'].includes(f.status) && !f.invoice_id && new Date(f.occurred_at) >= a && new Date(f.occurred_at) <= b) f.status = 'new';
    }
    matchCore();
    out.fines_charged = db.fines.filter((f) => f.status === 'charged').length - before;
    return out;
  }
  function matchCore() {
    const s = db.settings; let n = 0;
    for (const f of db.fines.filter((x) => ['new', 'unmatched'].includes(x.status))) {
      const v = fineVehicle(f.plate_code, f.plate_number);
      if (!v) f.status = 'unmatched';
      else {
        const t = new Date(f.occurred_at);
        const leg = legs(v.id).filter((l) => t >= new Date(l.from) && t <= new Date(l.to)).sort((a, b) => new Date(b.from) - new Date(a.from))[0];
        f.vehicle_id = v.id;
        const past = leg ? null : db.past_rentals.filter((p) => p.vehicle_id === v.id && t >= new Date(p.from_at) && t <= new Date(p.to_at)).sort((a, b) => new Date(b.from_at) - new Date(a.from_at))[0];
        const cid = leg ? leg.rental.customer_id : past?.customer_id;
        const price = { ...tollPrice(f, { rental: leg?.rental, customer: find('customers', cid), vehicle: v, settings: s }), fee_typed: false };
        if (leg) Object.assign(f, { rental_id: leg.rental.id, past_rental_id: null, customer_id: cid, employee_id: null, status: 'charged', ...price });
        else if (past) Object.assign(f, { rental_id: null, past_rental_id: past.id, customer_id: cid, employee_id: null, status: 'charged', ...price });
        else {
          const m = db.movements.filter((x) => x.vehicle_id === v.id && t >= new Date(x.out_at) && t <= new Date(x.in_at || Date.now())).sort((a, b) => new Date(b.out_at) - new Date(a.out_at))[0];
          if (m) Object.assign(f, { employee_id: m.employee_id, rental_id: null, past_rental_id: null, customer_id: null, status: 'employee', admin_fee: 0, fee_vat: null, charge_rate: null, fee_typed: false });
          else Object.assign(f, { past_rental_id: null, status: 'company', admin_fee: 0, fee_vat: null, charge_rate: null, fee_typed: false });
        }
      }
      n++;
    }
    return n;
  }
  function invoicePending(rentalId = null, ids = null) {
    const since = db.settings.fines_invoice_from && !ids ? new Date(`${db.settings.fines_invoice_from}T00:00:00+04:00`) : new Date(0);
    const groups = {};
    for (const f of db.fines) {
      if (f.status !== 'charged' || f.invoice_id || !f.customer_id || (rentalId && f.rental_id !== rentalId) || (ids && !ids.has(f.id)) || new Date(f.occurred_at) < since) continue;
      (groups[`${f.customer_id}|${f.rental_id}`] ||= []).push(f);
    }
    let n = 0;
    for (const list of Object.values(groups)) {
      const tot = finesInvoiceTotals(list, db.settings.vat_rate);
      const counts = {}; list.forEach((f) => { counts[f.kind] = (counts[f.kind] || 0) + 1; });
      const times = list.map((f) => new Date(f.occurred_at)).sort((a, b) => a - b);
      const d = (x) => x.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
      const inv = { ...DEFAULTS.invoices, id: uuid(), ref: nextRef('INV-', 'invoice'), customer_id: list[0].customer_id, rental_id: list[0].rental_id, kind: 'fines',
        issued_on: new Date().toISOString().slice(0, 10), description: `${list.length} charge(s): ${Object.keys(counts).sort().map((k) => `${k.replace('_', ' ')} ${counts[k]}`).join(', ')}, ${d(times[0])} to ${d(times[times.length - 1])}`,
        amount: tot.amount, vat: tot.vat, vat_treatment: 'manual', vat_rate: +db.settings.vat_rate || 0, entered_amount: tot.amount, taxable_amount: tot.taxable,
        created_by: meId(), created_at: new Date().toISOString() };
      db.invoices.unshift(inv); list.forEach((f) => { f.invoice_id = inv.id; }); log('invoices', inv, 'insert'); n++;
    }
    return n;
  }
  // Same as private.reprice_tolls(): charged Salik / Darb not invoiced yet (no typed fee) follow the current prices.
  function repriceTolls(match = () => true) {
    let n = 0;
    for (const f of db.fines.filter((x) => x.status === 'charged' && !x.invoice_id && PRICED_TOLLS.includes(x.kind) && !x.fee_typed && match(x))) {
      const p = tollPrice(f, { rental: find('rentals', f.rental_id), customer: find('customers', f.customer_id), vehicle: find('vehicles', f.vehicle_id), settings: db.settings });
      if (p.admin_fee !== +f.admin_fee || (p.fee_vat ?? null) !== (f.fee_vat ?? null) || (p.charge_rate ?? null) !== (f.charge_rate ?? null)) { Object.assign(f, p); n++; }
    }
    return n;
  }
  // Mirrors of public.delete_customer_preview / public.delete_customer (v3.7), super admin only.
  const needSuper = () => { if (!adminTools()) throw new Error('Only an admin can delete a customer account'); };
  function customerScope(id) {
    const c = find('customers', id); if (!c) throw new Error('Customer not found');
    const r = db.rentals.filter((x) => x.customer_id === id); const i = db.invoices.filter((x) => x.customer_id === id); const p = db.payments.filter((x) => x.customer_id === id);
    const rIds = new Set(r.map((x) => x.id)); const iIds = new Set(i.map((x) => x.id)); const pIds = new Set(p.map((x) => x.id));
    const jIds = new Set(db.journal_lines.filter((l) => l.customer_id === id).map((l) => l.journal_id));
    const refs = (a) => a.map((x) => x.ref).sort();
    return {
      id, code: c.code, name: c.full_name, deleted: !!c.deleted_at, rentals: refs(r), active_rentals: refs(r.filter((x) => x.status === 'active')),
      invoices: refs(i), payments: refs(p), allocations: db.allocations.filter((a) => pIds.has(a.payment_id) || iIds.has(a.invoice_id)).length,
      fines: db.fines.filter((f) => f.customer_id === id || rIds.has(f.rental_id) || iIds.has(f.invoice_id)).length,
      check_cards: db.inspections.filter((x) => rIds.has(x.rental_id)).length, tariff_cards: db.tariff_cards.filter((x) => x.customer_id === id).length,
      manual_journals: db.journals.filter((j) => jIds.has(j.id) && j.source_type === 'manual' && !j.reversal_of && ['draft', 'pending', 'posted'].includes(j.status)).map((j) => `${j.ref} (${j.status})`).sort(),
      journal_entries: jIds.size,
      money_in: round2(p.filter((x) => x.status !== 'cancelled' && ['payment', 'advance', 'deposit'].includes(x.kind)).reduce((a, x) => a + +(x.amount_base ?? x.amount), 0)),
      invoiced: round2(i.filter((x) => x.status === 'open').reduce((a, x) => a + +x.total, 0)),
    };
  }
  function deleteCustomer({ p_id: id, p_code: code, p_reason: reason }) {
    needSuper();
    const c = find('customers', id); if (!c) throw new Error('Customer not found');
    if (c.deleted_at) throw new Error(`Customer ${c.code} is already deleted`);
    if (String(code || '').trim().toUpperCase() !== String(c.code).toUpperCase()) throw new Error(`Type the customer code ${c.code} to confirm`);
    const why = String(reason || '').trim().slice(0, 300); if (why.length < 3) throw new Error('Say why this customer account is being deleted');
    const s = customerScope(id);
    if (s.active_rentals.length) throw new Error(`A car is still out on ${s.active_rentals.join(', ')} : return it or cancel the agreement first`);
    if (s.manual_journals.length) throw new Error(`Manual journal entries still name this customer: ${s.manual_journals.join(', ')} . Reverse, delete or change them first`);
    const rIds = new Set(db.rentals.filter((x) => x.customer_id === id).map((x) => x.id));
    const iIds = new Set(db.invoices.filter((x) => x.customer_id === id).map((x) => x.id));
    const pIds = new Set(db.payments.filter((x) => x.customer_id === id).map((x) => x.id));
    let nf = 0;
    for (const f of db.fines) if (f.customer_id === id || rIds.has(f.rental_id) || iIds.has(f.invoice_id)) {
      const before = { ...f }; Object.assign(f, { customer_id: null, rental_id: null, invoice_id: null, status: ['charged', 'paid', 'disputed'].includes(f.status) ? 'new' : f.status }); log('fines', f, 'update', '', diff(before, f), before); nf++;
    }
    const drop = (table, keep) => { const gone = db[table].filter((x) => !keep(x)); db[table] = db[table].filter(keep); gone.forEach((x) => log(table, x, 'delete')); return gone.length; };
    const nal = drop('allocations', (a) => !pIds.has(a.payment_id) && !iIds.has(a.invoice_id));
    const np = drop('payments', (x) => !pIds.has(x.id)); const ni = drop('invoices', (x) => !iIds.has(x.id));
    db.inspections = db.inspections.filter((x) => !rIds.has(x.rental_id)); db.vehicle_replacements = db.vehicle_replacements.filter((x) => !rIds.has(x.rental_id));
    db.rental_events = db.rental_events.filter((x) => !rIds.has(x.rental_id));
    const nr = drop('rentals', (x) => !rIds.has(x.id));
    // the journal entries of the deleted documents are reversed by tx() (gl.syncDoc), as gl_doc_after does in the database
    let mode;
    purging = true;
    try {
      if (db.journal_lines.some((l) => l.customer_id === id)) { const before = { ...c }; Object.assign(c, { deleted_at: new Date().toISOString(), deleted_by: meId(), delete_reason: why }); log('customers', c, 'update', ' → deleted', diff(before, c), before); mode = 'hidden'; }
      else { c.delete_reason = why; db.tariff_cards = db.tariff_cards.filter((x) => x.customer_id !== id); drop('customers', (x) => x.id !== id); mode = 'removed'; }
    } finally { purging = false; }
    return { code: c.code, name: c.full_name, mode, rentals: nr, invoices: ni, payments: np, allocations: nal, fines: nf };
  }
  // Mirror of public.take_fines_payment (v3.14): invoice the picked recorded fines + an amount typed by hand,
  // and record the customer's payment of their total, allocated to those invoices. All or nothing (tx).
  function takeFinesPayment(a) {
    if (!['admin', 'manager', 'agent', 'accountant', 'staff'].includes(role) || !canMe('payments', 'write')) throw new Error('You do not have access to take payments');
    const r = find('rentals', a.p_rental); if (!r) throw new Error('Rental not found');
    if (r.status === 'cancelled') throw new Error(`Rental ${r.ref} is cancelled`);
    if (!['cash', 'card', 'bank', 'cheque'].includes(a.p_method)) throw new Error('Pick how the customer paid');
    const amt = round2(+a.p_amount || 0); if (amt < 0) throw new Error('The amount cannot be negative');
    const descr = String(a.p_description || '').trim().slice(0, 200) || 'salik-darb-parking';
    const want = new Set(a.p_fines || []); const invs = [];
    if (want.size) {
      const ok = db.fines.filter((f) => want.has(f.id) && f.rental_id === r.id && f.status === 'charged' && !f.invoice_id && f.customer_id);
      if (ok.length !== want.size) throw new Error(`Some of the picked fines are already invoiced or are not charged to ${r.ref}. Reload and try again.`);
      invoicePending(null, want);
      const inv = find('invoices', ok[0].invoice_id); inv.description = `${descr} · ${inv.description}`.slice(0, 500); invs.push(inv);
    }
    if (amt > 0) {
      const inv = { ...DEFAULTS.invoices, id: uuid(), customer_id: r.customer_id, rental_id: r.id, kind: 'fines', issued_on: new Date().toISOString().slice(0, 10), description: descr,
        amount: amt, vat: 0, vat_treatment: a.p_includes_vat ? 'inclusive' : 'none', vat_rate: null, entered_amount: amt, created_by: meId(), created_at: new Date().toISOString() };
      beforeWrite('invoices', inv, null); db.invoices.unshift(inv); log('invoices', inv, 'insert'); invs.push(inv);
    }
    const total = round2(invs.reduce((s, i) => s + +i.amount + +i.vat, 0));
    if (!(total > 0)) throw new Error('Pick the fines or enter the amount');
    const note = [`Fines: ${descr}`, invs.map((i) => i.ref).join(', '), String(a.p_note || '').trim()].filter(Boolean).join(' · ').slice(0, 500);
    const p = { ...DEFAULTS.payments, id: uuid(), ref: `P-${db.seq.payment++}`, rental_id: r.id, customer_id: r.customer_id, kind: 'payment', method: a.p_method, amount: total,
      paid_at: new Date().toISOString(), note, status: 'posted', currency: 'AED', fx_rate: 1, amount_base: total, created_by: meId(), created_at: new Date().toISOString() };
    beforeWrite('payments', p, null); db.payments.unshift(p); log('payments', p, 'insert');
    for (const i of invs) db.allocations.push({ id: uuid(), payment_id: p.id, invoice_id: i.id, voucher_id: null, bill_id: null, amount: round2(+i.amount + +i.vat),
      allocated_on: p.paid_at.slice(0, 10), note: 'Fines paid at Take payment', created_by: meId(), created_at: p.created_at });
    return { invoices: invs.map((i) => i.ref), payment: p.ref, total };
  }
  // Mirror of public.invoice_selected_fines: the picked fines, one invoice per agreement, ignoring the date limit.
  function invoiceSelected(ids) {
    if (!['admin', 'manager', 'accountant'].includes(role)) throw new Error('Only admin, manager or accountant can create invoices');
    if (!Array.isArray(ids) || !ids.length) throw new Error('Pick at least one fine');
    return invoicePending(null, new Set(ids));
  }
  // Mirrors of public.delete_fines_preview / public.delete_fines (v3.25), super admin only: rows entered by mistake go,
  // their invoice comes down by what they added (void when none are left), allocations above the new total are reduced
  // newest first (payments stay; the difference is the customer's credit). tx() re-posts the entries.
  // v3.35: any signed-in user for Salik / Darb rows of an agreement (private.fines_delete_check); the super admin for the rest
  const finesSuper = (ids = []) => {
    if (adminTools()) return;
    if (!role) throw new Error('Sign in first');
    if (db.fines.some((f) => (ids || []).includes(f.id) && (!PRICED_TOLLS.includes(f.kind) || !f.rental_id))) throw new Error('Only Salik and Darb rows of an agreement can be changed here. Ask an admin for the others.');
  };
  const tollKind = (k) => { if (!PRICED_TOLLS.includes(k)) throw new Error('Kind must be Salik or Darb'); };
  const tollTotal = (x) => { if (!(+x > 0 && +x <= 100000)) throw new Error('Enter the total (more than 0)'); return round2(x); };
  // Mirror of public.add_toll (v3.35): one charged row, the total is the price (no fee, no VAT, never repriced).
  function addToll({ p_rental, p_kind, p_location, p_total }) {
    if (!role) throw new Error('Sign in first');
    tollKind(p_kind); const total = tollTotal(p_total);
    const r = find('rentals', p_rental); if (!r) throw new Error('This agreement is not there any more. Reload and try again.');
    if (!['active', 'returned'].includes(r.status)) throw new Error('Salik and Darb can be added once the car is out (active or returned).');
    const v = find('vehicles', r.vehicle_id); const now = Date.now();
    const at = new Date(Math.max(Math.min(now, r.returned_at ? +new Date(r.returned_at) : now), +new Date(r.start_at))).toISOString();
    const f = { ...DEFAULTS.fines, id: uuid(), kind: p_kind, source: p_kind === 'salik' ? 'Salik' : 'Darb (Abu Dhabi)', plate_code: v?.plate_code || '', plate_number: v?.plate_number || '',
      occurred_at: at, location: String(p_location || '').trim().slice(0, 120), amount: total, admin_fee: 0, fee_vat: null, charge_rate: null, fee_typed: true,
      status: 'charged', vehicle_id: r.vehicle_id, rental_id: r.id, customer_id: r.customer_id, description: `Added by hand on the agreement by ${meName()}`.slice(0, 300), created_at: new Date().toISOString() };
    db.fines.unshift(f); log('fines', f, 'insert');
    histEvent(r.id, `Fines & Salik: ${p_kind === 'salik' ? 'Salik' : 'Darb'} added by ${meName()} · ${f.location || 'no location'} · total ${total.toFixed(2)}`);
    return f.id;
  }
  // Mirror of public.edit_toll (v3.35): kind, location and total; an invoice that has the row follows by the difference.
  function editToll({ p_id, p_kind, p_location, p_total }) {
    finesSuper([p_id]); tollKind(p_kind); const total = tollTotal(p_total);
    const f = find('fines', p_id); if (!f) throw new Error('This row is not there any more. Reload and try again.');
    const rate = db.settings.vat_rate; const i = f.invoice_id ? find('invoices', f.invoice_id) : null;
    const rows = i ? db.fines.filter((x) => x.invoice_id === i.id) : [];
    const fa = i ? finesInvoiceTotals(rows, rate) : null;
    const before = { ...f }; const loc = String(p_location || '').trim().slice(0, 120);
    Object.assign(f, { kind: p_kind, source: p_kind === 'salik' ? 'Salik' : 'Darb (Abu Dhabi)', location: loc, amount: total, admin_fee: 0, fee_vat: null, charge_rate: null, fee_typed: true });
    log('fines', f, 'update', '', diff(before, f), before);
    let note = '';
    if (i && i.status !== 'void') {
      if (db.fiscal_periods.some((p) => p.status === 'closed' && String(i.issued_on).slice(0, 7) === String(p.month).slice(0, 7))) throw new Error(`The accounting period of ${i.ref} is closed. Ask an admin to reopen it.`);
      const fb = finesInvoiceTotals(rows, rate);
      const na = Math.max(round2(+i.amount + fb.amount - fa.amount), 0); const nv = Math.max(round2(+i.vat + fb.vat - fa.vat), 0);
      const nt = nv === 0 ? 0 : Math.min(Math.max(round2(+(i.taxable_amount ?? 0) + fb.taxable - fa.taxable), 0), na);
      const paid = round2(db.allocations.filter((a) => a.invoice_id === i.id && find('payments', a.payment_id)?.status !== 'cancelled').reduce((s2, a) => s2 + +a.amount, 0));
      let excess = round2(paid - (na + nv));
      const al = db.allocations.filter((a) => a.invoice_id === i.id && find('payments', a.payment_id)?.status !== 'cancelled').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      for (const a of al) {
        if (excess <= 0) break;
        const cut = Math.min(+a.amount, excess);
        if (cut >= +a.amount) db.allocations = db.allocations.filter((y) => y !== a);
        else { a.amount = round2(+a.amount - cut); a.note = `${a.note || ''} · reduced: Salik edited`.slice(0, 200); }
        excess = round2(excess - cut);
      }
      const ib = { ...i };
      Object.assign(i, { amount: na, vat: nv, total: round2(na + nv), taxable_amount: nt, vat_treatment: 'manual', entered_amount: na });
      log('invoices', i, 'update', '', diff(ib, i), ib);
      note = ` · invoice ${i.ref} ${round2(+ib.amount + +ib.vat).toFixed(2)} → ${round2(na + nv).toFixed(2)}`;
    }
    const nm = (k) => (k === 'salik' ? 'Salik' : 'Darb');
    histEvent(f.rental_id, `Fines & Salik: edited by ${meName()} · ${nm(before.kind)} ${before.location || '-'} ${round2(+before.amount + +before.admin_fee + +(before.fee_vat || 0)).toFixed(2)} → ${nm(p_kind)} ${loc || '-'} ${total.toFixed(2)}${note}`);
    return { id: f.id, invoice: i?.ref ?? null };
  }
  const dmy = (d) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Dubai' });
  function finesDeletePlan(pIds) {
    const ids = [...new Set((pIds || []).filter(Boolean))];
    if (!ids.length) throw new Error('Pick at least one row to delete');
    if (ids.length > 500) throw new Error('Pick at most 500 rows at a time');
    const rows = db.fines.filter((f) => ids.includes(f.id));
    if (rows.length !== ids.length) throw new Error('Some of the picked rows are not there any more. Reload and try again.');
    const rate = db.settings.vat_rate; const invoices = [];
    for (const invId of [...new Set(rows.map((f) => f.invoice_id).filter(Boolean))]) {
      const i = find('invoices', invId); const del = rows.filter((f) => f.invoice_id === invId);
      const rest = db.fines.filter((f) => f.invoice_id === invId && !ids.includes(f.id));
      const fa = finesInvoiceTotals([...del, ...rest], rate); const fr = finesInvoiceTotals(rest, rate);
      let na = 0; let nv = 0; let nt = 0;
      if (rest.length) {
        na = Math.max(round2(+i.amount - (fa.amount - fr.amount)), 0); nv = Math.max(round2(+i.vat - (fa.vat - fr.vat)), 0);
        nt = nv === 0 ? 0 : Math.min(Math.max(round2(+(i.taxable_amount ?? 0) - (fa.taxable - fr.taxable)), 0), na);
      }
      const paid = round2(db.allocations.filter((a) => a.invoice_id === invId && find('payments', a.payment_id)?.status !== 'cancelled').reduce((s2, a) => s2 + +a.amount, 0));
      const at = rest.map((f) => f.occurred_at).sort();
      const kinds = [...new Set(rest.map((f) => f.kind))].sort().map((k) => `${k.replace(/_/g, ' ')} ${rest.filter((f) => f.kind === k).length}`).join(', ');
      const description = rest.length && /\d+ charge\(s\): .*$/.test(i.description || '')
        ? i.description.replace(/\d+ charge\(s\): .*$/, `${rest.length} charge(s): ${kinds}, ${dmy(at[0])} to ${dmy(at[at.length - 1])}`) : i.description;
      invoices.push({ id: i.id, ref: i.ref, issued_on: i.issued_on, deleted: del.length, left: rest.length, void: !rest.length,
        old_amount: +i.amount, old_vat: +i.vat, old_total: round2(+i.amount + +i.vat), new_amount: na, new_vat: nv, new_taxable: nt, new_total: round2(na + nv),
        paid, credit: Math.max(round2(paid - (na + nv)), 0), period_closed: db.fiscal_periods.some((p) => p.status === 'closed' && String(i.issued_on).slice(0, 7) === String(p.month).slice(0, 7)), description });
    }
    const rIds = [...new Set(rows.map((f) => f.rental_id).filter(Boolean))];
    return { ids, count: rows.length, not_invoiced: rows.filter((f) => !f.invoice_id).length, employee: rows.filter((f) => f.status === 'employee').length,
      reconciled: rows.filter((f) => f.reconciled_at).length, rentals: rIds.map((id) => find('rentals', id)?.ref).filter(Boolean), rental_ids: rIds, invoices,
      credit: round2(invoices.reduce((s2, x) => s2 + x.credit, 0)) };
  }
  function deleteFines({ p_ids, p_reason }) {
    finesSuper(p_ids);
    const why = String(p_reason || '').trim().slice(0, 300); if (why.length < 3) throw new Error('Say why these rows are being deleted');
    const plan = finesDeletePlan(p_ids); const refs = [];
    for (const x of plan.invoices) if (x.period_closed) throw new Error(`The accounting period of ${x.ref} is closed. Ask an admin to reopen it.`);
    for (const f of db.fines.filter((r) => plan.ids.includes(r.id))) { f.description = `${f.description || ''} [Deleted by ${meName()}: ${why.slice(0, 200)}]`.trim().slice(-300); log('fines', f, 'delete'); }
    db.fines = db.fines.filter((f) => !plan.ids.includes(f.id));
    for (const x of plan.invoices) {
      const i = find('invoices', x.id);
      let excess = round2(x.paid - x.new_total);
      const al = db.allocations.filter((a) => a.invoice_id === i.id && find('payments', a.payment_id)?.status !== 'cancelled').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
      for (const a of al) {
        if (excess <= 0) break;
        const cut = Math.min(+a.amount, excess);
        if (cut >= +a.amount) db.allocations = db.allocations.filter((y) => y !== a);
        else { a.amount = round2(+a.amount - cut); a.note = `${a.note || ''} · reduced: fines deleted`.slice(0, 200); }
        excess = round2(excess - cut);
      }
      const before = { ...i };
      if (x.void) Object.assign(i, { status: 'void', description: `${i.description} · void: all its rows deleted by super admin`.slice(0, 500) });
      else Object.assign(i, { amount: x.new_amount, vat: x.new_vat, total: x.new_total, taxable_amount: x.new_taxable, vat_treatment: 'manual', entered_amount: x.new_amount, description: String(x.description).slice(0, 500) });
      log('invoices', i, 'update', '', diff(before, i), before);
      refs.push(`${i.ref} ${before.total ?? round2(+before.amount + +before.vat)} → ${x.void ? 'void' : x.new_total}`);
    }
    for (const rid of plan.rental_ids) histEvent(rid, `Fines & Salik: ${plan.count} row(s) deleted by ${meName()}${refs.length ? ` · invoices ${refs.join(', ')}` : ''}. Reason: ${why}`);
    return { deleted: plan.count, invoices: refs, credit: plan.credit };
  }
  // Mirrors of public.delete_invoice_preview / public.delete_invoice (v3.26), super admin only: the invoice goes with its
  // allocations (payments stay; on an agreement the money becomes credit), its fines rows are kept for a new invoice or
  // deleted too, and tx() re-posts the entries.
  const invSuper = () => { if (!adminTools()) throw new Error('Only an admin can delete an invoice'); };
  function invoiceDeletePlan(id) {
    const i = find('invoices', id); if (!i) throw new Error('This invoice is not there any more. Reload and try again.');
    const r = i.rental_id ? find('rentals', i.rental_id) : null;
    const al = db.allocations.filter((a) => a.invoice_id === i.id);
    const paid = round2(al.filter((a) => find('payments', a.payment_id)?.status !== 'cancelled').reduce((s2, a) => s2 + +a.amount, 0));
    const rows = db.fines.filter((f) => f.invoice_id === i.id);
    const total = round2(+i.amount + +i.vat);
    const before = r ? balanceOf(r, db.payments, db.invoices).balance : null;
    return { id: i.id, ref: i.ref, kind: i.kind, status: i.status, issued_on: i.issued_on, description: i.description, amount: +i.amount, vat: +i.vat, total,
      rental_id: i.rental_id, rental_ref: r?.ref ?? null, paid, payments: al.map((a) => ({ ref: find('payments', a.payment_id)?.ref, amount: +a.amount })),
      fines: rows.length, fines_charged: rows.filter((f) => f.status === 'charged').length, fines_reconciled: rows.filter((f) => f.reconciled_at).length,
      balance_before: before, balance_after: r ? round2(before - (i.status === 'open' ? total : 0)) : null,
      period_closed: db.fiscal_periods.some((p) => p.status === 'closed' && String(i.issued_on).slice(0, 7) === String(p.month).slice(0, 7)) };
  }
  function deleteInvoice({ p_id, p_reason, p_delete_rows }) {
    invSuper();
    const why = String(p_reason || '').trim().slice(0, 300); if (why.length < 3) throw new Error('Say why this invoice is being deleted');
    const plan = invoiceDeletePlan(p_id);
    if (plan.period_closed) throw new Error(`The accounting period of invoice ${plan.ref} is closed. Ask an admin to reopen it first.`);
    const i = find('invoices', p_id);
    const nAl = db.allocations.filter((a) => a.invoice_id === i.id).length;
    db.allocations = db.allocations.filter((a) => a.invoice_id !== i.id);
    let del = 0; let kept = 0;
    for (const f of db.fines.filter((x) => x.invoice_id === i.id)) {
      if (p_delete_rows) { f.description = `${f.description || ''} [Deleted with ${i.ref} by super admin: ${why.slice(0, 230)}]`.trim().slice(-300); log('fines', f, 'delete'); del++; }
      else { f.invoice_id = null; kept++; }
    }
    if (p_delete_rows) db.fines = db.fines.filter((f) => f.invoice_id !== i.id);
    log('invoices', i, 'delete', ` · Reason: ${why}`);
    db.invoices = db.invoices.filter((x) => x.id !== i.id);
    if (i.rental_id) histEvent(i.rental_id, `Invoice ${i.ref} (${i.kind}, ${plan.total.toFixed(2)}) deleted by super admin${nAl ? ` · ${plan.paid.toFixed(2)} paid stays as credit` : ''}${del ? ` · ${del} Salik/fines row(s) deleted` : ''}${kept ? ` · ${kept} Salik/fines row(s) kept for a new invoice` : ''}. Reason: ${why}`);
    return { ref: i.ref, total: plan.total, allocations: nAl, credit: plan.paid, fines_deleted: del, fines_kept: kept };
  }
  // Mirror of private.vat_apply(): applies the fix the VAT check suggests; false when there is nothing to fix.
  function vatFix(source, id) {
    if (!['admin', 'accountant'].includes(role)) throw new Error('Only an admin or accountant can correct VAT');
    const x = vatCheckRows(db, db.settings.vat_rate, db.settings.rental_vat_rate).find((c) => c.source === source && c.id === id);
    if (!x) throw new Error('Document not found in the VAT check');
    if (!x.fix_mode) return false;
    const rate = +db.settings.vat_rate || 5;
    if (source === 'rental') {
      const r = find('rentals', id); const before = r.total; const basis = r.price_includes_vat;
      const gross = r.price_includes_vat ? +r.total : +r.subtotal;
      if (+r.vat_rate === 0) r.vat_rate = rate;
      r.price_includes_vat = true;
      r.vat = round2(gross * r.vat_rate / (100 + +r.vat_rate)); r.subtotal = round2(gross - r.vat); r.total = gross;
      db.rental_events.unshift({ id: db.seq.event++, rental_id: r.id, at: new Date().toISOString(), action: 'edited', actor: meId(), actor_name: meName(),
        details: `VAT basis: ${basis ? 'price includes VAT' : 'VAT added on top'} → price includes VAT (total ${before} → ${r.total}) · VAT correction` });
      log('rentals', r, 'update', ' · VAT correction');
    } else {
      const table = { invoice: 'invoices', bill: 'bills', expense: 'expenses' }[source];
      const doc = find(table, id); const next = { ...doc, vat_treatment: 'inclusive', vat_rate: +doc.vat_rate || rate, entered_amount: x.new_total };
      beforeWrite(table, next, doc);
      if (table === 'invoices') {
        const paid = db.allocations.filter((a) => a.invoice_id === id).reduce((s, a) => s + +a.amount, 0);
        if (paid > 0 && round2(+next.amount + +next.vat) < paid) throw new Error(`Invoice ${doc.ref} has ${paid} paid: its total cannot be lower`);
      }
      Object.assign(doc, next); log(table, doc, 'update', ' · VAT correction');
    }
    return true;
  }
  function importFines(rows) {
    need('fines', 'write');
    const norm = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const stamp = new Date().toISOString(); const out = { received: rows.length, inserted: 0, duplicates: 0, invalid: 0 };
    for (const x of rows) {
      const f = { ...DEFAULTS.fines, kind: x.kind || 'salik', source: String(x.source || '').slice(0, 60), reference: String(x.reference || '').trim().slice(0, 60),
        plate_code: norm(x.plate_code).slice(0, 4), plate_number: norm(x.plate_number).slice(0, 10), occurred_at: x.occurred_at,
        location: String(x.location || '').slice(0, 120), description: String(x.description || '').slice(0, 300),
        amount: round2(x.amount), black_points: Math.max(0, Math.min(24, +x.black_points || 0)) };
      if (!f.plate_number || !f.occurred_at || isNaN(new Date(f.occurred_at)) || !(+x.amount >= 0) || !['salik', 'darb', 'mall_parking', 'traffic', 'parking', 'other'].includes(f.kind)) { out.invalid++; continue; }
      const dup = db.fines.some((g) => g.kind === f.kind && (f.reference ? g.reference === f.reference
        : g.plate_number === f.plate_number && +new Date(g.occurred_at) === +new Date(f.occurred_at) && +g.amount === f.amount));
      if (dup) { out.duplicates++; continue; }
      Object.assign(f, { id: uuid(), created_at: stamp, imported_at: stamp });
      db.fines.unshift(f); out.inserted++;
    }
    log('fines', { id: stamp, description: 'Statement import' }, 'insert', ` · ${out.inserted} rows`);
    matchCore();
    out.charged = db.fines.filter((g) => g.imported_at === stamp && g.status === 'charged').length;
    out.company = db.fines.filter((g) => g.imported_at === stamp && ['company', 'employee'].includes(g.status)).length;
    out.unmatched = db.fines.filter((g) => g.imported_at === stamp && g.status === 'unmatched').length;
    return out;
  }

  // ── Vehicle replacement and check cards ──
  function replaceVehicle(a) {
    need('rentals', 'write');
    const r = find('rentals', a.p_rental); if (!r) throw new Error('Rental not found');
    if (r.status !== 'active') throw new Error('Only a running rental can have its car replaced');
    if (a.p_vehicle === r.vehicle_id) throw new Error('Pick a different car');
    const ov = find('vehicles', r.vehicle_id); const nv = find('vehicles', a.p_vehicle);
    if (!nv) throw new Error('Car not found');
    if (nv.status !== 'available') throw new Error(`Car ${nv.plate_number} is not available (it is ${nv.status})`);
    if (a.p_old_odometer == null || +a.p_old_odometer < (+r.odometer_out || 0)) throw new Error(`The returned car's odometer cannot be lower than when it went out (${r.odometer_out || 0})`);
    const when = a.p_at || new Date().toISOString();
    if (new Date(when) < new Date(new Date(r.start_at).getTime() - DAY) || new Date(when) > new Date(Math.max(new Date(r.end_at), Date.now()) + DAY)) throw new Error('The replacement time must be within the rental');
    const next = { ...r, vehicle_id: nv.id, odometer_out: a.p_new_odometer ?? nv.odometer, fuel_out: a.p_new_fuel || 'full' };
    const rep = { id: uuid(), rental_id: r.id, replaced_at: when, old_vehicle_id: ov.id, new_vehicle_id: nv.id, old_odometer_out: r.odometer_out, old_odometer_in: +a.p_old_odometer,
      old_fuel_in: a.p_old_fuel, new_odometer_out: next.odometer_out, new_fuel_out: next.fuel_out, reason: String(a.p_reason || '').slice(0, 300), created_by: meId(), created_at: new Date().toISOString() };
    db.vehicle_replacements.unshift(rep);
    try { rentalRules(next, r, { replacing: true }); } catch (e) { db.vehicle_replacements.shift(); throw e; }
    const prev = { ...r }; Object.assign(r, next); afterRental(r, prev);
    if (ov.status === 'rented') ov.status = 'available';
    ov.odometer = Math.max(ov.odometer, +a.p_old_odometer);
    log('rentals', r, 'update', ' · vehicle replaced'); save(); listener('rentals');
    return structuredClone(r);
  }
  function checkOutIn(p) {
    if (!canMe('inspections', 'write')) deny();
    const k = p.kind; const ctx = p.context; const when = p.at || new Date().toISOString();
    if (!['checkout', 'checkin'].includes(k) || !['rental', 'nrm', 'custody'].includes(ctx)) throw new Error('Unknown check type');
    if (p.odometer == null || p.odometer === '' || +p.odometer < 0) throw new Error('Enter the odometer reading');
    if (!['empty', '1/4', '1/2', '3/4', 'full'].includes(p.fuel)) throw new Error('Enter the fuel level');
    const snapshot = JSON.stringify({ ...db, photos: undefined, docs: undefined });
    try {
      let rental = null; let mv = null; let veh;
      if (ctx === 'rental') {
        rental = find('rentals', p.rental_id); if (!rental) throw new Error('Pick the rental agreement');
        const prev = { ...rental };
        const next = k === 'checkout'
          ? (rental.status !== 'booked' ? (() => { throw new Error(`Rental ${rental.ref} is not waiting to be handed over (it is ${rental.status})`); })() : { ...rental, status: 'active', odometer_out: +p.odometer, fuel_out: p.fuel })
          : (rental.status !== 'active' ? (() => { throw new Error(`Rental ${rental.ref} is not out (it is ${rental.status})`); })() : { ...rental, status: 'returned', odometer_in: +p.odometer, fuel_in: p.fuel, returned_at: when, branch_in_id: p.branch_id || rental.branch_in_id });
        rentalRules(next, prev); Object.assign(rental, next); afterRental(rental, prev); log('rentals', rental, 'update', ` → ${rental.status}`);
        veh = rental.vehicle_id;
      } else if (k === 'checkout') {
        if (!p.vehicle_id) throw new Error('Pick the car');
        if (!p.employee_id) throw new Error('Pick the employee who takes the car');
        mv = { ...DEFAULTS.movements, id: uuid(), ref: nextRef('MV-', 'movement'), kind: ctx, vehicle_id: p.vehicle_id, employee_id: p.employee_id, purpose: String(p.purpose || '').slice(0, 300),
          out_at: when, expected_in_at: p.expected_in_at || null, odometer_out: +p.odometer, fuel_out: p.fuel, to_branch_id: p.branch_id || null, created_by: meId(), created_at: new Date().toISOString() };
        movementRules(mv, null); db.movements.unshift(mv); log('movements', mv, 'insert');
        veh = mv.vehicle_id;
      } else {
        mv = find('movements', p.movement_id); if (!mv) throw new Error('Pick the staff movement');
        if (mv.status !== 'open') throw new Error(`Movement ${mv.ref} is already closed`);
        const next = { ...mv, status: 'closed', odometer_in: +p.odometer, fuel_in: p.fuel, in_at: when, to_branch_id: p.branch_id || mv.to_branch_id };
        movementRules(next, mv); Object.assign(mv, next); log('movements', mv, 'update', ' → closed');
        veh = mv.vehicle_id;
      }
      const ins = { id: uuid(), ref: nextRef('CC-', 'inspection'), kind: k, context: ctx, rental_id: rental?.id || null, movement_id: mv?.id || null, vehicle_id: veh, at: when,
        odometer: +p.odometer, fuel: p.fuel, checklist: p.checklist && typeof p.checklist === 'object' ? p.checklist : {}, photos: (p.photos || []).slice(0, 30),
        notes: String(p.notes || '').slice(0, 2000), staff_name: String(p.staff_name || '').slice(0, 120), customer_signature: p.customer_signature || '', staff_signature: p.staff_signature || '',
        created_by: meId(), created_at: new Date().toISOString() };
      db.inspections.unshift(ins); log('inspections', ins, 'insert');
      for (const d of (p.damages || []).slice(0, 60)) {
        db.damages.unshift({ id: uuid(), vehicle_id: veh, inspection_id: ins.id, view: d.view || 'exterior', x: +d.x, y: +d.y, kind: d.kind || 'scratch', severity: d.severity || 'minor',
          note: String(d.note || '').slice(0, 300), photos: d.photos || [], status: 'open', repaired_on: null, maintenance_id: null, created_by: meId(), created_at: new Date().toISOString() });
      }
      save(); listener('inspections');
      return { id: ins.id, ref: ins.ref, rental_id: rental?.id || null, movement_id: mv?.id || null };
    } catch (e) { restore(snapshot); throw e; }
  }

  return {
    mode: 'demo',
    get role() { return role; },
    setRole(r) { db.viewOnly = r === 'viewer'; role = db.viewOnly ? 'admin' : r; db.viewAs = role; save(); },
    reset() { db = seed(); upgradeOpCars(db); db.viewAs = role; startGL(true); save(); },
    async session() { return { user: { id: meId() } }; },
    onAuth() {},
    async updatePassword() { /* the demo has no password */ },
    async signOut() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } },
    async me() { return { ...find('profiles', meId()), role, active: true, view_only: !!db.viewOnly }; },
    async settings() { return { ...db.settings }; },
    async saveSettings(patch) {
      need('settings', 'write');
      for (const k of ['salik_rate', 'darb_rate']) if (patch[k] === '' || patch[k] === undefined) { if (k in patch) patch[k] = null; } else if (patch[k] != null && !(+patch[k] >= 0 && +patch[k] <= 1000)) throw new Error('A Salik or Darb price must be between 0 and 1000');
      const was = [db.settings.salik_rate ?? null, db.settings.darb_rate ?? null];
      Object.assign(db.settings, patch);
      if (was[0] !== (db.settings.salik_rate ?? null) || was[1] !== (db.settings.darb_rate ?? null)) { repriceTolls(); listener('fines'); }
      save(); return { ...db.settings };
    },
    async list(table) {
      if (table === 'rental_balances') return db.rentals.map((r) => balanceOf(r, db.payments, db.invoices));
      if (table === 'bill_balances') return canMe('bills', 'read') ? gl.billBalances() : [];
      if (table === 'invoice_balances') return canMe('invoices', 'read') ? gl.invoiceBalances(db.rentals.map((r) => balanceOf(r, db.payments, db.invoices))) : [];
      if (table === 'asset_balances') return canMe('assets', 'read') ? gl.assetBalances() : [];
      if (table === 'past_rentals') return canMe('fines', 'read') ? structuredClone(db.past_rentals || []) : [];
      if (['journals', 'journal_lines', 'fiscal_periods'].includes(table)) return canMe('journals', 'read') ? structuredClone(db[table]) : [];
      if (table === 'profiles' && !canMe('profiles', 'read')) return db.profiles.filter((p) => p.id === meId());
      if (table === 'activity_log') return superAdmin({ ...db.profiles.find((p) => p.id === meId()), role, active: true }) ? structuredClone(db.activity_log) : [];
      if (table === 'accounts' && role === 'staff') return structuredClone(db.accounts.filter((x) => ['cash', 'bank'].includes(x.subtype)));
      if (!['rental_events', 'vehicle_replacements', 'profiles'].includes(table) && !canMe(table, 'read')) return [];
      return structuredClone(db[table] || []);
    },
    async get(table, id) { return structuredClone(find(table, id) || null); },
    async listBy(table, column, value) {
      if (table === 'journal_lines') return canMe('journals', 'read') ? structuredClone(gl.linesOf(value)) : [];
      if (table === 'attachments') return structuredClone(db.attachments.filter((a) => a[column] === value && (['admin', 'manager', 'accountant'].includes(role) || a.created_by === meId())));
      return (await this.list(table)).filter((r) => r[column] === value);
    },
    // Supporting documents are kept in this browser as data links (small files only, since browser storage is limited).
    async uploadDoc(file, entity, entityId) {
      if (!canMe('attachments', 'write')) deny();
      if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Only PDF, JPG, PNG or WEBP files can be attached.');
      if (file.size > 1024 * 1024) throw new Error('In the demo, files can be at most 1 MB (the live system takes up to 10 MB).');
      const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(file); });
      const path = `${entity}/${entityId}/${uuid()}`;
      db.docs ||= {}; db.docs[path] = data;
      const att = { id: uuid(), entity, entity_id: entityId, path, file_name: String(file.name || '').slice(0, 160), mime: file.type, size: file.size, created_by: meId(), created_at: new Date().toISOString() };
      db.attachments.unshift(att); save(); return structuredClone(att);
    },
    async docUrl(path) { return db.docs?.[path] || ''; },
    async removeDoc(att) {
      if (!canMe('attachments', 'remove')) deny();
      db.attachments = db.attachments.filter((a) => a.id !== att.id); if (db.docs) delete db.docs[att.path]; save();
    },
    async uploadPhoto(blob) {
      const data = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(blob); });
      const path = `demo/${uuid()}.jpg`; db.photos[path] = data; save(); return path;
    },
    async photoUrls(paths) { return Object.fromEntries((paths || []).filter((p) => db.photos[p]).map((p) => [p, db.photos[p]])); },
    async insert(table, row) {
      if (table === 'team_invites') {
        need('team_invites', 'write');
        const email = String(row.email || '').trim().toLowerCase();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error('Enter a valid email address.');
        if (db.profiles.some((p) => p.email.toLowerCase() === email)) throw new Error('This email already has an account. Change their access with Edit in the team list.');
        if (db.team_invites.some((i) => i.email === email)) throw new Error('This email is already invited.');
        if (!validAccess(row.access || {})) throw new Error('Pick a valid access level for each area.');
        const inv = { full_name: '', role: 'staff', access: {}, branch_id: null, department_id: null, ...clean(row), email, id: email, created_by: meId(), created_at: new Date().toISOString(), used_at: null, used_by: null };
        db.team_invites.unshift(inv); save(); return structuredClone(inv);
      }
      if (['inspections', 'rental_events', 'vehicle_replacements', 'journals', 'journal_lines', 'fiscal_periods', 'attachments', 'gl_mappings'].includes(table)) deny();
      need(table, 'write');
      return tx(() => {
        const next = { ...DEFAULTS[table], ...clean(row), created_at: new Date().toISOString() };
        if (!PK[table]) next.id = uuid();
        else if (findPk(table, next[PK[table]])) throw new Error('This currency is already in the list.');
        next.created_by ||= meId();
        delete next.total;
        if (table === 'rentals') next.ref = `R-${db.seq.rental++}`;
        if (table === 'payments') {
          if (!(+next.amount > 0)) throw new Error('Amount must be more than zero');
          next.ref = `P-${db.seq.payment++}`; next.paid_at ||= new Date().toISOString();
          if (next.rental_id) next.customer_id = find('rentals', next.rental_id)?.customer_id;
        }
        if (table === 'movements') { next.ref = nextRef('MV-', 'movement'); next.out_at ||= new Date().toISOString(); }
        beforeWrite(table, next, null);
        for (const k of ['amount', 'daily_rate', 'cost', 'vat', 'entered_amount']) if (k in next && next[k] != null) next[k] = round2(next[k]);
        db[table].unshift(next);
        if (table === 'rentals') afterRental(next, null);
        log(table, next, 'insert'); save(); listener(table);
        return structuredClone(next);
      });
    },
    async update(table, id, patch) {
      if (table === 'profiles') {
        need('profiles', 'write');
        if ('access' in patch && !validAccess(patch.access)) throw new Error('Pick a valid access level for each area.');
        const p = find('profiles', id);
        const n = { ...p, ...patch };
        if (p.role === 'admin' && p.active && (n.role !== 'admin' || !n.active) && !db.profiles.some((x) => x.id !== id && x.role === 'admin' && x.active)) {
          throw new Error('At least one active admin is required');
        }
        if ('is_super_admin' in patch) deny();   // only the SQL Editor sets it (private.guard_super_admin)
        if (p.is_super_admin && (n.role !== 'admin' || !n.active)) throw new Error('The super admin must stay an active admin.');
        const before = { ...p }; const ch = diff(p, n); Object.assign(p, patch); log('profiles', p, 'update', '', ch, before); save(); return p;
      }
      if (['inspections', 'rental_events', 'vehicle_replacements', 'journals', 'journal_lines', 'fiscal_periods', 'attachments'].includes(table)) deny();
      need(table, table === 'payments' ? 'edit' : 'write');
      return tx(() => {
        const prev = findPk(table, id); if (!prev) throw new Error('Not found');
        const before = { ...prev };
        const next = { ...prev, ...clean(patch) };
        if (table === 'damages') Object.assign(next, { x: prev.x, y: prev.y, view: prev.view, kind: prev.kind, vehicle_id: prev.vehicle_id });
        if (PK[table]) next[PK[table]] = prev[PK[table]];
        beforeWrite(table, next, prev);
        Object.assign(prev, next);
        if (table === 'rentals') afterRental(prev, before);
        // private.toll_price_changed: a new price reaches the tolls not invoiced yet
        const moved = (keys) => keys.some((k) => (before[k] ?? null) !== (prev[k] ?? null));
        let repriced = 0;
        if (table === 'rentals' && moved(['salik_rate', 'darb_rate', 'price_includes_vat'])) repriced = repriceTolls((f) => f.rental_id === id);
        if (table === 'customers' && moved(['salik_rate', 'darb_rate'])) repriced = repriceTolls((f) => f.customer_id === id);
        if (table === 'vehicles' && moved(['salik_rate', 'darb_rate', 'price_includes_vat'])) repriced = repriceTolls((f) => f.vehicle_id === id);
        if (repriced) listener('fines');
        log(table, prev, 'update', patch.status && patch.status !== before.status ? ` → ${patch.status}` : '', diff(before, prev), before); save(); listener(table);
        return structuredClone(prev);
      });
    },
    async remove(table, id) {
      if (['journals', 'journal_lines', 'fiscal_periods', 'gl_mappings', 'attachments'].includes(table)) deny();
      need(table, 'remove');
      return tx(() => {
        const row = findPk(table, id); if (!row) throw new Error('Not found');
        const used = {
          vehicles: () => db.rentals.some((r) => r.vehicle_id === id) || db.maintenance.some((m) => m.vehicle_id === id) || db.movements.some((m) => m.vehicle_id === id) || db.inspections.some((m) => m.vehicle_id === id) || db.assets.some((a) => a.vehicle_id === id),
          customers: () => db.rentals.some((r) => r.customer_id === id) || db.payments.some((p) => p.customer_id === id) || db.invoices.some((p) => p.customer_id === id),
          rentals: () => db.payments.some((p) => p.rental_id === id) || db.invoices.some((p) => p.rental_id === id),
          employees: () => db.movements.some((m) => m.employee_id === id) || db.vouchers.some((v) => v.employee_id === id),
          suppliers: () => db.bills.some((b) => b.supplier_id === id) || db.vouchers.some((v) => v.supplier_id === id) || db.expenses.some((e) => e.supplier_id === id),
          tariff_groups: () => db.tariff_cards.some((c) => c.tariff_group_id === id),
          operational_cars: () => db.expenses.some((e) => e.operational_car_id === id),
          accounts: () => db.journal_lines.some((l) => l.account_id === id) || db.gl_mappings.some((m) => m.account_id === id) || db.accounts.some((a) => a.parent_id === id)
            || ['payments', 'vouchers', 'expenses'].some((t) => db[t].some((x) => x.cash_account_id === id)) || ['bills', 'expenses', 'vouchers'].some((t) => db[t].some((x) => x.account_id === id)) || db.suppliers.some((x) => x.payable_account_id === id) || db.assets.some((a) => a.asset_account_id === id),
          currencies: () => id === (db.settings.currency || 'AED') || db.payments.some((p) => p.currency === id) || db.vouchers.some((v) => v.currency === id),
          assets: () => db.journal_lines.some((l) => l.asset_id === id),
          maintenance: () => false,
        }[table];
        if (used?.()) throw new Error('This record is used elsewhere (for example by a rental or payment), so it cannot be deleted.');
        if (table === 'profiles' && id === meId()) deny();
        if (table === 'profiles' && row.is_super_admin) throw new Error('The super admin cannot be deleted.');
        if (table === 'rentals' && row.status === 'active') { const v = find('vehicles', row.vehicle_id); if (v?.status === 'rented') v.status = 'available'; }
        if (table === 'movements' && row.status === 'open') { const v = find('vehicles', row.vehicle_id); if (v?.status === row.kind) v.status = 'available'; }
        if (table === 'inspections') db.damages.forEach((d) => { if (d.inspection_id === id) d.inspection_id = null; });
        if (table === 'invoices') db.fines.forEach((f) => { if (f.invoice_id === id) f.invoice_id = null; });
        // allocations go with the payment, invoice, voucher or bill (on delete cascade)
        const col = { payments: 'payment_id', invoices: 'invoice_id', vouchers: 'voucher_id', bills: 'bill_id' }[table];
        if (col) db.allocations = db.allocations.filter((a) => a[col] !== id);
        db[table] = db[table].filter((r) => r !== row); log(table, row, 'delete'); save(); listener(table);
      });
    },
    async rpc(name, args = {}) {
      if (name === 'cancel_payment') {
        // v3.9: the super admin only; same as revoke_payment
        if (!String(args.p_reason || '').trim()) throw new Error('Give the reason for cancelling');
        const out = tx(() => revokePayment(args.p_id, args.p_reason)); listener('payments'); return out;
      }
      if (gl.RPC[name]) {
        const out = tx(() => gl.RPC[name](args));
        listener({ voucher_action: 'vouchers', cancel_payment: 'payments', run_depreciation: 'assets', dispose_asset: 'assets', close_period: 'fiscal_periods', reopen_period: 'fiscal_periods', gl_balances: 'none', gl_ledger: 'none', gl_cash_flow: 'none', vat_return: 'none' }[name] || 'journals');
        return structuredClone(out ?? null);
      }
      return tx(() => {
        let out;
        if (name === 'import_fines') out = importFines(args.rows || []);
        else if (name === 'import_past_rentals') { out = importPastRentals(args.rows || []); save(); listener('past_rentals'); return structuredClone(out); }
        else if (name === 'match_fines') { need('fines', 'write'); out = matchCore(); }
        else if (name === 'invoice_fines') { need('invoices', 'write'); out = invoicePending(null); }
        else if (name === 'reprice_tolls') { if (!['admin', 'manager', 'accountant'].includes(role)) throw new Error('Only admin, manager or accountant can update toll prices'); out = repriceTolls(); }
        else if (name === 'take_fines_payment') { out = takeFinesPayment(args); save(); listener('payments'); return structuredClone(out); }
        else if (name === 'invoice_selected_fines') { out = invoiceSelected(args.p_ids); save(); listener('invoices'); return out; }
        else if (name === 'delete_customer_preview') { needSuper(); return customerScope(args.p_id); }
        else if (name === 'delete_fines_preview') { finesSuper(args.p_ids); return structuredClone(finesDeletePlan(args.p_ids)); }
        else if (name === 'add_toll') { out = addToll(args); save(); listener('fines'); return out; }
        else if (name === 'edit_toll') { out = editToll(args); save(); listener('fines'); listener('invoices'); return structuredClone(out); }
        else if (name === 'delete_fines') { out = deleteFines(args); save(); listener('fines'); listener('invoices'); return structuredClone(out); }
        else if (name === 'delete_invoice_preview') { invSuper(); return structuredClone(invoiceDeletePlan(args.p_id)); }
        else if (name === 'delete_invoice') { out = deleteInvoice(args); save(); listener('fines'); listener('invoices'); return structuredClone(out); }
        else if (name === 'delete_payment') {
          if (!adminTools()) throw new Error('Only an admin can delete a payment');
          const p = find('payments', args.p_id); if (!p) throw new Error('Payment not found');
          const why = String(args.p_reason || '').trim().slice(0, 300); if (why.length < 3) throw new Error('Say why this payment is being deleted');
          p.note = `${p.note || ''} [Deleted by super admin: ${why}]`.trim();
          const al = db.allocations.filter((a) => a.payment_id === p.id).length; db.allocations = db.allocations.filter((a) => a.payment_id !== p.id);
          db.payments = db.payments.filter((x) => x !== p); log('payments', p, 'delete');
          out = { ref: p.ref, amount: p.amount_base ?? p.amount, kind: p.kind, allocations: al }; save(); listener('payments'); return out;
        }
        else if (name === 'delete_customer') { out = deleteCustomer(args); save(); listener('customers'); return out; }
        else if (name === 'super_edit_payment') { out = superEditPayment(args); listener('payments'); return out; }
        else if (name === 'revoke_payment') { out = revokePayment(args.p_id, args.p_reason); listener('payments'); return out; }
        else if (name === 'super_edit_rental') { out = superEditRental(args); listener('rentals'); return out; }
        else if (name === 'super_reprice_rental') { out = superRepriceRental(args); listener('payments'); listener('rentals'); return out; }
        else if (name === 'super_clear_balance') { out = superClearBalance(args); listener('rentals'); return out; }
        else if (name === 'reconcile_fines') {
          need('fines', 'write');
          if (!args.p_from || !args.p_to || args.p_to < args.p_from) throw new Error('Pick a valid period');
          const a = new Date(`${args.p_from}T00:00:00+04:00`); const b = new Date(new Date(`${args.p_to}T00:00:00+04:00`).getTime() + DAY);
          out = 0; for (const f of db.fines) if (f.kind === args.p_kind && !f.reconciled_at && new Date(f.occurred_at) >= a && new Date(f.occurred_at) < b) { f.reconciled_at = new Date().toISOString(); out++; }
        } else if (name === 'vat_check') {
          if (!['admin', 'manager', 'accountant'].includes(role)) throw new Error('Only an admin, manager or accountant can see the VAT check');
          return vatCheckRows(db, db.settings.vat_rate, db.settings.rental_vat_rate).sort((a, b) => String(b.doc_date).localeCompare(String(a.doc_date)) || String(a.ref).localeCompare(String(b.ref)));
        } else if (name === 'vat_fix') {
          out = vatFix(args.p_source, args.p_id);
          save(); listener({ rental: 'rentals', invoice: 'invoices', bill: 'bills', expense: 'expenses' }[args.p_source] || 'journals'); return out;
        } else if (name === 'set_check_ok') {
          if (!['admin', 'manager', 'accountant'].includes(role)) throw new Error('Only an admin, manager or accountant can mark a number check as OK');
          const k = String(args.p_key || ''); if (!k || k.length > 400) throw new Error('Invalid check');
          const okd = { ...(db.settings.checks_ok || {}) };
          if (args.p_ok === false) delete okd[k]; else okd[k] = { by: db.profiles.find((p) => p.id === meId())?.full_name || '', at: new Date().toISOString() };
          db.settings.checks_ok = okd; save(); return { ...okd };
        } else if (name === 'replace_vehicle') return replaceVehicle(args);
        else if (name === 'check_out_in') return checkOutIn(args.payload || {});
        else throw new Error('Unknown action');
        save(); listener(name === 'invoice_fines' ? 'invoices' : 'fines'); return out;
      });
    },
    subscribe(cb) { listener = cb; },
  };
}
