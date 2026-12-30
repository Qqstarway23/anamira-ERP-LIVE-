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
  suppliers: ['journals'], bills: ['bill_balances', 'journals'], vouchers: ['bill_balances', 'allocations', 'journals'], expenses: ['journals'],
  allocations: ['bill_balances', 'invoice_balances', 'journals'], assets: ['asset_balances', 'journals'], journals: ['asset_balances'],
  accounts: ['gl_mappings'],
};

export const S = {
  backend: null,
  me: null,
  settings: null,
  data: { ...Object.fromEntries(TABLES.map((t) => [t, []])), removed_customers: [] },
  get role() { return this.me?.active ? this.me.role : null; },
  // v3.38: a view-only admin (profiles.view_only) reads what an admin reads and changes nothing. The database
  // refuses every write for them (20261221000005_view_only.sql); here every add / edit / delete button is hidden.
  get viewOnly() { return !!(this.me?.active && this.me.view_only); },
  get isSuperAdmin() { return !this.viewOnly && superAdmin(this.me); },
  // v3.33: an active admin (the super admin is always one) gets the v3.29 Clear balance and v3.30 Accounting tools
  get isAdmin() { return this.role === 'admin' && !this.viewOnly; },
  can(table, action) {
    if (table === 'activity') return action === 'read' && this.isSuperAdmin;
    if (this.viewOnly && action !== 'read') return false;
    if (superAdminOnly(table, action)) return this.isAdmin; // v3.39: admins too
    return can(this.role, table, action, this.me?.access);
  },
  // Team members: the level (0 none, 1 view, 2 edit) the admin gave them for an area.
  level(area) { return this.role === 'staff' ? staffLevel(this.me?.access, area) : this.viewOnly ? 1 : 2; },
};
// v3.38: second line of defence for a view-only admin. Every call that would change data is refused before it
// reaches the database (which refuses it too). Only the database functions that just read are let through.
export const VIEW_ONLY_MSG = 'View only: your account can look at everything but cannot add, change or delete anything.';
const READ_RPCS = new Set(['gl_balances', 'gl_ledger', 'gl_cash_flow', 'vat_return', 'vat_check',
  'delete_customer_preview', 'delete_fines_preview', 'delete_invoice_preview']);
const WRITES = new Set(['insert', 'update', 'remove', 'rpc', 'saveSettings', 'uploadDoc', 'removeDoc', 'uploadPhoto']);
export function viewOnlyGuard(backend) {
  return new Proxy(backend, {
    get(target, key) {
      const v = target[key];
      if (typeof v !== 'function') return v;
      if (!WRITES.has(key)) return v.bind(target);
      return (...args) => (S.viewOnly && !(key === 'rpc' && READ_RPCS.has(args[0]))
        ? Promise.reject(new Error(VIEW_ONLY_MSG)) : v.apply(target, args));
    },
  });
}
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
