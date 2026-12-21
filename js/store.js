// Application state: who is signed in, company settings, and the data tables they may read.
import { can, staffLevel, superAdmin, superAdminOnly } from './rules.js';
import { setCurrency, debounce } from './util.js';

export const TABLES = ['vehicles', 'customers', 'rentals', 'payments', 'fines', 'maintenance', 'expenses', 'rental_balances',
  'branches', 'departments', 'masters', 'employees', 'suppliers', 'tariff_groups', 'tariff_cards', 'movements',
  'invoices', 'bills', 'vouchers', 'inspections', 'damages', 'vehicle_replacements', 'rental_events',
  'accounts', 'gl_mappings', 'currencies', 'fiscal_periods', 'journals', 'allocations', 'assets', 'bill_balances', 'invoice_balances', 'asset_balances', 'profiles', 'past_rentals', 'operational_cars'];
// Tables that change when another one does (database triggers), so they are reloaded together.
const DEPENDS = {
  rentals: ['rental_balances', 'vehicles', 'rental_events', 'vehicle_replacements', 'invoices', 'invoice_balances', 'fines', 'inspections', 'damages', 'journals'],
  payments: ['rental_balances', 'invoice_balances', 'allocations', 'journals'], invoices: ['rental_balances', 'invoice_balances', 'fines', 'journals'],
  fines: ['invoices', 'invoice_balances', 'rental_balances', 'journals'],
  maintenance: ['vehicles', 'damages'], movements: ['vehicles', 'inspections', 'damages'], inspections: ['damages'],
  bills: ['bill_balances', 'journals'], vouchers: ['bill_balances', 'allocations', 'journals'], expenses: ['journals'],
  allocations: ['bill_balances', 'invoice_balances', 'journals'], assets: ['asset_balances', 'journals'], journals: ['asset_balances'],
  accounts: ['gl_mappings'],
};

export const S = {
  backend: null,
  me: null,
  settings: null,
  data: { ...Object.fromEntries(TABLES.map((t) => [t, []])), removed_customers: [] },
  get role() { return this.me?.active ? this.me.role : null; },
  get isSuperAdmin() { return superAdmin(this.me); },
  // v3.33: an active admin (the super admin is always one) gets the v3.29 Clear balance and v3.30 Accounting tools
  get isAdmin() { return this.role === 'admin'; },
  can(table, action) {
    if (table === 'activity') return action === 'read' && this.isSuperAdmin;
    if (superAdminOnly(table, action)) return this.isAdmin; // v3.37: admins too
    return can(this.role, table, action, this.me?.access);
  },
  // Team members: the level (0 none, 1 view, 2 edit) the admin gave them for an area.
  level(area) { return this.role === 'staff' ? staffLevel(this.me?.access, area) : 2; },
};
// Tables whose key is not "id": rows get an id copy so the generic list can edit them.
const PK = { gl_mappings: 'key', currencies: 'code', fiscal_periods: 'month' };
const withId = (t, rows) => (PK[t] ? (rows || []).map((r) => ({ ...r, id: r[PK[t]] })) : rows || []);
// Customers deleted by the super admin (v3.7) are kept apart: hidden from every list and picker,
// but their names still show on old journal lines.
function put(t, rows) {
  if (t === 'customers') { S.data.customers = rows.filter((c) => !c.deleted_at); S.data.removed_customers = rows.filter((c) => c.deleted_at); return; }
  S.data[t] = rows;
}
const VIEWS = { rental_balances: null, profiles: null, past_rentals: 'fines', bill_balances: 'bills', invoice_balances: 'invoices', asset_balances: 'assets' };
const readable = (t) => (t in VIEWS ? !VIEWS[t] || S.can(VIEWS[t], 'read') : S.can(t, 'read'));

const listeners = new Set();
export const onData = (fn) => listeners.add(fn);
const emit = () => listeners.forEach((fn) => fn());

export async function loadAll() {
  const results = await Promise.all(TABLES.map((t) =>
    (!readable(t) ? Promise.resolve([]) : S.backend.list(t)).catch((e) => { console.warn(t, e); return []; })));
  TABLES.forEach((t, i) => put(t, withId(t, results[i])));
  S.settings = (await S.backend.settings()) || { currency: 'AED', vat_rate: 5, company_name: 'Anamira Car Rental' };
  S.data.settings = S.settings;
  setCurrency(S.settings.currency);
  emit();
}

export async function reload(...tables) {
  const all = new Set(tables.flatMap((t) => [t, ...(DEPENDS[t] || [])]).filter((t) => TABLES.includes(t)));
  await Promise.all([...all].map(async (t) => {
    if (!readable(t)) return;
    try { put(t, withId(t, await S.backend.list(t))); } catch (e) { console.warn(t, e); }
  }));
  emit();
}

// Realtime: coalesce bursts of changes from other users into one refresh.
const pending = new Set();
const flush = debounce(() => { const t = [...pending]; pending.clear(); reload(...t); }, 400);
export function startLive() { S.backend.subscribe((table) => { pending.add(table); flush(); }); }
