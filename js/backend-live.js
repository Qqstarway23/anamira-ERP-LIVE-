// Live backend: Supabase (Postgres + Auth + Realtime). All access rules are enforced by RLS in the database.
import { CONFIG } from './config.js';

const TABLES = {
  vehicles: { order: 'plate_number' },
  customers: { order: 'full_name' },
  rentals: { order: 'start_at', desc: true },
  payments: { order: 'paid_at', desc: true },
  fines: { order: 'occurred_at', desc: true },
  maintenance: { order: 'opened_on', desc: true },
  expenses: { order: 'spent_on', desc: true },
  rental_balances: {},
  profiles: { order: 'created_at' },
  activity_log: { order: 'at', desc: true, limit: 2000 },
  branches: { order: 'code' }, departments: { order: 'name' }, masters: { order: 'sort' },
  employees: { order: 'full_name' }, suppliers: { order: 'name' }, tariff_groups: { order: 'name' }, tariff_cards: { order: 'valid_from', desc: true },
  movements: { order: 'out_at', desc: true }, invoices: { order: 'issued_on', desc: true }, bills: { order: 'bill_date', desc: true },
  vouchers: { order: 'paid_on', desc: true }, damages: { order: 'created_at', desc: true },
  vehicle_replacements: { order: 'replaced_at', desc: true }, rental_events: { order: 'at', desc: true, limit: 5000 },
  // Signatures are large: the list leaves them out, get() fetches them for one check card.
  inspections: { order: 'at', desc: true, select: 'id,ref,kind,context,rental_id,movement_id,vehicle_id,at,odometer,fuel,checklist,photos,notes,staff_name,created_by,created_at' },
  accounts: { order: 'code' }, gl_mappings: { order: 'sort' }, currencies: { order: 'code' }, fiscal_periods: { order: 'month', desc: true },
  journals: { order: 'entry_date', desc: true, limit: 5000 }, allocations: { order: 'created_at', desc: true }, assets: { order: 'code' },
  bill_balances: {}, invoice_balances: {}, asset_balances: {}, journal_lines: { order: 'line_no' }, attachments: { order: 'created_at', desc: true },
  team_invites: { order: 'created_at', desc: true },
  operational_cars: { order: 'make' },   // v3.21: company cars that are not rented out
};
const LIVE = ['vehicles', 'customers', 'rentals', 'payments', 'fines', 'maintenance', 'expenses', 'branches', 'departments', 'masters',
  'employees', 'suppliers', 'tariff_groups', 'tariff_cards', 'movements', 'inspections', 'damages', 'invoices', 'bills', 'vouchers',
  'accounts', 'gl_mappings', 'currencies', 'fiscal_periods', 'journals', 'allocations', 'assets'];
const BUCKET = 'inspections';
const PK = { gl_mappings: 'key', currencies: 'code', fiscal_periods: 'month', team_invites: 'email' };   // tables whose key is not "id"
const DOCS = 'documents';   // private bucket for supporting documents (PDF and images)

const FRIENDLY = [
  [/rentals_no_overlap|exclusion/i, 'This car is already booked for part of those dates.'],
  [/vehicles_plate_uq/i, 'A car with this plate already exists.'],
  [/fines_ref_uq/i, 'A fine with this reference already exists.'],
  [/customers_code_uq|suppliers_code_uq|employees_code_uq|branches_code_uq/i, 'This code is already used.'],
  [/masters_uq|departments_name_uq|tariff_groups_name_uq/i, 'This name is already in the list.'],
  [/movements_one_open_uq/i, 'This car already has an open staff movement.'],
  [/vehicles_sipp_chk/i, 'The SIPP code must be four capital letters.'],
  [/vouchers_party_chk/i, 'Pick who the voucher is paid to or received from.'],
  [/accounts_code_uq/i, 'An account with this code already exists.'],
  [/allocations_payment_invoice_uq|allocations_voucher_bill_uq/i, 'This payment is already allocated to that document: change the existing line instead.'],
  [/journals_one_live_posting_uq/i, 'This document is already posted.'],
  [/operational_cars_uq/i, 'This operational car is already in the list.'],
  [/currencies_pkey/i, 'This currency is already in the list.'],
  [/assets_code_uq/i, 'This asset code is already used.'],
  [/assets_residual_chk/i, 'Residual value plus depreciation already taken cannot be more than the cost.'],
  [/tariff_cards_dates_chk/i, '"Valid to" must be on or after "valid from".'],
  [/team_invites_pkey/i, 'This email is already invited.'],
  [/team_invites_email_check/i, 'Enter a valid email address.'],
  [/access_ch(ec)?k|valid_access/i, 'Pick a valid access level for each area.'],
  [/accounts_parent_id_fkey/i, 'This main account has sub-accounts: move or delete them first.'],
  [/violates foreign key|still referenced/i, 'This record is used elsewhere (for example by a rental or payment), so it cannot be deleted.'],
  [/row-level security|permission denied/i, 'Your role is not allowed to do this.'],
  [/Invalid login credentials/i, 'Wrong email or password.'],
  [/Email not confirmed/i, 'Please confirm your email first (check your inbox).'],
];
export function friendly(err) {
  const msg = err?.message || String(err);
  for (const [re, text] of FRIENDLY) if (re.test(msg)) return text;
  return msg;
}

export function createLiveBackend() {
  if (!window.supabase?.createClient) throw new Error('Supabase client failed to load');
  const sb = window.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const ok = ({ data, error }) => { if (error) throw new Error(friendly(error)); return data; };
  let channel = null;

  return {
    mode: 'live',
    async session() { return ok(await sb.auth.getSession()).session; },
    onAuth(cb) { sb.auth.onAuthStateChange((e, s) => cb(s, e)); },
    async updatePassword(password) { return ok(await sb.auth.updateUser({ password })); },
    async signIn(email, password) { return ok(await sb.auth.signInWithPassword({ email, password })); },
    async signUp(email, password, full_name) {
      return ok(await sb.auth.signUp({ email, password, options: { data: { full_name }, emailRedirectTo: location.origin + location.pathname } }));
    },
    async resetPassword(email) {
      return ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname }));
    },
    async signOut() { await sb.auth.signOut(); },
    async me() {
      const { data: { user } } = await sb.auth.getUser();
      if (!user) return null;
      return ok(await sb.from('profiles').select('*').eq('id', user.id).maybeSingle());
    },
    async settings() { return ok(await sb.from('settings').select('*').maybeSingle()); },
    async saveSettings(patch) { return ok(await sb.from('settings').update(patch).eq('id', true).select().single()); },
    async list(table) {
      const cfg = TABLES[table] || {};
      let q = sb.from(table).select(cfg.select || '*');
      if (cfg.order) q = q.order(cfg.order, { ascending: !cfg.desc });
      q = q.limit(cfg.limit || 5000);
      return ok(await q);
    },
    async get(table, id) { return ok(await sb.from(table).select('*').eq('id', id).maybeSingle()); },
    // Rows of one table that belong to one parent, e.g. the lines of a journal entry.
    async listBy(table, column, value) {
      const cfg = TABLES[table] || {};
      let q = sb.from(table).select(cfg.select || '*').eq(column, value);
      if (cfg.order) q = q.order(cfg.order, { ascending: !cfg.desc });
      return ok(await q.limit(2000));
    },
    // Supporting documents: the file goes to the private "documents" bucket, then a row in attachments links it.
    async uploadDoc(file, entity, entityId) {
      const ext = ({ 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })[file.type];
      if (!ext) throw new Error('Only PDF, JPG, PNG or WEBP files can be attached.');
      if (file.size > 10 * 1024 * 1024) throw new Error('The file is larger than 10 MB.');
      const path = `${entity}/${entityId}/${crypto.randomUUID()}.${ext}`;
      ok(await sb.storage.from(DOCS).upload(path, file, { contentType: file.type, upsert: false }));
      try {
        return ok(await sb.from('attachments').insert({ entity, entity_id: entityId, path, file_name: String(file.name || '').slice(0, 160), mime: file.type, size: file.size }).select().single());
      } catch (e) { await sb.storage.from(DOCS).remove([path]); throw e; }
    },
    async docUrl(path) { return ok(await sb.storage.from(DOCS).createSignedUrl(path, 300)).signedUrl; },
    async removeDoc(att) {
      const rows = ok(await sb.from('attachments').delete().eq('id', att.id).select('id'));
      if (!rows?.length) throw new Error(friendly('permission denied'));
      await sb.storage.from(DOCS).remove([att.path]);
    },
    // Photos for check cards live in a private Storage bucket; the app shows them through short-lived signed links.
    async uploadPhoto(blob, folder = 'misc') {
      const path = `${folder}/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.jpg`;
      ok(await sb.storage.from(BUCKET).upload(path, blob, { contentType: blob.type || 'image/jpeg', upsert: false }));
      return path;
    },
    async photoUrls(paths) {
      if (!paths?.length) return {};
      const res = ok(await sb.storage.from(BUCKET).createSignedUrls(paths, 3600));
      return Object.fromEntries((res || []).filter((r) => r.signedUrl).map((r) => [r.path, r.signedUrl]));
    },
    async insert(table, row) { return ok(await sb.from(table).insert(row).select().single()); },
    async update(table, id, patch) { return ok(await sb.from(table).update(patch).eq(PK[table] || 'id', id).select().single()); },
    async remove(table, id) {
      const rows = ok(await sb.from(table).delete().eq(PK[table] || 'id', id).select(PK[table] || 'id'));
      if (!rows?.length) throw new Error(friendly('permission denied'));
    },
    async rpc(name, args) { return ok(await sb.rpc(name, args || {})); },
    subscribe(onChange) {
      if (channel) sb.removeChannel(channel);
      channel = sb.channel('anamira-live');
      for (const t of LIVE) {
        channel.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => onChange(t));
      }
      channel.subscribe();
    },
  };
}
